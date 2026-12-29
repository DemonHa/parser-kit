// The MySQL DDL printer through the shared runners (harness/): P1 (parses back
// to the same tree) and P2 (idempotent) at every width under each mode set in
// the matrix, P3 (the width-80 family golden) and P4 (every variant and field
// read). The parity goldens are pinned with the expressions' in
// expression-print.test.ts, one test per file.

import { describe, expect, it } from "vitest";
import type { AlterItem, DatabaseOption, DdlStmt, TablespaceOption } from "../../src/mysql/ddl";
import { createMysqlGrammar } from "../../src/mysql/grammar";
import { createMysqlPrinter } from "../../src/mysql/print";
import { NotPrintableError } from "../../src/shared/print/errors";
import { familyGolden, idempotent, parsesBack, printedCoverage, WIDTHS } from "../harness/round-trip";
import { mysqlStatements } from "../mysql-adapter";
import { DDL, DDL_PRINTER_CASES, MALFORMED_DDL } from "./ddl-corpus";
import { MODE_SETS, type ModeSetName } from "./expression-corpus";

type DdlKind =
  | DdlStmt["kind"]
  | AlterItem["kind"]
  | DatabaseOption["kind"]
  | TablespaceOption["kind"]
  | "removePartitioning"
  | "user"
  | "currentUser"
  | "rawBody";

/** Every DDL-tree variant; the type checker keeps the list complete. */
const KINDS: Record<DdlKind, true> = {
  alterTable: true,
  dropTable: true,
  dropIndex: true,
  dropView: true,
  dropDatabase: true,
  dropRoutine: true,
  dropTablespace: true,
  dropLogfileGroup: true,
  dropServer: true,
  dropSpatialReferenceSystem: true,
  dropResourceGroup: true,
  truncate: true,
  renameTable: true,
  createTrigger: true,
  rawBody: true,
  createDatabase: true,
  alterDatabase: true,
  createView: true,
  alterView: true,
  algorithm: true,
  lock: true,
  addColumn: true,
  addColumns: true,
  addKey: true,
  changeColumn: true,
  modifyColumn: true,
  dropColumn: true,
  dropKey: true,
  keys: true,
  alterColumn: true,
  alterIndex: true,
  alterCheck: true,
  rename: true,
  renameKey: true,
  renameColumn: true,
  convertCharset: true,
  force: true,
  orderBy: true,
  tableOptions: true,
  validation: true,
  tablespace: true,
  addPartition: true,
  dropPartition: true,
  partitionOp: true,
  coalescePartition: true,
  reorganizePartition: true,
  exchangePartition: true,
  secondaryLoad: true,
  charset: true,
  collate: true,
  encryption: true,
  readOnly: true,
  engine: true,
  wait: true,
  no_wait: true,
  removePartitioning: true,
  user: true,
  currentUser: true,
};

const casesOf = (set: ModeSetName) => {
  const d = mysqlStatements(MODE_SETS[set]);
  return { d, cases: DDL[set].map((source) => ({ source, stmt: d.parse(source)[0]! })) };
};

const print = (text: string, modes: string[] = []) =>
  createMysqlPrinter(modes).stmt(createMysqlGrammar(modes).statement.parse(text));

for (const set of Object.keys(MODE_SETS) as ModeSetName[]) {
  describe(`the MySQL DDL printer, ${set}`, () => {
    const { d, cases } = casesOf(set);

    it("has cases", () => {
      expect(cases.length).toBeGreaterThan(250);
    });

    for (const width of WIDTHS) {
      it(`P1: parses back to the same tree at width ${width}`, () => {
        expect(parsesBack(d, cases, { width })).toEqual([]);
      });
    }

    it("P2: printing what it printed gives the same text", () => {
      expect(idempotent(d, cases, WIDTHS)).toEqual([]);
    });
  });
}

