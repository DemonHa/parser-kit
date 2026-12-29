// The oracle's server-free decisions (oracle-fixtures.ts), held to cases without a server.

import { describe, expect, it } from "vitest";
import { createMysqlGrammar } from "../../src/mysql/grammar";
import type { Query } from "../../src/mysql/select";
import {
  classOfRefusal,
  effectUnrunnable,
  fixturesOf,
  holdsPlaceholder,
  namesOtherDatabase,
  orderFixed,
  unrunnable,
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
