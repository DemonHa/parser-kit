// SQL Server's CREATE TABLE, ALTER TABLE and CREATE INDEX, as SQL Server 2022
// and 2019 parse them. Unexported until the dialect ships.
//
// `tableRules` closes over one grammar instance's expression layers:
// `buildGrammar` in grammar.ts passes its scalar reader (T3a's layers without
// the scalar root's trailing check, so `DEFAULT 0 NOT NULL` stops before NOT)
// and its condition and data type rules. The parser checks syntax, plus the
// few checks noted where they are made; what the servers refuse while building
// the table (a computed column's NULL, an unknown index option, a fill factor
// over 100) parses here, and the oracle pins it as `invalid`.
//
// What the servers answered (test/sqlserver/table-rows.ts holds the rows):
// - A column's attributes are an ordered head, then a free list. The head:
//   COLLATE, then FILESTREAM and SPARSE in either order, then at most one of
//   MASKED, ENCRYPTED and GENERATED ALWAYS (MASKED alone after FILESTREAM,
//   MASKED or ENCRYPTED after SPARSE). FILESTREAM follows only a type written
//   with `(max)`, and GENERATED never does. The free list, any order and
//   repeatable: NULL / NOT NULL, DEFAULT, IDENTITY, ROWGUIDCOL, the column
//   constraints and an inline index, each constraint optionally named.
// - A column needs a type, except one named timestamp (a rowversion column);
//   a table needs one column that isn't computed.
// - Table positions take empty leading and middle name parts (`db..t`, `.t`).
// - CREATE TABLE's options, and ALTER TABLE's SET, CHANGE_TRACKING, ALTER
//   COLUMN and DROP options, and a column's ENCRYPTED options, are fixed lists
//   (an unknown name is 102; REMOTE_DATA_ARCHIVE, Stretch Database, is refused
//   as not supported yet); an index or key option the servers know takes its
//   own values (INDEX_OPTIONS), and an unknown name takes ON, OFF or a number,
//   the servers checking the name (155).
// - The legacy `WITH FILLFACTOR = n, PAD_INDEX` index options fold to the
//   parenthesised list, a bare option name to `= ON`.

import { describeFound, type ParseContext, ParseError, type Span, type Token } from "@parser-kit/core";
import type { DataType, Expr } from "./grammar";
import { rawName, type SqlserverTokenType } from "./lexer";
import { RESERVED } from "./server-lists";

type Ctx = ParseContext<SqlserverTokenType>;
type Tok = Token<SqlserverTokenType>;
type Pos = ReturnType<Ctx["position"]>;

// --- the AST ---

export type TableStmt = CreateTable | AlterTable | CreateIndex;

/** `CREATE TABLE name (items) [ON storage] [TEXTIMAGE_ON fg] [FILESTREAM_ON fg] [WITH (options)]`. */
export interface CreateTable {
  kind: "createTable";
  /** One to three parts; empty leading and middle parts are `""`. */
  name: string[];
  items: TableItem[];
  on?: Storage;
  textImageOn?: string;
  filestreamOn?: string;
  options: Option[];
  span: Span;
}

/** `ALTER TABLE name action`. */
export interface AlterTable {
  kind: "alterTable";
  name: string[];
  action: AlterAction;
  span: Span;
}

/** `CREATE [UNIQUE] [CLUSTERED | NONCLUSTERED] [COLUMNSTORE] INDEX name ON table …`. */
export interface CreateIndex {
  kind: "createIndex";
  unique?: true;
  clustered?: "clustered" | "nonclustered";
  columnstore?: true;
  name: string;
  table: string[];
  /** Absent only on a columnstore index written without a column list. */
  columns?: IndexColumn[];
  /** `ORDER (cols)` (2022; the servers check which index takes it). */
  order?: string[];
  /** After a column list. */
  include?: string[];
  /** ORDER was written before INCLUDE (both are taken in either order here). */
  orderFirst?: true;
  where?: Expr;
  options: Option[];
  on?: Storage;
  filestreamOn?: string;
  span: Span;
}

export type TableItem = Column | ComputedColumn | Period | InlineIndex | Constraint;

/** A column: its type (absent only for a column named timestamp), the attribute head, then the free list. */
export interface Column {
  kind: "column";
  name: string;
  type?: DataType;
  attributes: ColumnAttribute[];
  span: Span;
}

/** `name AS expr [PERSISTED [NOT NULL]]`, then constraints. */
export interface ComputedColumn {
  kind: "computedColumn";
  name: string;
  expr: Expr;
  persisted?: true;
  attributes: ColumnAttribute[];
  span: Span;
}

/** `PERIOD FOR SYSTEM_TIME (start, end)`. */
export interface Period {
  kind: "period";
  start: string;
  end: string;
  span: Span;
}

/** An inline index, in the table's item list or on a column (no column list there). */
export interface InlineIndex {
  kind: "index";
  name: string;
  unique?: true;
  clustered?: "clustered" | "nonclustered";
  /** `NONCLUSTERED HASH`, for memory-optimized tables. */
  hash?: true;
  columnstore?: true;
  columns?: IndexColumn[];
  order?: string[];
  include?: string[];
  where?: Expr;
  options: Option[];
  on?: Storage;
  filestreamOn?: string;
  span: Span;
}

/** A key column: its name, and ASC or DESC when written. */
export interface IndexColumn {
  name: string;
  order?: "asc" | "desc";
}

export type Constraint = KeyConstraint | ForeignKey | Check | Default;

/** `[CONSTRAINT n] PRIMARY KEY | UNIQUE [CLUSTERED | NONCLUSTERED [HASH]] [(cols)] [WITH …] [ON storage]`. */
export interface KeyConstraint {
  kind: "primaryKey" | "unique";
  name?: string;
  clustered?: "clustered" | "nonclustered";
  hash?: true;
  /** Optional on a column and in the item list alike (the servers' grammar; a column's own key names it when built). */
  columns?: IndexColumn[];
  options: Option[];
  on?: Storage;
  span: Span;
}

/** `[CONSTRAINT n] [FOREIGN KEY [(cols)]] REFERENCES t [(cols)] [ON DELETE | ON UPDATE action]… [NOT FOR REPLICATION]`. */
export interface ForeignKey {
  kind: "foreignKey";
  name?: string;
  /** The referencing columns, when written (after FOREIGN KEY). */
  columns?: string[];
  /** FOREIGN KEY was written: always in the item list; on a column, the same constraint as plain REFERENCES. */
  keyWords?: true;
  table: string[];
  refColumns?: string[];
  actions: ReferenceAction[];
  notForReplication?: true;
  span: Span;
}

export interface ReferenceAction {
  on: "delete" | "update";
  action: "no action" | "cascade" | "set null" | "set default";
}

/** `[CONSTRAINT n] CHECK [NOT FOR REPLICATION] (condition)`. */
export interface Check {
  kind: "check";
  name?: string;
  notForReplication?: true;
  condition: Expr;
  span: Span;
}

/** `[CONSTRAINT n] DEFAULT expr`, and in ALTER TABLE's ADD list `… FOR col [WITH VALUES]`. */
export interface Default {
  kind: "default";
  name?: string;
  expr: Expr;
  for?: string;
  withValues?: true;
  span: Span;
}

export type ColumnAttribute =
  /** `[CONSTRAINT n] NULL | NOT NULL`. */
  | { kind: "nullability"; name?: string; notNull: boolean; span: Span }
  | { kind: "collation"; collation: string; span: Span }
  /** `IDENTITY [(seed, increment)] [NOT FOR REPLICATION]`: signed decimal literals, as written. */
  | { kind: "identity"; seed?: string; increment?: string; notForReplication?: true; span: Span }
  | { kind: "rowguidcol"; span: Span }
  | { kind: "sparse"; span: Span }
  | { kind: "filestream"; span: Span }
  /** `MASKED WITH (FUNCTION = '…')`. */
  | { kind: "masked"; function: string; national?: true; span: Span }
  /** `GENERATED ALWAYS AS ROW | TRANSACTION_ID | SEQUENCE_NUMBER START | END [HIDDEN]`. */
  | {
      kind: "generated";
      as: "row" | "transaction_id" | "sequence_number";
      end: "start" | "end";
      hidden?: true;
      span: Span;
    }
  /** `ENCRYPTED WITH (COLUMN_ENCRYPTION_KEY = k, ENCRYPTION_TYPE = …, ALGORITHM = '…')`. */
  | { kind: "encrypted"; options: Option[]; span: Span }
  | Constraint
  | InlineIndex;

/** `ON filegroup`, `ON scheme(column)`; `ON "default"` is the filegroup `default`. */
export interface Storage {
  kind: "storage";
  name: string;
  column?: string;
  span: Span;
}

/**
 * One option of a `WITH (…)` list: a name (as written), `= value` unless it is
 * a nested list's head (`WAIT_AT_LOW_PRIORITY (…)`), a nested list, and
 * `ON PARTITIONS (…)`. `MOVE TO storage` is the option `MOVE` with a storage value.
 */
export interface Option {
  kind: "option";
  name: string;
  value?: OptionValue;
  options?: Option[];
  partitions?: PartitionRange[];
  span: Span;
}

