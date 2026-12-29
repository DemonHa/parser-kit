// The oracle's decisions that need no server (oracle.test.ts): how a PREPARE refusal is classed,
// which tables a table statement needs created first for the execution check, which queries
// the result check can compare and in what order, and which DML statements the effect check can
// run. Apart from the oracle test, so the suite holds them to cases without a server
// (oracle-fixtures.test.ts).

import { createInputStream } from "@parser-kit/core";
import type { Update } from "../../src/mysql/dml";
import type { Expr } from "../../src/mysql/grammar";
import { createMysqlLexer } from "../../src/mysql/lexer";
import type { Over, Query, QueryBody, Select, WindowSpec } from "../../src/mysql/select";
import type { Stmt } from "../../src/mysql/tables";
import { modeFlags } from "./oracle-corpus";

/** Whether a text holds a `?` placeholder, as MySQL's lexer reads it under the mode. */
export const holdsPlaceholder = (sql: string, mode: string): boolean => {
  const stream = createMysqlLexer(modeFlags(mode)).parseLexer.tokenize(createInputStream(sql));
  try {
    for (let token = stream.next(); token !== null; token = stream.next()) if (token.type === "param") return true;
  } catch {
    return false;
  }
  return false;
};

/** A PREPARE error that means the grammar refused the text. */
const SYNTAX_ERRORS = new Set([1064, 1149]);
/** PREPARE's answer for a statement it parsed but can't prepare. */
const NOT_PREPARABLE = 1295;

/**
 * The class of a PREPARE refusal: a syntax error, or a check with its errno. PREPARE parses before it
 * refuses a statement it can't prepare (1295): a syntax error or a parse-time check comes first. So
 * for a text holding a `?` (`placeholder`: classed by PREPARE alone) 1295 is a check after the parse;
 * after a digest refusal it means PREPARE parsed what the digest's parse refused, and this throws.
 */
export const classOfRefusal = (
  errno: number,
  what: string,
  placeholder: boolean,
): { status: "rejected" } | { status: "invalid"; errno: number } => {
  if (SYNTAX_ERRORS.has(errno)) return { status: "rejected" };
  if (errno === NOT_PREPARABLE && !placeholder) {
    throw new Error(`${what}: the digest refused it but PREPARE parsed it (1295, not preparable)`);
  }
  return { status: "invalid", errno };
};

/** Whether a tree names the table `u` anywhere: a FROM, `TABLE u`, a subquery, a foreign key or LIKE. */
const namesU = (node: unknown): boolean => {
  if (Array.isArray(node)) return node.some(namesU);
  if (node === null || typeof node !== "object") return false;
  const n = node as Record<string, unknown>;
  const isU = (parts: unknown) => Array.isArray(parts) && parts.length === 1 && parts[0] === "u";
  if ((n.kind === "table" || n.kind === "tableQuery") && isU(n.name)) return true;
  if (n.kind === "createTableLike" && isU(n.like)) return true;
  // A foreign key's or a column's REFERENCES.
  if ("columns" in n && "actions" in n && isU(n.table)) return true;
  return Object.entries(n).some(([key, value]) => key !== "span" && namesU(value));
};

/** The databases that exist on the oracle's servers: the execution check never runs a statement naming one. */
const NONEXISTENT_DATABASES = new Set(["db", "select"]);

/**
 * The first database a statement names, by qualifier, that may exist on the servers (anything but the
 * nonexistent `db` and `select`), or null. The execution check runs every accepted row as the oracle
 * user, who may change `oracle`, `oracle_ddl` and `oracle_query`: a DDL statement naming one of them
 * (`DROP TABLE oracle_query.t`) would change tables outside the scratch database, so it isn't run.
 */
