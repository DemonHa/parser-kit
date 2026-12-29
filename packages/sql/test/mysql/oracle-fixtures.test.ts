// The oracle's server-free decisions (oracle-fixtures.ts), held to cases without a server.

import { describe, expect, it } from "vitest";
import { createMysqlGrammar } from "../../src/mysql/grammar";
import { createMysqlPrinter } from "../../src/mysql/print";
import type { Query } from "../../src/mysql/select";
import {
  accountFixturesOf,
  classOfRefusal,
  effectUnrunnable,
  fixturesOf,
  holdsPlaceholder,
  maskedError,
  namesOtherDatabase,
  namesRealAccount,
  normaliseActionStatement,
  orderFixed,
  SCRATCH_ACCOUNTS,
  secretsOf,
  triggerFixturesOf,
  unrunnable,
  withPassword,
} from "./oracle-fixtures";

const of = (text: string) => fixturesOf(createMysqlGrammar().statement.parse(text));
const U = "CREATE TABLE u (b INT PRIMARY KEY)";

describe("the execution check's fixtures", () => {
  it("make u for a statement that names it anywhere", () => {
    expect(of("CREATE TABLE t (a INT REFERENCES u (b))")).toEqual({ fixtures: [U], show: { table: "t" } });
    expect(of("CREATE TABLE t (a INT, FOREIGN KEY (a) REFERENCES u (b))")).toEqual({
      fixtures: [U],
      show: { table: "t" },
    });
    expect(of("CREATE TABLE t LIKE u")).toEqual({ fixtures: [U], show: { table: "t" } });
    expect(of("CREATE TABLE t AS SELECT b FROM u")).toEqual({ fixtures: [U], show: { table: "t" } });
    expect(of("CREATE TABLE t AS TABLE u")).toEqual({ fixtures: [U], show: { table: "t" } });
    expect(of("CREATE TABLE t AS SELECT 1 AS a FROM DUAL WHERE EXISTS (SELECT b FROM u)")).toEqual({
      fixtures: [U],
      show: { table: "t" },
    });
    expect(of("CREATE TABLE t (a INT)")).toEqual({ fixtures: [], show: { table: "t" } });
  });

  it("make an index's table under the name the statement gives it", () => {
    const TABLE = "(a INT, b INT, c TEXT, user_id INT, status VARCHAR(20), total INT)";
    expect(of("CREATE INDEX i ON t (a)")).toEqual({ fixtures: [`CREATE TABLE t ${TABLE}`], show: { table: "t" } });
    expect(of("CREATE INDEX i ON count (a)")).toEqual({
      fixtures: [`CREATE TABLE \`count\` ${TABLE}`],
      show: { table: "count" },
    });
  });

  it("have no target for a query, which the execution check doesn't run", () => {
    expect(of("SELECT a FROM t")).toBeNull();
    expect(of("SELECT b FROM u")).toBeNull();
  });

  it("have no target for session statements, which the execution check doesn't run", () => {
    for (const text of [
      "SET @a = 1",
      "SET TRANSACTION READ ONLY",
      "USE oracle",
      "LOCK TABLES t READ",
      "LOCK INSTANCE FOR BACKUP",
      "UNLOCK TABLES",
      "START TRANSACTION",
      "BEGIN",
      "COMMIT",
      "ROLLBACK TO s",
      "SAVEPOINT s",
      "RELEASE SAVEPOINT s",
      "XA START 'x'",
      "XA RECOVER",
      "PREPARE s FROM 'SELECT 1'",
      "EXECUTE s",
      "DEALLOCATE PREPARE s",
      "SHOW TABLES",
      "DESCRIBE t",
      "EXPLAIN SELECT 1",
    ]) {
      expect(of(text), text).toBeNull();
    }
  });

  it("have no target for DML, which the execution check doesn't run", () => {
    for (const text of [
      "INSERT INTO t VALUES (1)",
      "REPLACE INTO u SELECT 1",
      "UPDATE t SET a = 1",
      "DELETE FROM u",
      "LOAD DATA INFILE 'f' INTO TABLE t",
      "DO 1",
      "CALL p()",
    ]) {
      expect(of(text), text).toBeNull();
    }
  });
  it("refuse to run any statement that names a database that may exist: only the scratch one is changed", () => {
    for (const text of [
      "DROP TABLE oracle_query.t",
      "TRUNCATE oracle_query.u",
      "ALTER TABLE t RENAME oracle_query.t",
      "ALTER TABLE t RENAME oracle.t",
      "RENAME TABLE t TO oracle.t",
      "ALTER TABLE oracle_ddl.t ADD b INT",
      "DROP VIEW oracle.v",
      "CREATE VIEW v AS SELECT * FROM oracle_query.t",
      "CREATE VIEW v AS SELECT oracle_query.t.a FROM t",
      "CREATE TABLE oracle.t2 (a INT)",
      "CREATE INDEX i ON oracle_query.t (a)",
      "ALTER TABLE t UNION = (oracle_query.t)",
      "CREATE TABLE t2 (a INT) ENGINE = MERGE UNION = (t, oracle_query.t)",
    ]) {
      expect(namesOtherDatabase(createMysqlGrammar().statement.parse(text)), text).not.toBeNull();
      expect(of(text), text).toBeNull();
    }
    // `db` and `select` name databases that don't exist on the servers: the statement fails there alike.
    expect(namesOtherDatabase(createMysqlGrammar().statement.parse("DROP TABLE IF EXISTS t, db.u"))).toBeNull();
    expect(namesOtherDatabase(createMysqlGrammar().statement.parse("ALTER TABLE select.t ADD b INT"))).toBeNull();
    // A column's table qualifier is no database.
    expect(namesOtherDatabase(createMysqlGrammar().statement.parse("CREATE VIEW v AS SELECT t.a FROM t"))).toBeNull();
    // ALTER TABLE's ORDER BY names columns: `t.a` is a table's column, `oracle.t.a` a database's.
    expect(namesOtherDatabase(createMysqlGrammar().statement.parse("ALTER TABLE t ORDER BY t.a"))).toBeNull();
    expect(namesOtherDatabase(createMysqlGrammar().statement.parse("ALTER TABLE t ORDER BY oracle.t.a"))).toBe(
      "oracle",
    );
  });

  it("have no target for DDL that changes server state beyond the scratch database", () => {
    for (const text of [
      "CREATE DATABASE d",
      "ALTER DATABASE d READ ONLY = 1",
      "DROP DATABASE d",
      "DROP FUNCTION f",
      "DROP PROCEDURE p",
      "DROP EVENT e",
      "DROP TABLESPACE ts",
      "DROP LOGFILE GROUP g",
      "DROP SERVER s",
      "DROP SPATIAL REFERENCE SYSTEM 4326",
      "DROP RESOURCE GROUP g",
    ]) {
      expect(of(text), text).toBeNull();
    }
  });

  it("make ALTER TABLE's table, partitioned for a partition command, with a foreign key to drop", () => {
    const BASE = "CREATE TABLE t (a INT, c INT, KEY k (a), CONSTRAINT c CHECK (c > 0)";
    const RANGE = " PARTITION BY RANGE (a) (PARTITION p0 VALUES LESS THAN (10), PARTITION p1 VALUES LESS THAN (20))";
    expect(of("ALTER TABLE t ADD b INT")).toEqual({ fixtures: [`${BASE})`], show: { table: "t" } });
    expect(of("ALTER TABLE t DROP PARTITION p0")).toEqual({ fixtures: [`${BASE})${RANGE}`], show: { table: "t" } });
    // u first: the foreign key `f` to drop references it.
    expect(of("ALTER TABLE t DROP FOREIGN KEY f")).toEqual({
      fixtures: [U, `${BASE}, CONSTRAINT f FOREIGN KEY (a) REFERENCES u (b))`],
      show: { table: "t" },
    });
    // The table is shown by its last new name after RENAME, and EXCHANGE's table is made.
    expect(of("ALTER TABLE t RENAME TO t2, RENAME t3")).toEqual({ fixtures: [`${BASE})`], show: { table: "t3" } });
    expect(of("ALTER TABLE t EXCHANGE PARTITION p0 WITH TABLE w")).toEqual({
      fixtures: [`${BASE})${RANGE}`, "CREATE TABLE `w` (a INT, b INT, c INT)", "INSERT INTO `w` VALUES (1, 2, 3)"],
      show: { table: "t" },
    });
    expect(of("ALTER TABLE t ADD FOREIGN KEY (a) REFERENCES u (b)")).toMatchObject({ fixtures: [U, `${BASE})`] });
  });

  it("make every table DROP, TRUNCATE and RENAME name, each with a row, and show the scratch database's list", () => {
    const T = ["CREATE TABLE t (a INT, b INT, c INT)", "INSERT INTO t VALUES (1, 2, 3)"];
    expect(of("DROP TABLE t, `x`")).toEqual({
      fixtures: [...T, "CREATE TABLE `x` (a INT, b INT, c INT)", "INSERT INTO `x` VALUES (1, 2, 3)"],
      show: { list: true },
    });
    // A permanent `t` for DROP TEMPORARY: a printed form that lost TEMPORARY would drop it.
    expect(of("DROP TEMPORARY TABLE t")).toEqual({ fixtures: T, show: { list: true } });
    expect(of("TRUNCATE TABLE t")).toEqual({ fixtures: T, show: { list: true } });
    expect(of("RENAME TABLE t TO t2, t2 TO t3")).toEqual({
      fixtures: [...T, "CREATE TABLE `t2` (a INT, b INT, c INT)", "INSERT INTO `t2` VALUES (1, 2, 3)"],
      show: { list: true },
    });
    expect(of("DROP TABLE u")).toEqual({ fixtures: [U], show: { list: true } });
    expect(of("DROP INDEX k ON t")).toEqual({
      fixtures: ["CREATE TABLE t (a INT, b INT, KEY `k` (b))"],
      show: { list: true, table: "t" },
    });
    expect(of("DROP INDEX `PRIMARY` ON t")).toEqual({
      fixtures: ["CREATE TABLE t (a INT, b INT, PRIMARY KEY (b))"],
      show: { list: true, table: "t" },
    });
  });

  it("make views over t, and the view itself for ALTER VIEW, CREATE OR REPLACE VIEW and DROP VIEW", () => {
    const T = ["CREATE TABLE t (a INT, b INT, c INT)", "INSERT INTO t VALUES (1, 2, 3)"];
    expect(of("CREATE VIEW v AS SELECT a FROM t JOIN w")).toEqual({
      fixtures: [...T, "CREATE TABLE `w` (a INT, b INT, c INT)", "INSERT INTO `w` VALUES (1, 2, 3)"],
      show: { view: "v" },
    });
    expect(of("ALTER VIEW v AS SELECT 1")).toEqual({
      fixtures: [...T, "CREATE VIEW `v` AS SELECT 1 AS x"],
      show: { view: "v" },
    });
    expect(of("CREATE OR REPLACE VIEW v AS SELECT 1")).toEqual({
      fixtures: [...T, "CREATE VIEW `v` AS SELECT 1 AS x"],
      show: { view: "v" },
    });
    expect(of("DROP VIEW v, w")).toEqual({
      fixtures: [...T, "CREATE VIEW `v` AS SELECT a FROM t", "CREATE VIEW `w` AS SELECT a FROM t"],
      show: { list: true },
    });
  });
});

