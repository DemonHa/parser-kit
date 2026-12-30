import { readdirSync, readFileSync } from "node:fs";
import { Parser } from "node-sql-parser";
import { bench, describe } from "vitest";
import { sqlserver } from "../src/sqlserver/index";
import type { Stmt } from "../src/sqlserver/parser";
import { SQLSERVER_BATTERY } from "../test/sqlserver-coverage";

// The SQL Server dialect (`@parser-kit/sql/sqlserver`) against node-sql-parser
// in its TransactSQL mode, on input both accept: the coverage battery's `both`
// rows, one group per area, through `sqlserver.parse` (one batch). The
// "scripts and batches" rows hold GO lines, so that area is timed as whole
// scripts (`sqlserver.parseScript`) against node-sql-parser on the same text,
// and left out of the per-area loop. Printing compares `sqlserver.stringify`
// with `sqlify`, each on its own parser's AST of the same statements, built
// outside the timed loop. The SSMS and sqlpackage fixtures
// (test/fixtures/sqlserver/) are timed for this package alone, as whole
// scripts. Group names carry no counts (CONTRIBUTING.md). `pnpm bench:merge
// packages/sql/bench/sqlserver.bench.ts` refreshes only these groups in
// bench-baseline.json.

const nodeParser = new Parser();
const opt = { database: "TransactSQL" };

const SCRIPTS = "scripts and batches";
const SHARED = SQLSERVER_BATTERY.filter((row) => row.expect === "both");

// One-off coverage summary (printed at collection time): how many battery
// statements each parser accepts, re-measured rather than read from the rows.
{
  const accepts = (parse: (sql: string) => unknown) =>
    SQLSERVER_BATTERY.filter(({ sql }) => {
      try {
        parse(sql);
        return true;
      } catch {
        return false;
      }
    }).length;
  // eslint-disable-next-line no-console
  console.log(
    `\n[coverage] @parser-kit/sql (SQL Server): ${accepts((sql) => sqlserver.parseScript(sql))}/${SQLSERVER_BATTERY.length} battery statements | ` +
      `node-sql-parser (TransactSQL): ${accepts((sql) => nodeParser.astify(sql, opt))}/${SQLSERVER_BATTERY.length}\n`,
  );
}

const AREAS = [...new Set(SHARED.map((row) => row.area))].filter((area) => area !== SCRIPTS);

for (const area of AREAS) {
  const sqls = SHARED.filter((row) => row.area === area).map((row) => row.sql);
  describe(`sqlserver parse: ${area}`, () => {
    bench("@parser-kit/sql sqlserver.parse", () => {
      for (const sql of sqls) sqlserver.parse(sql);
    });
    bench("node-sql-parser astify (TransactSQL)", () => {
      for (const sql of sqls) nodeParser.astify(sql, opt);
    });
  });
}

const scripts = SHARED.filter((row) => row.area === SCRIPTS).map((row) => row.sql);

describe(`sqlserver parseScript: ${SCRIPTS}`, () => {
  bench("@parser-kit/sql sqlserver.parseScript", () => {
    for (const sql of scripts) sqlserver.parseScript(sql);
  });
  bench("node-sql-parser astify (TransactSQL)", () => {
    for (const sql of scripts) nodeParser.astify(sql, opt);
  });
});

const FIXTURE_DIR = new URL("../test/fixtures/sqlserver/", import.meta.url);
const FIXTURES = readdirSync(FIXTURE_DIR)
  .filter((name) => name.endsWith(".sql"))
  .sort()
  .map((name) => readFileSync(new URL(name, FIXTURE_DIR), "utf8"));

describe("sqlserver parseScript: SSMS and sqlpackage fixtures", () => {
  bench("@parser-kit/sql sqlserver.parseScript", () => {
    for (const text of FIXTURES) sqlserver.parseScript(text);
  });
});

// Printing: statements both sides parse and print (one batch each, so not the script rows).
const ours: Stmt[] = [];
const theirs: unknown[] = [];
for (const { area, sql } of SHARED) {
  if (area === SCRIPTS) continue;
  try {
    const ast = nodeParser.astify(sql, opt);
    nodeParser.sqlify(ast as never, opt);
    const stmts = sqlserver.parse(sql);
    sqlserver.stringify(stmts);
    ours.push(...stmts);
    theirs.push(ast);
  } catch {
    // A statement node-sql-parser can't print is left out.
  }
}

describe("sqlserver stringify vs sqlify", () => {
  bench("@parser-kit/sql sqlserver.stringify (compact)", () => {
    for (const stmt of ours) sqlserver.stringify(stmt);
  });
  bench("@parser-kit/sql sqlserver.stringify (width 80)", () => {
    for (const stmt of ours) sqlserver.stringify(stmt, { width: 80 });
  });
  bench("node-sql-parser sqlify (TransactSQL)", () => {
    for (const ast of theirs) nodeParser.sqlify(ast as never, opt);
  });
});