export const namesOtherDatabase = (stmt: Stmt): string | null => {
  let found: string | null = null;
  const qualifier = (value: unknown): void => {
    if (found !== null || !Array.isArray(value) || value.length < 2 || typeof value[0] !== "string") return;
    if (!NONEXISTENT_DATABASES.has(value[0].toLowerCase())) found = value[0];
  };
  const visit = (node: unknown): void => {
    if (found !== null || node === null || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    const n = node as Record<string, unknown>;
    // A trigger's body is kept as written: any qualifier in it (but NEW, OLD and the nonexistent ones).
    if (n.kind === "rawBody" && typeof n.text === "string") {
      found = bodyQualifier(n.text);
      return;
    }
    // A grant level: `*.*` is every database; `x.*` and `x.t` name `x`.
    if ((n.kind === "grant" || n.kind === "revoke") && typeof n.level === "object" && n.level !== null) {
      const database = (n.level as { database?: { star?: true; name?: string } }).database;
      if (database?.star) found = "*";
      else if (database?.name !== undefined && !NONEXISTENT_DATABASES.has(database.name.toLowerCase())) {
        found = database.name;
      }
      if (found !== null) return;
    }
    // ALTER TABLE's ORDER BY names columns: only a three-part name (`db.t.a`) names a database.
    if (n.kind === "orderBy" && Array.isArray(n.items)) {
      for (const item of n.items as { name: string[] }[]) if (item.name.length === 3) qualifier(item.name);
      return;
    }
    for (const key of ["name", "table", "from", "to", "like"]) qualifier(n[key]);
    // DROP's lists, and a MERGE table's UNION option.
    for (const key of ["names", "tables"])
      if (Array.isArray(n[key])) for (const name of n[key] as unknown[]) qualifier(name);
    // A column reference `db.t.a` names a database too.
    if (n.kind === "name" && Array.isArray(n.parts) && n.parts.length === 3) qualifier(n.parts);
    for (const [key, value] of Object.entries(n)) if (key !== "span") visit(value);
  };
  visit(stmt);
  return found;
};

/** The parts before a `.` that a trigger body may name: NEW and OLD rows, and the nonexistent databases. */
const BODY_QUALIFIERS = new Set(["new", "old", ...NONEXISTENT_DATABASES]);

/**
 * The first qualifier a trigger body names that may be a real database, or null. The body is text until
 * M10, so this reads it as text: any name before a `.`, bare, backticked or double-quoted (a name under
 * ANSI_QUOTES; a table alias or a string too: refusing more than needed is safe), but NEW, OLD, `db`
 * and `select`.
 */
export const bodyQualifier = (text: string): string | null => {
  for (const match of text.matchAll(/([A-Za-z_$][\w$]*|`(?:[^`]|``)+`|"(?:[^"]|"")+")\s*\.\s*[A-Za-z_$`"*]/g)) {
    const quote = match[1]![0];
    const part = quote === "`" || quote === '"' ? match[1]!.slice(1, -1).replaceAll(quote + quote, quote) : match[1]!;
    if (!BODY_QUALIFIERS.has(part.toLowerCase())) return part;
  }
  return null;
};

/** What the execution check shows after a statement: a table, a view, or the scratch database's tables. */
export type Show = { table: string } | { view: string } | { list: true; table?: string };

/** A plain table fixture of the given name, with one row: three INT columns `a`, `b`, `c`. */
const plainTable = (name: string): string[] => {
  const quoted = name === "t" ? "t" : `\`${name.replace(/`/g, "``")}\``;
  return [`CREATE TABLE ${quoted} (a INT, b INT, c INT)`, `INSERT INTO ${quoted} VALUES (1, 2, 3)`];
};
/** The tables a query reads, unqualified: `FROM t`, `JOIN u`, `TABLE t`. */
const tablesRead = (node: unknown, into: Set<string>): Set<string> => {
  if (Array.isArray(node)) for (const item of node) tablesRead(item, into);
  else if (node !== null && typeof node === "object") {
    const n = node as Record<string, unknown>;
    if ((n.kind === "table" || n.kind === "tableQuery") && Array.isArray(n.name) && n.name.length === 1) {
      into.add(n.name[0] as string);
    }
    for (const [key, value] of Object.entries(n)) if (key !== "span") tablesRead(value, into);
  }
  return into;
};
/** Fixtures for unqualified table names, `u` the shared FK target, each made once. */
const tableFixtures = (names: Iterable<string>, made: Set<string>): string[] => {
  const out: string[] = [];
  for (const name of names) {
    if (made.has(name)) continue;
    made.add(name);
    out.push(...(name === "u" ? ["CREATE TABLE u (b INT PRIMARY KEY)"] : plainTable(name)));
  }
  return out;
};

/** The table the execution check runs ALTER TABLE on: `a` and `c` columns, a key `k`, a check `c`, a foreign key `f`. */
export const alterFixture = (stmt: Extract<Stmt, { kind: "alterTable" }>): string[] => {
  const name = stmt.name.at(-1)!;
  const table = name === "t" ? "t" : `\`${name.replace(/`/g, "``")}\``;
  const partitioned = stmt.items.some(
    (item) =>
      [
        "addPartition",
        "dropPartition",
        "partitionOp",
        "coalescePartition",
        "reorganizePartition",
        "exchangePartition",
      ].includes(item.kind) ||
      (item.kind === "tablespace" && item.partitions !== undefined),
  );
  const foreign = stmt.items.some((item) => item.kind === "dropKey" && item.what === "foreign key");
  return [
    `CREATE TABLE ${table} (a INT, c INT, KEY k (a), CONSTRAINT c CHECK (c > 0)${
      foreign ? ", CONSTRAINT f FOREIGN KEY (a) REFERENCES u (b)" : ""
    })${partitioned ? " PARTITION BY RANGE (a) (PARTITION p0 VALUES LESS THAN (10), PARTITION p1 VALUES LESS THAN (20))" : ""}`,
  ];
};

/**
 * The fixtures a table statement needs, and what to show after it; null for a statement the table check
 * doesn't run: a query, a statement that changes server state beyond the scratch database (databases,
 * routines, tablespaces, servers, resource groups, session statements), and any statement that names a
 * database that may exist (`namesOtherDatabase`). Triggers and account statements (M7b) are null here
 * too: `triggerFixturesOf` and `accountFixturesOf` serve their own checks.
 */
