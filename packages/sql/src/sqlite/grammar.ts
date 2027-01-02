// The SQLite 3.55 expression grammar (3.39 accepted too: what either engine
// accepts parses), and the roots over the DDL rules of tables.ts, the query
// rules of select.ts, the session statements of session.ts and the DML of
// dml.ts: `statement`, `statements` (`sqlite.parse`), `statementsDiagnosis`
// (`sqlite.diagnose`, recovering per statement) and `script`
// (`sqlite.parseScript`), which raise each statement's pending checks before
// the next statement is read. Public only through `@parser-kit/sql/sqlite`.
//
// SQLite's own grammar (`parse.y`, an LALR grammar) gives expressions a flat
// precedence table (`%left`, `%right`), so this is one precedence-climbing
// loop over that table (`BP`), checked against both engines' bytecode for
// every operator pair (the oracle's precedence check). It is written by hand,
// as MySQL's upper layers are, so each nesting level costs few stack frames.
// The rules that aren't plain binary operators follow `parse.y`'s conflict
// resolution:
//
// - an infix form that starts with NOT (NOT LIKE, NOT BETWEEN, NOT IN, NOT
//   NULL) binds on its left as NOT does (3), its right operand as the form's
//   own level (4) says;
// - LIKE's pattern and ESCAPE expression, and BETWEEN's high bound, are read
//   at 5; BETWEEN's low bound at 3 (anything but a top-level AND or OR);
// - IS [NOT] [DISTINCT FROM] takes a right operand at 5, so `a IS NOT NULL +
//   1` is `a IS NOT (NULL + 1)`;
// - prefix NOT reads its operand at 3 and prefix `-` `+` `~` at 12.
//
// The expression rules never backtrack: every decision peeks at tokens. That
// keeps the pending checks exact (below), and a test holds the file to it.
//
// Four refusals SQLite makes in a parser action, when it reduces a term,
// which it does only after reading the next token (and only when that token
// can follow): a misplaced digit separator (`separatorError`), `?0`, `#` and
// a digit, and an IN list whose items don't match a row value's size. Each
// term records a pending check with the start of the token after it; the root
// raises the first whose follower comes before the parse's own error (an
// error at the follower itself wins), or the first if nothing else failed.

import {
  defineGrammar,
  type Grammar,
  makeRule,
  ParseError,
  type Position,
  type Rule,
  type Span,
} from "@parser-kit/core";
import { buildDml, DML_WORDS, type DmlStmt } from "./dml";
import {
  createSqliteLexer,
  type NameQuote,
  offsetOf,
  quoteOf,
  rawName,
  type SqliteTokenType,
  scriptScanOf,
  separatorError,
} from "./lexer";
import type { DotCommand, ScriptScan } from "./script";
import { buildQueries, type Over, type Query, startsQuery } from "./select";
import { buildSession, SESSION_WORDS, type SessionStmt } from "./session";
import { buildStatements, type TableStmt } from "./tables";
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
  windowKeyword,
} from "./tokens";

// --- the AST ---

/** How a name part was quoted: as a quoted name, or (in a qualified name) as a string. */
export type Quote = NameQuote | "'";

/**
 * A name of one to three parts (`a`, `t.a`, `main.t.a`). `quotes` keeps each
 * part's quote (null for a bare part), present only when some part was
 * quoted: SQLite gives quotes meaning (an unknown `"x"` falls back to the
 * string `'x'` where DQS is on, and a bare `true` is the constant where
 * `"true"` is a column), so a parsed name prints in its own style.
 */
export interface QualifiedName {
  parts: string[];
  quotes?: (Quote | null)[];
  /**
   * Where the name was written, set on a FROM table's name and an INSERT,
   * UPDATE or DELETE target (absent elsewhere; an expression `name` node has
   * its own).
   */
  span?: Span;
}

/** A CAST type (L4 reuses it for column types): words as written, and up to two signed numbers. */
export interface TypeName {
  kind: "typeName";
  /** The words, unquoted. */
  words: string[];
  /** Each word's quote (null for a bare word), present only when some word was quoted. */
  quotes?: (Quote | null)[];
  /** `(n)` or `(n, m)`: signed numbers as written, a sign joined to its number (`+1`, `-0x10`). */
  size?: string[];
  span: Span;
}

/** An ORDER BY item: in a call, a CREATE INDEX column, a table PRIMARY KEY or UNIQUE list, a query or window. */
export interface OrderItem {
  expr: Expr;
  direction?: "asc" | "desc";
  nulls?: "first" | "last";
}

