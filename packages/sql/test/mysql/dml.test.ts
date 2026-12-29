// The MySQL DML grammar (src/mysql/dml.ts), one describe per statement.
// Acceptance itself is held to the servers by the oracle corpus (dml-rows.ts);
// these tests pin the trees and the messages, for the rules the grammar decides
// itself. Tests marked `// oracle: <note>` point at the corpus row with that
// note.

import { stripSpans } from "@parser-kit/core";
import { describe, expect, it } from "vitest";
import { createMysqlGrammar } from "../../src/mysql/grammar";
import type { Stmt } from "../../src/mysql/tables";
import { QUERIES } from "./select-corpus";

const parse = (text: string, modes: string[] = []): Stmt => createMysqlGrammar(modes).statement.parse(text);
const tree = (text: string, modes: string[] = []) => stripSpans(parse(text, modes)) as Record<string, any>;
const fails = (text: string, message: RegExp | string, modes: string[] = []) =>
  expect(() => parse(text, modes)).toThrow(message);
const n = (raw: string) => ({ kind: "number", raw });
const name = (...parts: string[]) => ({ kind: "name", parts });
const table = (...parts: string[]) => ({ kind: "table", name: parts, hints: [] });
const set = (column: string[], value: unknown) => ({ column, value });

describe("statements", () => {
  it("dispatch on their first word, and say what may start one", () => {
    fails("FLUSH TABLES", 'Expected a statement but found "flush" (1:0)');
    fails("", "Expected a statement but found end of input");
    // oracle: update: WITH
    expect(tree("WITH c AS (SELECT 1 AS k) UPDATE t SET b = 1")).toMatchObject({ kind: "update", with: {} });
    // oracle: delete: WITH
    expect(tree("WITH c AS (SELECT 1 AS k) DELETE FROM t")).toMatchObject({ kind: "delete", with: {} });
    expect(tree("WITH c AS (SELECT 1) SELECT 1")).toMatchObject({ kind: "query", with: {} });
    // oracle: insert query: a WITH then a WITH
    fails(
      "WITH c AS (SELECT 1) INSERT INTO t SELECT 1",
      'Expected a query (SELECT, TABLE, VALUES or a parenthesised query), UPDATE or DELETE but found "insert"',
    );
    // oracle: update: WITH twice
    fails(
      "WITH c AS (SELECT 1) WITH d AS (SELECT 1) UPDATE t SET b = 1",
      'Expected a query (SELECT, TABLE, VALUES or a parenthesised query), UPDATE or DELETE but found "with"',
    );
    // oracle: update: WITH in parentheses
    fails("(WITH c AS (SELECT 1) UPDATE t SET b = 1)", /but found "update"/);
    // oracle: replace: the function at the start
    fails("REPLACE('a', 'b', 'c')", /Expected a table name but found "\("/);
  });

  it("keep a statement's WITH on the query when a query follows it", () => {
    // The statement's WITH is read once, then handed to the query: the trees are the same as before.
    for (const text of QUERIES.default.filter((q) => q.startsWith("WITH"))) {
      const t = tree(text);
      expect(t.kind, text).toBe("query");
      expect(t.with, text).toBeDefined();
    }
  });
});

