// MySQL's queries: SELECT, set operations, WITH, TABLE and VALUES, with their
// clauses (INTO, FROM and joins, WHERE, GROUP BY, HAVING, WINDOW, QUALIFY,
// ORDER BY, LIMIT, locking), and the window specifications the expression
// grammar's window calls use. Built by `grammar.ts` over its expression rules.
//
// The parser accepts a text exactly when either server's grammar takes it
// (8.4 or 8.0): what MySQL refuses after parsing (an unknown table, two INTO
// clauses, ALL with DISTINCT) parses. Query spellings are kept as written
// (INNER, CROSS, OUTER, AS, KEY in hints, UNION DISTINCT, LIMIT's comma form,
// FIELDS or COLUMNS after INTO OUTFILE), since the digest keeps them. What
// folds: the words MySQL's lexer reads as one token (DISTINCTROW as DISTINCT,
// SOME as ANY, JSON_TABLE's FIELDS as COLUMNS, CHAR SET as CHARACTER SET),
// INTO OUTFILE's CHARSET as CHARACTER SET (a rewrite the digest check declares,
// as for CREATE TABLE), and JSON_TABLE column types, printed as CREATE TABLE's
// types are. Chains (set operations, joins, lists)
// are loops, joins waiting for their ON on an explicit stack; parentheses and
// subqueries recurse.

import { makeRule, type Rule, type Span } from "@parser-kit/core";
import type { Expr } from "./grammar";
import type { MysqlTokenType } from "./lexer";
import { type DataType, readDataType } from "./tables";
import {
  type Ctx,
  eatPunc,
  eatWord,
  expected,
  expectPunc,
  expectWord,
  functionTokenAt,
  isNameToken,
  isOp,
  isPunc,
  isWord,
  nameBeforeParen,
  nameText,
  readCharsetName,
  readName,
  readPartAfterDot,
  type Tok,
} from "./tokens";

// The token guards narrow a token to null when they answer false; these don't.
const word = (tok: Tok | null, ...words: string[]): boolean => isWord(tok, ...words);
const punc = (tok: Tok | null, value: string): boolean => isPunc(tok, value);

// --- the AST ---

/** A query: an optional WITH, a body, and the clauses that belong to the whole query. */
export interface Query {
  kind: "query";
  with?: With;
  body: QueryBody;
  orderBy?: OrderItem[];
  limit?: Limit;
  /** FOR UPDATE / FOR SHARE / LOCK IN SHARE MODE, in source order. */
  locking: Locking[];
  /**
   * The query-level INTO, the statement root's only: after the body's clauses, ORDER BY and LIMIT,
   * and before the locking clauses, or (`afterLocking`) after them.
   */
  into?: { target: Into; afterLocking?: true };
  span: Span;
}

export type QueryBody = Select | SetOp | TableQuery | ValuesQuery | ParenQuery;

/** `( query )` as a query body: kept, so a parsed query's parentheses print as written. */
export interface ParenQuery {
  kind: "parenQuery";
  query: Query;
  span: Span;
}

export interface With {
  recursive?: true;
  /** A CTE's `span.name` is where its name was written. */
  ctes: { name: string; columns?: string[]; query: Query; span: Span & { name?: Span } }[];
  span: Span;
}

/** One SELECT. `into` is the INTO right after the items. */
export interface Select {
  kind: "select";
  /** ALL, DISTINCT (DISTINCTROW folds into it), HIGH_PRIORITY, …: lower case, in source order. */
  options: string[];
  items: SelectItem[];
  into?: Into;
  /** `FROM DUAL` is a `dual` reference alone. */
  from?: TableRef[];
  where?: Expr;
  groupBy?: GroupBy;
  having?: Expr;
  windows: NamedWindow[];
  qualify?: Expr;
  span: Span;
}

/** A select item: an expression (`*` and `t.*` are `star` expressions) and its alias. */
export interface SelectItem {
  expr: Expr;
  alias?: Alias;
  span: Span;
}

/** `[AS] name`, or for a select item `[AS] 'string'`. */
export interface Alias {
  name: string;
  as?: true;
  string?: true;
  /** Where the name (or string) was written, without AS (set by the parser). */
  span?: Span;
}

export interface GroupBy {
  items: Expr[];
  /** `WITH ROLLUP` after the items, or `ROLLUP (…)` around them (8.4). */
  rollup?: "with" | "call";
  /** `CUBE (…)` (8.4). */
  cube?: true;
}

export interface SetOp {
  kind: "setOp";
  op: "union" | "intersect" | "except";
  all?: true;
  /** DISTINCT written: the same as nothing, kept as written. */
  distinct?: true;
  left: QueryBody;
  right: QueryBody;
  span: Span;
}

/** `TABLE t`. */
export interface TableQuery {
  kind: "tableQuery";
  name: string[];
  span: Span;
}

/** `VALUES ROW(…), …`. */
export interface ValuesQuery {
  kind: "values";
  rows: { items: (Expr | DefaultKeyword)[]; span: Span }[];
  span: Span;
}

/** The DEFAULT keyword as a value: a VALUES row's item, an assignment's value (not `DEFAULT(col)`). */
export interface DefaultKeyword {
  kind: "default";
  span: Span;
}

export interface OrderItem {
  expr: Expr;
  dir?: "asc" | "desc";
}

/** LIMIT: a whole number, `?` or a stored-program variable (a name) each. */
export interface Limit {
  count: Expr;
  offset?: Expr;
  /** `LIMIT offset, count`: kept, so `?` operands keep their order. */
  comma?: true;
}

export type Locking =
  | { kind: "lockInShareMode"; span: Span }
  | { kind: "for"; mode: "update" | "share"; of?: LockingTable[]; wait?: "nowait" | "skip locked"; span: Span };

/** A table FOR UPDATE or FOR SHARE names after OF: `t`, `db.t`, with `.*` or without (table_ident_opt_wild). */
export interface LockingTable {
  name: string[];
  wild?: true;
}

export type Into =
  | { kind: "vars"; targets: Expr[]; span: Span }
  | {
      kind: "outfile";
      file: string;
      charset?: string;
      fields?: { keyword: "fields" | "columns"; options: ExportOption[] };
      lines?: ExportOption[];
      span: Span;
    }
  | { kind: "dumpfile"; file: string; span: Span };

/** A FIELDS or LINES option, in source order (MySQL takes them in any order and repeated). */
export interface ExportOption {
  kind: "terminated" | "enclosed" | "escaped" | "starting";
  optionally?: true;
  /** One string, hex or bit literal token (no N, introducer or join). */
  value: Extract<Expr, { kind: "string" | "hexString" | "bitString" }>;
}

/** A JSON_TABLE path: a string, plain, N'…' or introduced, adjacent ones joined. */
export type JsonPath = Extract<Expr, { kind: "string" }>;

