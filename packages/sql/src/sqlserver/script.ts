// SQL Server scripts: `GO`-separated batches, as sqlcmd 18 splits them, and
// the token stream the grammar reads them through. `Batch`, `GoLine` and
// `ScriptItem` are public through ast.ts; the rest is internal.
//
// sqlcmd, not the server, splits a script: a line holding only `GO` (any case,
// blanks or tabs around it), `GO n` or `GO -- comment` ends a batch, and each
// batch reaches the server alone. sqlcmd finds those lines with a scan that
// tracks `'…'`, `"…"`, `[…]`, `--` and `/* … */` **without nesting** (the
// server nests block comments; the lexer follows the server). `splitter`
// copies that scan, line by line (a line ends at LF; a lone CR doesn't end
// one), and refuses what sqlcmd refuses: a near-miss GO line (`GO x`, `GO -1`,
// `GO(2)`, `GO /* x */`, `GO ;`) and a line sqlcmd reads as one of its own
// commands (`exit`, `quit`, `reset`, `ed`, `:setvar` and the rest, `!!`),
// which this package doesn't support. sqlcmd stops a script at a near-miss GO
// line; at its own commands it does what each says (`exit` ends the script,
// `reset` drops the batch and goes on). `parseScript` refuses both, and
// stops there: a departure for the commands (sqlcmd extensions are out of v1).
// `diagnoseScript` (`recover`) reports a command line with the same error and
// reads on at the next line, as sqlcmd goes on after running it: the line is
// no part of the batch (blanked for the lexer), `reset` also drops the batch's
// text before it, and `exit`, `quit`, `:exit` and `:quit` end the script there,
// as they end sqlcmd's (with the pending batch dropped, as a bare `exit` or
// `quit` drops it; sqlcmd's `exit(…)` runs it first).
//
// The stream lexes each batch on its own (an unclosed string or comment never
// runs past its GO line) with the lexer of the batch's QUOTED_IDENTIFIER
// setting, shifts token positions into the script's coordinates, and answers
// end of input at each batch end until the script root moves it on, so every
// scan and every recovery stops at the batch. A `SET QUOTED_IDENTIFIER` (or
// `SET ANSI_DEFAULTS`) statement switches the setting where it ends, at parse
// time, whatever control flow surrounds it, as the servers do: the statement
// calls `switchQuotedIdentifier` with its last token, and the stream lexes the
// rest of the batch, and the batches after it, with the other lexer.

import {
  createInputStream,
  type InputStream,
  type Lexer,
  ParseError,
  type Position,
  type Span,
  type Token,
  type TokenStream,
} from "@parser-kit/core";
import { reportComments } from "../shared/lexer/comments";
import type { Stmt } from "./grammar";
import { createSqlserverLexer, type ParseToken, parseTokens, type SqlserverTokenType } from "./lexer";

type Tok = Token<SqlserverTokenType>;

// --- the AST ---

/** A batch's GO line: its count, when one is written (`GO 3`), and the span of `GO [n]`. */
export interface GoLine {
  count?: number;
  span: Span;
}

/** One batch: its statements, and the GO line that ends it (null for a last batch with none). */
export interface Batch<S> {
  kind: "batch";
  statements: S[];
  go: GoLine | null;
  span: Span;
}

/** What `parseScript` returns: the script's batches, each a list of statements. */
export type ScriptItem = Batch<Stmt>;

// --- positions ---

/** Row and column of each offset in a text, as core's input stream counts them (rows by LF, columns by UTF-16 unit). */
export class LineTable {
  private readonly starts: number[] = [0];
  constructor(readonly text: string) {
    for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) this.starts.push(i + 1);
  }
  position(offset: number): Position {
    let lo = 0;
    let hi = this.starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.starts[mid]! <= offset) lo = mid;
      else hi = mid - 1;
    }
    return { row: lo + 1, col: offset - this.starts[lo]! };
  }
  offset(position: Position): number {
    return this.starts[position.row - 1]! + position.col;
  }
}

// --- the splitter ---