describe("INSERT and REPLACE", () => {
  it("read VALUES rows with DEFAULT, and the head's spellings", () => {
    // oracle: insert: DEFAULT in a row
    expect(tree("INSERT INTO t VALUES (10, DEFAULT, DEFAULT)")).toEqual({
      kind: "insert",
      options: [],
      into: true,
      table: ["t"],
      source: {
        kind: "insertValues",
        keyword: "values",
        rows: [{ items: [n("10"), { kind: "default" }, { kind: "default" }] }],
      },
    });
    // oracle: insert: VALUE two rows
    expect(tree("INSERT INTO t (a, b) VALUE (10, 1), (11, 2)")).toMatchObject({
      columns: [["a"], ["b"]],
      source: { keyword: "value", rows: [{ items: [n("10"), n("1")] }, { items: [n("11"), n("2")] }] },
    });
    // oracle: insert: empty rows
    expect(tree("INSERT t VALUES ()")).toMatchObject({ source: { rows: [{ items: [] }] } });
    expect(tree("INSERT t VALUES ()").into).toBeUndefined();
    // oracle: insert: an empty column list
    expect(tree("INSERT INTO t () VALUES ()")).toMatchObject({ columns: [] });
    // oracle: insert: qualified columns
    expect(tree("INSERT INTO t (t.a, oracle_query.t.b) VALUES (10, 1)")).toMatchObject({
      columns: [
        ["t", "a"],
        ["oracle_query", "t", "b"],
      ],
    });
    // oracle: insert: DEFAULT(col) in a row
    expect(tree("INSERT INTO t VALUES (DEFAULT(b))").source.rows[0].items[0]).toMatchObject({ kind: "valuesOf" });
  });

  it("read the options in MySQL's order, REPLACE's fewer", () => {
    // oracle: insert options: HIGH_PRIORITY IGNORE
    expect(tree("INSERT HIGH_PRIORITY IGNORE INTO t VALUES (1)")).toMatchObject({
      options: ["high_priority", "ignore"],
    });
    // oracle: insert options: IGNORE before LOW_PRIORITY
    fails("INSERT IGNORE LOW_PRIORITY INTO t VALUES (1)", /found "low_priority"/);
    // oracle: insert options: IGNORE twice
    fails("INSERT IGNORE IGNORE INTO t VALUES (1)", /found "ignore"/);
    // oracle: replace: DELAYED
    expect(tree("REPLACE DELAYED INTO t VALUES (1)")).toMatchObject({ replace: true, options: ["delayed"] });
    // oracle: replace: HIGH_PRIORITY
    fails("REPLACE HIGH_PRIORITY INTO t VALUES (1)", /found "high_priority"/);
    // oracle: replace: IGNORE
    fails("REPLACE IGNORE INTO t VALUES (1)", /found "ignore"/);
  });

  it("read SET only without a column list", () => {
    // oracle: insert set: SET :=
    expect(tree("INSERT INTO t SET a := 10, b = DEFAULT")).toMatchObject({
      source: {
        kind: "insertSet",
        assignments: [{ column: ["a"], assign: ":=", value: n("10") }, set(["b"], { kind: "default" })],
      },
    });
    // oracle: insert set: SET after a column list
    fails("INSERT INTO t (a) SET a = 10", 'Expected VALUES or a query but found "set"');
    // oracle: insert set: SET a parenthesised target
    fails("INSERT INTO t SET (a) = 10", /Expected a column name but found "\("/);
  });

  it("read a query source, and tell `(` of a query from a column list", () => {
    // oracle: insert query: a parenthesised SELECT
    expect(tree("INSERT INTO t (SELECT a FROM u)")).toMatchObject({
      source: { kind: "query", body: { kind: "parenQuery" } },
    });
    expect(tree("INSERT INTO t (SELECT a FROM u)").columns).toBeUndefined();
    // oracle: insert query: columns then a parenthesised SELECT
    expect(tree("INSERT INTO t (a, b) (SELECT a, b FROM u)")).toMatchObject({
      columns: [["a"], ["b"]],
      source: { body: { kind: "parenQuery" } },
    });
    // oracle: insert query: a doubly parenthesised SELECT
    expect(tree("INSERT INTO t ((SELECT 1))")).toMatchObject({ source: { kind: "query" } });
    // oracle: insert query: VALUES ROW with ORDER BY
    expect(tree("INSERT INTO t VALUES ROW(10, 1, 'x') ORDER BY 1")).toMatchObject({
      source: { kind: "query", body: { kind: "values" }, orderBy: [{ expr: n("1") }] },
    });
    // oracle: insert query: a parenthesised row then ROW
    fails("INSERT INTO t VALUES (10, 1, 'x'), ROW(11, 2, 'y')", /found "row"/);
    // oracle: insert query: VALUE ROW
    fails("INSERT INTO t VALUE ROW(1)", /Expected "\(" but found "row"/);
    // oracle: insert query: a SELECT's INTO after its items
    expect(tree("INSERT INTO t SELECT 10 INTO @x")).toMatchObject({ source: { body: { into: { kind: "vars" } } } });
    // oracle: insert query: the query-level INTO
    fails("INSERT INTO t SELECT 10 FROM DUAL INTO @x", /found "into"/);
    // oracle: insert query: TABLE
    expect(tree("INSERT INTO t TABLE u")).toMatchObject({ source: { body: { kind: "tableQuery", name: ["u"] } } });
  });

  it("read a row alias after VALUES or SET only, with AS", () => {
    // oracle: row alias: with columns
    expect(tree("INSERT INTO t VALUES (1) AS n (x, y, z) ON DUPLICATE KEY UPDATE c = z")).toMatchObject({
      alias: { name: "n", columns: ["x", "y", "z"] },
      onDuplicate: [set(["c"], name("z"))],
    });
    // oracle: row alias: after SET
    expect(tree("INSERT INTO t SET a = 1 AS n")).toMatchObject({ alias: { name: "n" } });
    // oracle: row alias: without AS
    fails("INSERT INTO t VALUES (1) n", 'Expected the end of the statement but found "n"');
    // oracle: row alias: after TABLE
    fails("INSERT INTO t TABLE u AS n", /found "as"/);
    // oracle: row alias: after VALUES ROW
    fails("INSERT INTO t VALUES ROW(1) AS n", /found "as"/);
    // oracle: row alias: on REPLACE
    fails("REPLACE INTO t VALUES (1) AS n", /found "as"/);
    // oracle: row alias: with an empty column list
    fails("INSERT INTO t VALUES (1) AS n ()", /Expected a column name but found "\)"/);
    // oracle: row alias: a string
    fails("INSERT INTO t VALUES (1) AS 'n'", /Expected a row alias/);
    // oracle: row alias: KEY as the alias
    fails("INSERT INTO t VALUES (1) AS key", /Expected a row alias/);
    // oracle: keyword (alias): row alias: QUALIFY as the alias
    expect(tree("INSERT INTO t VALUES (1) AS qualify")).toMatchObject({ alias: { name: "qualify" } });
  });

  it("read ON DUPLICATE KEY UPDATE once, last, on INSERT only", () => {
    // oracle: odku: after SELECT
    expect(tree("INSERT INTO t SELECT a, b, c FROM u ON DUPLICATE KEY UPDATE b = 99")).toMatchObject({
      source: { kind: "query" },
      onDuplicate: [set(["b"], n("99"))],
    });
    // oracle: odku: a three-part target
    expect(tree("INSERT INTO t VALUES (1) ON DUPLICATE KEY UPDATE oracle_query.t.b = 99")).toMatchObject({
      onDuplicate: [set(["oracle_query", "t", "b"], n("99"))],
    });
    // oracle: odku: a four-part target
    fails("INSERT INTO t VALUES (1) ON DUPLICATE KEY UPDATE x.oracle_query.t.b = 99", /found "\."/);
    // oracle: odku: twice
    fails("INSERT INTO t VALUES (1) ON DUPLICATE KEY UPDATE b = 1 ON DUPLICATE KEY UPDATE c = 2", /found "on"/);
    // oracle: odku: on REPLACE
    fails("REPLACE INTO t VALUES (1) ON DUPLICATE KEY UPDATE b = 1", /found "on"/);
    // oracle: odku: after a join without a condition
    fails("INSERT INTO t SELECT t.* FROM t JOIN u ON DUPLICATE KEY UPDATE b = 1", /found "key"/);
    // oracle: odku: after a join with a condition
    expect(
      tree("INSERT INTO t SELECT t.* FROM t JOIN u ON t.a = u.a ON DUPLICATE KEY UPDATE b = 1").onDuplicate,
    ).toHaveLength(1);
  });

  it("read PARTITION before the column list, not empty", () => {
    // oracle: insert partition: PARTITION with columns
    expect(tree("INSERT INTO t PARTITION (p0, p1) (a) VALUES (10)")).toMatchObject({
      partitions: ["p0", "p1"],
      columns: [["a"]],
    });
    // oracle: insert partition: an empty PARTITION
    fails("INSERT INTO t PARTITION () VALUES (1)", /Expected a partition name/);
  });
});

