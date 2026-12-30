// The SQL Server 2022 / 2019 expression grammar, and the statement roots it
// sits under. Internal: `parse`, `diagnose`, `parseScript` and
// `diagnoseScript` (dialect.ts) are its public face, and its node types are
// public through ast.ts.
//
// T-SQL has no boolean values, so a scalar expression and a search condition
// are two grammars over one set of layers, highest first (measured on both
// servers by evaluation, test/sqlserver/expression-rows.ts):
//
//   9 primary     literals, names, calls and special forms, `( … )`
//   8 collate     x COLLATE name                       (postfix, once)
//   7 ~           prefix
//   6 * / %                                            (left)
//   5 + - & ^ | << >>, AT TIME ZONE (right operand at 6), prefix + and -
//                 (their operand read at 6, wherever they stand)      (left)
//   4 predicate   comparisons, [NOT] BETWEEN / IN / LIKE, IS [NOT] NULL,
//                 IS [NOT] DISTINCT FROM                (one step: they don't chain)
//   3 NOT         prefix
//   2 AND, 1 OR                                         (left)
//
// Each node is a scalar or a condition by kind (`isCondition`). The parse
// checks kinds where operators meet operands: scalar operators, predicates,
// call arguments and the select list take scalars; NOT, AND, OR, a searched
// CASE's WHEN and IIF's test take conditions; a parenthesised group holds
// either and becomes whichever it holds. So `((1)) = 1` and `((1 = 1))` parse
// while `(1 < 2) = 1` and `SELECT (1 = 1)` are refused, as on the servers.
//
// The layers are hand-written loops and recursive descent, one stack frame or
// two per layer, so deep nesting stays off the stack's limit (SECURITY.md).
// `createSqlserverGrammar(modes)` builds one grammar per QUOTED_IDENTIFIER
// setting, memoised by mode.
//
// Every primary that isn't a bare name or `$` pseudocolumn takes member and
// method access (`(1).x`, `f(1).g(2)`), and a name of one or two parts takes
// `::` static members (`geography::Point(…)`). Calls take WITHIN GROUP,
// IGNORE / RESPECT NULLS and OVER where the servers read them. JSON_OBJECT /
// JSON_ARRAY, ODBC escapes (`{fn …}`, `{d '…'}`) and CONTAINS / FREETEXT (a
// condition) have forms of their own. Subqueries (scalar, EXISTS, IN, ANY /
// SOME / ALL) read their query through select.ts.
// CREATE TABLE, ALTER TABLE and CREATE INDEX (T4) are tables.ts's, and the
// queries and views (T5a) select.ts's, on these layers.

import {
  custom,
  defineGrammar,
  describeFound,
  type Grammar,
  makeRule,
  type ParseContext,
  ParseError,
  type Rule,
  type Span,
  type Token,
} from "@parser-kit/core";
import { type DmlStmt, dmlRules } from "./dml";
import { createSqlserverLexer, labelName, rawName, type SqlserverTokenType } from "./lexer";
import { lexFlags, modeKey, parsingModes, type SqlserverMode } from "./modes";
import { drain, type EnableTrigger, type ModuleStmt, moduleAhead, moduleRules } from "./modules";
import { type ObjectStmt, objectRules } from "./objects";
import { inBody, type ProceduralStmt, proceduralRules } from "./procedural";
import { activeStream, type Batch, scriptLexer, withDiagnosis, withScript, withText } from "./script";
import {
  afterMatch,
  type Query,
  type QueryRules,
  queryRules,
  type Select,
  type SubqueryExpr,
  type ViewStmt,
} from "./select";
import { RESERVED } from "./server-lists";
import { type TableStmt, tableRules } from "./tables";

type Ctx = ParseContext<SqlserverTokenType>;
type Tok = Token<SqlserverTokenType>;
type Pos = ReturnType<Ctx["position"]>;

// --- the AST ---

/** A data type in CAST, CONVERT and PARSE. Column types (T4) grow it. */
export interface DataType {
  kind: "dataType";
  /**
   * The type's name, as written: one or two parts (`int`, `dbo.MyType`); a
   * spelling of several words (`double precision`, `national character
   * varying`) is one part, its words joined by single spaces, lower case.
   */
  name: string[];
  /** Several words, not one name: printed bare as written. */
  words?: true;
  /** `(n)`, `(p, s)` or `(max)`, as written (`max` lower case). */
  args?: string[];
  /** `xml([CONTENT | DOCUMENT] schema_collection)`. */
  xml?: { form?: "content" | "document"; schema: string[] };
  span: Span;
}

/** An ORDER BY item of a window or a WITHIN GROUP. */
export interface OrderItem {
  expr: Expr;
  direction?: "asc" | "desc";
}

/** One end of a window frame: UNBOUNDED, CURRENT ROW, or `n` rows or values away. */
export interface FrameBound {
  bound: "unbounded" | "current" | "offset";
  /** PRECEDING or FOLLOWING (absent for CURRENT ROW). */
  direction?: "preceding" | "following";
  /** The unsigned integer, as written, for an `offset` bound. */
  offset?: string;
}

/** `ROWS | RANGE start` or `ROWS | RANGE BETWEEN start AND end`. */
export interface Frame {
  unit: "rows" | "range";
  start: FrameBound;
  /** Present for BETWEEN. */
  end?: FrameBound;
}

/** A call's OVER: `OVER w` (a window with only `name`) or `OVER ( … )`. */
export interface Window {
  kind: "window";
  /** A named window (SQL Server 2022), alone or before the clauses. */
  name?: string;
  partitionBy?: Expr[];
  orderBy?: OrderItem[];
  frame?: Frame;
  span: Span;
}

/** CONTAINS' and FREETEXT's columns: `*` or `t.*`, a list of columns (one, or several in parentheses), or PROPERTY. */
export type FulltextColumns =
  | { star: string[] }
  | { list: Expr[] }
  | {
      /** The property's name, a string. */
      property: Expr;
      column: string[];
    };

/** The comparison operators, as the tree keeps them (`!=` apart from `<>`, as written). */
export const COMPARISONS = ["=", "<>", "!=", "<", ">", "<=", ">=", "!<", "!>"] as const;
export type Comparison = (typeof COMPARISONS)[number];

/** The binary operators of levels 5 and 6. */
export const ADDITIVE = ["+", "-", "&", "^", "|", "<<", ">>"] as const;
export const MULTIPLICATIVE = ["*", "/", "%"] as const;

export type Expr =
  | { kind: "name"; parts: string[]; span: Span }
  | { kind: "number"; raw: string; span: Span }
  | { kind: "money"; raw: string; span: Span }
  | { kind: "hex"; value: string; span: Span }
  | { kind: "string"; value: string; national?: true; span: Span }
  | { kind: "null"; span: Span }
  | { kind: "variable"; name: string; span: Span }
  | { kind: "globalVariable"; name: string; span: Span }
  /** `$IDENTITY`, `$ROWGUID`, `$action`, optionally qualified (`t.$IDENTITY`). */
  | { kind: "dollar"; name: string; qualifier?: string[]; span: Span }
  /** `[database.]$PARTITION.function(args)`. */
  | { kind: "partition"; database?: string; function: string; args: Expr[]; span: Span }
  | { kind: "unary"; op: "-" | "+" | "~" | "not"; operand: Expr; span: Span }
  /** Arithmetic, bitwise and shift operators, comparisons, and `and` / `or`. */
  | { kind: "binary"; op: string; left: Expr; right: Expr; span: Span }
  | { kind: "atTimeZone"; operand: Expr; zone: Expr; span: Span }
  | { kind: "collate"; operand: Expr; collation: string; span: Span }
  | { kind: "between"; operand: Expr; low: Expr; high: Expr; not?: true; span: Span }
  | { kind: "in"; operand: Expr; list: Expr[]; not?: true; span: Span }
  | { kind: "like"; operand: Expr; pattern: Expr; escape?: Expr; not?: true; span: Span }
  | { kind: "isNull"; operand: Expr; not?: true; span: Span }
  | { kind: "distinctFrom"; left: Expr; right: Expr; not?: true; span: Span }
  /**
   * A call: a one-part name as written bare (a quoted one-part name is never a
   * call on the servers), or a qualified name. `star` is `COUNT(*)` and its
   * kin; `quantifier` is DISTINCT or ALL before the arguments.
   */
  | {
      kind: "call";
      name: string[];
      args: Expr[];
      quantifier?: "distinct" | "all";
      star?: true;
      /** `WITHIN GROUP (ORDER BY …)`, after a one-part call. */
      withinGroup?: OrderItem[];
      /** IGNORE NULLS or RESPECT NULLS (SQL Server 2022), before OVER. */
      nulls?: "ignore" | "respect";
      over?: Window;
      span: Span;
    }
  /** `object.name`: a member of a value that isn't a bare name (`(1).x`, `@x.y`). */
  | { kind: "member"; object: Expr; name: string; span: Span }
  /** `object.name(args)`: a method of a value that isn't a bare name (`CAST(x AS xml).value(…)`). */
  | { kind: "method"; object: Expr; name: string; args: Expr[]; span: Span }
  /** `type::name` or `type::name(args)`: a static member of a type of one or two parts. */
  | { kind: "static"; type: string[]; name: string; args?: Expr[]; span: Span }
  /** `JSON_OBJECT(key: value, … [NULL | ABSENT ON NULL])` (SQL Server 2022). */
  | { kind: "jsonObject"; pairs: { key: Expr; value: Expr }[]; onNull?: "null" | "absent"; span: Span }
  /** `JSON_ARRAY(value, … [NULL | ABSENT ON NULL])` (SQL Server 2022). */
  | { kind: "jsonArray"; items: Expr[]; onNull?: "null" | "absent"; span: Span }
  /** `{d '…'}`, `{t '…'}`, `{ts '…'}`, `{guid '…'}`. */
  | { kind: "odbcLiteral"; type: "d" | "t" | "ts" | "guid"; value: string; national?: true; span: Span }
  /**
   * `{fn name(args)}`, or `{fn CURRENT_TIMESTAMP}` with no parentheses (`args`
   * absent). ODBC's CONVERT keeps its type word in `type` (`CONVERT(x,
   * SQL_VARCHAR)`), EXTRACT its unit in `unit` (`EXTRACT(YEAR FROM x)`).
   */
  | { kind: "odbcCall"; name: string; args?: Expr[]; type?: string; unit?: string; span: Span }
  /** `CONTAINS | FREETEXT (columns, search [, LANGUAGE term])`: a condition. */
  | {
      kind: "fulltext";
      predicate: "contains" | "freetext";
      columns: FulltextColumns;
      search: Expr;
      language?: Expr;
      span: Span;
    }
  /** CURRENT_TIMESTAMP, CURRENT_USER, SESSION_USER, SYSTEM_USER, USER: no parentheses. */
  | { kind: "niladic"; name: string; span: Span }
  | { kind: "case"; operand?: Expr; whens: { when: Expr; result: Expr }[]; else?: Expr; span: Span }
  | { kind: "iif"; condition: Expr; ifTrue: Expr; ifFalse: Expr; span: Span }
  | { kind: "cast"; expr: Expr; type: DataType; try?: true; span: Span }
  | { kind: "convert"; type: DataType; expr: Expr; style?: Expr; try?: true; span: Span }
  | { kind: "parse"; expr: Expr; type: DataType; culture?: Expr; try?: true; span: Span }
  | { kind: "nextValue"; sequence: string[]; over?: Window; span: Span }
  /**
   * TRIM: `TRIM(x)`, `TRIM(chars FROM x)` and 2022's `TRIM(LEADING | TRAILING |
   * BOTH chars FROM x)`. A word LEADING, TRAILING or BOTH with no characters
   * after it is the characters (a column), as 2019 reads `TRIM(BOTH FROM x)`.
   */
  | { kind: "trim"; side?: "leading" | "trailing" | "both"; chars?: Expr; from: Expr; span: Span }
  /**
   * `UPDATE(column)` (T9): a condition, true when a trigger's statement set the
   * column. The column is one name part; outside a trigger it is the servers'
   * 140, left to them.
   */
  | { kind: "updated"; column: string; span: Span }
  /** `(query)`, `EXISTS (query)`, `x [NOT] IN (query)`, `x op ALL | ANY | SOME (query)` (select.ts). */
  | SubqueryExpr;