/** One batch's place in the script, and its GO line's. Offsets into the script. */
export interface Slice {
  start: number;
  end: number;
  /** The command lines inside the batch that `diagnoseScript` reads past, blanked for the lexer. */
  skip?: [number, number][];
  go: { count?: number; start: number; end: number; comment?: [number, number] } | null;
}

// A GO line: `GO`, an optional count, then blanks and an optional `--` comment.
const GO_LINE = /^([ \t]*)(go(?:[ \t]+(\d+))?)[ \t]*(--.*)?$/i;
// `GO` followed by a blank, `(`, `'`, `-`, `/` or the line's end: sqlcmd reads
// the line as a GO command, and refuses it unless GO_LINE matches (probed:
// `GO x`, `GO(2)`, `GO'x'`, `GO-1`, `GO /* x */`, `GO ;`). Anything else after
// `GO` (`GO;`, `GO.`, `GO:`, `GOTO`, `GO2`, a vertical tab) keeps the line SQL.
const GO_COMMAND = /^[ \t]*go(?=[ \t('\-/]|$)/i;
// The lines sqlcmd reads as its own commands (probed with `-x -X`): `exit`,
// `quit`, `reset` and `ed` alone or with arguments (`exit;`, `quit;` stay SQL),
// its `:` commands, and `!!`.
export const COMMAND_LINE =
  /^[ \t]*(?:(?:exit|quit|reset|ed)(?=[ \t(]|--|$)|:(?:setvar|r|on|error|out|perftrace|connect|list|listvar|reset|ed|exit|quit|serverlist|xml|help|!!)(?![\p{L}\p{N}_])|!!)/iu;

// The command lines that end sqlcmd's script (`exit`, `quit`, `:exit`, `:quit`),
// and the one that drops the pending batch (`reset`, `:reset`), once COMMAND_LINE matched.
const ENDS_SCRIPT = /^[ \t]*:?(?:exit|quit)(?![\p{L}\p{N}_])/iu;
const DROPS_BATCH = /^[ \t]*:?reset(?![\p{L}\p{N}_])/iu;

const COMMAND_MESSAGE = "sqlcmd reads this line as one of its commands, which aren't supported";

/** The largest GO count read as a number. */
const MAX_COUNT = Number.MAX_SAFE_INTEGER;

/**
 * sqlcmd's batches, one at a time: `next()` scans to the next GO line (or the
 * end) only when called, so an error in an earlier batch comes before a
 * refused line after it. Null after the last batch. A script that ends with a
 * GO line yields no batch after it. With `recover`, a command line that
 * doesn't end the script is no refusal: its error goes to `commands` and the
 * scan reads on at the next line.
 */
export const splitter = (text: string, lines: LineTable, recover = false) => {
  let pos = 0;
  let done = false;
  const commands: ParseError[] = [];
  const refuse = (start: number, end: number, message: string): never => {
    done = true;
    throw new ParseError(message, lines.position(start), lines.position(end));
  };
  return {
    /** The command lines read past (`recover`), in order. */
    commands,
    next(): Slice | null {
      if (done) return null;
      let start = pos;
      let skip: [number, number][] = [];
      // 0 plain text, then inside '…', "…", […], /* … */.
      let state: 0 | "'" | '"' | "]" | "*" = 0;
      let at = pos;
      while (at < text.length) {
        const lineEnd = text.indexOf("\n", at) === -1 ? text.length : text.indexOf("\n", at);
        if (state === 0) {
          const raw = text.slice(at, lineEnd);
          const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
          const go = GO_LINE.exec(line);
          if (go) {
            const goStart = at + go[1]!.length;
            const goEnd = goStart + go[2]!.length;
            let count: number | undefined;
            if (go[3] !== undefined) {
              count = Number(go[3]);
              if (count > MAX_COUNT) refuse(goStart, goEnd, "This GO count is too large");
            }
            const commentAt = go[4] !== undefined ? at + line.length - go[4].length : undefined;
            pos = lineEnd + 1;
            if (pos >= text.length) done = true;
            return {
              start,
              end: at,
              ...(skip.length > 0 && { skip }),
              go: {
                ...(count !== undefined && { count }),
                start: goStart,
                end: goEnd,
                ...(commentAt !== undefined && { comment: [commentAt, at + line.length] as [number, number] }),
              },
            };
          }
          if (GO_COMMAND.test(line)) refuse(at, at + line.length, "sqlcmd refuses this GO line");
          if (COMMAND_LINE.test(line)) {
            if (!recover || ENDS_SCRIPT.test(line)) refuse(at, at + line.length, COMMAND_MESSAGE);
            commands.push(new ParseError(COMMAND_MESSAGE, lines.position(at), lines.position(at + line.length)));
            if (DROPS_BATCH.test(line)) {
              start = Math.min(lineEnd + 1, text.length);
              skip = [];
            } else skip.push([at, at + line.length]);
            at = lineEnd + 1;
            continue;
          }
        }
        // Scan the line, the state carrying across lines inside quotes and block comments.
        let i = at;
        while (i < lineEnd) {
          const c = text[i]!;
          if (state === 0) {
            if (c === "'" || c === '"') state = c;
            else if (c === "[") state = "]";
            else if (c === "-" && text[i + 1] === "-") i = lineEnd - 1;
            else if (c === "/" && text[i + 1] === "*") {
              state = "*";
              i++;
            }
          } else if (state === "*") {
            if (c === "*" && text[i + 1] === "/") {
              state = 0;
              i++;
            }
          } else if (c === state) {
            if (text[i + 1] === state) i++;
            else state = 0;
          }
          i++;
        }
        at = lineEnd + 1;
      }
      done = true;
      return { start, end: text.length, go: null, ...(skip.length > 0 && { skip }) };
    },
  };
};

// --- the stream ---

/**
 * A batch as its tokens know it: each token's `origin` field (lexer.ts's
 * `ParseToken`). `stream` is the stream that made it until that stream is
 * closed (`withText`, when its parse ends), so a token kept after a parse
 * reaches its batch and nothing more.
 */
interface BatchOrigin {
  stream: ScriptStream | null;
}

/** The batch a token came from, or undefined for a token no script stream made. */
export const batchOf = (token: Tok | null): object | undefined =>
  token === null ? undefined : (((token as ParseToken).origin as BatchOrigin | null) ?? undefined);

/**
 * The tokens of a script, batch by batch. `oneBatch` reads the whole text as
 * one batch (the `statement` / `statements` roots: one batch as the server
 * gets it, still switching QUOTED_IDENTIFIER where a SET says so).
 */
export class ScriptStream implements TokenStream<SqlserverTokenType> {
  private table: LineTable | null = null;
  private readonly split: ReturnType<typeof splitter> | null;
  private slice: Slice | null;
  private batch: BatchOrigin = { stream: this };
  /** Every batch this stream has made, for `close`. */
  private readonly batches: BatchOrigin[] = [this.batch];
  private tokens: TokenStream<SqlserverTokenType> | null = null;
  private last: Tok | null = null;

  /**
   * `input`, when given, is a fresh input stream over exactly `text`: a
   * one-batch stream lexes it directly rather than making its own.
   */
  constructor(
    readonly text: string,
    private quotedIdentifier: boolean,
    oneBatch: boolean,
    input?: InputStream,
    recover = false,
  ) {
    this.split = oneBatch ? null : splitter(text, this.lines, recover);
    this.slice = oneBatch ? { start: 0, end: text.length, go: null } : null;
    if (!oneBatch) this.advanceSlice();
    else this.open(0, input);
  }

  /** The script's row table, built when a position is first needed. */
  private get lines(): LineTable {
    if (this.table === null) this.table = new LineTable(this.text);
    return this.table;
  }

  /** sqlcmd's refusal of a line, held until the script root reaches it (`takeError`). */
  private refused: ParseError | null = null;

  /** Moves to the next slice; a refused line ends the script, its error held for the root. */
  private advanceSlice(): void {
    try {
      this.slice = this.split!.next();
    } catch (error) {
      if (!(error instanceof ParseError)) throw error;
      this.refused = error;
      this.slice = null;
    }
    if (this.slice === null) {
      this.tokens = null;
      return;
    }
    this.batch = { stream: this };
    this.batches.push(this.batch);
    this.open(this.slice.start);
    // A GO line's `--` comment is the script's, read by the splitter.
    const comment = this.slice.go?.comment;
    if (comment !== undefined) this.goComment = comment;
  }

  private goComment: [number, number] | undefined;

  /**
   * Lexes the current slice from `from` (a script offset) with the current
   * setting; from `input` when given (a fresh stream over the whole text, so
   * `from` is 0 and the slice is the whole text).
   */
  private open(from: number, input?: InputStream): void {
    const slice = this.slice!;
    const at = from === 0 ? { row: 1, col: 0 } : this.lines.position(from);
    const base = createSqlserverLexer({ quotedIdentifier: this.quotedIdentifier }).lexer.tokenize(
      input ?? createInputStream(this.batchText(from, slice)),
    );
    this.tokens = parseTokens(base, at.row - 1, at.col, this.batch);
    this.last = null;
  }

  /** The slice's text from `from`, its command lines (`skip`) written as spaces so positions stay. */
  private batchText(from: number, slice: Slice): string {
    if (slice.skip === undefined) return this.text.slice(from, slice.end);
    const parts: string[] = [];
    let at = from;
    for (const [start, end] of slice.skip) {
      if (end <= at) continue;
      const blank = Math.max(start, at);
      parts.push(this.text.slice(at, blank), " ".repeat(end - blank));
      at = end;
    }
    parts.push(this.text.slice(at, slice.end));
    return parts.join("");
  }

  private mark(token: Tok | null): Tok | null {
    if (token !== null) this.last = token;
    return token;
  }

  next(): Tok | null {
    return this.tokens === null ? null : this.mark(this.tokens.next());
  }
  peek(): Tok | null {
    return this.tokens === null ? null : this.mark(this.tokens.peek());
  }
  eof(): boolean {
    return this.peek() === null;
  }
  croak(message: string, start: Position, end: Position): never {
    throw new ParseError(message, start, end);
  }
  position(): Position {
    if (this.tokens !== null) return this.tokens.position();
    return this.lines.position(this.slice?.end ?? this.text.length);
  }

  /**
   * Ends the stream: its batches forget it, so tokens kept after the parse
   * (in an AST, an error, a caller's hands) don't hold the stream and its text.
   */
  close(): void {
    for (const batch of this.batches) batch.stream = null;
    this.tokens = null;
    this.last = null;
  }

  /** The command lines `diagnoseScript` read past, in order. */
  get commands(): readonly ParseError[] {
    return this.split?.commands ?? [];
  }

  /** sqlcmd's refusal of a line, once: the root reports it where the batches before it end. */
  takeError(): ParseError | null {
    const error = this.refused;
    this.refused = null;
    return error;
  }

  /** The current batch's place in the script. */
  get current(): Slice | null {
    return this.slice;
  }

  /** The GO line ending the batch just read, as the AST keeps it, and moves on to the next batch. */
  advance(): GoLine | null {
    const slice = this.slice;
    if (slice === null || this.split === null) {
      this.tokens = null;
      return null;
    }
    const go = slice.go;
    if (this.goComment !== undefined) {
      const [from, to] = this.goComment;
      reportComments([{ start: this.lines.position(from), end: this.lines.position(to) }]);
      this.goComment = undefined;
    }
    const line =
      go === null
        ? null
        : {
            ...(go.count !== undefined && { count: go.count }),
            span: { start: this.lines.position(go.start), end: this.lines.position(go.end) },
          };
    this.advanceSlice();
    return line;
  }

  /** The span of the current batch, its GO line included. */
  spanOf(slice: Slice): Span {
    return {
      start: this.lines.position(slice.start),
      end: this.lines.position(slice.go?.end ?? slice.end),
    };
  }

  /**
   * Switches QUOTED_IDENTIFIER after `token`, the last token of the SET that
   * says so: the rest of the batch, and every later batch, lexes with the other
   * setting. Text after `token` that was already read can't be read again, so
   * then the new setting starts at the next batch and the SET is an error.
   */
  switchAfter(token: Tok, on: boolean): void {
    if (this.quotedIdentifier === on) return;
    this.quotedIdentifier = on;
    if (this.last !== token || this.slice === null) {
      throw new ParseError(
        "The text after this SET was read before its QUOTED_IDENTIFIER setting took effect",
        token.position.start,
        token.position.end,
      );
    }
    this.open(this.lines.offset(token.position.end));
  }
}

/**
 * Switches QUOTED_IDENTIFIER after `token` (a SET statement's last token) in
 * the stream that made it; nothing for a token no script stream made.
 */
export const switchQuotedIdentifier = (token: Tok, on: boolean): void => {
  (batchOf(token) as BatchOrigin | undefined)?.stream?.switchAfter(token, on);
};

/** Reads an input stream's whole text. */
const readAll = (input: InputStream): string => {
  let text = "";
  while (!input.eof()) text += input.next();
  return text;
};

// The stream a script parse is reading, for the script root (set by the
// lexer's `tokenize`, inside one parse; `withScript` puts the outer value back after it).
let active: ScriptStream | null = null;

/** The stream of the script parse that is running. */
export const activeStream = (): ScriptStream => {
  if (active === null) throw new Error("No SQL Server script is being parsed");
  return active;
};

/** Runs `parse` with the active-stream slot open, and closes it after. */
export const withScript = <T>(parse: () => T): T => {
  const outer = active;
  try {
    return parse();
  } finally {
    active = outer;
  }
};

// The text of the parse about to start (`withText`), so the next `tokenize`
// takes it whole instead of reading its input stream a character at a time.
let given: string | null = null;
// Whether the parse about to start is `diagnoseScript`'s (`withDiagnosis`).
let givenRecover = false;
// The stream the `tokenize` inside `withText` made, which `withText` closes.
let opened: ScriptStream | null = null;

/**
 * Runs `parse` (a grammar's parse of `text` through `scriptLexer`) with `text`
 * handed to the `tokenize` it starts with (core's grammar calls it first, with
 * a fresh input stream over `text`), and closes the stream that `tokenize`
 * made when the parse ends, thrown or not.
 */
export const withText = <T>(text: string, parse: () => T, recover = false): T => {
  const outer = [given, opened, givenRecover] as const;
  given = text;
  givenRecover = recover;
  opened = null;
  try {
    return parse();
  } finally {
    // `tokenize` sets it during `parse`, which TypeScript does not see.
    (opened as ScriptStream | null)?.close();
    [given, opened, givenRecover] = outer;
  }
};

/** Whether `a` starts after `b`. */
const after = (a: Position, b: Position): boolean => a.row > b.row || (a.row === b.row && a.col > b.col);

/**
 * `withText` for a script's diagnosis: the splitter reads on past the command
 * lines that don't end the script, and their errors join the diagnosis in
 * position order (each before the first error that starts after it).
 */
export const withDiagnosis = <T>(
  text: string,
  diagnose: () => { ast: T; errors: ParseError[] },
): { ast: T; errors: ParseError[] } =>
  withText(
    text,
    () => {
      const result = diagnose();
      const commands = (opened as ScriptStream | null)?.commands ?? [];
      if (commands.length === 0) return result;
      const errors: ParseError[] = [];
      let at = 0;
      for (const command of commands) {
        while (at < result.errors.length && !after(result.errors[at]!.start, command.start)) {
          errors.push(result.errors[at++]!);
        }
        errors.push(command);
      }
      errors.push(...result.errors.slice(at));
      return { ...result, errors };
    },
    true,
  );

/** A lexer over a whole script (`oneBatch`: the whole text as one batch), starting under `quotedIdentifier`. */
export const scriptLexer = (quotedIdentifier: boolean, oneBatch: boolean): Lexer<SqlserverTokenType> => ({
  labels: createSqlserverLexer({ quotedIdentifier }).lexer.labels,
  tokenize: (input) => {
    const text = given;
    const recover = givenRecover;
    given = null;
    givenRecover = false;
    const stream =
      text === null
        ? new ScriptStream(readAll(input), quotedIdentifier, oneBatch)
        : (opened = new ScriptStream(text, quotedIdentifier, oneBatch, oneBatch ? input : undefined, recover));
    if (!oneBatch) active = stream;
    return stream;
  },
});
