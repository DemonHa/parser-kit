// The MySQL statement printer (CREATE TABLE, CREATE INDEX) through the shared
// runners (harness/): P1 (parses back to the same tree) and P2 (idempotent) at
// every width under each mode set in the matrix, P3 (the width-80 family
// golden) and P4 (every variant and field read). The parity goldens are pinned
// with the expressions' in expression-print.test.ts, one test per file.

import { describe, expect, it } from "vitest";
import type { AccountStmt } from "../../src/mysql/accounts";
import type { DdlStmt } from "../../src/mysql/ddl";
import type { DmlStmt } from "../../src/mysql/dml";
import { createMysqlGrammar } from "../../src/mysql/grammar";
import { createMysqlPrinter } from "../../src/mysql/print";
import type { SessionStmt } from "../../src/mysql/session";
import type { ColumnAttribute, IndexOption, Stmt, TableKey } from "../../src/mysql/tables";
import { NotPrintableError } from "../../src/shared/print/errors";
import { familyGolden, idempotent, parsesBack, printedCoverage, WIDTHS } from "../harness/round-trip";
import { mysqlStatements } from "../mysql-adapter";
import { MODE_SETS, type ModeSetName } from "./expression-corpus";
import { MALFORMED_STATEMENTS, STATEMENTS, TABLE_PRINTER_CASES } from "./tables-corpus";

type TableKind =
  | Exclude<Stmt["kind"], "query" | DmlStmt["kind"] | SessionStmt["kind"] | DdlStmt["kind"] | AccountStmt["kind"]>
  | ColumnAttribute["kind"]
  | TableKey["kind"]
  | IndexOption["kind"]
  | "column"
  | "dataType"
  | "now"
  | "exprDefault"
  | "maxvalue"
  | "valuesRow"
  | "algorithm"
  | "lock";

/** Every statement-tree variant; the type checker keeps the list complete. */
const KINDS: Record<TableKind, true> = {
  createTable: true,
  createTableLike: true,
  createIndex: true,
  column: true,
  dataType: true,
  now: true,
  exprDefault: true,
  maxvalue: true,
  valuesRow: true,
  algorithm: true,
  lock: true,
  null: true,
  notNull: true,
  notSecondary: true,
  default: true,
  onUpdate: true,
  autoIncrement: true,
  serialDefaultValue: true,
  primaryKey: true,
  unique: true,
  comment: true,
  collate: true,
  columnFormat: true,
  storage: true,
  srid: true,
  visible: true,
  invisible: true,
  engineAttribute: true,
  secondaryEngineAttribute: true,
  check: true,
  index: true,
  fulltext: true,
  spatial: true,
  foreignKey: true,
  using: true,
  keyBlockSize: true,
  withParser: true,
};

const casesOf = (set: ModeSetName) => {
  const d = mysqlStatements(MODE_SETS[set]);
  return { d, cases: STATEMENTS[set].map((source) => ({ source, stmt: d.parse(source)[0]! })) };
};

for (const set of Object.keys(MODE_SETS) as ModeSetName[]) {
  describe(`the MySQL statement printer, ${set}`, () => {
    const { d, cases } = casesOf(set);

    it("has cases", () => {
      expect(cases.length).toBeGreaterThan(200);
    });

    for (const width of WIDTHS) {
      it(`P1: parses back to the same tree at width ${width}`, () => {
        expect(parsesBack(d, cases, { width })).toEqual([]);
      });
    }

    it("P2: printing what it printed gives the same text", () => {
      expect(idempotent(d, cases, WIDTHS)).toEqual([]);
    });

    it("P4: reads every variant and field of the trees it prints", () => {
      expect(printedCoverage(d, cases, Object.keys(KINDS))).toEqual({ kinds: [], fields: [] });
    });
  });
}

describe("the MySQL statement printer, default mode", () => {
  const { d, cases } = casesOf("default");

  it("P3: pins the width-80 output of the statements", async () => {
    await expect(familyGolden(d, cases)).toMatchFileSnapshot("../stringify.mysql.tables.golden.sql");
  });

  it("refuses every malformed statement", () => {
    const parsed = MALFORMED_STATEMENTS.filter((source) => {
      try {
        createMysqlGrammar().statements.parse(source);
        return true;
      } catch {
        return false;
      }
    });
    expect(parsed).toEqual([]);
  });

  it("prints every printer case", () => {
    expect(TABLE_PRINTER_CASES.filter((source) => !STATEMENTS.default.includes(source))).toEqual([]);
  });

  it("ends statements as `semicolons` says", () => {
    const printer = createMysqlPrinter();
    const list = createMysqlGrammar().statements.parse("CREATE TABLE t (a INT); CREATE INDEX i ON t (a)");
    expect(printer.statements(list)).toBe("CREATE TABLE `t` (`a` INT);\nCREATE INDEX `i` ON `t` (`a`);");
    expect(printer.statements(list, { semicolons: "between" })).toBe(
      "CREATE TABLE `t` (`a` INT);\nCREATE INDEX `i` ON `t` (`a`)",
    );
    expect(printer.statements(list, { semicolons: "never" })).toBe(
      "CREATE TABLE `t` (`a` INT)\nCREATE INDEX `i` ON `t` (`a`)",
    );
    expect(printer.stmt(list[0]!)).toBe("CREATE TABLE `t` (`a` INT)");
  });

  it("refuses to print NOT ENFORCED for a HIGH_NOT_PRECEDENCE target, which can't read it", () => {
    const tree = createMysqlGrammar().statement.parse("CREATE TABLE t (a INT, CHECK (a > 0) NOT ENFORCED)");
    expect(() => createMysqlPrinter(["HIGH_NOT_PRECEDENCE"]).stmt(tree)).toThrow(NotPrintableError);
    expect(createMysqlPrinter().stmt(tree)).toBe("CREATE TABLE `t` (`a` INT, CHECK (`a` > 0) NOT ENFORCED)");
  });

  it("prints a generated column's storage only when written", () => {
    const printer = createMysqlPrinter();
    const print = (text: string) => printer.stmt(createMysqlGrammar().statement.parse(text));
    // oracle: generated: no storage
    expect(print("CREATE TABLE t (a INT AS (1))")).toBe("CREATE TABLE `t` (`a` INT GENERATED ALWAYS AS (1))");
    expect(print("CREATE TABLE t (a INT AS (1) STORED)")).toBe(
      "CREATE TABLE `t` (`a` INT GENERATED ALWAYS AS (1) STORED)",
    );
  });
});
