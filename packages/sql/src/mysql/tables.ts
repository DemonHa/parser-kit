// MySQL's CREATE TABLE and CREATE INDEX, as MySQL 8.4 and 8.0 parse them.
// Internal: public through the `mysql` entries and `ast.ts`'s types.
//
// The rules close over one mode set's expression rules: `buildGrammar` in
// grammar.ts calls `tableRules` with them. The parser checks syntax only: what
// MySQL refuses while building its tree (a default its type doesn't allow, a
// length over the limit, an unknown collation) parses here, and the oracle
// pins it as `invalid`.
//
// The tree folds what MySQL treats as one spelling and keeps what it tells
// apart:
// - a type name is written as the server's lexer reads it (`int4` is `int`,
//   `character` is `char`; `numeric`, `real`, `bool` and `serial` stay);
// - keyword-only variants of a clause fold to one node (`KEY` / `INDEX`,
//   `CHARSET` / `CHARACTER SET`, `AS` / `GENERATED ALWAYS AS`, `=` and commas
//   between options, the four NOW spellings);
// - what MySQL takes repeated, or in either order, keeps its source order
//   (column attributes, index options, table options, a reference's actions).

import type { Position, Rule, Span } from "@parser-kit/core";
import type { AccountStmt } from "./accounts";
import type { DdlStmt } from "./ddl";
import type { DmlStmt } from "./dml";
import type { Expr } from "./grammar";
import type { MysqlTokenType } from "./lexer";
import { rawName } from "./lexer";
import { type Query, startsQuery, tableBeforeParen as tableBefore } from "./select";
import type { SessionStmt } from "./session";
import {
  type Ctx,
  eatPunc,
  eatWord,
  expected,
  expectPunc,
  expectWord,
  functionTokenAt,
  isCharsetNameToken,
  isNameToken,
  isOp,
  isPunc,
  isWord,
  literalForm,
  readCharsetName,
  readIdentSys,
  readName,
  readPartAfterDot,
  type Tok,
} from "./tokens";

/** `Omit` over each member of a union. */
type Without<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

// The token guards narrow a token to null when they answer false; these don't,
// so a token can be tested against several words in turn.
const word = (tok: Tok | null, ...words: string[]): boolean => isWord(tok, ...words);
const punc = (tok: Tok | null, value: string): boolean => isPunc(tok, value);
const op = (tok: Tok | null, ...ops: string[]): boolean => isOp(tok, ...ops);

// --- the AST ---

export type Stmt = CreateTable | CreateTableLike | CreateIndex | Query | DmlStmt | SessionStmt | DdlStmt | AccountStmt;
export type StmtKind = Stmt["kind"];

/** `CREATE [TEMPORARY] TABLE [IF NOT EXISTS] name [(items)] [options] [partitioning]`. */
export interface CreateTable {
  kind: "createTable";
  temporary: boolean;
  ifNotExists: boolean;
  name: string[];
  /** Null when the statement has no element list (`CREATE TABLE t ENGINE=…`). */
  items: TableItem[] | null;
  options: TableOption[];
  partition?: Partitioning;
  /**
   * `[IGNORE|REPLACE] [AS] query` after the rest. `as` when AS was written; a query written in
   * parentheses without AS (`CREATE TABLE t (SELECT 1)`) has a parenthesised body.
   */
  select?: { mode?: "ignore" | "replace"; as?: true; query: Query };
  span: Span;
}

/** `CREATE TABLE t LIKE u`, or `CREATE TABLE t (LIKE u)`: the same statement. */
export interface CreateTableLike {
  kind: "createTableLike";
  temporary: boolean;
  ifNotExists: boolean;
  name: string[];
  like: string[];
  span: Span;
}

/** `CREATE [UNIQUE | FULLTEXT | SPATIAL] INDEX name [USING t] ON table (parts) [options] [ALGORITHM …] [LOCK …]`. */
export interface CreateIndex {
  kind: "createIndex";
  type: "unique" | "fulltext" | "spatial" | null;
  name: string;
  using?: IndexType;
  table: string[];
  parts: KeyPart[];
  options: IndexOption[];
  /**
   * ALGORITHM and LOCK, each at most once, in the order written: DEFAULT or a name (MySQL's ident). A
   * plain word's value is lower case; `quoted` keeps a backticked one as written.
   */
  tail: { kind: "algorithm" | "lock"; value: string; quoted?: true; span: Span }[];
  span: Span;
}

export type TableItem = ColumnDef | TableKey;

export interface ColumnDef {
  kind: "column";
  name: string;
  dataType: DataType;
  /** `[COLLATE c] [GENERATED ALWAYS] AS (expr) [VIRTUAL | STORED]`; `collate` is one written before AS. */
  generated?: { collate?: string; expr: Expr; storage?: "virtual" | "stored" };
  attributes: ColumnAttribute[];
  /** `REFERENCES …`, which MySQL takes last and once (and ignores: it makes no foreign key). */
  references?: References;
  span: Span;
}

export interface DataType {
  kind: "dataType";
  /** The type's words, lower case, each as the server's lexer reads it: `int`, `double precision`, `national char`. */
  name: string;
  /** Length, precision or `[m, d]`, as written. */
  args?: string[];
  /** UNSIGNED and ZEROFILL in source order, repeats kept; SIGNED changes nothing and is dropped. */
  numberOptions?: ("unsigned" | "zerofill")[];
  /** ENUM and SET values: strings, or hex and bit strings. */
  values?: Expr[];
  /** `CHARACTER SET cs`, `CHARSET cs` or `CHAR SET cs`, as written. */
  charset?: string;
  /** `ASCII`, `UNICODE` or `BYTE`, MySQL's character-set shorthands, as written. */
  charsetShorthand?: "ascii" | "unicode" | "byte";
  /** The BINARY string option; `binaryFirst` when written before the character set or shorthand. */
  binary?: true;
  binaryFirst?: true;
  span: Span;
}

/** CURRENT_TIMESTAMP, NOW(), LOCALTIME and LOCALTIMESTAMP: one spelling, keeping `()` and the precision. */
export interface Now {
  kind: "now";
  parens?: true;
  fsp?: string;
  span: Span;
}

/** A column's DEFAULT: a (signed) literal, a NOW form, or `(expr)`. */
export type DefaultValue = Expr | Now | { kind: "exprDefault"; expr: Expr; span: Span };

export type ColumnAttribute = (
  | { kind: "null" }
  | { kind: "notNull" }
  | { kind: "notSecondary" }
  | { kind: "default"; value: DefaultValue }
  | { kind: "onUpdate"; now: Now }
  | { kind: "autoIncrement" }
  | { kind: "serialDefaultValue" }
  /** `PRIMARY KEY`, or `KEY` alone, which means the same. */
  | { kind: "primaryKey" }
  /** `UNIQUE` or `UNIQUE KEY`. */
  | { kind: "unique" }
  | { kind: "comment"; text: string }
  | { kind: "collate"; collation: string }
  | { kind: "columnFormat"; format: "fixed" | "dynamic" | "default" }
  | { kind: "storage"; storage: "disk" | "memory" | "default" }
  | { kind: "srid"; srid: string }
  | { kind: "visible" }
  | { kind: "invisible" }
  | { kind: "engineAttribute"; value: string }
  | { kind: "secondaryEngineAttribute"; value: string }
  /**
   * `[CONSTRAINT [name]] CHECK (expr)`, then any `[NOT] ENFORCED` that follow
   * it, in order (MySQL takes repeats; the last wins). `constraint` is null for
   * a bare CONSTRAINT and absent when not written.
   */
  | {
      kind: "check";
      constraint?: string | null;
      expr: Expr;
      enforcement?: ("enforced" | "not enforced")[];
    }
) & { span: Span };

export type IndexType = "btree" | "rtree" | "hash";

export type TableKey =
  | ({ kind: "primaryKey"; constraint?: string | null } & IndexBody)
  | ({ kind: "unique"; constraint?: string | null } & IndexBody)
  | ({ kind: "index" } & IndexBody)
  | ({ kind: "fulltext" } & Omit<IndexBody, "using">)
  | ({ kind: "spatial" } & Omit<IndexBody, "using">)
  | {
      kind: "foreignKey";
      constraint?: string | null;
      name?: string;
      parts: KeyPart[];
      references: References;
      span: Span;
    }
  | { kind: "check"; constraint?: string | null; expr: Expr; enforced?: boolean; span: Span };

/** An index's name, the type written before its parts, its parts and its options. */
interface IndexBody {
  name?: string;
  /** `USING t` (or `TYPE t`) before the parts; one after them is an option. */
  using?: IndexType;
  parts: KeyPart[];
  options: IndexOption[];
  span: Span;
}

/** A column, with a prefix length and an order, or `(expr)` with an order. */
export type KeyPart =
  | { column: string; length?: string; dir?: "asc" | "desc"; span: Span }
  | { expr: Expr; dir?: "asc" | "desc"; span: Span };

export type IndexOption = (
  | { kind: "using"; type: IndexType }
  | { kind: "keyBlockSize"; value: string }
  | { kind: "comment"; text: string }
  | { kind: "visible" }
  | { kind: "invisible" }
  | { kind: "withParser"; parser: string }
  | { kind: "engineAttribute"; value: string }
  | { kind: "secondaryEngineAttribute"; value: string }
) & { span: Span };

export type RefAction = "restrict" | "cascade" | "set null" | "set default" | "no action";

export interface References {
  table: string[];
  /** Null when no column list is written (`REFERENCES u`). */
  columns: string[] | null;
  match?: "full" | "partial" | "simple";
  /** ON DELETE and ON UPDATE, each at most once, in the order written. */
  actions: { on: "delete" | "update"; action: RefAction }[];
  span: Span;
}

/** A table or partition option: `=` and the separators fold away, so `name` is the option and `value` its value. */
export interface TableOption {
  /** Lower case, one spelling per option: `charset` for CHARACTER SET / CHARSET / CHAR SET, `checksum` for TABLE_CHECKSUM. */
  name: string;
  value: OptionValue;
  span: Span;
}

