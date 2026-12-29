// MySQL's ALTER and other DDL (slices M7a and M7b): ALTER TABLE, DROP (every
// object but USER and ROLE, which `accounts.ts` reads, and PREPARE, which
// `session.ts` reads), TRUNCATE, RENAME TABLE, CREATE and ALTER DATABASE,
// CREATE and ALTER VIEW, and CREATE TRIGGER (after a DEFINER alone, or none;
// its body kept as written until M10, `body.ts`). Built by `grammar.ts` over
// `tables.ts`'s readers (columns, keys, table options, partitioning) and
// `select.ts`'s query rules.
//
// The parser accepts a text exactly when either server's grammar takes it
// (8.4 or 8.0). Spellings the digest keeps are kept as written (COLUMN, KEY or
// INDEX in DROP and RENAME, TABLE or TABLES, TO, AS or `=` after RENAME, LOCAL
// or NO_WRITE_TO_BINLOG, DEFAULT before a database option, STORAGE); what
// MySQL's lexer reads as one token folds (SCHEMA is DATABASE, CHAR SET is
// CHARACTER SET), and CHARSET folds to CHARACTER SET, as in the other
// statements. A key that ADD adds prints as CREATE TABLE prints it (INDEX as
// KEY), a fold the digest check declares.
//
// ALTER TABLE reads MySQL's `alter_list`: items separated by commas, each an
// action, a run of space-separated table options, or a modifier (ALGORITHM,
// LOCK, WITH or WITHOUT VALIDATION); then `PARTITION BY …` or `REMOVE
// PARTITIONING`, with no comma. A partition or tablespace command (DISCARD
// TABLESPACE, ADD PARTITION, …) stands alone: only modifiers may come before
// it, and nothing after it. ORDER BY takes every comma that follows it, so it
// ends the list.

import type { Span } from "@parser-kit/core";
import { type RawBody, readRawBody } from "./body";
import { type Query, readPlainString, tableBeforeParen as tableBefore } from "./select";
import {
  type ColumnDef,
  type DefaultValue,
  eatEquals,
  type PartitionDef,
  type Partitioning,
  readNameList,
  readOptionNumber,
  readTableName,
  type TableItem,
  type TableKey,
  type TableOption,
  type TableRules,
} from "./tables";
import {
  type Ctx,
  eatPunc,
  eatWord,
  expected,
  expectPunc,
  expectWord,
  isCharsetNameToken,
  isNameToken,
  isOp,
  isPunc,
  isWord,
  readCharsetName,
  readName,
  readPartAfterDot,
  readUser,
  type Tok,
  type User,
} from "./tokens";

/** `Omit` over each member of a union. */
type Without<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

const word = (tok: Tok | null, ...words: string[]): boolean => isWord(tok, ...words);
const punc = (tok: Tok | null, value: string): boolean => isPunc(tok, value);

// --- the AST ---

export type DdlStmt =
  | AlterTable
  | DropTable
  | DropIndex
  | DropView
  | DropDatabase
  | DropRoutine
  | DropTablespace
  | DropLogfileGroup
  | DropServer
  | DropSpatialReferenceSystem
  | DropResourceGroup
  | Truncate
  | RenameTable
  | CreateDatabase
  | AlterDatabase
  | CreateView
  | AlterView
  | CreateTrigger;

/** `ALTER TABLE name [items] [PARTITION BY … | REMOVE PARTITIONING]`. */
export interface AlterTable {
  kind: "alterTable";
  name: string[];
  /** The comma-separated items; a standalone command, when present, is the last (after modifiers only). */
  items: AlterItem[];
  partition?: Partitioning | { kind: "removePartitioning"; span: Span };
  span: Span;
}

/** `FIRST` or `AFTER column`, where ADD, CHANGE and MODIFY put a column. */
export type ColumnPlace = { first: true } | { after: string };

/** ALGORITHM or LOCK: DEFAULT or a name (lower case; `quoted` keeps a backticked one as written). */
export interface AlterModifier {
  kind: "algorithm" | "lock";
  value: string;
  quoted?: true;
  span: Span;
}

/** `ALL` or a list of partition names. */
export type PartitionNames = "all" | string[];

/** One ALTER TABLE item. `column` records a COLUMN keyword written where it is optional. */
export type AlterItem =
  | AlterModifier
  | ((
      | { kind: "addColumn"; column?: true; def: ColumnDef; place?: ColumnPlace }
      | { kind: "addColumns"; column?: true; items: TableItem[] }
      | { kind: "addKey"; key: TableKey }
      | { kind: "changeColumn"; column?: true; old: string; def: ColumnDef; place?: ColumnPlace }
      | { kind: "modifyColumn"; column?: true; def: ColumnDef; place?: ColumnPlace }
      | { kind: "dropColumn"; column?: true; name: string; behavior?: "restrict" | "cascade" }
      /** DROP FOREIGN KEY f, PRIMARY KEY, KEY k, INDEX k, CHECK c or CONSTRAINT c. */
      | {
          kind: "dropKey";
          what: "foreign key" | "primary key" | "key" | "index" | "check" | "constraint";
          name?: string;
        }
      /** ENABLE KEYS or DISABLE KEYS. */
      | { kind: "keys"; enable: boolean }
      | {
          kind: "alterColumn";
          column?: true;
          name: string;
          action: { set: DefaultValue } | { drop: true } | { visible: boolean };
        }
      | { kind: "alterIndex"; name: string; visible: boolean }
      | { kind: "alterCheck"; what: "check" | "constraint"; name: string; enforced: boolean }
      /** RENAME [TO | AS | =] table. */
      | { kind: "rename"; keyword?: "to" | "as" | "="; name: string[] }
      | { kind: "renameKey"; what: "key" | "index"; from: string; to: string }
      | { kind: "renameColumn"; from: string; to: string }
      /** CONVERT TO CHARACTER SET cs (null: DEFAULT) [COLLATE c]. */
      | { kind: "convertCharset"; charset: string | null; collate?: string }
      | { kind: "force" }
      | { kind: "orderBy"; items: { name: string[]; dir?: "asc" | "desc" }[] }
      /** Table options written one after another, no comma between. */
      | { kind: "tableOptions"; options: TableOption[] }
      | { kind: "validation"; with: boolean }
      // The standalone commands.
      /** DISCARD | IMPORT TABLESPACE, or DISCARD | IMPORT PARTITION names TABLESPACE. */
      | { kind: "tablespace"; action: "discard" | "import"; partitions?: PartitionNames }
      | { kind: "addPartition"; local?: "local" | "no_write_to_binlog"; definitions?: PartitionDef[]; count?: string }
      | { kind: "dropPartition"; names: string[] }
      /** REBUILD, OPTIMIZE, ANALYZE, REPAIR, CHECK or TRUNCATE PARTITION; `options` are CHECK's and REPAIR's. */
      | {
          kind: "partitionOp";
          op: "rebuild" | "optimize" | "analyze" | "repair" | "check" | "truncate";
          local?: "local" | "no_write_to_binlog";
          partitions: PartitionNames;
          options?: string[];
        }
      | { kind: "coalescePartition"; local?: "local" | "no_write_to_binlog"; count: string }
      | {
          kind: "reorganizePartition";
          local?: "local" | "no_write_to_binlog";
          into?: { names: string[]; definitions: PartitionDef[] };
        }
      | { kind: "exchangePartition"; name: string; table: string[]; validation?: boolean }
      /** SECONDARY_LOAD or SECONDARY_UNLOAD, with 8.4's `PARTITION (names)`. */
      | { kind: "secondaryLoad"; unload?: true; partitions?: string[] }
    ) & { span: Span });