export type TableRef =
  | {
      kind: "table";
      name: string[];
      partitions?: string[];
      alias?: Alias;
      hints: IndexHint[];
      /** `TABLESAMPLE SYSTEM|BERNOULLI (n)` (8.4). */
      sample?: { method: "system" | "bernoulli"; percent: Expr };
      /** `name` is where the name was written (the alias has its own span). */
      span: Span & { name?: Span };
    }
  | { kind: "derived"; lateral?: true; query: Query; alias?: Alias; columns?: string[]; span: Span }
  | { kind: "jsonTable"; doc: Expr; path: JsonPath; columns: JsonTableColumn[]; alias?: Alias; span: Span }
  | {
      kind: "join";
      type: "inner" | "left" | "right" | "straight";
      /** An inner join written `INNER JOIN` or `CROSS JOIN` (plain `JOIN` has none). */
      spelling?: "inner" | "cross";
      outer?: true;
      natural?: true;
      left: TableRef;
      right: TableRef;
      on?: Expr;
      using?: string[];
      span: Span;
    }
  | { kind: "parens"; items: TableRef[]; span: Span }
  | { kind: "oj"; ref: TableRef; span: Span }
  | { kind: "dual"; span: Span };

export interface IndexHint {
  type: "use" | "force" | "ignore";
  /** Written `KEY` rather than `INDEX`. */
  key?: true;
  for?: "join" | "order by" | "group by";
  indexes: string[];
}

export type JsonTableColumn =
  | { kind: "ordinality"; name: string }
  | {
      kind: "path";
      name: string;
      type: DataType;
      /** A COLLATE after the type. */
      collate?: string;
      exists?: true;
      path: JsonPath;
      /**
       * ON EMPTY and ON ERROR, in source order. A DEFAULT value is a literal other than NULL, or a
       * sign before a number (a unary node); anything but a string is a check (1235), so it parses.
       */
      on: { when: "empty" | "error"; action: "null" | "error" | "default"; value?: Expr }[];
    }
  | { kind: "nested"; path: JsonPath; columns: JsonTableColumn[] };

export interface NamedWindow {
  name: string;
  spec: WindowSpec;
  span: Span;
}

export interface WindowSpec {
  kind: "windowSpec";
  /** The window it builds on (`(w ORDER BY a)`). */
  name?: string;
  partitionBy?: Expr[];
  orderBy?: OrderItem[];
  frame?: Frame;
  span: Span;
}

export interface Frame {
  unit: "rows" | "range" | "groups";
  start: FrameBound;
  /** With BETWEEN. */
  end?: FrameBound;
  exclude?: "current row" | "group" | "ties" | "no others";
}

export type FrameBound =
  | { kind: "unboundedPreceding" | "unboundedFollowing" | "currentRow" }
  | { kind: "preceding" | "following"; value: Expr };

/** `OVER w` or `OVER (spec)`. */
export type Over = { kind: "windowName"; name: string } | WindowSpec;

// --- the rules ---

export interface QueryBase {
  expr: Rule<Expr, MysqlTokenType>;
  /** A whole expression, read directly rather than through the rule: one frame less per nesting level. */
  readExpr: (ctx: Ctx) => Expr;
  /** Whether a whole expression follows the next token (read without consuming anything). */
  expressionAfterNext: (ctx: Ctx) => boolean;
  /** An interval unit at the cursor (DAY, HOUR_MINUTE, …). */
  intervalUnit: (ctx: Ctx) => string;
  /** A literal at the cursor, as a column DEFAULT takes one, or null (nothing read). */
  literal: (ctx: Ctx) => Expr | null;
  /** Whether a name token followed by `(` is MySQL's function token (`functionTokenAt`). */
  functionSymbol: (name: Tok, next: Tok | null) => boolean;
}

export interface QueryRules {
  /** A query (no query-level INTO). */
  query: Rule<Query, MysqlTokenType>;
  /** The same, as a plain function: subqueries call it directly, one frame less per nesting level. */
  readSubquery: (ctx: Ctx) => Query;
  /** A statement's root query: the query-level INTO is allowed. */
  rootQuery: (ctx: Ctx) => Query;
  /** The same, its WITH already read (the statement's WITH, which UPDATE and DELETE may take instead). */
  rootQueryAfterWith: (ctx: Ctx, start: Span["start"], withClause: With) => Query;
  /** `WITH [RECURSIVE] cte, …`, the cursor on WITH. */
  readWith: (ctx: Ctx) => With;
  /** Continues a query whose first operand is read: set operations, then ORDER BY, LIMIT, locking. */
  continueQuery: (ctx: Ctx, first: QueryBody) => Query;
  /** `OVER w` or `OVER (spec)`, the cursor on OVER. */
  over: (ctx: Ctx) => Over;
  /** ORDER BY's items, the cursor after BY. */
  orderItems: (ctx: Ctx) => OrderItem[];
  /** A window call's count or offset: a whole number, `?`, a user variable or a stored-program variable. */
  stableInteger: (ctx: Ctx) => Expr;
  /** A FROM list (table_references); `dual: false` refuses DUAL (UPDATE, DELETE). */
  readFrom: (ctx: Ctx, dual?: boolean) => TableRef[];
  /** An alias: `[AS] name`, or (`strings`) `[AS] 'text'`; `implicit` decides a bare name. */
  readAlias: (ctx: Ctx, strings: boolean, implicit: (ctx: Ctx) => boolean) => Alias | undefined;
  /** Whether the name at the cursor is an implicit alias (QUALIFY is one only where no expression follows). */
  aliasHere: (ctx: Ctx) => boolean;
  /** One LIMIT value: a whole number under 2^64, `?` or a stored-program variable. */
  limitValue: (ctx: Ctx) => Expr;
  /** A LIMIT clause's values, the cursor after LIMIT: `n`, `offset, n` or `n OFFSET offset`. */
  readLimit: (ctx: Ctx) => Limit;
  /** FIELDS (`lines: false`) or LINES options, at least one. */
  exportOptions: (ctx: Ctx, lines: boolean) => ExportOption[];
  /** One string, hex or bit literal (MySQL's text_string). */
  exportValue: (ctx: Ctx) => ExportOption["value"];
  /** SELECT's item list (DO's). */
  selectItems: (ctx: Ctx) => SelectItem[];
}

/** Whether a query starts at the cursor: SELECT, WITH, TABLE, or VALUES followed by ROW. */
export const startsQuery = (tok: Tok | null, next: Tok | null): boolean =>
  word(tok, "select", "with", "table") || (word(tok, "values") && word(next, "row"));

/** The words that continue a query after a body: a set operation, ORDER BY, LIMIT or locking. */
export const continuesQuery = (tok: Tok | null): boolean =>
  word(tok, "union", "intersect", "except", "order", "limit", "for", "lock");

const SELECT_OPTIONS = new Set([
  "all",
  "distinct",
  "distinctrow",
  "high_priority",
  "straight_join",
  "sql_small_result",
  "sql_big_result",
  "sql_buffer_result",
  "sql_no_cache",
  "sql_calc_found_rows",
]);
const MAX_ULONGLONG = 2n ** 64n - 1n;

