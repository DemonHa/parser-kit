// The MySQL query grammar (src/mysql/select.ts), one describe per construct.
// Acceptance itself is held to the servers by the oracle corpus
// (query-rows.ts); these tests pin the trees and the messages, for the rules
// the grammar decides itself. Tests marked `// oracle: <note>` point at the
// corpus row with that note.

import { stripSpans } from "@parser-kit/core";
import { describe, expect, it } from "vitest";
import { createMysqlGrammar } from "../../src/mysql/grammar";
import type { Stmt } from "../../src/mysql/tables";

const parse = (text: string, modes: string[] = []): Stmt => createMysqlGrammar(modes).statement.parse(text);
const tree = (text: string, modes: string[] = []) => stripSpans(parse(text, modes)) as Record<string, any>;
const fails = (text: string, message: RegExp | string, modes: string[] = []) =>
  expect(() => parse(text, modes)).toThrow(message);
const n = (raw: string) => ({ kind: "number", raw });
const name = (...parts: string[]) => ({ kind: "name", parts });
const table = (...parts: string[]) => ({ kind: "table", name: parts, hints: [] });

describe("queries", () => {
  it("read a SELECT with its clauses", () => {
    // oracle: clauses: the full order
    expect(
      tree("SELECT b FROM t WHERE a > 0 GROUP BY b HAVING b > 0 WINDOW w AS () ORDER BY b LIMIT 1 FOR UPDATE"),
    ).toEqual({
      kind: "query",
      body: {
        kind: "select",
        options: [],
        items: [{ expr: name("b") }],
        from: [table("t")],
        where: { kind: "binary", op: ">", left: name("a"), right: n("0") },
        groupBy: { items: [name("b")] },
        having: { kind: "binary", op: ">", left: name("b"), right: n("0") },
        windows: [{ name: "w", spec: { kind: "windowSpec" } }],
      },
      orderBy: [{ expr: name("b") }],
      limit: { count: n("1") },
      locking: [{ kind: "for", mode: "update" }],
    });
  });

  it("fold DISTINCTROW into DISTINCT, and keep every other option in source order", () => {
    // oracle: options: repeated in any order
    expect(tree("SELECT SQL_NO_CACHE DISTINCTROW SQL_NO_CACHE HIGH_PRIORITY a FROM t").body.options).toEqual([
      "sql_no_cache",
      "distinct",
      "sql_no_cache",
      "high_priority",
    ]);
  });

  it("take * only first, and an alias as a name or one string", () => {
    // oracle: items: a column then star
    fails("SELECT a, * FROM t", /Expected an expression/);
    // oracle: items: a string alias
    expect(tree("SELECT a 'x', b AS \"y\", c z FROM t").body.items).toEqual([
      { expr: name("a"), alias: { name: "x", string: true } },
      { expr: name("b"), alias: { name: "y", as: true, string: true } },
      { expr: name("c"), alias: { name: "z" } },
    ]);
    // oracle: items: a joined string alias
    fails("SELECT a AS 'x' 'y' FROM t", /Expected the end of the statement/);
  });

  it("bind INTERSECT tighter than UNION and EXCEPT, in loops", () => {
    // oracle: setops: INTERSECT before UNION
    expect(tree("SELECT 1 UNION SELECT 2 INTERSECT SELECT 3").body).toMatchObject({
      op: "union",
      left: { kind: "select" },
      right: { op: "intersect" },
    });
    // oracle: setops: UNION DISTINCT
    expect(tree("SELECT 1 UNION DISTINCT SELECT 2 UNION ALL SELECT 3").body).toMatchObject({
      op: "union",
      all: true,
      left: { op: "union", distinct: true },
    });
  });

  it("keep ORDER BY, LIMIT and locking for the whole query, and parentheses as written", () => {
    // oracle: setops: ORDER BY on a bare operand
    fails("SELECT 1 ORDER BY 1 UNION SELECT 2", /Expected the end of the statement/);
    // oracle: setops: locking on a first bare operand
    fails("SELECT 1 FOR UPDATE UNION SELECT 2", /Expected the end of the statement/);
    // oracle: setops: a parenthesised query limited twice
    expect(tree("((SELECT a FROM t ORDER BY a LIMIT 3) LIMIT 2)")).toMatchObject({
      body: { kind: "parenQuery", query: { body: { kind: "parenQuery" }, limit: { count: n("2") } } },
    });
  });

  it("keep LIMIT's comma form, and take a stored-program variable", () => {
    // oracle: limit: LIMIT with a comma
    expect(tree("SELECT a FROM t ORDER BY a LIMIT 1, 2").limit).toEqual({ count: n("2"), offset: n("1"), comma: true });
    // oracle: check: LIMIT a plain name (1327)
    expect(tree("SELECT a FROM t LIMIT x").limit).toEqual({ count: name("x") });
    // oracle: limit: LIMIT a user variable
    fails("SELECT a FROM t LIMIT @x", /Expected a whole number, \? or a variable/);
    // oracle: limit: LIMIT 2^64
    fails("SELECT a FROM t LIMIT 18446744073709551616", /Expected a whole number/);
  });
});

