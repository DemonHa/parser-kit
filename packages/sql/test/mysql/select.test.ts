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
    // Nested ONs recurse once per pending ON, as a parenthesis does.
    const joins = Array.from({ length: depth }, (_, i) => ` JOIN u AS u${i}`).join("");
    expect(parse(`SELECT 1 FROM t${joins}${" ON 1".repeat(depth)}`).kind).toBe("query");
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
