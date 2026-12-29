// SQL Server queries and views (T5a): trees, spans and messages for each form
// and refusal, the statement boundary rules (WITH's `;`, a view alone in its
// batch, `(` starting a statement), recovery, nesting depth and the
// parenthesis match table's linear time. Oracle rows (select-rows.ts) pin
// what both servers answer; a test marked `// oracle: <note>` is confirmed by
// the row with that note.

import { stripSpans } from "@parser-kit/core";
import { describe, expect, it } from "vitest";
import { createSqlserverGrammar, type Stmt } from "../../src/sqlserver/grammar";

const grammar = createSqlserverGrammar();
const parse = (text: string): Stmt[] => grammar.statements.parse(text);
const one = (text: string) => stripSpans(parse(text)[0]!) as unknown as Record<string, unknown>;
const message = (text: string): string => {
  try {
    parse(text);
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error(`parsed: ${text}`);
};
const num = (raw: string) => ({ kind: "number", raw });
const name = (...parts: string[]) => ({ kind: "name", parts });
const item = (expr: unknown) => ({ kind: "expr", expr });
const select1 = { kind: "select", items: [item(num("1"))] };

describe("SELECT", () => {
  it("keeps T3a's list-only tree and adds clauses as optional fields", () => {
    expect(one("SELECT 1")).toEqual(select1);
    expect(one("SELECT DISTINCT TOP (5) PERCENT WITH TIES a FROM t ORDER BY a")).toEqual({
      kind: "select",
      quantifier: "distinct",
      top: { value: num("5"), parenthesised: true, percent: true, withTies: true },
      items: [item(name("a"))],
      from: [{ kind: "table", name: ["t"] }],
      orderBy: [{ expr: name("a") }],
    });
  });

  it("reads TOP's bare and parenthesised forms", () => {
    // oracle: top: a float
    expect(one("SELECT TOP 1e2 a FROM t")).toMatchObject({ top: { value: num("1e2") } });
    // oracle: top: a subquery
    expect(one("SELECT TOP (SELECT 1) a FROM t")).toMatchObject({
      top: { value: { kind: "subquery", query: select1 }, parenthesised: true },
    });
    // oracle: top: a set operation with a parenthesised operand first
    expect(one("SELECT TOP ((SELECT 1) UNION SELECT 2) a FROM t")).toMatchObject({
      top: { value: { kind: "subquery", query: { kind: "setOperation" } }, parenthesised: true },
    });
    // oracle: top: a sign needs parentheses
    expect(message("SELECT TOP -1 a FROM t")).toBe('Expected a number or `(` but found "-" (1:11)');
    // oracle: check: top: WITH TIES needs ORDER BY (1062)
    expect(message("SELECT TOP (5) WITH TIES a FROM t")).toBe("TOP … WITH TIES needs ORDER BY (1:0)");
    // oracle: check: order: TOP with OFFSET (10741)
    expect(message("SELECT TOP 1 a FROM t ORDER BY a OFFSET 1 ROWS")).toBe("A query with OFFSET takes no TOP (1:0)");
  });

  it("reads INTO, WHERE, GROUP BY, HAVING and WINDOW", () => {
    expect(one("SELECT a INTO x ON 'PRIMARY' FROM t WHERE a = 1 GROUP BY ALL a WITH CUBE HAVING a > 1")).toMatchObject({
      into: { table: ["x"], on: "PRIMARY" },
      where: { kind: "binary", op: "=" },
      groupBy: { all: true, items: [{ kind: "expr", expr: name("a") }], with: "cube" },
      having: { kind: "binary", op: ">" },
    });
    expect(one("SELECT a FROM t GROUP BY GROUPING SETS ((a, b), (), a, ROLLUP(a, (b, c))), CUBE(a), ()")).toMatchObject(
      {
        groupBy: {
          items: [
            {
              kind: "groupingSets",
              items: [
                {
                  kind: "list",
                  items: [
                    { kind: "expr", expr: name("a") },
                    { kind: "expr", expr: name("b") },
                  ],
                },
                { kind: "list", items: [] },
                { kind: "expr", expr: name("a") },
                { kind: "rollup", items: [{ kind: "expr" }, { kind: "list" }] },
              ],
            },
            { kind: "cube", items: [{ kind: "expr" }] },
            { kind: "list", items: [] },
          ],
        },
      },
    );
    // oracle: group: CUBE inside a set's list
    expect(one("SELECT a FROM t GROUP BY GROUPING SETS ((a, CUBE(b)))")).toMatchObject({
      groupBy: {
        items: [
          {
            kind: "groupingSets",
            items: [{ kind: "list", items: [{ kind: "expr" }, { kind: "cube", items: [{ kind: "expr" }] }] }],
          },
        ],
      },
    });
    // oracle: group: ROLLUP alone in a set's list
    expect(one("SELECT a FROM t GROUP BY GROUPING SETS ((ROLLUP(a)))")).toMatchObject({
      groupBy: { items: [{ kind: "groupingSets", items: [{ kind: "rollup" }] }] },
    });
    for (const text of [
      // oracle: group: ROLLUP doesn't nest
      "SELECT a FROM t GROUP BY ROLLUP(ROLLUP(a))",
      // oracle: group: CUBE doesn't nest
      "SELECT a FROM t GROUP BY CUBE(a, CUBE(b))",
      // oracle: group: ROLLUP isn't parenthesised
      "SELECT a FROM t GROUP BY (ROLLUP(a))",
      // oracle: group: ROLLUP isn't an operand
      "SELECT a FROM t GROUP BY a + ROLLUP(b)",
      // oracle: group: ROLLUP isn't an operand in a set
      "SELECT a FROM t GROUP BY GROUPING SETS (a + ROLLUP(b))",
    ]) {
      expect(() => parse(text), text).toThrow("ROLLUP and CUBE stand only as GROUP BY items");
    }
    // oracle: group: no list inside a set's list
    expect(() => parse("SELECT a FROM t GROUP BY GROUPING SETS ((a, (b, c)))")).toThrow();
    // oracle: group: a list stands only inside a set
    expect(message("SELECT a FROM t GROUP BY (a, b)")).toMatch(/^Expected "\)" but found ","/);
    // oracle: group: ROLLUP needs parentheses
    expect(message("SELECT a FROM t GROUP BY ROLLUP")).toBe('Expected "(" but found end of input (1:31)');
    expect(one("SELECT a FROM t WINDOW w AS (PARTITION BY a), v AS (w)")).toMatchObject({
      window: [
        { name: "w", spec: { kind: "window", partitionBy: [name("a")] } },
        { name: "v", spec: { kind: "window", name: "w" } },
      ],
    });
  });

  it("reads `window` as the clause only before `name AS (`", () => {
    // oracle: names: window as an alias
    expect(one("SELECT * FROM t window")).toMatchObject({ from: [{ alias: { name: "window" } }] });
    // oracle: window: after a select item with no FROM
    expect(one("SELECT a window w AS (PARTITION BY a)")).toMatchObject({ items: [item(name("a"))], window: [{}] });
    // oracle: window: an alias in the select list
    expect(one("SELECT a window FROM t")).toMatchObject({ items: [{ alias: "window" }] });
  });

  it("reads ORDER BY, OFFSET and FETCH as written", () => {
    expect(one("SELECT a FROM t ORDER BY a DESC OFFSET 1 ROW FETCH FIRST 2 ROWS ONLY")).toMatchObject({
      orderBy: [{ expr: name("a"), direction: "desc" }],
      offset: { count: num("1"), rows: "row" },
      fetch: { first: "first", count: num("2"), rows: "rows" },
    });
    // oracle: names: offset as an alias
    expect(message("SELECT a FROM t OFFSET 1 ROWS")).toBe('Expected ";" or the next statement but found "1" (1:23)');
    // oracle: order: OFFSET needs ORDER BY
    expect(message("SELECT a FROM t WHERE a = 1 OFFSET 1 ROWS")).toBe("OFFSET needs ORDER BY before it (1:28)");
    // oracle: check: order: FETCH needs OFFSET (153)
    expect(message("SELECT a FROM t ORDER BY a FETCH NEXT 2 ROWS ONLY")).toBe("FETCH needs OFFSET before it (1:27)");
  });
});

describe("variable assignment", () => {
  it("reads `@v = x` and the compound operators", () => {
    expect(one("SELECT @v = 1, @w += a FROM t")).toMatchObject({
      items: [
        { kind: "assign", variable: "@v", op: "=", expr: num("1") },
        { kind: "assign", variable: "@w", op: "+=", expr: name("a") },
      ],
    });
  });

  it("refuses it where the servers do", () => {
    // oracle: check: assign: mixed with a plain item (141)
    expect(message("SELECT @v = 1, 2")).toBe("A SELECT that assigns to variables assigns in every item (1:0)");
    // oracle: check: assign: no INTO (194)
    expect(message("SELECT @v = 1 INTO x FROM t")).toBe("A SELECT that assigns to variables takes no INTO (1:14)");
    // oracle: check: assign: a set operation's left operand (141)
    expect(message("SELECT @v = 1 FROM t UNION SELECT 2")).toBe(
      "A SELECT that assigns to variables can't be part of a set operation (1:0)",
    );
    for (const text of [
      // oracle: assign: no ORDER BY without FROM
      "SELECT @v = 1 ORDER BY 1",
      // oracle: assign: no ORDER BY after parentheses without FROM
      "(SELECT @v = 1) ORDER BY 1",
    ]) {
      expect(message(text), text).toMatch(/^A SELECT that assigns to variables takes ORDER BY only with FROM/);
    }
    // oracle: assign: ORDER BY after parentheses with FROM
    expect(parse("(SELECT @v = a FROM t) ORDER BY 1")).toHaveLength(1);
    // oracle: assign: not in a scalar subquery
    expect(message("SELECT (SELECT @v = 1)")).toBe("A subquery's SELECT can't assign to variables (1:15)");
  });
});

describe("FROM", () => {
  it("reads tables with aliases and hints", () => {
    expect(one("SELECT * FROM db..t AS x WITH (NOLOCK, INDEX = 1 FORCESEEK (ix (a, b)))")).toMatchObject({
      from: [
        {
          kind: "table",
          name: ["db", "", "t"],
          alias: { name: "x", as: true },
          hints: {
            hints: [
              { name: "nolock" },
              { name: "index", index: [{ id: "1" }], equals: true },
              { name: "forceseek", seek: { index: { name: "ix" }, columns: ["a", "b"] }, spaced: true },
            ],
          },
        },
      ],
    });
    // oracle: hints: legacy before the alias
    expect(one("SELECT * FROM t (NOLOCK) x")).toMatchObject({
      from: [{ alias: { name: "x" }, hints: { hints: [{ name: "nolock" }], legacy: true, beforeAlias: true } }],
    });
    // oracle: hints: an unknown word in parentheses is a function's argument
    expect(one("SELECT * FROM t (FOO)")).toMatchObject({ from: [{ kind: "function", args: [name("FOO")] }] });
    // oracle: check: hints: an unknown hint (321)
    expect(message("SELECT * FROM t WITH (FOO)")).toBe("FOO isn't a table hint (1:22)");
    // oracle: check: hints: legacy INDEX needs WITH (1018)
    expect(message("SELECT * FROM t (INDEX(ix))")).toBe("More than one table hint, or INDEX, needs WITH ( … ) (1:17)");
  });

  it("reads derived tables, VALUES, functions and table variables", () => {
    expect(one("SELECT * FROM (SELECT 1) x (a), (VALUES (1), (2)) v (b), f(DEFAULT, 1) g, @t z")).toMatchObject({
      from: [
        { kind: "derived", query: select1, alias: { name: "x" }, columns: ["a"] },
        { kind: "values", rows: [[num("1")], [num("2")]], alias: { name: "v" }, columns: ["b"] },
        { kind: "function", name: ["f"], args: [{ kind: "default" }, num("1")], alias: { name: "g" } },
        { kind: "variable", name: "@t", alias: { name: "z" } },
      ],
    });
    // oracle: derived: needs an alias
    expect(message("SELECT * FROM (SELECT 1 a)")).toBe("Expected an alias but found end of input (1:26)");
    // oracle: check: function: four parts (4122)
    expect(message("SELECT * FROM a.b.c.f(1)")).toBe("A table-valued function's name has at most 3 parts (1:14)");
  });

  it("reads joins, their pending ONs, hints and APPLY", () => {
    expect(one("SELECT * FROM t JOIN u JOIN v ON 1 = 1 ON 2 = 2")).toMatchObject({
      from: [
        {
          kind: "join",
          type: "inner",
          left: { name: ["t"] },
          right: { kind: "join", left: { name: ["u"] }, right: { name: ["v"] } },
          on: { right: num("2") },
        },
      ],
    });
    expect(one("SELECT * FROM t LEFT OUTER HASH JOIN u ON 1 = 1 CROSS APPLY f(t.a) x")).toMatchObject({
      from: [
        {
          kind: "apply",
          type: "cross",
          left: { kind: "join", type: "left", outer: true, hint: "hash" },
          right: { kind: "function" },
        },
      ],
    });
    // oracle: join: a bare loop is an alias
    expect(one("SELECT * FROM t loop JOIN u ON 1 = 1")).toMatchObject({
      from: [{ left: { alias: { name: "loop" } } }],
    });
    // oracle: join: needs ON
    expect(message("SELECT * FROM t JOIN u")).toBe("Expected ON but found end of input (1:22)");
  });

  it("decides `((` by what follows the inner group", () => {
    // oracle: parentheses: a join starting with a join
    expect(one("SELECT * FROM ((t JOIN u ON 1 = 1) JOIN t AS v ON 1 = 1)")).toMatchObject({
      from: [{ kind: "parenJoin", join: { kind: "join", left: { kind: "parenJoin" } } }],
    });
    // oracle: parentheses: a join starting with a derived table
    expect(one("SELECT * FROM ((SELECT 1 a) x CROSS JOIN t)")).toMatchObject({
      from: [{ kind: "parenJoin", join: { kind: "join", type: "cross", left: { kind: "derived" } } }],
    });
    // oracle: derived: doubled parentheses
    expect(one("SELECT * FROM ((SELECT 1 a)) x")).toMatchObject({
      from: [{ kind: "derived", query: { kind: "parenQuery" } }],
    });
    // oracle: parentheses: one table
    expect(message("SELECT * FROM (t)")).toBe("Parentheses in FROM hold a join or a query (1:15)");
  });

  it("reads doubled parentheses around a join as a parenthesised join, whatever its depth", () => {
    // oracle: parentheses: a join in doubled parentheses
    expect(one("SELECT a FROM ((t x JOIN u y ON 1 = 1))")).toMatchObject({
      from: [{ kind: "parenJoin", join: { kind: "parenJoin", join: { kind: "join" } } }],
    });
    // oracle: parentheses: a join in tripled parentheses
    expect(one("SELECT a FROM (((t x JOIN u y ON 1 = 1)))")).toMatchObject({
      from: [{ kind: "parenJoin", join: { kind: "parenJoin", join: { kind: "parenJoin" } } }],
    });
    // oracle: parentheses: doubled, then a join
    expect(one("SELECT * FROM ((t JOIN u ON 1 = 1)) CROSS JOIN t AS v")).toMatchObject({
      from: [{ kind: "join", type: "cross", left: { kind: "parenJoin" } }],
    });
    // oracle: parentheses: tripled, a join starting with a derived table
    expect(one("SELECT a FROM (((SELECT 1 a) x CROSS JOIN t))")).toMatchObject({
      from: [{ kind: "parenJoin", join: { kind: "parenJoin", join: { kind: "join", left: { kind: "derived" } } } }],
    });
  });

  it("reads parentheses holding more than one hint word as a function's arguments", () => {
    // oracle: hints: two hint words with no WITH are a function's arguments
    expect(one("SELECT * FROM t (nolock, holdlock)")).toMatchObject({
      from: [{ kind: "function", args: [name("nolock"), name("holdlock")] }],
    });
    // oracle: hints: a hint word in an expression is a function's argument
    expect(one("SELECT * FROM t (nolock + 1)")).toMatchObject({ from: [{ kind: "function" }] });
  });

  it("reads a function argument spelled like a hint with arguments as an argument", () => {
    // oracle: hints: a hint with arguments in parentheses is a function's argument
    expect(one("SELECT * FROM f(spatial_window_max_cells)")).toMatchObject({
      from: [{ kind: "function", args: [name("spatial_window_max_cells")] }],
    });
    // oracle: check: hints: legacy INDEX alone needs WITH (1018)
    expect(message("SELECT * FROM t (index)")).toBe("More than one table hint, or INDEX, needs WITH ( … ) (1:17)");
  });
});

describe("set operations and WITH", () => {
  it("bind INTERSECT tighter, UNION and EXCEPT left to right", () => {
    // oracle: set: INTERSECT binds tighter than UNION
    expect(one("SELECT 1 UNION SELECT 2 INTERSECT SELECT 3")).toMatchObject({
      op: "union",
      right: { op: "intersect" },
    });
    // oracle: set: UNION and EXCEPT are left-associative
    expect(one("SELECT 1 UNION SELECT 2 EXCEPT SELECT 3")).toMatchObject({ op: "except", left: { op: "union" } });
    // oracle: check: set: EXCEPT ALL (324)
    expect(message("SELECT 1 EXCEPT ALL SELECT 2")).toBe("EXCEPT takes no ALL (1:20)");
    // oracle: set: no ORDER BY in a parenthesised operand
    expect(message("(SELECT 1 ORDER BY 1) UNION SELECT 2")).toBe(
      "A set operation's operand takes no ORDER BY, even in parentheses (1:0)",
    );
    // oracle: set: no ORDER BY in a doubly parenthesised operand
    expect(message("SELECT 1 a UNION ((SELECT TOP 1 a FROM t ORDER BY a))")).toBe(
      "A statement's parenthesised query takes no ORDER BY inside (1:18)",
    );
  });

  it("let ORDER BY follow a parenthesised body only in a statement's own query", () => {
    for (const text of [
      // oracle: subquery: ORDER BY after a parenthesised derived table body
      "SELECT * FROM ((SELECT TOP 1 a FROM t) ORDER BY a) x",
      // oracle: subquery: OFFSET after a parenthesised derived table body
      "SELECT * FROM ((SELECT 1 a) ORDER BY a OFFSET 0 ROWS) x",
      // oracle: subquery: ORDER BY after a parenthesised EXISTS body
      "SELECT 1 WHERE EXISTS ((SELECT TOP 1 1 a) ORDER BY a)",
      // oracle: subquery: ORDER BY after a parenthesised ANY body
      "SELECT 1 WHERE 1 = ANY ((SELECT TOP 1 1 a) ORDER BY a)",
      // oracle: subquery: ORDER BY after a parenthesised scalar body
      "SELECT ((SELECT TOP 1 1 a) ORDER BY a)",
      // oracle: with: ORDER BY after a parenthesised CTE body
      "WITH c AS ((SELECT TOP 1 1 a) ORDER BY a) SELECT * FROM c",
      // oracle: view: ORDER BY after a parenthesised body
      "CREATE VIEW v AS (SELECT TOP 1 a FROM t) ORDER BY a",
    ]) {
      expect(() => parse(text), text).toThrow();
    }
    // oracle: set: doubled parentheses, then ORDER BY
    expect(parse("((SELECT 1)) ORDER BY 1")).toHaveLength(1);
    // oracle: check: order: TOP inside parentheses with OFFSET (10741)
    expect(message("((SELECT TOP 1 a FROM t)) ORDER BY a OFFSET 0 ROWS")).toBe(
      "A query with OFFSET takes no TOP (1:0)",
    );
  });

  it("refuse ORDER BY inside a statement's own parentheses, and only there", () => {
    for (const text of [
      // oracle: set: no ORDER BY in a parenthesised statement query
      "(SELECT TOP 1 a FROM t ORDER BY a)",
      // oracle: set: no ORDER BY in a doubly parenthesised statement query
      "((SELECT TOP 1 a FROM t ORDER BY a))",
      // oracle: set: no OFFSET in a parenthesised statement query
      "(SELECT a FROM t ORDER BY a OFFSET 0 ROWS)",
      // oracle: set: ORDER BY inside and after a statement's parentheses
      "(SELECT a FROM t ORDER BY a) ORDER BY a",
      // oracle: with: no ORDER BY inside a parenthesised body
      "WITH c AS (SELECT 1 a) (SELECT TOP 1 a FROM c ORDER BY a)",
    ]) {
      expect(() => parse(text), text).toThrow("A statement's parenthesised query takes no ORDER BY inside");
    }
    for (const text of [
      // oracle: view: ORDER BY inside a parenthesised body
      "CREATE VIEW v AS (SELECT TOP 1 a FROM t ORDER BY a)",
      // oracle: derived: ORDER BY inside doubled parentheses
      "SELECT * FROM ((SELECT TOP 1 a FROM t ORDER BY a)) x",
      // oracle: subquery: ORDER BY inside doubled parentheses
      "SELECT ((SELECT TOP 1 a FROM t ORDER BY a))",
    ]) {
      expect(parse(text), text).toHaveLength(1);
    }
  });

  it("let a set operand take ORDER BY except in a statement's own query", () => {
    // oracle: set: an operand's ORDER BY in a derived table
    expect(one("SELECT * FROM (SELECT TOP 1 a FROM t ORDER BY a UNION SELECT 1) x")).toMatchObject({
      from: [{ query: { kind: "setOperation", left: { kind: "select", orderBy: [{}] }, right: { kind: "select" } } }],
    });
    // oracle: set: two operands' own ORDER BY
    expect(
      one("SELECT * FROM (SELECT TOP 1 a FROM t ORDER BY a UNION SELECT 1 ORDER BY 1 OFFSET 0 ROWS) x"),
    ).toMatchObject({
      from: [{ query: { left: { orderBy: [{}] }, right: { orderBy: [{}], offset: {} } } }],
    });
    // The last operand's ORDER BY is its own, as the servers run it (OFFSET skips one of its rows only).
    const last = one("SELECT * FROM (SELECT 1 a UNION SELECT TOP 1 a FROM t ORDER BY a) x") as {
      from: { query: { orderBy?: unknown; right: { orderBy?: unknown } } }[];
    };
    expect(last.from[0]!.query.orderBy).toBeUndefined();
    expect(last.from[0]!.query.right.orderBy).toBeDefined();
    // oracle: set: no ORDER BY after a parenthesised last operand in a derived table
    expect(message("SELECT * FROM (SELECT 1 a UNION (SELECT 2) ORDER BY a) x")).toBe(
      "ORDER BY follows a parenthesised query only in a statement's own query (1:43)",
    );
    for (const text of [
      // oracle: set: no operand ORDER BY inside a statement's parentheses
      "(SELECT TOP 1 a FROM t ORDER BY a UNION SELECT 1)",
      // oracle: set: no ORDER BY inside a statement's parenthesised set operation
      "(SELECT 1 a UNION SELECT a FROM t ORDER BY a)",
      // oracle: set: no operand ORDER BY inside a statement's parenthesised operand
      "SELECT 1 UNION (SELECT TOP 1 a FROM t ORDER BY a UNION SELECT 2)",
    ]) {
      expect(() => parse(text), text).toThrow();
    }
    // oracle: set: an operand ORDER BY inside a derived table's parenthesised operand
    expect(parse("SELECT * FROM (SELECT 1 a UNION (SELECT TOP 1 a FROM t ORDER BY a UNION SELECT 2)) x")).toHaveLength(
      1,
    );
    // oracle: set: ORDER BY after a parenthesised last operand in a statement
    expect(one("SELECT 1 a UNION (SELECT 2) ORDER BY a OFFSET 0 ROWS")).toMatchObject({ orderBy: [{}], offset: {} });
    // oracle: set: the last operand's WITH TIES and ORDER BY in a scalar subquery
    expect(parse("SELECT (SELECT 1 UNION SELECT TOP 1 WITH TIES a FROM t ORDER BY a)")).toHaveLength(1);
    // oracle: set: an operand's ORDER BY in a view
    expect(parse("CREATE VIEW v AS SELECT TOP 1 a FROM t ORDER BY a UNION SELECT 1")).toHaveLength(1);
    // oracle: order: before a set operator
    expect(() => parse("SELECT TOP 1 a FROM t ORDER BY a UNION SELECT 1")).toThrow();
  });

  it("hold WITH TIES to the ORDER BY of the query it ends", () => {
    // oracle: top: WITH TIES, ordered outside its parentheses
    expect(parse("(SELECT TOP (1) WITH TIES a FROM t) ORDER BY a")).toHaveLength(1);
    // oracle: top: WITH TIES, ordered outside doubled parentheses
    expect(parse("((SELECT TOP (1) WITH TIES a FROM t)) ORDER BY a")).toHaveLength(1);
    // oracle: check: top: WITH TIES in a set operand (1062)
    expect(message("SELECT 1 a UNION (SELECT TOP (1) WITH TIES a FROM t)")).toBe(
      "TOP … WITH TIES needs ORDER BY (1:18)",
    );
  });

  it("put the query-level clauses on the outermost body", () => {
    expect(one("WITH c (a) AS (SELECT 1) SELECT a FROM c UNION SELECT 2 ORDER BY 1")).toMatchObject({
      kind: "setOperation",
      with: [{ name: "c", columns: ["a"], query: select1 }],
      orderBy: [{ expr: num("1") }],
    });
    expect(one("((SELECT 1)) ORDER BY 1")).toMatchObject({
      kind: "parenQuery",
      query: { kind: "parenQuery" },
      orderBy: [{}],
    });
  });

  it("keep WITH at a statement's start, after a `;`", () => {
    // oracle: check: with: the statement before needs ; (319)
    expect(message("SELECT 1 WITH c AS (SELECT 1 a) SELECT a FROM c")).toBe(
      "The statement before WITH needs a `;` (1:9)",
    );
    // oracle: with: after a statement and ;
    expect(parse("SELECT 1; WITH c AS (SELECT 1 a) SELECT a FROM c")).toHaveLength(2);
    // oracle: with: no WITH in a CTE
    expect(message("WITH c AS (WITH d AS (SELECT 1 a) SELECT a FROM d) SELECT a FROM c")).toBe(
      "A CTE takes no WITH of its own (1:11)",
    );
    // WITH ( … ) never starts a statement: the statement before it is what fails.
    expect(message("SELECT * FROM @t x WITH (NOLOCK)")).toBe(
      'Expected ";" or the next statement but found "with" (1:19)',
    );
  });
});

describe("the statement boundary", () => {
  it("starts a statement at `(` after a finished one", () => {
    // oracle: boundary: a parenthesised query after an alias
    expect(parse("SELECT 1 a (SELECT 2)").map((s) => s.kind)).toEqual(["select", "parenQuery"]);
    // oracle: boundary: after CREATE TABLE
    expect(parse("CREATE TABLE t (a int) (SELECT 1)").map((s) => s.kind)).toEqual(["createTable", "parenQuery"]);
    // oracle: boundary: a name then ( is a call
    expect(message("SELECT a (SELECT 1)")).toBe('Expected an expression but found "select" (1:10)');
  });

  it("keeps a view alone in its batch", () => {
    // oracle: check: view: a statement before it (111)
    expect(message("SELECT 1 CREATE VIEW v AS SELECT 1 a")).toBe(
      "CREATE VIEW and ALTER VIEW must be the first statement in their batch (1:9)",
    );
    // oracle: view: a statement after it, after ;
    expect(message("CREATE VIEW v AS SELECT 1 a; SELECT 2")).toBe(
      "CREATE VIEW and ALTER VIEW must be the only statement in their batch (1:29)",
    );
    // oracle: view: then a semicolon
    expect(parse("CREATE VIEW v AS SELECT a FROM t;;")).toHaveLength(1);
  });

  it("recovers at the next statement's first word, never at WITH", () => {
    const { ast, errors } = grammar.statements.diagnose("SELECT a FROM t WHERE SELECT 1 SELECT 2");
    expect(errors.map((e) => e.message)).toEqual(['Expected an expression but found "select" (1:22)']);
    expect((ast as Stmt[]).map((s) => s.kind)).toEqual(["select", "select"]);
    const hinted = grammar.statements.diagnose("SELECT * FROM t WITH (FOO) SELECT 2");
    expect(hinted.errors).toHaveLength(1);
  });
});

describe("views", () => {
  it("read CREATE [OR ALTER] VIEW and ALTER VIEW", () => {
    expect(
      one("CREATE OR ALTER VIEW dbo.v (x) WITH SCHEMABINDING, VIEW_METADATA AS SELECT 1 a WITH CHECK OPTION"),
    ).toEqual({
      kind: "createView",
      orAlter: true,
      name: ["dbo", "v"],
      columns: ["x"],
      options: ["schemabinding", "view_metadata"],
      query: { kind: "select", items: [{ ...item(num("1")), alias: "a", aliasForm: "bare" }] },
      checkOption: true,
    });
    expect(one("ALTER VIEW v AS WITH c AS (SELECT 1 a) SELECT a FROM c")).toMatchObject({
      kind: "alterView",
      query: { with: [{ name: "c" }] },
    });
  });

  it("refuse what the servers refuse", () => {
    // oracle: check: view: a database part (166)
    expect(message("CREATE VIEW db.dbo.v AS SELECT 1 a")).toBe(
      "A view's name has at most 2 parts (no database) (1:12)",
    );
    // oracle: check: view: a temp name (4103)
    expect(message("CREATE VIEW #v AS SELECT 1 a")).toBe("A view can't be temporary (1:12)");
    // oracle: check: view: an unknown option (195)
    expect(message("CREATE VIEW v WITH FOO AS SELECT 1 a")).toBe(
      'Expected SCHEMABINDING, ENCRYPTION or VIEW_METADATA but found "FOO" (1:19)',
    );
    // oracle: view: no INTO
    expect(message("CREATE VIEW v AS SELECT a INTO x FROM t")).toBe(
      "INTO stands only in a statement's own query (not in a subquery, CTE or view) (1:26)",
    );
  });
});

describe("the forms T5b adds", () => {
  it("croak where they start", () => {
    expect(message("SELECT * FROM t PIVOT (SUM(a) FOR b IN ([1])) p")).toBe("PIVOT is not supported yet (1:16)");
    expect(message("SELECT * FROM t TABLESAMPLE (10 PERCENT)")).toBe("TABLESAMPLE is not supported yet (1:16)");
    expect(message("SELECT * FROM t FOR SYSTEM_TIME ALL")).toBe("FOR SYSTEM_TIME is not supported yet (1:16)");
    expect(message("SELECT * FROM OPENJSON(N'[]')")).toBe("OPENJSON is not supported yet (1:14)");
    expect(message("SELECT * FROM {oj t LEFT OUTER JOIN u ON 1 = 1}")).toBe("{oj …} is not supported yet (1:14)");
    expect(message("SELECT a FROM t FOR XML PATH")).toBe("FOR XML is not supported yet (1:16)");
    expect(message("SELECT a FROM t OPTION (MAXDOP 1)")).toBe("OPTION ( … ) is not supported yet (1:16)");
    expect(message("WITH XMLNAMESPACES ('x' AS y) SELECT 1")).toBe("WITH XMLNAMESPACES is not supported yet (1:5)");
  });
});

describe("depth and time", () => {
  it("reads 300 nested subqueries and 500 nested parentheses", () => {
    const nested = `${"SELECT (".repeat(300)}SELECT 1${")".repeat(300)}`;
    expect(parse(nested)).toHaveLength(1);
    const parens = `SELECT * FROM ${"(".repeat(500)}SELECT 1 a${")".repeat(500)} x`;
    expect(parse(parens)).toHaveLength(1);
    const chain = `SELECT 1${" UNION SELECT 1".repeat(10_000)}`;
    expect(parse(chain)).toHaveLength(1);
    const joins = `SELECT * FROM t${" JOIN t ON 1 = 1".repeat(10_000)}`;
    expect(parse(joins)).toHaveLength(1);
  });

  it("decides unclosed `((` runs in linear time", () => {
    for (const head of ["SELECT * FROM ", "SELECT ", "SELECT 1 WHERE 1 IN "]) {
      const text = `${head}${"(".repeat(50_000)}SELECT`;
      const start = performance.now();
      expect(() => parse(text)).toThrow();
      expect(performance.now() - start).toBeLessThan(1000);
    }
  });
});