const q = (text: string) => createMysqlGrammar().statement.parse(text) as Query;
const why = (text: string) => unrunnable(q(text), new Set(["rand"]));

describe("the result check's choices", () => {
  it("sends a text to PREPARE alone only when the lexer reads a placeholder in it", () => {
    expect(holdsPlaceholder("SELECT a FROM t LIMIT ?", "DEFAULT")).toBe(true);
    expect(holdsPlaceholder("SELECT /*!50000 ? */", "DEFAULT")).toBe(true);
    // A `?` in a string, a quoted name or a comment is no placeholder: the row keeps its digest check.
    expect(holdsPlaceholder("SELECT '?'", "DEFAULT")).toBe(false);
    expect(holdsPlaceholder('SELECT "?"', "ANSI_QUOTES")).toBe(false);
    expect(holdsPlaceholder("SELECT `?`", "DEFAULT")).toBe(false);
    expect(holdsPlaceholder("SELECT 1 -- ?", "DEFAULT")).toBe(false);
    expect(holdsPlaceholder("SELECT 1 /* ? */", "DEFAULT")).toBe(false);
    // A text the lexer refuses goes to the digest, which classes it.
    expect(holdsPlaceholder("SELECT 'unterminated ?", "DEFAULT")).toBe(false);
  });

  it("classes a PREPARE refusal; 1295 (not preparable) only for a placeholder text", () => {
    for (const placeholder of [false, true]) {
      expect(classOfRefusal(1064, "x", placeholder)).toEqual({ status: "rejected" });
      expect(classOfRefusal(1248, "x", placeholder)).toEqual({ status: "invalid", errno: 1248 });
    }
    // PREPARE parses before it refuses a statement it can't prepare (a syntax error or a parse-time
    // check comes first), so for a text that holds a `?` (classed by PREPARE alone) 1295 means the
    // grammar took it.
    expect(classOfRefusal(1295, "x", true)).toEqual({ status: "invalid", errno: 1295 });
    // After a digest refusal, PREPARE parsed what the digest's parse refused: no class can be read.
    expect(() => classOfRefusal(1295, "x", false)).toThrow(/digest refused it but PREPARE parsed it/);
  });

  it("compares a window only where each row's value is fixed", () => {
    expect(why("SELECT a, ROW_NUMBER() OVER (ORDER BY a) FROM t")).toBeNull();
    expect(why("SELECT a, SUM(a) OVER () FROM t")).toBeNull();
    expect(why("SELECT a, RANK() OVER () FROM t")).toBeNull();
    // A named window resolves through WINDOW, and through a window built on it.
    expect(why("SELECT a, LAG(a) OVER w FROM t WINDOW w AS (ORDER BY a)")).toBeNull();
    expect(why("SELECT a, LAG(a) OVER (w ROWS UNBOUNDED PRECEDING) FROM t WINDOW w AS (ORDER BY a)")).toBeNull();
    const unfixed = "a window over an unfixed order";
    expect(why("SELECT a, ROW_NUMBER() OVER () FROM t")).toBe(unfixed);
    expect(why("SELECT a, LAG(a) OVER w FROM t WINDOW w AS (ORDER BY b)")).toBe(unfixed);
    expect(why("SELECT a, LAG(a) OVER w FROM t WINDOW w AS ()")).toBe(unfixed);
    // Over a join, `a` repeats: ties.
    expect(why("SELECT t.a, ROW_NUMBER() OVER (ORDER BY t.a) FROM t JOIN u ON 1")).toBe(unfixed);
    expect(why("SELECT a, SUM(a) OVER (ROWS 1 PRECEDING) FROM t")).toBe(unfixed);
  });

  it("skips what can't be compared, and orders only by every output position", () => {
    expect(why("SELECT RAND() FROM t")).toBe("a volatile call");
    expect(why("SELECT a INTO @x FROM t")).toBe("INTO");
    expect(why("SELECT a FROM t LIMIT 1")).toBe("LIMIT without a fixed order");
    expect(why("SELECT a FROM t ORDER BY 1 LIMIT 1")).toBeNull();
    expect(orderFixed(q("SELECT a, b FROM t ORDER BY 1, 2"))).toBe(true);
    expect(orderFixed(q("SELECT a, b FROM t ORDER BY 1"))).toBe(false);
    expect(orderFixed(q("SELECT a FROM t UNION SELECT a FROM u ORDER BY 1"))).toBe(true);
    expect(orderFixed(q("SELECT a FROM t ORDER BY a"))).toBe(false);
  });
});