export type OptionValue =
  /** A word, as written: an engine, a row format, a size (`4M`). */
  | { type: "name"; text: string }
  | { type: "string"; text: string }
  | { type: "number"; text: string }
  | { type: "default" }
  | { type: "null" }
  /** UNION's table list. */
  | { type: "tables"; tables: string[][] }
  /** START TRANSACTION, which takes no value. */
  | { type: "none" };

export interface Partitioning {
  by: "hash" | "key" | "range" | "list";
  linear?: true;
  /** KEY's `ALGORITHM = 1 | 2`. */
  algorithm?: string;
  /** HASH, RANGE and LIST's expression. */
  expr?: Expr;
  /** KEY's columns (maybe none), and RANGE COLUMNS' and LIST COLUMNS'. */
  columns?: string[];
  partitions?: string;
  sub?: Subpartitioning;
  definitions?: PartitionDef[];
  span: Span;
}

export interface Subpartitioning {
  by: "hash" | "key";
  linear?: true;
  algorithm?: string;
  expr?: Expr;
  columns?: string[];
  partitions?: string;
  span: Span;
}

/** A RANGE bound's MAXVALUE. */
export type PartitionValue = Expr | { kind: "maxvalue"; span: Span };

/** A row of VALUES IN: `(1, 2)` for LIST COLUMNS over several columns (and, outside LIST, any row). */
export interface ValuesRow {
  kind: "valuesRow";
  items: PartitionValue[];
  span: Span;
}

export interface PartitionDef {
  name: string;
  /** `VALUES LESS THAN (…)` or `VALUES LESS THAN MAXVALUE`, or `VALUES IN (…)`. */
  values?: { lessThan: PartitionValue[] | "maxvalue" } | { in: (PartitionValue | ValuesRow)[] };
  options: TableOption[];
  /** `string`: the name was written as a string (`SUBPARTITION 's0'`), which MySQL takes. */
  subpartitions?: { name: string; string?: true; options: TableOption[]; span: Span }[];
  span: Span;
}

/**
 * What MySQL checks as it builds the partition definitions, in order, stopping at the first refusal:
 * one it reports as a syntax error the parser refuses too, and once a later check (another errno: 1480,
 * 1564, 1653, 1657) has refused one (`done`), the rest go unchecked, so the parser takes them.
 */
interface DefChecks {
  /**
   * The partitioning type. Unknown in ALTER TABLE's ADD and REORGANIZE PARTITION, where the first
   * definition's VALUES form fixes it for the rest (LESS THAN is RANGE, IN is LIST, none is HASH), as
   * both servers check it then (`fromFirst`).
   */
  by: Partitioning["by"] | undefined;
  /** Set when `by` came from the first definition, not from PARTITION BY (ALTER TABLE). */
  fromFirst?: true;
  /** The COLUMNS list's length, for RANGE COLUMNS and LIST COLUMNS. */
  columns: number | undefined;
  /** SUBPARTITIONS n's value as MySQL keeps it (32 bits), if written. */
  subpartitions: bigint | undefined;
  /** The first definition's subpartition count (0 without a list), which the others must match. */
  firstSubpartitions?: number;
  done: boolean;
}

/**
 * The functions MySQL allows in partitioning: the manual's list ("Partitioning Limitations Relating to
 * Functions"), with CEIL, FROM_DAYS and PI, which both servers also take.
 */
const PARTITION_FUNCTIONS = new Set([
  "abs",
  "ceil",
  "ceiling",
  "datediff",
  "day",
  "dayofmonth",
  "dayofweek",
  "dayofyear",
  "floor",
  "from_days",
  "hour",
  "microsecond",
  "minute",
  "mod",
  "month",
  "quarter",
  "pi",
  "second",
  "time_to_sec",
  "to_days",
  "to_seconds",
  "unix_timestamp",
  "weekday",
  "year",
  "yearweek",
]);

/**
 * Whether a partition value uses something MySQL doesn't allow in partitioning: a later check refuses
 * it (1564; 1054 or 1109 for a column), which stops the rest. Allowed: literals, unary `+` and `-`,
 * `+ - * DIV % MOD`, EXTRACT and the functions above.
 */
const stopsChecks = (node: Expr): boolean => {
  switch (node.kind) {
    case "number":
    case "string":
    case "hexString":
    case "bitString":
    case "null":
    case "temporal":
      return false;
    case "unary":
      return !(node.op === "-" || node.op === "+") || stopsChecks(node.operand);
    case "binary":
      return !["+", "-", "*", "div", "%", "mod"].includes(node.op) || stopsChecks(node.left) || stopsChecks(node.right);
    case "call":
      return (
        node.name.length > 1 || !PARTITION_FUNCTIONS.has(node.name[0]!.toLowerCase()) || node.args.some(stopsChecks)
      );
    case "extract":
      return stopsChecks(node.from);
    default:
      return true;
  }
};

/** A count as MySQL keeps it: in 32 bits, so 4294967297 is 1 and 4294967296 is 0 (no check). */
const asUint = (value: bigint): bigint => value & 0xffffffffn;

/**
 * Functions MySQL refuses as a syntax error in a partitioning expression or value ("Constant, random or
 * timezone-dependent expressions …"): those that depend on the session, the time, chance or the server.
 * UNIX_TIMESTAMP only without arguments. A stored function is refused too; the parser sees one only when
 * qualified (`db.f()`), as it has no list of MySQL's native functions.
 */
const UNCACHEABLE = new Set([
  "benchmark",
  "connection_id",
  "curdate",
  "current_date",
  "current_time",
  "current_timestamp",
  "current_user",
  "curtime",
  "database",
  "found_rows",
  "get_lock",
  "is_free_lock",
  "is_used_lock",
  "last_insert_id",
  "load_file",
  "localtime",
  "localtimestamp",
  "master_pos_wait",
  "now",
  "ps_current_thread_id",
  "ps_thread_id",
  "rand",
  "random_bytes",
  "release_all_locks",
  "release_lock",
  "row_count",
  "schema",
  "session_user",
  "sleep",
  "source_pos_wait",
  "sysdate",
  "system_user",
  "user",
  "utc_date",
  "utc_time",
  "utc_timestamp",
  "uuid",
  "uuid_short",
  "wait_for_executed_gtid_set",
  "wait_until_sql_thread_after_gtids",
]);