export type ExprKind = Expr["kind"];

/** One item of a select list. */
export type SelectItem =
  | {
      kind: "expr";
      expr: Expr;
      /** The alias, without its quotes. */
      alias?: string;
      /** How it was written: `expr AS alias`, `expr alias` or `alias = expr`. */
      aliasForm?: "as" | "bare" | "equals";
      /** An alias written as a string (`'x'`, `N'x'`); otherwise a name. */
      aliasString?: true;
      /** A string alias written `N'…'`. */
      aliasNational?: true;
      span: Span;
    }
  /** `*` or `qualifier.*`. */
  | { kind: "star"; qualifier: string[]; span: Span }
  /** `@v = expr` or `@v += expr` (and the other compound operators): the SELECT assigns, returning no rows. */
  | { kind: "assign"; variable: string; op: AssignOp; expr: Expr; span: Span };

/** The assignment operators of a select item. */
export const ASSIGN_OPS = ["=", "+=", "-=", "*=", "/=", "%=", "&=", "^=", "|="] as const;
export type AssignOp = (typeof ASSIGN_OPS)[number];

/**
 * SELECT: T3a's list-only node, which T5a's clauses extend with optional
 * fields (select.ts), so a list-only SELECT's tree stays as it was.
 */
export type SelectStmt = Select;

/**
 * A statement: a query (SELECT, a set operation or a parenthesised query, T3a
 * and T5a), CREATE TABLE, ALTER TABLE and CREATE INDEX (T4, tables.ts), and
 * CREATE / ALTER VIEW (T5a, select.ts), DROP (T6, objects.ts), SET and USE
 * (T6, procedural.ts), procedures, functions and triggers (T6b headers, T9
 * bodies as statements) and ENABLE / DISABLE TRIGGER (modules.ts), IF,
 * BEGIN…END, DECLARE, EXEC and PRINT (T6b) and WHILE, BREAK, CONTINUE,
 * GOTO, labels, RETURN, WAITFOR, TRY…CATCH, THROW, RAISERROR, the
 * transaction statements, cursors, EXECUTE AS, REVERT and SET on a member
 * (T9, procedural.ts), T8's schemas,
 * types, sequences, synonyms, databases, users, roles, logins and GRANT /
 * DENY / REVOKE (objects.ts), and INSERT, UPDATE, DELETE, MERGE and TRUNCATE
 * TABLE (T7, dml.ts).
 */
export type Stmt = Query | TableStmt | ViewStmt | ObjectStmt | ProceduralStmt | ModuleStmt | EnableTrigger | DmlStmt;

// --- word lists ---

/**
 * The words that start a statement, so a statement with no `;` ends before one.
 * Later slices add theirs. A `(` starts one too (a parenthesised query).
 * ENABLE and DISABLE (TRIGGER) start a statement too, but aren't here: they
 * aren't reserved, so `SELECT 1 enable` keeps `enable` as an alias, as on the
 * servers; they are read only where a statement starts (`statementAt`).
 */
export const STATEMENT_START: ReadonlySet<string> = new Set([
  "select",
  "create",
  "alter",
  "with",
  "drop",
  "set",
  "use",
  "if",
  "begin",
  "declare",
  "exec",
  "execute",
  "print",
  "grant",
  "deny",
  "revoke",
  "insert",
  "update",
  "delete",
  "merge",
  "truncate",
  // T9's, all reserved (THROW isn't: it follows ENABLE's rule; a label is a token of its own).
  "while",
  "break",
  "continue",
  "goto",
  "return",
  "waitfor",
  "raiserror",
  "commit",
  "rollback",
  "save",
  "open",
  "close",
  "deallocate",
  "fetch",
  "revert",
]);

/**
 * The statement words `diagnose` recovers at: not WITH, which stands inside
 * statements all the time (hints, options, `WITH TIES`, `WITH CHECK OPTION`).
 */
export const RECOVERY_START: ReadonlySet<string> = new Set([...STATEMENT_START].filter((word) => word !== "with"));

/** Reserved words a call may name (beside CAST and CONVERT, which have forms of their own). */
export const RESERVED_CALLS: ReadonlySet<string> = new Set(["coalesce", "nullif", "left", "right"]);

/** Reserved words read alone as a value. */
export const NILADIC: ReadonlySet<string> = new Set([
  "current_timestamp",
  "current_user",
  "session_user",
  "system_user",
  "user",
]);

/** Calls that take `*` as their argument. */
export const STAR_CALLS: ReadonlySet<string> = new Set(["count", "count_big", "checksum", "binary_checksum"]);

/** `$` words read as values (`$PARTITION` is a call form of its own). */
export const DOLLAR_VALUES: ReadonlySet<string> = new Set(["$action", "$identity", "$rowguid"]);

/**
 * Type spellings of several words, lower case, each a word path. A path the
 * servers read as one type; the longest match wins.
 */
const TYPE_WORDS: readonly string[][] = [
  ["double", "precision"],
  ["char", "varying"],
  ["character", "varying"],
  ["nchar", "varying"],
  ["binary", "varying"],
  ["national", "character", "varying"],
  ["national", "char", "varying"],
  ["national", "character"],
  ["national", "char"],
  ["national", "text"],
];

/** Types whose length can't be `max` (error 156 on both servers). */
const NO_MAX: ReadonlySet<string> = new Set(["char", "character", "nchar", "binary", "decimal", "numeric", "dec"]);

/** The largest window frame offset the servers read (2147483648 is error 102). */
const MAX_FRAME_OFFSET = 2147483647;

/** The ODBC literal escapes' type words. */
const ODBC_LITERALS: ReadonlySet<string> = new Set(["d", "t", "ts", "guid"]);

/**
 * The reserved words `{fn …}` calls, each with the argument counts it takes
 * (fewer or more are 102 on the servers, or a count check the parser makes);
 * `bare` when it also stands with no parentheses. CONVERT has a form of its own.
 */
const ODBC_RESERVED: Readonly<Record<string, { min: number; max: number; bare?: true }>> = {
  current_time: { min: 0, max: 1, bare: true },
  current_timestamp: { min: 0, max: 1, bare: true },
  current_date: { min: 0, max: 0 },
  database: { min: 0, max: 0 },
  user: { min: 0, max: 0 },
  insert: { min: 1, max: Number.POSITIVE_INFINITY },
  left: { min: 1, max: Number.POSITIVE_INFINITY },
  right: { min: 1, max: Number.POSITIVE_INFINITY },
  truncate: { min: 2, max: 2 },
};

/** The units ODBC's EXTRACT takes, lower case: six datepart names and their abbreviations. */
const ODBC_EXTRACT_UNITS: ReadonlySet<string> = new Set([
  "year",
  "yy",
  "yyyy",
  "month",
  "mm",
  "m",
  "day",
  "dd",
  "d",
  "hour",
  "hh",
  "minute",
  "mi",
  "n",
  "second",
  "ss",
  "s",
]);

// --- tokens ---

const isWord = (tok: Tok | null, ...words: string[]): tok is Tok & { type: "ident" } =>
  tok !== null && tok.type === "ident" && words.includes(tok.value);
const isPunc = (tok: Tok | null, value: string): tok is Tok & { type: "punc" } =>
  tok !== null && tok.type === "punc" && tok.value === value;
const isOp = (tok: Tok | null, ...ops: string[]): tok is Tok & { type: "op" } =>
  tok !== null && tok.type === "op" && ops.includes(tok.value);
const isReserved = (tok: Tok): boolean => tok.type === "ident" && RESERVED.has(tok.value.toUpperCase());
const isSetOperator = (tok: Tok | null): boolean => isWord(tok, "union", "except", "intersect");
/** A token that names something: a bracketed or quoted name, or a bare word that isn't reserved. */
const isNameToken = (tok: Tok | null): boolean =>
  tok !== null && (tok.type === "qident" || (tok.type === "ident" && !isReserved(tok)));
const nameText = (tok: Tok): string => (tok.type === "ident" ? rawName(tok) : tok.value);

const expected = (ctx: Ctx, what: string): never =>
  ctx.croak(`Expected ${what} but found ${describeFound(ctx.peek())}`);
const expectPunc = (ctx: Ctx, value: string): Tok =>
  isPunc(ctx.peek(), value) ? ctx.next()! : expected(ctx, `"${value}"`);
const expectWord = (ctx: Ctx, word: string): Tok =>
  isWord(ctx.peek(), word) ? ctx.next()! : expected(ctx, word.toUpperCase());
const eatPunc = (ctx: Ctx, value: string): boolean => {
  if (!isPunc(ctx.peek(), value)) return false;
  ctx.next();
  return true;
};
const eatWord = (ctx: Ctx, word: string): boolean => {
  if (!isWord(ctx.peek(), word)) return false;
  ctx.next();
  return true;
};
const readName = (ctx: Ctx, what = "a name"): string => {
  const tok = ctx.peek();
  return isNameToken(tok) ? nameText(ctx.next()!) : expected(ctx, what);
};

/** Refuses a node already read, at its span. */
const refuse = (message: string, span: Span): never => {
  throw new ParseError(message, span.start, span.end);
};

// --- scalars and conditions ---

const CONDITION_OPS: ReadonlySet<string> = new Set([...COMPARISONS, "and", "or"]);

/** Whether a node is a search condition (it has no value: SQL Server has no booleans). */
export const isCondition = (e: Expr): boolean => {
  switch (e.kind) {
    case "binary":
      return CONDITION_OPS.has(e.op);
    case "unary":
      return e.op === "not";
    case "between":
    case "in":
    case "like":
    case "isNull":
    case "distinctFrom":
    case "fulltext":
    case "updated":
    case "exists":
    case "inSubquery":
    case "quantified":
      return true;
    default:
      return false;
  }
};

const NOT_A_VALUE = "a condition can't be a value here (SQL Server has no boolean values)";
const NOT_A_CONDITION = "a value isn't a condition here (SQL Server has no boolean values)";
const scalarOnly = (e: Expr): Expr => (isCondition(e) ? refuse(NOT_A_VALUE, e.span) : e);
const conditionOnly = (e: Expr): Expr => (isCondition(e) ? e : refuse(NOT_A_CONDITION, e.span));

/** Words and operators that continue a condition after a scalar: what a scalar position refuses after it. */
const PREDICATE_WORDS: ReadonlySet<string> = new Set(["not", "between", "in", "like", "is", "and", "or"]);
const COMPARISON_STARTS: ReadonlySet<string> = new Set(["=", "<>", "!=", "<", ">", "<=", ">=", "!<", "!>", "!"]);
const startsConditionOperator = (tok: Tok | null): boolean =>
  tok !== null &&
  ((tok.type === "ident" && PREDICATE_WORDS.has(tok.value)) || (tok.type === "op" && COMPARISON_STARTS.has(tok.value)));

/** The pairs the servers join into one comparison across blanks and comments (`> =`, `! <`). */
const JOINED: Readonly<Record<string, readonly string[]>> = {
  ">": ["="],
  "<": ["=", ">"],
  "!": ["=", "<", ">"],
};

// --- the grammar factory ---

