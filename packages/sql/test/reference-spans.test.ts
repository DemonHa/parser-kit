// Where a query's names were written: each table reference's name and alias,
// each DML statement's target, each CTE's name and each INSERT column list
// entry, in every dialect. A string field is located by a sub-span of its
// node's `span` keyed by the field's name (`span.name`, `span.alias`,
// `span.table`, `span.columns[i]`); an object field (an `Alias`, SQLite's
// `Name` and `QualifiedName`) carries its own `span`. Each case asserts the
// exact position and the text it slices. The corpus-wide property (every
// sub-span on whole tokens, inside its node, naming a field) is in
// spans.test.ts, through harness/spans.ts.

import type { Span } from "@parser-kit/core";
import { describe, expect, it } from "vitest";
import { mysql } from "../src/mysql/index";
import { postgres } from "../src/postgres/index";
import { sqlite } from "../src/sqlite/index";
import { sqlserver } from "../src/sqlserver/index";
import { lineStartsOf, sliceSpan } from "./harness/spans";

type Node = Record<string, any>;

/**
 * The span of the `nth` occurrence (0-based) of `needle` in `source` as a whole
 * token: not inside a longer word (`e` isn't found in `employees`).
 */
const at = (source: string, needle: string, nth = 0): Span => {
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const matches = [...source.matchAll(new RegExp(`(?<![\\w])${escaped}(?![\\w])`, "g"))];
  const index = matches[nth]?.index;
  if (index === undefined) throw new Error(`${JSON.stringify(needle)} #${nth} not in ${JSON.stringify(source)}`);
  const lines = lineStartsOf(source);
  const position = (offset: number) => {
    let row = lines.length;
    while (lines[row - 1]! > offset) row--;
    return { row, col: offset - lines[row - 1]! };
  };
  return { start: position(index), end: position(index + needle.length) };
};

/** `{ start, end }` of a span, without any sub-span members. */
const bounds = (span: Span | undefined) => span && { start: span.start, end: span.end };

/** Every object in `tree` that `test` accepts, in document order. */
const all = (tree: unknown, test: (node: Node) => boolean): Node[] => {
  const found: Node[] = [];
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) walk(item);
      return;
    }
    if (value === null || typeof value !== "object") return;
    const node = value as Node;
    if (test(node)) found.push(node);
    for (const [key, entry] of Object.entries(node)) if (key !== "span") walk(entry);
  };
  walk(tree);
  return found;
};
const tables = (tree: unknown) => all(tree, (node) => node.kind === "table");

/** Asserts that `span` is exactly where `needle` (its `nth` occurrence) is written. */
const expectAt = (source: string, span: Span | undefined, needle: string, nth = 0) => {
  expect(span, `span of ${JSON.stringify(needle)}`).toBeDefined();
  expect(bounds(span)).toEqual(at(source, needle, nth));
  expect(sliceSpan(source, span!)).toBe(needle);
};