describe("UPDATE", () => {
  it("reads the clauses, with LIMIT's one value", () => {
    // oracle: update: all the clauses
    expect(tree("UPDATE t SET b = 1, c = DEFAULT WHERE a > 1 ORDER BY a DESC LIMIT 2")).toEqual({
      kind: "update",
      options: [],
      tables: [table("t")],
      set: [set(["b"], n("1")), set(["c"], { kind: "default" })],
      where: { kind: "binary", op: ">", left: name("a"), right: n("1") },
      orderBy: [{ expr: name("a"), dir: "desc" }],
      limit: n("2"),
    });
    // oracle: update: LIMIT n, m
    fails("UPDATE t SET b = 1 LIMIT 1, 2", /found ","/);
    // oracle: update: LIMIT a user variable
    fails("UPDATE t SET b = 1 LIMIT @x", /Expected a whole number, \? or a variable/);
    // oracle: update: IGNORE before LOW_PRIORITY
    fails("UPDATE IGNORE LOW_PRIORITY t SET b = 1", /found "t"|Expected/);
    // oracle: update: a row target
    fails("UPDATE t SET (b, c) = (1, 'x')", /Expected a column name/);
  });

  it("reads table references as FROM does, without DUAL", () => {
    // oracle: update: a join
    expect(tree("UPDATE t JOIN u ON t.a = u.a SET t.b = u.b")).toMatchObject({
      tables: [{ kind: "join", left: table("t"), right: table("u") }],
    });
    // oracle: update: PARTITION then an alias
    expect(tree("UPDATE t PARTITION (p0) AS x SET b = 1")).toMatchObject({
      tables: [{ partitions: ["p0"], alias: { name: "x", as: true } }],
    });
    // oracle: update: DUAL
    fails("UPDATE DUAL SET b = 1", 'Expected a table name but found "dual"');
    // oracle: update: DUAL in a list
    fails("UPDATE t, DUAL SET t.b = 1", /found "dual"/);
    // oracle: update: TABLESAMPLE
    expect(tree("UPDATE t TABLESAMPLE SYSTEM (10) SET b = 1").tables[0].sample).toBeDefined();
  });
});