describe("INTO", () => {
  it("reads INTO after the items as the SELECT's, and later ones as the query's", () => {
    // oracle: into: after the items
    expect(tree("SELECT a INTO @x FROM t WHERE a = 1").body.into).toMatchObject({ kind: "vars" });
    // oracle: into: before locking
    expect(tree("SELECT a FROM t WHERE a = 1 INTO @x FOR UPDATE").into).toMatchObject({ target: { kind: "vars" } });
    // oracle: into: after locking
    expect(tree("SELECT a FROM t WHERE a = 1 FOR UPDATE INTO @x").into).toMatchObject({ afterLocking: true });
    // An INTO right after the items is the SELECT's even with nothing after it.
    // oracle: into: without FROM
    expect(tree("SELECT 1 INTO @x")).toMatchObject({ body: { into: { kind: "vars" } } });
    expect(tree("SELECT 1 INTO @x").into).toBeUndefined();
    // oracle: check: after the items and at the end (3953)
    expect(tree("SELECT a INTO @x FROM t INTO @y")).toMatchObject({ body: { into: {} }, into: {} });
  });

  it("keeps the query-level INTO to the statement root", () => {
    // oracle: into: inside the root's parentheses
    expect(tree("((SELECT 1 FROM DUAL INTO @x))")).toMatchObject({
      body: { kind: "parenQuery", query: { body: { kind: "parenQuery", query: { into: {} } } } },
    });
    // oracle: into: query level in a subquery
    fails("SELECT (SELECT 1 FROM DUAL INTO @x)", /Expected "\)"/);
    // oracle: into: parenthesised, then UNION
    fails("(SELECT 1 FROM DUAL INTO @x) UNION SELECT 2", /Expected the end of the statement/);
    // oracle: into: after a parenthesised subquery in an expression
    fails("SELECT ((SELECT 1) INTO @x)", /Expected "\)"/);
    // oracle: into: before and after locking
    fails("SELECT a FROM t INTO @x FOR UPDATE INTO @y", /Expected the end of the statement/);
  });
});