export interface SqlserverGrammar {
  /** One scalar expression and the end of input. */
  expression: Grammar<Expr, SqlserverTokenType>;
  /** One search condition and the end of input. */
  condition: Grammar<Expr, SqlserverTokenType>;
  /** The scalar expression rule itself, for statement rules built on it. */
  expr: Rule<Expr, SqlserverTokenType>;
  /** The search condition rule itself. */
  cond: Rule<Expr, SqlserverTokenType>;
  /** One statement, an optional `;`, and the end of input. */
  statement: Grammar<Stmt, SqlserverTokenType>;
  /**
   * Statements, each ended by `;` or by the next statement's first word (T-SQL
   * needs no `;`). An empty statement yields nothing; `diagnose` recovers at
   * each `;` and at a statement's first word.
   */
  statements: Grammar<Stmt[], SqlserverTokenType>;
  /**
   * A script: `GO`-separated batches, as sqlcmd splits them, each read as
   * `statements` reads its text (script.ts). Its `parse` and `diagnose`
   * (the dialect's `parseScript` / `diagnoseScript`) run inside
   * script.ts's `withScript`, which scopes the stream slot to one parse.
   */
  script: Grammar<Batch<Stmt>[], SqlserverTokenType>;
}

const built = new Map<string, SqlserverGrammar>();

/**
 * `grammar` (read through `scriptLexer`) with its text handed to the lexer
 * whole, and its stream closed when the parse ends: script.ts's `withText`.
 */
const textFirst = <T>(grammar: Grammar<T, SqlserverTokenType>): Grammar<T, SqlserverTokenType> => ({
  ...grammar,
  parse: (text) => withText(text, () => grammar.parse(text)),
  diagnose: (text) => withText(text, () => grammar.diagnose(text)),
  parseValue: (rule, text) => withText(text, () => grammar.parseValue(rule, text)),
});

/** The grammar for one mode list, built on first use and kept (two at most: QUOTED_IDENTIFIER ON and OFF). */
export const createSqlserverGrammar = (modes: Iterable<string> = []): SqlserverGrammar => {
  const names = [...modes];
  const key = modeKey(names);
  let grammar = built.get(key);
  if (grammar === undefined) {
    grammar = buildGrammar(parsingModes(names));
    built.set(key, grammar);
  }
  return grammar;
};