const effect = (text: string) => effectUnrunnable(createMysqlGrammar().statement.parse(text), new Set(["rand"]));

describe("the effect check's choices", () => {
  it("runs INSERT, REPLACE, UPDATE and DELETE over the fixtures", () => {
    for (const text of [
      "INSERT INTO t (a, b, c) VALUES (100, 1, 'x')",
      "REPLACE INTO t VALUES (1, 77, 'r')",
      "INSERT INTO t SET a = 100 AS n ON DUPLICATE KEY UPDATE b = n.b",
      "INSERT INTO t (a, b, c) SELECT a + 100, b, c FROM u",
      "UPDATE t AS x SET x.b = 1 WHERE x.a > 1 ORDER BY a LIMIT 2",
      "UPDATE t JOIN u ON t.a = u.a SET t.b = t.b + 1",
      "WITH c (k) AS (SELECT a FROM u) UPDATE t, c SET t.b = 9 WHERE t.a = c.k",
      "DELETE t.*, u FROM t JOIN u ON t.a = u.a",
      "DELETE x FROM t AS x WHERE x.a = 1",
      "DELETE FROM t ORDER BY a DESC LIMIT 1",
    ]) {
      expect(effect(text), text).toBeNull();
    }
  });

  it("skips what has no effect to compare, or one it can't fix", () => {
    expect(effect("LOAD DATA INFILE 'f' INTO TABLE t")).toBe("LOAD DATA");
    expect(effect("DO 1")).toBe("DO");
    expect(effect("CALL p()")).toBe("CALL");
    // Tables the query database doesn't hold: the rows that probe syntax.
    expect(effect("INSERT INTO status VALUES (1)")).toBe("a table other than t and u");
    expect(effect("UPDATE t, oracle_query.u SET t.b = 1")).toBe("a table other than t and u");
    expect(effect("DELETE FROM t WHERE a IN (SELECT a FROM v)")).toBe("a table other than t and u");
    // A LIMIT keeps rows MySQL chooses unless the order is on the key.
    expect(effect("UPDATE t SET b = 1 LIMIT 1")).toBe("LIMIT without an order on the key");
    expect(effect("DELETE FROM t ORDER BY b LIMIT 1")).toBe("LIMIT without an order on the key");
    // Which duplicate wins depends on the order a query gives its rows.
    expect(effect("REPLACE INTO t SELECT a, b, c FROM u")).toBe("duplicates from an unordered query");
    expect(effect("INSERT IGNORE INTO t SELECT a, b, c FROM u")).toBe("duplicates from an unordered query");
    expect(effect("INSERT INTO t SELECT a, b, c FROM u ON DUPLICATE KEY UPDATE b = 1")).toBe(
      "duplicates from an unordered query",
    );
    expect(effect("REPLACE INTO t SELECT a, b, c FROM u ORDER BY 1, 2, 3")).toBeNull();
    // A query the result check can't fix, as a source.
    expect(effect("INSERT INTO t (a) SELECT a + 100 FROM u LIMIT 1")).toBe("LIMIT without a fixed order");
    // A multi-table UPDATE whose value reads another table: which joined row wins depends on join order.
    expect(effect("UPDATE t JOIN u ON t.b = u.b SET t.c = u.c")).toBe("a multi-table value from another table");
    expect(effect("UPDATE t, u SET t.c = c")).toBe("a multi-table value from another table");
    // Variables, placeholders and volatile calls.
    expect(effect("UPDATE t SET b = @x")).toBe("a variable or placeholder");
    expect(effect("INSERT INTO t (a, b) VALUES (100, RAND())")).toBe("a volatile call");
  });
});