/** An option's value: a word (as written), a number with an optional unit, a string, a qualified name, or storage. */
export type OptionValue =
  | { word: string }
  | { number: string; unit?: string }
  | { string: string; national?: true }
  | { name: string[] }
  | { storage: Storage }
  /** `FILESTREAM_ON fg` in DROP INDEX's options: no `=`. */
  | { filegroup: string };

/** `n` or `n TO m`: scalar expressions (`1 + 1`, `CAST(2 AS int)`), as the servers read them. */
export interface PartitionRange {
  from: Expr;
  to?: Expr;
}

export type AlterAction =
  /** `[WITH CHECK | WITH NOCHECK] ADD items`. */
  | { kind: "add"; with?: "check" | "nocheck"; items: TableItem[]; span: Span }
  /** `[WITH CHECK | NOCHECK] CHECK | NOCHECK CONSTRAINT ALL | n, …`. */
  | { kind: "checkConstraints"; with?: "check" | "nocheck"; enable: boolean; names: string[] | "all"; span: Span }
  /** `ALTER COLUMN c type [head] [NULL | NOT NULL] [WITH (…)]`. */
  | {
      kind: "alterColumn";
      name: string;
      type: DataType;
      attributes: ColumnAttribute[];
      options: Option[];
      span: Span;
    }
  /** `ALTER COLUMN c ADD | DROP property`. */
  | {
      kind: "alterColumnProperty";
      name: string;
      add: boolean;
      property: "rowguidcol" | "persisted" | "not for replication" | "sparse" | "hidden" | "masked";
      /** `ADD MASKED WITH (FUNCTION = '…')`. */
      function?: string;
      national?: true;
      span: Span;
    }
  | { kind: "drop"; items: DropItem[]; span: Span }
  /** `ENABLE | DISABLE TRIGGER ALL | n, …`. */
  | { kind: "triggers"; enable: boolean; names: string[] | "all"; span: Span }
  /** `ENABLE | DISABLE CHANGE_TRACKING [WITH (TRACK_COLUMNS_UPDATED = …)]`. */
  | { kind: "changeTracking"; enable: boolean; options: Option[]; span: Span }
  /** `SET (options)`. */
  | { kind: "set"; options: Option[]; span: Span };

export type DropItem =
  /** `COLUMN [IF EXISTS] a, b`: no options (`DROP COLUMN a WITH (…)` is 319). */
  | { kind: "dropColumn"; ifExists?: true; names: string[]; span: Span }
  | { kind: "dropConstraint"; ifExists?: true; names: string[]; options: Option[]; span: Span }
  /**
   * A bare `name [WITH (…)]` (IF EXISTS stands only after COLUMN or
   * CONSTRAINT: 156 elsewhere). The servers drop a constraint by
   * that name, or, after a COLUMN item, a column (`DROP COLUMN a, b WITH (…)`
   * drops columns a and b: options are taken on a name after the first).
   */
  | { kind: "dropName"; name: string; options: Option[]; span: Span }
  | { kind: "dropPeriod"; span: Span };

export type TableKind =
  | TableStmt["kind"]
  | TableItem["kind"]
  | ColumnAttribute["kind"]
  | AlterAction["kind"]
  | DropItem["kind"]
  | "storage"
  | "option";

// --- word lists ---

const ON_OFF = ["on", "off"] as const;
const VERSIONING: OptionSpec = { words: ON_OFF, nested: "versioning" };
/** Stretch Database's option, which the servers still read (deprecated; a later slice). */
const STRETCH: OptionSpec = { later: "REMOTE_DATA_ARCHIVE (Stretch Database)" };
/**
 * CREATE TABLE's own options (`WITH (…)` after the table): the servers refuse
 * any other name (102). Each says what its value takes.
 */
export const TABLE_OPTIONS: Readonly<Record<string, OptionSpec>> = {
  data_compression: { words: ["none", "row", "page", "columnstore", "columnstore_archive"], partitions: true },
  xml_compression: { words: ON_OFF, partitions: true },
  system_versioning: { ...VERSIONING, once: true },
  memory_optimized: { words: ON_OFF, once: true },
  durability: { words: ["schema_only", "schema_and_data"], once: true },
  ledger: { words: ON_OFF, nested: "ledger", once: true },
  remote_data_archive: STRETCH,
};
/** ALTER TABLE … SET (…). */
const SET_OPTIONS: Readonly<Record<string, OptionSpec>> = {
  lock_escalation: { words: ["auto", "table", "disable"] },
  system_versioning: VERSIONING,
  // A filegroup, or a string (`'NULL'`); a partition scheme is 102.
  filestream_on: { name: 1, string: true },
  remote_data_archive: STRETCH,
};
/** ENABLE CHANGE_TRACKING WITH (…). */
const CHANGE_TRACKING_OPTIONS: Readonly<Record<string, OptionSpec>> = { track_columns_updated: { words: ON_OFF } };
/** A column's ENCRYPTED WITH (…). */
const ENCRYPTED_OPTIONS: Readonly<Record<string, OptionSpec>> = {
  column_encryption_key: { name: 1 },
  encryption_type: { words: ["deterministic", "randomized"] },
  algorithm: { string: true },
};
/** ALTER COLUMN … WITH (…). */
const ALTER_COLUMN_OPTIONS: Readonly<Record<string, OptionSpec>> = { online: { words: ON_OFF } };
/** DROP CONSTRAINT … WITH (…): a list of its own (PAD_INDEX, FILLFACTOR and kin are 102 or 156 there). */
const DROP_OPTIONS: Readonly<Record<string, OptionSpec>> = {
  online: { words: ON_OFF },
  maxdop: { number: true, unsigned: true, whole: true },
  move: { move: true },
  data_compression: { words: ["none", "row", "page", "columnstore", "columnstore_archive"], partitions: true },
  xml_compression: { words: ON_OFF, partitions: true },
  wait_at_low_priority: { bare: true, nested: "wait" },
  resumable: { words: ON_OFF },
  max_duration: { number: true, units: ["minutes", "minute"], unsigned: true, whole: true },
};
/** DROP INDEX's `WITH (…)`: ALTER TABLE DROP's, and `FILESTREAM_ON fg`. */
export const DROP_INDEX_OPTIONS: Readonly<Record<string, OptionSpec>> = {
  ...DROP_OPTIONS,
  filestream_on: { filegroup: true },
};
const NESTED_OPTIONS: Readonly<Record<string, Readonly<Record<string, OptionSpec>>>> = {
  /** `ONLINE = ON (WAIT_AT_LOW_PRIORITY (…))` in an index's options. */
  online: { wait_at_low_priority: { bare: true, nested: "wait" } },
  wait: {
    max_duration: { number: true, units: ["minutes", "minute"], unsigned: true },
    abort_after_wait: { words: ["none", "self", "blockers"] },
  },
  versioning: {
    history_table: { name: 3, once: true },
    data_consistency_check: { words: ON_OFF, once: true },
    history_retention_period: {
      words: ["infinite"],
      units: ["day", "days", "week", "weeks", "month", "months", "year", "years"],
      once: true,
    },
  },
  ledger: {
    ledger_view: { name: 3, nested: "ledgerView", once: true },
    append_only: { words: ON_OFF },
  },
  ledgerView: {
    transaction_id_column_name: { name: 1, once: true },
    sequence_number_column_name: { name: 1, once: true },
    operation_type_column_name: { name: 1, once: true },
    operation_type_desc_column_name: { name: 1, once: true },
  },
};
/** What one option of a fixed list takes after `=`. */
export interface OptionSpec {
  words?: readonly string[];
  /** A plain number (then `units`, when given, may follow it). */
  number?: true;
  /** Written at most once in its list (twice is 102); the others may repeat. */
  once?: true;
  /** No minus sign (102). */
  unsigned?: true;
  /** No fraction (102). */
  whole?: true;
  /** A number followed by one of these units (optional when `number`). */
  units?: readonly string[];
  /** `MOVE TO storage`: no `=`. */
  move?: true;
  /** A filegroup name or string, no `=` (`FILESTREAM_ON fg`). */
  filegroup?: true;
  /** Only the nested list, no `=` (`WAIT_AT_LOW_PRIORITY (…)`). */
  bare?: true;
  string?: true;
  /** A name of at most this many parts. */
  name?: number;
  /** Read by the servers, refused here as not supported yet, naming it. */
  later?: string;
  /** The nested list may follow OFF as well as ON. */
  nestedAfterOff?: true;
  /** A nested list may follow the value. */
  nested?: string;
  /** `ON PARTITIONS (…)` may follow the value. */
  partitions?: true;
}

const ACTIONS: readonly [string[], ReferenceAction["action"]][] = [
  [["no", "action"], "no action"],
  [["cascade"], "cascade"],
  [["set", "null"], "set null"],
  [["set", "default"], "set default"],
];