describe("PostgreSQL reference spans", () => {
  const parse = (source: string) => postgres.parse(source)[0] as Node;

  it("locates a schema-qualified, quoted table's name and its AS alias", () => {
    const source = 'SELECT u.id FROM sales."Users" AS u';
    const [table] = tables(parse(source));
    expectAt(source, table!.span, 'sales."Users" AS u');
    expectAt(source, table!.span.name, 'sales."Users"');
    expectAt(source, table!.span.alias, "u", 1);
  });

  it("locates a bare alias and leaves an unaliased table without one", () => {
    const source = "SELECT *\nFROM orders o, customers";
    const [orders, customers] = tables(parse(source));
    expectAt(source, orders!.span.name, "orders");
    expectAt(source, orders!.span.alias, "o");
    expectAt(source, customers!.span, "customers");
    expectAt(source, customers!.span.name, "customers");
    expect(customers!.span.alias).toBeUndefined();
  });

  it("tells a self-join's two items apart", () => {
    const source = "SELECT e.name, m.name\nFROM employees e\nJOIN employees m ON e.manager_id = m.id";
    const [join] = all(parse(source), (node) => node.kind === "join");
    expectAt(source, join!.span, "employees e\nJOIN employees m ON e.manager_id = m.id");
    expectAt(source, join!.left.span.name, "employees", 0);
    expectAt(source, join!.left.span.alias, "e", 1);
    expectAt(source, join!.right.span.name, "employees", 1);
    expectAt(source, join!.right.span.alias, "m", 1);
  });

  it("leaves ONLY, a parenthesised name and the inheritance star out of the name", () => {
    for (const [source, item] of [
      ["SELECT * FROM ONLY t x", "ONLY t x"],
      ["SELECT * FROM ONLY (t) x", "ONLY (t) x"],
      ["SELECT * FROM t * x", "t * x"],
    ] as const) {
      const [table] = tables(parse(source));
      expectAt(source, table!.span, item);
      expectAt(source, table!.span.name, "t", 0);
      expectAt(source, table!.span.alias, "x");
    }
  });

  it("spans every kind of FROM item, with its alias", () => {
    const source =
      "SELECT * FROM LATERAL (SELECT 1) s, generate_series(1, 2) AS g (n), ROWS FROM (f()) r, (a JOIN b ON true) AS j";
    const items = (parse(source).from as Node[]).map((item) => [sliceSpan(source, item.span), item.span.alias]);
    expect(items.map(([text]) => text)).toEqual([
      "LATERAL (SELECT 1) s",
      "generate_series(1, 2) AS g (n)",
      "ROWS FROM (f()) r",
      "(a JOIN b ON true) AS j",
    ]);
    expect(items.map(([, alias]) => alias)).toEqual([
      at(source, "s"),
      at(source, "g"),
      at(source, "r"),
      at(source, "j"),
    ]);
  });

  it("spans JSON_TABLE and XMLTABLE FROM items, with their aliases", () => {
    const source =
      "SELECT * FROM LATERAL JSON_TABLE(d, '$' COLUMNS (a int)) AS jt, XMLTABLE('/r' PASSING x COLUMNS a int) xt";
    const [json, xml] = parse(source).from as Node[];
    expect(json!.kind).toBe("jsonTable");
    expectAt(source, json!.span, "LATERAL JSON_TABLE(d, '$' COLUMNS (a int)) AS jt");
    expectAt(source, json!.span.alias, "jt");
    expect(xml!.kind).toBe("xmlTable");
    expectAt(source, xml!.span, "XMLTABLE('/r' PASSING x COLUMNS a int) xt");
    expectAt(source, xml!.span.alias, "xt");
  });

  it("starts a join over a parenthesised join at its parenthesis", () => {
    const source = "SELECT * FROM (a JOIN b ON x) JOIN c ON y";
    const [outer, inner] = all(parse(source), (node) => node.kind === "join");
    expectAt(source, outer!.span, "(a JOIN b ON x) JOIN c ON y");
    expectAt(source, inner!.span, "a JOIN b ON x");
    const nested = "SELECT * FROM a JOIN (b JOIN c ON p) ON q";
    const [left, right] = all(parse(nested), (node) => node.kind === "join");
    expectAt(nested, left!.span, "a JOIN (b JOIN c ON p) ON q");
    expectAt(nested, right!.span, "b JOIN c ON p");
  });

  it("locates a CTE's name, and the FROM item that reads it", () => {
    const source = "WITH recent (id) AS MATERIALIZED (SELECT id FROM orders)\nSELECT * FROM recent r";
    const stmt = parse(source);
    const [cte] = stmt.with_ as Node[];
    expectAt(source, cte!.span, "recent (id) AS MATERIALIZED (SELECT id FROM orders)");
    expectAt(source, cte!.span.name, "recent");
    const reader = tables(stmt).at(-1)!;
    expectAt(source, reader.span.name, "recent", 1);
    expectAt(source, reader.span.alias, "r");
  });

  it("locates INSERT's target, alias and columns, without their indirection", () => {
    const source = 'INSERT INTO public.t AS x (a, "B", c[1], d.f) VALUES (1, 2, 3, 4)';
    const stmt = parse(source);
    expectAt(source, stmt.span.table, "public.t");
    expectAt(source, stmt.span.alias, "x");
    expect(stmt.span.columns.map(bounds)).toEqual([
      at(source, "a"),
      at(source, '"B"'),
      at(source, "c"),
      at(source, "d"),
    ]);
  });

  it("gives an INSERT without a column list no columns", () => {
    const source = "INSERT INTO t VALUES (1)";
    const stmt = parse(source);
    expectAt(source, stmt.span.table, "t");
    expect(stmt.span.columns).toBeUndefined();
    expect(stmt.span.alias).toBeUndefined();
  });

  it("locates UPDATE … FROM's target and its FROM items", () => {
    const source = "UPDATE ONLY orders AS o SET total = c.total\nFROM customers c WHERE o.customer_id = c.id";
    const stmt = parse(source);
    expectAt(source, stmt.span.table, "orders");
    expectAt(source, stmt.span.alias, "o");
    const [from] = stmt.from as Node[];
    expectAt(source, from!.span.name, "customers");
    expectAt(source, from!.span.alias, "c", 1);
  });

  it("locates DELETE … USING's target and its USING items", () => {
    const source = "DELETE FROM t a USING u b WHERE a.id = b.id";
    const stmt = parse(source);
    expectAt(source, stmt.span.table, "t");
    expectAt(source, stmt.span.alias, "a");
    expectAt(source, stmt.using[0].span.name, "u");
  });

  it("keeps a WITH-led statement's sub-spans as its start moves to WITH", () => {
    for (const source of [
      "WITH c AS (SELECT 1) INSERT INTO t AS x (a) SELECT * FROM c",
      "WITH c AS (SELECT 1) UPDATE t AS x SET a = 1",
      "WITH c AS (SELECT 1) DELETE FROM t x",
    ]) {
      const stmt = parse(source);
      expect(bounds(stmt.span)).toEqual(at(source, source));
      expectAt(source, stmt.span.table, "t");
      expectAt(source, stmt.span.alias, "x");
    }
    const insert = "WITH c AS (SELECT 1) INSERT INTO t AS x (a) SELECT * FROM c";
    expect(parse(insert).span.columns.map(bounds)).toEqual([at(insert, "a")]);
  });
});