describe("the scratch rule for accounts (M7b)", () => {
  const stmt = (text: string) => createMysqlGrammar().statement.parse(text);
  const real = (text: string) => namesRealAccount(stmt(text));

  it("refuses every statement naming an account outside the allowlist, wherever it names it", () => {
    for (const text of [
      "DROP USER root",
      "DROP USER 'mysql.sys'@'localhost'",
      "ALTER USER oracle ACCOUNT LOCK",
      "RENAME USER m7b_u TO root",
      "GRANT m7b_r1 TO root",
      "GRANT root TO m7b_u",
      "SET DEFAULT ROLE m7b_r1 TO oracle",
      "ALTER USER CURRENT_USER IDENTIFIED BY 'x'",
      "DROP USER CURRENT_USER()",
      "GRANT SELECT ON t TO m7b_u AS root",
      "CREATE USER m7b_u DEFAULT ROLE root",
      "CREATE USER ''@'h'",
      // The allowlist matches exactly: MySQL's user names are case-sensitive.
      "CREATE USER M7B_U",
    ]) {
      expect(real(text), text).not.toBeNull();
      expect(accountFixturesOf(stmt(text)), text).toBeNull();
    }
  });

  it("refuses the statements that act on the session's own account or state", () => {
    for (const text of [
      "ALTER USER USER() IDENTIFIED BY 'x'",
      "SET PASSWORD = 'x'",
      "SET ROLE m7b_r1",
      "SET RESOURCE GROUP g",
      "GRANT PROXY ON m7b_u TO m7b_v",
      "REVOKE PROXY ON m7b_u FROM m7b_v",
      "ALTER USER m7b_u 2 FACTOR UNREGISTER",
    ]) {
      expect(real(text), text).not.toBeNull();
    }
  });

  it("refuses a grant level that is global or names a database that may exist", () => {
    for (const text of [
      "GRANT SELECT ON *.* TO m7b_u",
      "GRANT SELECT ON mysql.* TO m7b_u",
      "GRANT SELECT ON oracle.t TO m7b_u",
      "GRANT SELECT ON oracle_ddl.* TO m7b_u",
      "REVOKE SELECT ON oracle_query.t FROM m7b_u",
    ]) {
      expect(namesOtherDatabase(stmt(text)), text).not.toBeNull();
      expect(accountFixturesOf(stmt(text)), text).toBeNull();
    }
    expect(namesOtherDatabase(stmt("GRANT SELECT ON db.* TO m7b_u"))).toBeNull();
    expect(namesOtherDatabase(stmt("GRANT SELECT ON * TO m7b_u"))).toBeNull();
  });

  it("leaves a view's or trigger's DEFINER outside the rule, which only the oracle user can set", () => {
    expect(real("CREATE DEFINER = CURRENT_USER VIEW v AS SELECT 1")).toBeNull();
    expect(real("CREATE DEFINER = root@localhost VIEW v AS SELECT 1")).toBeNull();
    expect(fixturesOf(stmt("CREATE DEFINER = CURRENT_USER VIEW v AS SELECT 1"))).not.toBeNull();
    expect(
      triggerFixturesOf(stmt("CREATE DEFINER = CURRENT_USER TRIGGER g BEFORE INSERT ON t FOR EACH ROW SET NEW.a = 1")),
    ).not.toBeNull();
    expect(real("DROP USER CURRENT_USER")).toBe("CURRENT_USER");
  });

  it("refuses a trigger whose name, table or body names another database or an account", () => {
    for (const text of [
      "CREATE TRIGGER oracle.g BEFORE INSERT ON t FOR EACH ROW SET NEW.a = 1",
      "CREATE TRIGGER g BEFORE INSERT ON oracle_query.t FOR EACH ROW SET NEW.a = 1",
      "DROP TRIGGER oracle_query.g",
      "CREATE TRIGGER g BEFORE INSERT ON t FOR EACH ROW INSERT INTO oracle_query.t VALUES (1)",
      "CREATE TRIGGER g BEFORE INSERT ON t FOR EACH ROW BEGIN DELETE FROM `mysql`.`user`; END",
      "CREATE TRIGGER g BEFORE INSERT ON t FOR EACH ROW SET NEW.a = CURRENT_USER()",
      "CREATE TRIGGER g BEFORE INSERT ON t FOR EACH ROW SET @a = 'u'@'h'",
    ]) {
      expect(triggerFixturesOf(stmt(text)), text).toBeNull();
    }
    expect(
      triggerFixturesOf(stmt("CREATE TRIGGER g BEFORE INSERT ON t FOR EACH ROW SET NEW.a = OLD.a + 1")),
    ).not.toBeNull();
    expect(triggerFixturesOf(stmt("CREATE TRIGGER g BEFORE INSERT ON t FOR EACH ROW SET @a = 1"))).not.toBeNull();
  });

  it("names only names no server has", () => {
    expect([...SCRATCH_ACCOUNTS].every((name) => name.startsWith("m7b_"))).toBe(true);
  });
});