export const readTableName = (ctx: Ctx, what = "a table name"): string[] => {
  const parts = [readName(ctx, what)];
  if (eatPunc(ctx, ".")) parts.push(readPartAfterDot(ctx));
  return parts;
};
/** A table name that `(` may follow (`INSERT INTO t(a)`, `CREATE TABLE t(a INT)`): `t` or `db.t`, no function token. */
export const tableBeforeParen = (ctx: Ctx, functionSymbol: (name: Tok, next: Tok | null) => boolean): string[] =>
  functionTokenAt(ctx, functionSymbol) ? expected(ctx, "a table name") : readTableName(ctx);
/** One plain string token: no N prefix, no introducer, no join. */
export const readPlainString = (ctx: Ctx, what = "a string"): string => {
  const tok = ctx.peek();
  if (tok?.type !== "string") return expected(ctx, what);
  return ctx.next()!.value;
};
const readNames = (ctx: Ctx, what = "a column name"): string[] => {
  expectPunc(ctx, "(");
  const names = [readName(ctx, what)];
  while (eatPunc(ctx, ",")) names.push(readName(ctx, what));
  expectPunc(ctx, ")");
  return names;
};
/** A partition list after PARTITION: `(p, …)`, not empty. */
export const readPartitions = (ctx: Ctx): string[] => readNames(ctx, "a partition name");

