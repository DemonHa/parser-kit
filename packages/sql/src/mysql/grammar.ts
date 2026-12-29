// The MySQL 8.4 / 8.0 expression grammar. Internal: the public entries are
// `index.ts` and `parser.ts`, over `createMysqlGrammar`.
//
// MySQL's own grammar (`sql_yacc.yy`) builds expressions in layers, not on the
// manual's flat precedence ladder, and its layers restrict where a construct
// may appear: `1 = NOT 0` and `1 IN (1) LIKE 1` are syntax errors on the
// server. Core's Pratt engine can't express those restrictions in one table (a
// prefix can't be refused by binding power, and an atom never sees it), so the
// grammar mirrors the layers as separate rules, each layer's atom the next one
// down:
//
//   expr        OR / `||`, XOR, AND / `&&`                     (climbing loop)
//   notExpr     prefix NOT (default mode)                      (recursive)
//   truthTest   boolPri [IS [NOT] TRUE | FALSE | UNKNOWN]      (once)
//   boolPri     comparisons, IS [NOT] NULL                     (loop)
//   predicate   bitExpr [NOT] IN / BETWEEN / LIKE / REGEXP …   (once)
//   bitExpr     | & << >> + - * / DIV % MOD ^                  (Pratt)
//   simpleExpr  `||` concatenation (PIPES_AS_CONCAT), unary operators,
//               BINARY, COLLATE, and the atoms                 (Pratt)
//
// Every rule closes over one mode set's table: `createMysqlGrammar(modes)`
// builds them, memoised by `modeKey`.

import {
  custom,
  defineGrammar,
  type FirstEntry,
  type Grammar,
  makeRule,
  type PrattInfix,
  pratt,
  type Rule,
  repeat,
  type Span,
} from "@parser-kit/core";
import { accountRules } from "./accounts";
import { ddlRules } from "./ddl";
import { type Delete, type DmlStmt, dmlRules, type Insert, type Update } from "./dml";
import { KEYWORDS_BOTH } from "./keywords";
import { createMysqlLexer, followsComment, type MysqlTokenType, rawName, withSource } from "./lexer";
import { lexFlags, type MysqlMode, modeKey, parsingModes } from "./modes";
import { continuesQuery, type Over, type Query, type QueryRules, queryRules, startsQuery } from "./select";
import { sessionRules } from "./session";
import { type Stmt, tableRules } from "./tables";
import {
  type Ctx,
  eatPunc,
  eatWord,
  expected,
  expectPunc,
  expectWord,
  isIntroducer,
  isNameToken,
  isOp,
  isPunc,
  isWord,
  literalForm,
  readCharsetName,
  readName,
  readNumber,
  readPartAfterDot,
  readSysVarParts,
  type Tok,
} from "./tokens";

/** `Omit` over each member of a union. */
type Without<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

// --- the AST ---

/** A data type in CAST / CONVERT: MySQL's `cast_type`, smaller than a column's. */
export interface CastType {
  kind: "castType";
  /** Lower case: `char`, `binary`, `nchar`, `signed`, `unsigned`, `date`, `datetime`, `time`, `year`, `decimal`, `json`, `double`, `float`, `real`, or a spatial type. */
  name: string;
  /** Length, precision or `[m, d]`, as written (`CHAR(10)`, `DECIMAL(5, 2)`). */
  size?: string[];
  /** `CHAR … CHARACTER SET cs` / `CHARSET cs`. */
  charset?: string;
  span: Span;
}

export type Expr =
  | { kind: "name"; parts: string[]; span: Span }
  | { kind: "star"; parts: string[]; span: Span }
  | { kind: "number"; raw: string; span: Span }
  | { kind: "string"; value: string; national?: true; charset?: string; span: Span }
  | { kind: "hexString"; value: string; form: "x" | "0x"; charset?: string; span: Span }
  | { kind: "bitString"; value: string; form: "b" | "0b"; charset?: string; span: Span }
  | { kind: "bool"; value: boolean; span: Span }
  | { kind: "null"; span: Span }
  | { kind: "temporal"; type: "date" | "time" | "timestamp"; value: string; odbc?: true; span: Span }
  | { kind: "param"; span: Span }
  | { kind: "userVar"; name: string; span: Span }
  | {
      kind: "sysVar";
      scope?: "global" | "session" | "local" | "persist" | "persist_only";
      /** One or two parts, each as written (a backticked part may hold dots, or be empty). */
      name: string[];
      span: Span;
    }
  | { kind: "assign"; target: string; value: Expr; span: Span }
  | { kind: "binary"; op: string; left: Expr; right: Expr; span: Span }
  | { kind: "unary"; op: "-" | "+" | "~" | "!" | "not"; operand: Expr; span: Span }
  | { kind: "binaryCast"; operand: Expr; span: Span }
  | { kind: "collate"; operand: Expr; collation: string; span: Span }
  | { kind: "concat"; left: Expr; right: Expr; span: Span }
  | { kind: "between"; operand: Expr; low: Expr; high: Expr; not?: true; span: Span }
  | { kind: "in"; operand: Expr; list: Expr[]; not?: true; span: Span }
  | {
      kind: "like";
      op: "like" | "regexp" | "soundsLike";
      operand: Expr;
      pattern: Expr;
      escape?: Expr;
      not?: true;
      span: Span;
    }
  | { kind: "memberOf"; operand: Expr; json: Expr; span: Span }
  | { kind: "isNull"; operand: Expr; not?: true; span: Span }
  | { kind: "isTruth"; operand: Expr; test: "true" | "false" | "unknown"; not?: true; span: Span }
  | { kind: "jsonExtract"; op: "->" | "->>"; column: Expr; path: Expr; span: Span }
  | { kind: "interval"; value: Expr; unit: string; span: Span }
  | { kind: "row"; items: Expr[]; keyword?: true; span: Span }
  | { kind: "case"; operand?: Expr; whens: { when: Expr; result: Expr }[]; else?: Expr; span: Span }
  | { kind: "cast"; expr: Expr; type: CastType; atTimeZone?: Expr; array?: true; span: Span }
  | { kind: "convert"; expr: Expr; type?: CastType; using?: string; span: Span }
  /**
   * `quoted`: MySQL reads the name as a plain identifier, not a keyword: a
   * one-part name written backticked, or a space-sensitive builtin's name
   * followed by a comment, or (without IGNORE_SPACE) a space, before `(`. For a
   * keyword-scanned builtin (NOW, SUBSTRING, COUNT, IF, …) that makes a call to
   * a stored function of that name; a native function (CONCAT) is the same
   * function either way. The printer keeps it backticked.
   */
  | { kind: "call"; name: string[]; args: Expr[]; quoted?: true; span: Span }
  | { kind: "niladic"; name: string; parens?: true; precision?: string; span: Span }
  | {
      kind: "aggregate";
      name: string;
      args: Expr[];
      distinct?: true;
      star?: true;
      orderBy?: { expr: Expr; desc?: true }[];
      separator?: Expr;
      /** `OVER …`: the aggregate as a window function. */
      over?: Over;
      span: Span;
    }
  /** `(query)`: a scalar or row subquery. */
  | { kind: "subquery"; query: Query; span: Span }
  | { kind: "exists"; query: Query; span: Span }
  /** `x [NOT] IN (query)`. */
  | { kind: "inQuery"; operand: Expr; query: Query; not?: true; span: Span }
  /** `x op ANY|ALL (query)`; SOME folds into ANY, as the digest folds them. */
  | { kind: "quantified"; op: string; left: Expr; quantifier: "any" | "all"; query: Query; span: Span }
  /**
   * A window function: ROW_NUMBER, RANK, …, LEAD, LAG, FIRST_VALUE, LAST_VALUE, NTH_VALUE. `from`
   * is NTH_VALUE's FROM FIRST|LAST; `nulls` the RESPECT|IGNORE NULLS written.
   */
  | {
      kind: "windowCall";
      name: string;
      args: Expr[];
      from?: "first" | "last";
      nulls?: "respect" | "ignore";
      over: Over;
      span: Span;
    }
  | { kind: "trim"; side?: "leading" | "trailing" | "both"; remove?: Expr; from: Expr; span: Span }
  | { kind: "substring"; name: "substring" | "substr"; expr: Expr; from: Expr; for?: Expr; span: Span }
  | { kind: "position"; needle: Expr; haystack: Expr; span: Span }
  | { kind: "extract"; unit: string; from: Expr; span: Span }
  | { kind: "char"; args: Expr[]; using?: string; span: Span }
  | { kind: "dateAdd"; name: "date_add" | "date_sub" | "adddate" | "subdate"; date: Expr; interval: Expr; span: Span }
  | { kind: "timestampAdd"; name: "timestampadd" | "timestampdiff"; unit: string; a: Expr; b: Expr; span: Span }
  | { kind: "getFormat"; type: "date" | "time" | "datetime" | "timestamp"; format: Expr; span: Span }
  | {
      kind: "weightString";
      expr: Expr;
      as?: { type: "char" | "binary"; length: string };
      /** The older form's three numbers: `WEIGHT_STRING(s, n, n, n)`. */
      levels?: [string, string, string];
      span: Span;
    }
  | { kind: "match"; columns: Expr[]; against: Expr; modifier?: string; span: Span }
  | { kind: "valuesOf"; name: "values" | "default"; column: Expr; span: Span };

export type ExprKind = Expr["kind"];

// --- binding powers ---

/** Binding powers inside the climbing loop (expr) and the two Pratt tables (bitExpr, simpleExpr). The printer uses print/levels.ts. */
export const BP = {
  expr: { or: 1, xor: 2, and: 3 },
  bitExpr: { "|": 1, "&": 2, shift: 3, additive: 4, multiplicative: 5, "^": 6 },
  simpleExpr: { concat: 1, unary: 2, bang: 3, binary: 4, collate: 5 },
} as const;

export const COMPARISONS = ["=", "<=>", ">=", ">", "<=", "<", "<>", "!="] as const;

