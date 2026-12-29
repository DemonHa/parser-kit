// A trigger's body, kept as written until M10 reads stored programs (slice
// M7b). MySQL's body is `sp_proc_stmt`: one statement, or a compound one
// (BEGIN … END, IF, CASE, LOOP, WHILE, REPEAT, labelled blocks and loops) that
// holds `;`. `readRawBody` finds where the body ends without reading the
// statements inside: it scans tokens with a stack of the compound statements
// open, so `statements` (which recovers at `;`) and the statement root see the
// whole body. What it doesn't check is the statements themselves: a well
// nested body the servers refuse parses here (the oracle's `lax` rows).
//
// The scan's rules, each probed on MySQL 8.4 and 8.0:
// - A statement starts at the body's first token, after `;`, after a label
//   (`name :`, a name less `LABEL_REFUSED`), after BEGIN, LOOP and REPEAT, after THEN and ELSE inside an IF
//   or CASE statement, after a WHILE's own DO, and after a handler's condition
//   list (`HANDLER FOR …`).
// - At a statement start, BEGIN, IF, CASE, LOOP, WHILE and REPEAT open a
//   compound statement; a label opens only BEGIN, LOOP, WHILE or REPEAT.
//   Elsewhere they open nothing (`SET @a = BEGIN`, `XA BEGIN`, `IF(…)`,
//   `REPEAT('a', 2)`), except CASE, which opens a CASE expression: its WHEN,
//   THEN and ELSE start nothing, and its END closes it only after a token that
//   can end an operand (otherwise END is a column named `end`).
// - END closes a compound statement at a statement start, or before REPEAT
//   (UNTIL's condition comes before END REPEAT). `END IF`, `END CASE`, `END
//   LOOP`, `END WHILE` and `END REPEAT` close their opener, a bare END a BEGIN;
//   an end label may follow only when the opener had a label, and inside an
//   open compound `;` must follow.
// - A word right after `.` is always a name (`NEW.end`, `NEW.case`).
// - A body that opens a compound statement (after a label or not) ends with its
//   closer; any other body ends before the next `;`. An input that ends while
//   a compound statement is open is an error.

import type { Span } from "@parser-kit/core";
import { LABEL_REFUSED } from "./keywords";
import { sourceOfTokens } from "./lexer";
import { type Ctx, expected, isNameToken, isOp, isPunc, isWord, type Tok } from "./tokens";

/** A trigger's body as written, from its first token to its last, and the mode set it was read under. */
export interface RawBody {
  kind: "rawBody";
  /** The body's text as written: spacing and comments inside it kept, a versioned comment's markers dropped. */
  text: string;
  /**
   * The parse-affecting modes the body was read under (`modeKey`'s form, "" for none). The body's meaning
   * depends on them, so the printer prints it only for the same mode set until M10 reads bodies as trees.
   */
  modes: string;
  span: Span;
}

type Opener = "begin" | "if" | "case" | "loop" | "while" | "repeat";
interface Frame {
  kind: Opener | "caseExpr";
  /** Opened after a label: an end label may follow its closer. */
  label?: boolean;
  /** A WHILE whose DO has been read. */
  started?: boolean;
}

const OPENERS: ReadonlySet<string> = new Set(["begin", "if", "case", "loop", "while", "repeat"]);
/** What a label may open. */
const LABELLED: ReadonlySet<string> = new Set(["begin", "loop", "while", "repeat"]);
/**
 * Reserved words that can end an operand: END after one of them closes a CASE expression. The literals,
 * the niladic functions, and the compound interval units (`INTERVAL '1 1' DAY_HOUR`).
 */
const OPERAND_WORDS: ReadonlySet<string> = new Set([
  "null",
  "true",
  "false",
  "current_date",
  "current_time",
  "current_timestamp",
  "current_user",
  "localtime",
  "localtimestamp",
  "utc_date",
  "utc_time",
  "utc_timestamp",
  "day_hour",
  "day_microsecond",
  "day_minute",
  "day_second",
  "hour_microsecond",
  "hour_minute",
  "hour_second",
  "minute_microsecond",
  "minute_second",
  "second_microsecond",
  "year_month",
]);
const OPERAND_TOKENS: ReadonlySet<string> = new Set([
  "number",
  "string",
  "nstring",
  "hexstring",
  "bitstring",
  "param",
  "uservar",
  "sysvar",
  "qsysvar",
  "qident",
]);

