import { readFileSync } from "node:fs";
import { Parser } from "node-sql-parser";
import { bench, describe } from "vitest";
import { mysql } from "../src/mysql/index";
import type { Stmt } from "../src/mysql/parser";
import { MYSQL_BATTERY } from "../test/mysql-coverage";

// The MySQL dialect (`@parser-kit/sql/mysql`) against node-sql-parser in its
// MySQL mode, on input both accept: the coverage battery's `both` rows, one
// group per area, and the statements of a mysqldump file both parse (the dump
// made by MySQL 8.4's own mysqldump, test/mysql/dumps/tables-84.sql). Printing
// compares `mysql.stringify` with `sqlify`, each on its own parser's AST of the
// same statements, built outside the timed loop. Group names carry no counts
// (CONTRIBUTING.md). `pnpm bench:merge packages/sql/bench/mysql.bench.ts`
// refreshes only these groups in bench-baseline.json.

const nodeParser = new Parser();
const opt = { database: "MySQL" };
const nodeParses = (sql: string): boolean => {
  try {
    nodeParser.astify(sql, opt);
    return true;
  } catch {
    return false;
  }
};

const SHARED = MYSQL_BATTERY.filter((row) => row.expect === "both");
const AREAS = [...new Set(SHARED.map((row) => row.area))];

// The dump's statements, cut from the file by our spans (a script's text, its
// versioned comments included); only those node-sql-parser also parses.
const dumpText = readFileSync(new URL("../test/mysql/dumps/tables-84.sql", import.meta.url), "utf8");
const rows = dumpText.split("\n");
const offset = (p: { row: number; col: number }) =>
  rows.slice(0, p.row - 1).reduce((n, line) => n + line.length + 1, 0) + p.col - 1;
const DUMP = mysql
  .parseScript(dumpText)
  .filter((item): item is Stmt => item.kind !== "clientCommand")
  .map((stmt) => dumpText.slice(offset(stmt.span.start), offset(stmt.span.end)))
  .filter(nodeParses);

for (const area of AREAS) {
  const sqls = SHARED.filter((row) => row.area === area).map((row) => row.sql);
  describe(`mysql parse: ${area}`, () => {
    bench("@parser-kit/sql mysql.parse", () => {
      for (const sql of sqls) mysql.parse(sql);
    });
    bench("node-sql-parser astify (MySQL)", () => {
      for (const sql of sqls) nodeParser.astify(sql, opt);
    });
  });
}

describe("mysql parse: mysqldump statements", () => {
  bench("@parser-kit/sql mysql.parse", () => {
    for (const sql of DUMP) mysql.parse(sql);
  });
  bench("node-sql-parser astify (MySQL)", () => {
    for (const sql of DUMP) nodeParser.astify(sql, opt);
  });
});

// Printing: statements both sides parse and print.
const ours: Stmt[] = [];
const theirs: unknown[] = [];
for (const { sql } of SHARED) {
  try {
    const ast = nodeParser.astify(sql, opt);
    nodeParser.sqlify(ast as never, opt);
    ours.push(...mysql.parse(sql));
    theirs.push(ast);
  } catch {
    // A statement node-sql-parser can't print is left out.
  }
}

describe("mysql stringify vs sqlify", () => {
  bench("@parser-kit/sql mysql.stringify (compact)", () => {
    for (const stmt of ours) mysql.stringify(stmt);
  });
  bench("@parser-kit/sql mysql.stringify (width 80)", () => {
    for (const stmt of ours) mysql.stringify(stmt, { width: 80 });
  });
  bench("node-sql-parser sqlify (MySQL)", () => {
    for (const ast of theirs) nodeParser.sqlify(ast as never, opt);
  });
});