describe("MySQL reference spans", () => {
  const parse = (source: string) => mysql.parse(source)[0] as Node;

  it("locates a schema-qualified, quoted table's name and its AS alias", () => {
    const source = "SELECT u.id FROM `sales`.`Users` AS u";
    const [table] = tables(parse(source));
    expectAt(source, table!.span, "`sales`.`Users` AS u");
    expectAt(source, table!.span.name, "`sales`.`Users`");
    expectAt(source, table!.alias.span, "u", 1);
  });

  it("locates a bare alias, a derived table's alias and a select item's alias", () => {
    const source = "SELECT a AS total FROM orders o, (SELECT 1 AS a) d";
    const stmt = parse(source);
    const [orders] = tables(stmt);
    expectAt(source, orders!.alias.span, "o");
    const [derived] = all(stmt, (node) => node.kind === "derived");
    expectAt(source, derived!.alias.span, "d");
    expectAt(source, stmt.body.items[0].alias.span, "total");
  });

  it("tells a self-join's two items apart", () => {
    const source = "SELECT e.name FROM employees e\nJOIN employees m ON e.manager_id = m.id";
    const [e, m] = tables(parse(source));
    expectAt(source, e!.span.name, "employees", 0);
    expectAt(source, e!.alias.span, "e", 1);
    expectAt(source, m!.span.name, "employees", 1);
    expectAt(source, m!.alias.span, "m");
    expect(m!.span.alias).toBeUndefined();
  });

  it("locates a CTE's name, and the FROM item that reads it", () => {
    const source = "WITH recent (id) AS (SELECT id FROM orders) SELECT * FROM recent r";
    const stmt = parse(source);
    const [cte] = stmt.with.ctes as Node[];
    expectAt(source, cte!.span.name, "recent");
    const reader = tables(stmt).find((table) => table.name[0] === "recent")!;
    expectAt(source, reader.span.name, "recent", 1);
    expectAt(source, reader.alias.span, "r");
  });

  it("locates INSERT's and REPLACE's target and columns", () => {
    const source = "INSERT INTO db.t (a, `B`, t.c) VALUES (1, 2, 3) AS new ON DUPLICATE KEY UPDATE a = new.a";
    const stmt = parse(source);
    expectAt(source, stmt.span.table, "db.t");
    expect(stmt.span.columns.map(bounds)).toEqual([at(source, "a"), at(source, "`B`"), at(source, "t.c")]);
    const replace = "REPLACE INTO db.t (a) VALUES (1)";
    const stmt2 = parse(replace);
    expectAt(replace, stmt2.span.table, "db.t");
    expect(stmt2.span.columns.map(bounds)).toEqual([at(replace, "a")]);
    const bare = "INSERT INTO t VALUES (1)";
    expect(parse(bare).span.columns).toBeUndefined();
  });

  it("locates a single-table DELETE's table and alias", () => {
    const source = "DELETE FROM t AS a PARTITION (p0) WHERE a.x = 1";
    const stmt = parse(source);
    expectAt(source, stmt.from.span, "t AS a PARTITION (p0)");
    expectAt(source, stmt.from.span.table, "t");
    expectAt(source, stmt.from.alias.span, "a");
  });

  it("locates a multi-table DELETE's targets, without .*", () => {
    for (const source of [
      "DELETE a, b.* FROM t1 a JOIN t2 b ON a.id = b.id",
      "DELETE FROM a, b.* USING t1 a JOIN t2 b ON a.id = b.id",
    ]) {
      const stmt = parse(source);
      const [a, b] = stmt.from.targets as Node[];
      expect(sliceSpan(source, a!.span.name)).toBe("a");
      expect(sliceSpan(source, b!.span)).toBe("b.*");
      expect(sliceSpan(source, b!.span.name)).toBe("b");
      expect(bounds(b!.span.name)).toEqual({ start: b!.span.start, end: { row: 1, col: b!.span.start.col + 1 } });
    }
  });

  it("locates LOCK TABLES' aliases", () => {
    const source = "LOCK TABLES t AS a READ, u b WRITE";
    const [a, b] = parse(source).tables as Node[];
    expectAt(source, a!.alias.span, "a");
    expectAt(source, b!.alias.span, "b");
  });

  it("locates a joined UPDATE's tables", () => {
    const source = "UPDATE orders o JOIN customers c ON o.cid = c.id SET o.total = c.total";
    const [o, c] = tables(parse(source));
    expectAt(source, o!.span.name, "orders");
    expectAt(source, o!.alias.span, "o");
    expectAt(source, c!.span.name, "customers");
  });
});

