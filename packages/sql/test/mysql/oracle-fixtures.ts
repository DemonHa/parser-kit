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

/**
 * The fixtures a table statement needs, and the table to show after it; null for a statement the
 * execution check doesn't run (a query).
 */
export const fixturesOf = (stmt: Stmt): { fixtures: string[]; table: string } | null => {
  const fixtures: string[] = [];
  if (namesU(stmt)) fixtures.push("CREATE TABLE u (b INT PRIMARY KEY)");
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
      return { fixtures, table: stmt.table.at(-1)! };
    }
    case "createTable":
    case "createTableLike":
      return { fixtures, table: stmt.name.at(-1)! };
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