/**
 * The index and key options the servers know, with the values their grammar
 * takes for each (another word is 102 or 156). Most ON / OFF options also take
 * a number, which the servers refuse with a check (153); IGNORE_DUP_KEY,
 * RESUMABLE and ONLINE don't (102). An unknown name takes ON, OFF or a
 * number, and the servers check the name (155). FILLFACTOR and MAXDOP take a
 * minus sign (129, 304: checks); MAX_DURATION, COMPRESSION_DELAY and
 * BUCKET_COUNT refuse one (102).
 */
const INDEX_ON_OFF: OptionSpec = { words: ON_OFF, number: true };
const INDEX_ON_OFF_ONLY: OptionSpec = { words: ON_OFF };
const INDEX_OPTIONS: Readonly<Record<string, OptionSpec>> = {
  pad_index: INDEX_ON_OFF,
  sort_in_tempdb: INDEX_ON_OFF,
  ignore_dup_key: INDEX_ON_OFF_ONLY,
  statistics_norecompute: INDEX_ON_OFF,
  statistics_incremental: INDEX_ON_OFF,
  drop_existing: INDEX_ON_OFF,
  resumable: INDEX_ON_OFF_ONLY,
  allow_row_locks: INDEX_ON_OFF,
  allow_page_locks: INDEX_ON_OFF,
  optimize_for_sequential_key: INDEX_ON_OFF,
  // WAIT_AT_LOW_PRIORITY's list after ON, and after OFF too (a check there: 155).
  online: { words: ON_OFF, nested: "online", nestedAfterOff: true },
  data_compression: { words: ["none", "row", "page", "columnstore", "columnstore_archive"], partitions: true },
  xml_compression: { words: ON_OFF, partitions: true },
  fillfactor: { number: true },
  maxdop: { number: true },
  max_duration: { number: true, units: ["minutes", "minute"], unsigned: true, whole: true },
  compression_delay: { number: true, units: ["minutes", "minute"], unsigned: true },
  bucket_count: { number: true, unsigned: true },
};

/** The comparisons a filtered index's WHERE takes. */
const FILTER_COMPARISONS: ReadonlySet<string> = new Set(["=", "<>", "!=", "<", ">", "<=", ">=", "!<", "!>"]);

/** The options CREATE INDEX's legacy `WITH` (no parentheses) takes bare, beside `FILLFACTOR = n`. */
const LEGACY_INDEX_OPTIONS: ReadonlySet<string> = new Set([
  "pad_index",
  "sort_in_tempdb",
  "ignore_dup_key",
  "statistics_norecompute",
  "drop_existing",
]);

/** The longest local temp table name (error 193 past it): `#` and 115 characters. */
export const TEMP_NAME_LIMIT = 116;

// --- tokens ---

const isWord = (tok: Tok | null, ...words: string[]): boolean =>
  tok !== null && tok.type === "ident" && words.includes(tok.value);
const isPunc = (tok: Tok | null, value: string): boolean => tok !== null && tok.type === "punc" && tok.value === value;
const isOp = (tok: Tok | null, ...ops: string[]): boolean =>
  tok !== null && tok.type === "op" && ops.includes(tok.value);
const isReserved = (tok: Tok): boolean => tok.type === "ident" && RESERVED.has(tok.value.toUpperCase());
const isNameToken = (tok: Tok | null): boolean =>
  tok !== null && (tok.type === "qident" || (tok.type === "ident" && !isReserved(tok)));
const nameText = (tok: Tok): string => (tok.type === "ident" ? rawName(tok) : tok.value);

const expected = (ctx: Ctx, what: string): never =>
  ctx.croak(`Expected ${what} but found ${describeFound(ctx.peek())}`);
const expectPunc = (ctx: Ctx, value: string): void => {
  if (!isPunc(ctx.peek(), value)) expected(ctx, `"${value}"`);
  ctx.next();
};
const expectWord = (ctx: Ctx, ...words: string[]): string => {
  if (!isWord(ctx.peek(), ...words)) expected(ctx, words.map((w) => w.toUpperCase()).join(" or "));
  return ctx.next()!.value;
};
const eatPunc = (ctx: Ctx, value: string): boolean => {
  if (!isPunc(ctx.peek(), value)) return false;
  ctx.next();
  return true;
};
const eatWord = (ctx: Ctx, ...words: string[]): boolean => {
  if (!isWord(ctx.peek(), ...words)) return false;
  ctx.next();
  return true;
};
const eatWords = (ctx: Ctx, ...words: string[]): boolean => {
  if (!words.every((w, i) => isWord(ctx.peekAhead(i), w))) return false;
  for (const _ of words) ctx.next();
  return true;
};
const readName = (ctx: Ctx, what = "a name"): string => {
  const tok = ctx.peek();
  if (!isNameToken(tok)) expected(ctx, what);
  return nameText(ctx.next()!);
};
const refuse = (message: string, span: Span): never => {
  throw new ParseError(message, span.start, span.end);
};

// --- the rules ---

export interface TableDeps {
  /** A scalar: T3a's layers, stopping before whatever can't continue it (NOT NULL, a constraint word). */
  scalar: (ctx: Ctx) => Expr;
  /** A search condition. */
  condition: (ctx: Ctx) => Expr;
  /** A data type, as CAST reads it. */
  dataType: (ctx: Ctx) => DataType;
}

export interface TableRules {
  /** CREATE TABLE or CREATE INDEX, the cursor on CREATE. */
  create(ctx: Ctx): TableStmt;
  /** ALTER TABLE, the cursor on ALTER. */
  alter(ctx: Ctx): TableStmt;
  /** A table's name (at most three parts, a local temp name ≤ 116 characters), for DROP (objects.ts). */
  tableName(ctx: Ctx, what?: string): string[];
  /** `WITH (options)` of a fixed list, when it stands here, else no options. */
  withList(ctx: Ctx, specs: Readonly<Record<string, OptionSpec>>): Option[];
  /**
   * A table type's `( items )` (T6b: a function's `RETURNS @t TABLE`, DECLARE's
   * `@t TABLE`; T8's CREATE TYPE … AS TABLE takes the same): the cursor on `(`.
   */
  tableTypeItems(ctx: Ctx, createType?: boolean): TableItem[];
}