describe("the trigger check's fixtures (M7b)", () => {
  const plan = (text: string) => triggerFixturesOf(createMysqlGrammar().statement.parse(text));
  const T = ["CREATE TABLE t (a INT, b INT, c INT)", "INSERT INTO t VALUES (1, 2, 3)"];
  const Ut = ["CREATE TABLE `u` (a INT, b INT, c INT)", "INSERT INTO `u` VALUES (1, 2, 3)"];

  it("makes the trigger's table and u, and the trigger FOLLOWS or PRECEDES names", () => {
    expect(plan("CREATE TRIGGER g BEFORE INSERT ON t FOR EACH ROW SET NEW.a = 1")).toEqual({
      fixtures: [...T, ...Ut],
      table: "t",
    });
    expect(plan("CREATE TRIGGER g AFTER UPDATE ON t FOR EACH ROW FOLLOWS o SET @a = 1")).toEqual({
      fixtures: [...T, ...Ut, "CREATE TRIGGER `o` AFTER UPDATE ON `t` FOR EACH ROW SET @oracle_fired = 1"],
      table: "t",
    });
  });

  it("makes the trigger DROP TRIGGER drops, IF EXISTS or not", () => {
    for (const text of ["DROP TRIGGER g", "DROP TRIGGER IF EXISTS g"]) {
      expect(plan(text)).toEqual({
        fixtures: [...T, "CREATE TRIGGER `g` BEFORE INSERT ON t FOR EACH ROW SET @oracle_fired = 1"],
        table: "t",
      });
    }
    expect(plan("DROP FUNCTION f")).toBeNull();
  });
});

