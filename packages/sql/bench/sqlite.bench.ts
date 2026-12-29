import { readdirSync, readFileSync } from "node:fs";
import { Parser } from "node-sql-parser";
import { bench, describe } from "vitest";
import { sqlite } from "../src/sqlite/index";
import type { Stmt } from "../src/sqlite/parser";
import { SQLITE_BATTERY } from "../test/sqlite-coverage";

// The SQLite dialect (`@parser-kit/sql/sqlite`) against node-sql-parser in its
// Sqlite mode, on input both accept: the coverage battery's `both` rows, one
// group per area. Printing compares `sqlite.stringify` with `sqlify`, each on
// its own parser's AST of the same statements, built outside the timed loop.
// The sqlite3 CLI `.dump` fixtures (test/sqlite/fixtures/dump/) are timed for
// this package alone, as whole scripts: node-sql-parser reads none of them.
// Group names carry no counts (CONTRIBUTING.md). `pnpm bench:merge
// packages/sql/bench/sqlite.bench.ts` refreshes only these groups in
// bench-baseline.json.

const nodeParser = new Parser();
const opt = { database: "Sqlite" };

const SHARED = SQLITE_BATTERY.filter((row) => row.expect === "both");

// One-off coverage summary (printed at collection time): how many battery
// statements each parser accepts, re-measured rather than read from the rows.
{
  const accepts = (parse: (sql: string) => unknown) =>
    SQLITE_BATTERY.filter(({ sql }) => {
      try {
        parse(sql);
        return true;
      } catch {
        return false;
      }
    }).length;
  // eslint-disable-next-line no-console
  console.log(
    `\n[coverage] @parser-kit/sql (SQLite): ${accepts((sql) => sqlite.parse(sql))}/${SQLITE_BATTERY.length} battery statements | ` +
      `node-sql-parser (Sqlite): ${accepts((sql) => nodeParser.astify(sql, opt))}/${SQLITE_BATTERY.length}\n`,
  );
}
const AREAS = [...new Set(SHARED.map((row) => row.area))];

for (const area of AREAS) {
  const sqls = SHARED.filter((row) => row.area === area).map((row) => row.sql);
  describe(`sqlite parse: ${area}`, () => {
    bench("@parser-kit/sql sqlite.parse", () => {
      for (const sql of sqls) sqlite.parse(sql);
    });
    bench("node-sql-parser astify (Sqlite)", () => {
      for (const sql of sqls) nodeParser.astify(sql, opt);
    });
  });
}

const DUMP_DIR = new URL("../test/sqlite/fixtures/dump/", import.meta.url);
const DUMPS = readdirSync(DUMP_DIR)
  .filter((name) => name.endsWith(".sql"))
  .sort()
  .map((name) => readFileSync(new URL(name, DUMP_DIR), "utf8"));

describe("sqlite parseScript: sqlite3 .dump fixtures", () => {
  bench("@parser-kit/sql sqlite.parseScript", () => {
    for (const text of DUMPS) sqlite.parseScript(text);
  });
});

// Printing: statements both sides parse and print.
const ours: Stmt[] = [];
const theirs: unknown[] = [];
for (const { sql } of SHARED) {
  try {
    const ast = nodeParser.astify(sql, opt);
    nodeParser.sqlify(ast as never, opt);
    ours.push(...sqlite.parse(sql));
    theirs.push(ast);
  } catch {
    // A statement node-sql-parser can't print is left out.
  }
}

describe("sqlite stringify vs sqlify", () => {
  bench("@parser-kit/sql sqlite.stringify (compact)", () => {
    for (const stmt of ours) sqlite.stringify(stmt);
  });
  bench("@parser-kit/sql sqlite.stringify (width 80)", () => {
    for (const stmt of ours) sqlite.stringify(stmt, { width: 80 });
  });
  bench("node-sql-parser sqlify (Sqlite)", () => {
    for (const ast of theirs) nodeParser.sqlify(ast as never, opt);
  });
});