/** The body at the cursor (after FOR EACH ROW and FOLLOWS/PRECEDES), read to its end. */
export const readRawBody = (ctx: Ctx, modes: string): RawBody => {
  const start = ctx.position();
  const tokens: Tok[] = [];
  const frames: Frame[] = [];
  let statementStart = true;
  /** Whether the last token read was a name read after a `.`. */
  let lastAfterDot = false;
  const last = (): Tok | null => tokens.at(-1) ?? null;
  const take = (): Tok => {
    const before = last();
    const tok = ctx.next()!;
    lastAfterDot = isPunc(before, ".");
    tokens.push(tok);
    return tok;
  };
  /** Whether the token at the cursor is the keyword `word` (not a name read after a `.`). */
  const atWord = (tok: Tok | null, ...words: string[]): boolean => isWord(tok, ...words) && !isPunc(last(), ".");
  /** Whether the last token read can end an operand. */
  const endsOperand = (): boolean => {
    const tok = last();
    if (tok === null) return false;
    // `)` ends a call or a parenthesised expression, `}` an ODBC escape (`{d '2020-01-01'}`).
    if (OPERAND_TOKENS.has(tok.type) || (tok.type === "punc" && (tok.value === ")" || tok.value === "}"))) return true;
    if (tok.type !== "ident") return false;
    return lastAfterDot || OPERAND_WORDS.has(tok.value) || isNameToken(tok);
  };
  /** MySQL's `label_ident`: a name, less the keywords it refuses (`begin:` is no label). */
  const isLabel = (tok: Tok | null) => isNameToken(tok) && !(tok.type === "ident" && LABEL_REFUSED.has(tok.value));
  const isColon = (tok: Tok | null) => isPunc(tok, ":") || isOp(tok, ":");
  const describe = (frame: Frame) =>
    frame.kind === "begin" || frame.kind === "caseExpr" ? "END" : `END ${frame.kind.toUpperCase()}`;

  for (;;) {
    const tok = ctx.peek();
    const top = frames.at(-1);
    if (tok === null) {
      if (top !== undefined) return expected(ctx, describe(top));
      if (tokens.length === 0) return expected(ctx, "a trigger body");
      break;
    }
    if (isPunc(tok, ";") && top === undefined) {
      if (tokens.length === 0) return expected(ctx, "a trigger body");
      break;
    }

    // Inside a CASE expression: only a nested CASE and its END count.
    if (top?.kind === "caseExpr") {
      if (atWord(tok, "case")) {
        take();
        frames.push({ kind: "caseExpr" });
      } else if (atWord(tok, "end") && endsOperand()) {
        take();
        frames.pop();
      } else take();
      statementStart = false;
      continue;
    }

    if (isPunc(tok, ";")) {
      take();
      statementStart = true;
      continue;
    }

    // A closer: END at a statement start, or END before REPEAT.
    if (atWord(tok, "end") && (statementStart || isWord(ctx.peekAhead(1), "repeat"))) {
      take();
      const which = ctx.peek();
      const kind: Opener = isWord(which, "if", "case", "loop", "while", "repeat") ? (which!.value as Opener) : "begin";
      if (top === undefined || top.kind !== kind) {
        return top === undefined ? expected(ctx, "the end of the trigger body") : expected(ctx, describe(top));
      }
      if (kind !== "begin") take();
      frames.pop();
      // An end label, only after a labelled opener.
      if (top.label && isNameToken(ctx.peek()) && !isPunc(ctx.peek(), ";")) take();
      if (frames.length === 0) break;
      if (!isPunc(ctx.peek(), ";")) return expected(ctx, '";"');
      statementStart = false;
      continue;
    }

    if (statementStart) {
      // A label: a name and `:`, then BEGIN, LOOP, WHILE or REPEAT.
      let label = false;
      if (isLabel(tok) && !isPunc(last(), ".") && isColon(ctx.peekAhead(1))) {
        take();
        take();
        label = true;
        if (!atWord(ctx.peek(), ...LABELLED)) return expected(ctx, "BEGIN, LOOP, WHILE or REPEAT");
      }
      const opener = ctx.peek();
      if (atWord(opener, ...OPENERS)) {
        take();
        const kind = opener!.value as Opener;
        frames.push(label ? { kind, label: true } : { kind });
        // A block's, LOOP's and REPEAT's statements follow; IF, CASE and WHILE read a condition first.
        statementStart = kind === "begin" || kind === "loop" || kind === "repeat";
        continue;
      }
    }

    if ((top?.kind === "if" || top?.kind === "case") && atWord(tok, "then", "else")) {
      take();
      statementStart = true;
      continue;
    }
    if (top?.kind === "while" && !top.started && atWord(tok, "do")) {
      take();
      top.started = true;
      statementStart = true;
      continue;
    }
    if (atWord(tok, "case")) {
      take();
      frames.push({ kind: "caseExpr" });
      statementStart = false;
      continue;
    }
    // A handler's body follows its condition list: `HANDLER FOR SQLSTATE [VALUE] 'x', NOT FOUND, 1062, c …`.
    if (atWord(tok, "handler") && isWord(ctx.peekAhead(1), "for")) {
      take();
      take();
      for (;;) {
        if (ctx.peek() === null) break;
        if (atWord(ctx.peek(), "sqlstate")) {
          take();
          if (atWord(ctx.peek(), "value")) take();
          if (ctx.peek() !== null) take();
        } else if (atWord(ctx.peek(), "not")) {
          take();
          if (ctx.peek() !== null) take();
        } else take();
        if (!isPunc(ctx.peek(), ",")) break;
        take();
      }
      statementStart = true;
      continue;
    }
    take();
    statementStart = false;
  }
  const text = sourceOfTokens(tokens);
  // The text being parsed is kept by the grammar's entry points (`withSource`): a body read outside them is a bug.
  if (text === undefined) throw new Error("A trigger body was read outside the grammar's entry points (withSource)");
  return { kind: "rawBody", text, modes, span: ctx.spanFrom(start) };
};
