import { Parser } from "node-sql-parser";
import { describe, expect, it } from "vitest";
import { type Bucket, measure as measureWith, report } from "./harness/coverage";
import { sqliteStatements } from "./sqlite-adapter";
import { SQLITE_BATTERY } from "./sqlite-coverage";

// Re-measures the SQLite coverage battery in `sqlite-coverage.ts` and pins
// every row's bucket, as pg-coverage.test.ts does for PostgreSQL. A row moving
// from "node" or "neither" to a bucket this package is in is the point of a
// grammar change; a row moving the other way is a regression. Run with
// SQLITE_COVERAGE_REPORT=1 to print the per-area table.

const nodeParser = new Parser();
const d = sqliteStatements();
const measure = (sql: string): Bucket => measureWith(d, nodeParser, "Sqlite", sql);

describe("SQLite coverage battery", () => {
  it("holds distinct statements", () => {
    const seen = new Set<string>();
    const dupes = SQLITE_BATTERY.filter((row) => seen.size === seen.add(row.sql).size).map((row) => row.sql);
    expect(dupes).toEqual([]);
  });

  it("matches the recorded bucket for every statement", () => {
    const measured = SQLITE_BATTERY.map((row) => ({ ...row, actual: measure(row.sql) }));
    const moved = measured.filter((row) => row.actual !== row.expect);
    expect(moved.map((row) => `${row.expect} -> ${row.actual}: ${row.sql}`)).toEqual([]);

    if (process.env.SQLITE_COVERAGE_REPORT) {
      // eslint-disable-next-line no-console
      console.table(report(measured));
    }
  });
});
