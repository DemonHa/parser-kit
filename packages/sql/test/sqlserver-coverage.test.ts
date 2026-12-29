import { Parser } from "node-sql-parser";
import { describe, expect, it } from "vitest";
import { type Bucket, measure as measureWith, report } from "./harness/coverage";
import { sqlserverStatements } from "./sqlserver-adapter";
import { SQLSERVER_BATTERY } from "./sqlserver-coverage";

// Re-measures the SQL Server coverage battery in `sqlserver-coverage.ts` and
// pins every row's bucket, as mysql-coverage.test.ts does for MySQL, through
// the statements root until scripts (T6) bring `parseScript`. A row moving
// from "node" or "neither" to a bucket this package is in is the point of a
// grammar change; a row moving the other way is a regression. Run with
// SQLSERVER_COVERAGE_REPORT=1 to print the per-area table.

const nodeParser = new Parser();
const d = sqlserverStatements([]);
const measure = (sql: string): Bucket => measureWith(d, nodeParser, "TransactSQL", sql);

describe("SQL Server coverage battery", () => {
  it("holds distinct statements", () => {
    const seen = new Set<string>();
    const dupes = SQLSERVER_BATTERY.filter((row) => seen.size === seen.add(row.sql).size).map((row) => row.sql);
    expect(dupes).toEqual([]);
  });

  it("matches the recorded bucket for every statement", () => {
    const measured = SQLSERVER_BATTERY.map((row) => ({ ...row, actual: measure(row.sql) }));
    const moved = measured.filter((row) => row.actual !== row.expect);
    expect(moved.map((row) => `${row.expect} -> ${row.actual}: ${row.sql}`)).toEqual([]);

    if (process.env.SQLSERVER_COVERAGE_REPORT) {
      // eslint-disable-next-line no-console
      console.table(report(measured));
    }
  });
});
