// The SQLite session and maintenance statements, after SQLite 3.55's `parse.y`
// (3.39 alike): PRAGMA, BEGIN / COMMIT / END / ROLLBACK, SAVEPOINT, RELEASE,
// ATTACH, DETACH, VACUUM, ANALYZE, REINDEX, and the EXPLAIN [QUERY PLAN]
// prefix, which takes any statement the dispatch reads. Unexported until the
// dialect ships; grammar.ts builds it with the expression rule and the
// statement dispatch.
//
// Every name is `parse.y`'s `nm` (a quoted name, a string, or a word the
// `column` list doesn't refuse), with two slots of their own (the oracle
// records both): a PRAGMA value also takes ON, DELETE and DEFAULT
// (`nmnum`), and right after RELEASE or ROLLBACK TO the word SAVEPOINT is the
// keyword. ATTACH and DETACH take expressions; a bare name there is read as a
// string after the parse.
//
// An optional keyword is taken as soon as it's seen, as Lemon's parser shifts
// it: `release savepoint` is incomplete, `attach database as x` fails at
// `as`, `vacuum into` wants an expression, and ROLLBACK TRANSACTION's name
// can't be TO. None of these statements raises a check of its own while
// SQLite parses it: every refusal is a syntax error, and what SQLite reports
// after the parse (`unknown database x`, `no such table: x`, `unable to
// identify the object to be reindexed`) the parser accepts.

import type { Position, Span } from "@parser-kit/core";
import type { Expr, QualifiedName, Statement } from "./grammar";
import { quoteOf } from "./lexer";
import type { Name } from "./tables";
import {
  type Ctx,
  eatPunc,
  eatWord,
  expected,
  expectPunc,
  expectWord,
  isOp,
  isPunc,
  isWord,
  nameAt,
  nameText,
  type Tok,
} from "./tokens";

// --- the AST ---

/** A PRAGMA value: `parse.y`'s `nmnum` or `minus_num`. */
export type PragmaValue =
  /** A word (ON, DELETE and DEFAULT among them), a quoted name or a string (quote `'`). */
  | { kind: "pragmaName"; name: Name; span: Span }
  /** An INTEGER or FLOAT token as written (`0x10`, `1.`, `.5`, `1e5`), its sign apart (`- 1` reads as `-1`). */
  | { kind: "pragmaNumber"; sign?: "+" | "-"; raw: string; span: Span };

export type SessionStmt =
  | {
      kind: "pragma";
      /** `[schema.]name`. */
      name: QualifiedName;
      value?: PragmaValue;
      /** How the value is given: `= v`, `== v` or `(v)`; absent with no value. */
      form?: "=" | "==" | "()";
      span: Span;
    }
  | {
      kind: "begin";
      mode?: "deferred" | "immediate" | "exclusive";
      transaction?: true;
      /** A name, only after TRANSACTION. */
      name?: Name;
      span: Span;
    }
  /** COMMIT, or END (`end`) */
  | { kind: "commit"; end?: true; transaction?: true; name?: Name; span: Span }
  | {
      kind: "rollback";
      transaction?: true;
      name?: Name;
      /** `TO [SAVEPOINT] s`. */
      to?: { savepoint?: true; name: Name };
      span: Span;
    }
  | { kind: "savepoint"; name: Name; span: Span }
  | { kind: "release"; savepoint?: true; name: Name; span: Span }
  | { kind: "attach"; database?: true; file: Expr; schema: Expr; key?: Expr; span: Span }
  | { kind: "detach"; database?: true; schema: Expr; span: Span }
  | { kind: "vacuum"; schema?: Name; into?: Expr; span: Span }
  | { kind: "analyze"; name?: QualifiedName; span: Span }
  | { kind: "reindex"; name?: QualifiedName; span: Span }
  /** `EXPLAIN [QUERY PLAN] stmt`; `stmt` is any statement but another EXPLAIN. */
  | { kind: "explain"; queryPlan?: true; stmt: Exclude<Statement, { kind: "explain" }>; span: Span };

export type SessionKind = SessionStmt["kind"];