describe("DELETE", () => {
  it("reads a single table: alias before PARTITION, then ORDER BY and LIMIT", () => {
    // oracle: delete: an alias then PARTITION
    expect(tree("DELETE LOW_PRIORITY QUICK IGNORE FROM t AS x PARTITION (p0) WHERE 1 ORDER BY a LIMIT 1")).toEqual({
      kind: "delete",
      options: ["low_priority", "quick", "ignore"],
      from: { kind: "single", table: ["t"], alias: { name: "x", as: true }, partitions: ["p0"] },
      where: n("1"),
      orderBy: [{ expr: name("a") }],
      limit: n("1"),
    });
    // oracle: delete: PARTITION then an alias
    fails("DELETE FROM t PARTITION (p0) AS x", /found "as"/);
    // oracle: delete: an index hint
    fails("DELETE FROM t USE INDEX (PRIMARY)", /found "use"/);
    // oracle: delete: QUICK twice
    expect(tree("DELETE QUICK QUICK FROM t").options).toEqual(["quick", "quick"]);
  });

  it("reads the options first: QUICK at the head is never a name", () => {
    // oracle: names: QUICK at DELETE's head
    expect(tree("DELETE quick FROM t WHERE a = 1")).toMatchObject({ options: ["quick"], from: { kind: "single" } });
    // oracle: names: QUICK as a star target
    fails("DELETE quick.* FROM quick", /found "\."/);
    // oracle: keyword (table): names: QUICK twice, then FROM a table named quick
    // The digest agrees: `DELETE QUICK QUICK FROM QUICK`.
    expect(tree("DELETE QUICK quick FROM quick")).toMatchObject({
      options: ["quick", "quick"],
      from: { kind: "single", table: ["quick"] },
    });
  });

  it("reads multi-table targets with .*, and no ORDER BY or LIMIT", () => {
    // oracle: delete: a star and a plain target
    expect(tree("DELETE t.*, u FROM t, u WHERE t.a = u.a")).toMatchObject({
      from: {
        kind: "multi",
        targets: [{ name: ["t"], star: true }, { name: ["u"] }],
        tables: [table("t"), table("u")],
      },
    });
    // oracle: check: delete: a qualified star target (1109)
    expect(tree("DELETE oracle_query.t.* FROM t").from.targets[0]).toEqual({ name: ["oracle_query", "t"], star: true });
    // oracle: delete: a three-part target
    fails("DELETE a.b.c FROM t", 'Expected "*" but found "c"');
    // oracle: delete: two targets with USING
    expect(tree("DELETE FROM t, u USING t JOIN u ON t.a = u.a")).toMatchObject({
      from: { kind: "multi", using: true, targets: [{ name: ["t"] }, { name: ["u"] }] },
    });
    // oracle: delete: a star target with USING
    expect(tree("DELETE FROM t.* USING t")).toMatchObject({ from: { using: true, targets: [{ star: true }] } });
    // oracle: delete: a multi-table ORDER BY
    fails("DELETE t FROM t ORDER BY a", /found "order"/);
    // oracle: delete: an aliased target
    fails("DELETE t AS x FROM t", /found "as"/);
    // oracle: delete: an alias then USING
    fails("DELETE FROM t AS x USING t", /found "using"/);
    // oracle: delete: DUAL with USING
    fails("DELETE FROM t USING DUAL", /found "dual"/);
  });
});