export const fixturesOf = (stmt: Stmt): { fixtures: string[]; show: Show } | null => {
  if (namesOtherDatabase(stmt) !== null) return null;
  const fixtures: string[] = [];
  const made = new Set<string>();
  if (namesU(stmt)) {
    fixtures.push("CREATE TABLE u (b INT PRIMARY KEY)");
    made.add("u");
  }
  const one = (parts: readonly string[]): string[] => (parts.length === 1 ? [parts[0]!] : []);
  switch (stmt.kind) {
    case "createIndex": {
      // The table the index is on, by its own name (`t`, or `count` in `CREATE INDEX i ON count (a)`).
      const name = stmt.table.at(-1)!;
      const table = name === "t" ? "t" : `\`${name.replace(/`/g, "``")}\``;
      fixtures.push(
        stmt.type === "fulltext"
          ? `CREATE TABLE ${table} (a TEXT, body TEXT)`
          : stmt.type === "spatial"
            ? `CREATE TABLE ${table} (a POINT NOT NULL SRID 0)`
            : `CREATE TABLE ${table} (a INT, b INT, c TEXT, user_id INT, status VARCHAR(20), total INT)`,
      );
      return { fixtures, show: { table: stmt.table.at(-1)! } };
    }
    case "createTable":
    case "createTableLike":
      return { fixtures, show: { table: stmt.name.at(-1)! } };
    case "alterTable": {
      // The foreign key `f` to drop references u.
      if (stmt.items.some((item) => item.kind === "dropKey" && item.what === "foreign key")) {
        fixtures.push(...tableFixtures(["u"], made));
      }
      fixtures.push(...alterFixture(stmt));
      made.add(stmt.name.at(-1)!);
      // EXCHANGE PARTITION's other table.
      for (const item of stmt.items)
        if (item.kind === "exchangePartition") fixtures.push(...tableFixtures(one(item.table), made));
      // After RENAME, the table goes by its last new name.
      const renamed = stmt.items.filter((item) => item.kind === "rename").at(-1);
      return { fixtures, show: { table: renamed === undefined ? stmt.name.at(-1)! : renamed.name.at(-1)! } };
    }
    case "dropTable":
      // DROP TEMPORARY TABLE gets a permanent table: a printed form that lost TEMPORARY would drop it.
      fixtures.push(...tableFixtures(stmt.names.flatMap(one), made));
      return { fixtures, show: { list: true } };
    case "truncate":
      fixtures.push(...tableFixtures(one(stmt.name), made));
      return { fixtures, show: { list: true } };
    case "renameTable":
      fixtures.push(
        ...tableFixtures(
          stmt.pairs.flatMap((pair) => one(pair.from)),
          made,
        ),
      );
      return { fixtures, show: { list: true } };
    case "dropIndex": {
      const table = stmt.table.at(-1)!;
      const quoted = table === "t" ? "t" : `\`${table.replace(/`/g, "``")}\``;
      // The index to drop: the primary key is the index named PRIMARY.
      const index =
        stmt.name.toUpperCase() === "PRIMARY" ? "PRIMARY KEY (b)" : `KEY \`${stmt.name.replace(/`/g, "``")}\` (b)`;
      if (stmt.table.length === 1) fixtures.push(`CREATE TABLE ${quoted} (a INT, b INT, ${index})`);
      return { fixtures, show: { list: true, table } };
    }
    case "dropView":
      fixtures.push(...tableFixtures(["t"], made));
      for (const name of stmt.names.flatMap(one))
        fixtures.push(`CREATE VIEW \`${name.replace(/`/g, "``")}\` AS SELECT a FROM t`);
      return { fixtures, show: { list: true } };
    case "createView":
    case "alterView": {
      fixtures.push(...tableFixtures(["t", ...tablesRead(stmt.query, new Set())], made));
      // ALTER VIEW and CREATE OR REPLACE VIEW change a view that exists.
      if (stmt.kind === "alterView" || stmt.orReplace) {
        fixtures.push(`CREATE VIEW \`${stmt.name.at(-1)!.replace(/`/g, "``")}\` AS SELECT 1 AS x`);
      }
      return { fixtures, show: { view: stmt.name.at(-1)! } };
    }
    case "query":
    case "insert":
    case "update":
    case "delete":
    case "loadData":
    case "do":
    case "callProcedure":
    // Session statements change or read session state; the digest check covers them.
    case "set":
    case "setTransaction":
    case "use":
    case "lockTables":
    case "lockInstance":
    case "unlock":
    case "startTransaction":
    case "begin":
    case "commit":
    case "rollback":
    case "rollbackTo":
    case "savepoint":
    case "releaseSavepoint":
    case "xa":
    case "xaRecover":
    case "prepare":
    case "execute":
    case "deallocatePrepare":
    case "show":
    case "describe":
    case "explain":
      return null;
    // These change server state beyond the scratch database; the digest check covers them.
    case "dropDatabase":
    case "dropRoutine":
    case "dropTablespace":
    case "dropLogfileGroup":
    case "dropServer":
    case "dropSpatialReferenceSystem":
    case "dropResourceGroup":
    case "createDatabase":
    case "alterDatabase":
    case "createTrigger":
    case "createUser":
    case "alterUser":
    case "alterCurrentUser":
    case "alterUserDefaultRole":
    case "alterUserRegistration":
    case "dropUser":
    case "renameUser":
    case "createRole":
    case "dropRole":
    case "grant":
    case "grantRoles":
    case "grantProxy":
    case "revoke":
    case "revokeAll":
    case "revokeRoles":
    case "revokeProxy":
    case "setPassword":
    case "setRole":
    case "setDefaultRole":
    case "setResourceGroup":
      return null;
    default: {
      const never: never = stmt;
      throw new Error(`no fixtures for ${(never as { kind: string }).kind}`);
    }
  }
};

