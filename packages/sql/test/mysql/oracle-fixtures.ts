// The execution check's fixtures (oracle.test.ts): which tables a table statement needs created
// first, and which table to show after it. Apart from the oracle test, so the suite can hold them
// to cases without a server.

import type { Stmt } from "../../src/mysql/tables";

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
