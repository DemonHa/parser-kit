import type { AnyDialect } from "./dialect";

// The coverage-battery runner: which of this package and node-sql-parser (in
// the dialect's mode) accept each statement. Each dialect's battery
// (pg-coverage.ts, mysql-coverage.ts) records a bucket per row.

/**
 * Which parsers accept the statement: `"both"`, `"sql-lite"` (this package)
 * only, `"node"` (node-sql-parser) only, or `"neither"`.
 */
export type Bucket = "both" | "sql-lite" | "node" | "neither";

export const BUCKETS: Bucket[] = ["both", "sql-lite", "node", "neither"];

/** Whether `parse` runs without throwing. */
export const accepts = (parse: () => unknown): boolean => {
  try {
    parse();
    return true;
  } catch {
    return false;
  }
};

/** The slice of node-sql-parser the runner uses. */
export interface NodeSqlParser {
  astify(sql: string, options: { database: string }): unknown;
}

/** Which parsers accept `sql`: this package's dialect, node-sql-parser in `database` mode, both or neither. */
export const measure = (d: AnyDialect, nodeParser: NodeSqlParser, database: string, sql: string): Bucket => {
  const lite = accepts(() => d.parse(sql));
  const node = accepts(() => nodeParser.astify(sql, { database }));
  if (lite && node) return "both";
  if (lite) return "sql-lite";
  return node ? "node" : "neither";
};

/** The README's coverage table: per area and in total, how many rows fall in each bucket. */
export const report = (rows: readonly { area: string; actual: Bucket }[]) => {
  const areas = [...new Set(rows.map((row) => row.area))];
  return [...areas, "total"].map((area) => {
    const own = area === "total" ? rows : rows.filter((row) => row.area === area);
    const count = (bucket: Bucket) => own.filter((row) => row.actual === bucket).length;
    return { area, statements: own.length, ...Object.fromEntries(BUCKETS.map((b) => [b, count(b)])) };
  });
};