describe("the account check's fixtures (M7b)", () => {
  const plan = (text: string) => accountFixturesOf(createMysqlGrammar().statement.parse(text));
  const a = (user: string, host = "%") => ({ user, host });

  it("makes the accounts a statement needs, and none it creates", () => {
    expect(plan("CREATE USER m7b_u DEFAULT ROLE m7b_r1")).toMatchObject({
      users: [],
      roles: [a("m7b_r1")],
      strict1396: false,
    });
    expect(plan("ALTER USER m7b_u@localhost, m7b_v ACCOUNT LOCK")).toMatchObject({
      users: [a("m7b_u", "localhost"), a("m7b_v")],
      strict1396: true,
    });
    expect(plan("RENAME USER m7b_u TO m7b_v")).toMatchObject({ users: [a("m7b_u")], named: [a("m7b_u"), a("m7b_v")] });
    expect(plan("GRANT SELECT ON t TO m7b_u")).toMatchObject({ users: [a("m7b_u")], tables: ["t"] });
    expect(plan("GRANT SELECT ON db.* TO m7b_u")).toMatchObject({ tables: [] });
  });

  it("grants first what a REVOKE revokes and the roles DEFAULT ROLE sets", () => {
    const revoke = plan("REVOKE SELECT (a), INSERT ON t FROM m7b_u")!;
    expect(createMysqlPrinter().stmt(revoke.grants[0]!.privileges!)).toBe(
      "GRANT SELECT (`a`), INSERT ON `t` TO `m7b_u`",
    );
    expect(plan("REVOKE m7b_r1 FROM m7b_u")).toMatchObject({
      roles: [a("m7b_r1")],
      grants: [{ roles: [a("m7b_r1")], to: [a("m7b_u")] }],
    });
    expect(plan("SET DEFAULT ROLE m7b_r1 TO m7b_u")).toMatchObject({
      grants: [{ roles: [a("m7b_r1")], to: [a("m7b_u")] }],
    });
    expect(plan("ALTER USER m7b_u DEFAULT ROLE m7b_r1, m7b_r2")).toMatchObject({
      grants: [{ roles: [a("m7b_r1"), a("m7b_r2")], to: [a("m7b_u")] }],
    });
  });

  it("counts 1396 as a missing fixture only when the fixtures make every account, each named once", () => {
    expect(plan("DROP USER m7b_u")!.strict1396).toBe(true);
    expect(plan("DROP USER m7b_u, m7b_u")!.strict1396).toBe(false);
    expect(plan("CREATE USER m7b_u")!.strict1396).toBe(false);
    expect(plan("RENAME USER m7b_u TO m7b_v, m7b_v TO m7b_w")!.strict1396).toBe(false);
  });

  it("replaces every password literal, by span in the text and in the tree", () => {
    const text = "ALTER USER m7b_u IDENTIFIED BY 'x' REPLACE 'y'";
    const tree = createMysqlGrammar().statement.parse(text);
    expect(secretsOf(tree).map((s) => s.value)).toEqual(["x", "y"]);
    const replaced = withPassword(text, tree, "'p4ss'", "p4ss");
    expect(replaced.text).toBe("ALTER USER m7b_u IDENTIFIED BY 'p4ss' REPLACE 'p4ss'");
    expect(createMysqlPrinter().stmt(replaced.stmt)).toBe("ALTER USER `m7b_u` IDENTIFIED BY 'p4ss' REPLACE 'p4ss'");
    expect(secretsOf(createMysqlGrammar().statement.parse('SET PASSWORD FOR m7b_u = "x"')).map((s) => s.value)).toEqual(
      ["x"],
    );
    // A plugin's AS hash is no password: never replaced (and such a row never runs).
    expect(secretsOf(createMysqlGrammar().statement.parse("CREATE USER m7b_u IDENTIFIED WITH p AS 'h'"))).toEqual([]);
  });
});