describe("LOAD DATA and LOAD XML", () => {
  it("reads every clause in MySQL's order", () => {
    // oracle: load: everything
    expect(
      tree(
        "LOAD DATA INFILE 'f' INTO TABLE t FIELDS TERMINATED BY ',' LINES TERMINATED BY '\\n' IGNORE 1 LINES (a, b) SET c = 'x'",
      ),
    ).toEqual({
      kind: "loadData",
      format: "data",
      source: "infile",
      file: "f",
      table: ["t"],
      fields: { keyword: "fields", options: [{ kind: "terminated", value: { kind: "string", value: "," } }] },
      lines: [{ kind: "terminated", value: { kind: "string", value: "\n" } }],
      ignore: { count: "1", unit: "lines" },
      columns: [
        { kind: "column", name: ["a"] },
        { kind: "column", name: ["b"] },
      ],
      set: [set(["c"], { kind: "string", value: "x" })],
    });
    // oracle: load: COUNT IN PRIMARY KEY ORDER REPLACE
    expect(tree("LOAD DATA INFILE 'f' COUNT 2 IN PRIMARY KEY ORDER REPLACE INTO TABLE t")).toMatchObject({
      count: "2",
      primaryKeyOrder: true,
      duplicates: "replace",
    });
    // oracle: load: the 8.4 tail
    expect(
      tree("LOAD DATA INFILE 'f' INTO TABLE t IGNORE 1 LINES PARALLEL = 2 MEMORY = 10 ALGORITHM = BULK"),
    ).toMatchObject({
      parallel: "2",
      memory: { value: "10" },
      bulk: true,
    });
    // oracle: load: MEMORY a size
    expect(tree("LOAD DATA INFILE 'f' INTO TABLE t MEMORY = 1M").memory).toEqual({ value: "1M", name: true });
    // oracle: load: MEMORY a backticked size
    expect(tree("LOAD DATA INFILE 'f' INTO TABLE t MEMORY = `1G`").memory).toEqual({ value: "1G", name: true });
    // oracle: load: quoted user variables
    expect(tree("LOAD DATA INFILE 'f' INTO TABLE t (a, @`b`, @'c')").columns.slice(1)).toEqual([
      { kind: "userVar", name: "b" },
      { kind: "userVar", name: "c" },
    ]);
    // oracle: load: CHARSET
    expect(tree("LOAD DATA INFILE 'f' INTO TABLE t CHARSET 'utf8mb4'").charset).toBe("utf8mb4");
    // oracle: load: XML everything
    expect(tree("LOAD XML INFILE 'f' INTO TABLE t ROWS IDENTIFIED BY '<r>'")).toMatchObject({
      format: "xml",
      rowsIdentifiedBy: { kind: "string", value: "<r>" },
    });
  });

  it("refuses what MySQL's grammar refuses", () => {
    // oracle: load: LOCAL FROM URL
    fails("LOAD DATA LOCAL FROM URL 'f' INTO TABLE t", 'Expected INFILE but found "from"');
    // oracle: load: LINES before FIELDS
    fails("LOAD DATA INFILE 'f' INTO TABLE t LINES TERMINATED BY '\\n' FIELDS TERMINATED BY ','", /found "fields"/);
    // oracle: load: FIELDS then ROWS IDENTIFIED BY
    fails("LOAD DATA INFILE 'f' INTO TABLE t FIELDS TERMINATED BY ',' ROWS IDENTIFIED BY 'r'", /found "rows"/);
    // oracle: load: IGNORE a placeholder
    fails("LOAD DATA INFILE 'f' INTO TABLE t IGNORE ? LINES", /Expected a line count/);
    // oracle: load: COUNT after INTO
    fails("LOAD DATA INFILE 'f' INTO TABLE t COUNT 3", /found "count"/);
    // oracle: load: ALGORITHM backticked
    fails("LOAD DATA INFILE 'f' INTO TABLE t ALGORITHM = `BULK`", "Expected BULK");
    // oracle: load: MEMORY a string
    fails("LOAD DATA INFILE 'f' INTO TABLE t MEMORY = 'x'", "Expected a size");
    // MEMORY's size is a number or MySQL's IDENT_sys: no keyword, a backticked name included.
    // oracle: load: MEMORY a keyword
    fails("LOAD DATA INFILE 'f' INTO TABLE t MEMORY = data", "Expected a size");
    // oracle: load: MEMORY a non-reserved keyword
    fails("LOAD DATA INFILE 'f' INTO TABLE t MEMORY = status", "Expected a size");
    // oracle: load: an introducer file
    fails("LOAD DATA INFILE _utf8mb4'f' INTO TABLE t", "Expected a file name");
    // oracle: load: a double-quoted file under ANSI_QUOTES
    fails('LOAD DATA INFILE "f" INTO TABLE t', "Expected a file name", ["ANSI_QUOTES"]);
    // oracle: load: CHARACTER SET DEFAULT
    fails("LOAD DATA INFILE 'f' INTO TABLE t CHARACTER SET DEFAULT", /character set/);
    // oracle: load: a system variable column
    fails("LOAD DATA INFILE 'f' INTO TABLE t (@@a)", /Expected a column name/);
  });
});