/** The INTERVAL units, lower case, and their `SQL_TSI_` spellings. */
export const INTERVAL_UNITS: ReadonlySet<string> = new Set([
  "microsecond",
  "second",
  "minute",
  "hour",
  "day",
  "week",
  "month",
  "quarter",
  "year",
  "second_microsecond",
  "minute_microsecond",
  "minute_second",
  "hour_microsecond",
  "hour_second",
  "hour_minute",
  "day_microsecond",
  "day_second",
  "day_minute",
  "day_hour",
  "year_month",
  "sql_tsi_microsecond",
  "sql_tsi_second",
  "sql_tsi_minute",
  "sql_tsi_hour",
  "sql_tsi_day",
  "sql_tsi_week",
  "sql_tsi_month",
  "sql_tsi_quarter",
  "sql_tsi_year",
]);

/** Aggregates read with `DISTINCT` and (COUNT) `*`; a quoted name is a stored function instead. */
export const AGGREGATES: ReadonlySet<string> = new Set([
  "avg",
  "bit_and",
  "bit_or",
  "bit_xor",
  "count",
  "group_concat",
  "json_arrayagg",
  "json_objectagg",
  "max",
  "min",
  "std",
  "st_collect",
  "stddev",
  "stddev_pop",
  "stddev_samp",
  "sum",
  "var_pop",
  "var_samp",
  "variance",
]);

/** The window functions: reserved words, read as their own calls with OVER required. */
export const WINDOW_FUNCTIONS: ReadonlySet<string> = new Set([
  "cume_dist",
  "dense_rank",
  "first_value",
  "lag",
  "last_value",
  "lead",
  "nth_value",
  "ntile",
  "percent_rank",
  "rank",
  "row_number",
]);
/** The window functions that take RESPECT|IGNORE NULLS. */
const WINDOW_NULLS = new Set(["first_value", "lag", "last_value", "lead", "nth_value"]);

/** Words MySQL reads as their own expression, with optional parentheses. */
export const NILADIC: ReadonlySet<string> = new Set([
  "current_date",
  "current_time",
  "current_timestamp",
  "current_user",
  "localtime",
  "localtimestamp",
  "utc_date",
  "utc_time",
  "utc_timestamp",
]);
const NILADIC_PRECISION = new Set([
  "current_time",
  "current_timestamp",
  "localtime",
  "localtimestamp",
  "utc_time",
  "utc_timestamp",
]);

/**
 * Reserved words MySQL still reads as a plain function name before `(`
 * (`IF(…)`, `LEFT(…)`), found by sending each reserved word to both servers as
 * a call with up to four arguments.
 */
export const RESERVED_CALLS: ReadonlySet<string> = new Set([
  "database",
  "grouping",
  "if",
  "insert",
  "left",
  "mod",
  "repeat",
  "replace",
  "right",
  "schema",
]);

/**
 * Words with a form of their own that fall back to a plain call when it
 * doesn't apply (`SUBSTRING(s, 2)`, `ADDDATE(d, 1)`): written bare, such a call
 * reads back as the same plain call.
 */
export const CALL_FALLBACK: ReadonlySet<string> = new Set(["adddate", "interval", "subdate", "substr", "substring"]);

/**
 * The non-reserved keywords, in both versions' lists, that MySQL calls: a keyword is never MySQL's
 * IDENT_sys, so it names no stored function, and one-part and unquoted it is a call only where
 * MySQL has a form for it. Found by sending every keyword to both servers as `SELECT 0, <kw>(…) AS
 * v` with 0 to 4 numbers, and the refused ones again with strings and columns (JSON_VALUE needs a
 * string path). `callKeywordRows` (test/mysql/expression-rows.ts) pins each keyword's answer.
 * Reserved words are called through `RESERVED_CALLS` and the forms; words only one version lists are
 * the other's IDENT_sys, so they stay callable.
 */
export const CALLABLE_KEYWORDS: ReadonlySet<string> = new Set([
  "ascii",
  "avg",
  "charset",
  "coalesce",
  "collation",
  "date",
  "day",
  "format",
  "geomcollection",
  "geometrycollection",
  "hour",
  "json_value",
  "linestring",
  "microsecond",
  "minute",
  "month",
  "multilinestring",
  "multipoint",
  "multipolygon",
  "point",
  "polygon",
  "quarter",
  "reverse",
  "row_count",
  "second",
  "sql_tsi_day",
  "sql_tsi_hour",
  "sql_tsi_minute",
  "sql_tsi_month",
  "sql_tsi_quarter",
  "sql_tsi_second",
  "sql_tsi_week",
  "sql_tsi_year",
  "time",
  "timestamp",
  "truncate",
  "user",
  "week",
  "weight_string",
  "year",
]);

/** Whether a one-part, unquoted name before `(` is a call: no keyword, or one MySQL calls. */
export const callableName = (name: string): boolean =>
  !KEYWORDS_BOTH.has(name.toUpperCase()) || CALLABLE_KEYWORDS.has(name.toLowerCase());

/** A call's arity, by name: SQL_TSI_<unit> is MySQL's lexer alias of <unit>, and takes its arguments. */
const arityOf = (name: string): readonly [number, number] | undefined => {
  const word = name.toLowerCase();
  // Only the unit keywords alias: another name so spelled is a stored function (`sql_tsi_if(1)`).
  const alias = word.startsWith("sql_tsi_") && CALLABLE_KEYWORDS.has(word);
  return CALL_ARITY[alias ? word.slice("sql_tsi_".length) : word];
};

/**
 * Keyword calls with a fixed number of arguments, unquoted: MySQL's grammar
 * reads them by name and refuses another count (`IF(1, 2)` is a syntax error),
 * found by sending each to both servers with 0 to 4 arguments. A quoted name
 * is a stored function, with any count.
 */
export const CALL_ARITY: Readonly<Record<string, readonly [number, number]>> = {
  ascii: [1, 1],
  charset: [1, 1],
  coalesce: [1, Number.POSITIVE_INFINITY],
  collation: [1, 1],
  curdate: [0, 0],
  curtime: [0, 1],
  database: [0, 0],
  date: [1, 1],
  day: [1, 1],
  format: [2, 3],
  geometrycollection: [0, Number.POSITIVE_INFINITY],
  grouping: [1, Number.POSITIVE_INFINITY],
  hour: [1, 1],
  if: [3, 3],
  insert: [4, 4],
  left: [2, 2],
  linestring: [1, Number.POSITIVE_INFINITY],
  microsecond: [1, 1],
  minute: [1, 1],
  mod: [2, 2],
  month: [1, 1],
  multilinestring: [1, Number.POSITIVE_INFINITY],
  multipoint: [1, Number.POSITIVE_INFINITY],
  multipolygon: [1, Number.POSITIVE_INFINITY],
  now: [0, 1],
  point: [2, 2],
  polygon: [1, Number.POSITIVE_INFINITY],
  quarter: [1, 1],
  repeat: [2, 2],
  replace: [3, 3],
  reverse: [1, 1],
  right: [2, 2],
  row_count: [0, 0],
  schema: [0, 0],
  second: [1, 1],
  sysdate: [0, 1],
  time: [1, 1],
  timestamp: [1, 2],
  truncate: [2, 2],
  user: [0, 0],
  week: [1, 2],
  year: [1, 1],
  // Aliases (MID is SUBSTRING; SESSION_USER and SYSTEM_USER are USER).
  mid: [2, 3],
  session_user: [0, 0],
  system_user: [0, 0],
  // The comma forms of the words with a form of their own.
  adddate: [2, 2],
  subdate: [2, 2],
  substr: [2, 3],
  substring: [2, 3],
};

/** Aggregates' argument counts (COUNT takes several only with DISTINCT), and those that take DISTINCT. */
export const AGGREGATE_ARITY: Readonly<Record<string, readonly [number, number]>> = {
  group_concat: [1, Number.POSITIVE_INFINITY],
  json_objectagg: [2, 2],
};
export const AGGREGATE_DISTINCT: ReadonlySet<string> = new Set([
  "avg",
  "count",
  "group_concat",
  "max",
  "min",
  "st_collect",
  "sum",
]);

/**
 * Builtins whose name, followed by a space before `(`, makes a call to a
 * stored function of that name unless IGNORE_SPACE is on (MySQL's scanner
 * reads them as keywords only when `(` touches them). Found by sending each
 * builtin to both servers, spaced, with and without IGNORE_SPACE; the rest
 * (AVG, CONCAT, IF, …) read the same either way.
 */
export const SPACE_SENSITIVE: ReadonlySet<string> = new Set([
  "adddate",
  "mid",
  "session_user",
  "st_collect",
  "system_user",
  "bit_and",
  "bit_or",
  "bit_xor",
  "cast",
  "count",
  "curdate",
  "curtime",
  "date_add",
  "date_sub",
  "extract",
  "group_concat",
  "json_arrayagg",
  "json_objectagg",
  "max",
  "min",
  "now",
  "position",
  "std",
  "stddev",
  "stddev_pop",
  "stddev_samp",
  "subdate",
  "substr",
  "substring",
  "sum",
  "sysdate",
  "trim",
  "var_pop",
  "var_samp",
  "variance",
]);

/**
 * The space-sensitive builtins MySQL's lexer reads as a function token, never a name, when `(`
 * touches them (or follows whitespace alone under IGNORE_SPACE): `CALL count()` and `INSERT INTO
 * now(a) …` are syntax errors. Probed for every SPACE_SENSITIVE word on both servers: the rest
 * (ADDDATE, SUBDATE, SESSION_USER, SYSTEM_USER, ST_COLLECT) are names there too.
 */
export const FUNCTION_SYMBOLS: ReadonlySet<string> = new Set(
  [...SPACE_SENSITIVE].filter((w) => !["adddate", "subdate", "session_user", "system_user", "st_collect"].includes(w)),
);