describe("FROM and joins", () => {
  it("nests a conditionless join to the right, as MySQL shifts", () => {
    // oracle: nesting: conditionless joins in a chain
    expect(tree("SELECT 1 FROM t JOIN u JOIN v").body.from[0]).toMatchObject({
      kind: "join",
      left: { name: ["t"] },
      right: { kind: "join", left: { name: ["u"] }, right: { name: ["v"] } },
    });
    // oracle: joins: nested ONs
    expect(tree("SELECT t.a FROM t JOIN u JOIN u AS v ON v.a = u.a ON t.a = u.a").body.from[0]).toMatchObject({
      on: { left: name("t", "a") },
      right: { kind: "join", on: { left: name("v", "a") } },
    });
    // oracle: nesting: a chain of ONs
    expect(tree("SELECT t.a FROM t JOIN u ON t.a = u.a JOIN u AS v ON v.a = u.a").body.from[0]).toMatchObject({
      left: { kind: "join", right: { name: ["u"] } },
      right: { name: ["u"], alias: { name: "v", as: true } },
    });
    // oracle: nesting: NATURAL JOIN takes no nested join
    fails("SELECT 1 FROM t NATURAL JOIN u JOIN t AS v ON 1 ON 1", /Expected the end of the statement/);
  });

  it("needs a condition on LEFT and RIGHT, and none on NATURAL", () => {
    // oracle: joins: LEFT JOIN without a condition
    fails("SELECT t.a FROM t LEFT JOIN u", /Expected ON or USING/);
    // oracle: joins: FULL JOIN is an alias and JOIN
    expect(tree("SELECT 1 FROM t FULL JOIN u ON 1").body.from[0]).toMatchObject({
      left: { name: ["t"], alias: { name: "FULL" } },
    });
  });

  it("reads a parenthesis after a parenthesis once, deciding by what follows", () => {
    // oracle: derived: a parenthesised operand union
    expect(tree("SELECT d.a FROM ((SELECT a FROM t) UNION (SELECT a FROM u)) d").body.from[0]).toMatchObject({
      kind: "derived",
      query: { body: { kind: "setOp", left: { kind: "parenQuery" } } },
      alias: { name: "d" },
    });
    // oracle: derived: a derived join in parentheses
    expect(tree("SELECT 1 FROM ((SELECT 1 a) d JOIN (SELECT 1 b) e ON 1)").body.from[0]).toMatchObject({
      kind: "parens",
      items: [{ kind: "join", left: { kind: "derived" }, right: { kind: "derived" } }],
    });
    // oracle: derived: a derived table with its alias in parentheses
    fails("SELECT 1 FROM ((SELECT 1 a) d)", /A derived table can't be parenthesised alone/);
    // oracle: derived: a doubly parenthesised derived table
    expect(tree("SELECT d.a FROM ((SELECT a FROM t)) d").body.from[0]).toMatchObject({
      kind: "derived",
      query: { body: { kind: "parenQuery" } },
    });
  });

  it("reads QUALIFY and TABLESAMPLE as clauses or aliases, as each version does", () => {
    // oracle: versions: qualify as an alias before WHERE
    expect(tree("SELECT 1 FROM t qualify WHERE 1").body.from[0].alias).toEqual({ name: "qualify" });
    // oracle: versions: qualify as an alias before LEFT JOIN
    expect(tree("SELECT 1 FROM t qualify LEFT JOIN u ON 1").body.from[0].left.alias).toEqual({ name: "qualify" });
    // oracle: clauses: QUALIFY with a function
    expect(tree("SELECT a FROM t QUALIFY LEFT(c, 1) = 'x'").body.qualify).toMatchObject({ kind: "binary" });
    // oracle: versions: qualify as an item alias before FROM
    expect(tree("SELECT a qualify FROM t").body.items[0].alias).toEqual({ name: "qualify" });
    // oracle: versions: tablesample as an alias before WHERE
    expect(tree("SELECT 1 FROM t tablesample WHERE 1").body.from[0].alias).toEqual({ name: "tablesample" });
    // oracle: versions: TABLESAMPLE after a hint
    expect(tree("SELECT a FROM t USE INDEX (PRIMARY) TABLESAMPLE SYSTEM (10)").body.from[0]).toMatchObject({
      hints: [{ type: "use", indexes: ["PRIMARY"] }],
      sample: { method: "system", percent: n("10") },
    });
  });
});

describe("subqueries and window calls", () => {
  it("reads a subquery whose body starts with a parenthesis, and a parenthesised expression of one", () => {
    // oracle: subqueries: a subquery body starting with a parenthesis
    expect(tree("SELECT ((SELECT 1) UNION SELECT 2)").body.items[0].expr).toMatchObject({
      kind: "subquery",
      query: { body: { kind: "setOp", left: { kind: "parenQuery" } } },
    });
    // oracle: subqueries: a parenthesised subquery plus one
    expect(tree("SELECT ((SELECT 1) + 1)").body.items[0].expr).toMatchObject({
      kind: "binary",
      left: { kind: "subquery" },
    });
    // oracle: subqueries: IN a list with a subquery
    expect(tree("SELECT a FROM t WHERE a IN ((SELECT 1), 2)").body.where).toMatchObject({
      kind: "in",
      list: [{ kind: "subquery" }, n("2")],
    });
    // oracle: subqueries: SOME
    expect(tree("SELECT a FROM t WHERE a = SOME (SELECT a FROM u)").body.where).toMatchObject({
      kind: "quantified",
      op: "=",
      quantifier: "any",
    });
  });

  it("reads a window call's counts as whole numbers, placeholders or variables, and needs OVER", () => {
    // oracle: winfn: NTH_VALUE FROM FIRST RESPECT NULLS
    expect(tree("SELECT NTH_VALUE(b, 2) FROM FIRST RESPECT NULLS OVER (ORDER BY a) FROM t").body.items[0].expr).toEqual(
      {
        kind: "windowCall",
        name: "nth_value",
        args: [name("b"), n("2")],
        from: "first",
        nulls: "respect",
        over: { kind: "windowSpec", orderBy: [{ expr: name("a") }] },
      },
    );
    // oracle: winfn: LEAD a negative offset
    fails("SELECT LEAD(a, -1) OVER (ORDER BY a) FROM t", /Expected a whole number, \? or a variable/);
    // oracle: winfn: ROW_NUMBER without OVER
    fails("SELECT ROW_NUMBER() FROM t", /Expected OVER/);
    // oracle: winfn: a scalar function OVER
    fails("SELECT ABS(a) OVER () FROM t", /OVER follows only a window function or an aggregate/);
  });
});

describe("CREATE TABLE … AS", () => {
  it("reads the query after the rest, bare or in parentheses", () => {
    // oracle: create: REPLACE AS SELECT
    expect(tree("CREATE TABLE t REPLACE AS SELECT 1 AS a").select).toMatchObject({
      mode: "replace",
      as: true,
      query: { body: { kind: "select" } },
    });
    // oracle: create: a parenthesised query without AS
    expect(tree("CREATE TABLE t (SELECT 1 AS a)")).toMatchObject({
      items: null,
      select: { query: { body: { kind: "parenQuery" } } },
    });
    // oracle: create: columns then a parenthesised query
    expect(tree("CREATE TABLE t (a INT) (SELECT 1 AS a)")).toMatchObject({
      items: [{ name: "a" }],
      select: { query: { body: { kind: "parenQuery" } } },
    });
    // oracle: create: PARTITIONS then a parenthesised query
    fails("CREATE TABLE t (a INT) PARTITION BY HASH (a) PARTITIONS 2 (SELECT 1 AS a)", /Expected PARTITION/);
    // oracle: create: a query with INTO
    fails("CREATE TABLE t AS SELECT 1 FROM DUAL INTO @x", /Expected the end of the statement/);
  });
});

describe("nesting depth", () => {
  it("parses 500 nested parenthesised queries and references, and 300 nested subqueries", () => {
    const depth = 500;
    // A subquery level holds 12 frames, 10 of them the expression layers' (each a parenthesis holds
    // too): about 510 levels fit Node's default stack, as about 840 parentheses do. 300 keeps the
    // margin the expression test keeps (500 against about 840).
    expect(parse(`SELECT ${"(SELECT ".repeat(300)}1${")".repeat(300)}`).kind).toBe("query");
    expect(parse(`${"(".repeat(depth)}SELECT 1${")".repeat(depth)}`).kind).toBe("query");
    expect(parse(`SELECT 1 FROM ${"(".repeat(depth)}t${")".repeat(depth)}`).kind).toBe("query");
    expect(parse(`SELECT 1 FROM ${"(SELECT 1 FROM ".repeat(depth)}t${") d".repeat(depth)}`).kind).toBe("query");
    // Nested ONs wait on readJoins' own stack of pending joins.
    const joins = Array.from({ length: depth }, (_, i) => ` JOIN u AS u${i}`).join("");
    expect(parse(`SELECT 1 FROM t${joins}${" ON 1".repeat(depth)}`).kind).toBe("query");
  });

  it("decides each qualify once, so nested ones parse in time", () => {
    // Each level's alias decision probes the expression after `qualify`, which holds the next
    // level: without the memo every level doubled the work (7 s at 20 levels).
    const nested = (n: number) => `SELECT ${"(SELECT 1 qualify ".repeat(n)}1${")".repeat(n)}`;
    const begin = performance.now();
    expect(parse(nested(60)).kind).toBe("query");
    expect(performance.now() - begin).toBeLessThan(2000);
  });

  it("reads 10,000-operand set operations and join chains in loops", () => {
    const count = 10_000;
    expect(parse(Array.from({ length: count }, () => "SELECT 1").join(" UNION ")).kind).toBe("query");
    const joins = Array.from({ length: count }, (_, i) => ` JOIN u AS u${i} ON 1`).join("");
    expect(parse(`SELECT 1 FROM t${joins}`).kind).toBe("query");
    const bare = Array.from({ length: count }, (_, i) => ` JOIN u AS u${i}`).join("");
    expect(parse(`SELECT 1 FROM t${bare}`).kind).toBe("query");
  });
});

describe("the forms review probed: FROM, INTO, JSON_TABLE, windows and locking", () => {
  it("reads a derived table's column list with or without an alias", () => {
    // oracle: check: a derived column list without an alias (1248)
    expect(tree("SELECT 1 FROM (SELECT 1) (a)").body.from[0]).toMatchObject({ kind: "derived", columns: ["a"] });
    // oracle: check: a LATERAL column list without an alias (1248)
    expect(tree("SELECT 1 FROM t, LATERAL (SELECT 1) (a)").body.from[1]).toMatchObject({
      lateral: true,
      columns: ["a"],
    });
  });

  it("reads export options as strings, hex or bit literals", () => {
    const into = (text: string) => tree(text).body.into;
    // oracle: into: TERMINATED BY a hex number
    expect(into("SELECT 1 INTO OUTFILE 'f' FIELDS TERMINATED BY 0x2c").fields.options).toEqual([
      { kind: "terminated", value: { kind: "hexString", value: "2c", form: "0x" } },
    ]);
    // oracle: into: STARTING BY a hex string
    expect(into("SELECT 1 INTO OUTFILE 'f' LINES STARTING BY X'41'").lines).toEqual([
      { kind: "starting", value: { kind: "hexString", value: "41", form: "x" } },
    ]);
    // oracle: into: ENCLOSED BY a bit string
    expect(into("SELECT 1 INTO OUTFILE 'f' FIELDS ENCLOSED BY b'100010'").fields.options[0].value).toMatchObject({
      kind: "bitString",
    });
    // oracle: into: TERMINATED BY a national string
    fails("SELECT 1 INTO OUTFILE 'f' FIELDS TERMINATED BY N','", /Expected a string/);
    // oracle: into: TERMINATED BY a number
    fails("SELECT 1 INTO OUTFILE 'f' FIELDS TERMINATED BY 44", /Expected a string/);
    // oracle: into: TERMINATED BY adjacent strings
    fails("SELECT 1 INTO OUTFILE 'f' FIELDS TERMINATED BY ',' ';'", /Expected a string/);
  });

  it("reads JSON_TABLE's DEFAULT as a signed literal, and its paths as text literals", () => {
    const column = (text: string) => tree(text).body.from[0].columns[0];
    // oracle: check: json_table DEFAULT a negative number (1235)
    expect(column("SELECT * FROM JSON_TABLE('[]', '$' COLUMNS (a INT PATH '$' DEFAULT -1 ON EMPTY)) j").on).toEqual([
      { when: "empty", action: "default", value: { kind: "unary", op: "-", operand: { kind: "number", raw: "1" } } },
    ]);
    // oracle: check: json_table DEFAULT TRUE (1235)
    expect(
      column("SELECT * FROM JSON_TABLE('[]', '$' COLUMNS (a INT PATH '$' DEFAULT TRUE ON EMPTY)) j").on[0].value,
    ).toEqual({ kind: "bool", value: true });
    // oracle: json_table: DEFAULT a national string
    expect(
      column("SELECT * FROM JSON_TABLE('[]', '$' COLUMNS (a INT PATH '$' DEFAULT N'1' ON EMPTY)) j").on[0].value,
    ).toMatchObject({
      kind: "string",
      national: true,
    });
    // oracle: json_table: DEFAULT NULL
    fails(
      "SELECT * FROM JSON_TABLE('[]', '$' COLUMNS (a INT PATH '$' DEFAULT NULL ON EMPTY)) j",
      /Expected a default value/,
    );
    // oracle: json_table: a national path
    expect(tree("SELECT * FROM JSON_TABLE('[]', N'$' COLUMNS (a INT PATH '$')) j").body.from[0].path).toMatchObject({
      kind: "string",
      national: true,
    });
    // oracle: json_table: an introduced column path
    expect(column("SELECT * FROM JSON_TABLE('[]', '$' COLUMNS (a INT PATH _utf8mb4'$')) j").path).toMatchObject({
      kind: "string",
      charset: "utf8mb4",
    });
    // oracle: json_table: a hex path
    fails("SELECT * FROM JSON_TABLE('[]', 0x24 COLUMNS (a INT PATH '$')) j", /Expected a path/);
  });

  it("takes JSON_TABLE and { OJ } where MySQL's table_reference does, and nowhere narrower", () => {
    // oracle: from: JSON_TABLE parenthesised alone
    fails("SELECT 1 FROM (JSON_TABLE('[]', '$' COLUMNS (a INT PATH '$')) j)", /can't be parenthesised alone/);
    // oracle: from: OJ parenthesised alone
    fails("SELECT 1 FROM ({OJ t LEFT JOIN u ON 1})", /can't be parenthesised alone/);
    // oracle: from: NATURAL JOIN an OJ
    fails("SELECT 1 FROM t NATURAL JOIN {OJ u LEFT JOIN t AS v ON 1}", /NATURAL JOIN takes no \{ OJ \}/);
    // oracle: from: an OJ directly in an OJ
    fails("SELECT 1 FROM {OJ {OJ t}}", /\{ OJ \} directly in \{ OJ \}/);
    // oracle: from: an OJ in a list in parentheses
    expect(tree("SELECT 1 FROM (t, {OJ u LEFT JOIN t AS v ON 1})").body.from[0].items[1].kind).toBe("oj");
    // oracle: from: JSON_TABLE in a list in parentheses
    expect(tree("SELECT 1 FROM (JSON_TABLE('[]', '$' COLUMNS (a INT PATH '$')) j, t)").body.from[0].items[0].kind).toBe(
      "jsonTable",
    );
    // oracle: from: an OJ on JOIN's right
    expect(tree("SELECT 1 FROM t JOIN {OJ u LEFT JOIN t AS v ON 1} ON 1").body.from[0].right.kind).toBe("oj");
    // oracle: from: an OJ joined inside an OJ
    expect(tree("SELECT 1 FROM {OJ {OJ t} LEFT JOIN u ON 1}").body.from[0].ref.left.kind).toBe("oj");
  });

  it("reads NTH_VALUE's second argument as a simple expression", () => {
    const arg = (text: string) => tree(`SELECT NTH_VALUE(a, ${text}) OVER () FROM t`).body.items[0].expr.args[1];
    // oracle: winfn: NTH_VALUE a parenthesised sum
    expect(arg("(1 + 1)")).toMatchObject({ kind: "binary", op: "+" });
    // oracle: winfn: NTH_VALUE a negative number
    expect(arg("-1")).toMatchObject({ kind: "unary", op: "-" });
    // oracle: winfn: NTH_VALUE a call
    expect(arg("ABS(1)")).toMatchObject({ kind: "call" });
    // oracle: winfn: NTH_VALUE a qualified column
    expect(arg("t.b")).toEqual(name("t", "b"));
    // oracle: winfn: NTH_VALUE a subquery
    expect(arg("(SELECT 1)")).toMatchObject({ kind: "subquery" });
    // oracle: winfn: NTH_VALUE an expression
    fails("SELECT NTH_VALUE(a, 1 + 1) OVER () FROM t", /Expected/);
  });

  it("reads FOR UPDATE OF tables with an optional .*", () => {
    // oracle: locking: OF a table with .*
    expect(tree("SELECT a FROM t FOR UPDATE OF t.*").locking[0].of).toEqual([{ name: ["t"], wild: true }]);
    // oracle: locking: OF a list with .*
    expect(tree("SELECT 1 FROM t, u FOR UPDATE OF t.*, u").locking[0].of).toEqual([
      { name: ["t"], wild: true },
      { name: ["u"] },
    ]);
    // oracle: locking: OF a qualified table with .*
    expect(tree("SELECT a FROM t FOR SHARE OF oracle.t.*").locking[0].of).toEqual([
      { name: ["oracle", "t"], wild: true },
    ]);
    // oracle: locking: OF a bare star
    fails("SELECT a FROM t FOR UPDATE OF *", /Expected a table name/);
  });

  it("reads qualify after a derived table as 8.0's alias where a column list and a clause end follow", () => {
    // 8.4 reads QUALIFY as a clause there and stops at the missing alias (1248), so 8.0's reading is
    // the one either server takes.
    const derived = (text: string) => tree(text).body.from[0];
    // oracle: check: qualify as a derived table alias with columns, before WHERE (1248)
    expect(derived("SELECT 1 FROM (SELECT 1 a) qualify (b) WHERE 1")).toMatchObject({
      alias: { name: "qualify" },
      columns: ["b"],
    });
    // oracle: check: qualify as a derived table alias with columns (1248)
    expect(derived("SELECT 1 FROM (SELECT 1 a) qualify (b)")).toMatchObject({
      alias: { name: "qualify" },
      columns: ["b"],
    });
    // oracle: check: qualify as a LATERAL alias with columns (1248)
    expect(tree("SELECT 1 FROM t, LATERAL (SELECT 1 a) qualify (b) WHERE 1").body.from[1]).toMatchObject({
      alias: { name: "qualify" },
      columns: ["b"],
    });
    // oracle: check: QUALIFY after a derived table without an alias (1248)
    const clause = tree("SELECT 1 FROM (SELECT 1 a) qualify (a) + 1");
    expect(clause.body.from[0].alias).toBeUndefined();
    expect(clause.body.qualify).toMatchObject({ kind: "binary", op: "+" });
  });

  it("needs the rest well formed after a derived table without an alias, though 1248 ends MySQL's parse", () => {
    // MySQL raises 1248 as it closes the derived table and reads no further (`SELECT 1 FROM
    // (SELECT 1) ) ) )` is 1248 on both servers); the parser reads on, as after PARTITIONS 0.
    // server-check: no row, since the parser refuses what the servers answer with 1248.
    fails("SELECT 1 FROM (SELECT 1) ) ) )", /Expected the end of the statement/);
  });

  it("reads MySQL's lexer aliases: DISTINCTROW after a set operator, FIELDS for COLUMNS", () => {
    // oracle: set operations: UNION DISTINCTROW
    expect(tree("SELECT a FROM t UNION DISTINCTROW SELECT a FROM u").body).toMatchObject({
      op: "union",
      distinct: true,
    });
    // oracle: set operations: EXCEPT DISTINCTROW
    expect(tree("SELECT a FROM t EXCEPT DISTINCTROW SELECT a FROM u").body).toMatchObject({
      op: "except",
      distinct: true,
    });
    // oracle: json_table: FIELDS for COLUMNS
    expect(tree("SELECT 1 FROM JSON_TABLE('[]', '$' FIELDS (a INT PATH '$')) j").body.from[0].columns).toHaveLength(1);
    // oracle: json_table: NESTED PATH with FIELDS
    expect(
      tree("SELECT 1 FROM JSON_TABLE('[]', '$' COLUMNS (NESTED PATH '$' FIELDS (b INT PATH '$'))) j").body.from[0]
        .columns[0],
    ).toMatchObject({ kind: "nested" });
  });

  it("reads a JSON_TABLE column named nested, and NESTED only before PATH", () => {
    // oracle: json_table: a column named nested
    expect(
      tree("SELECT 1 FROM JSON_TABLE('[]', '$' COLUMNS (nested INT PATH '$')) j").body.from[0].columns[0],
    ).toMatchObject({
      kind: "path",
      name: "nested",
    });
    // oracle: json_table: an ordinality column named nested
    expect(
      tree("SELECT 1 FROM JSON_TABLE('[]', '$' COLUMNS (nested FOR ORDINALITY)) j").body.from[0].columns[0],
    ).toEqual({
      kind: "ordinality",
      name: "nested",
    });
    // oracle: json_table: NESTED without PATH
    fails("SELECT 1 FROM JSON_TABLE('[]', '$' COLUMNS (NESTED '$' COLUMNS (b INT PATH '$'))) j", /Expected/);
  });

  it("reads ST_COLLECT as the aggregate it is: DISTINCT and OVER", () => {
    // oracle: winfn: ST_COLLECT OVER
    expect(tree("SELECT ST_COLLECT(POINT(a, b)) OVER () FROM t").body.items[0].expr).toMatchObject({
      kind: "aggregate",
      name: "st_collect",
      over: { kind: "windowSpec" },
    });
    // oracle: aggregates: ST_COLLECT DISTINCT
    expect(tree("SELECT ST_COLLECT(DISTINCT POINT(a, b)) FROM t").body.items[0].expr).toMatchObject({
      kind: "aggregate",
      distinct: true,
    });
  });

  it("reads INTO OUTFILE's character set in each spelling", () => {
    // oracle: into: OUTFILE with CHAR SET
    expect(tree("SELECT a INTO OUTFILE '/tmp/f' CHAR SET utf8mb4 FROM t").body.into.charset).toBe("utf8mb4");
    // oracle: into: OUTFILE with CHARSET
    expect(tree("SELECT a INTO OUTFILE '/tmp/f' CHARSET utf8mb4 FROM t").body.into.charset).toBe("utf8mb4");
  });

  it("ends the statement after a query holding INTO, however deep its parentheses", () => {
    // oracle: into: doubly parenthesised, then UNION
    fails("((SELECT 1 FROM DUAL INTO @x)) UNION SELECT 2", /Expected the end of the statement/);
    // oracle: into: doubly parenthesised, then ORDER BY
    fails("((SELECT 1 FROM DUAL INTO @x)) ORDER BY 1", /Expected the end of the statement/);
    // oracle: into: doubly parenthesised, then INTO
    fails("((SELECT 1 FROM DUAL INTO @x)) INTO @y", /Expected the end of the statement/);
    // oracle: into: doubly parenthesised, then FOR UPDATE
    fails("((SELECT 1 FROM DUAL INTO @x)) FOR UPDATE", /Expected the end of the statement/);
    // oracle: into: inside the root's parentheses
    expect(tree("((SELECT 1 FROM DUAL INTO @x))").kind).toBe("query");
  });
});

describe("a word directly before a dot", () => {
  // MySQL's scanner reads a word that a `.` and a name character touch as a name, never a keyword.
  const body = (text: string) => tree(text).body;
  it("is a name in every position, reserved or not", () => {
    // oracle: dots: a reserved word before a touching dot is a table's database
    expect(body("SELECT * FROM select.t").from).toEqual([table("select", "t")]);
    expect(body("SELECT * FROM SELECT.T").from).toEqual([table("SELECT", "T")]);
    // oracle: dots: a reserved word before a touching dot qualifies a column
    expect(body("SELECT select.a FROM t").items[0].expr).toEqual(name("select", "a"));
    // oracle: dots: a reserved word before a touching dot names a database, a table and a column
    expect(body("SELECT select.t.a FROM t").items[0].expr).toEqual(name("select", "t", "a"));
    // oracle: dots: a reserved word before a touching dot in WHERE
    expect(body("SELECT 1 FROM t WHERE select.a = 1").where.left).toEqual(name("select", "a"));
    // oracle: dots: a reserved word before a touching dot in ON
    expect(body("SELECT * FROM t JOIN u ON select.a = u.a").from[0].on.left).toEqual(name("select", "a"));
    // oracle: dots: INTERVAL before a touching dot is a name
    expect(body("SELECT interval.a FROM t").items[0].expr).toEqual(name("interval", "a"));
    // oracle: dots: DATABASE before a touching dot is a name
    expect(body("SELECT database.t.a FROM t").items[0].expr).toEqual(name("database", "t", "a"));
    // oracle: dots: DUAL before a touching dot is a table's database
    expect(body("SELECT 1 AS v FROM DUAL.x").from).toEqual([table("DUAL", "x")]);
    // oracle: dots: a digit-led name after a reserved word and a touching dot
    expect(body("SELECT * FROM select.1t").from).toEqual([table("select", "1t")]);
  });

  it("stays the keyword with a space on either side of the dot, or a backticked name after it", () => {
    // oracle: dots: a reserved word, a space and a dot is the keyword
    fails("SELECT * FROM select .t", /Expected a table name but found "select"/);
    // oracle: dots: a reserved word, a dot and a space is the keyword
    fails("SELECT * FROM select. t", /Expected a table name but found "select"/);
    // oracle: dots: a reserved word before a dot and a backticked name is the keyword
    fails("SELECT * FROM select.`t`", /Expected a table name but found "select"/);
    // oracle: dots: an introducer before a touching dot
    fails("SELECT _utf8mb4.x FROM t", /character set introducer/);
    // A reserved word alone is still refused as an alias.
    fails("SELECT * FROM t AS select", /Expected an alias but found "select"/);
  });
});

describe("a function word touching `(` where a name may stand", () => {
  const IGNORE_SPACE = ["IGNORE_SPACE"];
  it("is no CTE name", () => {
    // oracle: function words: a CTE's name touching (
    fails("WITH count(a) AS (SELECT 1) SELECT * FROM count", /Expected a CTE name but found "count"/);
    // oracle: function words: a recursive CTE's name touching (
    fails("WITH RECURSIVE max(x) AS (SELECT 1) SELECT 1", /Expected a CTE name but found "max"/);
    // oracle: function words: a CTE's name before a space and (
    expect(tree("WITH count (a) AS (SELECT 1) SELECT * FROM count").with.ctes[0]).toMatchObject({
      name: "count",
      columns: ["a"],
    });
    // oracle: function words: a backticked CTE name touching (
    expect(tree("WITH `count`(a) AS (SELECT 1) SELECT * FROM `count`").with.ctes[0].name).toBe("count");
    // oracle: function words: a CTE's name before a space under IGNORE_SPACE
    fails("WITH count (a) AS (SELECT 1) SELECT 1", /Expected a CTE name but found "count"/, IGNORE_SPACE);
    // No `(` follows: a name.
    // oracle: function words: a CTE's name with no column list
    expect(tree("WITH count AS (SELECT 1) SELECT * FROM count").with.ctes[0].name).toBe("count");
  });

  it("is no derived table's alias before its column list", () => {
    // oracle: function words: a derived table's alias after AS touching (
    fails("SELECT * FROM (SELECT 1) AS max(x)", /Expected an alias but found "max"/);
    // oracle: function words: a derived table's alias without AS touching (
    fails("SELECT * FROM (SELECT 1) max(x)", /found "max"/);
    // oracle: function words: a derived table's alias after JOIN touching (
    fails("SELECT * FROM t JOIN (SELECT 1) AS sum(x) ON 1", /Expected an alias but found "sum"/);
    // oracle: function words: a LATERAL derived table's alias touching (
    fails("SELECT * FROM LATERAL (SELECT 1) AS sum(x)", /Expected an alias but found "sum"/);
    // oracle: function words: a derived table's alias before a space and (
    expect(tree("SELECT * FROM (SELECT 1) AS max (x)").body.from[0]).toMatchObject({
      alias: { name: "max" },
      columns: ["x"],
    });
    expect(tree("SELECT * FROM (SELECT 1) max (x)").body.from[0]).toMatchObject({ alias: { name: "max" } });
    // oracle: function words: a backticked derived alias touching (
    expect(tree("SELECT * FROM (SELECT 1) AS `max`(x)").body.from[0]).toMatchObject({ alias: { name: "max" } });
    // oracle: function words: a derived alias before a space under IGNORE_SPACE
    fails("SELECT * FROM (SELECT 1) AS max (x)", /Expected an alias but found "max"/, IGNORE_SPACE);
    // oracle: function words: a derived table's alias with no column list
    expect(tree("SELECT * FROM (SELECT 1) AS max").body.from[0]).toMatchObject({ alias: { name: "max" } });
  });
});

describe("ROLLUP", () => {
  it("is no call name: `GROUP BY a, ROLLUP (b)` is refused", () => {
    // oracle: calls: ROLLUP is no call in GROUP BY
    fails("SELECT a FROM t GROUP BY a, ROLLUP (b)", /found "\("/);
  });
});