export const queryRules = (base: QueryBase): QueryRules => {
  // Every expression is read directly (`expr.parse` adds a frame per nesting level through a subquery).
  const expr = { parse: base.readExpr };

  // --- small pieces ---

  /** A whole number under 2^64, `?`, a user variable or a stored-program variable: a window call's count or offset. */
  const stableInteger = (ctx: Ctx): Expr => {
    const tok = ctx.peek();
    if (tok?.type === "number" && /^\d+$/.test(tok.value) && BigInt(tok.value) <= MAX_ULONGLONG) {
      ctx.next();
      return { kind: "number", raw: tok.value, span: tok.position };
    }
    if (tok?.type === "param") {
      ctx.next();
      return { kind: "param", span: tok.position };
    }
    if (tok?.type === "uservar") {
      ctx.next();
      return { kind: "userVar", name: tok.value, span: tok.position };
    }
    if (isNameToken(tok)) {
      ctx.next();
      return { kind: "name", parts: [nameText(tok)], span: tok.position };
    }
    return expected(ctx, "a whole number, ? or a variable");
  };

  /** An alias after a select item or a reference: `[AS] name`, or (`strings`) `[AS] 'text'`. */
  const readAlias = (ctx: Ctx, strings: boolean, implicit: (ctx: Ctx) => boolean): Alias | undefined => {
    const located = (alias: Omit<Alias, "span">, at: Span["start"]): Alias => ({ ...alias, span: ctx.spanFrom(at) });
    if (eatWord(ctx, "as")) {
      const at = ctx.position();
      if (strings && ctx.peek()?.type === "string")
        return located({ name: ctx.next()!.value, as: true, string: true }, at);
      return located({ name: readName(ctx, "an alias"), as: true }, at);
    }
    const at = ctx.position();
    if (strings && ctx.peek()?.type === "string") return located({ name: ctx.next()!.value, string: true }, at);
    if (isNameToken(ctx.peek()) && implicit(ctx)) return located({ name: readName(ctx, "an alias") }, at);
    return undefined;
  };

  /**
   * Whether the name at the cursor is an implicit alias: QUALIFY is a clause on 8.4 and a name on
   * 8.0, so it is an alias exactly when what follows can't start an expression.
   */
  const aliasHere = (ctx: Ctx): boolean => !word(ctx.peek(), "qualify") || !base.expressionAfterNext(ctx);

  /** What can follow a derived table's alias and column list, and can't continue an expression after `)`. */
  const AFTER_DERIVED = new Set([
    "join",
    "inner",
    "cross",
    "left",
    "right",
    "natural",
    "straight_join",
    "on",
    "using",
    "where",
    "group",
    "having",
    "window",
    "qualify",
    "order",
    "limit",
    "into",
    "for",
    "lock",
    "union",
    "except",
    "intersect",
  ]);
  /**
   * Whether `qualify` after a derived table is 8.0's alias with a column list (`qualify (b) WHERE 1`):
   * a list of names in parentheses, then what ends a table reference. 8.4 reads a clause there and
   * stops at the missing alias (1248), so where 8.0's reading parses it is the one either server takes.
   */
  const qualifyWithColumns = (ctx: Ctx): boolean => {
    if (!word(ctx.peek(), "qualify") || !isPunc(ctx.peekAhead(1), "(")) return false;
    let i = 2;
    for (;;) {
      if (!isNameToken(ctx.peekAhead(i))) return false;
      i++;
      if (isPunc(ctx.peekAhead(i), ")")) break;
      if (!isPunc(ctx.peekAhead(i), ",")) return false;
      i++;
    }
    const after = ctx.peekAhead(i + 1);
    return after === null || [";", ")", "}", ","].some((p) => isPunc(after, p)) || word(after, ...AFTER_DERIVED);
  };

  // --- ORDER BY, LIMIT, locking, INTO ---

  const orderItems = (ctx: Ctx): OrderItem[] => {
    const items: OrderItem[] = [];
    do {
      const item = expr.parse(ctx);
      if (eatWord(ctx, "asc")) items.push({ expr: item, dir: "asc" });
      else if (eatWord(ctx, "desc")) items.push({ expr: item, dir: "desc" });
      else items.push({ expr: item });
    } while (eatPunc(ctx, ","));
    return items;
  };

  const limitValue = (ctx: Ctx): Expr => {
    const tok = ctx.peek();
    if (tok?.type === "number" && /^\d+$/.test(tok.value) && BigInt(tok.value) <= MAX_ULONGLONG) {
      ctx.next();
      return { kind: "number", raw: tok.value, span: tok.position };
    }
    if (tok?.type === "param") {
      ctx.next();
      return { kind: "param", span: tok.position };
    }
    if (isNameToken(tok)) {
      ctx.next();
      return { kind: "name", parts: [nameText(tok)], span: tok.position };
    }
    return expected(ctx, "a whole number, ? or a variable");
  };
  const readLimit = (ctx: Ctx): Limit => {
    const first = limitValue(ctx);
    if (eatPunc(ctx, ",")) return { count: limitValue(ctx), offset: first, comma: true };
    if (eatWord(ctx, "offset")) return { count: first, offset: limitValue(ctx) };
    return { count: first };
  };

  const readLocking = (ctx: Ctx): Locking | null => {
    const start = ctx.position();
    if (word(ctx.peek(), "lock") && word(ctx.peekAhead(1), "in")) {
      ctx.next();
      ctx.next();
      expectWord(ctx, "share");
      expectWord(ctx, "mode");
      return { kind: "lockInShareMode", span: ctx.spanFrom(start) };
    }
    if (!word(ctx.peek(), "for")) return null;
    ctx.next();
    const mode = eatWord(ctx, "update") ? "update" : eatWord(ctx, "share") ? "share" : expected(ctx, "UPDATE or SHARE");
    const node: Omit<Extract<Locking, { kind: "for" }>, "span"> = { kind: "for", mode };
    if (eatWord(ctx, "of")) {
      const lockedTable = (): LockingTable => {
        const name = [readName(ctx, "a table name")];
        while (eatPunc(ctx, ".")) {
          if (isOp(ctx.peek(), "*")) {
            ctx.next();
            return { name, wild: true };
          }
          if (name.length === 2) return expected(ctx, "*");
          name.push(readPartAfterDot(ctx));
        }
        return { name };
      };
      const of = [lockedTable()];
      while (eatPunc(ctx, ",")) of.push(lockedTable());
      node.of = of;
    }
    if (eatWord(ctx, "nowait")) node.wait = "nowait";
    else if (word(ctx.peek(), "skip")) {
      ctx.next();
      expectWord(ctx, "locked");
      node.wait = "skip locked";
    }
    return { ...node, span: ctx.spanFrom(start) };
  };

  /** MySQL's text_string: one string, hex or bit token. */
  const readExportValue = (ctx: Ctx): ExportOption["value"] => {
    const tok = ctx.peek();
    if (tok === null || !["string", "hexstring", "bitstring"].includes(tok.type)) return expected(ctx, "a string");
    if (tok.type === "string" && ctx.peekAhead(1)?.type === "string") {
      ctx.next();
      return expected(ctx, "a string");
    }
    return base.literal(ctx) as ExportOption["value"];
  };

  const exportOptions = (ctx: Ctx, lines: boolean): ExportOption[] => {
    const options: ExportOption[] = [];
    for (;;) {
      const tok = ctx.peek();
      if (word(tok, "terminated")) {
        ctx.next();
        expectWord(ctx, "by");
        options.push({ kind: "terminated", value: readExportValue(ctx) });
      } else if (lines && word(tok, "starting")) {
        ctx.next();
        expectWord(ctx, "by");
        options.push({ kind: "starting", value: readExportValue(ctx) });
      } else if (!lines && word(tok, "optionally", "enclosed")) {
        const optionally = eatWord(ctx, "optionally");
        expectWord(ctx, "enclosed");
        expectWord(ctx, "by");
        options.push({
          kind: "enclosed",
          ...(optionally && { optionally: true as const }),
          value: readExportValue(ctx),
        });
      } else if (!lines && word(tok, "escaped")) {
        ctx.next();
        expectWord(ctx, "by");
        options.push({ kind: "escaped", value: readExportValue(ctx) });
      } else break;
    }
    if (options.length === 0)
      return expected(ctx, lines ? "STARTING or TERMINATED" : "TERMINATED, ENCLOSED or ESCAPED");
    return options;
  };

  const readInto = (ctx: Ctx): Into => {
    const start = ctx.position();
    expectWord(ctx, "into");
    if (eatWord(ctx, "outfile")) {
      const node: Omit<Extract<Into, { kind: "outfile" }>, "span"> = { kind: "outfile", file: readPlainString(ctx) };
      if (word(ctx.peek(), "character", "char") && word(ctx.peekAhead(1), "set")) {
        ctx.next();
        ctx.next();
        node.charset = readCharsetName(ctx);
      } else if (eatWord(ctx, "charset")) node.charset = readCharsetName(ctx);
      if (word(ctx.peek(), "fields", "columns")) {
        const keyword = ctx.next()!.value as "fields" | "columns";
        node.fields = { keyword, options: exportOptions(ctx, false) };
      }
      if (eatWord(ctx, "lines")) node.lines = exportOptions(ctx, true);
      return { ...node, span: ctx.spanFrom(start) };
    }
    if (eatWord(ctx, "dumpfile")) return { kind: "dumpfile", file: readPlainString(ctx), span: ctx.spanFrom(start) };
    const targets: Expr[] = [];
    do {
      const tok = ctx.peek();
      if (tok?.type === "uservar") {
        ctx.next();
        targets.push({ kind: "userVar", name: tok.value, span: tok.position });
      } else if (tok?.type === "string") {
        ctx.next();
        targets.push({ kind: "string", value: tok.value, span: tok.position });
      } else if (isNameToken(tok)) {
        ctx.next();
        targets.push({ kind: "name", parts: [nameText(tok)], span: tok.position });
      } else return expected(ctx, "a variable");
    } while (eatPunc(ctx, ","));
    return { kind: "vars", targets, span: ctx.spanFrom(start) };
  };

  // --- window specifications ---

  const frameBound = (ctx: Ctx, single: boolean): FrameBound => {
    if (eatWord(ctx, "unbounded")) {
      if (eatWord(ctx, "preceding")) return { kind: "unboundedPreceding" };
      if (single) return expected(ctx, "PRECEDING");
      expectWord(ctx, "following");
      return { kind: "unboundedFollowing" };
    }
    if (word(ctx.peek(), "current")) {
      ctx.next();
      expectWord(ctx, "row");
      return { kind: "currentRow" };
    }
    let value: Expr;
    const tok = ctx.peek();
    if (word(tok, "interval")) {
      const start = ctx.position();
      ctx.next();
      const amount = expr.parse(ctx);
      value = { kind: "interval", value: amount, unit: base.intervalUnit(ctx), span: ctx.spanFrom(start) };
    } else if (tok?.type === "number") {
      ctx.next();
      value = { kind: "number", raw: tok.value, span: tok.position };
    } else if (tok?.type === "param") {
      ctx.next();
      value = { kind: "param", span: tok.position };
    } else return expected(ctx, "a frame bound");
    if (eatWord(ctx, "preceding")) return { kind: "preceding", value };
    if (single) return expected(ctx, "PRECEDING");
    expectWord(ctx, "following");
    return { kind: "following", value };
  };

  /** `( [name] [PARTITION BY …] [ORDER BY …] [frame] )`, the cursor on `(`. */
  const windowSpec = (ctx: Ctx): WindowSpec => {
    const start = ctx.position();
    expectPunc(ctx, "(");
    const spec: Omit<WindowSpec, "span"> = { kind: "windowSpec" };
    if (isNameToken(ctx.peek())) spec.name = readName(ctx, "a window name");
    if (word(ctx.peek(), "partition")) {
      ctx.next();
      expectWord(ctx, "by");
      const items = [expr.parse(ctx)];
      while (eatPunc(ctx, ",")) items.push(expr.parse(ctx));
      spec.partitionBy = items;
    }
    if (word(ctx.peek(), "order")) {
      ctx.next();
      expectWord(ctx, "by");
      spec.orderBy = orderItems(ctx);
    }
    if (word(ctx.peek(), "rows", "range", "groups")) {
      const unit = ctx.next()!.value as Frame["unit"];
      let frame: Frame;
      if (eatWord(ctx, "between")) {
        const first = frameBound(ctx, false);
        expectWord(ctx, "and");
        frame = { unit, start: first, end: frameBound(ctx, false) };
      } else frame = { unit, start: frameBound(ctx, true) };
      if (eatWord(ctx, "exclude")) {
        if (word(ctx.peek(), "current")) {
          ctx.next();
          expectWord(ctx, "row");
          frame.exclude = "current row";
        } else if (eatWord(ctx, "group")) frame.exclude = "group";
        else if (eatWord(ctx, "ties")) frame.exclude = "ties";
        else {
          expectWord(ctx, "no");
          expectWord(ctx, "others");
          frame.exclude = "no others";
        }
      }
      spec.frame = frame;
    }
    expectPunc(ctx, ")");
    return { ...spec, span: ctx.spanFrom(start) };
  };

  const over = (ctx: Ctx): Over => {
    expectWord(ctx, "over");
    if (isPunc(ctx.peek(), "(")) return windowSpec(ctx);
    return { kind: "windowName", name: readName(ctx, "a window name") };
  };

  // --- FROM ---

  const readHints = (ctx: Ctx): IndexHint[] => {
    const hints: IndexHint[] = [];
    while (word(ctx.peek(), "use", "force", "ignore") && word(ctx.peekAhead(1), "index", "key")) {
      const type = ctx.next()!.value as IndexHint["type"];
      const hint: IndexHint = { type, indexes: [] };
      if (ctx.next()!.value === "key") hint.key = true;
      if (eatWord(ctx, "for")) {
        if (eatWord(ctx, "join")) hint.for = "join";
        else if (eatWord(ctx, "order")) {
          expectWord(ctx, "by");
          hint.for = "order by";
        } else {
          expectWord(ctx, "group");
          expectWord(ctx, "by");
          hint.for = "group by";
        }
      }
      expectPunc(ctx, "(");
      if (type !== "use" || !isPunc(ctx.peek(), ")")) {
        const index = (): string => {
          if (eatWord(ctx, "primary")) return "PRIMARY";
          return readName(ctx, "an index name");
        };
        hint.indexes.push(index());
        while (eatPunc(ctx, ",")) hint.indexes.push(index());
      }
      expectPunc(ctx, ")");
      hints.push(hint);
    }
    return hints;
  };

  const readJsonColumns = (ctx: Ctx): JsonTableColumn[] => {
    // MySQL's lexer reads FIELDS as COLUMNS; it folds.
    if (!eatWord(ctx, "columns") && !eatWord(ctx, "fields")) return expected(ctx, "COLUMNS");
    expectPunc(ctx, "(");
    const columns: JsonTableColumn[] = [];
    do {
      // NESTED is a non-reserved word: before anything but PATH it is a column's name.
      if (word(ctx.peek(), "nested") && word(ctx.peekAhead(1), "path")) {
        ctx.next();
        ctx.next();
        const path = readPath(ctx);
        columns.push({ kind: "nested", path, columns: readJsonColumns(ctx) });
        continue;
      }
      const name = readName(ctx, "a column name");
      if (eatWord(ctx, "for")) {
        expectWord(ctx, "ordinality");
        columns.push({ kind: "ordinality", name });
        continue;
      }
      const type = readDataType(ctx);
      const collate = eatWord(ctx, "collate") ? readCharsetName(ctx) : undefined;
      const exists = eatWord(ctx, "exists");
      expectWord(ctx, "path");
      const path = readPath(ctx);
      const on: Extract<JsonTableColumn, { kind: "path" }>["on"] = [];
      for (;;) {
        const at = ctx.position();
        let action: "null" | "error" | "default";
        let value: Expr | undefined;
        if (eatWord(ctx, "null")) action = "null";
        else if (eatWord(ctx, "error")) action = "error";
        else if (eatWord(ctx, "default")) {
          action = "default";
          value = readDefaultValue(ctx);
        } else break;
        expectWord(ctx, "on");
        const when = eatWord(ctx, "empty")
          ? "empty"
          : eatWord(ctx, "error")
            ? "error"
            : expected(ctx, "EMPTY or ERROR");
        if (on.some((o) => o.when === when))
          return ctx.croak(`ON ${when.toUpperCase()} given twice`, at, ctx.position());
        on.push({ when, action, ...(value !== undefined && { value }) });
      }
      columns.push({
        kind: "path",
        name,
        type,
        ...(collate !== undefined && { collate }),
        ...(exists && { exists: true as const }),
        path,
        on,
      });
    } while (eatPunc(ctx, ","));
    expectPunc(ctx, ")");
    return columns;
  };
  /** MySQL's text_literal: a string, plain, N'…' or introduced, adjacent ones joined. */
  const readPath = (ctx: Ctx): JsonPath => {
    const at = ctx.position();
    const value = base.literal(ctx);
    if (value === null) return expected(ctx, "a path");
    if (value.kind !== "string")
      return ctx.croak(
        `Expected a path but found ${value.kind === "hexString" || value.kind === "bitString" ? "a hex or bit literal" : "another literal"}`,
        at,
        ctx.position(),
      );
    return value;
  };
  /** MySQL's signed_literal (less NULL, which it refuses): a literal, or a sign before a number. */
  const readDefaultValue = (ctx: Ctx): Expr => {
    const start = ctx.position();
    const tok = ctx.peek();
    if (isOp(tok, "+", "-")) {
      ctx.next();
      const number = ctx.peek();
      if (number?.type !== "number") return expected(ctx, "a number");
      ctx.next();
      const operand: Expr = { kind: "number", raw: number.value, span: number.position };
      return { kind: "unary", op: tok!.value as "+" | "-", operand, span: ctx.spanFrom(start) };
    }
    if (word(tok, "null")) return expected(ctx, "a default value");
    const value = base.literal(ctx);
    if (value === null || (value.kind === "temporal" && value.odbc)) return expected(ctx, "a default value");
    return value;
  };

  const readJsonTable = (ctx: Ctx): TableRef => {
    const start = ctx.position();
    ctx.next();
    expectPunc(ctx, "(");
    const doc = expr.parse(ctx);
    expectPunc(ctx, ",");
    const path = readPath(ctx);
    const columns = readJsonColumns(ctx);
    expectPunc(ctx, ")");
    const alias = readAlias(ctx, false, aliasHere);
    return { kind: "jsonTable", doc, path, columns, ...(alias && { alias }), span: ctx.spanFrom(start) };
  };

  /** A derived table's alias and column list, after its `( query )`. */
  const finishDerived = (ctx: Ctx, start: Span["start"], query: Query, lateral: boolean): TableRef => {
    // A function word touching `(` is no alias there (`AS max(x)`): MySQL lexes a function token.
    if (word(ctx.peek(), "as") && functionTokenAt(ctx, base.functionSymbol, 1)) {
      ctx.next();
      return expected(ctx, "an alias");
    }
    const alias = readAlias(
      ctx,
      false,
      (c) => !functionTokenAt(c, base.functionSymbol) && (qualifyWithColumns(c) || aliasHere(c)),
    );
    const node: Omit<Extract<TableRef, { kind: "derived" }>, "span"> = { kind: "derived", query };
    if (lateral) node.lateral = true;
    if (alias) node.alias = alias;
    // MySQL takes the column list without an alias too, then refuses it (1248), so it parses.
    if (isPunc(ctx.peek(), "(")) node.columns = readNames(ctx);
    return { ...node, span: ctx.spanFrom(start) };
  };

  /**
   * After `(` in FROM: a parenthesised query (`{ query }`, for the caller to make a derived table
   * of), or a parenthesised reference list. A `(` that opens another `(` is read once: the inner
   * one decides, by what follows it, whether it is a query's first operand, a derived table, or a
   * reference (no backtracking).
   */
  const readParenRef = (ctx: Ctx): { query: Query } | TableRef => {
    const start = ctx.position();
    expectPunc(ctx, "(");
    if (startsQuery(ctx.peek(), ctx.peekAhead(1))) {
      const query = readQuery(ctx, false);
      expectPunc(ctx, ")");
      return { query };
    }
    let first: TableRef;
    if (isPunc(ctx.peek(), "(")) {
      const innerStart = ctx.position();
      const inner = readParenRef(ctx);
      if ("query" in inner && !("kind" in inner)) {
        if (continuesQuery(ctx.peek())) {
          const query = continueQuery(ctx, { kind: "parenQuery", query: inner.query, span: ctx.spanFrom(innerStart) });
          expectPunc(ctx, ")");
          return { query };
        }
        if (isPunc(ctx.peek(), ")")) {
          ctx.next();
          const body: ParenQuery = { kind: "parenQuery", query: inner.query, span: ctx.spanFrom(innerStart) };
          return { query: { kind: "query", body, locking: [], span: body.span } };
        }
        first = finishDerived(ctx, innerStart, inner.query, false);
      } else first = inner as TableRef;
    } else first = readFactor(ctx);
    const items = [readJoins(ctx, first)];
    while (eatPunc(ctx, ",")) items.push(readJoinChain(ctx));
    expectPunc(ctx, ")");
    // Alone in parentheses MySQL takes a table or a join (single_table_parens, joined_table_parens):
    // not a derived table (`((SELECT 1 a) d)`), JSON_TABLE or { OJ }; a list may hold any of them.
    const alone = items.length === 1 ? items[0]!.kind : undefined;
    if (alone === "derived" || alone === "jsonTable" || alone === "oj") {
      const what = alone === "derived" ? "A derived table" : alone === "jsonTable" ? "JSON_TABLE" : "{ OJ }";
      return ctx.croak(`${what} can't be parenthesised alone`, start, ctx.position());
    }
    return { kind: "parens", items, span: ctx.spanFrom(start) };
  };

  const readFactor = (ctx: Ctx): TableRef => {
    const start = ctx.position();
    const tok = ctx.peek();
    if (punc(tok, "{")) {
      ctx.next();
      expectWord(ctx, "oj");
      const at = ctx.position();
      const ref = readJoinChain(ctx);
      // Its content is a table factor or a join (esc_table_reference): a { OJ } only inside a join.
      if (ref.kind === "oj") return ctx.croak("{ OJ } directly in { OJ }", at, ctx.position());
      expectPunc(ctx, "}");
      return { kind: "oj", ref, span: ctx.spanFrom(start) };
    }
    if (punc(tok, "(")) {
      const result = readParenRef(ctx);
      if ("kind" in result) return result;
      return finishDerived(ctx, start, result.query, false);
    }
    if (word(tok, "lateral") && punc(ctx.peekAhead(1), "(")) {
      ctx.next();
      expectPunc(ctx, "(");
      const query = readQuery(ctx, false);
      expectPunc(ctx, ")");
      return finishDerived(ctx, start, query, true);
    }
    if (word(tok, "json_table") && punc(ctx.peekAhead(1), "(")) return readJsonTable(ctx);
    const nameStart = ctx.position();
    const name = readTableName(ctx);
    const nameSpan = ctx.spanFrom(nameStart);
    const node: Omit<Extract<TableRef, { kind: "table" }>, "span"> = { kind: "table", name, hints: [] };
    if (word(ctx.peek(), "partition")) {
      ctx.next();
      node.partitions = readPartitions(ctx);
    }
    // TABLESAMPLE is a clause only before SYSTEM or BERNOULLI; otherwise it is a name (8.0).
    const sampleAhead = () =>
      word(ctx.peek(), "tablesample") && word(ctx.peekAhead(1), "system", "bernoulli") && punc(ctx.peekAhead(2), "(");
    if (!sampleAhead()) {
      const alias = readAlias(ctx, false, aliasHere);
      if (alias) node.alias = alias;
    }
    node.hints = readHints(ctx);
    if (sampleAhead()) {
      ctx.next();
      const method = ctx.next()!.value as "system" | "bernoulli";
      expectPunc(ctx, "(");
      const v = ctx.peek();
      let percent: Expr;
      if (v?.type === "number") {
        ctx.next();
        percent = { kind: "number", raw: v.value, span: v.position };
      } else if (v?.type === "param") {
        ctx.next();
        percent = { kind: "param", span: v.position };
      } else return expected(ctx, "a sampling percentage");
      expectPunc(ctx, ")");
      node.sample = { method, percent };
    }
    return { ...node, span: { ...ctx.spanFrom(start), name: nameSpan } };
  };

  /** A join's kind at the cursor, consumed, or null. */
  const readJoinKind = (ctx: Ctx): Omit<Extract<TableRef, { kind: "join" }>, "left" | "right" | "span"> | null => {
    const tok = ctx.peek();
    if (word(tok, "join")) {
      ctx.next();
      return { kind: "join", type: "inner" };
    }
    if (word(tok, "inner", "cross") && word(ctx.peekAhead(1), "join")) {
      const spelling = ctx.next()!.value as "inner" | "cross";
      ctx.next();
      return { kind: "join", type: "inner", spelling };
    }
    if (word(tok, "straight_join")) {
      ctx.next();
      return { kind: "join", type: "straight" };
    }
    if (word(tok, "left", "right")) {
      const type = ctx.next()!.value as "left" | "right";
      const outer = eatWord(ctx, "outer");
      expectWord(ctx, "join");
      return { kind: "join", type, ...(outer && { outer: true as const }) };
    }
    if (word(tok, "natural")) {
      ctx.next();
      if (eatWord(ctx, "inner")) {
        expectWord(ctx, "join");
        return { kind: "join", type: "inner", spelling: "inner", natural: true };
      }
      if (word(ctx.peek(), "left", "right")) {
        const type = ctx.next()!.value as "left" | "right";
        const outer = eatWord(ctx, "outer");
        expectWord(ctx, "join");
        return { kind: "join", type, natural: true, ...(outer && { outer: true as const }) };
      }
      expectWord(ctx, "join");
      return { kind: "join", type: "inner", natural: true };
    }
    return null;
  };

  /**
   * The joins after `left`, in a loop with an explicit stack: MySQL shifts a join word into the
   * right side of a join that has no condition yet, so `t JOIN u JOIN v ON 1 ON 2` is
   * `t JOIN (u JOIN v ON 1) ON 2` and `t JOIN u JOIN v` nests to the right. An ON or USING goes to
   * the innermost join waiting for one; a join with none left at the end closes without one
   * (LEFT and RIGHT need one). NATURAL's right side is one reference, and it takes no condition.
   */
  const readJoins = (ctx: Ctx, left: TableRef): TableRef => {
    type JoinHead = Omit<Extract<TableRef, { kind: "join" }>, "left" | "right" | "span">;
    const pending: { left: TableRef; join: JoinHead }[] = [];
    let current = left;
    const close = (
      frame: { left: TableRef; join: JoinHead },
      condition: Partial<Pick<Extract<TableRef, { kind: "join" }>, "on" | "using">>,
    ): TableRef =>
      ({
        ...frame.join,
        left: frame.left,
        right: current,
        ...condition,
        span: ctx.spanFrom(frame.left.span.start),
      }) as TableRef;
    for (;;) {
      const join = readJoinKind(ctx);
      if (join !== null) {
        pending.push({ left: current, join });
        const at = ctx.position();
        current = readFactor(ctx);
        if (join.natural) {
          // NATURAL's right side is a table_factor, which { OJ } is not.
          if (current.kind === "oj") return ctx.croak("NATURAL JOIN takes no { OJ }", at, ctx.position());
          current = close(pending.pop()!, {});
        }
        continue;
      }
      const frame = pending.at(-1);
      if (frame === undefined) return current;
      pending.pop();
      if (eatWord(ctx, "on")) current = close(frame, { on: expr.parse(ctx) });
      else if (eatWord(ctx, "using")) current = close(frame, { using: readNames(ctx) });
      else if (frame.join.type === "left" || frame.join.type === "right") return expected(ctx, "ON or USING");
      else current = close(frame, {});
    }
  };
  const readJoinChain = (ctx: Ctx): TableRef => readJoins(ctx, readFactor(ctx));

  /** A FROM list; `dual: false` (UPDATE, DELETE) refuses DUAL, which is then a reserved word. */
  const readFrom = (ctx: Ctx, dual = true): TableRef[] => {
    if (dual && word(ctx.peek(), "dual")) {
      const tok = ctx.next()!;
      return [{ kind: "dual", span: tok.position }];
    }
    const refs = [readJoinChain(ctx)];
    while (eatPunc(ctx, ",")) refs.push(readJoinChain(ctx));
    return refs;
  };

  // --- SELECT ---

  const readSelect = (ctx: Ctx): Select => {
    const start = ctx.position();
    expectWord(ctx, "select");
    const options: string[] = [];
    while (ctx.peek()?.type === "ident" && SELECT_OPTIONS.has(ctx.peek()!.value)) {
      const option = ctx.next()!.value;
      options.push(option === "distinctrow" ? "distinct" : option);
    }
    // The items, read here rather than in a function of their own (one frame less per nesting level).
    const items: SelectItem[] = [];
    const itemsStart = ctx.position();
    let more = true;
    if (isOp(ctx.peek(), "*")) {
      const tok = ctx.next()!;
      items.push({ expr: { kind: "star", parts: [], span: tok.position }, span: ctx.spanFrom(itemsStart) });
      more = eatPunc(ctx, ",");
    }
    while (more) {
      const at = ctx.position();
      const item = expr.parse(ctx);
      const alias = item.kind === "star" ? undefined : readAlias(ctx, true, aliasHere);
      items.push({ expr: item, ...(alias && { alias }), span: ctx.spanFrom(at) });
      more = eatPunc(ctx, ",");
    }
    return selectClauses(ctx, start, { kind: "select", options, items, windows: [] });
  };

  /**
   * SELECT's item list, for DO: a copy of readSelect's inline loop, which stays inline so that a
   * subquery costs one frame less per nesting level (dml.test.ts holds the two to the same trees).
   */
  const selectItems = (ctx: Ctx): SelectItem[] => {
    const items: SelectItem[] = [];
    const itemsStart = ctx.position();
    let more = true;
    if (isOp(ctx.peek(), "*")) {
      const tok = ctx.next()!;
      items.push({ expr: { kind: "star", parts: [], span: tok.position }, span: ctx.spanFrom(itemsStart) });
      more = eatPunc(ctx, ",");
    }
    while (more) {
      const at = ctx.position();
      const item = expr.parse(ctx);
      const alias = item.kind === "star" ? undefined : readAlias(ctx, true, aliasHere);
      items.push({ expr: item, ...(alias && { alias }), span: ctx.spanFrom(at) });
      more = eatPunc(ctx, ",");
    }
    return items;
  };

  /** The clauses after a SELECT's items: apart from readSelect, whose frame each nesting level holds. */
  const selectClauses = (ctx: Ctx, start: Span["start"], node: Omit<Select, "span">): Select => {
    if (word(ctx.peek(), "into")) node.into = readInto(ctx);
    if (eatWord(ctx, "from")) node.from = readFrom(ctx);
    if (eatWord(ctx, "where")) node.where = expr.parse(ctx);
    if (word(ctx.peek(), "group") && word(ctx.peekAhead(1), "by")) {
      ctx.next();
      ctx.next();
      const groupBy: GroupBy = { items: [] };
      if (word(ctx.peek(), "rollup", "cube") && punc(ctx.peekAhead(1), "(")) {
        if (ctx.next()!.value === "cube") groupBy.cube = true;
        else groupBy.rollup = "call";
        expectPunc(ctx, "(");
        groupBy.items.push(expr.parse(ctx));
        while (eatPunc(ctx, ",")) groupBy.items.push(expr.parse(ctx));
        expectPunc(ctx, ")");
      } else {
        groupBy.items.push(expr.parse(ctx));
        while (eatPunc(ctx, ",")) groupBy.items.push(expr.parse(ctx));
        if (word(ctx.peek(), "with") && word(ctx.peekAhead(1), "rollup")) {
          ctx.next();
          ctx.next();
          groupBy.rollup = "with";
        }
      }
      node.groupBy = groupBy;
    }
    if (eatWord(ctx, "having")) node.having = expr.parse(ctx);
    if (eatWord(ctx, "window")) {
      do {
        const at = ctx.position();
        const name = readName(ctx, "a window name");
        expectWord(ctx, "as");
        node.windows.push({ name, spec: windowSpec(ctx), span: ctx.spanFrom(at) });
      } while (eatPunc(ctx, ","));
    }
    if (eatWord(ctx, "qualify")) node.qualify = expr.parse(ctx);
    return { ...node, span: ctx.spanFrom(start) };
  };

  // --- query bodies ---

  const readValues = (ctx: Ctx): ValuesQuery => {
    const start = ctx.position();
    expectWord(ctx, "values");
    const rows: ValuesQuery["rows"] = [];
    do {
      const at = ctx.position();
      expectWord(ctx, "row");
      expectPunc(ctx, "(");
      const items: ValuesQuery["rows"][number]["items"] = [];
      if (!isPunc(ctx.peek(), ")")) {
        do {
          const tok = ctx.peek();
          if (word(tok, "default") && !punc(ctx.peekAhead(1), "(")) {
            ctx.next();
            items.push({ kind: "default", span: tok!.position });
          } else items.push(expr.parse(ctx));
        } while (eatPunc(ctx, ","));
      }
      expectPunc(ctx, ")");
      rows.push({ items, span: ctx.spanFrom(at) });
    } while (eatPunc(ctx, ","));
    return { kind: "values", rows, span: ctx.spanFrom(start) };
  };

  /** One set-operation operand: SELECT, TABLE, VALUES or a parenthesised query. */
  const readOperand = (ctx: Ctx, root: boolean): QueryBody => {
    const start = ctx.position();
    const tok = ctx.peek();
    if (word(tok, "select")) return readSelect(ctx);
    if (word(tok, "table")) {
      ctx.next();
      return { kind: "tableQuery", name: readTableName(ctx), span: ctx.spanFrom(start) };
    }
    if (word(tok, "values")) return readValues(ctx);
    if (punc(tok, "(")) {
      ctx.next();
      const query = readQuery(ctx, root);
      expectPunc(ctx, ")");
      return { kind: "parenQuery", query, span: ctx.spanFrom(start) };
    }
    return expected(ctx, "a query (SELECT, TABLE, VALUES or a parenthesised query)");
  };

  /** A parenthesised operand holding the query-level INTO: nothing may follow it but `)`. */
  const closedByInto = (body: QueryBody): boolean =>
    body.kind === "parenQuery" && (body.query.into !== undefined || closedByInto(body.query.body));

  const setOp = (ctx: Ctx, op: SetOp["op"], left: QueryBody, right: () => QueryBody): QueryBody => {
    const node: Omit<SetOp, "span" | "right"> = { kind: "setOp", op, left };
    if (eatWord(ctx, "all")) node.all = true;
    // MySQL's lexer reads DISTINCTROW as DISTINCT; it folds, as in the select options.
    else if (eatWord(ctx, "distinct") || eatWord(ctx, "distinctrow")) node.distinct = true;
    const r = right();
    return { ...node, right: r, span: { start: left.span.start, end: r.span.end } } as SetOp;
  };

  /** Operands joined by INTERSECT, which binds tighter than UNION and EXCEPT. */
  const readIntersects = (ctx: Ctx, first: QueryBody): QueryBody => {
    let left = first;
    while (word(ctx.peek(), "intersect")) {
      ctx.next();
      left = setOp(ctx, "intersect", left, () => readOperand(ctx, false));
    }
    return left;
  };
  /** The set-operation chain after its first operand, in a loop. */
  const readSetChain = (ctx: Ctx, first: QueryBody): QueryBody => {
    let left = readIntersects(ctx, first);
    while (word(ctx.peek(), "union", "except")) {
      const op = ctx.next()!.value as "union" | "except";
      left = setOp(ctx, op, left, () => readIntersects(ctx, readOperand(ctx, false)));
    }
    return left;
  };

  /** The query-level clauses after the body: ORDER BY, LIMIT, the root's INTO, locking. */
  const finishQuery = (
    ctx: Ctx,
    start: Span["start"],
    withClause: With | undefined,
    body: QueryBody,
    root: boolean,
  ): Query => {
    const node: Omit<Query, "span"> = { kind: "query", body, locking: [] };
    if (withClause) node.with = withClause;
    if (!closedByInto(body)) {
      if (word(ctx.peek(), "order") && word(ctx.peekAhead(1), "by")) {
        ctx.next();
        ctx.next();
        node.orderBy = orderItems(ctx);
      }
      if (eatWord(ctx, "limit")) node.limit = readLimit(ctx);
      if (root && word(ctx.peek(), "into")) node.into = { target: readInto(ctx) };
      for (let lock = readLocking(ctx); lock !== null; lock = readLocking(ctx)) node.locking.push(lock);
      if (root && node.into === undefined && node.locking.length > 0 && word(ctx.peek(), "into")) {
        node.into = { target: readInto(ctx), afterLocking: true };
      }
    }
    return { ...node, span: ctx.spanFrom(start) };
  };

  const readWith = (ctx: Ctx): With => {
    const start = ctx.position();
    expectWord(ctx, "with");
    const recursive = eatWord(ctx, "recursive");
    const ctes: With["ctes"] = [];
    do {
      const at = ctx.position();
      const name = nameBeforeParen(ctx, base.functionSymbol, "a CTE name");
      const nameSpan = ctx.spanFrom(at);
      const columns = isPunc(ctx.peek(), "(") ? readNames(ctx) : undefined;
      expectWord(ctx, "as");
      expectPunc(ctx, "(");
      const query = readQuery(ctx, false);
      expectPunc(ctx, ")");
      ctes.push({ name, ...(columns && { columns }), query, span: { ...ctx.spanFrom(at), name: nameSpan } });
    } while (eatPunc(ctx, ","));
    return { ...(recursive && { recursive: true as const }), ctes, span: ctx.spanFrom(start) };
  };

  // The functions on the path a nested subquery takes are few and called directly: each costs a
  // stack frame per nesting level (SECURITY.md).
  function readQuery(ctx: Ctx, root = false): Query {
    const start = ctx.position();
    const withClause = word(ctx.peek(), "with") ? readWith(ctx) : undefined;
    const first = word(ctx.peek(), "select") ? readSelect(ctx) : readOperand(ctx, root && withClause === undefined);
    const body = closedByInto(first) ? first : readSetChain(ctx, first);
    return finishQuery(ctx, start, withClause, body, root);
  }

  /** A statement's root query after its WITH: readQuery's body, apart so readQuery adds no frame. */
  function rootQueryAfterWith(ctx: Ctx, start: Span["start"], withClause: With): Query {
    const first = word(ctx.peek(), "select") ? readSelect(ctx) : readOperand(ctx, false);
    const body = closedByInto(first) ? first : readSetChain(ctx, first);
    return finishQuery(ctx, start, withClause, body, true);
  }

  function continueQuery(ctx: Ctx, first: QueryBody): Query {
    return finishQuery(ctx, first.span.start, undefined, readSetChain(ctx, first), false);
  }

  const query = makeRule<Query, MysqlTokenType>({
    parse: (ctx) => readQuery(ctx, false),
    first: () => [
      { type: "ident", value: "select" },
      { type: "ident", value: "with" },
      { type: "ident", value: "table" },
      { type: "ident", value: "values" },
      { type: "punc", value: "(" },
    ],
    expected: () => "a query",
  });

  return {
    query,
    readSubquery: readQuery,
    rootQuery: (ctx) => readQuery(ctx, true),
    rootQueryAfterWith,
    readWith,
    continueQuery,
    over,
    orderItems,
    stableInteger,
    readFrom,
    readAlias,
    aliasHere,
    limitValue,
    readLimit,
    exportOptions,
    exportValue: readExportValue,
    selectItems,
  };
};