export type Expr =
  | ({ kind: "name"; span: Span } & QualifiedName)
  /** As written: `1_000`, `0x1F`, `1.`, `.5e3`. */
  | { kind: "number"; raw: string; span: Span }
  | { kind: "string"; value: string; span: Span }
  /** `x'…'`: the hex digits as written. */
  | { kind: "blob"; hex: string; span: Span }
  | { kind: "null"; span: Span }
  | { kind: "currentTime"; name: "current_time" | "current_date" | "current_timestamp"; span: Span }
  /** As written: `?`, `?1`, `:a`, `@a`, `$a::b(c)`, `#a`. */
  | { kind: "param"; text: string; span: Span }
  | { kind: "unary"; op: "-" | "+" | "~" | "not"; operand: Expr; span: Span }
  /**
   * `op` as written for symbols (`=` and `==`, `!=` and `<>` kept apart), lower
   * case for words: `or`, `and`, `is`, `is not`, `is distinct from`, `is not
   * distinct from`.
   */
  | { kind: "binary"; op: string; left: Expr; right: Expr; span: Span }
  | {
      kind: "like";
      op: "like" | "glob" | "regexp" | "match";
      not?: true;
      operand: Expr;
      pattern: Expr;
      escape?: Expr;
      span: Span;
    }
  | { kind: "between"; not?: true; operand: Expr; low: Expr; high: Expr; span: Span }
  | { kind: "in"; not?: true; operand: Expr; list: Expr[]; span: Span }
  /** `x IN t`, `x IN s.t`, and with `args` the table-valued function `x IN f(args)`. */
  | { kind: "inTable"; not?: true; operand: Expr; table: QualifiedName; args?: Expr[]; span: Span }
  /** `x ISNULL`, `x NOTNULL`, `x NOT NULL` (`x IS NULL` is a `binary` IS with a NULL operand). */
  | { kind: "nullTest"; operand: Expr; form: "isnull" | "notnull" | "not null"; span: Span }
  | { kind: "collate"; operand: Expr; collation: string; quote?: Quote; span: Span }
  | { kind: "cast"; expr: Expr; type?: TypeName; span: Span }
  | { kind: "case"; operand?: Expr; whens: { when: Expr; result: Expr }[]; else?: Expr; span: Span }
  /** `(a, b, …)`: two items or more. */
  | { kind: "row"; items: Expr[]; span: Span }
  | { kind: "raise"; action: "ignore" | "rollback" | "abort" | "fail"; message?: Expr; span: Span }
  | {
      kind: "call";
      /** One part: SQLite has no qualified function names. */
      name: string;
      quote?: NameQuote;
      args: Expr[];
      /** `f(*)`. */
      star?: true;
      quantifier?: "distinct" | "all";
      orderBy?: OrderItem[];
      /** `FILTER (WHERE …)`. */
      filter?: Expr;
      /** `OVER name` or `OVER (spec)` (L5). */
      over?: Over;
      span: Span;
    }
  /** `(query)` (L5). */
  | { kind: "subquery"; query: Query; span: Span }
  /** `EXISTS (query)`; NOT EXISTS is a `unary` NOT around it. */
  | { kind: "exists"; query: Query; span: Span }
  /** `x [NOT] IN (query)`. */
  | { kind: "inSelect"; not?: true; operand: Expr; query: Query; span: Span };

export type ExprKind = Expr["kind"];

/** Every statement the grammar reads: the DDL and queries (tables.ts), the session statements (session.ts) and the DML and triggers (dml.ts). */
export type Stmt = TableStmt | SessionStmt | DmlStmt;

// --- binding powers ---

/** `parse.y`'s precedence levels, loosest first. The printer's table (print/levels.ts) is built from these. */
export const BP = {
  or: 1,
  and: 2,
  /** Prefix NOT, and the left side of the infix forms that start with NOT. */
  not: 3,
  /** `=` `==` `!=` `<>`, IS, LIKE and friends, BETWEEN, IN, ISNULL, NOTNULL. */
  equality: 4,
  /** `<` `<=` `>` `>=`. */
  comparison: 5,
  /** `&` `|` `<<` `>>`. */
  bit: 7,
  additive: 8,
  multiplicative: 9,
  /** `||` `->` `->>`. */
  concat: 10,
  collate: 11,
  /** Prefix `-` `+` `~`. */
  unary: 12,
} as const;

/** The plain binary operators (all left-associative) and their levels. */
export const BINARY_BP: Readonly<Record<string, number>> = {
  or: BP.or,
  and: BP.and,
  "=": BP.equality,
  "==": BP.equality,
  "!=": BP.equality,
  "<>": BP.equality,
  "<": BP.comparison,
  "<=": BP.comparison,
  ">": BP.comparison,
  ">=": BP.comparison,
  "&": BP.bit,
  "|": BP.bit,
  "<<": BP.bit,
  ">>": BP.bit,
  "+": BP.additive,
  "-": BP.additive,
  "*": BP.multiplicative,
  "/": BP.multiplicative,
  "%": BP.multiplicative,
  "||": BP.concat,
  "->": BP.concat,
  "->>": BP.concat,
  is: BP.equality,
  "is not": BP.equality,
  "is distinct from": BP.equality,
  "is not distinct from": BP.equality,
};

const LIKE_OPS = ["like", "glob", "regexp", "match"] as const;
const RAISE_ACTIONS = ["ignore", "rollback", "abort", "fail"] as const;

// --- pending checks ---

/** A refusal SQLite raises as it reduces a term: it fires once the token after the term (`follower`) is read. */
interface Pending {
  message: string;
  start: Position;
  end: Position;
  /** Where the token after the term starts (the end of the input when there is none). */
  follower: Position;
  /**
   * Whether this check's action overwrites a message already set by an
   * action that ran on the same follower token (SQLite keeps the last message
   * its actions set while one token is processed): L5's checks. The others
   * yield to an earlier one there.
   */
  overrides: boolean;
}

const pendingChecks = new WeakMap<Ctx, Pending[]>();

/**
 * How many parameters got a number in a parse (SQLite's `nVar`): every one but
 * `?0` / `?00` and `?N` past the limit, which `sqlite3ExprAssignVarNumber`
 * refuses before numbering. CREATE VIEW's rule reads it.
 */
const numbered = new WeakMap<Ctx, number>();
const VARIABLE_LIMIT = 32766;

const before = (a: Position, b: Position) => a.row < b.row || (a.row === b.row && a.col < b.col);

/**
 * Where the end of the input follows a term. SQLite ends a statement with a
 * virtual `;`, which follows the term only where the expression can end: a
 * check there fires when the parse succeeds, and any error wins over it.
 */
const END: Position = { row: Number.POSITIVE_INFINITY, col: Number.POSITIVE_INFINITY };

/**
 * Records a check on the term just read, once the token after it is lexed (a
 * lexer error there throws first, and wins, as in SQLite).
 */