describe("the MySQL DDL printer, default mode", () => {
  const { d, cases } = casesOf("default");

  it("P4: reads every variant and field of the trees it prints", () => {
    expect(printedCoverage(d, cases, Object.keys(KINDS))).toEqual({ kinds: [], fields: [] });
  });

  it("P3: pins the width-80 output of the DDL statements", async () => {
    await expect(familyGolden(d, cases)).toMatchFileSnapshot("../stringify.mysql.ddl.golden.sql");
  });

  it("refuses every malformed statement", () => {
    const parsed = MALFORMED_DDL.filter((source) => {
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
    expect(DDL_PRINTER_CASES.filter((source) => !DDL.default.includes(source))).toEqual([]);
  });

  it("keeps the spellings the digest keeps", () => {
    expect(print("ALTER TABLE t ADD COLUMN b INT, ADD c INT")).toBe("ALTER TABLE `t` ADD COLUMN `b` INT, ADD `c` INT");
    expect(print("ALTER TABLE t DROP KEY k, DROP INDEX i")).toBe("ALTER TABLE `t` DROP KEY `k`, DROP INDEX `i`");
    expect(print("ALTER TABLE t RENAME u")).toBe("ALTER TABLE `t` RENAME `u`");
    expect(print("ALTER TABLE t RENAME AS u")).toBe("ALTER TABLE `t` RENAME AS `u`");
    expect(print("ALTER TABLE t RENAME = u")).toBe("ALTER TABLE `t` RENAME = `u`");
    expect(print("ALTER TABLE t OPTIMIZE PARTITION NO_WRITE_TO_BINLOG p0")).toBe(
      "ALTER TABLE `t` OPTIMIZE PARTITION NO_WRITE_TO_BINLOG `p0`",
    );
    expect(print("DROP TABLES t")).toBe("DROP TABLES `t`");
    expect(print("RENAME TABLES t TO u")).toBe("RENAME TABLES `t` TO `u`");
    expect(print("TRUNCATE t")).toBe("TRUNCATE `t`");
    expect(print("TRUNCATE TABLE t")).toBe("TRUNCATE TABLE `t`");
    expect(print("DROP TABLESPACE ts STORAGE ENGINE 'InnoDB'")).toBe("DROP TABLESPACE `ts` STORAGE ENGINE='InnoDB'");
    expect(print("CREATE DATABASE d CHARACTER SET utf8mb4 DEFAULT COLLATE utf8mb4_bin")).toBe(
      "CREATE DATABASE `d` CHARACTER SET utf8mb4 DEFAULT COLLATE utf8mb4_bin",
    );
  });

  it("folds what MySQL's lexer reads as one token, and CHARSET as the other statements do", () => {
    expect(print("CREATE SCHEMA d")).toBe("CREATE DATABASE `d`");
    expect(print("DROP SCHEMA d")).toBe("DROP DATABASE `d`");
    expect(print("ALTER SCHEMA d CHARSET utf8mb4")).toBe("ALTER DATABASE `d` CHARACTER SET utf8mb4");
    expect(print("ALTER TABLE t CONVERT TO CHAR SET 'utf8mb4'")).toBe(
      "ALTER TABLE `t` CONVERT TO CHARACTER SET utf8mb4",
    );
  });

  it("can't print NOT ENFORCED for HIGH_NOT_PRECEDENCE", () => {
    const tree = createMysqlGrammar().statement.parse("ALTER TABLE t ALTER CHECK c NOT ENFORCED");
    expect(() => createMysqlPrinter(["HIGH_NOT_PRECEDENCE"]).stmt(tree)).toThrow(NotPrintableError);
    expect(
      createMysqlPrinter(["HIGH_NOT_PRECEDENCE"]).stmt(
        createMysqlGrammar().statement.parse("ALTER TABLE t ALTER CHECK c ENFORCED"),
      ),
    ).toBe("ALTER TABLE `t` ALTER CHECK `c` ENFORCED");
  });

  it("prints a view's DEFINER as an account and its query through the queries family", () => {
    expect(print("CREATE DEFINER = u@localhost VIEW v AS SELECT 1")).toBe(
      "CREATE DEFINER=`u`@'localhost' VIEW `v` AS SELECT 1",
    );
    expect(print("ALTER DEFINER = CURRENT_USER() VIEW v (a) AS SELECT 1 WITH LOCAL CHECK OPTION")).toBe(
      "ALTER DEFINER=CURRENT_USER() VIEW `v` (`a`) AS SELECT 1 WITH LOCAL CHECK OPTION",
    );
  });

  it("backticks a function word naming a view, so it reads back as a name", () => {
    // oracle: create view: CREATE VIEW count (a) AS SELECT 1
    expect(print("CREATE VIEW count (a) AS SELECT 1")).toBe("CREATE VIEW `count` (`a`) AS SELECT 1");
    // oracle: create view: CREATE VIEW count (a) AS SELECT 1 (IGNORE_SPACE)
    expect(() => print("CREATE VIEW count (a) AS SELECT 1", ["IGNORE_SPACE"])).toThrow(/Expected a table name/);
    // The printed form reads back under IGNORE_SPACE too: backticked, it is a name.
    const tree = createMysqlGrammar().statement.parse("CREATE VIEW count (a) AS SELECT 1");
    expect(
      createMysqlGrammar(["IGNORE_SPACE"]).statement.parse(createMysqlPrinter(["IGNORE_SPACE"]).stmt(tree)),
    ).toMatchObject({
      kind: "createView",
      name: ["count"],
    });
  });
});

describe("the MySQL DDL printer: triggers", () => {
  const head = "CREATE TRIGGER g BEFORE INSERT ON t FOR EACH ROW ";

  it("prints the header in the spellings SHOW CREATE TRIGGER uses, and the body as written", () => {
    expect(
      print(
        `CREATE DEFINER = u@localhost TRIGGER IF NOT EXISTS db.g AFTER UPDATE ON db.t FOR EACH ROW FOLLOWS 'o' set  @a = 1`,
      ),
    ).toBe(
      "CREATE DEFINER=`u`@'localhost' TRIGGER IF NOT EXISTS `db`.`g` AFTER UPDATE ON `db`.`t` FOR EACH ROW FOLLOWS 'o' set  @a = 1",
    );
    expect(print(`${head}PRECEDES o BEGIN\n  SET @a = 1; -- a comment\nEND`)).toBe(
      "CREATE TRIGGER `g` BEFORE INSERT ON `t` FOR EACH ROW PRECEDES `o` BEGIN\n  SET @a = 1; -- a comment\nEND",
    );
    expect(print("DROP TRIGGER IF EXISTS db.g")).toBe("DROP TRIGGER IF EXISTS `db`.`g`");
  });

  it("prints a body only for the mode set it was read under", () => {
    // The body's meaning depends on the modes: `"x"` is a string by default and a name under ANSI_QUOTES.
    const tree = createMysqlGrammar().statement.parse(`${head}SET @a = "x"`);
    expect(createMysqlPrinter().stmt(tree)).toBe('CREATE TRIGGER `g` BEFORE INSERT ON `t` FOR EACH ROW SET @a = "x"');
    expect(() => createMysqlPrinter(["ANSI_QUOTES"]).stmt(tree)).toThrow(NotPrintableError);
    expect(() => createMysqlPrinter(["PIPES_AS_CONCAT"]).stmt(tree)).toThrow(
      /"rawBody" statement is not yet printable/,
    );
    // Read under a mode set, it prints for that mode set.
    const ansi = createMysqlGrammar(["ANSI_QUOTES"]).statement.parse(`${head}SET @a = "x"`);
    expect(createMysqlPrinter(["ANSI_QUOTES"]).stmt(ansi)).toContain('SET @a = "x"');
    expect(() => createMysqlPrinter().stmt(ansi)).toThrow(NotPrintableError);
  });
});