/** The standalone commands' kinds. */
const STANDALONE = new Set([
  "tablespace",
  "addPartition",
  "dropPartition",
  "partitionOp",
  "coalescePartition",
  "reorganizePartition",
  "exchangePartition",
  "secondaryLoad",
]);
const MODIFIERS = new Set(["algorithm", "lock", "validation"]);

/** `DROP [TEMPORARY] {TABLE | TABLES} [IF EXISTS] t, … [RESTRICT | CASCADE]`. */
export interface DropTable {
  kind: "dropTable";
  temporary?: true;
  /** Written TABLES. */
  tables?: true;
  ifExists?: true;
  names: string[][];
  behavior?: "restrict" | "cascade";
  span: Span;
}

/** `DROP INDEX name ON table [ALGORITHM …] [LOCK …]`. */
export interface DropIndex {
  kind: "dropIndex";
  name: string;
  table: string[];
  /** ALGORITHM and LOCK, each at most once, in the order written. */
  tail: AlterModifier[];
  span: Span;
}

/** `DROP VIEW [IF EXISTS] v, … [RESTRICT | CASCADE]`. */
export interface DropView {
  kind: "dropView";
  ifExists?: true;
  names: string[][];
  behavior?: "restrict" | "cascade";
  span: Span;
}

/** `DROP {DATABASE | SCHEMA} [IF EXISTS] name`. */
export interface DropDatabase {
  kind: "dropDatabase";
  ifExists?: true;
  name: string;
  span: Span;
}

/** `DROP {FUNCTION | PROCEDURE | EVENT | TRIGGER} [IF EXISTS] [db.]name`. */
export interface DropRoutine {
  kind: "dropRoutine";
  object: "function" | "procedure" | "event" | "trigger";
  ifExists?: true;
  name: string[];
  span: Span;
}

/** A tablespace's or logfile group's DROP option: `[STORAGE] ENGINE [=] name`, WAIT or NO_WAIT. */
export type TablespaceOption =
  | { kind: "engine"; storage?: true; value: string; string?: true; span: Span }
  | { kind: "wait" | "no_wait"; span: Span };

/** `DROP [UNDO] TABLESPACE name [options]` (UNDO takes the engine only). */
export interface DropTablespace {
  kind: "dropTablespace";
  undo?: true;
  name: string;
  options: TablespaceOption[];
  span: Span;
}

/** `DROP LOGFILE GROUP name [options]`. */
export interface DropLogfileGroup {
  kind: "dropLogfileGroup";
  name: string;
  options: TablespaceOption[];
  span: Span;
}

/** `DROP SERVER [IF EXISTS] name`: a name or (`string`) a string. */
export interface DropServer {
  kind: "dropServer";
  ifExists?: true;
  name: string;
  string?: true;
  span: Span;
}

/** `DROP SPATIAL REFERENCE SYSTEM [IF EXISTS] n`: the number as written (`0x…` for hex). */
export interface DropSpatialReferenceSystem {
  kind: "dropSpatialReferenceSystem";
  ifExists?: true;
  id: string;
  span: Span;
}

/** `DROP RESOURCE GROUP name [FORCE]`. */
export interface DropResourceGroup {
  kind: "dropResourceGroup";
  name: string;
  force?: true;
  span: Span;
}

/** `TRUNCATE [TABLE] name`. */
export interface Truncate {
  kind: "truncate";
  table?: true;
  name: string[];
  span: Span;
}

/** `RENAME {TABLE | TABLES} a TO b, …`. */
export interface RenameTable {
  kind: "renameTable";
  tables?: true;
  pairs: { from: string[]; to: string[]; span: Span }[];
  span: Span;
}

/**
 * A database option: `[DEFAULT] CHARACTER SET [=] cs`, `[DEFAULT] COLLATE [=] c`, `[DEFAULT]
 * ENCRYPTION [=] 'Y'`, and ALTER DATABASE's `READ ONLY [=] {DEFAULT | 0 | 1}` (value null: DEFAULT).
 */
export type DatabaseOption =
  | { kind: "charset" | "collate" | "encryption"; default?: true; value: string; span: Span }
  | { kind: "readOnly"; value: string | null; span: Span };

/** `CREATE DATABASE [IF NOT EXISTS] name [options]`; SCHEMA folds to DATABASE. */
export interface CreateDatabase {
  kind: "createDatabase";
  ifNotExists?: true;
  name: string;
  options: DatabaseOption[];
  span: Span;
}

/** `ALTER DATABASE [name] options` (at least one). */
export interface AlterDatabase {
  kind: "alterDatabase";
  name?: string;
  options: DatabaseOption[];
  span: Span;
}

/** What CREATE VIEW and ALTER VIEW share. */
interface ViewBody {
  algorithm?: "undefined" | "merge" | "temptable";
  definer?: User;
  security?: "definer" | "invoker";
  name: string[];
  columns?: string[];
  query: Query;
  /** `WITH [CASCADED | LOCAL] CHECK OPTION`: `true` with neither word. */
  check?: true | "cascaded" | "local";
  span: Span;
}