/** The words a statement starts with (or `(`, a parenthesised query). */
const STATEMENT_WORDS = [
  "select",
  "with",
  "table",
  "values",
  "create",
  "insert",
  "replace",
  "update",
  "delete",
  "load",
  "do",
  "call",
  "set",
  "use",
  "lock",
  "unlock",
  "start",
  "begin",
  "commit",
  "rollback",
  "savepoint",
  "release",
  "xa",
  "prepare",
  "execute",
  "deallocate",
  "drop",
  "alter",
  "truncate",
  "rename",
  "grant",
  "revoke",
  "show",
  "describe",
  "desc",
  "explain",
];

/** Words the expression grammar dispatches on before `(` to a node other than a plain call. */
export const CALL_FORMS: ReadonlySet<string> = new Set([
  ...AGGREGATES,
  ...NILADIC,
  "adddate",
  "binary",
  "case",
  "cast",
  "char",
  "character",
  "convert",
  "date_add",
  "date_sub",
  "default",
  "exists",
  "extract",
  "get_format",
  "interval",
  "match",
  "not",
  "position",
  "row",
  "subdate",
  "substr",
  "substring",
  "timestampadd",
  "timestampdiff",
  "trim",
  "values",
  "weight_string",
]);

const CAST_TYPES = new Set([
  "binary",
  "char",
  "nchar",
  "signed",
  "unsigned",
  "date",
  "datetime",
  "time",
  "year",
  "decimal",
  "json",
  "double",
  "float",
  "real",
  "point",
  "linestring",
  "polygon",
  "multipoint",
  "multilinestring",
  "multipolygon",
  "geometrycollection",
]);
const MATCH_MODIFIERS = [
  ["in", "natural", "language", "mode", "with", "query", "expansion"],
  ["in", "natural", "language", "mode"],
  ["in", "boolean", "mode"],
  ["with", "query", "expansion"],
] as const;

const STRING_LEADS: readonly FirstEntry<MysqlTokenType>[] = [{ type: "string" }, { type: "nstring" }];

// --- the grammar factory ---

export interface MysqlGrammar {
  /** One expression and the end of input. */
  expression: Grammar<Expr, MysqlTokenType>;
  /** The expression rule itself, for statement rules built on it. */
  expr: Rule<Expr, MysqlTokenType>;
  /** One statement, an optional `;`, and the end of input: what the server's digest takes. */
  statement: Grammar<Stmt, MysqlTokenType>;
  /**
   * Statements separated by `;`, as `parse` will read them: a trailing `;` is
   * optional, an empty statement yields nothing, and `diagnose` recovers at
   * each `;`.
   */
  statements: Grammar<Stmt[], MysqlTokenType>;
}

const built = new Map<string, MysqlGrammar>();

/** The grammar for one set of sql_mode names, built on first use and kept (at most 32 mode sets). */
export const createMysqlGrammar = (modes: Iterable<string> = []): MysqlGrammar => {
  const names = [...modes];
  const key = modeKey(names);
  let grammar = built.get(key);
  if (grammar === undefined) {
    grammar = buildGrammar(parsingModes(names));
    built.set(key, grammar);
  }
  return grammar;
};