describe("DO and CALL", () => {
  it("DO reads SELECT's items", () => {
    // oracle: do: a star after an item
    fails("DO 1, *", 'Expected an expression but found "*"');
    // oracle: do: a bare string alias
    expect(tree("DO 1 'x'")).toEqual({
      kind: "do",
      items: [{ expr: n("1"), alias: { name: "x", string: true } }],
    });
    // oracle: do: DISTINCT
    fails("DO DISTINCT 1", /found "distinct"|Expected/);
    // oracle: do: FROM
    fails("DO 1 FROM DUAL", /found "from"/);
  });

  it("DO's items read as SELECT's do", () => {
    // selectItems is a copy of readSelect's inline loop: over the one-line SELECTs of the query
    // corpus without options, DO reads the same items from the same text.
    let compared = 0;
    for (const text of QUERIES.default) {
      const stmt = parse(text);
      if (stmt.kind !== "query" || stmt.body.kind !== "select" || stmt.body.options.length > 0) continue;
      const items = stmt.body.items;
      if (items[0]!.span.start.row !== 1 || items.at(-1)!.span.end.row !== 1) continue;
      const itemsText = text.slice(items[0]!.span.start.col, items.at(-1)!.span.end.col);
      let done: Record<string, any>;
      try {
        done = tree(`DO ${itemsText}`);
      } catch {
        continue; // a leading `*` alone, which DO takes too, or a text the items end mid-token
      }
      expect(done.items, text).toEqual(stripSpans(items));
      compared++;
    }
    expect(compared).toBeGreaterThan(300);
  });

  it("CALL keeps whether parentheses were written", () => {
    // oracle: call: a name
    expect(tree("CALL p")).toEqual({ kind: "callProcedure", name: ["p"] });
    // oracle: call: empty arguments
    expect(tree("CALL p()")).toEqual({ kind: "callProcedure", name: ["p"], args: [] });
    // oracle: call: a qualified name
    expect(tree("CALL oracle.p(1)")).toEqual({ kind: "callProcedure", name: ["oracle", "p"], args: [n("1")] });
    // oracle: call: three parts
    fails("CALL p.q.r()", /found "\."/);
    // oracle: call: a reserved word after the dot
    expect(tree("CALL t.select()").name).toEqual(["t", "select"]);
  });
});