/** Aggregates whose result depends on an order MySQL doesn't fix. */
const ORDER_SENSITIVE = new Set(["group_concat", "json_arrayagg", "json_objectagg"]);
/** Window functions whose value over an unordered window is the same for every row. */
const ORDER_FREE = new Set(["rank", "dense_rank", "percent_rank", "cume_dist"]);

/** A window as written, with the named windows it builds on folded in. */
const resolve = (over: Over, windows: Select["windows"]): Omit<WindowSpec, "kind" | "span"> => {
  const named = (name: string) => windows.find((w) => w.name.toLowerCase() === name.toLowerCase())?.spec;
  if (over.kind === "windowName") {
    const spec = named(over.name);
    return spec === undefined ? {} : resolve(spec, windows);
  }
  const base = over.name === undefined ? undefined : named(over.name);
  return { ...(base === undefined ? {} : resolve(base, windows)), ...over, name: undefined };
};

/**
 * Whether a window call gives each row one value whatever order rows come in: an aggregate over a
 * whole partition (no ORDER BY, no frame), a ranking over no order (all peers), or an ORDER BY over
 * `a` in a query that reads one table, where `a` (the fixtures' primary key) is unique.
 */
const windowFixed = (call: { kind: string; name: string; over: Over }, select: Select | undefined): boolean => {
  const spec = resolve(call.over, select?.windows ?? []);
  if (spec.orderBy === undefined) {
    if (spec.frame !== undefined) return false;
    return call.kind === "aggregate" || ORDER_FREE.has(call.name);
  }
  const oneTable = select?.from?.length === 1 && select.from[0]!.kind === "table";
  return oneTable && spec.orderBy.some(({ expr }) => expr.kind === "name" && expr.parts.at(-1)?.toLowerCase() === "a");
};

/** Why the result check can't compare a query's rows, or null when it can. */
export const unrunnable = (q: Query, volatile: ReadonlySet<string>): string | null => {
  let reason: string | null = null;
  const visit = (node: unknown, select: Select | undefined): void => {
    if (reason !== null || node === null || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item, select);
      return;
    }
    const n = node as Record<string, unknown> & { kind?: string };
    if (n.kind === "select") {
      const s = n as unknown as Select;
      if (s.options.includes("sql_calc_found_rows")) reason = "SQL_CALC_FOUND_ROWS";
      else if (s.into !== undefined) reason = "INTO";
      select = s;
    } else if (n.kind === "table" && n.sample !== undefined) reason = "TABLESAMPLE";
    else if (n.kind === "call" && volatile.has(((n.name as string[])[0] ?? "").toLowerCase()))
      reason = "a volatile call";
    else if (n.kind === "niladic") reason = "a volatile call";
    else if (n.kind === "param" || n.kind === "userVar" || n.kind === "sysVar") reason = "a variable or placeholder";
    else if (n.kind === "aggregate" && ORDER_SENSITIVE.has(n.name as string)) reason = "an order-sensitive aggregate";
    else if (n.kind === "windowCall" || (n.kind === "aggregate" && n.over !== undefined)) {
      const call = n as unknown as { kind: string; name: string; over: Over };
      if (!windowFixed(call, select)) reason = "a window over an unfixed order";
    }
    for (const [key, value] of Object.entries(n)) if (key !== "span") visit(value, select);
  };
  if (q.into !== undefined) return "INTO";
  visit(q, undefined);
  if (reason !== null) return reason;
  if (q.limit !== undefined && !orderFixed(q)) return "LIMIT without a fixed order";
  return null;
};

/** Whether a query's rows come in a fixed order: its ORDER BY names every output column by position (`ORDER BY 1, 2`). */
export const orderFixed = (q: Query): boolean => {
  if (q.orderBy === undefined) return false;
  // The output's width is its leftmost operand's; a star's is unknown here.
  const widthOf = (b: QueryBody): number =>
    b.kind === "parenQuery"
      ? widthOf(b.query.body)
      : b.kind === "setOp"
        ? widthOf(b.left)
        : b.kind === "values"
          ? b.rows[0]!.items.length
          : b.kind === "select" && !b.items.some((item) => item.expr.kind === "star")
            ? b.items.length
            : 0;
  const width = widthOf(q.body);
  if (width === 0) return false;
  const positions = new Set(
    q.orderBy.map(({ expr }: { expr: Expr }) => (expr.kind === "number" ? Number(expr.raw) : 0)),
  );
  return Array.from({ length: width }, (_, i) => i + 1).every((p) => positions.has(p));
};