const buildGrammar = (modes: readonly MysqlMode[]): MysqlGrammar => {
  const pipesAsConcat = modes.includes("PIPES_AS_CONCAT");
  const highNot = modes.includes("HIGH_NOT_PRECEDENCE");
  const ignoreSpace = modes.includes("IGNORE_SPACE");

  // The layers refer to each other through these, bound once all are built
  // (below). Plain variables rather than `lazy()` rules and direct
  // `rule.parse(ctx)` calls keep each nesting level's stack short: a
  // parenthesis passes through every layer, and deep nesting must not
  // overflow the stack early (SECURITY.md).
  let expr: Rule<Expr, MysqlTokenType>;
  // The query rules, built over the expression rules once they exist: subqueries close the loop.
  let queries: QueryRules;
  let notExpr: Rule<Expr, MysqlTokenType>;
  let bitExpr: Rule<Expr, MysqlTokenType>;
  let simpleExpr: Rule<Expr, MysqlTokenType>;

  const exprList = (ctx: Ctx): Expr[] => {
    const items = [expr.parse(ctx)];
    while (eatPunc(ctx, ",")) items.push(expr.parse(ctx));
    return items;
  };
  /** `( expr, … )`, the cursor on `(`. */
  const parenList = (ctx: Ctx): Expr[] => {
    expectPunc(ctx, "(");
    const items = exprList(ctx);
    expectPunc(ctx, ")");
    return items;
  };
  /** Refuses a keyword call's argument count where MySQL's grammar does. */
  const checkArity = (
    ctx: Ctx,
    start: ReturnType<Ctx["position"]>,
    name: string,
    count: number,
    arity?: readonly [number, number],
  ): void => {
    if (arity === undefined || (count >= arity[0] && count <= arity[1])) return;
    const [min, max] = arity;
    const counts =
      max === Number.POSITIVE_INFINITY
        ? `at least ${min}`
        : min === max
          ? `${min}`
          : max === min + 1
            ? `${min} or ${max}`
            : `${min} to ${max}`;
    ctx.croak(
      `${name.toUpperCase()} takes ${counts} argument${min === 1 && max === 1 ? "" : "s"}`,
      start,
      ctx.position(),
    );
  };

  /**
   * Whether `(` follows a name such that MySQL reads a stored-function call: a
   * comment between them always; a space only without IGNORE_SPACE.
   */
  const spacedCall = (name: Tok, next: Tok | null): boolean =>
    isPunc(next, "(") &&
    (followsComment(next) ||
      (!ignoreSpace &&
        (next.position.start.row !== name.position.end.row || next.position.start.col !== name.position.end.col)));
  /** `name (args)`: a stored function of that name, as MySQL reads a spaced space-sensitive builtin. */
  const storedCall = (ctx: Ctx): Expr => {
    const start = ctx.position();
    const name = ctx.next()!;
    ctx.next();
    const args = isPunc(ctx.peek(), ")") ? [] : exprList(ctx);
    expectPunc(ctx, ")");
    noWindow(ctx);
    return { kind: "call", name: [rawName(name)], args, quoted: true, span: ctx.spanFrom(start) };
  };

  /** `OVER` after a call that isn't a window function or an aggregate: a syntax error in MySQL. */
  const noWindow = (ctx: Ctx): void => {
    if (isWord(ctx.peek(), "over")) ctx.croak("OVER follows only a window function or an aggregate");
  };

  /** `( query )`, the cursor on `(`: the query may itself start with a parenthesis. */
  const parenthesisedQuery = (ctx: Ctx): Query => {
    expectPunc(ctx, "(");
    const query = queries.readSubquery(ctx);
    expectPunc(ctx, ")");
    return query;
  };

  /**
   * A window function and its OVER, the cursor on its name: ROW_NUMBER, RANK, DENSE_RANK,
   * PERCENT_RANK and CUME_DIST take nothing; NTILE a count; LEAD and LAG an expression, an offset
   * and a default; FIRST_VALUE and LAST_VALUE an expression; NTH_VALUE an expression and a simple
   * expression (MySQL's simple_expr: `(1 + 1)`, `-1`, a call, but not `1 + 1`), then FROM FIRST|LAST.
   * NTILE's count and LEAD and LAG's offset are a whole number, `?` or a variable, not an expression.
   */
  const windowCall = (ctx: Ctx): Expr => {
    const start = ctx.position();
    const name = ctx.next()!.value;
    expectPunc(ctx, "(");
    const args: Expr[] = [];
    switch (name) {
      case "ntile":
        args.push(queries.stableInteger(ctx));
        break;
      case "lead":
      case "lag":
        args.push(expr.parse(ctx));
        if (eatPunc(ctx, ",")) {
          args.push(queries.stableInteger(ctx));
          if (eatPunc(ctx, ",")) args.push(expr.parse(ctx));
        }
        break;
      case "first_value":
      case "last_value":
        args.push(expr.parse(ctx));
        break;
      case "nth_value":
        args.push(expr.parse(ctx));
        expectPunc(ctx, ",");
        args.push(simpleExpr.parse(ctx));
        break;
    }
    expectPunc(ctx, ")");
    const node: Omit<Extract<Expr, { kind: "windowCall" }>, "span" | "over"> = { kind: "windowCall", name, args };
    if (name === "nth_value" && eatWord(ctx, "from")) {
      node.from = eatWord(ctx, "first") ? "first" : eatWord(ctx, "last") ? "last" : expected(ctx, "FIRST or LAST");
    }
    if (WINDOW_NULLS.has(name) && isWord(ctx.peek(), "respect", "ignore")) {
      node.nulls = ctx.next()!.value as "respect" | "ignore";
      expectWord(ctx, "nulls");
    }
    if (!isWord(ctx.peek(), "over")) return expected(ctx, "OVER");
    return { ...node, over: queries.over(ctx), span: ctx.spanFrom(start) };
  };

  // --- literals ---

  /** A string, with the plain strings that follow joined on, as MySQL's grammar joins them. */
  const stringLiteral = (ctx: Ctx, start = ctx.position(), charset?: string): Expr => {
    const lead = ctx.next()!;
    let value = lead.value;
    while (ctx.peek()?.type === "string") value += ctx.next()!.value;
    return {
      kind: "string",
      value,
      ...(lead.type === "nstring" && { national: true as const }),
      ...(charset !== undefined && { charset }),
      span: ctx.spanFrom(start),
    };
  };

  /** Exactly one string, where MySQL's grammar takes one (a JSON path, SEPARATOR, AT TIME ZONE): no join. */
  const oneString = (ctx: Ctx): Expr => {
    const tok = ctx.next()!;
    return {
      kind: "string",
      value: tok.value,
      ...(tok.type === "nstring" && { national: true as const }),
      span: tok.position,
    };
  };

  const hexOrBit = (ctx: Ctx, start: ReturnType<Ctx["position"]>, charset?: string): Expr => {
    const tok = ctx.next()!;
    const quoted = literalForm(tok) === "quoted";
    const node: Expr =
      tok.type === "hexstring"
        ? { kind: "hexString", value: tok.value, form: quoted ? "x" : "0x", span: tok.position }
        : { kind: "bitString", value: tok.value, form: quoted ? "b" : "0b", span: tok.position };
    return { ...node, ...(charset !== undefined && { charset }), span: ctx.spanFrom(start) } as Expr;
  };

  /** `_cs'…'`, `_cs X'…'`, `_cs 0b1`: the introducer and its literal. */
  const introduced = (ctx: Ctx): Expr => {
    const start = ctx.position();
    const charset = ctx.next()!.value.slice(1);
    const tok = ctx.peek();
    if (tok?.type === "string") return stringLiteral(ctx, start, charset);
    if (tok?.type === "hexstring" || tok?.type === "bitstring") return hexOrBit(ctx, start, charset);
    return expected(ctx, `a string after the character set introducer _${charset}`);
  };

  const castType = (ctx: Ctx): CastType => {
    const start = ctx.position();
    const tok = ctx.peek();
    if (tok === null || tok.type !== "ident" || !CAST_TYPES.has(tok.value)) return expected(ctx, "a type");
    const name = ctx.next()!.value;
    const node: CastType = { kind: "castType", name, span: tok.position };
    if (name === "signed" || name === "unsigned") eatWord(ctx, "integer") || eatWord(ctx, "int");
    if (name === "double") eatWord(ctx, "precision");
    if (isPunc(ctx.peek(), "(") && name !== "signed" && name !== "unsigned") {
      ctx.next();
      const size = [readNumber(ctx)];
      if (name === "decimal" && eatPunc(ctx, ",")) size.push(readNumber(ctx));
      expectPunc(ctx, ")");
      node.size = size;
    }
    if (name === "char" && (isWord(ctx.peek(), "character") || isWord(ctx.peek(), "charset"))) {
      if (ctx.next()!.value === "character") expectWord(ctx, "set");
      node.charset = readCharsetName(ctx);
    }
    return { ...node, span: ctx.spanFrom(start) };
  };

  const intervalUnit = (ctx: Ctx): string => {
    const tok = ctx.peek();
    if (tok === null || tok.type !== "ident" || !INTERVAL_UNITS.has(tok.value))
      return expected(ctx, "an interval unit");
    return ctx.next()!.value;
  };
  /** `INTERVAL e unit`, the cursor on INTERVAL: the value is a whole expression, ending at the unit. */
  const intervalValue = (ctx: Ctx): Expr => {
    const start = ctx.position();
    expectWord(ctx, "interval");
    const value = expr.parse(ctx);
    const unit = intervalUnit(ctx);
    return { kind: "interval", value, unit, span: ctx.spanFrom(start) };
  };

  // --- names, calls and the keyword forms ---

  /** `-> 'path'` / `->> 'path'` after a column reference, read at the token level: `(c) -> …` is refused. */
  const jsonTail = (ctx: Ctx, start: ReturnType<Ctx["position"]>, column: Expr): Expr => {
    const arrow = ctx.peek();
    if (!isOp(arrow, "->", "->>")) return column;
    ctx.next();
    if (ctx.peek()?.type !== "string") return expected(ctx, "a JSON path string");
    const path = oneString(ctx);
    return { kind: "jsonExtract", op: arrow.value as "->" | "->>", column, path, span: ctx.spanFrom(start) };
  };

  /** A column name, dotted or not, and nothing more: where MySQL's grammar takes only that (MATCH, VALUES(), DEFAULT()). */
  const columnName = (ctx: Ctx): Expr => {
    const start = ctx.position();
    const parts = [readName(ctx)];
    while (eatPunc(ctx, ".")) parts.push(readPartAfterDot(ctx));
    return { kind: "name", parts, span: ctx.spanFrom(start) };
  };

  /** A name and what may follow it: dotted parts (any word after a dot), `.*`, a call, `->` / `->>`. */
  const nameOrCall = (ctx: Ctx, start = ctx.position(), parts: string[] = [], lastQuoted = false): Expr => {
    if (parts.length === 0) {
      lastQuoted = ctx.peek()?.type === "qident";
      parts.push(readName(ctx));
    }
    // A column is at most db.t.c, a star db.t.*, a call db.f(…).
    while (isPunc(ctx.peek(), ".")) {
      const dot = ctx.position();
      ctx.next();
      if (isOp(ctx.peek(), "*")) {
        if (parts.length > 2) return ctx.croak("A star names at most a database and a table", dot, ctx.position());
        ctx.next();
        return { kind: "star", parts, span: ctx.spanFrom(start) };
      }
      if (parts.length === 3) return ctx.croak("A name has at most three parts", dot, ctx.position());
      lastQuoted = ctx.peek()?.type === "qident";
      parts.push(readPartAfterDot(ctx));
    }
    // A keyword MySQL doesn't call is a name here, `(` after it a syntax error (`status(1)`).
    if (isPunc(ctx.peek(), "(") && (parts.length > 1 || lastQuoted || callableName(parts[0]!))) {
      if (parts.length > 2) return ctx.croak("A function name has at most two parts", start, ctx.position());
      ctx.next();
      const args = isPunc(ctx.peek(), ")") ? [] : exprList(ctx);
      expectPunc(ctx, ")");
      if (parts.length === 1 && !lastQuoted) checkArity(ctx, start, parts[0]!, args.length, arityOf(parts[0]!));
      noWindow(ctx);
      return {
        kind: "call",
        name: parts,
        args,
        // Only a one-part name can be a builtin; `db.f(…)` is always a stored function.
        ...(lastQuoted && parts.length === 1 && { quoted: true as const }),
        span: ctx.spanFrom(start),
      };
    }
    return jsonTail(ctx, start, { kind: "name", parts, span: ctx.spanFrom(start) });
  };

  /** `ORDER BY e [ASC|DESC], …` inside GROUP_CONCAT. */
  const orderByList = (ctx: Ctx): { expr: Expr; desc?: true }[] => {
    const items: { expr: Expr; desc?: true }[] = [];
    do {
      const item = expr.parse(ctx);
      if (eatWord(ctx, "desc")) items.push({ expr: item, desc: true });
      else {
        eatWord(ctx, "asc");
        items.push({ expr: item });
      }
    } while (eatPunc(ctx, ","));
    return items;
  };

  const aggregate = (ctx: Ctx, start: ReturnType<Ctx["position"]>, name: string): Expr => {
    expectPunc(ctx, "(");
    if (name === "count" && isOp(ctx.peek(), "*")) {
      ctx.next();
      expectPunc(ctx, ")");
      const over = isWord(ctx.peek(), "over") ? queries.over(ctx) : undefined;
      return { kind: "aggregate", name, args: [], star: true, ...(over && { over }), span: ctx.spanFrom(start) };
    }
    const distinct = eatWord(ctx, "distinct") || eatWord(ctx, "distinctrow");
    if (distinct && !AGGREGATE_DISTINCT.has(name)) {
      ctx.croak(`${name.toUpperCase()} doesn't take DISTINCT`, start, ctx.position());
    }
    if (!distinct && isWord(ctx.peek(), "all")) {
      if (name === "group_concat") ctx.croak("GROUP_CONCAT doesn't take ALL", start, ctx.position());
      ctx.next();
    }
    const args = exprList(ctx);
    const arity: readonly [number, number] =
      AGGREGATE_ARITY[name] ?? (name === "count" && distinct ? [1, Number.POSITIVE_INFINITY] : [1, 1]);
    checkArity(ctx, start, name, args.length, arity);
    let orderBy: { expr: Expr; desc?: true }[] | undefined;
    let separator: Expr | undefined;
    if (name === "group_concat") {
      if (eatWord(ctx, "order")) {
        expectWord(ctx, "by");
        orderBy = orderByList(ctx);
      }
      if (eatWord(ctx, "separator")) {
        if (ctx.peek()?.type !== "string") return expected(ctx, "a separator string");
        separator = oneString(ctx);
      }
    }
    expectPunc(ctx, ")");
    const over = isWord(ctx.peek(), "over") ? queries.over(ctx) : undefined;
    return {
      kind: "aggregate",
      name,
      args,
      ...(distinct && { distinct: true as const }),
      ...(orderBy !== undefined && { orderBy }),
      ...(separator !== undefined && { separator }),
      ...(over && { over }),
      span: ctx.spanFrom(start),
    };
  };

  const caseExpr = (ctx: Ctx, start: ReturnType<Ctx["position"]>): Expr => {
    const operand = isWord(ctx.peek(), "when") ? undefined : expr.parse(ctx);
    const whens: { when: Expr; result: Expr }[] = [];
    while (eatWord(ctx, "when")) {
      const when = expr.parse(ctx);
      expectWord(ctx, "then");
      whens.push({ when, result: expr.parse(ctx) });
    }
    if (whens.length === 0) return expected(ctx, "WHEN");
    const otherwise = eatWord(ctx, "else") ? expr.parse(ctx) : undefined;
    expectWord(ctx, "end");
    return {
      kind: "case",
      ...(operand !== undefined && { operand }),
      whens,
      ...(otherwise !== undefined && { else: otherwise }),
      span: ctx.spanFrom(start),
    };
  };

  /** The rest of a plain call whose first argument is read: `, b, …)`. */
  const plainCallRest = (ctx: Ctx, start: ReturnType<Ctx["position"]>, name: Tok, first: Expr): Expr => {
    const args = [first];
    while (eatPunc(ctx, ",")) args.push(expr.parse(ctx));
    expectPunc(ctx, ")");
    checkArity(ctx, start, name.value, args.length, CALL_ARITY[name.value]);
    noWindow(ctx);
    return { kind: "call", name: [rawName(name)], args, span: ctx.spanFrom(start) };
  };

  /** The words read as their own construct before `(` (or, for some, without one). Null: not this word's form. */
  const keywordForm = (ctx: Ctx): Expr | null => {
    const tok = ctx.peek()!;
    const word = tok.value;
    const next = ctx.peekAhead(1);
    const paren = isPunc(next, "(");
    const start = ctx.position();

    if (word === "true" || word === "false") {
      ctx.next();
      return { kind: "bool", value: word === "true", span: tok.position };
    }
    if (word === "null") {
      ctx.next();
      return { kind: "null", span: tok.position };
    }
    if ((word === "date" || word === "time" || word === "timestamp") && next?.type === "string") {
      ctx.next();
      const value = ctx.next()!.value;
      return { kind: "temporal", type: word, value, span: ctx.spanFrom(start) };
    }
    if (NILADIC.has(word)) {
      ctx.next();
      if (!eatPunc(ctx, "(")) return { kind: "niladic", name: word, span: ctx.spanFrom(start) };
      const precision = NILADIC_PRECISION.has(word) && ctx.peek()?.type === "number" ? readNumber(ctx) : undefined;
      expectPunc(ctx, ")");
      return {
        kind: "niladic",
        name: word,
        parens: true,
        ...(precision !== undefined && { precision }),
        span: ctx.spanFrom(start),
      };
    }
    if (word === "case") {
      ctx.next();
      return caseExpr(ctx, start);
    }
    if (word === "exists" && paren) {
      ctx.next();
      return { kind: "exists", query: parenthesisedQuery(ctx), span: ctx.spanFrom(start) };
    }
    if (word === "interval") {
      if (paren) {
        // INTERVAL(n, n1, …), the function, takes two or more arguments; else
        // the parenthesis opens an INTERVAL expression's value.
        if (intervalFunctionAhead(ctx)) return intervalFunction.parse(ctx);
      }
      return leadingInterval(ctx);
    }
    if (!paren) return null;

    if (AGGREGATES.has(word)) {
      ctx.next();
      return aggregate(ctx, start, word);
    }
    switch (word) {
      case "row": {
        ctx.next();
        const items = parenList(ctx);
        // MySQL's grammar is ROW '(' expr ',' expr_list ')': two values or more.
        if (items.length < 2) ctx.croak("ROW takes at least 2 values", start, ctx.position());
        return { kind: "row", items, keyword: true, span: ctx.spanFrom(start) };
      }
      case "cast": {
        ctx.next();
        expectPunc(ctx, "(");
        const value = expr.parse(ctx);
        let atTimeZone: Expr | undefined;
        if (eatWord(ctx, "at")) {
          expectWord(ctx, "time");
          expectWord(ctx, "zone");
          eatWord(ctx, "interval");
          if (ctx.peek()?.type !== "string") return expected(ctx, "a time zone string");
          atTimeZone = oneString(ctx);
        }
        expectWord(ctx, "as");
        const type = castType(ctx);
        const array = eatWord(ctx, "array");
        expectPunc(ctx, ")");
        return {
          kind: "cast",
          expr: value,
          type,
          ...(atTimeZone !== undefined && { atTimeZone }),
          ...(array && { array: true as const }),
          span: ctx.spanFrom(start),
        };
      }
      case "convert": {
        ctx.next();
        expectPunc(ctx, "(");
        const value = expr.parse(ctx);
        if (eatWord(ctx, "using")) {
          const using = readCharsetName(ctx);
          expectPunc(ctx, ")");
          return { kind: "convert", expr: value, using, span: ctx.spanFrom(start) };
        }
        expectPunc(ctx, ",");
        const type = castType(ctx);
        expectPunc(ctx, ")");
        return { kind: "convert", expr: value, type, span: ctx.spanFrom(start) };
      }
      // CHARACTER is MySQL's lexer alias of CHAR: `CHARACTER(65)` is CHAR's form.
      case "character":
      case "char": {
        ctx.next();
        expectPunc(ctx, "(");
        const args = exprList(ctx);
        const using = eatWord(ctx, "using") ? readCharsetName(ctx) : undefined;
        expectPunc(ctx, ")");
        return { kind: "char", args, ...(using !== undefined && { using }), span: ctx.spanFrom(start) };
      }
      case "trim": {
        ctx.next();
        expectPunc(ctx, "(");
        const sideTok = ctx.peek();
        const side = isWord(sideTok, "leading", "trailing", "both")
          ? (ctx.next()!.value as "leading" | "trailing" | "both")
          : undefined;
        let remove: Expr | undefined;
        let from: Expr;
        if (side !== undefined && eatWord(ctx, "from")) from = expr.parse(ctx);
        else {
          const first = expr.parse(ctx);
          if (eatWord(ctx, "from")) {
            remove = first;
            from = expr.parse(ctx);
          } else if (side === undefined) from = first;
          else return expected(ctx, "FROM");
        }
        expectPunc(ctx, ")");
        return {
          kind: "trim",
          ...(side !== undefined && { side }),
          ...(remove !== undefined && { remove }),
          from,
          span: ctx.spanFrom(start),
        };
      }
      case "substring":
      case "substr": {
        // The FROM / FOR form; with a comma it is a plain call.
        ctx.next();
        expectPunc(ctx, "(");
        const value = expr.parse(ctx);
        if (!eatWord(ctx, "from")) return plainCallRest(ctx, start, tok, value);
        const from = expr.parse(ctx);
        const length = eatWord(ctx, "for") ? expr.parse(ctx) : undefined;
        expectPunc(ctx, ")");
        return {
          kind: "substring",
          name: word,
          expr: value,
          from,
          ...(length !== undefined && { for: length }),
          span: ctx.spanFrom(start),
        };
      }
      case "position": {
        ctx.next();
        expectPunc(ctx, "(");
        const needle = bitExpr.parse(ctx);
        expectWord(ctx, "in");
        const haystack = expr.parse(ctx);
        expectPunc(ctx, ")");
        return { kind: "position", needle, haystack, span: ctx.spanFrom(start) };
      }
      case "extract": {
        ctx.next();
        expectPunc(ctx, "(");
        const unit = intervalUnit(ctx);
        expectWord(ctx, "from");
        const from = expr.parse(ctx);
        expectPunc(ctx, ")");
        return { kind: "extract", unit, from, span: ctx.spanFrom(start) };
      }
      case "date_add":
      case "date_sub":
      case "adddate":
      case "subdate": {
        // DATE_ADD(d, INTERVAL e unit); ADDDATE(d, n) without INTERVAL is a plain call.
        ctx.next();
        expectPunc(ctx, "(");
        const date = expr.parse(ctx);
        expectPunc(ctx, ",");
        // ADDDATE(d, n), and ADDDATE(d, INTERVAL(n, n1, …)) with the INTERVAL() function, are plain calls.
        const intervalNext =
          isWord(ctx.peek(), "interval") && !(isPunc(ctx.peekAhead(1), "(") && intervalFunctionAhead(ctx));
        if ((word === "adddate" || word === "subdate") && !intervalNext) {
          const args = [date, ...exprList(ctx)];
          expectPunc(ctx, ")");
          checkArity(ctx, start, word, args.length, CALL_ARITY[word]);
          noWindow(ctx);
          return { kind: "call", name: [rawName(tok)], args, span: ctx.spanFrom(start) };
        }
        const interval = intervalValue(ctx);
        expectPunc(ctx, ")");
        return { kind: "dateAdd", name: word, date, interval, span: ctx.spanFrom(start) };
      }
      case "timestampadd":
      case "timestampdiff": {
        ctx.next();
        expectPunc(ctx, "(");
        const unit = intervalUnit(ctx);
        expectPunc(ctx, ",");
        const a = expr.parse(ctx);
        expectPunc(ctx, ",");
        const b = expr.parse(ctx);
        expectPunc(ctx, ")");
        return { kind: "timestampAdd", name: word, unit, a, b, span: ctx.spanFrom(start) };
      }
      case "get_format": {
        ctx.next();
        expectPunc(ctx, "(");
        const typeTok = ctx.peek();
        if (!isWord(typeTok, "date", "time", "datetime", "timestamp")) return expected(ctx, "DATE, TIME or DATETIME");
        ctx.next();
        expectPunc(ctx, ",");
        const format = expr.parse(ctx);
        expectPunc(ctx, ")");
        return {
          kind: "getFormat",
          type: typeTok.value as "date" | "time" | "datetime" | "timestamp",
          format,
          span: ctx.spanFrom(start),
        };
      }
      case "weight_string": {
        ctx.next();
        expectPunc(ctx, "(");
        const value = expr.parse(ctx);
        let as: { type: "char" | "binary"; length: string } | undefined;
        if (eatWord(ctx, "as")) {
          const typeTok = ctx.peek();
          if (!isWord(typeTok, "char", "binary")) return expected(ctx, "CHAR or BINARY");
          ctx.next();
          expectPunc(ctx, "(");
          as = { type: typeTok.value as "char" | "binary", length: readNumber(ctx) };
          expectPunc(ctx, ")");
        }
        // The older form: `WEIGHT_STRING(s, n, n, n)`, three numbers.
        let levels: [string, string, string] | undefined;
        if (as === undefined && eatPunc(ctx, ",")) {
          const first = readNumber(ctx);
          expectPunc(ctx, ",");
          const second = readNumber(ctx);
          expectPunc(ctx, ",");
          levels = [first, second, readNumber(ctx)];
        }
        expectPunc(ctx, ")");
        return {
          kind: "weightString",
          expr: value,
          ...(as !== undefined && { as }),
          ...(levels !== undefined && { levels }),
          span: ctx.spanFrom(start),
        };
      }
      case "match": {
        ctx.next();
        expectPunc(ctx, "(");
        const columns = [columnName(ctx)];
        while (eatPunc(ctx, ",")) columns.push(columnName(ctx));
        expectPunc(ctx, ")");
        expectWord(ctx, "against");
        expectPunc(ctx, "(");
        const against = bitExpr.parse(ctx);
        let modifier: string | undefined;
        for (const words of MATCH_MODIFIERS) {
          if (words.every((w, i) => isWord(ctx.peekAhead(i), w))) {
            for (const _ of words) ctx.next();
            modifier = words.join(" ");
            break;
          }
        }
        expectPunc(ctx, ")");
        return {
          kind: "match",
          columns,
          against,
          ...(modifier !== undefined && { modifier }),
          span: ctx.spanFrom(start),
        };
      }
      case "values":
      case "default": {
        ctx.next();
        expectPunc(ctx, "(");
        const column = columnName(ctx);
        expectPunc(ctx, ")");
        return { kind: "valuesOf", name: word, column, span: ctx.spanFrom(start) };
      }
    }
    return null;
  };

  /**
   * Whether `INTERVAL(n, n1, …)`, the function, comes next (the cursor on INTERVAL, `(` after it):
   * a comma at the parenthesis's own depth before its `)`, unless the parenthesis holds a query
   * (a query word right after it, or a set operation, ORDER BY, LIMIT or locking at that depth
   * first: `INTERVAL ((SELECT 1) UNION SELECT 2, 3) DAY`). Otherwise the parenthesis opens an
   * INTERVAL value. A scan, not a trial parse: parsing each level twice made nested INTERVAL(
   * exponential (SECURITY.md); each scan reads its own parenthesis's tokens, so a parse costs at
   * most its length times the INTERVAL( nesting depth.
   */
  const intervalFunctionAhead = (ctx: Ctx): boolean => {
    if (startsQuery(ctx.peekAhead(2), ctx.peekAhead(3))) return false;
    let depth = 0;
    for (let i = 2; ; i++) {
      const tok = ctx.peekAhead(i);
      if (tok === null) return false;
      if (isPunc(tok, "(")) depth++;
      else if (isPunc(tok, ")")) {
        if (depth === 0) return false;
        depth--;
      } else if (depth === 0) {
        if (isPunc(tok, ",")) return true;
        // A query word after a dot is a name part (`INTERVAL(t.limit, 1)`).
        if (continuesQuery(tok) && !isPunc(ctx.peekAhead(i - 1), ".")) return false;
      }
    }
  };

  /** INTERVAL(n, n1, …): two or more arguments. */
  const intervalFunction = makeRule<Expr, MysqlTokenType>({
    parse: (ctx) => {
      const start = ctx.position();
      ctx.next();
      const args = parenList(ctx);
      if (args.length < 2) return expected(ctx, "a second INTERVAL() argument");
      return { kind: "call", name: ["INTERVAL"], args, span: ctx.spanFrom(start) };
    },
    first: () => [{ type: "ident", value: "interval" }],
    expected: () => "INTERVAL",
  });
  /**
   * `INTERVAL e unit + x`: the leading form, only with `+`. Its right side ends
   * before NOT/AND/XOR/OR, as the server reads it (`%prec INTERVAL_SYM`).
   */
  const leadingInterval = (ctx: Ctx): Expr => {
    const start = ctx.position();
    const interval = intervalValue(ctx);
    if (!isOp(ctx.peek(), "+")) return expected(ctx, '"+" after an INTERVAL value written first');
    ctx.next();
    const right = notExpr.parse(ctx);
    return { kind: "binary", op: "+", left: interval, right, span: ctx.spanFrom(start) };
  };

  // --- the atom ---

  const ATOM_FIRST: readonly FirstEntry<MysqlTokenType>[] = [
    { type: "ident" },
    { type: "qident" },
    { type: "number" },
    ...STRING_LEADS,
    { type: "hexstring" },
    { type: "bitstring" },
    { type: "param" },
    { type: "uservar" },
    { type: "sysvar" },
    { type: "qsysvar" },
    { type: "punc", value: "(" },
    { type: "punc", value: "{" },
  ];

  /**
   * `( e )`, a row `( e, e, … )` or a subquery `( query )`: small, since every nesting level passes
   * through it. `((SELECT 1) UNION SELECT 2)` is read once: the inner subquery, then what follows
   * it decides whether it was a query's first operand.
   */
  const parenAtom = (ctx: Ctx): Expr => {
    const start = ctx.position();
    ctx.next();
    if (startsQuery(ctx.peek(), ctx.peekAhead(1))) {
      const query = queries.readSubquery(ctx);
      expectPunc(ctx, ")");
      return { kind: "subquery", query, span: ctx.spanFrom(start) };
    }
    // The climbing loop directly, not through `expr`: one frame less per level.
    const first = climb(ctx, 0);
    if (first.kind === "subquery" && continuesQuery(ctx.peek())) {
      const query = queries.continueQuery(ctx, { kind: "parenQuery", query: first.query, span: first.span });
      expectPunc(ctx, ")");
      return { kind: "subquery", query, span: ctx.spanFrom(start) };
    }
    if (!isPunc(ctx.peek(), ",")) {
      expectPunc(ctx, ")");
      return first;
    }
    const items = [first];
    while (eatPunc(ctx, ",")) items.push(expr.parse(ctx));
    expectPunc(ctx, ")");
    return { kind: "row", items, span: ctx.spanFrom(start) };
  };

  const atomRest = (ctx: Ctx): Expr => {
    const tok = ctx.peek();
    const start = ctx.position();
    if (tok === null) return expected(ctx, "an expression");
    switch (tok.type) {
      case "number":
        ctx.next();
        return { kind: "number", raw: tok.value, span: tok.position };
      case "string":
      case "nstring":
        return stringLiteral(ctx);
      case "hexstring":
      case "bitstring":
        return hexOrBit(ctx, start);
      case "param":
        ctx.next();
        return { kind: "param", span: tok.position };
      case "uservar": {
        ctx.next();
        if (isOp(ctx.peek(), ":=")) {
          ctx.next();
          const value = expr.parse(ctx);
          return { kind: "assign", target: tok.value, value, span: ctx.spanFrom(start) };
        }
        return { kind: "userVar", name: tok.value, span: tok.position };
      }
      case "sysvar":
      case "qsysvar": {
        const { scope, parts } = readSysVarParts(ctx, false);
        return { kind: "sysVar", ...(scope && { scope }), name: parts, span: ctx.spanFrom(start) };
      }
      case "qident":
        return nameOrCall(ctx);
      case "punc":
        if (tok.value === "{") {
          ctx.next();
          const typeTok = ctx.peek();
          if (!isWord(typeTok, "d", "t", "ts")) return expected(ctx, "d, t or ts in an ODBC literal");
          ctx.next();
          if (ctx.peek()?.type !== "string") return expected(ctx, "a string");
          // Adjacent strings join here, as in an expression (`{d '2020-' '01-02'}`).
          let value = ctx.next()!.value;
          while (ctx.peek()?.type === "string") value += ctx.next()!.value;
          expectPunc(ctx, "}");
          const type = typeTok.value === "d" ? "date" : typeTok.value === "t" ? "time" : "timestamp";
          return { kind: "temporal", type, value, odbc: true, span: ctx.spanFrom(start) };
        }
        break;
      case "ident": {
        if (isIntroducer(tok)) return introduced(ctx);
        if (SPACE_SENSITIVE.has(tok.value) && spacedCall(tok, ctx.peekAhead(1))) {
          return storedCall(ctx);
        }
        // Window functions take a space before `(` in every mode, and need OVER.
        if (WINDOW_FUNCTIONS.has(tok.value) && isPunc(ctx.peekAhead(1), "(")) return windowCall(ctx);
        const form = keywordForm(ctx);
        if (form !== null) return form;
        if (isPunc(ctx.peekAhead(1), "(") && RESERVED_CALLS.has(tok.value)) {
          ctx.next();
          ctx.next();
          const args = isPunc(ctx.peek(), ")") ? [] : exprList(ctx);
          expectPunc(ctx, ")");
          checkArity(ctx, start, tok.value, args.length, CALL_ARITY[tok.value]);
          noWindow(ctx);
          return { kind: "call", name: [rawName(tok)], args, span: ctx.spanFrom(start) };
        }
        if (isNameToken(tok)) return nameOrCall(ctx);
        break;
      }
    }
    return expected(ctx, "an expression");
  };

  const atom = makeRule<Expr, MysqlTokenType>({
    parse: (ctx) => (isPunc(ctx.peek(), "(") ? parenAtom(ctx) : atomRest(ctx)),
    first: () => ATOM_FIRST,
    expected: () => "an expression",
  });

  // --- the layers ---

  const simpleExprRule = pratt<Expr, MysqlTokenType>({
    atom,
    prefix: [
      {
        ops: ["-", "+", "~"],
        type: "op",
        bp: BP.simpleExpr.unary,
        map: (op, operand, span) => ({ kind: "unary", op: op as "-" | "+" | "~", operand, span }),
      },
      {
        ops: ["!", "!!"],
        type: "op",
        bp: BP.simpleExpr.bang,
        map: (_op, operand, span) => ({ kind: "unary", op: "!", operand, span }),
      },
      ...(highNot
        ? [
            {
              ops: ["not"],
              type: "ident" as const,
              bp: BP.simpleExpr.bang,
              map: (_op: string, operand: Expr, span: Span): Expr => ({ kind: "unary", op: "not", operand, span }),
            },
          ]
        : []),
      {
        ops: ["binary"],
        type: "ident",
        bp: BP.simpleExpr.binary,
        map: (_op, operand, span) => ({ kind: "binaryCast", operand, span }),
      },
    ],
    infix: pipesAsConcat
      ? [
          {
            ops: ["||"],
            type: "op",
            bp: BP.simpleExpr.concat,
            assoc: "left",
            map: (_op, left, right, span) => ({ kind: "concat", left, right, span }),
          },
        ]
      : [],
    postfix: [
      {
        match: makeRule<unknown, MysqlTokenType>({
          parse: (ctx) => ctx.next(),
          first: () => [{ type: "ident", value: "collate" }],
          expected: () => "COLLATE",
        }),
        bp: BP.simpleExpr.collate,
        nodes: ["collate"],
        rhs: "none",
        parse: (ctx, left) => {
          ctx.next();
          const collation = readCharsetName(ctx);
          return { kind: "collate", operand: left, collation, span: spanJoin(left.span, ctx.lastEnd()) };
        },
      },
    ],
  });

  const leftBinary = (ops: readonly string[], bp: number, type?: MysqlTokenType): PrattInfix<Expr, MysqlTokenType> => ({
    ops,
    bp,
    ...(type !== undefined && { type }),
    assoc: "left",
    map: (op, left, right, span) => ({ kind: "binary", op: canonicalOp(op), left, right, span }),
  });

  const bitExprRule = pratt<Expr, MysqlTokenType>({
    atom: simpleExprRule,
    infix: [
      leftBinary(["|"], BP.bitExpr["|"], "op"),
      leftBinary(["&"], BP.bitExpr["&"], "op"),
      leftBinary(["<<", ">>"], BP.bitExpr.shift, "op"),
      {
        // `+` and `-` take an `INTERVAL e unit` right operand too.
        ops: ["+", "-"],
        type: "op",
        bp: BP.bitExpr.additive,
        assoc: "left",
        nodes: ["+", "-"],
        rhs: BP.bitExpr.additive + 1,
        parse: (ctx, left, helpers) => {
          const op = ctx.next()!.value;
          // `INTERVAL(n, n1, …)` is the function, an ordinary operand; otherwise
          // INTERVAL starts an interval value (`1 + INTERVAL(1) DAY` included).
          let right: Expr;
          if (!isWord(ctx.peek(), "interval")) right = helpers.parseRhs(BP.bitExpr.additive + 1);
          else if (isPunc(ctx.peekAhead(1), "(") && intervalFunctionAhead(ctx)) {
            right = helpers.parseRhs(BP.bitExpr.additive + 1);
          } else right = intervalValue(ctx);
          return { kind: "binary", op, left, right, span: spanJoin(left.span, ctx.lastEnd()) };
        },
      },
      leftBinary(["*", "/", "%"], BP.bitExpr.multiplicative, "op"),
      leftBinary(["div", "mod"], BP.bitExpr.multiplicative, "ident"),
      leftBinary(["^"], BP.bitExpr["^"], "op"),
    ],
  });

  /** The words a predicate may start with after its operand. */
  const PREDICATE_WORDS = new Set(["not", "in", "between", "like", "regexp", "rlike", "sounds", "member"]);

  /** A predicate after its operand, if one follows. */
  const predicateTail = (ctx: Ctx, operand: Expr): Expr => {
    const tok = ctx.peek();
    let not = false;
    if (isWord(tok, "not") && isWord(ctx.peekAhead(1), "in", "between", "like", "regexp", "rlike")) {
      ctx.next();
      not = true;
    }
    const opTok = ctx.peek();
    const close = (node: Without<Extract<Expr, { not?: true }>, "span">): Expr =>
      ({ ...node, ...(not && { not: true }), span: spanJoin(operand.span, ctx.lastEnd()) }) as Expr;
    if (isWord(opTok, "in")) {
      ctx.next();
      expectPunc(ctx, "(");
      if (startsQuery(ctx.peek(), ctx.peekAhead(1))) {
        const query = queries.readSubquery(ctx);
        expectPunc(ctx, ")");
        return close({ kind: "inQuery", operand, query });
      }
      const list = exprList(ctx);
      // `IN ((SELECT 1) UNION SELECT 2)`: the parenthesised subquery was a query's first operand.
      const lone = list[0];
      if (list.length === 1 && lone?.kind === "subquery" && continuesQuery(ctx.peek())) {
        const query = queries.continueQuery(ctx, { kind: "parenQuery", query: lone.query, span: lone.span });
        expectPunc(ctx, ")");
        return close({ kind: "inQuery", operand, query });
      }
      expectPunc(ctx, ")");
      return close({ kind: "in", operand, list });
    }
    if (isWord(opTok, "between")) {
      ctx.next();
      const low = bitExpr.parse(ctx);
      expectWord(ctx, "and");
      const high: Expr = predicate.parse(ctx);
      return close({ kind: "between", operand, low, high });
    }
    if (isWord(opTok, "like")) {
      ctx.next();
      const pattern = simpleExpr.parse(ctx);
      const escapeExpr = eatWord(ctx, "escape") ? simpleExpr.parse(ctx) : undefined;
      return close({
        kind: "like",
        op: "like",
        operand,
        pattern,
        ...(escapeExpr !== undefined && { escape: escapeExpr }),
      });
    }
    if (isWord(opTok, "regexp", "rlike")) {
      ctx.next();
      return close({ kind: "like", op: "regexp", operand, pattern: bitExpr.parse(ctx) });
    }
    if (not) return expected(ctx, "IN, BETWEEN, LIKE or REGEXP");
    if (isWord(opTok, "sounds") && isWord(ctx.peekAhead(1), "like")) {
      ctx.next();
      ctx.next();
      return close({ kind: "like", op: "soundsLike", operand, pattern: bitExpr.parse(ctx) });
    }
    if (isWord(opTok, "member")) {
      ctx.next();
      eatWord(ctx, "of");
      expectPunc(ctx, "(");
      const json = simpleExpr.parse(ctx);
      expectPunc(ctx, ")");
      return { kind: "memberOf", operand, json, span: spanJoin(operand.span, ctx.lastEnd()) };
    }
    return operand;
  };

  const predicate: Rule<Expr, MysqlTokenType> = makeRule<Expr, MysqlTokenType>({
    parse: (ctx) => {
      const operand = bitExpr.parse(ctx);
      const tok = ctx.peek();
      return tok !== null && tok.type === "ident" && PREDICATE_WORDS.has(tok.value)
        ? predicateTail(ctx, operand)
        : operand;
    },
    first: () => bitExpr.first(),
    expected: (labels) => bitExpr.expected(labels),
  });

  // The upper layers are hand-written climbing loops rather than core Pratt
  // tables: each costs one stack frame on the path a nested operand takes,
  // where a Pratt table costs two, and every parenthesis passes through all of
  // them (SECURITY.md: deep nesting must not overflow the stack early).

  /** One comparison or IS [NOT] NULL step after `left`, or null when none follows. */
  const boolPriStep = (ctx: Ctx, left: Expr): Expr | null => {
    const tok = ctx.peek();
    if (tok !== null && tok.type === "op" && (COMPARISONS as readonly string[]).includes(tok.value)) {
      ctx.next();
      const op = canonicalOp(tok.value);
      if (isWord(ctx.peek(), "any", "some", "all") && isPunc(ctx.peekAhead(1), "(")) {
        const quantifier = ctx.next()!.value === "all" ? "all" : "any";
        const query = parenthesisedQuery(ctx);
        return { kind: "quantified", op, left, quantifier, query, span: spanJoin(left.span, ctx.lastEnd()) };
      }
      const right = predicate.parse(ctx);
      return { kind: "binary", op, left, right, span: spanJoin(left.span, ctx.lastEnd()) };
    }
    if (isWord(tok, "is")) {
      const second = ctx.peekAhead(1);
      const not = isWord(second, "not");
      if (!isWord(not ? ctx.peekAhead(2) : second, "null")) return null;
      ctx.next();
      if (not) ctx.next();
      ctx.next();
      return {
        kind: "isNull",
        operand: left,
        ...(not && { not: true as const }),
        span: spanJoin(left.span, ctx.lastEnd()),
      };
    }
    return null;
  };

  /**
   * A `bool_pri` (predicates joined by comparisons and IS [NOT] NULL, all
   * left-associative), then at most one IS [NOT] TRUE / FALSE / UNKNOWN.
   */
  const truthTestParse = (ctx: Ctx): Expr => {
    let left = predicate.parse(ctx);
    for (let next = boolPriStep(ctx, left); next !== null; next = boolPriStep(ctx, left)) left = next;
    if (!isWord(ctx.peek(), "is")) return left;
    const not = isWord(ctx.peekAhead(1), "not");
    const test = ctx.peekAhead(not ? 2 : 1);
    if (!isWord(test, "true", "false", "unknown")) return left;
    ctx.next();
    if (not) ctx.next();
    ctx.next();
    return {
      kind: "isTruth",
      operand: left,
      test: test.value as "true" | "false" | "unknown",
      ...(not && { not: true as const }),
      span: spanJoin(left.span, ctx.lastEnd()),
    };
  };

  /** Prefix NOT (the default mode) and its operand; under HIGH_NOT_PRECEDENCE NOT is a simple expression's prefix. */
  const notParse = (ctx: Ctx): Expr => {
    if (highNot || !isWord(ctx.peek(), "not")) return truthTestParse(ctx);
    const start = ctx.position();
    ctx.next();
    const operand = notParse(ctx);
    return { kind: "unary", op: "not", operand, span: ctx.spanFrom(start) };
  };

  /** The `expr` layer's operators: OR (and `||` outside PIPES_AS_CONCAT), XOR, AND (`&&`), loosest first. */
  const exprOp = (tok: Tok | null): { op: string; level: number } | null => {
    if (tok === null) return null;
    if (tok.type === "ident") {
      if (tok.value === "or") return { op: "or", level: BP.expr.or };
      if (tok.value === "xor") return { op: "xor", level: BP.expr.xor };
      if (tok.value === "and") return { op: "and", level: BP.expr.and };
      return null;
    }
    if (tok.type === "op" && tok.value === "&&") return { op: "and", level: BP.expr.and };
    if (tok.type === "op" && tok.value === "||" && !pipesAsConcat) return { op: "or", level: BP.expr.or };
    return null;
  };
  /** Left-associative climbing from `min`: a right operand binds tighter than its operator. */
  const climb = (ctx: Ctx, min = 0): Expr => {
    // A node's span starts where its left operand's text does, a parenthesis included.
    const start = ctx.position();
    let left = notParse(ctx);
    for (let found = exprOp(ctx.peek()); found !== null && found.level >= min; found = exprOp(ctx.peek())) {
      ctx.next();
      const right = climb(ctx, found.level + 1);
      left = { kind: "binary", op: found.op, left, right, span: ctx.spanFrom(start) };
    }
    return left;
  };

  const UPPER_FIRST = (): readonly FirstEntry<MysqlTokenType>[] => [
    ...(highNot ? [] : [{ type: "ident" as const, value: "not" }]),
    ...predicate.first(),
  ];
  const notExprRule = makeRule<Expr, MysqlTokenType>({
    parse: notParse,
    first: UPPER_FIRST,
    expected: (labels) => predicate.expected(labels),
  });
  const exprRule = makeRule<Expr, MysqlTokenType>({
    parse: (ctx) => climb(ctx, 0),
    first: UPPER_FIRST,
    expected: (labels) => predicate.expected(labels),
  });

  expr = exprRule;
  notExpr = notExprRule;
  bitExpr = bitExprRule;
  simpleExpr = simpleExprRule;

  const lexers = createMysqlLexer(lexFlags(modes));
  const expression = withSource(
    defineGrammar<MysqlTokenType, Rule<Expr, MysqlTokenType>>({
      lexer: lexers.parseLexer,
      root: makeRule<Expr, MysqlTokenType>({
        parse: (ctx) => {
          const value = expr.parse(ctx);
          if (!ctx.eof()) return expected(ctx, "the end of the expression");
          return value;
        },
        first: () => expr.first(),
        expected: (labels) => expr.expected(labels),
      }),
      errorReporting: { propagateLexerErrors: true },
      strictDelimited: true,
    }),
  );

  /** Literals as a column DEFAULT takes them: what the atom rule reads for a literal token, and nothing else. */
  const LITERAL_KINDS = new Set(["number", "string", "hexString", "bitString", "bool", "null", "temporal"]);
  const literal = (ctx: Ctx): Expr | null => {
    const tok = ctx.peek();
    const leads =
      tok !== null &&
      (["number", "string", "nstring", "hexstring", "bitstring"].includes(tok.type) ||
        isIntroducer(tok) ||
        isWord(tok, "true", "false", "null") ||
        (isWord(tok, "date", "time", "timestamp") && ctx.peekAhead(1)?.type === "string"));
    if (!leads) return null;
    const value = atomRest(ctx);
    return LITERAL_KINDS.has(value.kind) && !(value.kind === "temporal" && value.odbc) ? value : null;
  };
  // Whether a whole expression follows the next token: a probe that tryParse rolls back. Its answer
  // depends only on where it starts, so it is kept per token: a probe that holds a nested one (a
  // subquery after `qualify`) then finds it decided when the real parse reaches it, instead of
  // doubling the work at every level.
  let expressionAhead = false;
  const probed = new WeakMap<object, boolean>();
  const expressionAfterNextProbe = makeRule<never, MysqlTokenType>({
    parse: (ctx) => {
      ctx.next();
      expr.parse(ctx);
      expressionAhead = true;
      return ctx.croak("(probe)");
    },
    first: () => [{ type: "ident" }],
    expected: () => "an expression",
  });
  const expressionAfterNext = (ctx: Ctx): boolean => {
    const tok = ctx.peek();
    if (tok === null) return false;
    const known = probed.get(tok);
    if (known !== undefined) return known;
    expressionAhead = false;
    ctx.tryParse(expressionAfterNextProbe);
    probed.set(tok, expressionAhead);
    return expressionAhead;
  };
  /** Whether a name token followed by `(` is MySQL's function token: a function word touching `(` (or spaced by whitespace alone under IGNORE_SPACE). */
  const functionSymbol = (name: Tok, next: Tok | null): boolean =>
    FUNCTION_SYMBOLS.has(name.value) && name.type === "ident" && isPunc(next, "(") && !spacedCall(name, next);
  queries = queryRules({
    expr: exprRule,
    readExpr: climb,
    expressionAfterNext,
    intervalUnit,
    literal,
    functionSymbol,
  });
  const tables = tableRules({
    expr: exprRule,
    bitExpr: bitExprRule,
    literal,
    spacedCall,
    functionSymbol,
    highNot,
    query: queries.query,
  });
  const dml = dmlRules({ readExpr: climb, literal, queries, functionSymbol });
  const ddl = ddlRules({
    tables,
    query: (ctx) => queries.query.parse(ctx),
    functionSymbol,
    highNot,
    modes: modes.join(","),
  });
  const accounts = accountRules({ functionSymbol });
  const rootQuery = queries.rootQuery;

  /** A statement's WITH is read: UPDATE or DELETE take it, or the query does. */
  const afterWith = (ctx: Ctx, start: Span["start"]): Query | DmlStmt => {
    const withClause = queries.readWith(ctx);
    const next = ctx.peek();
    if (isWord(next, "update", "delete")) return dml.afterWith(ctx, start, withClause);
    // One WITH list only: a second WITH is no query start here (`WITH … WITH …` is a syntax error).
    if (isWord(next, "with") || (!startsQuery(next, ctx.peekAhead(1)) && !isPunc(next, "("))) {
      return expected(ctx, "a query (SELECT, TABLE, VALUES or a parenthesised query), UPDATE or DELETE");
    }
    return queries.rootQueryAfterWith(ctx, start, withClause);
  };
  /** What EXPLAIN takes: a query (WITH-led UPDATE and DELETE too), INSERT, REPLACE, UPDATE or DELETE. */
  const startsExplainable = (ctx: Ctx): boolean => {
    const tok = ctx.peek();
    return (
      startsQuery(tok, ctx.peekAhead(1)) || isPunc(tok, "(") || isWord(tok, "insert", "replace", "update", "delete")
    );
  };
  const session = sessionRules({
    readExpr: climb,
    literal,
    queries,
    functionSymbol,
    startsExplainable,
    explainable: (ctx) => {
      const tok = ctx.peek();
      if (isWord(tok, "with")) return afterWith(ctx, ctx.position()) as Query | Insert | Update | Delete;
      if (isWord(tok, "insert", "replace", "update", "delete")) return dml.statement(ctx) as Insert | Update | Delete;
      return rootQuery(ctx);
    },
  });

  // One statement, dispatched on its first word.
  const oneStatement = makeRule<Stmt, MysqlTokenType>({
    parse: (ctx) => {
      const start = ctx.position();
      const tok = ctx.peek();
      if (isWord(tok, "with")) return afterWith(ctx, start);
      if (startsQuery(tok, ctx.peekAhead(1)) || isPunc(tok, "(")) return rootQuery(ctx);
      if (isWord(tok, "create")) {
        // USER and ROLE are `accounts.ts`'s; DATABASE, SCHEMA, TRIGGER and the view forms `ddl.ts`'s;
        // TABLE and INDEX `tables.ts`'s.
        const account = accounts.startsCreate(ctx);
        const own = ddl.startsCreate(ctx);
        ctx.next();
        if (account) return accounts.create(ctx, start);
        return own ? ddl.create(ctx, start) : tables.create(ctx, start);
      }
      if (dml.starts(ctx)) return dml.statement(ctx);
      // GRANT, REVOKE and ALTER/DROP/RENAME USER and DROP ROLE first, then the rest of ALTER, DROP and
      // RENAME (`ddl.ts`'s, but for DROP PREPARE, which the session statements read).
      if (accounts.starts(ctx)) return accounts.statement(ctx);
      if (ddl.starts(ctx)) return ddl.statement(ctx);
      if (session.starts(ctx)) return session.statement(ctx);
      return expected(ctx, "a statement");
    },
    first: () => [
      ...STATEMENT_WORDS.map((value) => ({ type: "ident" as const, value })),
      { type: "punc" as const, value: "(" },
    ],
    expected: () => "a statement",
  });

  const statement = withSource(
    defineGrammar<MysqlTokenType, Rule<Stmt, MysqlTokenType>>({
      lexer: lexers.parseLexer,
      root: makeRule<Stmt, MysqlTokenType>({
        parse: (ctx) => {
          const value = oneStatement.parse(ctx);
          eatPunc(ctx, ";");
          if (!ctx.eof()) return expected(ctx, "the end of the statement");
          return value;
        },
        first: () => oneStatement.first(),
        expected: (labels) => oneStatement.expected(labels),
      }),
      errorReporting: { propagateLexerErrors: true },
      strictDelimited: true,
    }),
  );

  // MySQL's statements as PostgreSQL's stmtmulti reads them: `;` separates, an
  // empty statement (`;;`, a leading `;`) yields nothing, and anything else
  // after a statement is an error at that token. `;` is the recovery point.
  const oneOrEmpty = custom<Stmt | null, MysqlTokenType>(
    (ctx) => {
      if (eatPunc(ctx, ";")) return null;
      const value = oneStatement.parse(ctx);
      if (!ctx.eof()) expectPunc(ctx, ";");
      return value;
    },
    { expected: "a statement", first: [...oneStatement.first(), { type: "punc", value: ";" }] },
  );
  const list = repeat(oneOrEmpty);
  const statements = withSource(
    defineGrammar<MysqlTokenType, Rule<Stmt[], MysqlTokenType>>({
      lexer: lexers.parseLexer,
      root: custom<Stmt[], MysqlTokenType>((ctx) => ctx.parse(list).filter((stmt) => stmt !== null), {
        expected: list.expected(),
        first: list.first(),
      }),
      recovery: { sync: [{ type: "punc", value: ";", consume: true }] },
      errorReporting: { propagateLexerErrors: true },
      strictDelimited: true,
    }),
  );
  return { expression, expr, statement, statements };
};

const spanJoin = (start: Span, end: Span["end"]): Span => ({ start: start.start, end });

/** One spelling per operator: `&&` is `and`, `!=` is `<>`, `MOD` is `%`. */
const canonicalOp = (op: string): string => {
  switch (op) {
    case "&&":
      return "and";
    case "||":
      return "or";
    case "!=":
      return "<>";
    case "mod":
      return "%";
    default:
      return op;
  }
};