describe("SQLite reference spans", () => {
  const parse = (source: string) => sqlite.parse(source)[0] as Node;

  it("locates a schema-qualified, quoted table's name and its aliases", () => {
    const source = "SELECT * FROM main.\"Users\" AS u, orders o, items 'i'";
    const [users, orders, items] = tables(parse(source));
    expectAt(source, users!.name.span, 'main."Users"');
    expectAt(source, users!.alias.span, "u");
    expectAt(source, orders!.alias.span, "o");
    expectAt(source, items!.alias.span, "'i'");
    expect(items!.name.span).toBeDefined();
  });

  it("tells a self-join's two items apart, and locates a subquery's alias", () => {
    const source = "SELECT * FROM employees e JOIN employees m ON e.mid = m.id, (SELECT 1) s";
    const stmt = parse(source);
    const [e, m] = tables(stmt);
    expectAt(source, e!.name.span, "employees", 0);
    expectAt(source, m!.name.span, "employees", 1);
    expectAt(source, m!.alias.span, "m");
    const [sub] = all(stmt, (node) => node.kind === "subquery");
    expectAt(source, sub!.alias.span, "s");
  });

  it("locates a CTE's name", () => {
    const source = "WITH recent(id) AS (SELECT 1) SELECT * FROM recent";
    const [cte] = parse(source).query.with.ctes as Node[];
    expectAt(source, cte!.name.span, "recent");
  });

  it("locates INSERT's and REPLACE's target, alias and columns", () => {
    const source = 'INSERT INTO main.t AS x (a, "b") VALUES (1, 2)';
    const stmt = parse(source);
    expectAt(source, stmt.table.span, "main.t");
    expectAt(source, stmt.alias.span, "x");
    expect(stmt.columns.map((column: Node) => bounds(column.span))).toEqual([at(source, "a"), at(source, '"b"')]);
    const replace = "REPLACE INTO t (a) VALUES (1)";
    expectAt(replace, parse(replace).table.span, "t");
  });

  it("locates UPDATE … FROM's and DELETE's target and alias", () => {
    const update = "UPDATE OR IGNORE t AS x SET a = u.a FROM u WHERE x.id = u.id";
    const stmt = parse(update);
    expectAt(update, stmt.table.span, "t");
    expectAt(update, stmt.alias.span, "x");
    const del = "DELETE FROM t AS x INDEXED BY i WHERE x.a = 1";
    const stmt2 = parse(del);
    expectAt(del, stmt2.table.span, "t");
    expectAt(del, stmt2.alias.span, "x");
  });

  it("gives a SET list's columns no spans", () => {
    const stmt = parse("UPDATE t SET (a, b) = (1, 2)");
    expect(stmt.set[0].columns.every((column: Node) => column.span === undefined)).toBe(true);
  });

  it("locates the targets of a trigger body's steps", () => {
    const source =
      "CREATE TRIGGER tr AFTER INSERT ON t BEGIN INSERT INTO log (id) VALUES (1); UPDATE log SET id = 2; DELETE FROM log; END";
    const steps = parse(source).body as Node[];
    expectAt(source, steps[0]!.table.span, "log", 0);
    expectAt(source, steps[0]!.columns[0].span, "id", 0);
    expectAt(source, steps[1]!.table.span, "log", 1);
    expectAt(source, steps[2]!.table.span, "log", 2);
  });
});