export const tableRules = ({ scalar, condition, dataType }: TableDeps): TableRules => {
  // --- names ---

  /**
   * A table's name: at most three parts, empty leading and middle ones kept as
   * `""` (`db..t`, `.t`); a local temp table's name has at most 116 characters
   * (error 193).
   */
  const tableName = (ctx: Ctx, what = "a table name"): string[] => {
    const start = ctx.position();
    const parts: string[] = [];
    for (;;) {
      if (isPunc(ctx.peek(), ".")) parts.push("");
      else {
        const tok = ctx.peek();
        if (!isNameToken(tok)) return expected(ctx, what);
        const last = tok!;
        parts.push(nameText(ctx.next()!));
        if (!isPunc(ctx.peek(), ".")) {
          const name = parts[parts.length - 1]!;
          if (name.startsWith("#") && !name.startsWith("##") && name.length > TEMP_NAME_LIMIT) {
            refuse(`A local temp table name has at most ${TEMP_NAME_LIMIT} characters`, last.position);
          }
          break;
        }
      }
      ctx.next();
    }
    if (parts.length > 3) {
      // Error 117 on the servers (a check, made here): too many prefixes.
      ctx.croak("A table name has at most 3 parts", start, ctx.position());
    }
    return parts;
  };

  const nameList = (ctx: Ctx, what = "a column name"): string[] => {
    expectPunc(ctx, "(");
    const names = [readName(ctx, what)];
    while (eatPunc(ctx, ",")) names.push(readName(ctx, what));
    expectPunc(ctx, ")");
    return names;
  };

  const indexColumns = (ctx: Ctx): IndexColumn[] => {
    expectPunc(ctx, "(");
    const columns: IndexColumn[] = [];
    do {
      const name = readName(ctx, "a column name");
      const order = isWord(ctx.peek(), "asc", "desc") ? (ctx.next()!.value as "asc" | "desc") : undefined;
      columns.push({ name, ...(order !== undefined && { order }) });
    } while (eatPunc(ctx, ","));
    expectPunc(ctx, ")");
    return columns;
  };

  /** `ON filegroup | ON scheme(column)`, the cursor after ON. */
  const storage = (ctx: Ctx): Storage => {
    const start = ctx.position();
    const name = filegroup(ctx);
    let column: string | undefined;
    if (eatPunc(ctx, "(")) {
      column = readName(ctx, "a partitioning column");
      expectPunc(ctx, ")");
    }
    return { kind: "storage", name, ...(column !== undefined && { column }), span: ctx.spanFrom(start) };
  };

  /** `ON storage`, the cursor on ON. */
  const onStorage = (ctx: Ctx): Storage => {
    ctx.next();
    return storage(ctx);
  };

  /**
   * A filegroup or scheme name: a name (`[default]`, `"default"` under
   * QUOTED_IDENTIFIER ON), or a string, which the servers read as the name
   * (`ON 'PRIMARY'` and `ON [PRIMARY]` build the same table), so it is kept as one.
   */
  const filegroup = (ctx: Ctx): string => {
    const tok = ctx.peek();
    if (tok?.type === "string" || tok?.type === "nstring") {
      ctx.next();
      return nonEmpty(tok);
    }
    return readName(ctx, "a filegroup or partition scheme name");
  };

  /** A string that names something: not empty (1038 on the servers, as for `[]`). */
  const nonEmpty = (tok: Tok): string =>
    tok.value === "" ? refuse("A filegroup or partition scheme name can't be empty", tok.position) : tok.value;

  // --- options ---

  /** A signed number token, as written. */
  const signedNumber = (ctx: Ctx, what: string): string => {
    let sign = "";
    if (isOp(ctx.peek(), "-", "+")) sign = ctx.next()!.value;
    const tok = ctx.peek();
    if (tok?.type !== "number") return expected(ctx, what);
    ctx.next();
    return sign + tok.value;
  };

  /**
   * `( option, … )`, the cursor on `(`. With `specs`, the names and values are
   * the ones the servers' grammar takes in that list (any other is 102);
   * without, an index or key option: a known one (INDEX_OPTIONS) takes its
   * values, and an unknown one ON, OFF or a number, the servers checking its
   * name (155).
   */
  const optionList = (ctx: Ctx, specs?: Readonly<Record<string, OptionSpec>>): Option[] => {
    expectPunc(ctx, "(");
    const options = [option(ctx, specs)];
    while (eatPunc(ctx, ",")) {
      const tok = ctx.peek();
      const next = option(ctx, specs);
      const key = next.name.toLowerCase();
      if (specs?.[key]?.once && options.some((o) => o.name.toLowerCase() === key)) {
        ctx.croak(`${next.name.toUpperCase()} is written once`, tok!.position.start, tok!.position.end);
      }
      options.push(next);
    }
    expectPunc(ctx, ")");
    return options;
  };

  const option = (ctx: Ctx, specs: Readonly<Record<string, OptionSpec>> | undefined): Option => {
    const start = ctx.position();
    const tok = ctx.peek();
    if (tok?.type !== "ident") return expected(ctx, "an option name");
    // An own property only: `constructor` is no option.
    const spec = specs !== undefined && Object.hasOwn(specs, tok.value) ? specs[tok.value] : undefined;
    if (specs !== undefined && spec === undefined) {
      return ctx.croak(`Unknown option ${rawName(tok)}`, tok.position.start, tok.position.end);
    }
    if (spec?.later !== undefined) {
      return ctx.croak(`${spec.later} is not supported yet`, tok.position.start, tok.position.end);
    }
    ctx.next();
    const node: Option = { kind: "option", name: rawName(tok), span: ctx.spanFrom(start) };
    if (spec === undefined) {
      // An index or key option: a known one takes its values; an unknown one ON, OFF or a number.
      if (!eatOp(ctx, "=")) expected(ctx, '"="');
      const known = Object.hasOwn(INDEX_OPTIONS, tok.value) ? INDEX_OPTIONS[tok.value] : undefined;
      if (known === undefined) node.value = unknownIndexValue(ctx);
      else {
        node.value = optionValue(ctx, known);
        nestedAfter(ctx, node, known);
        if (known.partitions) partitionsAfter(ctx, node);
      }
    } else if (spec.filegroup) {
      node.value = { filegroup: filegroup(ctx) };
    } else if (spec.move) {
      expectWord(ctx, "to");
      node.value = { storage: storage(ctx) };
    } else if (spec.bare) {
      node.options = optionList(ctx, NESTED_OPTIONS[spec.nested!]);
      // WAIT_AT_LOW_PRIORITY takes both its options, in this order (102 otherwise).
      if (
        spec.nested === "wait" &&
        node.options.map((o) => o.name.toLowerCase()).join() !== "max_duration,abort_after_wait"
      ) {
        ctx.croak("WAIT_AT_LOW_PRIORITY takes MAX_DURATION, then ABORT_AFTER_WAIT", start, ctx.position());
      }
    } else {
      if (!eatOp(ctx, "=")) expected(ctx, '"="');
      node.value = optionValue(ctx, spec);
      nestedAfter(ctx, node, spec);
      if (spec.partitions) partitionsAfter(ctx, node);
    }
    return { ...node, span: ctx.spanFrom(start) };
  };

  /** A nested list after ON (`SYSTEM_VERSIONING = OFF (…)` is 102), or after LEDGER_VIEW's name. */
  const nestedAfter = (ctx: Ctx, node: Option, spec: OptionSpec): void => {
    const v = node.value;
    const word = v !== undefined && "word" in v ? v.word.toLowerCase() : undefined;
    const on = word === "on" || (spec.nestedAfterOff && word === "off") || (v !== undefined && "name" in v);
    if (spec.nested !== undefined && on && isPunc(ctx.peek(), "("))
      node.options = optionList(ctx, NESTED_OPTIONS[spec.nested]);
  };

  const partitionsAfter = (ctx: Ctx, node: Option): void => {
    if (isWord(ctx.peek(), "on") && isWord(ctx.peekAhead(1), "partitions")) {
      ctx.next();
      ctx.next();
      node.partitions = partitionRanges(ctx);
    }
  };

  /** `WITH (options)` when it stands here, else no options; `one` for a list of one (102 after a comma). */
  const withList = (ctx: Ctx, specs?: Readonly<Record<string, OptionSpec>>, one = false): Option[] => {
    if (!isWord(ctx.peek(), "with") || !isPunc(ctx.peekAhead(1), "(")) return [];
    ctx.next();
    if (!one) return optionList(ctx, specs);
    expectPunc(ctx, "(");
    const only = option(ctx, specs);
    expectPunc(ctx, ")");
    return [only];
  };

  const eatOp = (ctx: Ctx, value: string): boolean => {
    if (!isOp(ctx.peek(), value)) return false;
    ctx.next();
    return true;
  };

  /**
   * An option's number, as written: digits with a fraction unless `whole`, a
   * minus sign where `minus` (no plus, exponent, money or binary: 102 on the
   * servers, which take a minus and a fraction on some options only).
   */
  const plainNumber = (ctx: Ctx, what: string, { minus = true, whole = false } = {}): string => {
    if (isOp(ctx.peek(), "+") || (!minus && isOp(ctx.peek(), "-"))) return expected(ctx, what);
    const value = signedNumber(ctx, what);
    if (!/^-?(\d+\.?\d*|\.\d+)$/.test(value)) ctx.croak(`Expected ${what}, not an exponent`);
    if (whole && !/^-?\d+$/.test(value)) ctx.croak(`Expected a whole number`);
    return value;
  };

  /** An unknown index option's value: ON, OFF or a number (with MINUTES); the servers check the name (155). */
  const unknownIndexValue = (ctx: Ctx): OptionValue => {
    const tok = ctx.peek();
    if (isWord(tok, "on", "off")) return { word: rawName(ctx.next()!) };
    if (tok?.type !== "number" && !isOp(tok, "-")) return expected(ctx, "ON, OFF or a number");
    const number = plainNumber(ctx, "a number");
    if (isWord(ctx.peek(), "minutes", "minute")) return { number, unit: rawName(ctx.next()!) };
    return { number };
  };

  /** A value one of the fixed lists takes: a listed word, a number with a listed unit, a string, or a name. */
  const optionValue = (ctx: Ctx, spec: OptionSpec): OptionValue => {
    const tok = ctx.peek();
    if ((spec.number || spec.units !== undefined) && (tok?.type === "number" || isOp(tok, "-", "+"))) {
      const number = plainNumber(ctx, "a number", { minus: !spec.unsigned, whole: spec.whole });
      const unit = ctx.peek();
      if (spec.units !== undefined && unit?.type === "ident" && spec.units.includes(unit.value)) {
        ctx.next();
        return { number, unit: rawName(unit) };
      }
      if (!spec.number) return expected(ctx, "a unit of time");
      return { number };
    }
    if (spec.string && (tok?.type === "string" || tok?.type === "nstring")) {
      ctx.next();
      // A string standing for a name (SET's FILESTREAM_ON) isn't empty.
      if (spec.name !== undefined) nonEmpty(tok);
      return { string: tok.value, ...(tok.type === "nstring" && { national: true as const }) };
    }
    // A name of several parts may start with a dot (`HISTORY_TABLE = .h`); a one-part one (102) may not.
    if (spec.name !== undefined && (isNameToken(tok) || (spec.name > 1 && isPunc(tok, ".")))) {
      const at = ctx.position();
      const name = tableName(ctx, "a name");
      if (name.length > spec.name)
        ctx.croak(`Expected a name of at most ${spec.name} part${spec.name > 1 ? "s" : ""}`, at, ctx.position());
      return { name };
    }
    if (spec.words !== undefined && tok?.type === "ident" && spec.words.includes(tok.value)) {
      ctx.next();
      return { word: rawName(tok) };
    }
    return expected(ctx, describeSpec(spec));
  };

  const describeSpec = (spec: OptionSpec): string => {
    const words = (spec.words ?? []).map((w) => w.toUpperCase());
    if (spec.units !== undefined) words.push("a number and a unit");
    return words.length > 0 ? words.join(", ") : "a value";
  };

  const partitionRanges = (ctx: Ctx): PartitionRange[] => {
    expectPunc(ctx, "(");
    const ranges: PartitionRange[] = [];
    do {
      const from = scalar(ctx);
      const to = eatWord(ctx, "to") ? scalar(ctx) : undefined;
      ranges.push({ from, ...(to !== undefined && { to }) });
    } while (eatPunc(ctx, ","));
    expectPunc(ctx, ")");
    return ranges;
  };

  /**
   * An index's or a key constraint's `WITH (…)`, the cursor on WITH, or its
   * legacy form with no parentheses, folded into the list: a key constraint's
   * `WITH FILLFACTOR = n` (that one option, so a comma after it starts the next
   * item), and CREATE INDEX's `WITH FILLFACTOR = n` and five bare names
   * (`= ON`), comma-separated. An inline index has no legacy form (156).
   */
  const indexOptions = (ctx: Ctx, legacy: "key" | "index" | "none"): Option[] => {
    ctx.next();
    if (isPunc(ctx.peek(), "(") || legacy === "none") return optionList(ctx);
    if (legacy === "key") {
      const start = ctx.position();
      const tok = ctx.peek();
      expectWord(ctx, "fillfactor");
      if (!eatOp(ctx, "=")) expected(ctx, '"="');
      const value: OptionValue = { number: plainNumber(ctx, "a fill factor") };
      return [{ kind: "option", name: rawName(tok!), value, span: ctx.spanFrom(start) }];
    }
    const options: Option[] = [];
    do {
      const start = ctx.position();
      const tok = ctx.peek();
      if (tok?.type !== "ident") return expected(ctx, '"(" or an index option');
      // Error 153 on the servers (a check, made here): only these take the legacy form, so folding
      // them into the parenthesised list keeps their meaning (`WITH ONLINE` would become valid).
      if (tok.value !== "fillfactor" && !LEGACY_INDEX_OPTIONS.has(tok.value)) {
        return ctx.croak(`${rawName(tok)} takes the parenthesised form, WITH (${rawName(tok)} = …)`);
      }
      ctx.next();
      let value: OptionValue = { word: "ON" };
      if (tok.value === "fillfactor") {
        if (!eatOp(ctx, "=")) expected(ctx, '"="');
        value = { number: plainNumber(ctx, "a fill factor") };
      } else if (isOp(ctx.peek(), "=")) {
        // The legacy names other than FILLFACTOR are written bare (`= 1` is 153, a check; `= ON` is 156).
        return ctx.croak(`${rawName(tok)} is written bare in the legacy form`);
      }
      options.push({ kind: "option", name: rawName(tok), value, span: ctx.spanFrom(start) });
    } while (eatPunc(ctx, ","));
    return options;
  };

  /**
   * A filtered index's WHERE: comparisons, IS [NOT] NULL, IN and (2022) IS
   * [NOT] DISTINCT FROM, joined by AND, parenthesised or not. The servers'
   * grammar takes nothing else (OR, NOT, BETWEEN, LIKE and NOT IN are 156 or
   * 102); what a predicate compares is their check (10735).
   */
  const filter = (ctx: Ctx): Expr => {
    const e = condition(ctx);
    const bad = (n: Expr): Expr | undefined => {
      switch (n.kind) {
        case "binary":
          if (n.op === "and") return bad(n.left) ?? bad(n.right);
          return FILTER_COMPARISONS.has(n.op) ? undefined : n;
        case "isNull":
        case "distinctFrom":
          return undefined;
        case "in":
          return n.not ? n : undefined;
        default:
          return n;
      }
    };
    const found = bad(e);
    if (found !== undefined) {
      refuse("A filtered index's WHERE takes comparisons, IS [NOT] NULL and IN, joined by AND", found.span);
    }
    return e;
  };

  // --- constraints ---

  /**
   * A constraint after its optional `CONSTRAINT name`, the cursor on its first
   * word; `table` when it stands in the item list (it then takes its column
   * list), and `add` in ALTER TABLE's ADD list (where a DEFAULT takes `FOR
   * col [WITH VALUES]`).
   */
  const constraint = (ctx: Ctx, start: Pos, name: string | undefined, table: boolean, add = false): Constraint => {
    const named = name !== undefined ? { name } : {};
    const tok = ctx.peek();
    if (isWord(tok, "primary", "unique")) {
      const kind = tok!.value === "primary" ? "primaryKey" : "unique";
      ctx.next();
      if (kind === "primaryKey") expectWord(ctx, "key");
      const clustered = isWord(ctx.peek(), "clustered", "nonclustered")
        ? (ctx.next()!.value as "clustered" | "nonclustered")
        : undefined;
      const hash = clustered === "nonclustered" && eatWord(ctx, "hash");
      // A column list is optional on a column and in the item list alike (both servers' grammar).
      const columns = isPunc(ctx.peek(), "(") ? indexColumns(ctx) : undefined;
      const options =
        isWord(ctx.peek(), "with") && !isWord(ctx.peekAhead(1), "check", "nocheck") ? indexOptions(ctx, "key") : [];
      const on = isWord(ctx.peek(), "on") && !isWord(ctx.peekAhead(1), "delete", "update") ? onStorage(ctx) : undefined;
      return {
        kind,
        ...named,
        ...(clustered !== undefined && { clustered }),
        ...(hash && { hash: true as const }),
        ...(columns !== undefined && { columns }),
        options,
        ...(on !== undefined && { on }),
        span: ctx.spanFrom(start),
      };
    }
    if (isWord(tok, "foreign", "references")) {
      let columns: string[] | undefined;
      let keyWords = false;
      if (eatWord(ctx, "foreign")) {
        expectWord(ctx, "key");
        keyWords = true;
        if (isPunc(ctx.peek(), "(")) columns = nameList(ctx);
      } else if (table) {
        // Error 142 on the servers (a check, made here): REFERENCES in the item list needs FOREIGN KEY.
        return ctx.croak("A FOREIGN KEY in the item list is written FOREIGN KEY … REFERENCES");
      }
      expectWord(ctx, "references");
      const target = tableName(ctx, "a table name");
      const refColumns = isPunc(ctx.peek(), "(") ? nameList(ctx) : undefined;
      const actions: ReferenceAction[] = [];
      while (isWord(ctx.peek(), "on") && isWord(ctx.peekAhead(1), "delete", "update")) {
        ctx.next();
        const on = ctx.next()!.value as "delete" | "update";
        // 156 on the servers: each action once.
        if (actions.some((a) => a.on === on)) ctx.croak(`ON ${on.toUpperCase()} is written once`);
        const found = ACTIONS.find(([words]) => words.every((w, i) => isWord(ctx.peekAhead(i), w)));
        if (found === undefined) return expected(ctx, "NO ACTION, CASCADE, SET NULL or SET DEFAULT");
        for (const _ of found[0]) ctx.next();
        actions.push({ on, action: found[1] });
      }
      const nfr = eatWords(ctx, "not", "for", "replication");
      return {
        kind: "foreignKey",
        ...named,
        ...(columns !== undefined && { columns }),
        ...(keyWords && { keyWords: true as const }),
        table: target,
        ...(refColumns !== undefined && { refColumns }),
        actions,
        ...(nfr && { notForReplication: true as const }),
        span: ctx.spanFrom(start),
      };
    }
    if (isWord(tok, "check")) {
      ctx.next();
      const nfr = eatWords(ctx, "not", "for", "replication");
      expectPunc(ctx, "(");
      const cond = condition(ctx);
      expectPunc(ctx, ")");
      return {
        kind: "check",
        ...named,
        ...(nfr && { notForReplication: true as const }),
        condition: cond,
        span: ctx.spanFrom(start),
      };
    }
    if (isWord(tok, "default")) {
      ctx.next();
      const expr = scalar(ctx);
      let forColumn: string | undefined;
      if (add && table) {
        // ALTER TABLE … ADD [CONSTRAINT n] DEFAULT expr FOR col
        expectWord(ctx, "for");
        forColumn = readName(ctx, "a column name");
      } else if (table) {
        // Error 142 on the servers (a check, made here): a DEFAULT in CREATE TABLE's item list.
        return ctx.croak("A DEFAULT stands on its column (ALTER TABLE … ADD DEFAULT takes FOR column)");
      }
      const withValues = add && eatWords(ctx, "with", "values");
      return {
        kind: "default",
        ...named,
        expr,
        ...(forColumn !== undefined && { for: forColumn }),
        ...(withValues && { withValues: true as const }),
        span: ctx.spanFrom(start),
      };
    }
    return expected(ctx, table ? "PRIMARY KEY, UNIQUE, FOREIGN KEY or CHECK" : "a constraint");
  };

  // --- columns ---

  /** An inline index, in the item list (`table`) or on a column, the cursor on INDEX. */
  const inlineIndex = (ctx: Ctx, table: boolean): InlineIndex => {
    const start = ctx.position();
    expectWord(ctx, "index");
    const name = readName(ctx, "an index name");
    const unique = table && eatWord(ctx, "unique");
    const clustered = isWord(ctx.peek(), "clustered", "nonclustered")
      ? (ctx.next()!.value as "clustered" | "nonclustered")
      : undefined;
    // HASH stands alone or after NONCLUSTERED (after CLUSTERED, 102).
    const hash = clustered !== "clustered" && eatWord(ctx, "hash");
    const columnstore = !hash && eatWord(ctx, "columnstore");
    let columns: IndexColumn[] | undefined;
    let order: string[] | undefined;
    // A column list is optional in both positions (the servers' grammar; a rowstore index needs one when built).
    if (isPunc(ctx.peek(), "(")) columns = indexColumns(ctx);
    // INCLUDE follows a column list (102 without one), then ORDER (2022; ORDER before INCLUDE is 102 here).
    const include = columns !== undefined && eatWord(ctx, "include") ? nameList(ctx) : undefined;
    if (eatWord(ctx, "order")) order = nameList(ctx);
    let where: Expr | undefined;
    if (eatWord(ctx, "where")) where = filter(ctx);
    const options = isWord(ctx.peek(), "with") ? indexOptions(ctx, "none") : [];
    const on = eatWord(ctx, "on") ? storage(ctx) : undefined;
    const filestreamOn = eatWord(ctx, "filestream_on") ? filegroup(ctx) : undefined;
    return {
      kind: "index",
      name,
      ...(unique && { unique: true as const }),
      ...(clustered !== undefined && { clustered }),
      ...(hash && { hash: true as const }),
      ...(columnstore && { columnstore: true as const }),
      ...(columns !== undefined && { columns }),
      ...(order !== undefined && { order }),
      ...(include !== undefined && { include }),
      ...(where !== undefined && { where }),
      options,
      ...(on !== undefined && { on }),
      ...(filestreamOn !== undefined && { filestreamOn }),
      span: ctx.spanFrom(start),
    };
  };

  /** The attribute head: COLLATE, FILESTREAM and SPARSE, then one of MASKED, ENCRYPTED and GENERATED. */
  const head = (ctx: Ctx, type: DataType | undefined): ColumnAttribute[] => {
    const out: ColumnAttribute[] = [];
    const max = type?.args?.[0] === "max";
    if (isWord(ctx.peek(), "collate")) {
      const start = ctx.position();
      ctx.next();
      const tok = ctx.peek();
      if (tok?.type !== "ident" || isReserved(tok)) expected(ctx, "a collation name");
      ctx.next();
      out.push({ kind: "collation", collation: rawName(tok!), span: ctx.spanFrom(start) });
    }
    let filestream = false;
    let sparse = false;
    for (;;) {
      const tok = ctx.peek();
      if (!filestream && isWord(tok, "filestream")) {
        // Only after a `(max)` type (102 elsewhere).
        if (!max) ctx.croak("FILESTREAM follows only a type with a (MAX) length");
        filestream = true;
      } else if (!sparse && isWord(tok, "sparse")) sparse = true;
      else break;
      const start = ctx.position();
      ctx.next();
      out.push({ kind: tok!.value as "filestream" | "sparse", span: ctx.spanFrom(start) });
    }
    const tok = ctx.peek();
    if (isWord(tok, "masked") && isWord(ctx.peekAhead(1), "with")) {
      out.push(masked(ctx));
    } else if (!filestream && isWord(tok, "encrypted") && isWord(ctx.peekAhead(1), "with")) {
      const start = ctx.position();
      ctx.next();
      ctx.next();
      const options = optionList(ctx, ENCRYPTED_OPTIONS);
      // All three named, in any order (102 otherwise).
      const named = new Set(options.map((o) => o.name.toLowerCase()));
      if (Object.keys(ENCRYPTED_OPTIONS).some((key) => !named.has(key))) {
        ctx.croak("ENCRYPTED names COLUMN_ENCRYPTION_KEY, ENCRYPTION_TYPE and ALGORITHM", start, ctx.position());
      }
      out.push({ kind: "encrypted", options, span: ctx.spanFrom(start) });
    } else if (!filestream && !sparse && isWord(tok, "generated") && isWord(ctx.peekAhead(1), "always")) {
      if (max) ctx.croak("GENERATED ALWAYS doesn't follow a type with a (MAX) length");
      out.push(generated(ctx));
    }
    return out;
  };

  const masked = (ctx: Ctx): ColumnAttribute => {
    const start = ctx.position();
    ctx.next();
    expectWord(ctx, "with");
    expectPunc(ctx, "(");
    expectWord(ctx, "function");
    if (!eatOp(ctx, "=")) expected(ctx, '"="');
    const tok = ctx.peek();
    if (tok?.type !== "string" && tok?.type !== "nstring") return expected(ctx, "a masking function string");
    ctx.next();
    expectPunc(ctx, ")");
    return {
      kind: "masked",
      function: tok.value,
      ...(tok.type === "nstring" && { national: true as const }),
      span: ctx.spanFrom(start),
    };
  };

  const generated = (ctx: Ctx): ColumnAttribute => {
    const start = ctx.position();
    ctx.next();
    ctx.next();
    expectWord(ctx, "as");
    const as = expectWord(ctx, "row", "transaction_id", "sequence_number") as
      | "row"
      | "transaction_id"
      | "sequence_number";
    const end = expectWord(ctx, "start", "end") as "start" | "end";
    const hidden = eatWord(ctx, "hidden");
    return { kind: "generated", as, end, ...(hidden && { hidden: true as const }), span: ctx.spanFrom(start) };
  };

  /**
   * The free list: nullability, DEFAULT, IDENTITY, ROWGUIDCOL, constraints and
   * an inline index, in any order. A computed column reads the same list (the
   * servers refuse most of it there with 8183, a check).
   */
  const freeList = (ctx: Ctx, out: ColumnAttribute[], add: boolean): void => {
    for (;;) {
      const start = ctx.position();
      let name: string | undefined;
      if (isWord(ctx.peek(), "constraint")) {
        ctx.next();
        name = readName(ctx, "a constraint name");
      }
      const tok = ctx.peek();
      if (isWord(tok, "null") || (isWord(tok, "not") && isWord(ctx.peekAhead(1), "null"))) {
        const notNull = tok!.value === "not";
        ctx.next();
        if (notNull) ctx.next();
        out.push({ kind: "nullability", ...(name !== undefined && { name }), notNull, span: ctx.spanFrom(start) });
        continue;
      }
      if (name === undefined && isWord(tok, "identity")) {
        ctx.next();
        let seed: string | undefined;
        let increment: string | undefined;
        if (eatPunc(ctx, "(")) {
          seed = identityNumber(ctx);
          expectPunc(ctx, ",");
          increment = identityNumber(ctx);
          expectPunc(ctx, ")");
        }
        const nfr = eatWords(ctx, "not", "for", "replication");
        out.push({
          kind: "identity",
          ...(seed !== undefined && { seed, increment: increment! }),
          ...(nfr && { notForReplication: true as const }),
          span: ctx.spanFrom(start),
        });
        continue;
      }
      if (name === undefined && isWord(tok, "rowguidcol")) {
        ctx.next();
        out.push({ kind: "rowguidcol", span: ctx.spanFrom(start) });
        continue;
      }
      if (name === undefined && isWord(tok, "index")) {
        out.push(inlineIndex(ctx, false));
        continue;
      }
      if (isWord(tok, "primary", "unique", "foreign", "references", "check", "default")) {
        out.push(constraint(ctx, start, name, false, add));
        continue;
      }
      if (name !== undefined) expected(ctx, "a constraint");
      return;
    }
  };

  /** IDENTITY's seed or increment: an optional sign and a decimal number (`1e3`, `0x1`, `(1)` are 102). */
  const identityNumber = (ctx: Ctx): string => {
    const value = signedNumber(ctx, "a number");
    if (!/^[+-]?(\d+\.?\d*|\.\d+)$/.test(value)) ctx.croak("IDENTITY takes a whole or decimal number, not an exponent");
    return value;
  };

  /** A column or computed column, the cursor on its name. */
  const column = (ctx: Ctx, add: boolean): Column | ComputedColumn => {
    const start = ctx.position();
    const nameTok = ctx.peek()!;
    const name = readName(ctx, "a column name");
    if (eatWord(ctx, "as")) {
      const expr = scalar(ctx);
      const attributes: ColumnAttribute[] = [];
      const persisted = eatWord(ctx, "persisted");
      if (persisted && isWord(ctx.peek(), "not") && isWord(ctx.peekAhead(1), "null")) {
        const s = ctx.position();
        ctx.next();
        ctx.next();
        attributes.push({ kind: "nullability", notNull: true, span: ctx.spanFrom(s) });
      }
      freeList(ctx, attributes, add);
      return {
        kind: "computedColumn",
        name,
        expr,
        ...(persisted && { persisted: true as const }),
        attributes,
        span: ctx.spanFrom(start),
      };
    }
    let type: DataType | undefined;
    if (startsType(ctx)) type = dataType(ctx);
    else if (name.toLowerCase() !== "timestamp") {
      // Error 173 on the servers (a check, made here): only a column named timestamp may leave out its type.
      refuse(`Column ${name} needs a data type (only a column named timestamp may leave it out)`, nameTok.position);
    }
    // A typeless timestamp takes the free list only (COLLATE, MASKED, GENERATED after it are 102 or 156).
    const attributes = type !== undefined ? head(ctx, type) : [];
    freeList(ctx, attributes, add);
    return { kind: "column", name, ...(type !== undefined && { type }), attributes, span: ctx.spanFrom(start) };
  };

  /** Whether a type starts here: a name that isn't the head of an attribute. */
  const startsType = (ctx: Ctx): boolean => {
    const tok = ctx.peek();
    // Reserved words that start a type spelled in several words (`national character varying`, `double precision`).
    if (isWord(tok, "national", "double")) return true;
    if (!isNameToken(tok)) return false;
    const next = ctx.peekAhead(1);
    if (isWord(tok, "generated") && isWord(next, "always")) return false;
    if (isWord(tok, "masked", "encrypted") && isWord(next, "with")) return false;
    return true;
  };

  /** One item of a CREATE TABLE list or ALTER TABLE's ADD list. */
  const tableItem = (ctx: Ctx, add: boolean): TableItem => {
    const start = ctx.position();
    const tok = ctx.peek();
    if (isWord(tok, "constraint")) {
      ctx.next();
      const name = readName(ctx, "a constraint name");
      return constraint(ctx, start, name, true, add);
    }
    if (isWord(tok, "primary", "unique", "foreign", "references", "check") || (add && isWord(tok, "default"))) {
      return constraint(ctx, start, undefined, true, add);
    }
    if (isWord(tok, "index")) return inlineIndex(ctx, true);
    if (isWord(tok, "period") && isWord(ctx.peekAhead(1), "for")) {
      ctx.next();
      ctx.next();
      expectWord(ctx, "system_time");
      expectPunc(ctx, "(");
      const first = readName(ctx, "a column name");
      expectPunc(ctx, ",");
      const second = readName(ctx, "a column name");
      expectPunc(ctx, ")");
      return { kind: "period", start: first, end: second, span: ctx.spanFrom(start) };
    }
    return column(ctx, add);
  };

  // --- statements ---

  const createTable = (ctx: Ctx, start: Pos): CreateTable => {
    ctx.next();
    const name = tableName(ctx);
    if (isWord(ctx.peek(), "as") && isWord(ctx.peekAhead(1), "filetable"))
      ctx.croak("FileTables are not supported yet");
    const open = ctx.position();
    expectPunc(ctx, "(");
    const items: TableItem[] = [];
    do {
      if (isPunc(ctx.peek(), ")") && items.length > 0) break; // a trailing comma, which the servers accept
      items.push(tableItem(ctx, false));
    } while (eatPunc(ctx, ","));
    expectPunc(ctx, ")");
    if (!items.some((item) => item.kind === "column")) {
      // 102 on the servers: a table needs a column that isn't computed.
      ctx.croak("A table needs a column with a data type", open, ctx.position());
    }
    if (isWord(ctx.peek(), "as") && isWord(ctx.peekAhead(1), "node", "edge"))
      ctx.croak("graph tables are not supported yet");
    const on = eatWord(ctx, "on") ? storage(ctx) : undefined;
    let textImageOn: string | undefined;
    let filestreamOn: string | undefined;
    for (;;) {
      if (textImageOn === undefined && eatWord(ctx, "textimage_on")) textImageOn = filegroup(ctx);
      else if (filestreamOn === undefined && eatWord(ctx, "filestream_on")) filestreamOn = filegroup(ctx);
      else break;
    }
    if (isWord(ctx.peek(), "textimage_on", "filestream_on")) {
      // Error 152 on the servers (a check, made here): the same clause twice.
      ctx.croak(`${ctx.peek()!.value.toUpperCase()} is written once`);
    }
    let options: Option[] = [];
    if (isWord(ctx.peek(), "with") && isPunc(ctx.peekAhead(1), "(")) {
      ctx.next();
      options = optionList(ctx, TABLE_OPTIONS);
    }
    return {
      kind: "createTable",
      name,
      items,
      ...(on !== undefined && { on }),
      ...(textImageOn !== undefined && { textImageOn }),
      ...(filestreamOn !== undefined && { filestreamOn }),
      options,
      span: ctx.spanFrom(start),
    };
  };

  const createIndex = (ctx: Ctx, start: Pos): CreateIndex => {
    const unique = eatWord(ctx, "unique");
    const clustered = isWord(ctx.peek(), "clustered", "nonclustered")
      ? (ctx.next()!.value as "clustered" | "nonclustered")
      : undefined;
    const columnstore = eatWord(ctx, "columnstore");
    expectWord(ctx, "index");
    const name = readName(ctx, "an index name");
    expectWord(ctx, "on");
    const table = tableName(ctx);
    let columns: IndexColumn[] | undefined;
    if (!columnstore || isPunc(ctx.peek(), "(")) columns = indexColumns(ctx);
    // INCLUDE and ORDER (2022) in either order; the servers check which index takes them.
    let include: string[] | undefined;
    let order: string[] | undefined;
    let orderFirst = false;
    for (;;) {
      if (include === undefined && columns !== undefined && eatWord(ctx, "include")) include = nameList(ctx);
      else if (order === undefined && eatWord(ctx, "order")) {
        order = nameList(ctx);
        orderFirst = include === undefined;
      } else break;
    }
    orderFirst &&= include !== undefined;
    const where = eatWord(ctx, "where") ? filter(ctx) : undefined;
    const options = isWord(ctx.peek(), "with") && !isPunc(ctx.peekAhead(1), ";") ? indexOptions(ctx, "index") : [];
    const on = eatWord(ctx, "on") ? storage(ctx) : undefined;
    const filestreamOn = eatWord(ctx, "filestream_on") ? filegroup(ctx) : undefined;
    return {
      kind: "createIndex",
      ...(unique && { unique: true as const }),
      ...(clustered !== undefined && { clustered }),
      ...(columnstore && { columnstore: true as const }),
      name,
      table,
      ...(columns !== undefined && { columns }),
      ...(order !== undefined && { order }),
      ...(orderFirst && { orderFirst: true as const }),
      ...(include !== undefined && { include }),
      ...(where !== undefined && { where }),
      options,
      ...(on !== undefined && { on }),
      ...(filestreamOn !== undefined && { filestreamOn }),
      span: ctx.spanFrom(start),
    };
  };

  // CREATE / ALTER VIEW are select.ts's, and T8's kinds objects.ts's (grammar.ts sends them there first);
  // ALTER TYPE and ALTER SYNONYM don't exist, so they get ALTER's own message.
  const KINDS_LATER: readonly string[] = [];

  const create = (ctx: Ctx): TableStmt => {
    const start = ctx.position();
    expectWord(ctx, "create");
    const tok = ctx.peek();
    if (isWord(tok, "table")) return createTable(ctx, start);
    if (isWord(tok, "unique", "clustered", "nonclustered", "index", "columnstore")) return createIndex(ctx, start);
    if (isWord(tok, "primary") && isWord(ctx.peekAhead(1), "xml")) {
      return ctx.croak("CREATE PRIMARY XML INDEX is not supported yet");
    }
    if (isWord(tok, "xml", "spatial", "fulltext") && isWord(ctx.peekAhead(1), "index")) {
      return ctx.croak(`CREATE ${tok!.value.toUpperCase()} INDEX is not supported yet`);
    }
    // CREATE OR ALTER VIEW, PROCEDURE, FUNCTION and TRIGGER are dispatched before this: whatever else
    // follows OR ALTER is a plain syntax error.
    if (isWord(tok, "or")) {
      ctx.next();
      expectWord(ctx, "alter");
      return expected(ctx, "VIEW, PROCEDURE, FUNCTION or TRIGGER");
    }
    if (tok?.type === "ident" && KINDS_LATER.includes(tok.value)) {
      return ctx.croak(`CREATE ${tok.value.toUpperCase()} is not supported yet`);
    }
    return expected(ctx, "TABLE or INDEX");
  };

  // --- ALTER TABLE ---

  const namesOrAll = (ctx: Ctx, what: string): string[] | "all" => {
    if (eatWord(ctx, "all")) return "all";
    const names = [readName(ctx, what)];
    while (eatPunc(ctx, ",")) names.push(readName(ctx, what));
    return names;
  };

  const alterColumn = (ctx: Ctx, start: Pos): AlterAction => {
    const name = readName(ctx, "a column name");
    if (isWord(ctx.peek(), "add", "drop")) {
      const add = ctx.next()!.value === "add";
      const tok = ctx.peek();
      let property: Extract<AlterAction, { kind: "alterColumnProperty" }>["property"];
      let fn: { function: string; national?: true } | undefined;
      if (eatWords(ctx, "not", "for", "replication")) property = "not for replication";
      else if (isWord(tok, "rowguidcol", "persisted", "sparse", "hidden", "masked")) {
        property = ctx.next()!.value as typeof property;
        if (property === "masked" && add) {
          // ADD MASKED names its function (102 without); DROP MASKED takes none.
          expectWord(ctx, "with");
          expectPunc(ctx, "(");
          expectWord(ctx, "function");
          if (!eatOp(ctx, "=")) expected(ctx, '"="');
          const s = ctx.peek();
          if (s?.type !== "string" && s?.type !== "nstring") return expected(ctx, "a masking function string");
          ctx.next();
          expectPunc(ctx, ")");
          fn = { function: s.value, ...(s.type === "nstring" && { national: true as const }) };
        }
      } else return expected(ctx, "ROWGUIDCOL, PERSISTED, NOT FOR REPLICATION, SPARSE, HIDDEN or MASKED");
      return { kind: "alterColumnProperty", name, add, property, ...fn, span: ctx.spanFrom(start) };
    }
    const type = dataType(ctx);
    const attributes = head(ctx, type);
    const nstart = ctx.position();
    if (isWord(ctx.peek(), "null") || (isWord(ctx.peek(), "not") && isWord(ctx.peekAhead(1), "null"))) {
      const notNull = ctx.next()!.value === "not";
      if (notNull) ctx.next();
      attributes.push({ kind: "nullability", notNull, span: ctx.spanFrom(nstart) });
    }
    const options = withList(ctx, ALTER_COLUMN_OPTIONS, true);
    return { kind: "alterColumn", name, type, attributes, options, span: ctx.spanFrom(start) };
  };

  const dropItems = (ctx: Ctx): DropItem[] => {
    const items: DropItem[] = [];
    do {
      const start = ctx.position();
      if (eatWords(ctx, "period", "for", "system_time")) {
        items.push({ kind: "dropPeriod", span: ctx.spanFrom(start) });
        continue;
      }
      const column = eatWord(ctx, "column");
      const constraint = !column && eatWord(ctx, "constraint");
      // IF EXISTS stands right after COLUMN or CONSTRAINT only (156 on a bare item or after a comma).
      const ifExists = (column || constraint) && eatWords(ctx, "if", "exists");
      const exists = ifExists ? { ifExists: true as const } : {};
      const names = [readName(ctx, column ? "a column name" : "a constraint or column name")];
      if (!column && !constraint) {
        items.push({
          kind: "dropName",
          name: names[0]!,
          options: withList(ctx, DROP_OPTIONS),
          span: ctx.spanFrom(start),
        });
        continue;
      }
      // `COLUMN a, b` lists columns; elsewhere a comma starts the next item. A name with options
      // after it is a bare item of its own (which the servers drop as a column after COLUMN).
      while (
        column &&
        isPunc(ctx.peek(), ",") &&
        isNameToken(ctx.peekAhead(1)) &&
        !(isWord(ctx.peekAhead(1), "period") && isWord(ctx.peekAhead(2), "for")) &&
        !(isWord(ctx.peekAhead(2), "with") && isPunc(ctx.peekAhead(3), "("))
      ) {
        ctx.next();
        names.push(readName(ctx));
      }
      // DROP COLUMN takes no options (a WITH after it is 319, a statement of its own).
      items.push(
        constraint
          ? {
              kind: "dropConstraint",
              ...exists,
              names,
              options: withList(ctx, DROP_OPTIONS),
              span: ctx.spanFrom(start),
            }
          : { kind: "dropColumn", ...exists, names, span: ctx.spanFrom(start) },
      );
    } while (eatPunc(ctx, ","));
    return items;
  };

  const alter = (ctx: Ctx): TableStmt => {
    const start = ctx.position();
    expectWord(ctx, "alter");
    if (!isWord(ctx.peek(), "table")) {
      const tok = ctx.peek();
      if (tok?.type === "ident" && [...KINDS_LATER, "index"].includes(tok.value)) {
        return ctx.croak(`ALTER ${tok.value.toUpperCase()} is not supported yet`);
      }
      return expected(ctx, "TABLE");
    }
    ctx.next();
    const name = tableName(ctx);
    const astart = ctx.position();
    let action: AlterAction;
    let check: "check" | "nocheck" | undefined;
    if (isWord(ctx.peek(), "with") && isWord(ctx.peekAhead(1), "check", "nocheck")) {
      ctx.next();
      check = ctx.next()!.value as "check" | "nocheck";
    }
    const withCheck = check !== undefined ? { with: check } : {};
    const tok = ctx.peek();
    if (isWord(tok, "add")) {
      ctx.next();
      if (isWord(ctx.peek(), "column")) ctx.croak("ADD takes no COLUMN keyword");
      const items = [tableItem(ctx, true)];
      while (eatPunc(ctx, ",")) items.push(tableItem(ctx, true));
      action = { kind: "add", ...withCheck, items, span: ctx.spanFrom(astart) };
    } else if (isWord(tok, "check", "nocheck") && isWord(ctx.peekAhead(1), "constraint")) {
      const enable = ctx.next()!.value === "check";
      ctx.next();
      const names = namesOrAll(ctx, "a constraint name");
      action = { kind: "checkConstraints", ...withCheck, enable, names, span: ctx.spanFrom(astart) };
    } else if (check !== undefined) {
      return expected(ctx, "ADD, CHECK CONSTRAINT or NOCHECK CONSTRAINT");
    } else if (isWord(tok, "alter") && isWord(ctx.peekAhead(1), "column")) {
      ctx.next();
      ctx.next();
      action = alterColumn(ctx, astart);
    } else if (isWord(tok, "drop")) {
      ctx.next();
      action = { kind: "drop", items: dropItems(ctx), span: ctx.spanFrom(astart) };
    } else if (isWord(tok, "enable", "disable") && isWord(ctx.peekAhead(1), "trigger")) {
      const enable = ctx.next()!.value === "enable";
      ctx.next();
      const names = namesOrAll(ctx, "a trigger name");
      action = { kind: "triggers", enable, names, span: ctx.spanFrom(astart) };
    } else if (isWord(tok, "enable", "disable") && isWord(ctx.peekAhead(1), "change_tracking")) {
      const enable = ctx.next()!.value === "enable";
      ctx.next();
      // Only ENABLE takes options (102 after DISABLE).
      const options = enable ? withList(ctx, CHANGE_TRACKING_OPTIONS, true) : [];
      action = { kind: "changeTracking", enable, options, span: ctx.spanFrom(astart) };
    } else if (isWord(tok, "set") && isPunc(ctx.peekAhead(1), "(")) {
      ctx.next();
      action = { kind: "set", options: optionList(ctx, SET_OPTIONS), span: ctx.spanFrom(astart) };
    } else if (isWord(tok, "switch", "rebuild")) {
      return ctx.croak(`ALTER TABLE … ${tok!.value.toUpperCase()} is not supported yet`);
    } else {
      return expected(ctx, "ADD, ALTER COLUMN, DROP, CHECK, NOCHECK, ENABLE, DISABLE or SET");
    }
    return { kind: "alterTable", name, action, span: ctx.spanFrom(start) };
  };

  // --- table types (T6b) ---

  /**
   * A table type's items: T4's item rule, then what a table type refuses, at
   * each item (both servers, 102 or 156): SPARSE, FILESTREAM, a named
   * constraint, REFERENCES / FOREIGN KEY, NOT FOR REPLICATION, PERSISTED, and a
   * trailing comma. A filtered index is the servers' 1900 check, left to them.
   */
  const tableTypeItems = (ctx: Ctx, createType = false): TableItem[] => {
    expectPunc(ctx, "(");
    const items: TableItem[] = [];
    do items.push(tableItem(ctx, false));
    while (eatPunc(ctx, ","));
    expectPunc(ctx, ")");
    const refuse = (what: string, span: Span): never =>
      ctx.croak(`A table type takes no ${what}`, span.start, span.end);
    const constraint = (c: Constraint | ColumnAttribute): void => {
      if ("name" in c && c.name !== undefined && c.kind !== "index") refuse("named constraint", c.span);
      if (c.kind === "foreignKey") refuse("foreign key", c.span);
      if (c.kind === "check" && c.notForReplication) refuse("NOT FOR REPLICATION", c.span);
      // T8: CREATE TYPE … AS TABLE also refuses a key's or an index's ON (156), which DECLARE's reads.
      if (createType && (c.kind === "primaryKey" || c.kind === "unique" || c.kind === "index") && c.on !== undefined) {
        ctx.croak("A table type's constraints and indexes take no ON", c.span.start, c.span.end);
      }
    };
    for (const item of items) {
      if (item.kind === "column" || item.kind === "computedColumn") {
        // T8: CREATE TYPE … AS TABLE takes PERSISTED.
        if (item.kind === "computedColumn" && item.persisted && !createType) refuse("PERSISTED", item.span);
        for (const a of item.attributes) {
          if (a.kind === "sparse") refuse("SPARSE", a.span);
          else if (a.kind === "filestream") refuse("FILESTREAM", a.span);
          else if (a.kind === "identity" && a.notForReplication) refuse("NOT FOR REPLICATION", a.span);
          // T8: and ENCRYPTED (102), which DECLARE's reads.
          else if (a.kind === "encrypted" && createType) refuse("ENCRYPTED", a.span);
          else constraint(a);
        }
      } else if (item.kind !== "period") constraint(item);
    }
    return items;
  };

  return { create, alter, tableName, withList: (ctx, specs) => withList(ctx, specs), tableTypeItems };
};