/** The names a tree's table references, CTEs and aliases use: what a statement may name as a table. */
const tablesOf = (stmt: Stmt): { tables: string[][]; local: Set<string> } => {
  const tables: string[][] = [];
  const local = new Set<string>();
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    if (node === null || typeof node !== "object") return;
    const n = node as Record<string, unknown> & { kind?: string };
    if (n.kind === "table" || n.kind === "tableQuery") tables.push(n.name as string[]);
    if ("ctes" in n) for (const cte of n.ctes as { name: string }[]) local.add(cte.name.toLowerCase());
    if (n.alias !== undefined && typeof n.alias === "object" && n.alias !== null && "name" in n.alias) {
      local.add(String((n.alias as { name: string }).name).toLowerCase());
    }
    for (const [key, value] of Object.entries(n)) if (key !== "span") visit(value);
  };
  visit(stmt);
  if (stmt.kind === "insert") tables.push(stmt.table);
  if (stmt.kind === "delete" && stmt.from.kind === "single") tables.push(stmt.from.table);
  if (stmt.kind === "delete" && stmt.from.kind === "multi") tables.push(...stmt.from.targets.map((t) => t.name));
  return { tables, local };
};

/** Whether ORDER BY fixes which rows a LIMIT keeps: an item on `a`, the fixtures' key. */
const orderedOnKey = (orderBy: readonly { expr: Expr }[] | undefined): boolean =>
  orderBy?.some(({ expr }) => expr.kind === "name" && expr.parts.at(-1)?.toLowerCase() === "a") ?? false;

/** Whether a multi-table UPDATE's value reads a column of a table other than its assignment's target. */
const readsOtherTable = (s: Update): boolean => {
  const multi = s.tables.length > 1 || s.tables[0]!.kind !== "table";
  if (!multi) return false;
  return s.set.some((a) => {
    const target = a.column.length > 1 ? a.column.at(-2)!.toLowerCase() : undefined;
    let other = false;
    const visit = (node: unknown): void => {
      if (other || node === null || typeof node !== "object") return;
      if (Array.isArray(node)) {
        for (const item of node) visit(item);
        return;
      }
      const n = node as Record<string, unknown> & { kind?: string };
      if (n.kind === "name") {
        const parts = n.parts as string[];
        // An unqualified column could be any joined table's.
        if (parts.length === 1 || target === undefined || parts.at(-2)!.toLowerCase() !== target) other = true;
        return;
      }
      for (const [key, value] of Object.entries(n)) if (key !== "span") visit(value);
    };
    visit(a.value);
    return other;
  });
};

/**
 * Why the effect check can't run a DML statement and its printed form and compare the tables they
 * leave, or null when it can: no effect to compare (LOAD DATA needs a file, DO has none, CALL a
 * routine), a table the query database lacks, rows MySQL chooses (a LIMIT not ordered on the key,
 * duplicates from an unordered query, a multi-table value from another table), or a value that
 * changes between runs.
 */