describe("the account and trigger checks, round 1 of the PR review (M7b)", () => {
  const stmt = (text: string, modes: string[] = []) => createMysqlGrammar(modes).statement.parse(text);

  it("never runs a statement holding a hash, however AS is spaced", () => {
    for (const text of [
      "CREATE USER m7b_u IDENTIFIED WITH caching_sha2_password AS 'x'",
      "CREATE USER m7b_u IDENTIFIED WITH caching_sha2_password AS'x'",
      "CREATE USER m7b_u IDENTIFIED WITH caching_sha2_password AS/**/'x'",
      "ALTER USER m7b_u IDENTIFIED WITH p AS 0x41",
      "CREATE USER m7b_u IDENTIFIED WITH p INITIAL AUTHENTICATION IDENTIFIED WITH q AS 'h'",
    ]) {
      expect(accountFixturesOf(stmt(text)), text).toBeNull();
    }
  });

  it("refuses a trigger body naming a database in double quotes under ANSI_QUOTES", () => {
    const text = 'CREATE TRIGGER g BEFORE INSERT ON t FOR EACH ROW INSERT INTO "oracle_query".t VALUES (1)';
    expect(triggerFixturesOf(stmt(text, ["ANSI_QUOTES"]))).toBeNull();
  });

  it("masks the run-time password out of an error, and drops the SQL text it carries", () => {
    const error = Object.assign(new Error("Operation CREATE USER failed for 'm7b_u'@'%' IDENTIFIED BY 's3cret'"), {
      sql: "CREATE USER 'm7b_u'@'%' IDENTIFIED BY 's3cret'",
      errno: 1396,
    });
    const masked = maskedError(error, "s3cret");
    expect(masked.message).not.toContain("s3cret");
    expect(masked).not.toHaveProperty("sql");
    expect((masked as { errno?: number }).errno).toBe(1396);
  });

  it("collapses the whitespace of a stored trigger body, as a body crossing a versioned comment keeps it", () => {
    expect(normaliseActionStatement("BEGIN  SET @a = 1;\n   END")).toBe("BEGIN SET @a = 1; END");
  });

  it("makes the roles GRANT … AS … WITH ROLE names", () => {
    expect(accountFixturesOf(stmt("GRANT SELECT ON t TO m7b_u AS m7b_v WITH ROLE m7b_r1"))).toMatchObject({
      users: [
        { user: "m7b_u", host: "%" },
        { user: "m7b_v", host: "%" },
      ],
      roles: [{ user: "m7b_r1", host: "%" }],
      grants: [{ roles: [{ user: "m7b_r1", host: "%" }], to: [{ user: "m7b_v", host: "%" }] }],
    });
  });

  it("routes every kind: plans for the ones the account check runs, null for the rest", () => {
    for (const text of [
      "CREATE ROLE m7b_r1",
      "DROP ROLE m7b_r1",
      "GRANT m7b_r1 TO m7b_u",
      "REVOKE ALL, GRANT OPTION FROM m7b_u",
      "SET PASSWORD FOR m7b_u = 'x'",
    ]) {
      expect(accountFixturesOf(stmt(text)), text).not.toBeNull();
    }
    for (const text of [
      "ALTER USER USER() IDENTIFIED BY 'x'",
      "GRANT PROXY ON m7b_u TO m7b_v",
      "REVOKE PROXY ON m7b_u FROM m7b_v",
      "SET ROLE m7b_r1",
      "SET RESOURCE GROUP g",
      "SET PASSWORD = 'x'",
      "ALTER USER m7b_u 2 FACTOR UNREGISTER",
      "CREATE TRIGGER g BEFORE INSERT ON t FOR EACH ROW SET @a = 1",
    ]) {
      expect(accountFixturesOf(stmt(text)), text).toBeNull();
    }
    // The table check runs neither triggers nor account statements: their own checks do.
    for (const text of [
      "CREATE TRIGGER g BEFORE INSERT ON t FOR EACH ROW SET @a = 1",
      "DROP TRIGGER g",
      "CREATE USER m7b_u",
      "GRANT SELECT ON t TO m7b_u",
      "SET DEFAULT ROLE m7b_r1 TO m7b_u",
    ]) {
      expect(fixturesOf(stmt(text)), text).toBeNull();
    }
    expect(triggerFixturesOf(stmt("CREATE USER m7b_u"))).toBeNull();
  });
});