/** `CREATE [OR REPLACE] [ALGORITHM = …] [DEFINER = user] [SQL SECURITY …] VIEW name [(cols)] AS query [WITH … CHECK OPTION]`. */
export interface CreateView extends ViewBody {
  kind: "createView";
  orReplace?: true;
}

/** `ALTER [ALGORITHM = …] [DEFINER = user] [SQL SECURITY …] VIEW …`. */
export interface AlterView extends ViewBody {
  kind: "alterView";
}

/**
 * `CREATE [DEFINER = user] TRIGGER [IF NOT EXISTS] [db.]name {BEFORE | AFTER} {INSERT | UPDATE | DELETE}
 * ON [db.]t FOR EACH ROW [{FOLLOWS | PRECEDES} other] body`. The body stays as written until M10.
 */
export interface CreateTrigger {
  kind: "createTrigger";
  definer?: User;
  ifNotExists?: true;
  name: string[];
  timing: "before" | "after";
  event: "insert" | "update" | "delete";
  table: string[];
  /** FOLLOWS or PRECEDES another trigger of the table: a name, or a string (`string`). */
  order?: { kind: "follows" | "precedes"; name: string; string?: true };
  body: RawBody;
  span: Span;
}

// --- the rules ---

export interface DdlBase {
  tables: TableRules;
  /**
   * A view's query: INTO only inside a query specification (`SELECT 1 INTO @a FROM t`, a check the
   * servers make later, 1350), never the trailing, query-level INTO (`… FROM t INTO @a`, a syntax error).
   */
  query: (ctx: Ctx) => Query;
  /** Whether a name token followed by `(` is MySQL's function token. */
  functionSymbol: (name: Tok, next: Tok | null) => boolean;
  /** HIGH_NOT_PRECEDENCE: its NOT is no NOT before ENFORCED. */
  highNot: boolean;
  /** The grammar's mode key (`modeKey`), which a trigger's body records. */
  modes: string;
}

export interface DdlRules {
  /** Whether the cursor is on a statement this file reads (ALTER, TRUNCATE, RENAME, or DROP but DROP PREPARE). */
  starts: (ctx: Ctx) => boolean;
  /** One of those statements. */
  statement: (ctx: Ctx) => DdlStmt;
  /** Whether the word after CREATE (at `ctx.peekAhead(1)`) leads one of CREATE's forms read here. */
  startsCreate: (ctx: Ctx) => boolean;
  /** CREATE DATABASE, CREATE VIEW or CREATE TRIGGER, the cursor after CREATE (`start` on it). */
  create: (ctx: Ctx, start: Span["start"]) => DdlStmt;
}

/** The objects DROP takes, for its message (USER and ROLE are `accounts.ts`'s, PREPARE `session.ts`'s). */
const DROP_OBJECTS =
  "TABLE, INDEX, VIEW, DATABASE, FUNCTION, PROCEDURE, EVENT, TRIGGER, TABLESPACE, UNDO TABLESPACE, LOGFILE GROUP, SERVER, SPATIAL REFERENCE SYSTEM, RESOURCE GROUP, USER, ROLE or PREPARE";
/** The words that may follow CREATE for a form read here. */
const CREATE_WORDS = ["database", "schema", "view", "or", "algorithm", "definer", "sql", "trigger"];

