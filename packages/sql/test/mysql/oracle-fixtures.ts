// The oracle's decisions that need no server (oracle.test.ts): how a PREPARE refusal is classed,
// which tables a table statement needs created first for the execution check, and which queries
// the result check can compare and in what order. Apart from the oracle test, so the suite holds
// them to cases without a server (oracle-fixtures.test.ts).

import { createInputStream } from "@parser-kit/core";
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
/** PREPARE's answer for a statement that can't be prepared: no class can be read from it. */
const NOT_PREPARABLE = 1295;

/** The class of a PREPARE refusal: a syntax error, or a check with its errno; throws when none can be read. */
export const classOfRefusal = (
  errno: number,
  what: string,
): { status: "rejected" } | { status: "invalid"; errno: number } => {
  if (SYNTAX_ERRORS.has(errno)) return { status: "rejected" };
  if (errno === NOT_PREPARABLE) throw new Error(`${what}: can't be prepared, so its refusal can't be classed`);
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
    case "createIndex":
      fixtures.push(
        stmt.type === "fulltext"
          ? "CREATE TABLE t (a TEXT, body TEXT)"
          : stmt.type === "spatial"
            ? "CREATE TABLE t (a POINT NOT NULL SRID 0)"
            : "CREATE TABLE t (a INT, b INT, c TEXT, user_id INT, status VARCHAR(20), total INT)",
      );
      return { fixtures, table: stmt.table.at(-1)! };
    case "createTable":
    case "createTableLike":
      return { fixtures, table: stmt.name.at(-1)! };
    case "query":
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