const buildGrammar = (modes: readonly SqlserverMode[]): SqlserverGrammar => {
  // --- names ---

  /**
   * A dotted name from its first token (a name or a `.`): its parts, `""` for
   * an empty one (`a..b`, `.a`). Stops before `.*` and before a `$` word after
   * a dot, which the caller reads.
   */
  const dottedParts = (ctx: Ctx): string[] => {
    const parts: string[] = [];
    if (isPunc(ctx.peek(), ".")) parts.push("");
    else parts.push(nameText(ctx.next()!));
    while (isPunc(ctx.peek(), ".")) {
      const after = ctx.peekAhead(1);
      if (isOp(after, "*") || after?.type === "dollar") break;
      ctx.next();
      const tok = ctx.peek();
      if (isNameToken(tok)) parts.push(nameText(ctx.next()!));
      else if (isPunc(tok, ".")) parts.push("");
      else return expected(ctx, "a name");
    }
    return parts;
  };

  /** A qualified object name of at most `max` parts, no empty ones (a sequence, a type). */
  const objectName = (ctx: Ctx, max: number, what: string): string[] => {
    const start = ctx.position();
    const parts = [readName(ctx, what)];
    while (eatPunc(ctx, ".")) parts.push(readName(ctx, "a name"));
    if (parts.length > max) {
      // Error 117 on the servers (a check, made here): too many prefixes.
      ctx.croak(`${what[0]!.toUpperCase()}${what.slice(1)} has at most ${max} parts`, start, ctx.position());
    }
    return parts;
  };

  // --- data types ---

  const dataType = (ctx: Ctx): DataType => {
    const start = ctx.position();
    const tok = ctx.peek();
    let name: string[] | undefined;
    let words = false;
    if (tok?.type === "ident") {
      // The longest word path that matches.
      let best: string[] | undefined;
      for (const path of TYPE_WORDS) {
        if (
          path.every((word, i) => isWord(ctx.peekAhead(i), word)) &&
          (best === undefined || path.length > best.length)
        )
          best = path;
      }
      if (best !== undefined) {
        for (const _ of best) ctx.next();
        name = [best.join(" ")];
        words = true;
      }
    }
    name ??= objectName(ctx, 2, "a type name");
    const node: DataType = {
      kind: "dataType",
      name,
      ...(words && { words: true as const }),
      span: ctx.spanFrom(start),
    };
    // A one-part name, bracketed or not: `[char](max)` is refused as `char(max)` is.
    const single = name.length === 1 ? name[0]!.toLowerCase() : undefined;
    // `xml(schema)` takes a schema collection; `xml(1)` and `xml(max)` are lengths, as for any type.
    const after = ctx.peekAhead(1);
    const lengthNext = after?.type === "number" || (isWord(after, "max") && isPunc(ctx.peekAhead(2), ")"));
    if (single === "xml" && isPunc(ctx.peek(), "(") && !lengthNext) {
      ctx.next();
      // CONTENT and DOCUMENT are keywords there: `xml(content)` is error 102.
      const form = isWord(ctx.peek(), "content", "document") ? ctx.next()!.value : undefined;
      const schema = objectName(ctx, 2, "an xml schema collection name");
      expectPunc(ctx, ")");
      node.xml = { ...(form !== undefined && { form: form as "content" | "document" }), schema };
    } else if (isPunc(ctx.peek(), "(")) {
      ctx.next();
      const args: string[] = [];
      if (isWord(ctx.peek(), "max") && isPunc(ctx.peekAhead(1), ")")) {
        if (single !== undefined && NO_MAX.has(single)) ctx.croak(`${single.toUpperCase()} takes no MAX length`);
        ctx.next();
        args.push("max");
      } else {
        args.push(typeNumber(ctx));
        if (eatPunc(ctx, ",")) args.push(typeNumber(ctx));
      }
      expectPunc(ctx, ")");
      node.args = args;
    }
    return { ...node, span: ctx.spanFrom(start) };
  };

  /** A type's length, precision or scale: an unsigned integer as written. */
  const typeNumber = (ctx: Ctx): string => {
    const tok = ctx.peek();
    if (tok?.type !== "number" || !/^\d+$/.test(tok.value)) return expected(ctx, "a whole number");
    return ctx.next()!.value;
  };

  // --- the layers ---

  // The layers refer to each other through these: plain functions and direct
  // calls keep each nesting level's stack short.

  /** Level 9 and its postfixes, then COLLATE (level 8). */
  const postfix = (ctx: Ctx): Expr => {
    const start = ctx.position();
    const opened = isPunc(ctx.peek(), "(");
    let e = primary(ctx);
    // A bare name read every dot after it, and a `$` pseudocolumn takes none
    // (`$IDENTITY.x` is 102); any other value takes members and methods,
    // parenthesised ones included (`(a).x`, `($IDENTITY).x`).
    if (opened || (e.kind !== "name" && e.kind !== "dollar")) {
      for (;;) {
        if (isPunc(ctx.peek(), ".")) {
          if (isCondition(e)) refuse(NOT_A_VALUE, e.span);
          ctx.next();
          const name = readName(ctx, "a member name");
          if (isPunc(ctx.peek(), "(")) {
            const args = callArguments(ctx);
            e = { kind: "method", object: e, name, args, span: ctx.spanFrom(start) };
          } else {
            e = { kind: "member", object: e, name, span: ctx.spanFrom(start) };
          }
          continue;
        }
        if (isOp(ctx.peek(), "::")) ctx.croak("`::` follows only a type name of one or two parts");
        break;
      }
    }
    if (isWord(ctx.peek(), "collate")) {
      scalarOnly(e);
      ctx.next();
      const collation = collationName(ctx);
      e = { kind: "collate", operand: e, collation, span: ctx.spanFrom(start) };
      if (isWord(ctx.peek(), "collate")) ctx.croak("COLLATE doesn't follow COLLATE (parenthesise the first)");
    }
    return e;
  };

  /** A collation: a bare name only (no quotes, brackets or dots on the servers). */
  const collationName = (ctx: Ctx): string => {
    const tok = ctx.peek();
    if (tok?.type !== "ident" || isReserved(tok)) return expected(ctx, "a collation name");
    return rawName(ctx.next()!);
  };

  /** Prefix `+`, `-` (their operand read at level 6) and `~` (level 7), or a postfix expression. */
  const unary = (ctx: Ctx): Expr => {
    const tok = ctx.peek();
    if (isOp(tok, "-", "+")) {
      const start = ctx.position();
      ctx.next();
      const operand = scalarOnly(scalar(ctx, 6));
      return { kind: "unary", op: tok.value as "-" | "+", operand, span: ctx.spanFrom(start) };
    }
    if (isOp(tok, "~")) {
      const start = ctx.position();
      ctx.next();
      const operand = scalarOnly(unary(ctx));
      return { kind: "unary", op: "~", operand, span: ctx.spanFrom(start) };
    }
    return postfix(ctx);
  };

  /** The binary operator at the cursor, with its level, or null. */
  const binaryAt = (ctx: Ctx): { op: string; level: number } | null => {
    const tok = ctx.peek();
    if (tok === null) return null;
    if (tok.type === "op") {
      if ((MULTIPLICATIVE as readonly string[]).includes(tok.value)) return { op: tok.value, level: 6 };
      if ((ADDITIVE as readonly string[]).includes(tok.value)) return { op: tok.value, level: 5 };
      return null;
    }
    if (isWord(tok, "at") && isWord(ctx.peekAhead(1), "time") && isWord(ctx.peekAhead(2), "zone")) {
      return { op: "at time zone", level: 5 };
    }
    return null;
  };

  /** Levels 5 to 9: left-associative climbing from `min` (5 or 6). */
  const scalar = (ctx: Ctx, min = 5): Expr => {
    const start = ctx.position();
    let left = unary(ctx);
    for (let found = binaryAt(ctx); found !== null && found.level >= min; found = binaryAt(ctx)) {
      if (isCondition(left)) ctx.croak(NOT_A_VALUE);
      const { op, level } = found;
      ctx.next();
      if (op === "at time zone") {
        ctx.next();
        ctx.next();
      }
      const right = scalarOnly(scalar(ctx, level + 1));
      left =
        op === "at time zone"
          ? { kind: "atTimeZone", operand: left, zone: right, span: ctx.spanFrom(start) }
          : { kind: "binary", op, left, right, span: ctx.spanFrom(start) };
    }
    return left;
  };

  /** A comparison operator at the cursor, joined from two pieces where the servers join them, or null. */
  const comparisonAt = (ctx: Ctx): { op: Comparison; width: number } | null => {
    const tok = ctx.peek();
    if (tok === null || tok.type !== "op") return null;
    const second = ctx.peekAhead(1);
    const joins = JOINED[tok.value];
    if (joins !== undefined && second?.type === "op" && joins.includes(second.value)) {
      return { op: (tok.value + second.value) as Comparison, width: 2 };
    }
    if ((COMPARISONS as readonly string[]).includes(tok.value)) return { op: tok.value as Comparison, width: 1 };
    return null;
  };

  /** One predicate step after a scalar operand, or the operand when none follows. */
  const predicate = (ctx: Ctx): Expr => {
    const start = ctx.position();
    const left = scalar(ctx);
    const step = predicateTail(ctx, left, start);
    if (step !== left) {
      // Comparisons and predicates don't chain (102 / 156 on the servers).
      if (
        comparisonAt(ctx) !== null ||
        isWord(ctx.peek(), "between", "in", "like", "is") ||
        (isWord(ctx.peek(), "not") && isWord(ctx.peekAhead(1), "between", "in", "like"))
      ) {
        ctx.croak("comparisons and predicates don't chain (parenthesise one and compare its value)");
      }
    }
    return step;
  };

  const predicateTail = (ctx: Ctx, left: Expr, start: Pos): Expr => {
    const tok = ctx.peek();
    if (tok === null) return left;
    if (isOp(tok, "!") && comparisonAt(ctx) === null) ctx.croak('Expected "=", "<" or ">" after "!"');
    const comparison = comparisonAt(ctx);
    const not = isWord(tok, "not") && isWord(ctx.peekAhead(1), "between", "in", "like");
    const word = not ? ctx.peekAhead(1) : tok;
    if (comparison === null && !isWord(word, "between", "in", "like", "is")) return left;
    if (isCondition(left)) ctx.croak("comparisons and predicates don't chain (parenthesise one and compare its value)");
    const close = <T extends { kind: string }>(node: T): Expr =>
      ({ ...node, ...(not && { not: true }), span: ctx.spanFrom(start) }) as unknown as Expr;
    if (comparison !== null) {
      for (let i = 0; i < comparison.width; i++) ctx.next();
      if (isWord(ctx.peek(), "any", "some", "all") && isPunc(ctx.peekAhead(1), "(")) {
        const quantifier = ctx.next()!.value as "all" | "any" | "some";
        const query = queries.parenSubquery(ctx);
        return { kind: "quantified", op: comparison.op, quantifier, left, query, span: ctx.spanFrom(start) };
      }
      const right = scalarOnly(scalar(ctx));
      return { kind: "binary", op: comparison.op, left, right, span: ctx.spanFrom(start) };
    }
    if (not) ctx.next();
    const keyword = ctx.next()!.value;
    switch (keyword) {
      case "between": {
        const low = scalarOnly(scalar(ctx));
        expectWord(ctx, "and");
        const high = scalarOnly(scalar(ctx));
        return close({ kind: "between", operand: left, low, high });
      }
      case "in": {
        if (!isPunc(ctx.peek(), "(")) expected(ctx, '"("');
        // A query directly inside, or one starting with a parenthesised operand of a set operation.
        if (
          isWord(ctx.peekAhead(1), "select", "with") ||
          (isPunc(ctx.peekAhead(1), "(") && isSetOperator(afterMatch(ctx, 1)))
        ) {
          return close({ kind: "inSubquery", operand: left, query: queries.parenSubquery(ctx) });
        }
        ctx.next();
        const list = [scalarOnly(expression(ctx))];
        while (eatPunc(ctx, ",")) list.push(scalarOnly(expression(ctx)));
        expectPunc(ctx, ")");
        // `IN ((SELECT …))` is a subquery on the servers (a multi-row query gives no 512), not a list of one.
        const only = list[0]!;
        if (list.length === 1 && only.kind === "subquery") {
          const query: Query = { kind: "parenQuery", query: only.query, span: only.span };
          return close({ kind: "inSubquery", operand: left, query });
        }
        return close({ kind: "in", operand: left, list });
      }
      case "like": {
        const pattern = scalarOnly(scalar(ctx));
        const escaped = eatWord(ctx, "escape") ? scalarOnly(scalar(ctx)) : undefined;
        return close({ kind: "like", operand: left, pattern, ...(escaped !== undefined && { escape: escaped }) });
      }
      default: {
        // IS [NOT] NULL | IS [NOT] DISTINCT FROM
        const isNot = eatWord(ctx, "not");
        if (eatWord(ctx, "null")) {
          return { kind: "isNull", operand: left, ...(isNot && { not: true as const }), span: ctx.spanFrom(start) };
        }
        if (!isWord(ctx.peek(), "distinct")) return expected(ctx, "NULL or DISTINCT FROM");
        ctx.next();
        expectWord(ctx, "from");
        const right = scalarOnly(scalar(ctx));
        return { kind: "distinctFrom", left, right, ...(isNot && { not: true as const }), span: ctx.spanFrom(start) };
      }
    }
  };

  /** Level 3: prefix NOT, or a predicate (EXISTS is a primary of condition kind). */
  const notLevel = (ctx: Ctx): Expr => {
    const tok = ctx.peek();
    if (isWord(tok, "not")) {
      const start = ctx.position();
      ctx.next();
      const operand = conditionOnly(notLevel(ctx));
      return { kind: "unary", op: "not", operand, span: ctx.spanFrom(start) };
    }
    return predicate(ctx);
  };

  /** Levels 1 and 2: AND over OR, left-associative climbing. A scalar comes back as it is. */
  const logical = (ctx: Ctx, min = 1): Expr => {
    const start = ctx.position();
    let left = notLevel(ctx);
    for (let tok = ctx.peek(); isWord(tok, "or", "and"); tok = ctx.peek()) {
      const level = tok.value === "or" ? 1 : 2;
      if (level < min) break;
      conditionOnly(left);
      ctx.next();
      const right = conditionOnly(logical(ctx, level + 1));
      left = { kind: "binary", op: tok.value, left, right, span: ctx.spanFrom(start) };
    }
    return left;
  };

  /** A scalar expression: no condition, and none may follow it. */
  const expression = (ctx: Ctx): Expr => {
    const e = scalarOnly(scalar(ctx));
    if (startsConditionOperator(ctx.peek())) ctx.croak(NOT_A_VALUE);
    return e;
  };
  /** A search condition. */
  const condition = (ctx: Ctx): Expr => conditionOnly(logical(ctx));

  // --- primaries ---

  const exprList = (ctx: Ctx): Expr[] => {
    const items = [expression(ctx)];
    while (eatPunc(ctx, ",")) items.push(expression(ctx));
    return items;
  };

  /**
   * `( … )`: a condition or a scalar, or a subquery: SELECT right inside, or a
   * `(` whose group a set operator follows (`((SELECT 1) UNION SELECT 2)`),
   * decided before reading through the parenthesis match table.
   */
  const parenthesised = (ctx: Ctx): Expr => {
    const start = ctx.position();
    const next = ctx.peekAhead(1);
    if (isWord(next, "with")) {
      ctx.next();
      return ctx.croak("A subquery takes no WITH");
    }
    if (isWord(next, "select") || (isPunc(next, "(") && isSetOperator(afterMatch(ctx, 1)))) {
      const query = queries.parenSubquery(ctx);
      return { kind: "subquery", query, span: ctx.spanFrom(start) };
    }
    ctx.next();
    const inner = logical(ctx);
    expectPunc(ctx, ")");
    return inner;
  };

  const primary = (ctx: Ctx): Expr => {
    const tok = ctx.peek();
    if (tok === null) return expected(ctx, "an expression");
    const start = ctx.position();
    switch (tok.type) {
      case "number":
        ctx.next();
        return { kind: "number", raw: tok.value, span: tok.position };
      case "money":
        ctx.next();
        return { kind: "money", raw: tok.value, span: tok.position };
      case "binary":
        ctx.next();
        return { kind: "hex", value: tok.value, span: tok.position };
      case "string":
        ctx.next();
        return { kind: "string", value: tok.value, span: tok.position };
      case "nstring":
        ctx.next();
        return { kind: "string", value: tok.value, national: true, span: tok.position };
      case "variable":
        ctx.next();
        return { kind: "variable", name: tok.value, span: tok.position };
      case "sysvar":
        ctx.next();
        return { kind: "globalVariable", name: tok.value, span: tok.position };
      case "dollar":
        return dollar(ctx, start);
      case "punc":
        if (tok.value === "(") return parenthesised(ctx);
        if (tok.value === "{") return odbcEscape(ctx, start);
        if (tok.value === ".") return nameOrCall(ctx, start);
        break;
      case "qident":
        return nameOrCall(ctx, start);
      case "ident":
        return wordAtom(ctx, tok, start);
    }
    return expected(ctx, "an expression");
  };

  /** `$IDENTITY` and kin, or `$PARTITION.f(args)`, the cursor on the `$` word. */
  const dollar = (ctx: Ctx, start: Pos, qualifier?: string[]): Expr => {
    const tok = ctx.next()!;
    if (tok.value === "$partition") {
      if (qualifier !== undefined && qualifier.length > 1)
        ctx.croak("$PARTITION takes at most a database name before it");
      expectPunc(ctx, ".");
      const fn = readName(ctx, "a partition function name");
      expectPunc(ctx, "(");
      const args = exprList(ctx);
      expectPunc(ctx, ")");
      return {
        kind: "partition",
        ...(qualifier !== undefined && { database: qualifier[0]! }),
        function: fn,
        args,
        span: ctx.spanFrom(start),
      };
    }
    if (!DOLLAR_VALUES.has(tok.value)) {
      // Error 126 on the servers (a check, made here): an unknown pseudocolumn.
      return ctx.croak(`Unknown $ word ${rawName(tok)}`, tok.position.start, tok.position.end);
    }
    return {
      kind: "dollar",
      name: rawName(tok),
      ...(qualifier !== undefined && { qualifier }),
      span: ctx.spanFrom(start),
    };
  };

  /** A name, a qualified `$` word, or a call by a qualified or quoted name, the cursor on its first token. */
  const nameOrCall = (ctx: Ctx, start: Pos): Expr => {
    const first = ctx.peek()!;
    const parts = dottedParts(ctx);
    if (isPunc(ctx.peek(), ".") && ctx.peekAhead(1)?.type === "dollar") {
      ctx.next();
      return dollar(ctx, start, parts);
    }
    if (isPunc(ctx.peek(), ".") && isOp(ctx.peekAhead(1), "*")) {
      return ctx.croak("`qualifier.*` stands only in a select list or COUNT(*)");
    }
    if (isOp(ctx.peek(), "::")) return staticMember(ctx, parts, start);
    if (isPunc(ctx.peek(), "(")) {
      if (parts.length === 1 && first.type === "qident") {
        ctx.croak("A quoted one-part name can't be called (only a bare one or a qualified one)");
      }
      if (parts.includes("")) ctx.croak("A called name has no empty parts");
      return call(ctx, parts, start);
    }
    return { kind: "name", parts, span: ctx.spanFrom(start) };
  };

  /** `type::name[(args)]`, the cursor on `::`. */
  const staticMember = (ctx: Ctx, type: string[], start: Pos): Expr => {
    if (type.length > 2) {
      // Error 117 on the servers (a check, made here): too many prefixes.
      ctx.croak("A type name before `::` has at most 2 parts", start, ctx.position());
    }
    ctx.next();
    const name = readName(ctx, "a member name");
    const args = isPunc(ctx.peek(), "(") ? callArguments(ctx) : undefined;
    return { kind: "static", type, name, ...(args !== undefined && { args }), span: ctx.spanFrom(start) };
  };

  /** A method's or static's arguments, `( [expr, …] )`, the cursor on `(`: no `*`, no DISTINCT. */
  const callArguments = (ctx: Ctx): Expr[] => {
    ctx.next();
    const args = isPunc(ctx.peek(), ")") ? [] : exprList(ctx);
    expectPunc(ctx, ")");
    return args;
  };

  /** A plain call's arguments, the cursor on `(`. */
  const call = (ctx: Ctx, name: string[], start: Pos): Expr => {
    ctx.next();
    const one = name.length === 1 ? name[0]!.toLowerCase() : undefined;
    const node: Extract<Expr, { kind: "call" }> = {
      kind: "call",
      name,
      args: [],
      span: undefined as unknown as Span,
    };
    if (isOp(ctx.peek(), "*") && one !== undefined && STAR_CALLS.has(one)) {
      ctx.next();
      node.star = true;
    } else if (!isPunc(ctx.peek(), ")")) {
      if (isWord(ctx.peek(), "distinct", "all")) node.quantifier = ctx.next()!.value as "distinct" | "all";
      node.args = exprList(ctx);
    }
    expectPunc(ctx, ")");
    if (one === "coalesce" && node.args.length < 2)
      ctx.croak("COALESCE takes at least 2 arguments", start, ctx.position());
    if (one === "nullif" && node.args.length !== 2) ctx.croak("NULLIF takes 2 arguments", start, ctx.position());
    // The reserved calls (COALESCE, NULLIF, LEFT, RIGHT) take none of what follows (156 / 102).
    const plain = one !== undefined && !RESERVED_CALLS.has(one);
    if (
      plain &&
      !node.star &&
      node.quantifier === undefined &&
      isWord(ctx.peek(), "within") &&
      isWord(ctx.peekAhead(1), "group")
    ) {
      ctx.next();
      ctx.next();
      expectPunc(ctx, "(");
      node.withinGroup = orderBy(ctx);
      expectPunc(ctx, ")");
    }
    if (plain && isWord(ctx.peek(), "ignore", "respect") && isWord(ctx.peekAhead(1), "nulls")) {
      node.nulls = ctx.next()!.value as "ignore" | "respect";
      ctx.next();
      // Only before OVER (156 on SQL Server 2022 without it).
      if (!isWord(ctx.peek(), "over")) expected(ctx, "OVER");
    }
    // A qualified call (a user-defined aggregate) takes a window with no ORDER BY.
    if ((plain || one === undefined) && isWord(ctx.peek(), "over")) node.over = windowClause(ctx, one === undefined);
    const { span: _, ...rest } = node;
    return { ...rest, span: ctx.spanFrom(start) } as Expr;
  };

  /** `ORDER BY item [ASC | DESC], …`, the cursor on ORDER. */
  const orderBy = (ctx: Ctx): OrderItem[] => {
    expectWord(ctx, "order");
    expectWord(ctx, "by");
    const items: OrderItem[] = [];
    do {
      const expr = expression(ctx);
      const direction = isWord(ctx.peek(), "asc", "desc") ? (ctx.next()!.value as "asc" | "desc") : undefined;
      items.push({ expr, ...(direction !== undefined && { direction }) });
    } while (eatPunc(ctx, ","));
    return items;
  };

  /** Whether a token may start a frame bound (after ROWS or RANGE). */
  const startsBound = (tok: Tok | null): boolean =>
    isWord(tok, "unbounded", "current", "between") || tok?.type === "number";

  /** `OVER name` or `OVER ( [name] [PARTITION BY …] [ORDER BY … [frame]] )`, the cursor on OVER. */
  const windowClause = (ctx: Ctx, qualified: boolean): Window => {
    const start = ctx.position();
    ctx.next();
    if (!isPunc(ctx.peek(), "(")) {
      const name = readName(ctx, "a window name or `(`");
      return { kind: "window", name, span: ctx.spanFrom(start) };
    }
    return windowBody(ctx, qualified, start);
  };

  /**
   * A window's `( … )`, the cursor on `(`: OVER's, or (`clause`) the WINDOW
   * clause's, which may hold a name alone and a frame with no ORDER BY.
   */
  const windowBody = (ctx: Ctx, qualified: boolean, start: Pos, clause = false): Window => {
    ctx.next();
    const window: Omit<Window, "span"> = { kind: "window" };
    const tok = ctx.peek();
    // A name first, unless it starts a clause: `partition` before BY, `rows` or `range` before a bound.
    if (
      isNameToken(tok) &&
      !(isWord(tok, "partition") && isWord(ctx.peekAhead(1), "by")) &&
      !(isWord(tok, "rows", "range") && startsBound(ctx.peekAhead(1)))
    ) {
      window.name = nameText(ctx.next()!);
      if (!clause && isPunc(ctx.peek(), ")")) expected(ctx, "PARTITION BY, ORDER BY, ROWS or RANGE");
    }
    if (isWord(ctx.peek(), "partition") && isWord(ctx.peekAhead(1), "by")) {
      ctx.next();
      ctx.next();
      window.partitionBy = exprList(ctx);
    }
    if (isWord(ctx.peek(), "order")) {
      // 156 on the servers: a user-defined aggregate's window has no ORDER BY.
      if (qualified) ctx.croak("A qualified call's window takes no ORDER BY");
      window.orderBy = orderBy(ctx);
    }
    if (isWord(ctx.peek(), "rows", "range")) {
      if (qualified) ctx.croak("A qualified call's window takes no frame");
      // 10756 on the servers after PARTITION BY alone (a check, made here); 102 when it comes first.
      if (!clause && window.orderBy === undefined && window.name === undefined) {
        ctx.croak("A window frame needs ORDER BY");
      }
      window.frame = frame(ctx);
    }
    expectPunc(ctx, ")");
    return { ...window, span: ctx.spanFrom(start) };
  };

  /** `ROWS | RANGE bound` or `ROWS | RANGE BETWEEN bound AND bound`, the cursor on ROWS or RANGE. */
  const frame = (ctx: Ctx): Frame => {
    const unit = ctx.next()!.value as "rows" | "range";
    if (!eatWord(ctx, "between")) {
      const start = frameBound(ctx);
      if (start.bound === "unbounded" && start.direction === "following")
        ctx.croak("A frame can't start UNBOUNDED FOLLOWING");
      return { unit, start };
    }
    const start = frameBound(ctx);
    if (start.bound === "unbounded" && start.direction === "following")
      ctx.croak("A frame can't start UNBOUNDED FOLLOWING");
    expectWord(ctx, "and");
    const end = frameBound(ctx);
    if (end.bound === "unbounded" && end.direction === "preceding") ctx.croak("A frame can't end UNBOUNDED PRECEDING");
    return { unit, start, end };
  };

  const frameBound = (ctx: Ctx): FrameBound => {
    if (eatWord(ctx, "current")) {
      expectWord(ctx, "row");
      return { bound: "current" };
    }
    let offset: string | undefined;
    if (eatWord(ctx, "unbounded")) offset = undefined;
    else {
      const tok = ctx.peek();
      if (tok?.type !== "number" || !/^\d+$/.test(tok.value) || Number(tok.value) > MAX_FRAME_OFFSET) {
        return expected(ctx, "UNBOUNDED, CURRENT ROW or an unsigned integer");
      }
      offset = ctx.next()!.value;
    }
    const direction = isWord(ctx.peek(), "preceding", "following") ? ctx.next()!.value : undefined;
    if (direction === undefined) return expected(ctx, "PRECEDING or FOLLOWING");
    return offset === undefined
      ? { bound: "unbounded", direction: direction as "preceding" | "following" }
      : { bound: "offset", direction: direction as "preceding" | "following", offset };
  };

  /** An atom that starts with a word. */
  const wordAtom = (ctx: Ctx, tok: Tok, start: Pos): Expr => {
    const word = tok.value;
    const next = ctx.peekAhead(1);
    const opens = isPunc(next, "(");
    switch (word) {
      case "null":
        ctx.next();
        return { kind: "null", span: tok.position };
      case "case":
        return caseExpr(ctx, start);
      case "cast":
      case "try_cast":
        if (opens) return castExpr(ctx, start);
        break;
      case "convert":
      case "try_convert":
        if (opens) return convertExpr(ctx, start);
        break;
      case "parse":
      case "try_parse":
        if (opens) return parseExpr(ctx, start);
        break;
      case "iif":
        if (opens) return iifExpr(ctx, start);
        break;
      case "trim":
        if (opens) return trimExpr(ctx, start);
        break;
      case "next":
        if (isWord(next, "value") && isWord(ctx.peekAhead(2), "for")) return nextValue(ctx, start);
        break;
      case "update":
        if (opens) {
          // UPDATE(column), a trigger's condition: one name part, bare or quoted (102 otherwise).
          ctx.next();
          ctx.next();
          const column = ctx.peek();
          if (!isNameToken(column)) return expected(ctx, "a column name");
          ctx.next();
          expectPunc(ctx, ")");
          return {
            kind: "updated",
            column: column!.type === "ident" ? rawName(column!) : column!.value,
            span: ctx.spanFrom(start),
          };
        }
        break;
      case "exists":
        if (opens) {
          ctx.next();
          const query = queries.parenSubquery(ctx);
          return { kind: "exists", query, span: ctx.spanFrom(start) };
        }
        break;
    }
    if (opens && (word === "json_object" || word === "json_array")) return jsonExpr(ctx, start);
    if (opens && (word === "contains" || word === "freetext")) return fulltextExpr(ctx, start);
    if (NILADIC.has(word)) {
      if (opens) ctx.croak(`${word.toUpperCase()} takes no parentheses`, next!.position.start, next!.position.end);
      ctx.next();
      return { kind: "niladic", name: rawName(tok), span: tok.position };
    }
    if (isReserved(tok)) {
      if (opens && RESERVED_CALLS.has(word)) {
        ctx.next();
        return call(ctx, [rawName(tok)], start);
      }
      return expected(ctx, "an expression");
    }
    return nameOrCall(ctx, start);
  };

  const caseExpr = (ctx: Ctx, start: Pos): Expr => {
    ctx.next();
    // `CASE END` and `CASE 1 ELSE 2 END` lack their WHEN (156 on the servers).
    if (isWord(ctx.peek(), "end", "else")) return expected(ctx, "WHEN");
    const operand = isWord(ctx.peek(), "when") ? undefined : expression(ctx);
    const whens: { when: Expr; result: Expr }[] = [];
    while (eatWord(ctx, "when")) {
      const when = operand === undefined ? condition(ctx) : expression(ctx);
      expectWord(ctx, "then");
      whens.push({ when, result: expression(ctx) });
    }
    if (whens.length === 0) return expected(ctx, "WHEN");
    const otherwise = eatWord(ctx, "else") ? expression(ctx) : undefined;
    expectWord(ctx, "end");
    return {
      kind: "case",
      ...(operand !== undefined && { operand }),
      whens,
      ...(otherwise !== undefined && { else: otherwise }),
      span: ctx.spanFrom(start),
    };
  };

  const isTry = (ctx: Ctx): boolean => ctx.peek()!.value.startsWith("try_");

  const castExpr = (ctx: Ctx, start: Pos): Expr => {
    const tried = isTry(ctx);
    ctx.next();
    ctx.next();
    const e = expression(ctx);
    expectWord(ctx, "as");
    const type = dataType(ctx);
    expectPunc(ctx, ")");
    return { kind: "cast", expr: e, type, ...(tried && { try: true as const }), span: ctx.spanFrom(start) };
  };

  const convertExpr = (ctx: Ctx, start: Pos): Expr => {
    const tried = isTry(ctx);
    ctx.next();
    ctx.next();
    const type = dataType(ctx);
    expectPunc(ctx, ",");
    const e = expression(ctx);
    const style = eatPunc(ctx, ",") ? expression(ctx) : undefined;
    expectPunc(ctx, ")");
    return {
      kind: "convert",
      type,
      expr: e,
      ...(style !== undefined && { style }),
      ...(tried && { try: true as const }),
      span: ctx.spanFrom(start),
    };
  };

  const parseExpr = (ctx: Ctx, start: Pos): Expr => {
    const tried = isTry(ctx);
    ctx.next();
    ctx.next();
    const e = expression(ctx);
    expectWord(ctx, "as");
    const type = dataType(ctx);
    const culture = eatWord(ctx, "using") ? expression(ctx) : undefined;
    expectPunc(ctx, ")");
    return {
      kind: "parse",
      expr: e,
      type,
      ...(culture !== undefined && { culture }),
      ...(tried && { try: true as const }),
      span: ctx.spanFrom(start),
    };
  };

  const iifExpr = (ctx: Ctx, start: Pos): Expr => {
    ctx.next();
    ctx.next();
    const test = condition(ctx);
    expectPunc(ctx, ",");
    const ifTrue = expression(ctx);
    expectPunc(ctx, ",");
    const ifFalse = expression(ctx);
    expectPunc(ctx, ")");
    return { kind: "iif", condition: test, ifTrue, ifFalse, span: ctx.spanFrom(start) };
  };

  /** TRIM's side form, `LEADING | TRAILING | BOTH chars FROM x )`, the cursor on the side word. */
  const trimSide = makeRule<Expr, SqlserverTokenType>({
    parse: (ctx) => {
      const start = ctx.position();
      const side = ctx.next()!.value as "leading" | "trailing" | "both";
      const chars = expression(ctx);
      expectWord(ctx, "from");
      const from = expression(ctx);
      expectPunc(ctx, ")");
      return { kind: "trim", side, chars, from, span: ctx.spanFrom(start) };
    },
    first: () => [],
    expected: () => "LEADING, TRAILING or BOTH",
  });

  const trimExpr = (ctx: Ctx, start: Pos): Expr => {
    ctx.next();
    ctx.next();
    // A side word is the side where characters and FROM follow it (2022's
    // reading, `TRIM(LEADING -1 FROM x)` included); otherwise it is a column,
    // as 2019 reads `TRIM(BOTH FROM x)` and `TRIM(LEADING -1)`.
    if (isWord(ctx.peek(), "leading", "trailing", "both") && startsCharacters(ctx.peekAhead(1))) {
      // Before a sign or `(` the word may still be a column or a call (`TRIM(LEADING -1)`,
      // `TRIM(LEADING(1))`, as 2019 reads them): it is the side only where a FROM follows at
      // the TRIM's own depth, which a scan ahead decides (once per TRIM, so nested ones stay
      // cheap). Elsewhere it is the side form, whose own error stands.
      // A parenthesis that is empty or holds a top-level comma is a call's arguments
      // (`TRIM(LEADING(1, 2) FROM x)`), never the side's one expression.
      // A dot after it is a column (`TRIM(leading.x)`, 2019) unless a FROM follows (2022's side
      // with `.x`), and a dotted call (`TRIM(leading.f(1) FROM y)`, 2019 only) is never the side.
      const next = ctx.peekAhead(1);
      const ambiguous = isOp(next, "-", "+") || isPunc(next, "(") || isPunc(next, ".");
      if (
        !(isPunc(next, ".") && dottedCall(ctx)) &&
        (!ambiguous || (fromFollows(ctx) && !(isPunc(next, "(") && argumentList(ctx))))
      ) {
        const { span: _, ...node } = trimSide.parse(ctx) as Extract<Expr, { kind: "trim" }>;
        return { ...node, span: ctx.spanFrom(start) };
      }
    }
    const first = expression(ctx);
    let chars: Expr | undefined;
    let from = first;
    if (eatWord(ctx, "from")) {
      chars = first;
      from = expression(ctx);
    }
    expectPunc(ctx, ")");
    return {
      kind: "trim",
      ...(chars !== undefined && { chars }),
      from,
      span: ctx.spanFrom(start),
    };
  };

  /** Whether a FROM stands at depth 0 before the `)` that closes TRIM, the cursor on its side word. */
  const fromFollows = (ctx: Ctx): boolean => {
    let depth = 0;
    for (let i = 1; ; i++) {
      const tok = ctx.peekAhead(i);
      if (tok === null) return false;
      if (isPunc(tok, "(")) depth++;
      else if (isPunc(tok, ")")) {
        if (depth === 0) return false;
        depth--;
      } else if (depth === 0 && isWord(tok, "from")) return true;
    }
  };

  /**
   * Whether TRIM's side word starts a dotted name that ends in `(` (a
   * qualified call) or in a `$` word (`leading.$IDENTITY`, error 1004 on
   * SQL Server 2022): forms only 2019's column reading takes.
   */
  const dottedCall = (ctx: Ctx): boolean => {
    let i = 1;
    while (isPunc(ctx.peekAhead(i), ".")) {
      i++;
      if (ctx.peekAhead(i)?.type === "dollar") return true;
      if (isNameToken(ctx.peekAhead(i))) i++;
    }
    return isPunc(ctx.peekAhead(i), "(");
  };

  /** Whether the parenthesis after TRIM's side word is empty or holds a comma at its own depth. */
  const argumentList = (ctx: Ctx): boolean => {
    if (isPunc(ctx.peekAhead(2), ")")) return true;
    let depth = 1;
    for (let i = 2; ; i++) {
      const tok = ctx.peekAhead(i);
      if (tok === null) return false;
      if (isPunc(tok, "(")) depth++;
      else if (isPunc(tok, ")")) {
        if (--depth === 0) return false;
      } else if (depth === 1 && isPunc(tok, ",")) return true;
    }
  };

  /** Whether a token after TRIM's side word may start its characters. */
  const startsCharacters = (tok: Tok | null): boolean => {
    if (tok === null) return false;
    switch (tok.type) {
      case "ident":
        return !isWord(tok, "from", "collate", "at", "as");
      case "punc":
        return tok.value === "(" || tok.value === "{" || tok.value === ".";
      case "op":
        return tok.value === "-" || tok.value === "+" || tok.value === "~";
      default:
        return true;
    }
  };

  const nextValue = (ctx: Ctx, start: Pos): Expr => {
    ctx.next();
    ctx.next();
    ctx.next();
    const sequence = objectName(ctx, 3, "a sequence name");
    const over = isWord(ctx.peek(), "over") ? windowClause(ctx, false) : undefined;
    return { kind: "nextValue", sequence, ...(over !== undefined && { over }), span: ctx.spanFrom(start) };
  };

  // --- JSON (SQL Server 2022) ---

  /** Whether `NULL ON NULL` or `ABSENT ON NULL` starts at the cursor. */
  const onNullAhead = (ctx: Ctx): boolean =>
    isWord(ctx.peek(), "null", "absent") && isWord(ctx.peekAhead(1), "on") && isWord(ctx.peekAhead(2), "null");
  const onNull = (ctx: Ctx): "null" | "absent" => {
    const value = ctx.next()!.value as "null" | "absent";
    ctx.next();
    ctx.next();
    return value;
  };

  /**
   * A JSON_OBJECT key: any scalar. A bare word touching its `:` lexes as a
   * label (T9), which 2022 takes as a one-word key here, read as the
   * expression reader reads the word (NULL, a niladic word, or a name); a key
   * of more tokens can't end in one (`a.b:1` is 102 on both servers: the label
   * stands where a name part belongs).
   */
  const jsonKey = (ctx: Ctx): { key: Expr; colon: boolean } => {
    const tok = ctx.peek();
    if (tok?.type !== "label") return { key: expression(ctx), colon: false };
    const word = labelName(tok);
    const span = { start: tok.position.start, end: { ...tok.position.end, col: tok.position.end.col - 1 } };
    if (word === "null") {
      ctx.next();
      return { key: { kind: "null", span }, colon: true };
    }
    if (NILADIC.has(word)) {
      ctx.next();
      return { key: { kind: "niladic", name: labelName(tok, true), span }, colon: true };
    }
    if (RESERVED.has(word.toUpperCase())) return expected(ctx, "an expression");
    ctx.next();
    return { key: { kind: "name", parts: [labelName(tok, true)], span }, colon: true };
  };

  /** JSON_OBJECT or JSON_ARRAY, the cursor on its name. */
  const jsonExpr = (ctx: Ctx, start: Pos): Expr => {
    const object = ctx.next()!.value === "json_object";
    ctx.next();
    const pairs: { key: Expr; value: Expr }[] = [];
    const items: Expr[] = [];
    if (!isPunc(ctx.peek(), ")") && !onNullAhead(ctx)) {
      do {
        if (object) {
          const { key, colon } = jsonKey(ctx);
          if (!colon) expectPunc(ctx, ":");
          pairs.push({ key, value: expression(ctx) });
        } else items.push(expression(ctx));
      } while (eatPunc(ctx, ","));
    }
    const nulls = onNullAhead(ctx) ? onNull(ctx) : undefined;
    expectPunc(ctx, ")");
    const tail = { ...(nulls !== undefined && { onNull: nulls }), span: ctx.spanFrom(start) };
    return object ? { kind: "jsonObject", pairs, ...tail } : { kind: "jsonArray", items, ...tail };
  };

  // --- ODBC escapes ---

  /** `{fn call}` or `{d | t | ts | guid 'value'}`, the cursor on `{`. */
  const odbcEscape = (ctx: Ctx, start: Pos): Expr => {
    ctx.next();
    const tok = ctx.peek();
    if (tok?.type !== "ident") return expected(ctx, "fn, d, t, ts or guid");
    let node: Expr;
    if (tok.value === "fn") {
      ctx.next();
      node = odbcCall(ctx);
    } else if (ODBC_LITERALS.has(tok.value)) {
      ctx.next();
      const value = ctx.peek();
      if (value?.type !== "string" && value?.type !== "nstring") return expected(ctx, "a string");
      ctx.next();
      node = {
        kind: "odbcLiteral",
        type: tok.value as "d" | "t" | "ts" | "guid",
        value: value.value,
        ...(value.type === "nstring" && { national: true as const }),
        span: tok.position,
      };
    } else {
      // Error 155 on the servers for an unknown word (a check, made here); `oj` and `escape` are 102 / 156.
      return ctx.croak(`Unknown ODBC escape ${rawName(tok)}`, tok.position.start, tok.position.end);
    }
    expectPunc(ctx, "}");
    return { ...node, span: ctx.spanFrom(start) } as Expr;
  };

  /** The call inside `{fn …}`, the cursor on its name: one bare word, and nothing after the call. */
  const odbcCall = (ctx: Ctx): Expr => {
    const start = ctx.position();
    const tok = ctx.peek();
    if (tok?.type !== "ident") return expected(ctx, "a function name");
    const word = tok.value;
    const reserved = isReserved(tok);
    const forms = ODBC_RESERVED[word];
    if (reserved && forms === undefined && word !== "convert") return expected(ctx, "a function name");
    ctx.next();
    const name = rawName(tok);
    if (!isPunc(ctx.peek(), "(")) {
      if (forms?.bare) return { kind: "odbcCall", name, span: ctx.spanFrom(start) };
      return expected(ctx, '"("');
    }
    ctx.next();
    if (word === "convert") {
      const expr = expression(ctx);
      expectPunc(ctx, ",");
      const type = ctx.peek();
      if (type?.type !== "ident") return expected(ctx, "an ODBC type name");
      ctx.next();
      expectPunc(ctx, ")");
      return { kind: "odbcCall", name, args: [expr], type: rawName(type), span: ctx.spanFrom(start) };
    }
    if (word === "extract") {
      const unit = ctx.peek();
      if (unit?.type !== "ident" || !ODBC_EXTRACT_UNITS.has(unit.value)) {
        return expected(ctx, "YEAR, MONTH, DAY, HOUR, MINUTE or SECOND");
      }
      ctx.next();
      expectWord(ctx, "from");
      const expr = expression(ctx);
      expectPunc(ctx, ")");
      return { kind: "odbcCall", name, args: [expr], unit: rawName(unit), span: ctx.spanFrom(start) };
    }
    const args = isPunc(ctx.peek(), ")") ? [] : exprList(ctx);
    expectPunc(ctx, ")");
    if (forms !== undefined && (args.length < forms.min || args.length > forms.max)) {
      const counts = forms.min === forms.max ? `${forms.min}` : forms.max === 1 ? "at most 1" : `at least ${forms.min}`;
      ctx.croak(
        `{fn ${word.toUpperCase()}} takes ${counts} argument${counts.endsWith("1") ? "" : "s"}`,
        start,
        ctx.position(),
      );
    }
    return { kind: "odbcCall", name, args, span: ctx.spanFrom(start) };
  };

  // --- CONTAINS and FREETEXT ---

  /** A column of CONTAINS or FREETEXT: a dotted name (empty parts too) or a `$` pseudocolumn. */
  const fulltextColumn = (ctx: Ctx): Expr => {
    const start = ctx.position();
    if (ctx.peek()?.type === "dollar") return dollar(ctx, start);
    if (!isNameToken(ctx.peek()) && !isPunc(ctx.peek(), ".")) return expected(ctx, "a column name");
    const parts = dottedParts(ctx);
    if (isPunc(ctx.peek(), ".") && ctx.peekAhead(1)?.type === "dollar") {
      ctx.next();
      return dollar(ctx, start, parts);
    }
    return { kind: "name", parts, span: ctx.spanFrom(start) };
  };

  /** `q.*` at the cursor, or null with nothing read. */
  const fulltextStar = (ctx: Ctx): { star: string[] } | null => {
    if (isOp(ctx.peek(), "*")) {
      ctx.next();
      return { star: [] };
    }
    let i = isNameToken(ctx.peekAhead(0)) ? 1 : 0;
    for (;;) {
      if (!isPunc(ctx.peekAhead(i), ".")) return null;
      if (isOp(ctx.peekAhead(i + 1), "*")) break;
      i++;
      if (isNameToken(ctx.peekAhead(i))) i++;
    }
    const star = dottedParts(ctx);
    ctx.next();
    ctx.next();
    return { star };
  };

  /** A search string's or language term's variable: a lone `@v` (no operator after it, no `@@` function). */
  const variableOnly = (ctx: Ctx): Expr | null => (ctx.peek()?.type === "variable" ? primary(ctx) : null);

  /** CONTAINS or FREETEXT, the cursor on its name. */
  const fulltextExpr = (ctx: Ctx, start: Pos): Expr => {
    const predicate = ctx.next()!.value as "contains" | "freetext";
    ctx.next();
    let columns: FulltextColumns;
    if (isPunc(ctx.peek(), "(")) {
      ctx.next();
      const star = fulltextStar(ctx);
      if (star !== null) columns = star;
      else {
        const list = [fulltextColumn(ctx)];
        while (eatPunc(ctx, ",")) list.push(fulltextColumn(ctx));
        columns = { list };
      }
      expectPunc(ctx, ")");
    } else if (isWord(ctx.peek(), "property") && isPunc(ctx.peekAhead(1), "(")) {
      ctx.next();
      ctx.next();
      const column = fulltextColumn(ctx);
      if (column.kind !== "name") return refuse("Expected a column name", column.span);
      expectPunc(ctx, ",");
      const tok = ctx.peek();
      if (tok?.type !== "string" && tok?.type !== "nstring") return expected(ctx, "a property name string");
      const property = primary(ctx);
      expectPunc(ctx, ")");
      columns = { property, column: column.parts };
    } else {
      columns = fulltextStar(ctx) ?? { list: [fulltextColumn(ctx)] };
    }
    expectPunc(ctx, ",");
    const tok = ctx.peek();
    const search =
      tok?.type === "string" || tok?.type === "nstring"
        ? primary(ctx)
        : (variableOnly(ctx) ?? expected(ctx, "a search string or a variable"));
    let language: Expr | undefined;
    if (eatPunc(ctx, ",")) {
      expectWord(ctx, "language");
      const term = ctx.peek();
      const literal =
        term?.type === "string" ||
        term?.type === "nstring" ||
        term?.type === "binary" ||
        (term?.type === "number" && /^\d+$/.test(term.value));
      language = literal ? primary(ctx) : (variableOnly(ctx) ?? expected(ctx, "a language number, string or variable"));
    }
    expectPunc(ctx, ")");
    return {
      kind: "fulltext",
      predicate,
      columns,
      search,
      ...(language !== undefined && { language }),
      span: ctx.spanFrom(start),
    };
  };

  // --- the SELECT list ---

  /** Whether a token can be an alias written bare or after AS: a name, never a statement's first word. */
  const isAliasToken = (tok: Tok | null): boolean =>
    isNameToken(tok) && !(tok!.type === "ident" && STATEMENT_START.has(tok!.value));

  /** Whether `window name AS (` starts at the cursor: the WINDOW clause, not an alias spelled window. */
  const windowClauseAhead = (ctx: Ctx): boolean =>
    isWord(ctx.peek(), "window") &&
    isNameToken(ctx.peekAhead(1)) &&
    isWord(ctx.peekAhead(2), "as") &&
    isPunc(ctx.peekAhead(3), "(");

  /**
   * One select item; `assign` allows `@v = expr` (a statement's own SELECT
   * only: 102 in a subquery). `output`: an OUTPUT item (T7), which takes no
   * assignment, no `alias = expr` and no bare `*` (102 on the servers).
   */
  const selectItem = (ctx: Ctx, assign = true, output = false): SelectItem => {
    const start = ctx.position();
    const tok = ctx.peek();
    // `@v = expr`, `@v += expr`, …
    if (tok?.type === "variable" && isOp(ctx.peekAhead(1), ...ASSIGN_OPS)) {
      if (output) return ctx.croak("An OUTPUT item can't assign to variables");
      if (!assign) return ctx.croak("A subquery's SELECT can't assign to variables");
      ctx.next();
      const op = ctx.next()!.value as AssignOp;
      const expr = expression(ctx);
      return { kind: "assign", variable: tok.value, op, expr, span: ctx.spanFrom(start) };
    }
    // `*`
    if (isOp(tok, "*")) {
      if (output) return ctx.croak("An OUTPUT item's star is qualified: inserted.*, deleted.* or a table's");
      ctx.next();
      return { kind: "star", qualifier: [], span: ctx.spanFrom(start) };
    }
    // `alias = expr`: a one-token alias, then `=`.
    if (
      !output &&
      tok !== null &&
      (isAliasToken(tok) || tok.type === "string" || tok.type === "nstring") &&
      isOp(ctx.peekAhead(1), "=")
    ) {
      ctx.next();
      ctx.next();
      const expr = expression(ctx);
      return {
        kind: "expr",
        expr,
        alias: nameText(tok),
        aliasForm: "equals",
        ...(tok.type !== "ident" && tok.type !== "qident" && { aliasString: true as const }),
        ...(tok.type === "nstring" && { aliasNational: true as const }),
        span: ctx.spanFrom(start),
      };
    }
    // `qualifier.*`
    if (isNameToken(tok) || isPunc(tok, ".")) {
      const star = qualifiedStar(ctx, start);
      if (star !== null) return star;
    }
    const expr = expression(ctx);
    const as = eatWord(ctx, "as");
    const alias = ctx.peek();
    if (
      alias !== null &&
      (isAliasToken(alias) || alias.type === "string" || alias.type === "nstring") &&
      (as || !windowClauseAhead(ctx))
    ) {
      ctx.next();
      return {
        kind: "expr",
        expr,
        alias: nameText(alias),
        aliasForm: as ? "as" : "bare",
        ...(alias.type !== "ident" && alias.type !== "qident" && { aliasString: true as const }),
        ...(alias.type === "nstring" && { aliasNational: true as const }),
        span: ctx.spanFrom(start),
      };
    }
    if (as) return expected(ctx, "an alias");
    return { kind: "expr", expr, span: ctx.spanFrom(start) };
  };

  /** `a.b.*`, read only when the dotted name ends in `.*`; null (nothing consumed) otherwise. */
  const qualifiedStar = (ctx: Ctx, start: Pos): SelectItem | null => {
    // Look ahead over [name] ( . [name] )* . *
    let i = isNameToken(ctx.peekAhead(0)) ? 1 : 0;
    for (;;) {
      if (!isPunc(ctx.peekAhead(i), ".")) return null;
      if (isOp(ctx.peekAhead(i + 1), "*")) break;
      i++;
      if (isNameToken(ctx.peekAhead(i))) i++;
    }
    const qualifier = dottedParts(ctx);
    ctx.next();
    ctx.next();
    if (qualifier.length > 3) {
      // Error 117 on the servers (a check, made here).
      ctx.croak("A star's qualifier has at most 3 parts", start, ctx.position());
    }
    return { kind: "star", qualifier, span: ctx.spanFrom(start) };
  };

  // --- queries and views (select.ts) ---

  const queries: QueryRules = queryRules({
    expression,
    condition,
    orderBy,
    windowSpec: (ctx) => windowBody(ctx, false, ctx.position(), true),
    selectItem,
    dataType,
    // As tables.ts: a scalar that stops before AND (FOR SYSTEM_TIME BETWEEN … AND …).
    scalar: (ctx) => scalarOnly(scalar(ctx)),
  });

  /** Whether CREATE [OR ALTER] VIEW or ALTER VIEW starts at the cursor. */
  const viewAhead = (ctx: Ctx): boolean =>
    (isWord(ctx.peek(), "create", "alter") && isWord(ctx.peekAhead(1), "view")) ||
    (isWord(ctx.peek(), "create") &&
      isWord(ctx.peekAhead(1), "or") &&
      isWord(ctx.peekAhead(2), "alter") &&
      isWord(ctx.peekAhead(3), "view"));

  /** Whether CREATE SCHEMA starts at the cursor. */
  const schemaAhead = (ctx: Ctx): boolean => isWord(ctx.peek(), "create") && isWord(ctx.peekAhead(1), "schema");

  // --- table statements (tables.ts) ---

  const objects = objectRules({ dataType, view: (ctx) => queries.view(ctx) });

  const dml = dmlRules({
    expression,
    condition,
    scalar: (ctx) => scalarOnly(scalar(ctx)),
    outputItem: (ctx) => selectItem(ctx, false, true),
    exec: (ctx) => procedural.exec(ctx, true),
    queries,
  });

  const tables = tableRules({
    // The scalar layers without `expression`'s trailing check: a DEFAULT stops before NOT NULL.
    scalar: (ctx) => scalarOnly(scalar(ctx)),
    condition,
    dataType,
  });
  const modules = moduleRules({
    dataType,
    tableName: (ctx) => tables.tableName(ctx),
    tableTypeItems: (ctx) => tables.tableTypeItems(ctx),
    bodyList: (ctx) => bodyList(ctx),
    nestedList: (ctx) => nestedList(ctx),
    viewQuery: (ctx) => queries.viewQuery(ctx),
  });
  const procedural = proceduralRules({
    expression,
    condition,
    dataType,
    tableTypeItems: (ctx) => tables.tableTypeItems(ctx),
    nestedStatement: (ctx) => statementAt(ctx, inBody(ctx) ? "body" : "nested"),
    nestedList: (ctx, empty) => nestedList(ctx, empty),
    query: (ctx) => queries.statementQuery(ctx),
  });

  // --- rules and roots ---

  const exprRule = makeRule<Expr, SqlserverTokenType>({
    parse: expression,
    first: () => [],
    expected: () => "an expression",
  });
  const condRule = makeRule<Expr, SqlserverTokenType>({
    parse: condition,
    first: () => [],
    expected: () => "a condition",
  });
  /**
   * One statement, at a statement's start. `nested`: inside IF or BEGIN…END,
   * where a view or module is 156 on the servers, a syntax error after which
   * they read what follows as statements (a SET in the would-be body switches,
   * probed on both): so `diagnose` recovers here as after any syntax error.
   * `body`: in a module's body (T9), where they are 156 too.
   */
  const statementAt = (ctx: Ctx, where: "top" | "nested" | "body"): Stmt => {
    const nested = where !== "top";
    const inside = where === "body" ? "a module's body" : "IF or BEGIN…END";
    const tok = ctx.peek();
    if (isWord(tok, "with")) {
      // A WITH before a query or a DML statement: read once, then handed to whichever follows.
      const start = ctx.position();
      const pre = { ...queries.readWith(ctx), start };
      const next = ctx.peek();
      if (isWord(next, "insert")) return dml.insert(ctx, pre);
      if (isWord(next, "update")) return dml.update(ctx, pre);
      if (isWord(next, "delete")) return dml.delete(ctx, pre);
      if (isWord(next, "merge")) return dml.merge(ctx, pre);
      return queries.statementQuery(ctx, pre);
    }
    if (isWord(tok, "select") || isPunc(tok, "(")) return queries.statementQuery(ctx);
    const module = moduleAhead(ctx);
    if (nested && schemaAhead(ctx)) {
      // 156 on the servers: CREATE SCHEMA is a batch's only statement, never inside IF or BEGIN…END.
      const at = tok!.position;
      return ctx.croak(`CREATE SCHEMA can't stand inside ${inside}`, at.start, at.end);
    }
    if (nested && (module !== undefined || viewAhead(ctx))) {
      // Its head words are read first, so recovery resumes after them, where the servers read on.
      const at = tok!.position;
      const words = isWord(ctx.peekAhead(1), "or") ? 4 : 2;
      for (let i = 0; i < words; i++) ctx.next();
      return ctx.croak(
        `CREATE ${module === undefined ? "VIEW" : module.toUpperCase()} can't stand inside ${inside}`,
        at.start,
        at.end,
      );
    }
    if (module !== undefined) return modules.module(ctx);
    if (viewAhead(ctx)) return queries.view(ctx);
    if (isWord(tok, "create", "alter") && objects.owns(ctx)) return objects.createOrAlter(ctx, tables);
    if (isWord(tok, "grant", "deny", "revoke")) return objects.permission(ctx);
    if (isWord(tok, "create")) return tables.create(ctx);
    if (isWord(tok, "alter")) return tables.alter(ctx);
    if (isWord(tok, "drop")) return objects.drop(ctx, tables);
    if (isWord(tok, "set")) return procedural.set(ctx);
    if (isWord(tok, "use")) return procedural.use(ctx);
    if (isWord(tok, "if")) return procedural.if(ctx);
    if (isWord(tok, "begin")) return procedural.block(ctx);
    if (isWord(tok, "declare")) return procedural.declare(ctx);
    if (isWord(tok, "exec", "execute") && isWord(ctx.peekAhead(1), "as")) return procedural.context(ctx);
    if (isWord(tok, "revert")) return procedural.context(ctx);
    if (isWord(tok, "exec", "execute")) return procedural.exec(ctx);
    if (isWord(tok, "open", "close", "deallocate", "fetch")) return procedural.cursor(ctx);
    if (isWord(tok, "print")) return procedural.print(ctx);
    if (isWord(tok, "while")) return procedural.while(ctx);
    if (tok?.type === "label" || isWord(tok, "break", "continue", "goto", "return", "waitfor", "raiserror", "throw")) {
      return procedural.simple(ctx);
    }
    if (isWord(tok, "commit", "rollback", "save")) return procedural.transaction(ctx);
    if (isWord(tok, "enable", "disable") && isWord(ctx.peekAhead(1), "trigger")) return modules.enableTrigger(ctx);
    if (isWord(tok, "insert")) return dml.insert(ctx);
    if (isWord(tok, "update")) return dml.update(ctx);
    if (isWord(tok, "delete")) return dml.delete(ctx);
    if (isWord(tok, "merge")) return dml.merge(ctx);
    if (isWord(tok, "truncate")) return dml.truncate(ctx);
    return expected(ctx, "a statement");
  };
  const statementRule = makeRule<Stmt, SqlserverTokenType>({
    parse: (ctx) => statementAt(ctx, "top"),
    first: () => [
      ...[...STATEMENT_START].map((value) => ({ type: "ident" as const, value })),
      { type: "punc" as const, value: "(" },
    ],
    expected: () => "a statement",
  });

  const lexers = createSqlserverLexer(lexFlags(modes));
  const common = { errorReporting: { propagateLexerErrors: true }, strictDelimited: true } as const;
  const whole = (rule: (ctx: Ctx) => Expr, what: string) =>
    defineGrammar<SqlserverTokenType, Rule<Expr, SqlserverTokenType>>({
      lexer: lexers.parseLexer,
      root: makeRule<Expr, SqlserverTokenType>({
        parse: (ctx) => {
          const value = rule(ctx);
          if (!ctx.eof()) return expected(ctx, `the end of the ${what}`);
          return value;
        },
        first: () => [],
        expected: () => (what === "expression" ? "an expression" : "a condition"),
      }),
      ...common,
    });

  // The one-batch roots read through the script stream too, so a SET
  // QUOTED_IDENTIFIER switches the rest of their text, as on the servers.
  const oneBatch = scriptLexer(lexFlags(modes).quotedIdentifier, true);
  const statement = defineGrammar<SqlserverTokenType, Rule<Stmt, SqlserverTokenType>>({
    lexer: oneBatch,
    root: makeRule<Stmt, SqlserverTokenType>({
      parse: (ctx) => {
        const value = statementRule.parse(ctx);
        eatPunc(ctx, ";");
        if (!ctx.eof()) return expected(ctx, "the end of the statement");
        return value;
      },
      first: () => statementRule.first(),
      expected: () => "a statement",
    }),
    ...common,
  });

  // A statement ends at `;`, at the end of input, or where the next statement's
  // first word stands; anything else after it is an error there. `;` and a
  // statement's first word are the recovery points.
  // WITH starts a statement only before a name (a CTE's): `WITH (…)`, `WITH CHECK` and the
  // like continue the statement before it.
  const startsStatement = (ctx: Ctx): boolean => {
    const tok = ctx.peek();
    if (tok === null) return false;
    if (isWord(tok, "with")) return isNameToken(ctx.peekAhead(1));
    return (tok.type === "ident" && STATEMENT_START.has(tok.value)) || tok.type === "label" || isPunc(tok, "(");
  };
  /**
   * Where the list stands: how many statements it has read, whether the last
   * one ended with `;`, whether it is BEGIN…END's (`nested`), and whether an
   * error was recovered from in it (then a stray END or ELSE is skipped).
   */
  interface ListState {
    count: number;
    semicolon: boolean;
    nested?: boolean;
    /** A module's body (T9): views, modules and schemas are 156 there, END and ELSE are as in a batch. */
    body?: boolean;
    recovered?: boolean;
  }
  /** END and ELSE end a statement inside BEGIN…END (END) or after IF's branch (ELSE), and after a recovered error. */
  const endsHere = (ctx: Ctx, state: ListState): boolean =>
    (state.nested === true || state.recovered === true) && isWord(ctx.peek(), "end", "else");
  const oneOrEmpty = (ctx: Ctx, state: ListState): Stmt | null => {
    if (eatPunc(ctx, ";")) {
      state.semicolon = true;
      return null;
    }
    // After a recovered error, the END or ELSE of a statement recovery cut short: one error, not two.
    if (state.recovered && !state.nested && isWord(ctx.peek(), "end", "else")) {
      ctx.next();
      return null;
    }
    // In a block or a body, a view, schema or module is statementAt's 156, not 111.
    if (state.count > 0 && (state.nested || state.body)) {
      if (isWord(ctx.peek(), "with") && isNameToken(ctx.peekAhead(1)) && !state.semicolon) {
        ctx.croak("The statement before WITH needs a `;`");
      }
    } else if (state.count > 0) {
      // Error 319 on the servers (a check, made here): a statement before WITH ends with `;`.
      if (isWord(ctx.peek(), "with") && isNameToken(ctx.peekAhead(1)) && !state.semicolon) {
        ctx.croak("The statement before WITH needs a `;`");
      }
      // Error 111 on the servers (a check, made here): a view is first in its batch.
      if (viewAhead(ctx)) ctx.croak("CREATE VIEW and ALTER VIEW must be the first statement in their batch");
      // Error 111 on the servers (a check, made here): CREATE SCHEMA is first in its batch.
      if (schemaAhead(ctx)) ctx.croak("CREATE SCHEMA must be the first statement in its batch");
      // The same for a procedure, function or trigger; its body isn't read as statements.
      const module = moduleAhead(ctx);
      if (module !== undefined) {
        const at = ctx.peek()!.position;
        drain(ctx);
        ctx.croak(`CREATE ${module.toUpperCase()} must be the first statement in its batch`, at.start, at.end);
      }
    }
    const value = statementAt(ctx, state.body ? "body" : state.nested ? "nested" : "top");
    state.count++;
    state.semicolon = false;
    if (value.kind === "createView" || value.kind === "alterView" || value.kind === "createSchema") {
      // 156 on the servers: nothing follows a view or a schema in its batch, not even after `;`.
      while (eatPunc(ctx, ";")) state.semicolon = true;
      if (!ctx.eof()) {
        ctx.croak(
          value.kind === "createSchema"
            ? "CREATE SCHEMA must be the only statement in its batch"
            : "CREATE VIEW and ALTER VIEW must be the only statement in their batch",
        );
      }
      return value;
    }
    if (eatPunc(ctx, ";")) state.semicolon = true;
    // Any statement stands right after a label, as after a `;`: THROW and ENABLE / DISABLE TRIGGER too
    // (both servers); what can't start one fails in statementAt.
    else if (value.kind === "label") state.semicolon = true;
    else if (!ctx.eof() && !startsStatement(ctx) && !endsHere(ctx, state)) expected(ctx, '";" or the next statement');
    return value;
  };
  /** BEGIN…END's statements, the cursor after BEGIN: at least one (none if `empty`: a CATCH), up to END (consumed). */
  const nestedList = (ctx: Ctx, empty = false): Stmt[] => {
    const out: Stmt[] = [];
    const state: ListState = { count: 0, semicolon: false, nested: true };
    for (;;) {
      if (isWord(ctx.peek(), "end")) {
        if (out.length === 0 && !empty) return expected(ctx, "a statement");
        ctx.next();
        return out;
      }
      if (ctx.eof()) return expected(ctx, "END");
      const stmt = oneOrEmpty(ctx, state);
      if (stmt !== null) out.push(stmt);
    }
  };
  // core's `repeat` measures progress from the error, so a sync point it stops
  // on without consuming (a statement's first word) would be skipped; this
  // loop measures it from where the statement began.
  const readList = (ctx: Ctx, state: ListState): Stmt[] => {
    const out: Stmt[] = [];
    for (;;) {
      const before = ctx.consumed();
      try {
        // Inside the `try`: peeking can meet a lexer error, which `diagnose` records too.
        if (ctx.eof()) break;
        const stmt = oneOrEmpty(ctx, state);
        if (stmt !== null) out.push(stmt);
      } catch (error) {
        if (!(error instanceof ParseError) || !ctx.recover(error)) throw error;
        state.recovered = true;
        if (ctx.consumed() === before && !ctx.eof()) ctx.next();
      }
    }
    return out;
  };
  /** A procedure's or trigger's body (T9): the batch's list from AS to its end, in body mode (modules.ts). */
  const bodyList = (ctx: Ctx): Stmt[] => readList(ctx, { count: 0, semicolon: false, body: true });
  const list = custom<Stmt[], SqlserverTokenType>((ctx) => readList(ctx, { count: 0, semicolon: false }), {
    expected: "a statement",
    first: [...statementRule.first(), { type: "punc", value: ";" }],
  });
  const sync = [
    { type: "punc" as const, value: ";", consume: true },
    ...[...RECOVERY_START].map((value) => ({ type: "ident" as const, value })),
  ];
  const statements = defineGrammar<SqlserverTokenType, Rule<Stmt[], SqlserverTokenType>>({
    lexer: oneBatch,
    root: list,
    recovery: { sync },
    ...common,
  });

  // Batches: each read as `statements` reads its text, the stream ending each
  // at its GO line (end of input to every rule) until this loop moves it on.
  // A last batch with no GO line and no statement (blanks or comments after the
  // last GO) is no batch. sqlcmd's refusal of a line comes where the batches
  // before it end.
  const scriptRoot = custom<Batch<Stmt>[], SqlserverTokenType>(
    (ctx) => {
      const stream = activeStream();
      const out: Batch<Stmt>[] = [];
      for (;;) {
        const slice = stream.current;
        if (slice !== null) {
          const list_ = list.parse(ctx);
          const go = stream.advance();
          if (go !== null || list_.length > 0) {
            out.push({ kind: "batch", statements: list_, go, span: stream.spanOf(slice) });
          }
        }
        const refused = stream.takeError();
        if (refused !== null) {
          if (!ctx.report(refused)) throw refused;
          break;
        }
        if (stream.current === null) break;
      }
      return out;
    },
    { expected: "a script", first: [] },
  );
  const scriptGrammar = defineGrammar<SqlserverTokenType, Rule<Batch<Stmt>[], SqlserverTokenType>>({
    lexer: scriptLexer(lexFlags(modes).quotedIdentifier, false),
    root: scriptRoot,
    recovery: { sync },
    ...common,
  });
  const script: Grammar<Batch<Stmt>[], SqlserverTokenType> = {
    ...scriptGrammar,
    parse: (text) => withScript(() => withText(text, () => scriptGrammar.parse(text))),
    diagnose: (text) => withScript(() => withDiagnosis(text, () => scriptGrammar.diagnose(text))),
  };

  return {
    expression: whole(expression, "expression"),
    condition: whole(condition, "condition"),
    expr: exprRule,
    cond: condRule,
    statement: textFirst(statement),
    statements: textFirst(statements),
    script,
  };
};
