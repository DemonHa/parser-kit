// The MySQL session-statement printer through the shared runners (harness/): P1
// (parses back to the same tree) and P2 (idempotent) at every width under each
// mode set in the matrix, P3 (the width-80 family golden) and P4 (every variant
// and field read). The parity goldens are pinned with the expressions' in
// expression-print.test.ts, one test per file.

import { describe, expect, it } from "vitest";
import { createMysqlGrammar } from "../../src/mysql/grammar";
import { createMysqlPrinter } from "../../src/mysql/print";
import type {
  Describe,
  ExplainTarget,
  SessionStmt,
  SetItem,
  SetWord,
  ShowFilter,
  SystemVariable,
  TransactionCharacteristic,
  User,
} from "../../src/mysql/session";
import { familyGolden, idempotent, parsesBack, printedCoverage, WIDTHS } from "../harness/round-trip";
import { mysqlStatements } from "../mysql-adapter";
import { MODE_SETS, type ModeSetName } from "./expression-corpus";
import { MALFORMED_SESSION, SESSION, SESSION_PRINTER_CASES } from "./session-corpus";

type SessionKind =
  | SessionStmt["kind"]
  | SetItem["kind"]
  | SystemVariable["kind"]
  | SetWord["kind"]
  | TransactionCharacteristic["kind"]
  | User["kind"]
  | ShowFilter["kind"]
  | NonNullable<Describe["column"]>["kind"]
  | Extract<ExplainTarget, { kind: "forConnection" }>["kind"]
  | "default";

/** Every session-tree variant; the type checker keeps the list complete. */
const KINDS: Record<SessionKind, true> = {
  set: true,
  setTransaction: true,
  setPassword: true,
  setRole: true,
  setDefaultRole: true,
  setResourceGroup: true,
  use: true,
  lockTables: true,
  lockInstance: true,
  unlock: true,
  startTransaction: true,
  begin: true,
  commit: true,
  rollback: true,
  rollbackTo: true,
  savepoint: true,
  releaseSavepoint: true,
  xa: true,
  xaRecover: true,
  prepare: true,
  execute: true,
  deallocatePrepare: true,
  show: true,
  describe: true,
  explain: true,
  setVariable: true,
  setNames: true,
  setCharset: true,
  systemVariable: true,
  setWord: true,
  isolation: true,
  access: true,
  user: true,
  currentUser: true,
  like: true,
  where: true,
  name: true,
  pattern: true,
  forConnection: true,
  default: true,
};

const casesOf = (set: ModeSetName) => {
  const d = mysqlStatements(MODE_SETS[set]);
  return { d, cases: SESSION[set].map((source) => ({ source, stmt: d.parse(source)[0]! })) };
};

const print = (text: string, modes: string[] = []) =>
  createMysqlPrinter(modes).stmt(createMysqlGrammar(modes).statement.parse(text));