describe("SQL Server reference spans", () => {
  const parse = (source: string) => sqlserver.parse(source)[0] as Node;

  it("locates a schema-qualified, quoted table's name and its aliases", () => {
    const source = "SELECT * FROM [dbo].[Users] AS u JOIN orders o ON o.uid = u.id";
    const [users, orders] = tables(parse(source));
    expectAt(source, users!.span.name, "[dbo].[Users]");
    expectAt(source, users!.alias.span, "u");
    expectAt(source, orders!.span.name, "orders");
    expectAt(source, orders!.alias.span, "o");
  });

  it("locates a derived table's alias and a CTE's name", () => {
    const source = "WITH recent AS (SELECT 1 AS id) SELECT * FROM recent r, (SELECT 2 AS x) d";
    const stmt = parse(source);
    expectAt(source, stmt.with[0].span.name, "recent");
    const [derived] = all(stmt, (node) => node.kind === "derived");
    expectAt(source, derived!.alias.span, "d");
  });

  it("locates UPDATE … FROM's target and aliased FROM item", () => {
    const source = "UPDATE u SET name = 'x' FROM dbo.users AS u WHERE u.id = 1";
    const stmt = parse(source);
    expectAt(source, stmt.target.span.name, "u", 0);
    expectAt(source, stmt.from[0].span.name, "dbo.users");
    expectAt(source, stmt.from[0].alias.span, "u", 1);
  });

  it("locates DELETE's targets", () => {
    const source = "DELETE FROM t WHERE a = 1";
    expectAt(source, parse(source).target.span.name, "t", 0);
    const joined = "DELETE t FROM t JOIN u ON t.id = u.id";
    const stmt = parse(joined);
    expectAt(joined, stmt.target.span.name, "t", 0);
    expectAt(joined, stmt.from[0].left.span.name, "t", 1);
  });

  it("locates MERGE's target and its alias", () => {
    const source = "MERGE INTO dbo.t AS tgt USING s ON tgt.id = s.id WHEN MATCHED THEN DELETE;";
    const stmt = parse(source);
    expectAt(source, stmt.target.span.name, "dbo.t");
    expectAt(source, stmt.alias.span, "tgt");
  });

  it("locates INSERT's target and columns", () => {
    const source = "WITH c AS (SELECT 1 AS a) INSERT INTO [dbo].[T] ([a], t.b) SELECT a, a FROM c";
    const stmt = parse(source);
    expectAt(source, stmt.target.span.name, "[dbo].[T]");
    expect(stmt.span.columns.map(bounds)).toEqual([at(source, "[a]"), at(source, "t.b")]);
  });

  it("gives a table variable target columns but no name sub-span", () => {
    const source = "INSERT INTO @v (a) VALUES (1)";
    const stmt = parse(source);
    expect(stmt.target.kind).toBe("variable");
    expect(stmt.target.span.name).toBeUndefined();
    expect(stmt.span.columns.map(bounds)).toEqual([at(source, "a")]);
  });
});