export const effectUnrunnable = (stmt: Stmt, volatile: ReadonlySet<string>): string | null => {
  switch (stmt.kind) {
    case "loadData":
      return "LOAD DATA";
    case "do":
      return "DO";
    case "callProcedure":
      return "CALL";
    case "insert":
    case "update":
    case "delete":
      break;
    default:
      return stmt.kind;
  }
  const { tables, local } = tablesOf(stmt);
  const fixture = (name: string[]) =>
    name.length === 1 && (["t", "u"].includes(name[0]!.toLowerCase()) || local.has(name[0]!.toLowerCase()));
  if (!tables.every(fixture)) return "a table other than t and u";
  let reason: string | null = null;
  const visit = (node: unknown): void => {
    if (reason !== null || node === null || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    const n = node as Record<string, unknown> & { kind?: string };
    if (n.kind === "param" || n.kind === "userVar" || n.kind === "sysVar") reason = "a variable or placeholder";
    else if (n.kind === "niladic") reason = "a volatile call";
    else if (n.kind === "call" && volatile.has(((n.name as string[])[0] ?? "").toLowerCase()))
      reason = "a volatile call";
    for (const [key, value] of Object.entries(n)) if (key !== "span") visit(value);
  };
  visit(stmt);
  if (reason !== null) return reason;
  if (stmt.kind === "insert") {
    if (stmt.source.kind !== "query") return null;
    const why = unrunnable(stmt.source, volatile);
    if (why !== null) return why;
    const duplicates = stmt.replace || stmt.options.includes("ignore") || stmt.onDuplicate !== undefined;
    return duplicates && !orderFixed(stmt.source) ? "duplicates from an unordered query" : null;
  }
  if (stmt.limit !== undefined && !orderedOnKey(stmt.orderBy)) return "LIMIT without an order on the key";
  if (stmt.kind === "update" && readsOtherTable(stmt)) return "a multi-table value from another table";
  return null;
};

// --- triggers and accounts (M7b) ---

/**
 * The only accounts the execution check may create, change or drop: names no server has. An allowlist,
 * matched exactly and case-sensitively (as MySQL compares user names), so `root`, the `mysql.*`
 * accounts, the oracle user and the anonymous `''` are refused without being listed.
 */
export const SCRATCH_ACCOUNTS: ReadonlySet<string> = new Set(["m7b_u", "m7b_v", "m7b_w", "m7b_r1", "m7b_r2", "m7b_r3"]);

/** An account as the server keys it: a user name and a host (`%` when none is written). */
export interface Account {
  user: string;
  host: string;
}
const accountOf = (u: { name: string; host?: string }): Account => ({ user: u.name, host: u.host ?? "%" });
const accountKey = (a: Account) => `${a.user}@${a.host}`;

/** Statements that act on the session's own account or state, whatever they name: never run. */
const SESSION_OWN = new Set([
  "alterCurrentUser",
  "alterUserRegistration",
  "setRole",
  "setResourceGroup",
  "grantProxy",
  "revokeProxy",
]);

/**
 * Why a statement may not run against the servers' accounts, or null: it names an account outside
 * `SCRATCH_ACCOUNTS` (CURRENT_USER and USER() name the oracle user), or it acts on the session's own
 * account or state. A view's or trigger's DEFINER is outside the rule: it changes no account, and the
 * oracle user can set no definer but itself (1227), as `oracle.test.ts` checks it holds no SYSTEM_USER,
 * SET_USER_ID, SET_ANY_DEFINER or SUPER. A trigger body naming an account (`'u'@'h'`, CURRENT_USER,
 * USER(), or a GRANT, REVOKE, ROLE or PASSWORD word) is refused too.
 */
export const namesRealAccount = (stmt: Stmt): string | null => {
  if (SESSION_OWN.has(stmt.kind)) return `${stmt.kind} acts on the session's own account`;
  if (stmt.kind === "setPassword" && stmt.for === undefined)
    return "SET PASSWORD without FOR changes the session's own";
  let found: string | null = null;
  const visit = (node: unknown, key: string | null): void => {
    if (found !== null || node === null || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item, null);
      return;
    }
    const n = node as Record<string, unknown>;
    if (key === "definer") return;
    if (n.kind === "rawBody" && typeof n.text === "string") {
      const account = /[\w'"`%]@[\w'"`%]|\bCURRENT_USER\b|\bUSER\s*\(|\b(GRANT|REVOKE|ROLE|PASSWORD)\b/i.exec(n.text);
      if (account !== null) found = `the trigger body names an account (${account[0]})`;
      return;
    }
    if (n.kind === "currentUser") {
      found = "CURRENT_USER";
      return;
    }
    if (n.kind === "user" && typeof n.name === "string") {
      if (!SCRATCH_ACCOUNTS.has(n.name)) found = n.name;
      return;
    }
    for (const [k, value] of Object.entries(n)) if (k !== "span") visit(value, k);
  };
  visit(stmt, null);
  return found;
};

/** A table fixture of three INT columns `a`, `b`, `c` with one row, as `plainTable`; `u` the same. */
const tableOf = (name: string): string[] => plainTable(name);

/** What the trigger check needs before a statement, and the table whose triggers it shows. */
export interface TriggerPlan {
  fixtures: string[];
  table: string;
}

/**
 * The fixtures a CREATE or DROP TRIGGER needs, or null for any other statement and for one that may not
 * run (`namesOtherDatabase`, its body included; `namesRealAccount`). The trigger's table and `u` (a body
 * may write it) are plain tables; FOLLOWS or PRECEDES gets the trigger it names, on the same table, at
 * the same time and event; DROP TRIGGER gets the trigger it drops, on `t`.
 */
export const triggerFixturesOf = (stmt: Stmt): TriggerPlan | null => {
  if (namesOtherDatabase(stmt) !== null || namesRealAccount(stmt) !== null) return null;
  const quote = (name: string) => `\`${name.replace(/`/g, "``")}\``;
  if (stmt.kind === "dropRoutine" && stmt.object === "trigger") {
    const name = stmt.name.at(-1)!;
    return {
      fixtures: [
        ...tableOf("t"),
        `CREATE TRIGGER ${quote(name)} BEFORE INSERT ON t FOR EACH ROW SET @oracle_fired = 1`,
      ],
      table: "t",
    };
  }
  if (stmt.kind !== "createTrigger") return null;
  const table = stmt.table.at(-1)!;
  const fixtures = [...tableOf(table)];
  if (table !== "u") fixtures.push(...tableOf("u"));
  if (stmt.order !== undefined) {
    fixtures.push(
      `CREATE TRIGGER ${quote(stmt.order.name)} ${stmt.timing.toUpperCase()} ${stmt.event.toUpperCase()} ON ${quote(table)} FOR EACH ROW SET @oracle_fired = 1`,
    );
  }
  return { fixtures, table };
};