for (const set of Object.keys(MODE_SETS) as ModeSetName[]) {
  describe(`the MySQL session printer, ${set}`, () => {
    const { d, cases } = casesOf(set);

    it("has cases", () => {
      expect(cases.length).toBeGreaterThan(400);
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

describe("the MySQL session printer, default mode", () => {
  const { d, cases } = casesOf("default");

  it("P4: reads every variant and field of the trees it prints", () => {
    expect(printedCoverage(d, cases, Object.keys(KINDS))).toEqual({ kinds: [], fields: [] });
  });

  it("P3: pins the width-80 output of the session statements", async () => {
    await expect(familyGolden(d, cases)).toMatchFileSnapshot("../stringify.mysql.session.golden.sql");
  });

  it("refuses every malformed statement", () => {
    const parsed = MALFORMED_SESSION.filter((source) => {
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
    expect(SESSION_PRINTER_CASES.filter((source) => !SESSION.default.includes(source))).toEqual([]);
  });

  it("keeps the spellings the digest keeps", () => {
    expect(print("SET @a := 1, LOCAL sql_mode = 'x', @@session.autocommit = ON, @@`sql_mode` = DEFAULT")).toBe(
      "SET @a := 1, LOCAL `sql_mode` = 'x', @@session.autocommit = ON, @@sql_mode = DEFAULT",
    );
    expect(print("LOCK TABLE t x READ LOCAL")).toBe("LOCK TABLE `t` `x` READ LOCAL");
    expect(print("ROLLBACK WORK TO s")).toBe("ROLLBACK WORK TO `s`");
    expect(print("DROP PREPARE s")).toBe("DROP PREPARE `s`");
    expect(print("SHOW FIELDS IN t IN db")).toBe("SHOW COLUMNS IN `t` IN `db`");
    expect(print("SHOW KEYS FROM t")).toBe("SHOW KEYS FROM `t`");
    expect(print("SHOW SESSION STATUS")).toBe("SHOW SESSION STATUS");
    expect(print("SHOW STORAGE ENGINES")).toBe("SHOW STORAGE ENGINES");
    expect(print("DESC t")).toBe("DESC `t`");
    expect(print("SHOW CREATE USER u@h")).toBe("SHOW CREATE USER `u`@'h'");
    expect(print("SHOW CREATE USER 'u'")).toBe("SHOW CREATE USER 'u'");
  });

  it("folds what MySQL's lexer reads as one token, and CHARSET as M5 and M6a do", () => {
    expect(print("DESCRIBE SELECT 1")).toBe("EXPLAIN SELECT 1");
    expect(print("SHOW SCHEMAS")).toBe("SHOW DATABASES");
    expect(print("SHOW CREATE SCHEMA db")).toBe("SHOW CREATE DATABASE `db`");
    expect(print("SET CHAR SET utf8mb4, CHARSET latin1")).toBe("SET CHARACTER SET utf8mb4, CHARACTER SET latin1");
    expect(print("SHOW CHARSET")).toBe("SHOW CHARACTER SET");
    expect(print("SET NAMES 'latin1'")).toBe("SET NAMES latin1");
  });

  it("backticks a scope word that names a variable's first part, so it reads back as no scope", () => {
    // oracle: check: set: @@ a backticked PERSIST first (1193)
    expect(print("SET @@`persist`.x = 1")).toBe("SET @@`persist`.x = 1");
    // oracle: check: set: @@ a backticked name holding a scope word (1193)
    expect(print("SET @@`global.sql_mode` = 1")).toBe("SET @@`global.sql_mode` = 1");
    // oracle: check: set: @@ a backticked part holding a dot (1193)
    expect(print("SET @@global.`a.b` = 1")).toBe("SET @@global.`a.b` = 1");
    // oracle: check: set: PERSIST_ONLY as a first part (1193)
    expect(print("SET persist_only.x = 1")).toBe("SET `persist_only`.`x` = 1");
    // oracle: set: DEFAULT as a first part
    expect(print("SET DEFAULT.key_buffer_size = 1")).toBe("SET `DEFAULT`.`key_buffer_size` = 1");
  });

  it("backticks a digit-led @@ part after a backticked one, which would otherwise lex as a number", () => {
    // oracle: check: set: @@ a digit-led part after a backticked one (1193)
    expect(print("SET @@`a-b`.`1` = 1")).toBe("SET @@`a-b`.`1` = 1");
    expect(print("SET @@x.`1` = 1")).toBe("SET @@x.1 = 1");
  });

  it("prints a SET value at the top level, as the parser reads it", () => {
    expect(print("SET @a = b = c")).toBe("SET @a = `b` = `c`");
    expect(print("SET sql_mode = BINARY, autocommit = BINARY 'x'")).toBe(
      "SET `sql_mode` = BINARY, `autocommit` = BINARY 'x'",
    );
  });

  it("prints an EXPLAIN format bare where it reads back as a name, else as written", () => {
    expect(print("EXPLAIN FORMAT = json SELECT 1")).toBe("EXPLAIN FORMAT = json SELECT 1");
    expect(print("EXPLAIN FORMAT = `json` SELECT 1")).toBe("EXPLAIN FORMAT = json SELECT 1");
    expect(print("EXPLAIN FORMAT = 'TREE' SELECT 1")).toBe("EXPLAIN FORMAT = 'TREE' SELECT 1");
    expect(print("EXPLAIN FORMAT = `a b` SELECT 1")).toBe("EXPLAIN FORMAT = `a b` SELECT 1");
  });

  it("prints a table named like a statement word as a name", () => {
    // oracle: describe: a table named do
    expect(print("EXPLAIN do")).toBe("EXPLAIN `do`");
    // oracle: describe: a table named format and a column
    expect(print("EXPLAIN format json")).toBe("EXPLAIN `format` `json`");
  });
});

describe("the MySQL session printer: SET's account forms", () => {
  const print = (text: string) => createMysqlPrinter().stmt(createMysqlGrammar().statement.parse(text));

  it("keeps the spellings the digest keeps", () => {
    expect(print("SET PASSWORD := 'x'")).toBe("SET PASSWORD := 'x'");
    expect(print("SET PASSWORD FOR u@h = \"x\" REPLACE 'y'")).toBe("SET PASSWORD FOR `u`@'h' = 'x' REPLACE 'y'");
    expect(print("SET PASSWORD TO RANDOM RETAIN CURRENT PASSWORD")).toBe(
      "SET PASSWORD TO RANDOM RETAIN CURRENT PASSWORD",
    );
    expect(print("SET RESOURCE GROUP g FOR 1 2, 3")).toBe("SET RESOURCE GROUP `g` FOR 1 2, 3");
    expect(print("SET ROLE ALL EXCEPT `event`")).toBe("SET ROLE ALL EXCEPT `event`");
    expect(print("SET DEFAULT ROLE NONE TO 'u'@'%'")).toBe("SET DEFAULT ROLE NONE TO 'u'@'%'");
  });
});