/** The first part of an expression MySQL refuses in partitioning, if any. */
const uncacheable = (node: unknown): { what: string; span: Span } | undefined => {
  if (Array.isArray(node)) {
    for (const item of node) {
      const found = uncacheable(item);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  if (typeof node !== "object" || node === null || !("kind" in node)) return undefined;
  const e = node as Expr;
  switch (e.kind) {
    case "userVar":
    case "sysVar":
      return { what: "A variable", span: e.span };
    case "assign":
      return { what: "An assignment", span: e.span };
    case "call":
      if (e.name.length > 1) return { what: "A stored function", span: e.span };
      if (UNCACHEABLE.has(e.name[0]!.toLowerCase()) || (/^unix_timestamp$/i.test(e.name[0]!) && e.args.length === 0)) {
        return { what: `${e.name[0]!.toUpperCase()}()`, span: e.span };
      }
      break;
    case "niladic":
      if (UNCACHEABLE.has(e.name)) return { what: e.name.toUpperCase(), span: e.span };
      break;
  }
  for (const [key, value] of Object.entries(e)) {
    if (key === "span") continue;
    const found = uncacheable(value);
    if (found !== undefined) return found;
  }
  return undefined;
};

// --- the rules ---

/** The expression rules a mode set's statement rules are built on. */
export interface TableBase {
  /** A whole expression. */
  expr: Rule<Expr, MysqlTokenType>;
  /** MySQL's `bit_expr`: no comparisons, predicates or logic (partition expressions and values). */
  bitExpr: Rule<Expr, MysqlTokenType>;
  /** A literal at the cursor (a number, string, hex or bit string, TRUE, FALSE, NULL, a typed literal), or null. */
  literal: (ctx: Ctx) => Expr | null;
  /** Whether `(` after this name makes a stored-function call (a space without IGNORE_SPACE, or a comment). */
  spacedCall: (name: Tok, next: Tok | null) => boolean;
  /** Whether a name token followed by `(` is MySQL's function token (`functionTokenAt`). */
  functionSymbol: (name: Tok, next: Tok | null) => boolean;
  /** HIGH_NOT_PRECEDENCE: its NOT is no NOT for the enforcement clause, so `NOT ENFORCED` is a syntax error. */
  highNot: boolean;
  /** A query, without the query-level INTO (CREATE TABLE … AS). */
  query: Rule<Query, MysqlTokenType>;
}

export interface TableRules {
  /** CREATE TABLE or CREATE INDEX, the cursor after CREATE (`start` on it). */
  create: (ctx: Ctx, start: ReturnType<Ctx["position"]>) => Stmt;
  /**
   * A column definition (`name type attributes [REFERENCES …]`). `follow` says what may come after
   * it (CREATE TABLE's `,` or `)` by default); `references: false` refuses REFERENCES (ALTER TABLE's
   * CHANGE and MODIFY, whose `field_def` has none).
   */
  readColumn: (ctx: Ctx, options?: ColumnOptions) => ColumnDef;
  /** A key, index or constraint (CREATE TABLE's table-level ones), the cursor on its first word. */
  readKey: (ctx: Ctx) => TableKey;
  /** A column or a key, as CREATE TABLE's element list reads them. */
  readTableItem: (ctx: Ctx) => TableItem;
  /** Whether the cursor is on a word that starts a key (KEY, INDEX, PRIMARY, CONSTRAINT, …). */
  startsKey: (ctx: Ctx) => boolean;
  /** One table option at the cursor, or null. */
  readTableOption: (ctx: Ctx) => TableOption | null;
  /** `PARTITION BY …`, the cursor on PARTITION. */
  readPartitioning: (ctx: Ctx) => Partitioning;
  /**
   * `(PARTITION …, …)`, the cursor on `(`, with the partitioning type unknown (ALTER TABLE's ADD and
   * REORGANIZE PARTITION): the first definition fixes it for the rest.
   */
  readPartitionDefs: (ctx: Ctx) => PartitionDef[];
  /** A column's default where ALTER TABLE takes one: a signed literal, NULL or `(expr)`. */
  readAlterDefault: (ctx: Ctx) => DefaultValue;
}

/** How `readColumn` ends a column definition. */
export interface ColumnOptions {
  /** Whether the token at the cursor may follow the definition (CREATE TABLE: `,` or `)`). */
  follow?: (ctx: Ctx) => boolean;
  /** Whether REFERENCES may end it (default true). */
  references?: boolean;
  /** What to name in the error when nothing allowed follows (CREATE TABLE: `"," or ")"`). */
  followWhat?: string;
}

/** A decimal number token: a field length (`1.5` yes, `1e2` and `0x10` no). */
const DECIMAL = /^(\d+\.?\d*|\.\d+)$/;
const WHOLE = /^\d+$/;

const readNumberLike = (ctx: Ctx, pattern: RegExp, what: string): string => {
  const tok = ctx.peek();
  if (tok?.type !== "number" || !pattern.test(tok.value)) return expected(ctx, what);
  return ctx.next()!.value;
};
const readWhole = (ctx: Ctx): string => readNumberLike(ctx, WHOLE, "a whole number");
const readLength = (ctx: Ctx): string => readNumberLike(ctx, DECIMAL, "a length");

/**
 * MySQL's number rules for option values: `ulong` (ulong_num) takes any number token and a hex
 * number (`0x10`, `X'10'`); `ulonglong` (ulonglong_num) any number token but no hex; `real`
 * (real_ulong_num, real_ulonglong_num) a whole number under 2^64 or a hex number.
 */
export type NumberRule = "ulong" | "ulonglong" | "real";
const MAX_ULONGLONG = 2n ** 64n - 1n;

/**
 * A number by one of MySQL's rules: its text as written (a hex number as `0x…` or `X'…'`), and its
 * value as MySQL takes it for a range check: the digits before any `.` or exponent (`1.9` is 1,
 * `1e9` is 1, `.5` is 0).
 */
export const readOptionNumber = (ctx: Ctx, rule: NumberRule): { text: string; value: bigint } => {
  const tok = ctx.peek();
  if (tok?.type === "hexstring" && rule !== "ulonglong") {
    ctx.next();
    const text = literalForm(tok) === "prefixed" ? `0x${tok.value}` : `X'${tok.value}'`;
    return { text, value: tok.value === "" ? 0n : BigInt(`0x${tok.value}`) };
  }
  if (tok?.type !== "number") return expected(ctx, rule === "real" ? "a whole number" : "a number");
  if (rule === "real" && (!WHOLE.test(tok.value) || BigInt(tok.value) > MAX_ULONGLONG)) {
    return expected(ctx, "a whole number");
  }
  ctx.next();
  return { text: tok.value, value: BigInt(/^\d*/.exec(tok.value)![0] || "0") };
};

/** One plain string token (MySQL's TEXT_STRING_sys): no N prefix, no introducer, no join. */
const readPlainString = (ctx: Ctx, what = "a string"): string => {
  const tok = ctx.peek();
  if (tok?.type !== "string") return expected(ctx, what);
  return ctx.next()!.value;
};

/** A table name: one or two parts. */
export const readTableName = (ctx: Ctx, what = "a table name"): string[] => {
  const parts = [readName(ctx, what)];
  if (eatPunc(ctx, ".")) parts.push(readPartAfterDot(ctx));
  return parts;
};

/** `(a, b, …)`, at least one name. */
export const readNameList = (ctx: Ctx, what = "a column name"): string[] => {
  expectPunc(ctx, "(");
  const names = [readName(ctx, what)];
  while (eatPunc(ctx, ",")) names.push(readName(ctx, what));
  if (!isPunc(ctx.peek(), ")")) return expected(ctx, '"," or ")"');
  ctx.next();
  return names;
};

export const eatEquals = (ctx: Ctx): void => {
  if (isOp(ctx.peek(), "=")) ctx.next();
};

/** A word from a fixed list, lower case. */
export const readChoice = <T extends string>(ctx: Ctx, choices: readonly T[], what: string): T => {
  const tok = ctx.peek();
  if (tok?.type !== "ident" || !(choices as readonly string[]).includes(tok.value)) return expected(ctx, what);
  ctx.next();
  return tok.value as T;
};

const INDEX_TYPES: readonly IndexType[] = ["btree", "rtree", "hash"];
const readIndexType = (ctx: Ctx): IndexType => readChoice(ctx, INDEX_TYPES, "BTREE, RTREE or HASH");

// --- data types ---

/** How a type reads its arguments and options. */
type TypeShape =
  /** Integers and YEAR: `(width)` and the number options. */
  | "integer"
  | "bit"
  /** DECIMAL, NUMERIC, FIXED: `(p)` or `(p, s)`, whole, and the number options. */
  | "decimal"
  /** FLOAT: `(p)` (a length) or `(m, d)`, and the number options. */
  | "float"
  /** DOUBLE, DOUBLE PRECISION, REAL: `(m, d)` only, and the number options. */
  | "double"
  /** TIME, DATETIME, TIMESTAMP: `(fsp)`. */
  | "fsp"
  /** No arguments, no options. */
  | "plain"
  /** CHAR, TEXT, BINARY…: `(n)` optional or required, and (for the character types) the string options. */
  | "string"
  | "enum";

interface TypeInfo {
  shape: TypeShape;
  /** For "string": whether `(n)` must be written, may be, or can't be. */
  length?: "required" | "optional" | "none";
  /** For "string": which string options it takes. */
  options?: "charset" | "binary" | "none";
}

const T = (shape: TypeShape, length?: TypeInfo["length"], options?: TypeInfo["options"]): TypeInfo => ({
  shape,
  ...(length !== undefined && { length }),
  ...(options !== undefined && { options }),
});

/** Type words, by the name the server's lexer gives them. */
const TYPE_WORDS: Readonly<Record<string, string>> = {
  int1: "tinyint",
  int2: "smallint",
  int3: "mediumint",
  middleint: "mediumint",
  integer: "int",
  int4: "int",
  int8: "bigint",
  dec: "decimal",
  float4: "float",
  float8: "double",
  character: "char",
  varcharacter: "varchar",
  geomcollection: "geometrycollection",
};

/** One-word types, by their folded name. */
const TYPES: Readonly<Record<string, TypeInfo>> = {
  tinyint: T("integer"),
  smallint: T("integer"),
  mediumint: T("integer"),
  int: T("integer"),
  bigint: T("integer"),
  year: T("integer"),
  bit: T("bit"),
  decimal: T("decimal"),
  numeric: T("decimal"),
  fixed: T("decimal"),
  float: T("float"),
  double: T("double"),
  real: T("double"),
  bool: T("plain"),
  boolean: T("plain"),
  serial: T("plain"),
  date: T("plain"),
  time: T("fsp"),
  datetime: T("fsp"),
  timestamp: T("fsp"),
  char: T("string", "optional", "charset"),
  varchar: T("string", "required", "charset"),
  nchar: T("string", "optional", "binary"),
  nvarchar: T("string", "required", "binary"),
  binary: T("string", "optional", "none"),
  varbinary: T("string", "required", "none"),
  tinyblob: T("string", "none", "none"),
  blob: T("string", "optional", "none"),
  mediumblob: T("string", "none", "none"),
  longblob: T("string", "none", "none"),
  tinytext: T("string", "none", "charset"),
  text: T("string", "optional", "charset"),
  mediumtext: T("string", "none", "charset"),
  longtext: T("string", "none", "charset"),
  long: T("string", "none", "charset"),
  enum: T("enum"),
  set: T("enum"),
  json: T("plain"),
  geometry: T("plain"),
  point: T("plain"),
  linestring: T("plain"),
  polygon: T("plain"),
  multipoint: T("plain"),
  multilinestring: T("plain"),
  multipolygon: T("plain"),
  geometrycollection: T("plain"),
};

/** Types of two or three words, by their first word's folded name and the rest. */
const PHRASES: readonly { words: readonly string[]; name: string; info: TypeInfo }[] = [
  { words: ["double", "precision"], name: "double precision", info: T("double") },
  { words: ["char", "varying"], name: "char varying", info: T("string", "required", "charset") },
  { words: ["national", "char", "varying"], name: "national char varying", info: T("string", "required", "binary") },
  { words: ["national", "char"], name: "national char", info: T("string", "optional", "binary") },
  { words: ["national", "varchar"], name: "national varchar", info: T("string", "required", "binary") },
  { words: ["nchar", "varchar"], name: "nchar varchar", info: T("string", "required", "binary") },
  { words: ["nchar", "varying"], name: "nchar varying", info: T("string", "required", "binary") },
  { words: ["long", "varchar"], name: "long varchar", info: T("string", "none", "charset") },
  { words: ["long", "char", "varying"], name: "long char varying", info: T("string", "none", "charset") },
  { words: ["long", "varbinary"], name: "long varbinary", info: T("string", "none", "none") },
];

/** The folded name of a type word at the cursor + `offset`, or null. */
const typeWordAt = (ctx: Ctx, offset: number): string | null => {
  const tok = offset === 0 ? ctx.peek() : ctx.peekAhead(offset);
  if (tok?.type !== "ident") return null;
  return TYPE_WORDS[tok.value] ?? tok.value;
};

export const readDataType = (ctx: Ctx): DataType => {
  const start = ctx.position();
  let name: string | null = null;
  let info: TypeInfo | undefined;
  for (const phrase of PHRASES) {
    if (phrase.words.every((word, i) => typeWordAt(ctx, i) === word)) {
      for (let i = 0; i < phrase.words.length; i++) ctx.next();
      name = phrase.name;
      info = phrase.info;
      break;
    }
  }
  if (name === null) {
    const word = typeWordAt(ctx, 0);
    info = word === null ? undefined : TYPES[word];
    if (info === undefined) return expected(ctx, "a data type");
    ctx.next();
    name = word!;
  }
  const node: Omit<DataType, "span"> = { kind: "dataType", name };
  const type = info!;
  const args = (list: string[]) => {
    node.args = list;
  };
  switch (type.shape) {
    case "integer":
    case "bit":
      if (eatPunc(ctx, "(")) {
        args([readLength(ctx)]);
        expectPunc(ctx, ")");
      }
      break;
    case "decimal":
      if (eatPunc(ctx, "(")) {
        const list = [readWhole(ctx)];
        if (eatPunc(ctx, ",")) list.push(readWhole(ctx));
        args(list);
        expectPunc(ctx, ")");
      }
      break;
    case "float":
      if (eatPunc(ctx, "(")) {
        const first = readLength(ctx);
        if (eatPunc(ctx, ",")) {
          if (!WHOLE.test(first)) return ctx.croak("Expected a whole number", start, ctx.position());
          args([first, readWhole(ctx)]);
        } else {
          args([first]);
        }
        expectPunc(ctx, ")");
      }
      break;
    case "double":
      if (eatPunc(ctx, "(")) {
        const m = readWhole(ctx);
        expectPunc(ctx, ",");
        args([m, readWhole(ctx)]);
        expectPunc(ctx, ")");
      }
      break;
    case "fsp":
      if (eatPunc(ctx, "(")) {
        args([readWhole(ctx)]);
        expectPunc(ctx, ")");
      }
      break;
    case "string":
      if (type.length === "required" || (type.length === "optional" && isPunc(ctx.peek(), "("))) {
        expectPunc(ctx, "(");
        args([readLength(ctx)]);
        expectPunc(ctx, ")");
      }
      break;
    case "enum": {
      expectPunc(ctx, "(");
      const values = [readEnumValue(ctx)];
      while (eatPunc(ctx, ",")) values.push(readEnumValue(ctx));
      if (!isPunc(ctx.peek(), ")")) return expected(ctx, '"," or ")"');
      ctx.next();
      node.values = values;
      break;
    }
    case "plain":
      break;
  }
  if (["integer", "decimal", "float", "double"].includes(type.shape)) readNumberOptions(ctx, node);
  if (type.shape === "enum" || type.options === "charset") readStringOptions(ctx, node);
  else if (type.options === "binary" && eatWord(ctx, "binary")) node.binary = true;
  return { ...node, span: ctx.spanFrom(start) };
};

/** An ENUM or SET value: one string (no join, no prefix), or a hex or bit string. */
const readEnumValue = (ctx: Ctx): Expr => {
  const tok = ctx.peek();
  if (tok?.type === "string") {
    ctx.next();
    return { kind: "string", value: tok.value, span: tok.position };
  }
  if (tok?.type === "hexstring" || tok?.type === "bitstring") {
    ctx.next();
    const quoted = literalForm(tok) === "quoted";
    return tok.type === "hexstring"
      ? { kind: "hexString", value: tok.value, form: quoted ? "x" : "0x", span: tok.position }
      : { kind: "bitString", value: tok.value, form: quoted ? "b" : "0b", span: tok.position };
  }
  return expected(ctx, "a string");
};

/** UNSIGNED, SIGNED and ZEROFILL, any number, any order; SIGNED is dropped. */
const readNumberOptions = (ctx: Ctx, node: Omit<DataType, "span">): void => {
  const list: ("unsigned" | "zerofill")[] = [];
  for (;;) {
    if (eatWord(ctx, "unsigned")) list.push("unsigned");
    else if (eatWord(ctx, "zerofill")) list.push("zerofill");
    else if (!eatWord(ctx, "signed")) break;
  }
  if (list.length > 0) node.numberOptions = list;
};

/** `CHARACTER SET cs`, `CHARSET cs` or `CHAR SET cs` at the cursor. */
const isCharsetClause = (ctx: Ctx): boolean =>
  isWord(ctx.peek(), "charset") || (isWord(ctx.peek(), "character", "char") && isWord(ctx.peekAhead(1), "set"));
const readCharsetClause = (ctx: Ctx): string => {
  if (!eatWord(ctx, "charset")) {
    ctx.next();
    expectWord(ctx, "set");
  }
  return readCharsetName(ctx);
};

/**
 * MySQL's opt_charset_with_opt_binary: one of a character set, ASCII, UNICODE
 * or BYTE, with BINARY before or after it (none with BYTE), or BINARY alone.
 */
const readStringOptions = (ctx: Ctx, node: Omit<DataType, "span">): void => {
  const shorthand = (): boolean => {
    const tok = ctx.peek();
    if (word(tok, "ascii", "unicode")) {
      ctx.next();
      node.charsetShorthand = tok!.value as "ascii" | "unicode";
      return true;
    }
    if (isCharsetClause(ctx)) {
      node.charset = readCharsetClause(ctx);
      return true;
    }
    return false;
  };
  if (eatWord(ctx, "binary")) {
    node.binary = true;
    if (shorthand()) node.binaryFirst = true;
    return;
  }
  if (eatWord(ctx, "byte")) {
    node.charsetShorthand = "byte";
    return;
  }
  if (shorthand() && eatWord(ctx, "binary")) node.binary = true;
};

// --- the rules over one mode set's expressions ---

export const tableRules = (base: TableBase): TableRules => {
  const { expr, bitExpr } = base;
  /** Whether a function token stands at the cursor: no name where `(` follows it (`KEY count(a)`). */
  const functionToken = (ctx: Ctx): boolean => functionTokenAt(ctx, base.functionSymbol);
  /** A table name that `(` may follow: no function token (`select.ts`'s helper). */
  const tableBeforeParen = (ctx: Ctx): string[] => tableBefore(ctx, base.functionSymbol);

  /** `( expr )`. */
  const parenExpr = (ctx: Ctx): Expr => {
    expectPunc(ctx, "(");
    const value = expr.parse(ctx);
    expectPunc(ctx, ")");
    return value;
  };

  // --- defaults ---

  const NOW_WORDS = ["now", "current_timestamp", "localtime", "localtimestamp"];
  const isNow = (ctx: Ctx): boolean => {
    const tok = ctx.peek();
    if (!word(tok, ...NOW_WORDS)) return false;
    // NOW is a function name: it needs its `(`, and a space (or a comment) before it makes a stored function.
    if (tok!.value === "now") return isPunc(ctx.peekAhead(1), "(") && !base.spacedCall(tok!, ctx.peekAhead(1));
    return true;
  };
  const readNow = (ctx: Ctx): Now => {
    const start = ctx.position();
    ctx.next();
    const node: Omit<Now, "span"> = { kind: "now" };
    // NOW's `(` was checked by isNow; the other three take `()` with or without a space.
    if (isPunc(ctx.peek(), "(")) {
      ctx.next();
      node.parens = true;
      if (!isPunc(ctx.peek(), ")")) node.fsp = readWhole(ctx);
      expectPunc(ctx, ")");
    }
    return { ...node, span: ctx.spanFrom(start) };
  };

  const readDefault = (ctx: Ctx): DefaultValue => {
    const start = ctx.position();
    const tok = ctx.peek();
    if (punc(tok, "(")) {
      const value = parenExpr(ctx);
      return { kind: "exprDefault", expr: value, span: ctx.spanFrom(start) };
    }
    if (isNow(ctx)) return readNow(ctx);
    if (op(tok, "+", "-")) {
      ctx.next();
      const number = ctx.peek();
      if (number?.type !== "number") return expected(ctx, "a number");
      ctx.next();
      const operand: Expr = { kind: "number", raw: number.value, span: number.position };
      return { kind: "unary", op: tok!.value as "+" | "-", operand, span: ctx.spanFrom(start) };
    }
    const value = base.literal(ctx);
    if (value === null) return expected(ctx, "a default value");
    return value;
  };

  // --- references ---

  const ACTIONS: readonly { words: readonly string[]; action: RefAction }[] = [
    { words: ["restrict"], action: "restrict" },
    { words: ["cascade"], action: "cascade" },
    { words: ["set", "null"], action: "set null" },
    { words: ["set", "default"], action: "set default" },
    { words: ["no", "action"], action: "no action" },
  ];
  const readReferences = (ctx: Ctx): References => {
    const start = ctx.position();
    expectWord(ctx, "references");
    const table = tableBeforeParen(ctx);
    const columns = isPunc(ctx.peek(), "(") ? readNameList(ctx) : null;
    const node: Omit<References, "span"> = { table, columns, actions: [] };
    if (eatWord(ctx, "match"))
      node.match = readChoice(ctx, ["full", "partial", "simple"] as const, "FULL, PARTIAL or SIMPLE");
    while (isWord(ctx.peek(), "on")) {
      const at = ctx.position();
      ctx.next();
      const on = readChoice(ctx, ["delete", "update"] as const, "DELETE or UPDATE");
      if (node.actions.some((action) => action.on === on)) {
        return ctx.croak(`Only one ON ${on.toUpperCase()} is allowed`, at, ctx.position());
      }
      const found = ACTIONS.find(({ words }) =>
        words.every((word, i) => isWord(i === 0 ? ctx.peek() : ctx.peekAhead(i), word)),
      );
      if (found === undefined) return expected(ctx, "RESTRICT, CASCADE, SET NULL, SET DEFAULT or NO ACTION");
      for (let i = 0; i < found.words.length; i++) ctx.next();
      node.actions.push({ on, action: found.action });
    }
    return { ...node, span: ctx.spanFrom(start) };
  };

  // --- columns ---

  const readCheckBody = (ctx: Ctx): Expr => {
    expectWord(ctx, "check");
    return parenExpr(ctx);
  };
  /** `CONSTRAINT [name]`, the cursor on CONSTRAINT: the name, or null when none is written. */
  const readConstraint = (ctx: Ctx): string | null => {
    expectWord(ctx, "constraint");
    return isNameToken(ctx.peek()) ? readName(ctx) : null;
  };

  /** One column attribute at the cursor, or null when the cursor isn't on one. */
  const readAttribute = (ctx: Ctx, column: { collated: boolean }, previous: ColumnAttribute | undefined) => {
    const start = ctx.position();
    const tok = ctx.peek();
    if (tok?.type !== "ident") return null;
    const done = <A extends Without<ColumnAttribute, "span">>(attribute: A) =>
      ({ ...attribute, span: ctx.spanFrom(start) }) as ColumnAttribute;
    switch (tok.value) {
      case "null":
        ctx.next();
        return done({ kind: "null" });
      case "not": {
        // `[NOT] ENFORCED` belongs to the CHECK just before it (and under HIGH_NOT_PRECEDENCE, NOT ENFORCED is refused).
        if (previous?.kind === "check" && !base.highNot && isWord(ctx.peekAhead(1), "enforced")) return null;
        ctx.next();
        if (eatWord(ctx, "null")) return done({ kind: "notNull" });
        if (eatWord(ctx, "secondary")) return done({ kind: "notSecondary" });
        return expected(ctx, "NULL or SECONDARY");
      }
      case "default":
        ctx.next();
        return done({ kind: "default", value: readDefault(ctx) });
      case "on": {
        ctx.next();
        expectWord(ctx, "update");
        if (!isNow(ctx)) return expected(ctx, "CURRENT_TIMESTAMP, NOW(), LOCALTIME or LOCALTIMESTAMP");
        return done({ kind: "onUpdate", now: readNow(ctx) });
      }
      case "auto_increment":
        ctx.next();
        return done({ kind: "autoIncrement" });
      case "serial":
        ctx.next();
        expectWord(ctx, "default");
        expectWord(ctx, "value");
        return done({ kind: "serialDefaultValue" });
      case "primary":
        ctx.next();
        expectWord(ctx, "key");
        return done({ kind: "primaryKey" });
      case "key":
        ctx.next();
        return done({ kind: "primaryKey" });
      case "unique":
        ctx.next();
        eatWord(ctx, "key");
        return done({ kind: "unique" });
      case "comment":
        ctx.next();
        return done({ kind: "comment", text: readPlainString(ctx) });
      case "collate": {
        if (column.collated) return ctx.croak("Only one COLLATE is allowed for a column");
        ctx.next();
        column.collated = true;
        return done({ kind: "collate", collation: readCharsetName(ctx) });
      }
      case "column_format":
        ctx.next();
        return done({
          kind: "columnFormat",
          format: readChoice(ctx, ["fixed", "dynamic", "default"] as const, "FIXED, DYNAMIC or DEFAULT"),
        });
      case "storage":
        ctx.next();
        return done({
          kind: "storage",
          storage: readChoice(ctx, ["disk", "memory", "default"] as const, "DISK, MEMORY or DEFAULT"),
        });
      case "srid": {
        ctx.next();
        const value = ctx.peek();
        if (value?.type === "number" && WHOLE.test(value.value)) {
          ctx.next();
          return done({ kind: "srid", srid: value.value });
        }
        if (value?.type === "hexstring" && literalForm(value) === "prefixed") {
          ctx.next();
          return done({ kind: "srid", srid: `0x${value.value}` });
        }
        return expected(ctx, "a whole number");
      }
      case "visible":
        ctx.next();
        return done({ kind: "visible" });
      case "invisible":
        ctx.next();
        return done({ kind: "invisible" });
      case "engine_attribute":
      case "secondary_engine_attribute": {
        ctx.next();
        eatEquals(ctx);
        const value = readPlainString(ctx);
        return done({
          kind: tok.value === "engine_attribute" ? "engineAttribute" : "secondaryEngineAttribute",
          value,
        });
      }
      case "constraint": {
        const constraint = readConstraint(ctx);
        const checkExpr = readCheckBody(ctx);
        return done({ kind: "check", constraint, expr: checkExpr });
      }
      case "check":
        return done({ kind: "check", expr: readCheckBody(ctx) });
      case "enforced":
        return null;
      default:
        return null;
    }
  };

  /** `[NOT] ENFORCED` after a column CHECK: any number, in order. */
  const readEnforcement = (ctx: Ctx, check: Extract<ColumnAttribute, { kind: "check" }>): void => {
    for (;;) {
      if (eatWord(ctx, "enforced")) (check.enforcement ??= []).push("enforced");
      else if (!base.highNot && isWord(ctx.peek(), "not") && isWord(ctx.peekAhead(1), "enforced")) {
        ctx.next();
        ctx.next();
        (check.enforcement ??= []).push("not enforced");
      } else return;
    }
  };

  const tableFollow = (ctx: Ctx): boolean => isPunc(ctx.peek(), ",") || isPunc(ctx.peek(), ")");
  const readColumn = (ctx: Ctx, options: ColumnOptions = {}): ColumnDef => {
    const follow = options.follow ?? tableFollow;
    const followWhat = options.followWhat ?? '"," or ")"';
    const start = ctx.position();
    const name = readName(ctx, "a column or a key");
    const dataType = readDataType(ctx);
    const node: Omit<ColumnDef, "span"> = { kind: "column", name, dataType, attributes: [] };
    const column = { collated: false };
    // `[COLLATE c] [GENERATED ALWAYS] AS (expr) [VIRTUAL | STORED]`
    const collateFirst = isWord(ctx.peek(), "collate") && isWord(ctx.peekAhead(2), "generated", "as");
    if (collateFirst || isWord(ctx.peek(), "generated", "as")) {
      const generated: NonNullable<ColumnDef["generated"]> = {} as NonNullable<ColumnDef["generated"]>;
      if (collateFirst) {
        ctx.next();
        generated.collate = readCharsetName(ctx);
        column.collated = true;
      }
      if (eatWord(ctx, "generated")) expectWord(ctx, "always");
      expectWord(ctx, "as");
      generated.expr = parenExpr(ctx);
      if (eatWord(ctx, "virtual")) generated.storage = "virtual";
      else if (eatWord(ctx, "stored")) generated.storage = "stored";
      node.generated = generated;
    }
    for (;;) {
      const attribute = readAttribute(ctx, column, node.attributes.at(-1));
      if (attribute === null) break;
      node.attributes.push(attribute);
      if (attribute.kind === "check") readEnforcement(ctx, attribute);
    }
    if (options.references !== false && isWord(ctx.peek(), "references")) {
      node.references = readReferences(ctx);
      if (!follow(ctx)) return expected(ctx, followWhat);
    } else if (!follow(ctx)) {
      return expected(ctx, `a column attribute or ${followWhat}`);
    }
    return { ...node, span: ctx.spanFrom(start) };
  };

  // --- keys ---

  const readKeyPart = (ctx: Ctx): KeyPart => {
    const start = ctx.position();
    let part: Without<KeyPart, "span">;
    if (isPunc(ctx.peek(), "(")) {
      part = { expr: parenExpr(ctx) };
    } else {
      const what = "a column name or an expression in parentheses";
      const column = functionToken(ctx) ? expected(ctx, what) : readName(ctx, what);
      part = { column };
      if (eatPunc(ctx, "(")) {
        (part as { length?: string }).length = readWhole(ctx);
        expectPunc(ctx, ")");
      }
    }
    if (isWord(ctx.peek(), "asc", "desc")) part.dir = ctx.next()!.value as "asc" | "desc";
    return { ...part, span: ctx.spanFrom(start) } as KeyPart;
  };
  const readKeyParts = (ctx: Ctx): KeyPart[] => {
    expectPunc(ctx, "(");
    const parts = [readKeyPart(ctx)];
    while (eatPunc(ctx, ",")) parts.push(readKeyPart(ctx));
    if (!isPunc(ctx.peek(), ")")) return expected(ctx, '"," or ")"');
    ctx.next();
    return parts;
  };

  /** The options each index kind takes after its parts. */
  type OptionSet = "normal" | "fulltext" | "spatial";
  const readIndexOptions = (ctx: Ctx, set: OptionSet): IndexOption[] => {
    const options: IndexOption[] = [];
    for (;;) {
      const start = ctx.position();
      const tok = ctx.peek();
      const done = (option: Without<IndexOption, "span">) => {
        options.push({ ...option, span: ctx.spanFrom(start) } as IndexOption);
      };
      if (set === "normal" && word(tok, "using", "type")) {
        ctx.next();
        done({ kind: "using", type: readIndexType(ctx) });
      } else if (word(tok, "key_block_size")) {
        ctx.next();
        eatEquals(ctx);
        done({ kind: "keyBlockSize", value: readOptionNumber(ctx, "ulong").text });
      } else if (word(tok, "comment")) {
        ctx.next();
        done({ kind: "comment", text: readPlainString(ctx) });
      } else if (word(tok, "visible", "invisible")) {
        ctx.next();
        done({ kind: tok!.value as "visible" | "invisible" });
      } else if (set === "fulltext" && word(tok, "with") && isWord(ctx.peekAhead(1), "parser")) {
        ctx.next();
        ctx.next();
        done({ kind: "withParser", parser: readIdentSys(ctx, "a parser name") });
      } else if (word(tok, "engine_attribute", "secondary_engine_attribute")) {
        ctx.next();
        eatEquals(ctx);
        const value = readPlainString(ctx);
        done({
          kind: tok!.value === "engine_attribute" ? "engineAttribute" : "secondaryEngineAttribute",
          value,
        });
      } else {
        return options;
      }
    }
  };

  /** `[name] [USING t]` or `name TYPE t`, before a key's parts. */
  const readIndexNameAndType = (ctx: Ctx, body: { name?: string; using?: IndexType }): void => {
    if (isNameToken(ctx.peek()) && !isWord(ctx.peek(), "using") && !functionToken(ctx)) body.name = readName(ctx);
    if (isWord(ctx.peek(), "using") || (body.name !== undefined && isWord(ctx.peek(), "type"))) {
      ctx.next();
      body.using = readIndexType(ctx);
    }
  };

  const KEY_LEADS = ["primary", "key", "index", "unique", "fulltext", "spatial", "foreign", "check", "constraint"];

  const readKey = (ctx: Ctx): TableKey => {
    const start = ctx.position();
    const finish = <K extends Without<TableKey, "span">>(key: K): TableKey =>
      ({ ...key, span: ctx.spanFrom(start) }) as TableKey;
    let constraint: string | null | undefined;
    if (isWord(ctx.peek(), "constraint")) {
      constraint = readConstraint(ctx);
      if (!isWord(ctx.peek(), "primary", "unique", "foreign", "check")) {
        return expected(ctx, "PRIMARY KEY, UNIQUE, FOREIGN KEY or CHECK");
      }
    }
    const withConstraint = <K extends object>(key: K) => (constraint === undefined ? key : { ...key, constraint });
    const word = ctx.next()!.value;
    switch (word) {
      case "primary": {
        expectWord(ctx, "key");
        const body: { name?: string; using?: IndexType } = {};
        readIndexNameAndType(ctx, body);
        const parts = readKeyParts(ctx);
        return finish(
          withConstraint({ kind: "primaryKey" as const, ...body, parts, options: readIndexOptions(ctx, "normal") }),
        );
      }
      case "unique":
      case "key":
      case "index": {
        if (word === "unique" && !eatWord(ctx, "key")) eatWord(ctx, "index");
        const body: { name?: string; using?: IndexType } = {};
        readIndexNameAndType(ctx, body);
        const parts = readKeyParts(ctx);
        const options = readIndexOptions(ctx, "normal");
        if (word === "unique") return finish(withConstraint({ kind: "unique" as const, ...body, parts, options }));
        return finish({ kind: "index", ...body, parts, options });
      }
      case "fulltext":
      case "spatial": {
        if (!eatWord(ctx, "key")) eatWord(ctx, "index");
        const name = isNameToken(ctx.peek()) && !functionToken(ctx) ? readName(ctx) : undefined;
        const parts = readKeyParts(ctx);
        const options = readIndexOptions(ctx, word);
        return finish({ kind: word, ...(name !== undefined && { name }), parts, options });
      }
      case "foreign": {
        expectWord(ctx, "key");
        const name = isNameToken(ctx.peek()) && !functionToken(ctx) ? readName(ctx) : undefined;
        const parts = readKeyParts(ctx);
        const references = readReferences(ctx);
        return finish(
          withConstraint({ kind: "foreignKey" as const, ...(name !== undefined && { name }), parts, references }),
        );
      }
      default: {
        // CHECK
        const checkExpr = parenExpr(ctx);
        const node: { kind: "check"; expr: Expr; enforced?: boolean } = { kind: "check", expr: checkExpr };
        if (eatWord(ctx, "enforced")) node.enforced = true;
        else if (!base.highNot && isWord(ctx.peek(), "not") && isWord(ctx.peekAhead(1), "enforced")) {
          ctx.next();
          ctx.next();
          node.enforced = false;
        }
        return finish(withConstraint(node));
      }
    }
  };

  // --- options ---

  /** Reads `[=] value` for one option, the cursor after its name. */
  type ValueReader = (ctx: Ctx) => OptionValue;
  const nameOrString: ValueReader = (ctx) => {
    eatEquals(ctx);
    const tok = ctx.peek();
    if (tok?.type === "string") {
      ctx.next();
      return { type: "string", text: tok.value };
    }
    return { type: "name", text: readName(ctx, "a name or a string") };
  };
  const number =
    (rule: NumberRule): ValueReader =>
    (ctx) => {
      eatEquals(ctx);
      return { type: "number", text: readOptionNumber(ctx, rule).text };
    };
  const plainString: ValueReader = (ctx) => {
    eatEquals(ctx);
    return { type: "string", text: readPlainString(ctx) };
  };
  const ternary: ValueReader = (ctx) => {
    eatEquals(ctx);
    if (eatWord(ctx, "default")) return { type: "default" };
    const tok = ctx.peek();
    if (tok?.type !== "number" && tok?.type !== "hexstring") return expected(ctx, "0, 1 or DEFAULT");
    const at = ctx.position();
    const { text, value } = readOptionNumber(ctx, "ulong");
    if (value > 1n) return ctx.croak(`Expected 0, 1 or DEFAULT but found "${tok.value}"`, at, ctx.position());
    return { type: "number", text };
  };
  const words =
    (list: readonly string[], what: string): ValueReader =>
    (ctx) => {
      eatEquals(ctx);
      const tok = ctx.peek();
      if (!word(tok, ...list)) return expected(ctx, what);
      ctx.next();
      return tok!.value === "default" ? { type: "default" } : { type: "name", text: rawName(tok!) };
    };
  const charsetValue: ValueReader = (ctx) => {
    eatEquals(ctx);
    const tok = ctx.peek();
    if (word(tok, "default") || !isCharsetNameToken(tok)) return expected(ctx, "a character set");
    ctx.next();
    return tok.type === "string" ? { type: "string", text: tok.value } : { type: "name", text: rawName(tok) };
  };
  const collationValue: ValueReader = (ctx) => {
    eatEquals(ctx);
    const tok = ctx.peek();
    if (word(tok, "default") || !isCharsetNameToken(tok)) return expected(ctx, "a collation");
    ctx.next();
    return tok.type === "string" ? { type: "string", text: tok.value } : { type: "name", text: rawName(tok) };
  };

  const STATS_SAMPLE_PAGES_MAX = 65535;

  /** One table option at the cursor, or null. */
  const readTableOption = (ctx: Ctx): TableOption | null => {
    const start = ctx.position();
    const tok = ctx.peek();
    if (tok?.type !== "ident") return null;
    const done = (name: string, value: OptionValue): TableOption => ({ name, value, span: ctx.spanFrom(start) });
    const simple: Readonly<Record<string, ValueReader>> = {
      engine: nameOrString,
      auto_increment: number("ulonglong"),
      avg_row_length: number("ulonglong"),
      max_rows: number("ulonglong"),
      min_rows: number("ulonglong"),
      checksum: number("ulong"),
      table_checksum: number("ulong"),
      delay_key_write: number("ulong"),
      key_block_size: number("ulonglong"),
      comment: plainString,
      compression: plainString,
      connection: plainString,
      encryption: plainString,
      password: plainString,
      engine_attribute: plainString,
      secondary_engine_attribute: plainString,
      pack_keys: ternary,
      stats_auto_recalc: ternary,
      stats_persistent: ternary,
      row_format: words(["default", "fixed", "dynamic", "compressed", "redundant", "compact"], "a row format"),
      insert_method: words(["no", "first", "last"], "NO, FIRST or LAST"),
      // No `=` here, unlike the other options.
      storage: (ctx) => {
        if (!isWord(ctx.peek(), "disk", "memory")) return expected(ctx, "DISK or MEMORY");
        return { type: "name", text: rawName(ctx.next()!) };
      },
    };
    const reader = simple[tok.value];
    if (reader !== undefined) {
      ctx.next();
      return done(tok.value === "table_checksum" ? "checksum" : tok.value, reader(ctx));
    }
    switch (tok.value) {
      case "secondary_engine": {
        ctx.next();
        eatEquals(ctx);
        if (eatWord(ctx, "null")) return done("secondary_engine", { type: "null" });
        return done("secondary_engine", nameOrString(ctx));
      }
      case "stats_sample_pages": {
        ctx.next();
        eatEquals(ctx);
        if (eatWord(ctx, "default")) return done("stats_sample_pages", { type: "default" });
        const at = ctx.position();
        const { text, value } = readOptionNumber(ctx, "ulong");
        if (value < 1n || value > BigInt(STATS_SAMPLE_PAGES_MAX)) {
          return ctx.croak(`STATS_SAMPLE_PAGES takes 1 to ${STATS_SAMPLE_PAGES_MAX}`, at, ctx.position());
        }
        return done("stats_sample_pages", { type: "number", text });
      }
      case "autoextend_size": {
        ctx.next();
        eatEquals(ctx);
        const value = ctx.peek();
        if (value?.type === "number" || value?.type === "hexstring") {
          return done("autoextend_size", { type: "number", text: readOptionNumber(ctx, "real").text });
        }
        return done("autoextend_size", { type: "name", text: readIdentSys(ctx, "a size") });
      }
      case "data":
      case "index": {
        if (!isWord(ctx.peekAhead(1), "directory")) return null;
        ctx.next();
        ctx.next();
        return done(`${tok.value} directory`, plainString(ctx));
      }
      case "default": {
        // `DEFAULT` before a character set or collation, which it leaves as it is.
        ctx.next();
        if (eatWord(ctx, "collate")) return done("collate", collationValue(ctx));
        if (!isCharsetClause(ctx)) return expected(ctx, "CHARACTER SET, CHARSET or COLLATE");
        if (!eatWord(ctx, "charset")) {
          ctx.next();
          expectWord(ctx, "set");
        }
        return done("charset", charsetValue(ctx));
      }
      case "charset":
      case "character":
      case "char": {
        if (!isCharsetClause(ctx)) return null;
        if (!eatWord(ctx, "charset")) {
          ctx.next();
          expectWord(ctx, "set");
        }
        return done("charset", charsetValue(ctx));
      }
      case "collate":
        ctx.next();
        return done("collate", collationValue(ctx));
      case "tablespace":
        ctx.next();
        eatEquals(ctx);
        return done("tablespace", { type: "name", text: readName(ctx, "a tablespace name") });
      case "union": {
        ctx.next();
        eatEquals(ctx);
        expectPunc(ctx, "(");
        const tables: string[][] = [];
        if (!isPunc(ctx.peek(), ")")) {
          tables.push(readTableName(ctx));
          while (eatPunc(ctx, ",")) tables.push(readTableName(ctx));
        }
        expectPunc(ctx, ")");
        return done("union", { type: "tables", tables });
      }
      case "start":
        if (!isWord(ctx.peekAhead(1), "transaction")) return null;
        ctx.next();
        ctx.next();
        return done("start transaction", { type: "none" });
      default:
        return null;
    }
  };

  /** Table options: spaces or single commas between them, none before the first or after the last. */
  const readTableOptions = (ctx: Ctx): TableOption[] => {
    const options: TableOption[] = [];
    const first = readTableOption(ctx);
    if (first === null) return options;
    options.push(first);
    for (;;) {
      if (eatPunc(ctx, ",")) {
        const next = readTableOption(ctx);
        if (next === null) return expected(ctx, "a table option");
        options.push(next);
        continue;
      }
      const next = readTableOption(ctx);
      if (next === null) return options;
      options.push(next);
    }
  };

  // --- partitioning ---

  const expectEquals = (ctx: Ctx): void => {
    if (!isOp(ctx.peek(), "=")) expected(ctx, '"="');
    ctx.next();
  };
  const readAlgorithm = (ctx: Ctx): string => {
    const at = ctx.position();
    expectWord(ctx, "algorithm");
    expectEquals(ctx);
    const { text, value } = readOptionNumber(ctx, "real");
    if (value !== 1n && value !== 2n) return ctx.croak("ALGORITHM takes 1 or 2", at, ctx.position());
    return text;
  };

  /** HASH or KEY, with LINEAR and ALGORITHM, for partitioning and subpartitioning. */
  const readHashOrKey = (ctx: Ctx, node: Omit<Partitioning, "span" | "by"> & { by?: string }, sub = false): void => {
    if (eatWord(ctx, "linear")) node.linear = true;
    if (eatWord(ctx, "hash")) {
      node.by = "hash";
      expectPunc(ctx, "(");
      node.expr = bitExpr.parse(ctx);
      expectPunc(ctx, ")");
      return;
    }
    if (!eatWord(ctx, "key")) expected(ctx, "HASH or KEY");
    node.by = "key";
    if (isWord(ctx.peek(), "algorithm")) node.algorithm = readAlgorithm(ctx);
    expectPunc(ctx, "(");
    const columns: string[] = [];
    // PARTITION BY KEY () keys on the primary key; SUBPARTITION BY KEY needs its columns.
    if (sub || !isPunc(ctx.peek(), ")")) {
      columns.push(readName(ctx, "a column name"));
      while (eatPunc(ctx, ",")) columns.push(readName(ctx, "a column name"));
    }
    expectPunc(ctx, ")");
    node.columns = columns;
  };

  const readPartitionOption = (ctx: Ctx): TableOption | null => {
    const start = ctx.position();
    const tok = ctx.peek();
    if (tok?.type !== "ident") return null;
    const done = (name: string, value: OptionValue): TableOption => ({ name, value, span: ctx.spanFrom(start) });
    switch (tok.value) {
      case "storage":
        if (!isWord(ctx.peekAhead(1), "engine")) return null;
        ctx.next();
        ctx.next();
        return done("engine", nameOrString(ctx));
      case "engine":
        ctx.next();
        return done("engine", nameOrString(ctx));
      case "comment":
        ctx.next();
        return done("comment", plainString(ctx));
      case "data":
      case "index":
        if (!isWord(ctx.peekAhead(1), "directory")) return null;
        ctx.next();
        ctx.next();
        return done(`${tok.value} directory`, plainString(ctx));
      case "max_rows":
      case "min_rows":
        ctx.next();
        return done(tok.value, number("real")(ctx));
      case "nodegroup":
        ctx.next();
        return done("nodegroup", number("real")(ctx));
      case "tablespace":
        ctx.next();
        eatEquals(ctx);
        return done("tablespace", { type: "name", text: readName(ctx, "a tablespace name") });
      default:
        return null;
    }
  };
  const readPartitionOptions = (ctx: Ctx): TableOption[] => {
    const options: TableOption[] = [];
    for (let option = readPartitionOption(ctx); option !== null; option = readPartitionOption(ctx)) {
      options.push(option);
    }
    return options;
  };

  /** A partitioning expression or value: what MySQL refuses as a syntax error there (see `uncacheable`). */
  const partitionExpr = (ctx: Ctx): Expr => {
    const expr = bitExpr.parse(ctx);
    const bad = uncacheable(expr);
    if (bad !== undefined)
      return ctx.croak(`${bad.what} is not permitted in partitioning`, bad.span.start, bad.span.end);
    return expr;
  };

  const readPartitionValue = (ctx: Ctx, checks: DefChecks): PartitionValue => {
    const tok = ctx.peek();
    if (word(tok, "maxvalue")) {
      ctx.next();
      return { kind: "maxvalue", span: tok!.position };
    }
    if (checks.done) return bitExpr.parse(ctx);
    const value = partitionExpr(ctx);
    if (stopsChecks(value)) checks.done = true;
    return value;
  };

  /** One of the checks MySQL makes in order as it builds the definitions: a syntax error unless one stopped them. */
  const refuse = (ctx: Ctx, checks: DefChecks, message: string, from: Position): void => {
    if (!checks.done) ctx.croak(message, from, ctx.position());
  };
  /** A COLUMNS list's width: fewer values than columns is a syntax error, more a later check that stops them. */
  const checkWidth = (ctx: Ctx, checks: DefChecks, count: number, from: Position): void => {
    if (checks.columns === undefined || checks.done) return;
    if (count < checks.columns) refuse(ctx, checks, "Fewer values than the partitioning columns", from);
    else if (count > checks.columns) checks.done = true;
  };

  /**
   * `VALUES IN (…)`'s list, the cursor after IN. A `(` first starts a list of rows (then every value is a
   * row); otherwise the values are expressions, a later one parenthesised or not, or MAXVALUE. MySQL's
   * grammar takes all of these, and its checks then refuse, as syntax errors, rows under LIST unless it is
   * over several columns (LIST COLUMNS), a value list there, and MAXVALUE; outside LIST, a check refuses
   * VALUES IN itself first, and stops the rest.
   */
  const readValuesIn = (ctx: Ctx, checks: DefChecks): (PartitionValue | ValuesRow)[] => {
    const start = ctx.position();
    expectPunc(ctx, "(");
    // ALTER TABLE: the columns are unknown, and the first value's width stands for them (a row's
    // width, or 1 for a plain value).
    if (checks.columns === undefined && checks.fromFirst) {
      checks.columns = isPunc(ctx.peek(), "(") ? rowWidthAhead(ctx) : 1;
    }
    const rows = checks.columns !== undefined && checks.columns > 1;
    const item = (c: Ctx): PartitionValue => {
      const at = c.position();
      const value = readPartitionValue(c, checks);
      if (value.kind === "maxvalue") refuse(c, checks, "MAXVALUE is only for VALUES LESS THAN", at);
      return value;
    };
    if (isPunc(ctx.peek(), "(")) {
      if (!rows)
        refuse(ctx, checks, "Row expressions in VALUES IN are only for LIST COLUMNS over several columns", start);
      const values: ValuesRow[] = [];
      do {
        const at = ctx.position();
        if (!isPunc(ctx.peek(), "(")) return expected(ctx, "a row");
        ctx.next();
        const items = [item(ctx)];
        while (eatPunc(ctx, ",")) items.push(item(ctx));
        expectPunc(ctx, ")");
        checkWidth(ctx, checks, items.length, at);
        values.push({ kind: "valuesRow", items, span: ctx.spanFrom(at) });
        if (!isPunc(ctx.peek(), ",") && !isPunc(ctx.peek(), ")")) return expected(ctx, '"," or ")"');
      } while (eatPunc(ctx, ","));
      expectPunc(ctx, ")");
      return values;
    }
    if (rows) refuse(ctx, checks, "LIST COLUMNS over several columns needs rows in VALUES IN", start);
    const values = [item(ctx)];
    while (eatPunc(ctx, ",")) values.push(item(ctx));
    expectPunc(ctx, ")");
    return values;
  };

  const readPartitionDef = (ctx: Ctx, checks: DefChecks): PartitionDef => {
    const start = ctx.position();
    expectWord(ctx, "partition");
    const name = readName(ctx, "a partition name");
    const node: Omit<PartitionDef, "span"> = { name, options: [] };
    if (checks.by === undefined) {
      // ALTER TABLE: the first definition's VALUES form fixes the type for the rest.
      checks.by = isWord(ctx.peek(), "values")
        ? isWord(ctx.peekAhead(1), "less")
          ? "range"
          : isWord(ctx.peekAhead(1), "in")
            ? "list"
            : undefined
        : "hash";
    }
    if (isWord(ctx.peek(), "values")) {
      const at = ctx.position();
      ctx.next();
      if (eatWord(ctx, "less")) {
        expectWord(ctx, "than");
        // VALUES LESS THAN outside RANGE: a later check (errno 1480), which stops the rest.
        if (checks.by !== "range") checks.done = true;
        const from = ctx.position();
        if (eatWord(ctx, "maxvalue")) {
          checkWidth(ctx, checks, 1, from);
          node.values = { lessThan: "maxvalue" };
        } else {
          expectPunc(ctx, "(");
          const values = [readPartitionValue(ctx, checks)];
          while (eatPunc(ctx, ",")) values.push(readPartitionValue(ctx, checks));
          expectPunc(ctx, ")");
          checkWidth(ctx, checks, values.length, from);
          // Several values for RANGE without COLUMNS: a later check (errno 1657), which ALTER TABLE, not
          // knowing the columns, doesn't make.
          if (checks.columns === undefined && values.length > 1 && !checks.fromFirst) checks.done = true;
          node.values = { lessThan: values };
        }
      } else if (eatWord(ctx, "in")) {
        if (checks.by !== "list") checks.done = true;
        node.values = { in: readValuesIn(ctx, checks) };
      } else {
        return ctx.croak("Expected LESS THAN or IN", at, ctx.position());
      }
    } else if (checks.by === "range") {
      refuse(ctx, checks, "RANGE partitions need VALUES LESS THAN", start);
    } else if (checks.by === "list") {
      refuse(ctx, checks, "LIST partitions need VALUES IN", start);
    }
    node.options = readPartitionOptions(ctx);
    if (isPunc(ctx.peek(), "(")) {
      ctx.next();
      const subpartitions: NonNullable<PartitionDef["subpartitions"]> = [];
      do {
        const at = ctx.position();
        expectWord(ctx, "subpartition");
        // A subpartition's name may be a string (MySQL's ident_or_text); a partition's may not.
        const quoted = ctx.peek()?.type === "string";
        const subName = quoted ? readPlainString(ctx) : readName(ctx, "a subpartition name");
        subpartitions.push({
          name: subName,
          ...(quoted ? { string: true as const } : {}),
          options: readPartitionOptions(ctx),
          span: ctx.spanFrom(at),
        });
      } while (eatPunc(ctx, ","));
      expectPunc(ctx, ")");
      node.subpartitions = subpartitions;
    }
    // Every definition has as many subpartitions as the first (none without a list), and a list as many
    // as SUBPARTITIONS says (MySQL: "Wrong number of subpartitions defined").
    const count = node.subpartitions?.length ?? 0;
    checks.firstSubpartitions ??= count;
    const wanted = checks.subpartitions;
    if (
      count !== checks.firstSubpartitions ||
      (count > 0 && wanted !== undefined && wanted !== 0n && BigInt(count) !== wanted)
    ) {
      refuse(ctx, checks, "Wrong number of subpartitions defined", start);
    }
    return { ...node, span: ctx.spanFrom(start) };
  };

  /** The width of the row at `(` after VALUES IN's `(`: its top-level commas plus one. */
  const rowWidthAhead = (ctx: Ctx): number => {
    let depth = 0;
    let width = 1;
    for (let i = 0; ; i++) {
      const tok = ctx.peekAhead(i);
      if (tok === null) return width;
      if (isPunc(tok, "(")) depth++;
      else if (isPunc(tok, ")")) {
        depth--;
        if (depth === 0) return width;
      } else if (depth === 1 && isPunc(tok, ",")) width++;
    }
  };

  const readPartitionDefs = (ctx: Ctx): PartitionDef[] => {
    const checks: DefChecks = {
      by: undefined,
      fromFirst: true,
      columns: undefined,
      subpartitions: undefined,
      done: false,
    };
    expectPunc(ctx, "(");
    const definitions = [readPartitionDef(ctx, checks)];
    while (eatPunc(ctx, ",")) definitions.push(readPartitionDef(ctx, checks));
    expectPunc(ctx, ")");
    return definitions;
  };

  /** ALTER TABLE's `SET DEFAULT` value: MySQL's `signed_literal_or_null`, or `(expr)` (no NOW form). */
  const readAlterDefault = (ctx: Ctx): DefaultValue => {
    if (isNow(ctx)) return expected(ctx, "a literal or a parenthesised expression");
    return readDefault(ctx);
  };

  const readPartitioning = (ctx: Ctx): Partitioning => {
    const start = ctx.position();
    expectWord(ctx, "partition");
    expectWord(ctx, "by");
    const node = {} as Omit<Partitioning, "span">;
    if (isWord(ctx.peek(), "range", "list")) {
      node.by = ctx.next()!.value as "range" | "list";
      if (eatWord(ctx, "columns")) node.columns = readNameList(ctx);
      else {
        expectPunc(ctx, "(");
        node.expr = bitExpr.parse(ctx);
        expectPunc(ctx, ")");
      }
    } else if (isWord(ctx.peek(), "linear", "hash", "key")) {
      readHashOrKey(ctx, node);
    } else {
      return expected(ctx, "HASH, KEY, RANGE or LIST");
    }
    let count: bigint | undefined;
    let subCount: bigint | undefined;
    if (eatWord(ctx, "partitions")) {
      const n = readOptionNumber(ctx, "real");
      node.partitions = n.text;
      count = n.value;
    }
    if (isWord(ctx.peek(), "subpartition")) {
      const at = ctx.position();
      ctx.next();
      expectWord(ctx, "by");
      const sub = {} as Omit<Subpartitioning, "span">;
      readHashOrKey(ctx, sub, true);
      if (eatWord(ctx, "subpartitions")) {
        const n = readOptionNumber(ctx, "real");
        sub.partitions = n.text;
        subCount = n.value;
      }
      node.sub = { ...sub, span: ctx.spanFrom(at) };
    }
    // PARTITIONS 0 or SUBPARTITIONS 0 ends MySQL's parse (1504): nothing after it is checked, nor the
    // partitioning expressions, which MySQL checks here, before the definitions. (It takes any text
    // after; the parser still needs it well formed.)
    const aborted = count === 0n || subCount === 0n;
    if (!aborted) {
      for (const expr of [node.expr, node.sub?.expr]) {
        const bad = expr === undefined ? undefined : uncacheable(expr);
        if (bad !== undefined) {
          return ctx.croak(`${bad.what} is not permitted in partitioning`, bad.span.start, bad.span.end);
        }
      }
    }
    if (isPunc(ctx.peek(), "(")) {
      const checks: DefChecks = {
        by: node.by,
        columns: node.columns?.length,
        subpartitions: subCount === undefined ? undefined : asUint(subCount),
        done: aborted,
      };
      const at = ctx.position();
      ctx.next();
      const definitions = [readPartitionDef(ctx, checks)];
      while (eatPunc(ctx, ",")) definitions.push(readPartitionDef(ctx, checks));
      expectPunc(ctx, ")");
      // PARTITIONS n must count the definitions, in 32 bits (0 there skips this).
      if (count !== undefined && asUint(count) !== 0n && asUint(count) !== BigInt(definitions.length)) {
        refuse(ctx, checks, "Wrong number of partitions defined", at);
      }
      node.definitions = definitions;
    }
    return { ...node, span: ctx.spanFrom(start) };
  };

  // --- statements ---

  /**
   * CREATE TABLE's query, after the rest: `[IGNORE|REPLACE] [AS] query`, the query bare or in
   * parentheses. Null when none follows.
   */
  const readTableQuery = (ctx: Ctx): CreateTable["select"] | null => {
    const tok = ctx.peek();
    if (!word(tok, "ignore", "replace", "as") && !startsQuery(tok, ctx.peekAhead(1)) && !punc(tok, "(")) return null;
    const select: Omit<NonNullable<CreateTable["select"]>, "query"> = {};
    if (word(ctx.peek(), "ignore", "replace")) select.mode = ctx.next()!.value as "ignore" | "replace";
    if (eatWord(ctx, "as")) select.as = true;
    return { ...select, query: base.query.parse(ctx) };
  };

  const readCreateTable = (ctx: Ctx, start: ReturnType<Ctx["position"]>, temporary: boolean): Stmt => {
    expectWord(ctx, "table");
    let ifNotExists = false;
    if (eatWord(ctx, "if")) {
      expectWord(ctx, "not");
      expectWord(ctx, "exists");
      ifNotExists = true;
    }
    const name = tableBeforeParen(ctx);
    const like = (parens: boolean): Stmt => {
      expectWord(ctx, "like");
      const source = readTableName(ctx);
      if (parens) expectPunc(ctx, ")");
      return { kind: "createTableLike", temporary, ifNotExists, name, like: source, span: ctx.spanFrom(start) };
    };
    if (isWord(ctx.peek(), "like")) return like(false);
    let items: TableItem[] | null = null;
    if (isPunc(ctx.peek(), "(")) {
      if (isWord(ctx.peekAhead(1), "like")) {
        ctx.next();
        return like(true);
      }
      // `(` then a query (or another `(`) starts the query, not the element list.
      if (startsQuery(ctx.peekAhead(1), ctx.peekAhead(2)) || isPunc(ctx.peekAhead(1), "(")) {
        const select = readTableQuery(ctx)!;
        return {
          kind: "createTable",
          temporary,
          ifNotExists,
          name,
          items: null,
          options: [],
          select,
          span: ctx.spanFrom(start),
        };
      }
      ctx.next();
      items = [readTableItem(ctx)];
      while (eatPunc(ctx, ",")) items.push(readTableItem(ctx));
      expectPunc(ctx, ")");
    }
    const options = readTableOptions(ctx);
    const node: Omit<CreateTable, "span"> = { kind: "createTable", temporary, ifNotExists, name, items, options };
    if (isWord(ctx.peek(), "partition")) node.partition = readPartitioning(ctx);
    const select = readTableQuery(ctx);
    if (select) node.select = select;
    return { ...node, span: ctx.spanFrom(start) };
  };

  const readTableItem = (ctx: Ctx): TableItem => {
    const tok = ctx.peek();
    if (word(tok, ...KEY_LEADS)) return readKey(ctx);
    if (isNameToken(tok)) return readColumn(ctx);
    return expected(ctx, "a column or a key");
  };

  const readCreateIndex = (ctx: Ctx, start: ReturnType<Ctx["position"]>): Stmt => {
    let type: CreateIndex["type"] = null;
    if (isWord(ctx.peek(), "unique", "fulltext", "spatial")) type = ctx.next()!.value as CreateIndex["type"];
    expectWord(ctx, "index");
    const name = readName(ctx, "an index name");
    const node = { kind: "createIndex", type, name } as Omit<CreateIndex, "span">;
    if (type !== "fulltext" && type !== "spatial" && isWord(ctx.peek(), "using", "type")) {
      ctx.next();
      node.using = readIndexType(ctx);
    }
    expectWord(ctx, "on");
    node.table = tableBeforeParen(ctx);
    node.parts = readKeyParts(ctx);
    node.options = readIndexOptions(ctx, type === "fulltext" ? "fulltext" : type === "spatial" ? "spatial" : "normal");
    node.tail = [];
    for (;;) {
      const at = ctx.position();
      const tok = ctx.peek();
      if (!word(tok, "algorithm", "lock") || node.tail.some((entry) => entry.kind === tok!.value)) break;
      ctx.next();
      eatEquals(ctx);
      const value = ctx.peek();
      const kind = tok!.value as "algorithm" | "lock";
      if (eatWord(ctx, "default")) node.tail.push({ kind, value: "default", span: ctx.spanFrom(at) });
      else if (value?.type === "qident") {
        ctx.next();
        node.tail.push({ kind, value: value.value, quoted: true, span: ctx.spanFrom(at) });
      } else {
        readName(ctx, kind === "algorithm" ? "an algorithm" : "a lock type");
        node.tail.push({ kind, value: value!.value, span: ctx.spanFrom(at) });
      }
    }
    return { ...node, span: ctx.spanFrom(start) };
  };

  const create = (ctx: Ctx, start: ReturnType<Ctx["position"]>): Stmt => {
    if (eatWord(ctx, "temporary")) return readCreateTable(ctx, start, true);
    if (isWord(ctx.peek(), "table")) return readCreateTable(ctx, start, false);
    if (isWord(ctx.peek(), "index", "unique", "fulltext", "spatial")) return readCreateIndex(ctx, start);
    return expected(ctx, "TABLE, INDEX, DATABASE, VIEW, TRIGGER, USER or ROLE");
  };

  return {
    create,
    readColumn,
    readKey,
    readTableItem,
    startsKey: (ctx) => word(ctx.peek(), ...KEY_LEADS),
    readTableOption,
    readPartitioning,
    readPartitionDefs,
    readAlterDefault,
  };
};