/** What the account check needs before a statement, and the accounts it shows after it. */
export interface AccountPlan {
  /** Every account either form of the statement may touch: dropped before and after. */
  named: Account[];
  /** Fixture accounts: users (with the run's password) and roles. */
  users: Account[];
  roles: Account[];
  /** Tables in the scratch database a table-level grant needs. */
  tables: string[];
  /** Grants that must hold before the statement (what a REVOKE revokes, the roles DEFAULT ROLE sets). */
  grants: { privileges?: Stmt; roles?: Account[]; to: Account[] }[];
  /** Whether a 1396 answer means a fixture is missing: the fixtures make every account the statement names. */
  strict1396: boolean;
}

/** Whether a tree holds an `IDENTIFIED WITH … AS hash` (`Auth` of kind `hash`), anywhere. */
const holdsHash = (node: unknown): boolean => {
  if (Array.isArray(node)) return node.some(holdsHash);
  if (node === null || typeof node !== "object") return false;
  const n = node as Record<string, unknown>;
  if (n.kind === "hash" && typeof n.hash === "string") return true;
  return Object.entries(n).some(([key, value]) => key !== "span" && holdsHash(value));
};

/** The account kinds the account check runs. */
const ACCOUNT_KINDS = new Set([
  "createUser",
  "alterUser",
  "alterUserDefaultRole",
  "dropUser",
  "renameUser",
  "createRole",
  "dropRole",
  "grant",
  "grantRoles",
  "revoke",
  "revokeAll",
  "revokeRoles",
  "setPassword",
  "setDefaultRole",
]);

/**
 * The fixtures an account statement needs, or null for any other statement and for one that may not
 * run (`namesRealAccount`, `namesOtherDatabase`: a global `*.*` grant level or another database). Users
 * the statement needs exist, made with the run's password; roles it names are made as roles; what it
 * revokes or sets as a default role is granted first; a table-level grant's table exists.
 */
export const accountFixturesOf = (stmt: Stmt): AccountPlan | null => {
  if (!ACCOUNT_KINDS.has(stmt.kind)) return null;
  // A hash after AS is no password: a valid one in a committed row would put a known credential on a live
  // account, so such a statement never runs (FINISH REGISTRATION's hash is a session-own statement's).
  if (holdsHash(stmt)) return null;
  if (namesRealAccount(stmt) !== null || namesOtherDatabase(stmt) !== null) return null;
  type U = { name: string; host?: string };
  const plan: AccountPlan = { named: [], users: [], roles: [], tables: [], grants: [], strict1396: true };
  const seen = new Set<string>();
  const name = (list: readonly U[]) => {
    for (const u of list) {
      const a = accountOf(u);
      if (seen.has(accountKey(a))) plan.strict1396 = false;
      else {
        seen.add(accountKey(a));
        plan.named.push(a);
      }
    }
  };
  const users = (list: readonly U[]) => plan.users.push(...list.map(accountOf));
  const roles = (list: readonly U[]) => plan.roles.push(...list.map(accountOf));
  const tableLevel = (level: { database?: unknown; name: { star?: true; name?: string } }) => {
    if (level.database === undefined && level.name.name !== undefined) plan.tables.push(level.name.name);
  };
  switch (stmt.kind) {
    case "createUser":
      name(stmt.users.map((s) => s.user as U));
      name(stmt.defaultRoles ?? []);
      roles(stmt.defaultRoles ?? []);
      plan.strict1396 = false;
      break;
    case "createRole":
      name(stmt.roles);
      plan.strict1396 = false;
      break;
    case "alterUser":
    case "dropUser": {
      const list = (stmt.kind === "alterUser" ? stmt.users.map((s) => s.user) : stmt.users) as U[];
      name(list);
      users(list);
      break;
    }
    case "setPassword":
      name([stmt.for as U]);
      users([stmt.for as U]);
      break;
    case "dropRole":
      name(stmt.roles);
      roles(stmt.roles);
      break;
    case "renameUser":
      name(stmt.pairs.map((p) => p.from as U));
      name(stmt.pairs.map((p) => p.to as U));
      users(stmt.pairs.map((p) => p.from as U));
      plan.strict1396 = false;
      break;
    case "alterUserDefaultRole": {
      const granted = typeof stmt.roles === "string" ? [] : stmt.roles;
      name([stmt.user as U]);
      name(granted);
      users([stmt.user as U]);
      roles(granted);
      if (granted.length > 0) plan.grants.push({ roles: granted.map(accountOf), to: [accountOf(stmt.user as U)] });
      break;
    }
    case "setDefaultRole": {
      const granted = typeof stmt.roles === "string" ? [] : stmt.roles;
      name(stmt.to);
      name(granted);
      users(stmt.to);
      roles(granted);
      if (granted.length > 0) plan.grants.push({ roles: granted.map(accountOf), to: stmt.to.map(accountOf) });
      break;
    }
    case "grant":
      name(stmt.to as U[]);
      users(stmt.to as U[]);
      if (stmt.as !== undefined) {
        name([stmt.as.user as U]);
        users([stmt.as.user as U]);
        // WITH ROLE names roles AS's account must hold: made, and granted to it.
        const asRoles = Array.isArray(stmt.as.roles) ? stmt.as.roles : (stmt.as.roles as { except?: U[] })?.except;
        if (asRoles !== undefined && typeof stmt.as.roles === "object") {
          name(asRoles);
          roles(asRoles);
          plan.grants.push({ roles: asRoles.map(accountOf), to: [accountOf(stmt.as.user as U)] });
        }
      }
      if (stmt.type === undefined || stmt.type === "table") tableLevel(stmt.level);
      break;
    case "grantRoles":
      name(stmt.to as U[]);
      name(stmt.roles);
      users(stmt.to as U[]);
      roles(stmt.roles);
      break;
    case "revoke":
      name(stmt.from as U[]);
      users(stmt.from as U[]);
      if (stmt.type === undefined || stmt.type === "table") tableLevel(stmt.level);
      // What it revokes is granted first: the same privileges, at the same level, to the same accounts.
      plan.grants.push({
        privileges: {
          kind: "grant",
          privileges: stmt.privileges,
          ...(stmt.type !== undefined && { type: stmt.type }),
          level: stmt.level,
          to: stmt.from,
          span: stmt.span,
        },
        to: (stmt.from as U[]).map(accountOf),
      });
      break;
    case "revokeAll":
      name(stmt.from as U[]);
      users(stmt.from as U[]);
      break;
    case "revokeRoles":
      name(stmt.from as U[]);
      name(stmt.roles);
      users(stmt.from as U[]);
      roles(stmt.roles);
      plan.grants.push({ roles: stmt.roles.map(accountOf), to: (stmt.from as U[]).map(accountOf) });
      break;
  }
  // An account named both as a user and as a role is made once, as a user.
  const userKeys = new Set(plan.users.map(accountKey));
  plan.roles = plan.roles.filter(
    (r, i, all) => !userKeys.has(accountKey(r)) && all.findIndex((o) => accountKey(o) === accountKey(r)) === i,
  );
  plan.users = plan.users.filter((u, i, all) => all.findIndex((o) => accountKey(o) === accountKey(u)) === i);
  return plan;
};