const pend = (ctx: Ctx, message: string, span: Span, overrides = false): void => {
  const next = ctx.peek();
  const follower = next === null ? END : next.position.start;
  let list = pendingChecks.get(ctx);
  if (list === undefined) pendingChecks.set(ctx, (list = []));
  list.push({ message, start: span.start, end: span.end, follower, overrides });
};

/**
 * SQLite ends the input with a virtual `;`. Inside a trigger body that `;`
 * ends the step, so the actions it reduces run and the checks pending on the
 * end fire before the parse fails for want of END (`incomplete input`): they
 * move to just before the end of the text (L6).
 */
const endStepAtEnd = (ctx: Ctx): void => {
  if (ctx.peek() !== null) return;
  const end = ctx.lastEnd();
  const atEnd: Position = { row: end.row, col: end.col - 0.5 };
  for (const check of pendingChecks.get(ctx) ?? []) if (check.follower === END) check.follower = atEnd;
};

const sameFollower = (a: Pending, b: Pending) => !before(a.follower, b.follower) && !before(b.follower, a.follower);

/**
 * Runs `parse`, then raises what SQLite would report: the first pending check
 * whose follower comes before the parse's own error (or the first at all when
 * the parse succeeded), else that error. Among checks with that same
 * follower, the last one recorded with `overrides` wins over the first.
 */
const withPendingChecks = <T>(ctx: Ctx, parse: () => T): T => {
  let value: T | undefined;
  let error: ParseError | undefined;
  try {
    value = parse();
  } catch (caught) {
    if (!(caught instanceof ParseError)) throw caught;
    error = caught;
  }
  const pending = (pendingChecks.get(ctx) ?? []).sort((a, b) =>
    before(a.follower, b.follower) ? -1 : before(b.follower, a.follower) ? 1 : 0,
  );
  pendingChecks.delete(ctx);
  const failedAt = error?.start;
  const at =
    failedAt === undefined
      ? pending.length > 0
        ? 0
        : -1
      : pending.findIndex((check) => before(check.follower, failedAt));
  if (at >= 0) {
    // The sort is stable, so the checks raised on that same token follow in the order they were recorded: an
    // overriding one replaces the message so far, a plain one never does.
    let chosen = pending[at]!;
    for (let i = at + 1; i < pending.length && sameFollower(pending[i]!, chosen); i++) {
      if (pending[i]!.overrides) chosen = pending[i]!;
    }
    throw new ParseError(chosen.message, chosen.start, chosen.end);
  }
  if (error !== undefined) throw error;
  return value as T;
};

// --- the grammar ---

export interface SqliteGrammar {
  /** One expression and the end of input. */
  expression: Grammar<Expr, SqliteTokenType>;
  /** The expression rule itself, for statement rules built on it; its pending checks are the root's to raise. */
  expr: Rule<Expr, SqliteTokenType>;
  /** One statement, an optional `;`, and the end of input. */
  statement: Grammar<Stmt, SqliteTokenType>;
  /** Statements separated by `;`; empty statements are skipped. Each statement's checks are raised before the next is read. */
  statements: Grammar<Stmt[], SqliteTokenType>;
  /**
   * A sqlite3 CLI script: `statements`, with the CLI's dot-command lines as
   * items of their own and its `#` lines as comments (script.ts). A diagnosis
   * reports one error per failed statement and resumes after the statement's
   * end as `sqlite3_complete` finds it (for a trigger, the `;` after its END).
   */
  script: Grammar<ScriptItem[], SqliteTokenType>;
  /**
   * `statements` for a diagnosis (`sqlite.diagnose`): it reports one error per
   * failed statement and resumes after the statement's end as
   * `sqlite3_complete` finds it (for a trigger, the `;` after its END), as
   * `script` does, with no CLI lines. Its lexer reads the whole input first,
   * so `statements` stays the one `parse` uses.
   */
  statementsDiagnosis: Grammar<Stmt[], SqliteTokenType>;
}

/** What a script holds, in source order: statements and CLI dot-commands. */
export type ScriptItem = Stmt | DotCommand;

let built: SqliteGrammar | undefined;

/** The grammar, built on first use and kept (SQLite has no modes). */
export const createSqliteGrammar = (): SqliteGrammar => {
  if (built === undefined) built = buildGrammar();
  return built;
};

const spanFrom = (start: Position, ctx: Ctx): Span => ({ start, end: ctx.lastEnd() });

/** A quote list, or undefined when every entry is null. */
const quotesOf = (quotes: (Quote | null)[]): (Quote | null)[] | undefined =>
  quotes.some((quote) => quote !== null) ? quotes : undefined;

/** The quote a name token was written with: a quoted name's, a string's, or null when bare. */
const tokenQuote = (tok: Tok): Quote | null =>
  tok.type === "string" ? "'" : tok.type === "qident" ? quoteOf(tok)! : null;

/** How many terms an IN operand or list item has: a row value's size, else 1. */
const termsOf = (e: Expr): number => (e.kind === "row" ? e.items.length : 1);

/** A number term's check: a misplaced digit separator, raised as the term is reduced. */
const numberChecks = (ctx: Ctx, tok: Tok, span: Span): void => {
  const message = separatorError(tok.value);
  if (message !== null) pend(ctx, message, span);
};

/**
 * The first of a script's breaks (`scanScript`, in offset order) strictly between `start` and `end`, found by a
 * binary search: a scan from the first break for every statement would be quadratic in a script's size.
 */