/** The words that start a session statement. */
export const SESSION_WORDS: ReadonlySet<string> = new Set([
  "pragma",
  "begin",
  "end",
  "commit",
  "rollback",
  "savepoint",
  "release",
  "attach",
  "detach",
  "vacuum",
  "analyze",
  "reindex",
  "explain",
]);

const SESSION_KINDS: ReadonlySet<string> = new Set<SessionKind>([
  "pragma",
  "begin",
  "commit",
  "rollback",
  "savepoint",
  "release",
  "attach",
  "detach",
  "vacuum",
  "analyze",
  "reindex",
  "explain",
]);

/** Whether a statement is one of this file's. */
export const isSessionStmt = (s: Statement): s is SessionStmt => SESSION_KINDS.has(s.kind);

// --- the rules ---

export interface SessionKit {
  expr(ctx: Ctx): Expr;
  /** The statement dispatch, for EXPLAIN's statement. */
  statement(ctx: Ctx): Statement;
}

export interface Session {
  /** A session statement; the next token is one of `SESSION_WORDS`. */
  statement(ctx: Ctx): SessionStmt;
}

const spanFrom = (start: Position, ctx: Ctx): Span => ({ start, end: ctx.lastEnd() });

const nameOf = (tok: Tok): Name => {
  const quote = tok.type === "string" ? "'" : quoteOf(tok);
  return quote === undefined ? { name: nameText(tok) } : { name: nameText(tok), quote };
};

const qualified = (parts: Name[]): QualifiedName =>
  parts.some((p) => p.quote !== undefined)
    ? { parts: parts.map((p) => p.name), quotes: parts.map((p) => p.quote ?? null) }
    : { parts: parts.map((p) => p.name) };

/**
 * Whether the token at the cursor is an `nm`, or in a slot's own list: a
 * string, a quoted name, or a word the slot doesn't refuse and SQLite's
 * tokenizer doesn't make a window keyword there (`nameAt`).
 */
const isNm = (ctx: Ctx, position: "column" | "pragma_value" | "release" = "column"): boolean =>
  ctx.peek()?.type === "string" || nameAt(ctx, position);

const nm = (ctx: Ctx, what = "a name", position: "column" | "pragma_value" | "release" = "column"): Name => {
  if (!isNm(ctx, position)) return expected(ctx, what);
  return nameOf(ctx.next()!);
};

/** `nm [. nm]`. */
const fullname = (ctx: Ctx, what: string): QualifiedName => {
  const parts = [nm(ctx, what)];
  if (eatPunc(ctx, ".")) parts.push(nm(ctx, what));
  return qualified(parts);
};