/** Every password literal a statement's tree holds (`Secret`s: IDENTIFIED BY, REPLACE, SET PASSWORD's value). */
export const secretsOf = (
  stmt: Stmt,
): { value: string; span: { start: { row: number; col: number }; end: { row: number; col: number } } }[] => {
  const out: ReturnType<typeof secretsOf> = [];
  const visit = (node: unknown, key: string | null): void => {
    if (node === null || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item, key);
      return;
    }
    const n = node as Record<string, unknown>;
    if ((key === "password" || key === "replace") && typeof n.value === "string" && typeof n.span === "object") {
      out.push(n as unknown as (typeof out)[number]);
      return;
    }
    for (const [k, value] of Object.entries(n)) if (k !== "span") visit(value, k);
  };
  visit(stmt, null);
  return out;
};

/**
 * The text with every password literal replaced by `password` (a string the caller quotes), by span, and
 * the tree with the same values replaced, for printing: the row and its printed form then set the same
 * password, generated at run time, and the corpus's placeholder is never set on an account.
 */
export const withPassword = <T extends Stmt>(
  text: string,
  stmt: T,
  quoted: string,
  password: string,
): { text: string; stmt: T } => {
  const secrets = secretsOf(stmt);
  const rows = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === "\n") rows.push(i + 1);
  const offset = ({ row, col }: { row: number; col: number }) => rows[row - 1]! + col;
  let out = text;
  for (const secret of [...secrets].sort((a, b) => offset(b.span.start) - offset(a.span.start))) {
    out = out.slice(0, offset(secret.span.start)) + quoted + out.slice(offset(secret.span.end));
  }
  const copy = JSON.parse(JSON.stringify(stmt)) as T;
  for (const secret of secretsOf(copy)) secret.value = password;
  return { text: out, stmt: copy };
};

/**
 * An error to throw in the run-time password's place: its message with the password masked, its errno
 * kept, and none of the SQL text mysql2 attaches (`sql`), which a failed fixture would otherwise log.
 */
export const maskedError = (error: unknown, password: string): Error => {
  const original = error as { message?: string; errno?: number };
  const masked = new Error(
    String(original.message ?? error)
      .split(password)
      .join("<password>"),
  );
  if (original.errno !== undefined) Object.assign(masked, { errno: original.errno });
  return masked;
};

/**
 * A stored trigger body (information_schema.TRIGGERS' ACTION_STATEMENT) with its runs of whitespace
 * collapsed: the server keeps the spacing around a versioned comment's markers that a body crosses
 * (`/*!50000 BEGIN *\/ SET …` is stored as `BEGIN  SET …`), where the printed body has one space.
 */
export const normaliseActionStatement = (body: string): string => body.replace(/\s+/g, " ");