const breakInside = <B extends { offset: number }>(breaks: readonly B[] | undefined, start: number, end: number) => {
  if (breaks === undefined) return undefined;
  let [low, high] = [0, breaks.length];
  while (low < high) {
    const mid = (low + high) >> 1;
    if (breaks[mid]!.offset > start) high = mid;
    else low = mid + 1;
  }
  const found = breaks[low];
  return found !== undefined && found.offset < end ? found : undefined;
};

/**
 * A scan's statement ends as a set, built once per scan: rebuilding it for every statement that fails would make
 * recovery quadratic in a script's size.
 */
const endSets = new WeakMap<ScriptScan, ReadonlySet<number>>();
const NO_ENDS: ReadonlySet<number> = new Set();
const endsOf = (scan: ScriptScan | undefined): ReadonlySet<number> => {
  if (scan === undefined) return NO_ENDS;
  let ends = endSets.get(scan);
  if (ends === undefined) {
    ends = new Set(scan.ends);
    endSets.set(scan, ends);
  }
  return ends;
};

const buildGrammar = (): SqliteGrammar => {
  const lexers = createSqliteLexer();
  // The query rules (select.ts) and the DDL's column list, built below; the closures read them at parse time.
  const queries = buildQueries({
    expr: (ctx) => climb(ctx, 0),
    orderItem: (ctx) => orderItem(ctx),
    pend,
    columnList: (ctx) => ddl.columnList(ctx),
  });

  const exprList = (ctx: Ctx): Expr[] => {
    const items = [climb(ctx, 0)];
    while (eatPunc(ctx, ",")) items.push(climb(ctx, 0));
    return items;
  };
  /** `( [expr, …] )`, the cursor on `(`: an empty list is allowed. */
  const optionalList = (ctx: Ctx): Expr[] => {
    expectPunc(ctx, "(");
    if (eatPunc(ctx, ")")) return [];
    const items = exprList(ctx);
    expectPunc(ctx, ")");
    return items;
  };

  /** A name part: a quoted name, a string, or a word `position` doesn't refuse. */
  const readPart = (ctx: Ctx, position: "qualifier" | "member" | "intable"): { name: string; quote: Quote | null } => {
    const tok = ctx.peek();
    if (tok === null || !(tok.type === "string" || nameAt(ctx, position))) return expected(ctx, "a name");
    ctx.next();
    return { name: nameText(tok), quote: tokenQuote(tok) };
  };

  /** The parts after a first part: `.name`, up to `max` parts in all. */
  const restOfName = (ctx: Ctx, first: { name: string; quote: Quote | null }, max: number): QualifiedName => {
    const parts = [first.name];
    const quotes = [first.quote];
    while (parts.length < max && isPunc(ctx.peek(), ".")) {
      ctx.next();
      const part = readPart(ctx, "member");
      parts.push(part.name);
      quotes.push(part.quote);
    }
    const q = quotesOf(quotes);
    return q === undefined ? { parts } : { parts, quotes: q };
  };

  /** A signed number in a type's size: INTEGER or FLOAT (no digit separators: `parse.y`'s `number`), with a sign. */
  const signedNumber = (ctx: Ctx): string => {
    let sign = "";
    if (isOp(ctx.peek(), "+", "-")) sign = ctx.next()!.value;
    const tok = ctx.peek();
    if (tok === null || tok.type !== "number" || tok.value.includes("_")) return expected(ctx, "a number");
    ctx.next();
    return sign + tok.value;
  };

  /** A CAST type: words (`ids`), then `(n)` or `(n, m)`. None at all is allowed (`CAST(x AS)`). */
  const typeName = (ctx: Ctx): TypeName | undefined => {
    const start = ctx.position();
    const words: string[] = [];
    const quotes: (Quote | null)[] = [];
    for (;;) {
      const tok = ctx.peek();
      if (tok === null || !(tok.type === "string" || nameAt(ctx, "type"))) break;
      ctx.next();
      words.push(nameText(tok));
      quotes.push(tokenQuote(tok));
    }
    if (words.length === 0) return undefined;
    let size: string[] | undefined;
    if (eatPunc(ctx, "(")) {
      size = [signedNumber(ctx)];
      if (eatPunc(ctx, ",")) size.push(signedNumber(ctx));
      expectPunc(ctx, ")");
    }
    const q = quotesOf(quotes);
    return {
      kind: "typeName",
      words,
      ...(q !== undefined && { quotes: q }),
      ...(size !== undefined && { size }),
      span: spanFrom(start, ctx),
    };
  };

  /** A call's arguments and what follows them, the cursor after the name. */
  const callRest = (ctx: Ctx, start: Position, nameTok: Tok): Expr => {
    expectPunc(ctx, "(");
    const head = {
      kind: "call" as const,
      name: nameText(nameTok),
      ...(nameTok.type === "qident" && { quote: quoteOf(nameTok)! }),
    };
    let call: Expr & { kind: "call" };
    if (isOp(ctx.peek(), "*")) {
      ctx.next();
      expectPunc(ctx, ")");
      call = { ...head, args: [], star: true, span: spanFrom(start, ctx) };
    } else {
      let quantifier: "distinct" | "all" | undefined;
      if (isWord(ctx.peek(), "distinct", "all")) quantifier = ctx.next()!.value as "distinct" | "all";
      const args = isPunc(ctx.peek(), ")") || isWord(ctx.peek(), "order") ? [] : exprList(ctx);
      let orderBy: OrderItem[] | undefined;
      if (eatWord(ctx, "order")) {
        expectWord(ctx, "by");
        orderBy = [orderItem(ctx)];
        while (eatPunc(ctx, ",")) orderBy.push(orderItem(ctx));
      }
      expectPunc(ctx, ")");
      call = {
        ...head,
        args,
        ...(quantifier !== undefined && { quantifier }),
        ...(orderBy !== undefined && { orderBy }),
        span: spanFrom(start, ctx),
      };
    }
    if (isWord(ctx.peek(), "filter") && windowKeyword(ctx)) {
      ctx.next();
      ctx.next();
      expectWord(ctx, "where");
      const filter = climb(ctx, 0);
      expectPunc(ctx, ")");
      call = { ...call, filter, span: spanFrom(start, ctx) };
    }
    if (isWord(ctx.peek(), "over") && windowKeyword(ctx)) {
      ctx.next();
      const over = queries.over(ctx);
      call = { ...call, over, span: spanFrom(start, ctx) };
      // sqlite3WindowAttach, then sqlite3ExprAddFunctionOrderBy, as the call is reduced; each overrides.
      if (call.quantifier === "distinct") pend(ctx, "DISTINCT is not supported for window functions", call.span, true);
      if (call.orderBy !== undefined && call.args.length > 0) {
        pend(ctx, `ORDER BY may not be used with non-aggregate ${rawName(nameTok)}()`, call.span, true);
      }
    }
    return call;
  };

  const orderItem = (ctx: Ctx): OrderItem => {
    const expr = climb(ctx, 0);
    const item: OrderItem = { expr };
    if (isWord(ctx.peek(), "asc", "desc")) item.direction = ctx.next()!.value as "asc" | "desc";
    if (isWord(ctx.peek(), "nulls")) {
      ctx.next();
      const tok = ctx.peek();
      if (!isWord(tok, "first", "last")) return expected(ctx, "FIRST or LAST");
      ctx.next();
      item.nulls = tok.value as "first" | "last";
    }
    return item;
  };

  /** A primary: a literal, a parameter, a name or call, or a parenthesised, CAST, CASE or RAISE form. */
  const atom = (ctx: Ctx): Expr => {
    const start = ctx.position();
    const tok = ctx.peek();
    if (tok === null) return expected(ctx, "an expression");
    switch (tok.type) {
      case "number": {
        ctx.next();
        const node: Expr = { kind: "number", raw: tok.value, span: spanFrom(start, ctx) };
        numberChecks(ctx, tok, node.span);
        return node;
      }
      case "string":
        ctx.next();
        if (isPunc(ctx.peek(), ".")) return name(ctx, start, { name: tok.value, quote: "'" });
        return { kind: "string", value: tok.value, span: spanFrom(start, ctx) };
      case "blob":
        ctx.next();
        return { kind: "blob", hex: tok.value, span: spanFrom(start, ctx) };
      case "param": {
        ctx.next();
        const node: Expr = { kind: "param", text: tok.value, span: spanFrom(start, ctx) };
        if (/^#[0-9]/.test(tok.value)) pend(ctx, `near "${tok.value}": syntax error`, node.span);
        else if (/^\?0+$/.test(tok.value)) pend(ctx, "variable number must be between ?1 and ?32766", node.span);
        else if (!/^\?\d+$/.test(tok.value) || Number(tok.value.slice(1)) <= VARIABLE_LIMIT) {
          numbered.set(ctx, (numbered.get(ctx) ?? 0) + 1);
        }
        return node;
      }
      case "qident":
        ctx.next();
        if (isPunc(ctx.peek(), "(")) return callRest(ctx, start, tok);
        return name(ctx, start, { name: tok.value, quote: quoteOf(tok)! });
      case "punc":
        if (tok.value === "(") {
          ctx.next();
          if (startsQuery(ctx.peek())) {
            const query = queries.query(ctx);
            expectPunc(ctx, ")");
            return { kind: "subquery", query, span: spanFrom(start, ctx) };
          }
          const first = climb(ctx, 0);
          if (!isPunc(ctx.peek(), ",")) {
            expectPunc(ctx, ")");
            return first;
          }
          const items = [first];
          while (eatPunc(ctx, ",")) items.push(climb(ctx, 0));
          expectPunc(ctx, ")");
          return { kind: "row", items, span: spanFrom(start, ctx) };
        }
        break;
      case "ident":
        switch (tok.value) {
          case "null":
            ctx.next();
            return { kind: "null", span: spanFrom(start, ctx) };
          case "current_time":
          case "current_date":
          case "current_timestamp":
            ctx.next();
            return { kind: "currentTime", name: tok.value, span: spanFrom(start, ctx) };
          case "cast": {
            ctx.next();
            expectPunc(ctx, "(");
            const expr = climb(ctx, 0);
            expectWord(ctx, "as");
            const type = typeName(ctx);
            expectPunc(ctx, ")");
            return { kind: "cast", expr, ...(type !== undefined && { type }), span: spanFrom(start, ctx) };
          }
          case "case":
            return caseExpr(ctx, start);
          case "raise":
            return raise(ctx, start);
          case "exists": {
            // EXISTS is always the keyword (no name takes it), so SQLite fails at the token after it.
            ctx.next();
            expectPunc(ctx, "(");
            if (!startsQuery(ctx.peek())) return expected(ctx, "SELECT, VALUES or WITH");
            const query = queries.query(ctx);
            expectPunc(ctx, ")");
            return { kind: "exists", query, span: spanFrom(start, ctx) };
          }
        }
        if (isPunc(ctx.peekAhead(1), "(") && nameAt(ctx, "function")) {
          ctx.next();
          return callRest(ctx, start, tok);
        }
        if (nameAt(ctx, isPunc(ctx.peekAhead(1), ".") ? "qualifier" : "expr")) {
          ctx.next();
          return name(ctx, start, { name: nameText(tok), quote: null });
        }
        break;
    }
    return expected(ctx, "an expression");
  };

  const name = (ctx: Ctx, start: Position, first: { name: string; quote: Quote | null }): Expr => ({
    kind: "name",
    ...restOfName(ctx, first, 3),
    span: spanFrom(start, ctx),
  });

  const caseExpr = (ctx: Ctx, start: Position): Expr => {
    ctx.next();
    const operand = isWord(ctx.peek(), "when") ? undefined : climb(ctx, 0);
    const whens: { when: Expr; result: Expr }[] = [];
    do {
      expectWord(ctx, "when");
      const when = climb(ctx, 0);
      expectWord(ctx, "then");
      whens.push({ when, result: climb(ctx, 0) });
    } while (isWord(ctx.peek(), "when"));
    const otherwise = eatWord(ctx, "else") ? climb(ctx, 0) : undefined;
    expectWord(ctx, "end");
    return {
      kind: "case",
      ...(operand !== undefined && { operand }),
      whens,
      ...(otherwise !== undefined && { else: otherwise }),
      span: spanFrom(start, ctx),
    };
  };

  // RAISE(IGNORE), RAISE(ROLLBACK|ABORT|FAIL, message). 3.55 takes any
  // expression as the message; 3.39 only a name or a string, which reads as
  // the same expression.
  const raise = (ctx: Ctx, start: Position): Expr => {
    ctx.next();
    expectPunc(ctx, "(");
    const tok = ctx.peek();
    if (!isWord(tok, ...RAISE_ACTIONS)) return expected(ctx, "IGNORE, ROLLBACK, ABORT or FAIL");
    ctx.next();
    const action = tok.value as (typeof RAISE_ACTIONS)[number];
    let message: Expr | undefined;
    if (action !== "ignore") {
      expectPunc(ctx, ",");
      message = climb(ctx, 0);
    }
    expectPunc(ctx, ")");
    return { kind: "raise", action, ...(message !== undefined && { message }), span: spanFrom(start, ctx) };
  };

  /** A prefix operator and its operand, or an atom. */
  const unary = (ctx: Ctx): Expr => {
    const start = ctx.position();
    const tok = ctx.peek();
    if (isWord(tok, "not")) {
      ctx.next();
      return { kind: "unary", op: "not", operand: climb(ctx, BP.not), span: spanFrom(start, ctx) };
    }
    if (isOp(tok, "-", "+", "~")) {
      const op = ctx.next()!.value as "-" | "+" | "~";
      return { kind: "unary", op, operand: climb(ctx, BP.unary), span: spanFrom(start, ctx) };
    }
    return atom(ctx);
  };

  /** What the token at the cursor continues an expression with, and its left binding power; null for nothing. */
  const operatorAt = (ctx: Ctx): { bp: number; kind: string } | null => {
    const tok = ctx.peek();
    if (tok === null) return null;
    if (tok.type === "op") {
      const bp = BINARY_BP[tok.value];
      return bp === undefined ? null : { bp, kind: "binary" };
    }
    if (tok.type !== "ident") return null;
    switch (tok.value) {
      case "or":
      case "and":
        return { bp: BINARY_BP[tok.value]!, kind: "binary" };
      case "is":
        return { bp: BP.equality, kind: "is" };
      case "like":
      case "glob":
      case "regexp":
      case "match":
        return { bp: BP.equality, kind: "like" };
      case "between":
        return { bp: BP.equality, kind: "between" };
      case "in":
        return { bp: BP.equality, kind: "in" };
      case "isnull":
      case "notnull":
        return { bp: BP.equality, kind: "nullTest" };
      case "collate":
        return { bp: BP.collate, kind: "collate" };
      case "not": {
        const next = ctx.peekAhead(1);
        if (isWord(next, ...LIKE_OPS)) return { bp: BP.not, kind: "like" };
        if (isWord(next, "between")) return { bp: BP.not, kind: "between" };
        if (isWord(next, "in")) return { bp: BP.not, kind: "in" };
        if (isWord(next, "null")) return { bp: BP.not, kind: "nullTest" };
        return null;
      }
    }
    return null;
  };

  /** Precedence climbing from `min`: every operator read binds at least that tightly. */
  const climb = (ctx: Ctx, min: number): Expr => {
    // A node's span starts where its left operand's text does, a parenthesis included.
    const start = ctx.position();
    let left = unary(ctx);
    for (let found = operatorAt(ctx); found !== null && found.bp >= min; found = operatorAt(ctx)) {
      left = continueWith(ctx, start, left, found.kind);
    }
    return left;
  };

  const continueWith = (ctx: Ctx, start: Position, left: Expr, kind: string): Expr => {
    const not = eatWord(ctx, "not");
    const tok = ctx.next()!;
    switch (kind) {
      case "binary": {
        const bp = BINARY_BP[tok.value]!;
        return { kind: "binary", op: tok.value, left, right: climb(ctx, bp + 1), span: spanFrom(start, ctx) };
      }
      case "is": {
        let op = "is";
        if (eatWord(ctx, "not")) op += " not";
        if (eatWord(ctx, "distinct")) {
          expectWord(ctx, "from");
          op += " distinct from";
        }
        return { kind: "binary", op, left, right: climb(ctx, BP.comparison), span: spanFrom(start, ctx) };
      }
      case "like": {
        const pattern = climb(ctx, BP.comparison);
        const escapeExpr = eatWord(ctx, "escape") ? climb(ctx, BP.comparison) : undefined;
        return {
          kind: "like",
          op: tok.value as (typeof LIKE_OPS)[number],
          ...(not && { not: true as const }),
          operand: left,
          pattern,
          ...(escapeExpr !== undefined && { escape: escapeExpr }),
          span: spanFrom(start, ctx),
        };
      }
      case "between": {
        const low = climb(ctx, BP.not);
        // An OR after the low bound: SQLite's LALR parser reads the whole OR
        // chain into the bound before it misses the AND, so the error is at
        // the token after the chain (`a between b or c and d from` fails at
        // `from`). Read it the same way, to fail where SQLite does.
        while (isWord(ctx.peek(), "or")) {
          ctx.next();
          climb(ctx, BP.or + 1);
        }
        expectWord(ctx, "and");
        const high = climb(ctx, BP.comparison);
        return {
          kind: "between",
          ...(not && { not: true as const }),
          operand: left,
          low,
          high,
          span: spanFrom(start, ctx),
        };
      }
      case "in":
        return inRest(ctx, start, left, not);
      case "nullTest": {
        const form = not ? "not null" : (tok.value as "isnull" | "notnull");
        return { kind: "nullTest", operand: left, form, span: spanFrom(start, ctx) };
      }
      case "collate": {
        const collation = ctx.peek();
        if (collation === null || !(collation.type === "string" || nameAt(ctx, "collation"))) {
          return expected(ctx, "a collation name");
        }
        ctx.next();
        const quote = tokenQuote(collation);
        return {
          kind: "collate",
          operand: left,
          collation: nameText(collation),
          ...(quote !== null && { quote }),
          span: spanFrom(start, ctx),
        };
      }
    }
    throw new Error(`unknown operator kind ${kind}`);
  };

  /** After IN: a list, a table, or a table-valued function, then the IN-terms check. */
  const inRest = (ctx: Ctx, start: Position, operand: Expr, not: boolean): Expr => {
    const notField = not ? { not: true as const } : {};
    if (isPunc(ctx.peek(), "(") && startsQuery(ctx.peekAhead(1))) {
      ctx.next();
      const query = queries.query(ctx);
      expectPunc(ctx, ")");
      return { kind: "inSelect", ...notField, operand, query, span: spanFrom(start, ctx) };
    }
    if (isPunc(ctx.peek(), "(")) {
      const list = optionalList(ctx);
      const node: Expr = { kind: "in", ...notField, operand, list, span: spanFrom(start, ctx) };
      const expectedTerms = termsOf(operand);
      // A list of one subquery is an IN-subquery to 3.55 (no terms check); 3.39 checks it, but the union rule
      // follows 3.55.
      const lone = list.length === 1 && list[0]!.kind === "subquery";
      if (expectedTerms > 1 && !lone) {
        const bad = list.find((item) => termsOf(item) !== expectedTerms);
        if (bad !== undefined) {
          const n = termsOf(bad);
          pend(ctx, `IN(...) element has ${n} term${n === 1 ? "" : "s"} - expected ${expectedTerms}`, node.span);
        }
      }
      return node;
    }
    const table = restOfName(ctx, readPart(ctx, "intable"), 2);
    const args = isPunc(ctx.peek(), "(") ? optionalList(ctx) : undefined;
    return {
      kind: "inTable",
      ...notField,
      operand,
      table,
      ...(args !== undefined && { args }),
      span: spanFrom(start, ctx),
    };
  };

  const expr = makeRule<Expr, SqliteTokenType>({
    parse: (ctx) => climb(ctx, 0),
    first: () => [],
    expected: () => "an expression",
  });

  const expression = defineGrammar<SqliteTokenType, Rule<Expr, SqliteTokenType>>({
    lexer: lexers.parseLexer,
    root: makeRule<Expr, SqliteTokenType>({
      parse: (ctx) =>
        withPendingChecks(ctx, () => {
          const value = climb(ctx, 0);
          if (!ctx.eof()) return expected(ctx, "the end of the expression");
          return value;
        }),
      first: () => [],
      expected: () => "an expression",
    }),
    errorReporting: { propagateLexerErrors: true },
    strictDelimited: true,
  });

  const ddl = buildStatements({
    expr: (ctx) => climb(ctx, 0),
    orderItem,
    pend,
    numberChecks,
    query: (ctx) => queries.query(ctx),
    numberedParameters: (ctx) => numbered.get(ctx) ?? 0,
    trigger: (ctx, start, temp) => dml.createTrigger(ctx, start, temp),
  });
  const dml = buildDml({
    expr: (ctx) => climb(ctx, 0),
    orderItem,
    pend,
    numberedParameters: (ctx) => numbered.get(ctx) ?? 0,
    endStepAtEnd,
    queries,
  });

  /** The statement dispatch: a session word to session.ts, INSERT / REPLACE / UPDATE / DELETE (also after WITH) to dml.ts (L6), SELECT, VALUES or WITH to select.ts (L5), the rest to the DDL rules. */
  const dispatch = (ctx: Ctx): Stmt => {
    const tok = ctx.peek();
    if (tok !== null && tok.type === "ident" && SESSION_WORDS.has(tok.value)) return session.statement(ctx);
    if (tok !== null && tok.type === "ident" && DML_WORDS.has(tok.value)) return dml.statement(ctx);
    if (isWord(tok, "with")) {
      // A statement's WITH, read once: INSERT, REPLACE, UPDATE or DELETE take it (L6), else the query does.
      const w = queries.withClause(ctx);
      const next = ctx.peek();
      if (next !== null && next.type === "ident" && DML_WORDS.has(next.value)) return dml.statement(ctx, w);
      if (!isWord(next, "select", "values")) return expected(ctx, "SELECT, VALUES, INSERT, REPLACE, UPDATE or DELETE");
      return { kind: "select", query: queries.query(ctx, w), span: spanFrom(w.span.start, ctx) };
    }
    if (startsQuery(tok)) {
      const start = ctx.position();
      return { kind: "select", query: queries.query(ctx), span: spanFrom(start, ctx) };
    }
    return ddl.statement(ctx);
  };
  const session = buildSession({ expr: (ctx) => climb(ctx, 0), statement: dispatch });

  /** One statement and what may follow it: `;` or the end of input, inside its own pending checks. */
  const oneStatement = (ctx: Ctx): Stmt =>
    withPendingChecks(ctx, () => {
      const stmt = dispatch(ctx);
      if (!ctx.eof() && !isPunc(ctx.peek(), ";")) return expected(ctx, "the end of the statement");
      return stmt;
    });

  const statementRoot = (parse: (ctx: Ctx) => Stmt | Stmt[], what: string) =>
    defineGrammar<SqliteTokenType, Rule<never, SqliteTokenType>>({
      lexer: lexers.parseLexer,
      root: makeRule<never, SqliteTokenType>({
        parse: (ctx) => parse(ctx) as never,
        first: () => [],
        expected: () => what,
      }),
      errorReporting: { propagateLexerErrors: true },
      strictDelimited: true,
    });

  const statement = statementRoot((ctx) => {
    const stmt = oneStatement(ctx);
    eatPunc(ctx, ";");
    if (!ctx.eof()) return expected(ctx, "the end of input");
    return stmt;
  }, "a statement") as unknown as Grammar<Stmt, SqliteTokenType>;

  const statements = statementRoot((ctx) => {
    const out: Stmt[] = [];
    for (;;) {
      while (eatPunc(ctx, ";"));
      if (ctx.eof()) return out;
      out.push(oneStatement(ctx));
    }
  }, "statements") as unknown as Grammar<Stmt[], SqliteTokenType>;

  // After an error in a statement that started at `start` (in `script` or
  // `statementsDiagnosis`), the reading
  // resumes right after the first `;` token at or after the token the error
  // is reported at (never one before the statement's start) that ends a
  // statement as `sqlite3_complete` does (for a trigger, the `;` after its
  // END; complete.c can also end one at a `;` inside a token, a TCL
  // parameter's `$a(;)`, where nothing resumes), or at a dot-command. Lexer
  // errors met on the way are dropped: the statement has its error. With no
  // such `;`, the script ends.
  const skipStatement = (ctx: Ctx, start: number | undefined, error: ParseError) => {
    let from: number | undefined;
    let ends: ReadonlySet<number> | undefined;
    for (;;) {
      let token: Tok | null;
      try {
        token = ctx.peek();
      } catch (lexError) {
        // The lexer consumes the character it refuses, so the loop goes on.
        if (lexError instanceof ParseError) continue;
        throw lexError;
      }
      if (token === null || token.type === "dotcommand") return;
      if (from === undefined) {
        ends = endsOf(scriptScanOf(token));
        from = Math.max(offsetOf(token, error.start) ?? 0, start ?? 0);
      }
      try {
        ctx.next();
      } catch (lexError) {
        if (!(lexError instanceof ParseError)) throw lexError;
        continue;
      }
      if (isPunc(token, ";")) {
        const end = offsetOf(token, token.position.end) ?? 0;
        if (end > from && ends!.has(end)) return;
      }
    }
  };

  const statementsDiagnosis = defineGrammar<SqliteTokenType, Rule<never, SqliteTokenType>>({
    lexer: lexers.recoveringParseLexer,
    root: makeRule<never, SqliteTokenType>({
      parse: (ctx) => {
        const out: Stmt[] = [];
        for (;;) {
          let start: number | undefined;
          try {
            while (eatPunc(ctx, ";"));
            const first = ctx.peek();
            if (first === null) return out as never;
            start = offsetOf(first, first.position.start);
            out.push(oneStatement(ctx));
          } catch (error) {
            if (!(error instanceof ParseError) || !ctx.report(error)) throw error;
            skipStatement(ctx, start, error);
          }
        }
      },
      first: () => [],
      expected: () => "statements",
    }),
    errorReporting: { propagateLexerErrors: true },
    strictDelimited: true,
  }) as unknown as Grammar<Stmt[], SqliteTokenType>;

  const script = defineGrammar<SqliteTokenType, Rule<never, SqliteTokenType>>({
    lexer: lexers.scriptParseLexer,
    root: makeRule<never, SqliteTokenType>({
      parse: (ctx) => {
        const out: ScriptItem[] = [];
        for (;;) {
          let start: number | undefined;
          try {
            while (eatPunc(ctx, ";"));
            const first = ctx.peek();
            if (first === null) return out as never;
            if (first.type === "dotcommand") {
              ctx.next();
              out.push({ kind: "dotCommand", text: first.value, span: first.position });
              continue;
            }
            start = offsetOf(first, first.position.start);
            const stmt = oneStatement(ctx);
            // The CLI runs what it has read at each line end where its buffer is complete (scanScript's
            // breaks), so a statement with a break inside never reaches SQLite whole: complete.c can miss a
            // trigger (`create \vtrigger …`) and end it at a `;` in its body. The statement is read; the error
            // is reported and reading goes on after it.
            const end = offsetOf(first, stmt.span.end) ?? 0;
            const inside = breakInside(scriptScanOf(first)?.breaks, start ?? 0, end);
            if (inside !== undefined) {
              const at = { row: inside.row, col: 0 };
              const error = new ParseError("a statement can't run over a sqlite3 CLI line", at, at);
              if (!ctx.report(error)) throw error;
              continue;
            }
            out.push(stmt);
          } catch (error) {
            if (!(error instanceof ParseError) || !ctx.report(error)) throw error;
            skipStatement(ctx, start, error);
          }
        }
      },
      first: () => [],
      expected: () => "a script",
    }),
    errorReporting: { propagateLexerErrors: true },
    strictDelimited: true,
  }) as unknown as Grammar<ScriptItem[], SqliteTokenType>;

  return { expression, expr, statement, statements, script, statementsDiagnosis };
};
