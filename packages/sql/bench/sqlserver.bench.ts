import { Parser } from "node-sql-parser";
import { bench, describe } from "vitest";
import { createSqlserverGrammar } from "../src/sqlserver/grammar";
import { SQLSERVER_BATTERY } from "../test/sqlserver-coverage";

// The SQL Server dialect against node-sql-parser in its TransactSQL mode, on
// input both accept: the coverage battery's `both` rows, one group per area.
// The "scripts and batches" rows hold GO lines, so that area is timed as
// whole scripts (`parseScript`) against node-sql-parser on the same text, and
// left out of the per-area loop. The dialect has no entry yet (`src/sqlserver/index.ts`
// comes with its release), so this calls the grammar the entry wraps, under
// the entry's row names, which `bench:compare` matches on. Group names carry no
// counts (CONTRIBUTING.md). `pnpm bench:merge packages/sql/bench/sqlserver.bench.ts`
// refreshes only these groups in bench-baseline.json.

const grammar = createSqlserverGrammar();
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
    `\n[coverage] @parser-kit/sql (SQL Server): ${accepts((sql) => grammar.script.parse(sql))}/${SQLSERVER_BATTERY.length} battery statements | ` +
      `node-sql-parser (TransactSQL): ${accepts((sql) => nodeParser.astify(sql, opt))}/${SQLSERVER_BATTERY.length}\n`,
  );
}

const AREAS = [...new Set(SHARED.map((row) => row.area))].filter((area) => area !== SCRIPTS);

for (const area of AREAS) {
  const sqls = SHARED.filter((row) => row.area === area).map((row) => row.sql);
  describe(`sqlserver parse: ${area}`, () => {
    bench("@parser-kit/sql sqlserver.parse", () => {
      for (const sql of sqls) grammar.statements.parse(sql);
    });
    bench("node-sql-parser astify (TransactSQL)", () => {
      for (const sql of sqls) nodeParser.astify(sql, opt);
    });
  });
}

const scripts = SHARED.filter((row) => row.area === SCRIPTS).map((row) => row.sql);

describe(`sqlserver parseScript: ${SCRIPTS}`, () => {
  bench("@parser-kit/sql sqlserver.parseScript", () => {
    for (const sql of scripts) grammar.script.parse(sql);
  });
  bench("node-sql-parser astify (TransactSQL)", () => {
    for (const sql of scripts) nodeParser.astify(sql, opt);
  });
});