describe("function words before `(`", () => {
  it("are no name when `(` touches them, in every position", () => {
    // oracle: function word: CALL count() touching
    fails("CALL count()", 'Expected a procedure name but found "count"');
    // oracle: function word: INSERT INTO now(a) touching
    fails("INSERT INTO now(a) VALUES (1)", 'Expected a table name but found "now"');
    // oracle: function word: a row alias touching
    fails("INSERT INTO t VALUES (1) AS max(x, y, z)", 'Expected a row alias but found "max"');
    // oracle: function word: a LOAD table touching
    fails("LOAD DATA INFILE 'f' INTO TABLE sum(a)", 'Expected a table name but found "sum"');
  });

  it("are names when spaced, unless IGNORE_SPACE; after a comment; after a dot; or without `(`", () => {
    // oracle: keyword (routine): function word: CALL count () spaced
    expect(tree("CALL count ()")).toMatchObject({ name: ["count"], args: [] });
    // oracle: function word: CALL count () spaced under IGNORE_SPACE
    fails("CALL count ()", /found "count"/, ["IGNORE_SPACE"]);
    // oracle: keyword (routine): function word: a comment before ( in CALL under IGNORE_SPACE
    expect(tree("CALL now/**/()", ["IGNORE_SPACE"]).name).toEqual(["now"]);
    // oracle: function word: after a dot in CALL
    expect(tree("CALL db.now()").name).toEqual(["db", "now"]);
    // oracle: function word: after a dot in INSERT
    expect(tree("INSERT INTO db.count(a) VALUES (1)").table).toEqual(["db", "count"]);
    // oracle: keyword (alias): function word: a row alias without columns
    expect(tree("INSERT INTO t VALUES (1) AS max").alias).toEqual({ name: "max" });
    // oracle: keyword (table): function word: an UPDATE table
    expect(tree("UPDATE count SET a = 1").tables[0].name).toEqual(["count"]);
    // oracle: keyword (routine): function word: CALL adddate() touching
    expect(tree("CALL adddate()").name).toEqual(["adddate"]);
  });
});

describe("nesting depth and length", () => {
  it("reads deep values and long lists", () => {
    const depth = 500;
    expect(parse(`UPDATE t SET a = ${"(".repeat(depth)}1${")".repeat(depth)}`).kind).toBe("update");
    expect(parse(`INSERT INTO t VALUES (${"(".repeat(depth)}1${")".repeat(depth)})`).kind).toBe("insert");
    const count = 10_000;
    expect(parse(`INSERT INTO t VALUES ${Array(count).fill("(1, 2)").join(", ")}`).kind).toBe("insert");
    expect(parse(`UPDATE t SET ${Array(count).fill("a = 1").join(", ")}`).kind).toBe("update");
  });
});

describe("a word directly before a dot", () => {
  it("is a name", () => {
    // oracle: dots: a reserved word before a touching dot in INSERT
    expect(tree("INSERT INTO select.t VALUES (1)").table).toEqual(["select", "t"]);
  });
});

describe("a function word touching `(` where a name may stand", () => {
  it("is no CTE name or derived alias in UPDATE and DELETE", () => {
    // oracle: function words: a WITH-led UPDATE's CTE name touching (
    fails("WITH max(x) AS (SELECT 1) UPDATE t SET a = 1", /Expected a CTE name but found "max"/);
    // oracle: function words: a WITH-led DELETE's CTE name touching (
    fails("WITH max(x) AS (SELECT 1) DELETE FROM t", /Expected a CTE name but found "max"/);
    // oracle: function words: a WITH-led UPDATE's CTE name before a space
    expect(tree("WITH max (x) AS (SELECT 1) UPDATE t SET a = 1").with.ctes[0].name).toBe("max");
    // oracle: function words: a multi-table UPDATE's derived alias touching (
    fails("UPDATE t, (SELECT 1) AS max(x) SET t.a = 1", /Expected an alias but found "max"/);
    // oracle: function words: a multi-table UPDATE's derived alias before a space
    expect(tree("UPDATE t, (SELECT 1) AS max (x) SET t.a = 1").tables[1]).toMatchObject({
      alias: { name: "max" },
      columns: ["x"],
    });
  });
});