export const buildSession = (kit: SessionKit): Session => {
  const { expr } = kit;

  /** `nmnum` or `minus_num`: a signed INTEGER or FLOAT (no digit separator: that is a QNUMBER), a name, ON, DELETE or DEFAULT. */
  const pragmaValue = (ctx: Ctx): PragmaValue => {
    const start = ctx.position();
    let sign: "+" | "-" | undefined;
    if (isOp(ctx.peek(), "+", "-")) sign = ctx.next()!.value as "+" | "-";
    const tok = ctx.peek();
    if (tok !== null && tok.type === "number" && !tok.value.includes("_")) {
      ctx.next();
      return { kind: "pragmaNumber", ...(sign !== undefined && { sign }), raw: tok.value, span: spanFrom(start, ctx) };
    }
    if (sign !== undefined) return expected(ctx, "a number");
    const name = nm(ctx, "a value", "pragma_value");
    return { kind: "pragmaName", name, span: spanFrom(start, ctx) };
  };

  const pragma = (ctx: Ctx, start: Position): SessionStmt => {
    const name = fullname(ctx, "a pragma name");
    const done = (rest: { value?: PragmaValue; form?: "=" | "==" | "()" }): SessionStmt => ({
      kind: "pragma",
      name,
      ...rest,
      span: spanFrom(start, ctx),
    });
    const tok = ctx.peek();
    if (isOp(tok, "=", "==")) {
      ctx.next();
      const value = pragmaValue(ctx);
      return done({ value, form: tok.value as "=" | "==" });
    }
    if (isPunc(tok, "(")) {
      ctx.next();
      const value = pragmaValue(ctx);
      expectPunc(ctx, ")");
      return done({ value, form: "()" });
    }
    return done({});
  };

  /** `[TRANSACTION [nm]]`. */
  const transOpt = (ctx: Ctx): { transaction?: true; name?: Name } => {
    if (!eatWord(ctx, "transaction")) return {};
    if (!isNm(ctx)) return { transaction: true };
    return { transaction: true, name: nm(ctx) };
  };

  /** `[SAVEPOINT] nm`, SAVEPOINT taken as the keyword when it comes first. */
  const savepointName = (ctx: Ctx): { savepoint?: true; name: Name } => {
    if (eatWord(ctx, "savepoint")) return { savepoint: true, name: nm(ctx, "a savepoint name") };
    return { name: nm(ctx, "a savepoint name", "release") };
  };

  const statement = (ctx: Ctx): SessionStmt => {
    const start = ctx.position();
    const tok = ctx.next()!;
    switch (tok.value) {
      case "pragma":
        return pragma(ctx, start);
      case "begin": {
        const word = ctx.peek();
        let mode: "deferred" | "immediate" | "exclusive" | undefined;
        if (isWord(word, "deferred", "immediate", "exclusive")) {
          ctx.next();
          mode = word.value as typeof mode;
        }
        return { kind: "begin", ...(mode !== undefined && { mode }), ...transOpt(ctx), span: spanFrom(start, ctx) };
      }
      case "commit":
      case "end":
        return {
          kind: "commit",
          ...(tok.value === "end" && { end: true as const }),
          ...transOpt(ctx),
          span: spanFrom(start, ctx),
        };
      case "rollback": {
        const trans = transOpt(ctx);
        if (!eatWord(ctx, "to")) return { kind: "rollback", ...trans, span: spanFrom(start, ctx) };
        const to = savepointName(ctx);
        return { kind: "rollback", ...trans, to, span: spanFrom(start, ctx) };
      }
      case "savepoint":
        return { kind: "savepoint", name: nm(ctx, "a savepoint name"), span: spanFrom(start, ctx) };
      case "release":
        return { kind: "release", ...savepointName(ctx), span: spanFrom(start, ctx) };
      case "attach": {
        const database = eatWord(ctx, "database");
        const file = expr(ctx);
        expectWord(ctx, "as");
        const schema = expr(ctx);
        const key = eatWord(ctx, "key") ? expr(ctx) : undefined;
        return {
          kind: "attach",
          ...(database && { database: true as const }),
          file,
          schema,
          ...(key !== undefined && { key }),
          span: spanFrom(start, ctx),
        };
      }
      case "detach": {
        const database = eatWord(ctx, "database");
        const schema = expr(ctx);
        return { kind: "detach", ...(database && { database: true as const }), schema, span: spanFrom(start, ctx) };
      }
      case "vacuum": {
        const schema = !isWord(ctx.peek(), "into") && isNm(ctx) ? nm(ctx) : undefined;
        const into = eatWord(ctx, "into") ? expr(ctx) : undefined;
        return {
          kind: "vacuum",
          ...(schema !== undefined && { schema }),
          ...(into !== undefined && { into }),
          span: spanFrom(start, ctx),
        };
      }
      case "analyze":
      case "reindex": {
        const name = isNm(ctx) ? fullname(ctx, "a name") : undefined;
        return {
          kind: tok.value as "analyze" | "reindex",
          ...(name !== undefined && { name }),
          span: spanFrom(start, ctx),
        };
      }
      case "explain": {
        const queryPlan = eatWord(ctx, "query");
        if (queryPlan) expectWord(ctx, "plan");
        // `cmd` follows: no second EXPLAIN (it isn't a statement word there).
        if (isWord(ctx.peek(), "explain")) return expected(ctx, "a statement");
        const stmt = kit.statement(ctx) as Exclude<Statement, { kind: "explain" }>;
        return { kind: "explain", ...(queryPlan && { queryPlan: true as const }), stmt, span: spanFrom(start, ctx) };
      }
    }
    return expected(ctx, "a statement");
  };

  return { statement };
};