export const ddlRules = (base: DdlBase): DdlRules => {
  const { tables } = base;

  // --- small readers ---

  const ifExists = (ctx: Ctx): boolean => {
    if (!word(ctx.peek(), "if")) return false;
    ctx.next();
    expectWord(ctx, "exists");
    return true;
  };
  const behavior = (ctx: Ctx): "restrict" | "cascade" | undefined =>
    word(ctx.peek(), "restrict", "cascade") ? (ctx.next()!.value as "restrict" | "cascade") : undefined;
  const tableList = (ctx: Ctx): string[][] => {
    const names = [readTableName(ctx)];
    while (eatPunc(ctx, ",")) names.push(readTableName(ctx));
    return names;
  };
  /** `[LOCAL | NO_WRITE_TO_BINLOG]`. */
  const local = (ctx: Ctx): "local" | "no_write_to_binlog" | undefined =>
    word(ctx.peek(), "local", "no_write_to_binlog") ? (ctx.next()!.value as "local" | "no_write_to_binlog") : undefined;
  /** MySQL's `ident_string_list`: names, comma-separated. */
  const nameList = (ctx: Ctx, what: string): string[] => {
    const names = [readName(ctx, what)];
    while (eatPunc(ctx, ",")) names.push(readName(ctx, what));
    return names;
  };
  /** `ALL` or partition names. */
  const partitionNames = (ctx: Ctx): PartitionNames =>
    eatWord(ctx, "all") ? "all" : nameList(ctx, "a partition name");
  /** ALGORITHM or LOCK, the cursor on the word: `[=] {DEFAULT | name}`. */
  const modifier = (ctx: Ctx): AlterModifier => {
    const start = ctx.position();
    const kind = ctx.next()!.value as "algorithm" | "lock";
    eatEquals(ctx);
    const value = ctx.peek();
    if (eatWord(ctx, "default")) return { kind, value: "default", span: ctx.spanFrom(start) };
    if (value?.type === "qident") {
      ctx.next();
      return { kind, value: value.value, quoted: true, span: ctx.spanFrom(start) };
    }
    readName(ctx, kind === "algorithm" ? "an algorithm" : "a lock type");
    return { kind, value: value!.value, span: ctx.spanFrom(start) };
  };
  /** A charset name for CONVERT TO and the database options: a name or a string, no DEFAULT. */
  const charsetName = (ctx: Ctx, what: string): string => {
    const tok = ctx.peek();
    if (word(tok, "default") || !isCharsetNameToken(tok)) return expected(ctx, what);
    return readCharsetName(ctx);
  };
  /** CHARACTER SET, CHARSET or CHAR SET at the cursor: consumes it, or answers false. */
  const eatCharsetWords = (ctx: Ctx): boolean => {
    if (eatWord(ctx, "charset")) return true;
    if (word(ctx.peek(), "character", "char") && word(ctx.peekAhead(1), "set")) {
      ctx.next();
      ctx.next();
      return true;
    }
    return false;
  };

  // --- ALTER TABLE ---

  /** What may follow a column definition in ALTER TABLE: the next item, the end, a place or the partition tail. */
  const alterFollow = (ctx: Ctx): boolean => {
    const tok = ctx.peek();
    return tok === null || punc(tok, ",") || punc(tok, ";") || word(tok, "first", "after", "partition", "remove");
  };
  const COLUMN_FOLLOW = '",", FIRST, AFTER or the end of the statement';
  const place = (ctx: Ctx): ColumnPlace | undefined => {
    if (eatWord(ctx, "first")) return { first: true };
    if (eatWord(ctx, "after")) return { after: readName(ctx, "a column name") };
    return undefined;
  };
  const withPlace = <T extends object>(node: T, at: ColumnPlace | undefined): T =>
    at === undefined ? node : { ...node, place: at };

  /** One ALTER TABLE item at the cursor, or null when the cursor is on none. */
  const alterItem = (ctx: Ctx): AlterItem | null => {
    const start = ctx.position();
    const tok = ctx.peek();
    if (tok?.type !== "ident") return null;
    const done = (item: Without<Exclude<AlterItem, AlterModifier>, "span">): AlterItem =>
      ({ ...item, span: ctx.spanFrom(start) }) as AlterItem;
    switch (tok.value) {
      case "add": {
        ctx.next();
        if (word(ctx.peek(), "partition")) {
          ctx.next();
          const node: {
            kind: "addPartition";
            local?: "local" | "no_write_to_binlog";
            definitions?: PartitionDef[];
            count?: string;
          } = {
            kind: "addPartition",
          };
          const l = local(ctx);
          if (l !== undefined) node.local = l;
          if (punc(ctx.peek(), "(")) node.definitions = tables.readPartitionDefs(ctx);
          else if (eatWord(ctx, "partitions")) node.count = readOptionNumber(ctx, "real").text;
          return done(node);
        }
        const column = eatWord(ctx, "column");
        if (punc(ctx.peek(), "(")) {
          ctx.next();
          const items = [tables.readTableItem(ctx)];
          while (eatPunc(ctx, ",")) items.push(tables.readTableItem(ctx));
          expectPunc(ctx, ")");
          return done({ kind: "addColumns", ...(column && { column: true as const }), items });
        }
        if (!column && tables.startsKey(ctx)) return done({ kind: "addKey", key: tables.readKey(ctx) });
        const def = tables.readColumn(ctx, { follow: alterFollow, followWhat: COLUMN_FOLLOW });
        return done(withPlace({ kind: "addColumn", ...(column && { column: true as const }), def }, place(ctx)));
      }
      case "change": {
        ctx.next();
        const column = eatWord(ctx, "column");
        const old = readName(ctx, "a column name");
        const def = tables.readColumn(ctx, { follow: alterFollow, followWhat: COLUMN_FOLLOW, references: false });
        return done(
          withPlace({ kind: "changeColumn", ...(column && { column: true as const }), old, def }, place(ctx)),
        );
      }
      case "modify": {
        ctx.next();
        const column = eatWord(ctx, "column");
        const def = tables.readColumn(ctx, { follow: alterFollow, followWhat: COLUMN_FOLLOW, references: false });
        return done(withPlace({ kind: "modifyColumn", ...(column && { column: true as const }), def }, place(ctx)));
      }
      case "drop": {
        ctx.next();
        const next = ctx.peek();
        if (word(next, "partition")) {
          ctx.next();
          return done({ kind: "dropPartition", names: nameList(ctx, "a partition name") });
        }
        if (word(next, "foreign", "primary")) {
          ctx.next();
          expectWord(ctx, "key");
          if (next!.value === "primary") return done({ kind: "dropKey", what: "primary key" });
          return done({ kind: "dropKey", what: "foreign key", name: readName(ctx, "a foreign key name") });
        }
        if (word(next, "key", "index", "check", "constraint")) {
          ctx.next();
          const what = next!.value as "key" | "index" | "check" | "constraint";
          return done({
            kind: "dropKey",
            what,
            name: readName(ctx, what === "key" || what === "index" ? "an index name" : "a constraint name"),
          });
        }
        const column = eatWord(ctx, "column");
        const name = readName(ctx, "a column name");
        const b = behavior(ctx);
        return done({ kind: "dropColumn", ...(column && { column: true as const }), name, ...(b && { behavior: b }) });
      }
      case "disable":
      case "enable":
        ctx.next();
        expectWord(ctx, "keys");
        return done({ kind: "keys", enable: tok.value === "enable" });
      case "alter": {
        ctx.next();
        const next = ctx.peek();
        if (word(next, "index")) {
          ctx.next();
          const name = readName(ctx, "an index name");
          if (!word(ctx.peek(), "visible", "invisible")) return expected(ctx, "VISIBLE or INVISIBLE");
          return done({ kind: "alterIndex", name, visible: ctx.next()!.value === "visible" });
        }
        if (word(next, "check", "constraint")) {
          ctx.next();
          const name = readName(ctx, "a constraint name");
          let enforced = true;
          // HIGH_NOT_PRECEDENCE's NOT is no NOT here (`NOT ENFORCED` is a syntax error under it).
          if (word(ctx.peek(), "not") && !base.highNot) {
            ctx.next();
            enforced = false;
          }
          expectWord(ctx, "enforced");
          return done({ kind: "alterCheck", what: next!.value as "check" | "constraint", name, enforced });
        }
        const column = eatWord(ctx, "column");
        const name = readName(ctx, "a column name");
        const flag = column ? { column: true as const } : {};
        if (eatWord(ctx, "drop")) {
          expectWord(ctx, "default");
          return done({ kind: "alterColumn", ...flag, name, action: { drop: true } });
        }
        expectWord(ctx, "set");
        if (eatWord(ctx, "default")) {
          return done({ kind: "alterColumn", ...flag, name, action: { set: tables.readAlterDefault(ctx) } });
        }
        if (!word(ctx.peek(), "visible", "invisible")) return expected(ctx, "DEFAULT, VISIBLE or INVISIBLE");
        return done({ kind: "alterColumn", ...flag, name, action: { visible: ctx.next()!.value === "visible" } });
      }
      case "rename": {
        ctx.next();
        const next = ctx.peek();
        if (word(next, "key", "index")) {
          ctx.next();
          const from = readName(ctx, "an index name");
          expectWord(ctx, "to");
          return done({
            kind: "renameKey",
            what: next!.value as "key" | "index",
            from,
            to: readName(ctx, "an index name"),
          });
        }
        if (word(next, "column")) {
          ctx.next();
          const from = readName(ctx, "a column name");
          expectWord(ctx, "to");
          return done({ kind: "renameColumn", from, to: readName(ctx, "a column name") });
        }
        let keyword: "to" | "as" | "=" | undefined;
        if (word(next, "to", "as")) keyword = ctx.next()!.value as "to" | "as";
        else if (isOp(next, "=")) {
          ctx.next();
          keyword = "=";
        }
        const name = readTableName(ctx);
        return done({ kind: "rename", ...(keyword && { keyword }), name });
      }
      case "convert": {
        ctx.next();
        expectWord(ctx, "to");
        if (!eatCharsetWords(ctx)) return expected(ctx, "CHARACTER SET or CHARSET");
        const charset = eatWord(ctx, "default") ? null : charsetName(ctx, "a character set");
        const node: { kind: "convertCharset"; charset: string | null; collate?: string } = {
          kind: "convertCharset",
          charset,
        };
        if (eatWord(ctx, "collate")) node.collate = readCharsetName(ctx);
        return done(node);
      }
      case "force":
        ctx.next();
        return done({ kind: "force" });
      case "order": {
        ctx.next();
        expectWord(ctx, "by");
        const items: { name: string[]; dir?: "asc" | "desc" }[] = [];
        do {
          const name = [readName(ctx, "a column name")];
          while (name.length < 3 && eatPunc(ctx, ".")) name.push(readPartAfterDot(ctx));
          const dir = word(ctx.peek(), "asc", "desc") ? (ctx.next()!.value as "asc" | "desc") : undefined;
          items.push(dir === undefined ? { name } : { name, dir });
        } while (eatPunc(ctx, ","));
        return done({ kind: "orderBy", items });
      }
      case "algorithm":
      case "lock":
        return modifier(ctx);
      case "with":
      case "without":
        ctx.next();
        expectWord(ctx, "validation");
        return done({ kind: "validation", with: tok.value === "with" });
      case "discard":
      case "import": {
        ctx.next();
        const action = tok.value as "discard" | "import";
        if (eatWord(ctx, "tablespace")) return done({ kind: "tablespace", action });
        expectWord(ctx, "partition");
        const partitions = partitionNames(ctx);
        expectWord(ctx, "tablespace");
        return done({ kind: "tablespace", action, partitions });
      }
      case "rebuild":
      case "optimize":
      case "analyze":
      case "repair":
      case "check":
      case "truncate": {
        if (!word(ctx.peekAhead(1), "partition")) return null;
        ctx.next();
        ctx.next();
        const op = tok.value as "rebuild" | "optimize" | "analyze" | "repair" | "check" | "truncate";
        const node: Extract<AlterItem, { kind: "partitionOp" }> extends infer N ? Omit<N, "span"> : never = {
          kind: "partitionOp",
          op,
          partitions: "all",
        };
        if (op !== "check" && op !== "truncate") {
          const l = local(ctx);
          if (l !== undefined) node.local = l;
        }
        node.partitions = partitionNames(ctx);
        const allowed =
          op === "check"
            ? ["quick", "fast", "medium", "extended", "changed", "for"]
            : op === "repair"
              ? ["quick", "extended", "use_frm"]
              : [];
        const options: string[] = [];
        while (word(ctx.peek(), ...allowed)) {
          const option = ctx.next()!.value;
          if (option === "for") {
            expectWord(ctx, "upgrade");
            options.push("for upgrade");
          } else options.push(option);
        }
        if (options.length > 0) node.options = options;
        return done(node);
      }
      case "coalesce": {
        ctx.next();
        expectWord(ctx, "partition");
        const l = local(ctx);
        const count = readOptionNumber(ctx, "real").text;
        return done({ kind: "coalescePartition", ...(l && { local: l }), count });
      }
      case "reorganize": {
        ctx.next();
        expectWord(ctx, "partition");
        const l = local(ctx);
        const node: {
          kind: "reorganizePartition";
          local?: "local" | "no_write_to_binlog";
          into?: { names: string[]; definitions: PartitionDef[] };
        } = {
          kind: "reorganizePartition",
          ...(l && { local: l }),
        };
        if (isNameToken(ctx.peek())) {
          const names = nameList(ctx, "a partition name");
          expectWord(ctx, "into");
          node.into = { names, definitions: tables.readPartitionDefs(ctx) };
        }
        return done(node);
      }
      case "exchange": {
        ctx.next();
        expectWord(ctx, "partition");
        const name = readName(ctx, "a partition name");
        expectWord(ctx, "with");
        expectWord(ctx, "table");
        const table = readTableName(ctx);
        const node: { kind: "exchangePartition"; name: string; table: string[]; validation?: boolean } = {
          kind: "exchangePartition",
          name,
          table,
        };
        if (word(ctx.peek(), "with", "without")) {
          node.validation = ctx.next()!.value === "with";
          expectWord(ctx, "validation");
        }
        return done(node);
      }
      case "secondary_load":
      case "secondary_unload": {
        ctx.next();
        const node: { kind: "secondaryLoad"; unload?: true; partitions?: string[] } = { kind: "secondaryLoad" };
        if (tok.value === "secondary_unload") node.unload = true;
        // 8.4's `PARTITION (names)`.
        if (eatWord(ctx, "partition")) {
          expectPunc(ctx, "(");
          node.partitions = nameList(ctx, "a partition name");
          expectPunc(ctx, ")");
        }
        return done(node);
      }
      default: {
        const first = tables.readTableOption(ctx);
        if (first === null) return null;
        const options = [first];
        for (let next = tables.readTableOption(ctx); next !== null; next = tables.readTableOption(ctx)) {
          options.push(next);
        }
        return done({ kind: "tableOptions", options });
      }
    }
  };

  const readAlterTable = (ctx: Ctx, start: Span["start"]): AlterTable => {
    expectWord(ctx, "table");
    const name = readTableName(ctx);
    const items: AlterItem[] = [];
    const node: Omit<AlterTable, "span"> = { kind: "alterTable", name, items };
    const atEnd = () => ctx.peek() === null || punc(ctx.peek(), ";");
    let standalone = false;
    if (!atEnd() && !word(ctx.peek(), "partition", "remove")) {
      do {
        const at = ctx.position();
        const item = alterItem(ctx);
        if (item === null) return expected(ctx, "an ALTER TABLE action");
        if (STANDALONE.has(item.kind)) {
          // Only ALGORITHM, LOCK and VALIDATION may come before a standalone command, and nothing after it.
          if (items.some((i) => !MODIFIERS.has(i.kind))) {
            return ctx.croak(`${describeItem(item)} can't follow other ALTER TABLE actions`, at, ctx.position());
          }
          standalone = true;
        }
        items.push(item);
        // ORDER BY takes every comma after it.
        if (standalone || item.kind === "orderBy") break;
      } while (eatPunc(ctx, ","));
    }
    if (!standalone) {
      if (word(ctx.peek(), "partition")) node.partition = tables.readPartitioning(ctx);
      else if (word(ctx.peek(), "remove")) {
        const at = ctx.position();
        ctx.next();
        expectWord(ctx, "partitioning");
        node.partition = { kind: "removePartitioning", span: ctx.spanFrom(at) };
      }
    }
    return { ...node, span: ctx.spanFrom(start) };
  };

  // --- DROP ---

  /** `[STORAGE] ENGINE [=] name`, WAIT or NO_WAIT, with optional commas between (`undo`: the engine only). */
  const tablespaceOptions = (ctx: Ctx, undo: boolean): TablespaceOption[] => {
    const options: TablespaceOption[] = [];
    const one = (): TablespaceOption | null => {
      const start = ctx.position();
      const tok = ctx.peek();
      if (!undo && word(tok, "wait", "no_wait")) {
        ctx.next();
        return { kind: tok!.value as "wait" | "no_wait", span: ctx.spanFrom(start) };
      }
      const storage = word(tok, "storage") && word(ctx.peekAhead(1), "engine");
      if (!storage && !word(tok, "engine")) return null;
      if (storage) ctx.next();
      ctx.next();
      eatEquals(ctx);
      const value = ctx.peek();
      const node: Extract<TablespaceOption, { kind: "engine" }> extends infer N ? Omit<N, "span"> : never = {
        kind: "engine",
        value: "",
        ...(storage && { storage: true as const }),
      };
      if (value?.type === "string") {
        ctx.next();
        node.value = value.value;
        node.string = true;
      } else node.value = readName(ctx, "an engine name");
      return { ...node, span: ctx.spanFrom(start) };
    };
    for (let option = one(); option !== null; ) {
      options.push(option);
      if (punc(ctx.peek(), ",")) {
        ctx.next();
        option = one();
        if (option === null) return expected(ctx, undo ? "ENGINE" : "ENGINE, WAIT or NO_WAIT");
      } else option = one();
    }
    return options;
  };

  const readDrop = (ctx: Ctx, start: Span["start"]): DdlStmt => {
    expectWord(ctx, "drop");
    const tok = ctx.peek();
    const finish = (node: Without<DdlStmt, "span">): DdlStmt => ({ ...node, span: ctx.spanFrom(start) }) as DdlStmt;
    if (word(tok, "temporary", "table", "tables")) {
      const temporary = eatWord(ctx, "temporary");
      const which = ctx.peek();
      if (!word(which, "table", "tables")) return expected(ctx, "TABLE or TABLES");
      ctx.next();
      const exists = ifExists(ctx);
      const names = tableList(ctx);
      const b = behavior(ctx);
      return finish({
        kind: "dropTable",
        ...(temporary && { temporary: true as const }),
        ...(which!.value === "tables" && { tables: true as const }),
        ...(exists && { ifExists: true as const }),
        names,
        ...(b && { behavior: b }),
      });
    }
    switch (tok?.type === "ident" ? tok.value : "") {
      case "index": {
        ctx.next();
        const name = readName(ctx, "an index name");
        expectWord(ctx, "on");
        const table = readTableName(ctx);
        const tail: AlterModifier[] = [];
        while (word(ctx.peek(), "algorithm", "lock") && !tail.some((m) => m.kind === ctx.peek()!.value)) {
          tail.push(modifier(ctx));
        }
        return finish({ kind: "dropIndex", name, table, tail });
      }
      case "view": {
        ctx.next();
        const exists = ifExists(ctx);
        const names = tableList(ctx);
        const b = behavior(ctx);
        return finish({
          kind: "dropView",
          ...(exists && { ifExists: true as const }),
          names,
          ...(b && { behavior: b }),
        });
      }
      case "database":
      case "schema": {
        ctx.next();
        const exists = ifExists(ctx);
        return finish({
          kind: "dropDatabase",
          ...(exists && { ifExists: true as const }),
          name: readName(ctx, "a database name"),
        });
      }
      case "function":
      case "procedure":
      case "event":
      case "trigger": {
        ctx.next();
        const exists = ifExists(ctx);
        const name = [readName(ctx, `a ${tok!.value} name`)];
        if (eatPunc(ctx, ".")) name.push(readPartAfterDot(ctx));
        return finish({
          kind: "dropRoutine",
          object: tok!.value as DropRoutine["object"],
          ...(exists && { ifExists: true as const }),
          name,
        });
      }
      case "undo":
      case "tablespace": {
        const undo = eatWord(ctx, "undo");
        expectWord(ctx, "tablespace");
        const name = readName(ctx, "a tablespace name");
        return finish({
          kind: "dropTablespace",
          ...(undo && { undo: true as const }),
          name,
          options: tablespaceOptions(ctx, undo),
        });
      }
      case "logfile": {
        ctx.next();
        expectWord(ctx, "group");
        const name = readName(ctx, "a logfile group name");
        return finish({ kind: "dropLogfileGroup", name, options: tablespaceOptions(ctx, false) });
      }
      case "server": {
        ctx.next();
        const exists = ifExists(ctx);
        const value = ctx.peek();
        if (value?.type === "string") {
          ctx.next();
          return finish({
            kind: "dropServer",
            ...(exists && { ifExists: true as const }),
            name: value.value,
            string: true,
          });
        }
        return finish({
          kind: "dropServer",
          ...(exists && { ifExists: true as const }),
          name: readName(ctx, "a server name"),
        });
      }
      case "spatial": {
        ctx.next();
        expectWord(ctx, "reference");
        expectWord(ctx, "system");
        const exists = ifExists(ctx);
        return finish({
          kind: "dropSpatialReferenceSystem",
          ...(exists && { ifExists: true as const }),
          id: readOptionNumber(ctx, "real").text,
        });
      }
      case "resource": {
        ctx.next();
        expectWord(ctx, "group");
        const name = readName(ctx, "a resource group name");
        return finish({ kind: "dropResourceGroup", name, ...(eatWord(ctx, "force") && { force: true as const }) });
      }
      default:
        return expected(ctx, DROP_OBJECTS);
    }
  };

  // --- DATABASE ---

  const ternary = (ctx: Ctx): string | null => {
    eatEquals(ctx);
    if (eatWord(ctx, "default")) return null;
    const tok = ctx.peek();
    if (tok?.type !== "number" && tok?.type !== "hexstring") return expected(ctx, "0, 1 or DEFAULT");
    const at = ctx.position();
    const { text, value } = readOptionNumber(ctx, "ulong");
    if (value > 1n) return ctx.croak(`Expected 0, 1 or DEFAULT but found "${tok.value}"`, at, ctx.position());
    return text;
  };
  /** One database option at the cursor, or null (`alter`: READ ONLY too). */
  const databaseOption = (ctx: Ctx, alter: boolean): DatabaseOption | null => {
    const start = ctx.position();
    if (alter && word(ctx.peek(), "read") && word(ctx.peekAhead(1), "only")) {
      ctx.next();
      ctx.next();
      return { kind: "readOnly", value: ternary(ctx), span: ctx.spanFrom(start) };
    }
    const dflt = word(ctx.peek(), "default");
    const at = dflt ? 1 : 0;
    const next = ctx.peekAhead(at);
    const flag = dflt ? { default: true as const } : {};
    if (word(next, "collate")) {
      if (dflt) ctx.next();
      ctx.next();
      eatEquals(ctx);
      return { kind: "collate", ...flag, value: charsetName(ctx, "a collation"), span: ctx.spanFrom(start) };
    }
    if (word(next, "encryption")) {
      if (dflt) ctx.next();
      ctx.next();
      eatEquals(ctx);
      return { kind: "encryption", ...flag, value: readPlainString(ctx), span: ctx.spanFrom(start) };
    }
    if (word(next, "charset") || (word(next, "character", "char") && word(ctx.peekAhead(at + 1), "set"))) {
      if (dflt) ctx.next();
      eatCharsetWords(ctx);
      eatEquals(ctx);
      return { kind: "charset", ...flag, value: charsetName(ctx, "a character set"), span: ctx.spanFrom(start) };
    }
    if (dflt) return expected(ctx, "CHARACTER SET, CHARSET, COLLATE or ENCRYPTION");
    return null;
  };
  const databaseOptions = (ctx: Ctx, alter: boolean): DatabaseOption[] => {
    const options: DatabaseOption[] = [];
    for (let option = databaseOption(ctx, alter); option !== null; option = databaseOption(ctx, alter)) {
      options.push(option);
    }
    return options;
  };

  // --- views ---

  /**
   * CREATE's or ALTER's view prefix and body, the cursor after OR REPLACE (when written), or after a
   * DEFINER that CREATE read already (`definer`), when TRIGGER didn't follow it.
   */
  const readView = (ctx: Ctx, start: Span["start"], create: { orReplace: boolean } | null, definer?: User): DdlStmt => {
    const node = {} as Omit<ViewBody, "span" | "name" | "query">;
    if (definer !== undefined) node.definer = definer;
    else if (word(ctx.peek(), "algorithm")) {
      ctx.next();
      if (!isOp(ctx.peek(), "=")) return expected(ctx, '"="');
      ctx.next();
      if (!word(ctx.peek(), "undefined", "merge", "temptable")) return expected(ctx, "UNDEFINED, MERGE or TEMPTABLE");
      node.algorithm = ctx.next()!.value as ViewBody["algorithm"];
    }
    if (definer === undefined && word(ctx.peek(), "definer")) node.definer = readDefiner(ctx);
    if (word(ctx.peek(), "sql")) {
      ctx.next();
      expectWord(ctx, "security");
      if (!word(ctx.peek(), "definer", "invoker")) return expected(ctx, "DEFINER or INVOKER");
      node.security = ctx.next()!.value as "definer" | "invoker";
    }
    // After a DEFINER alone, CREATE takes TRIGGER too.
    if (definer !== undefined && node.security === undefined && !word(ctx.peek(), "view")) {
      return expected(ctx, "VIEW or TRIGGER");
    }
    expectWord(ctx, "view");
    const name = tableBefore(ctx, base.functionSymbol);
    const body: Omit<ViewBody, "span"> = { ...node, name, query: undefined as unknown as Query };
    if (punc(ctx.peek(), "(")) body.columns = readNameList(ctx);
    expectWord(ctx, "as");
    body.query = base.query(ctx);
    if (word(ctx.peek(), "with")) {
      ctx.next();
      if (word(ctx.peek(), "cascaded", "local")) body.check = ctx.next()!.value as "cascaded" | "local";
      else body.check = true;
      expectWord(ctx, "check");
      expectWord(ctx, "option");
    }
    const span = ctx.spanFrom(start);
    if (create === null) return { kind: "alterView", ...body, span };
    return { kind: "createView", ...(create.orReplace && { orReplace: true as const }), ...body, span };
  };

  /** `DEFINER = user`, the cursor on DEFINER. */
  const readDefiner = (ctx: Ctx): User => {
    ctx.next();
    if (!isOp(ctx.peek(), "=")) return expected(ctx, '"="');
    ctx.next();
    return readUser(ctx);
  };

  // --- triggers ---

  /** CREATE TRIGGER, the cursor on TRIGGER (`definer`: read before it). */
  const readTrigger = (ctx: Ctx, start: Span["start"], definer: User | undefined): CreateTrigger => {
    expectWord(ctx, "trigger");
    let ifNotExists = false;
    if (eatWord(ctx, "if")) {
      expectWord(ctx, "not");
      expectWord(ctx, "exists");
      ifNotExists = true;
    }
    const name = [readName(ctx, "a trigger name")];
    if (eatPunc(ctx, ".")) name.push(readPartAfterDot(ctx));
    if (!word(ctx.peek(), "before", "after")) return expected(ctx, "BEFORE or AFTER");
    const timing = ctx.next()!.value as CreateTrigger["timing"];
    if (!word(ctx.peek(), "insert", "update", "delete")) return expected(ctx, "INSERT, UPDATE or DELETE");
    const event = ctx.next()!.value as CreateTrigger["event"];
    expectWord(ctx, "on");
    const table = readTableName(ctx);
    expectWord(ctx, "for");
    expectWord(ctx, "each");
    expectWord(ctx, "row");
    let order: CreateTrigger["order"];
    if (word(ctx.peek(), "follows", "precedes")) {
      const kind = ctx.next()!.value as "follows" | "precedes";
      const other = ctx.peek();
      if (other?.type === "string") {
        ctx.next();
        order = { kind, name: other.value, string: true };
      } else order = { kind, name: readName(ctx, "a trigger name") };
    }
    // A trigger name is one part after FOLLOWS (`FOLLOWS db.o` is a syntax error), and no body starts with `.`.
    if (punc(ctx.peek(), ".")) return expected(ctx, "a trigger body");
    const body = readRawBody(ctx, base.modes);
    return {
      kind: "createTrigger",
      ...(definer !== undefined && { definer }),
      ...(ifNotExists && { ifNotExists: true as const }),
      name,
      timing,
      event,
      table,
      ...(order !== undefined && { order }),
      body,
      span: ctx.spanFrom(start),
    };
  };

  // --- CREATE ---

  const create = (ctx: Ctx, start: Span["start"]): DdlStmt => {
    if (word(ctx.peek(), "database", "schema")) {
      ctx.next();
      let ifNotExists = false;
      if (eatWord(ctx, "if")) {
        expectWord(ctx, "not");
        expectWord(ctx, "exists");
        ifNotExists = true;
      }
      const name = readName(ctx, "a database name");
      const options = databaseOptions(ctx, false);
      return {
        kind: "createDatabase",
        ...(ifNotExists && { ifNotExists: true as const }),
        name,
        options,
        span: ctx.spanFrom(start),
      };
    }
    if (word(ctx.peek(), "trigger")) return readTrigger(ctx, start, undefined);
    // A DEFINER alone may lead TRIGGER; OR REPLACE, ALGORITHM and SQL SECURITY lead only VIEW.
    if (word(ctx.peek(), "definer")) {
      const definer = readDefiner(ctx);
      if (word(ctx.peek(), "trigger")) return readTrigger(ctx, start, definer);
      return readView(ctx, start, { orReplace: false }, definer);
    }
    let orReplace = false;
    if (eatWord(ctx, "or")) {
      expectWord(ctx, "replace");
      orReplace = true;
    }
    return readView(ctx, start, { orReplace });
  };

  // --- ALTER, TRUNCATE, RENAME ---

  const readAlter = (ctx: Ctx, start: Span["start"]): DdlStmt => {
    expectWord(ctx, "alter");
    const tok = ctx.peek();
    if (word(tok, "table")) return readAlterTable(ctx, start);
    if (word(tok, "database", "schema")) {
      ctx.next();
      // The name is optional; a word the name rule takes is the name (`ALTER DATABASE charset CHARSET x`).
      const name = isNameToken(ctx.peek()) ? readName(ctx, "a database name") : undefined;
      const options = databaseOptions(ctx, true);
      if (options.length === 0) return expected(ctx, "a database option");
      return { kind: "alterDatabase", ...(name !== undefined && { name }), options, span: ctx.spanFrom(start) };
    }
    if (word(tok, "view", "algorithm", "definer", "sql")) return readView(ctx, start, null);
    return expected(ctx, "TABLE, DATABASE, VIEW or USER");
  };

  const statement = (ctx: Ctx): DdlStmt => {
    const start = ctx.position();
    const tok = ctx.peek()!;
    switch (tok.value) {
      case "alter":
        return readAlter(ctx, start);
      case "truncate": {
        ctx.next();
        const table = eatWord(ctx, "table");
        return {
          kind: "truncate",
          ...(table && { table: true as const }),
          name: readTableName(ctx),
          span: ctx.spanFrom(start),
        };
      }
      case "rename": {
        ctx.next();
        const which = ctx.peek();
        if (!word(which, "table", "tables")) return expected(ctx, "TABLE, TABLES or USER");
        ctx.next();
        const pairs: RenameTable["pairs"] = [];
        do {
          const at = ctx.position();
          const from = readTableName(ctx);
          expectWord(ctx, "to");
          pairs.push({ from, to: readTableName(ctx), span: ctx.spanFrom(at) });
        } while (eatPunc(ctx, ","));
        return {
          kind: "renameTable",
          ...(which!.value === "tables" && { tables: true as const }),
          pairs,
          span: ctx.spanFrom(start),
        };
      }
      default:
        return readDrop(ctx, start);
    }
  };

  return {
    starts: (ctx) => {
      const tok = ctx.peek();
      return word(tok, "alter", "truncate", "rename") || (word(tok, "drop") && !word(ctx.peekAhead(1), "prepare"));
    },
    statement,
    startsCreate: (ctx) => word(ctx.peekAhead(1), ...CREATE_WORDS),
    create,
  };
};

/** An item's name in messages. */
const describeItem = (item: AlterItem): string => {
  switch (item.kind) {
    case "tablespace":
      return `${item.action.toUpperCase()} TABLESPACE`;
    case "addPartition":
      return "ADD PARTITION";
    case "dropPartition":
      return "DROP PARTITION";
    case "partitionOp":
      return `${item.op.toUpperCase()} PARTITION`;
    case "coalescePartition":
      return "COALESCE PARTITION";
    case "reorganizePartition":
      return "REORGANIZE PARTITION";
    case "exchangePartition":
      return "EXCHANGE PARTITION";
    case "secondaryLoad":
      return item.unload ? "SECONDARY_UNLOAD" : "SECONDARY_LOAD";
    default:
      return item.kind;
  }
};
