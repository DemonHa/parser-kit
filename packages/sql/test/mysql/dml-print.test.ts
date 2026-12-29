// The MySQL DML printer through the shared runners (harness/): P1 (parses back
// to the same tree) and P2 (idempotent) at every width under each mode set in
// the matrix, P3 (the width-80 family golden) and P4 (every variant and field
// read). The parity goldens are pinned with the expressions' in
// expression-print.test.ts, one test per file.

import { describe, expect, it } from "vitest";
import type { DeleteMulti, DeleteSingle, DmlStmt, InsertSet, InsertValues, LoadColumn } from "../../src/mysql/dml";
import { createMysqlGrammar } from "../../src/mysql/grammar";
import { createMysqlPrinter } from "../../src/mysql/print";
import { familyGolden, idempotent, parsesBack, printedCoverage, WIDTHS } from "../harness/round-trip";
import { mysqlStatements } from "../mysql-adapter";
import { DML, DML_PRINTER_CASES, MALFORMED_DML } from "./dml-corpus";
import { MODE_SETS, type ModeSetName } from "./expression-corpus";

type DmlKind =
  | DmlStmt["kind"]
  | InsertValues["kind"]
  | InsertSet["kind"]
  | DeleteSingle["kind"]
  | DeleteMulti["kind"]
  | Extract<LoadColumn, { kind: "column" }>["kind"]
  | "default";

/** Every DML-tree variant; the type checker keeps the list complete. */
const KINDS: Record<DmlKind, true> = {
  insert: true,
  update: true,
  delete: true,
  loadData: true,
  do: true,
  callProcedure: true,
  insertValues: true,
  insertSet: true,
  single: true,
  multi: true,
  column: true,
  default: true,
};

const casesOf = (set: ModeSetName) => {
  const d = mysqlStatements(MODE_SETS[set]);
  return { d, cases: DML[set].map((source) => ({ source, stmt: d.parse(source)[0]! })) };
};

const print = (text: string, modes: string[] = []) =>
  createMysqlPrinter(modes).stmt(createMysqlGrammar(modes).statement.parse(text));

for (const set of Object.keys(MODE_SETS) as ModeSetName[]) {
  describe(`the MySQL DML printer, ${set}`, () => {
    const { d, cases } = casesOf(set);

    it("has cases", () => {
      expect(cases.length).toBeGreaterThan(300);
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

describe("the MySQL DML printer, default mode", () => {
  const { d, cases } = casesOf("default");

  it("P4: reads every variant and field of the trees it prints", () => {
    expect(printedCoverage(d, cases, Object.keys(KINDS))).toEqual({ kinds: [], fields: [] });
  });

  it("P3: pins the width-80 output of the DML", async () => {
    await expect(familyGolden(d, cases)).toMatchFileSnapshot("../stringify.mysql.dml.golden.sql");
  });

  it("refuses every malformed statement", () => {
    const parsed = MALFORMED_DML.filter((source) => {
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
    expect(DML_PRINTER_CASES.filter((source) => !DML.default.includes(source))).toEqual([]);
  });

  it("keeps the spellings the digest keeps", () => {
    expect(print("INSERT t VALUE (1) AS n ON DUPLICATE KEY UPDATE a := n.a")).toBe(
      "INSERT `t` VALUE (1) AS `n` ON DUPLICATE KEY UPDATE `a` := `n`.`a`",
    );
    expect(print("DELETE QUICK IGNORE QUICK t.* FROM t AS x")).toBe("DELETE QUICK IGNORE QUICK `t`.* FROM `t` AS `x`");
    expect(print("UPDATE t x SET a = 1")).toBe("UPDATE `t` `x` SET `a` = 1");
    expect(print("LOAD DATA INFILE 'f' INTO TABLE t COLUMNS TERMINATED BY ',' IGNORE 1 ROWS")).toBe(
      "LOAD DATA INFILE 'f' INTO TABLE `t` COLUMNS TERMINATED BY ',' IGNORE 1 ROWS",
    );
    expect(print("CALL p")).toBe("CALL `p`");
    expect(print("CALL p()")).toBe("CALL `p`()");
  });

  it("folds what the digest check's rewrites fold: CHARSET and a character set written as a string", () => {
    expect(print("LOAD DATA INFILE 'f' INTO TABLE t CHARSET 'latin1'")).toBe(
      "LOAD DATA INFILE 'f' INTO TABLE `t` CHARACTER SET latin1",
    );
  });

  it("backticks a function word before `(`, so it reads back as a name", () => {
    // oracle: keyword (table): function word: INSERT INTO count (a) spaced
    expect(print("INSERT INTO count (a) VALUES (1)")).toBe("INSERT INTO `count` (`a`) VALUES (1)");
    // oracle: keyword (routine): function word: CALL now () spaced
    expect(print("CALL now ()")).toBe("CALL `now`()");
    // oracle: keyword (alias): function word: a row alias spaced
    expect(print("INSERT INTO t VALUES (10, 1, 'x') AS max (x, y, z)")).toBe(
      "INSERT INTO `t` VALUES (10, 1, 'x') AS `max` (`x`, `y`, `z`)",
    );
    // oracle: keyword (table): function word: a LOAD table spaced
    expect(print("LOAD DATA INFILE 'f' INTO TABLE sum (a)")).toBe("LOAD DATA INFILE 'f' INTO TABLE `sum` (`a`)");
    // The printed forms parse under IGNORE_SPACE too, where the spaced forms don't.
    for (const text of ["INSERT INTO `count` (`a`) VALUES (1)", "CALL `now`()"]) {
      expect(() => createMysqlGrammar(["IGNORE_SPACE"]).statement.parse(text)).not.toThrow();
    }
  });

  it("prints MEMORY's word as MySQL's IDENT_sys reads it back", () => {
    expect(print("LOAD DATA INFILE 'f' INTO TABLE t MEMORY = 1G")).toBe(
      "LOAD DATA INFILE 'f' INTO TABLE `t` MEMORY = 1G",
    );
    // oracle: load: MEMORY
    expect(print("LOAD DATA INFILE 'f' INTO TABLE t MEMORY = 1024")).toBe(
      "LOAD DATA INFILE 'f' INTO TABLE `t` MEMORY = 1024",
    );
    // A backticked number is a name, not the number: it stays backticked.
    expect(print("LOAD DATA INFILE 'f' INTO TABLE t MEMORY = `1024`")).toBe(
      "LOAD DATA INFILE 'f' INTO TABLE `t` MEMORY = `1024`",
    );
    // oracle: check: load: MEMORY a backticked keyword (1531)
    expect(print("LOAD DATA INFILE 'f' INTO TABLE t MEMORY = `data`")).toBe(
      "LOAD DATA INFILE 'f' INTO TABLE `t` MEMORY = `data`",
    );
  });

  it("prints an assignment's value at the top level, as the parser reads it", () => {
    expect(print("UPDATE t SET a = b = c")).toBe("UPDATE `t` SET `a` = `b` = `c`");
    expect(createMysqlGrammar().statement.parse("UPDATE t SET a = b = c")).toMatchObject({
      set: [{ column: ["a"], value: { kind: "binary", op: "=" } }],
    });
  });
});
