import { stripSpans } from "@parser-kit/core";
import { describe, expect, it } from "vitest";
import { dbml } from "../src/index";
import { type DbmlModel, resolve } from "../src/resolve/index";
import { at, span } from "./helpers";

// `resolve()` on single documents: the model it builds and the errors it
// reports. `resolve.differential.test.ts` holds both to `@dbml/core`; this
// file pins the shape and the messages.

const resolved = (text: string) => resolve(dbml.parse(text));

/** Drops every `source` field, and the spans of the AST values the model keeps. */
const withoutSources = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(withoutSources);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => key !== "source")
      .map(([key, entry]) => [key, withoutSources(entry)]),
  );
};

/** The model of an error-free document, without its sources. */
const model = (text: string): DbmlModel => {
  const result = resolved(text);
  expect(result.errors.map((error) => error.message)).toEqual([]);
  return withoutSources(stripSpans(result.model)) as DbmlModel;
};

/** Each error's message and start. */
const errors = (text: string) => resolved(text).errors.map(({ msg, start }) => ({ msg, start }));

const tables = (doc: DbmlModel) => doc.schemas.flatMap((schema) => schema.tables);
const table = (doc: DbmlModel, name: string) => tables(doc).find((entry) => entry.name === name)!;

describe("resolve: the model", () => {
  it("files tables and enums by schema, defaulting to public, in order of first appearance", () => {
    const doc = model("Table s.a {\n  id int\n}\nenum e {\n  x\n}\nTable b {\n  id int\n}\nenum s.f {\n  y\n}\n");
    expect(
      doc.schemas.map((schema) => [schema.name, schema.tables.map((t) => t.name), schema.enums.map((e) => e.name)]),
    ).toEqual([
      ["s", ["a"], ["f"]],
      ["public", ["b"], ["e"]],
    ]);
  });

  it("is empty for an empty document", () => {
    expect(model("")).toEqual({
      frontMatter: null,
      project: null,
      schemas: [],
      refs: [],
      tableGroups: [],
      stickyNotes: [],
    });
  });

  it("keeps front matter as @dbml/core does: each key's last value, null with no entries", () => {
    expect(model("---\ntitle: 'Shop'\nowner: a\nowner: b\n---\nTable t {\n  id int\n}").frontMatter).toEqual({
      title: "Shop",
      owner: "b",
    });
    expect(model("---\n# no entries\n---\nTable t {\n  id int\n}").frontMatter).toBeNull();
    expect(model("Table t {\n  id int\n}").frontMatter).toBeNull();
  });

  it("builds a table: columns, settings, indexes, checks, note and custom properties", () => {
    const doc = model(`enum status as St {
  active
}

Table users as U [headercolor: #abc, Owner: 'team'] {
  id int [pk, increment]
  email "varchar"(255) [unique, not null, note: 'login', check: \`email <> ''\`]
  state St [default: St.active, PII: true]
  tags text[][3]
  indexes {
    (email, \`lower(email)\`) [unique, name: 'by_email', type: btree, note: 'n']
  }
  checks {
    \`id > 0\` [name: 'positive']
  }
  Note: 'All users'
}
`);
    const users = table(doc, "users");
    expect(users).toMatchObject({
      schema: "public",
      name: "users",
      alias: "U",
      note: "All users",
      headerColor: "#abc",
      properties: [{ name: "owner", value: { kind: "string", value: "team" } }],
      checks: [{ name: "positive", expression: "id > 0" }],
      records: null,
    });
    expect(users.columns.map((column) => column.name)).toEqual(["id", "email", "state", "tags"]);
    expect(users.columns[0]).toEqual({
      name: "id",
      type: { schema: null, name: "int", args: null, arraySizes: [], enum: null },
      pk: true,
      unique: false,
      notNull: null,
      increment: true,
      default: null,
      note: null,
      checks: [],
      properties: [],
      partial: null,
    });
    expect(users.columns[1]).toMatchObject({
      type: { name: "varchar", args: ["255"] },
      unique: true,
      notNull: true,
      note: "login",
      checks: [{ expression: "email <> ''" }],
    });
    expect(users.columns[2]).toMatchObject({
      type: { schema: null, name: "St", enum: { schema: "public", name: "status" } },
      default: { kind: "enumConstant" },
      properties: [{ name: "pii", value: { kind: "boolean", value: true } }],
    });
    expect(users.columns[3]!.type).toEqual({
      schema: null,
      name: "text",
      args: null,
      arraySizes: [null, 3],
      enum: null,
    });
    expect(users.indexes).toEqual([
      {
        columns: [
          { kind: "column", value: "email", order: null },
          { kind: "expression", value: "lower(email)", order: null },
        ],
        name: "by_email",
        type: "btree",
        unique: true,
        pk: false,
        note: "n",
      },
    ]);
  });

  it("gives every entity its source span, with no path for a single document", () => {
    const { model: doc } = resolved("Table t {\n  id int [ref: > u.id]\n}\n\nTable u {\n  id int\n}\n");
    const t = doc.schemas[0]!.tables[0]!;
    expect(t.source).toEqual({ path: null, span: span(1, 0, 3, 1) });
    expect(t.columns[0]!.source).toEqual({ path: null, span: span(2, 2, 2, 22) });
    expect(doc.refs[0]!.source).toEqual({ path: null, span: span(2, 10, 2, 21) });
  });

  it("shares no object with the tree: values and spans are copies", () => {
    const ast = dbml.parse("Table t [owner: 'x'] {\n  id int [default: 1]\n}\nrecords t(id) {\n  1\n}\n");
    const [element] = ast.elements;
    if (element?.type !== "table") throw new Error("expected a table");
    const column = element.items[0];
    if (column?.type !== "column") throw new Error("expected a column");
    const t = resolve(ast).model.schemas[0]!.tables[0]!;
    expect(t.source.span).toEqual(element.span);
    expect(t.source.span).not.toBe(element.span);
    expect(t.columns[0]!.default).toEqual(column.settings[0]!.kind === "default" && column.settings[0].value);
    expect(t.columns[0]!.default).not.toBe(column.settings[0]!.kind === "default" && column.settings[0].value);
    expect(t.properties[0]!.value).not.toBe(element.settings[0]!.kind === "property" && element.settings[0].value);
    const records = ast.elements[1];
    expect(t.records!.rows[0]!.fields[0]).not.toBe(records?.type === "records" && records.rows[0]!.fields[0]);
  });

  it("is plain data: it survives a JSON round trip", () => {
    const { model: doc } = resolved(
      "Project p {\n  database_type: 'PostgreSQL'\n}\nTable t {\n  id int [pk, default: 1.50]\n}\nrecords t(id) {\n  1\n}\n",
    );
    expect(JSON.parse(JSON.stringify(doc))).toEqual(doc);
  });

  it("merges partials: the table's own columns win, then the last injected partial", () => {
    const doc = model(`TablePartial a [note: 'from a', headercolor: #111] {
  x int [note: 'a.x']
  y int [note: 'a.y']
  indexes {
    x
  }
  checks {
    \`x > 0\` [name: 'cx']
  }
}

TablePartial b [headercolor: #222] {
  y int [note: 'b.y']
  z int
  indexes {
    (y, z) [unique]
  }
}

Table t {
  id int
  ~a
  mid int
  ~b
  x varchar [note: 'own x']
  indexes {
    id
  }
}
`);
    const t = table(doc, "t");
    expect(t.columns.map((column) => [column.name, column.partial, column.note])).toEqual([
      ["id", null, null],
      ["mid", null, null],
      ["y", "b", "b.y"],
      ["z", "b", null],
      ["x", null, "own x"],
    ]);
    expect(t.indexes.map((index) => index.columns.map((column) => column.value))).toEqual([["y", "z"], ["x"], ["id"]]);
    expect(t.checks).toEqual([{ name: "t.cx", expression: "x > 0" }]);
    expect([t.note, t.headerColor]).toEqual(["from a", "#222"]);
  });

  it("turns several pk columns into a primary key index and clears their flags", () => {
    const t = table(model("Table t {\n  a int [pk]\n  b int [pk]\n  c int\n}\n"), "t");
    expect(t.columns.map((column) => column.pk)).toEqual([false, false, false]);
    expect(t.indexes).toEqual([
      {
        columns: [
          { kind: "column", value: "a", order: null },
          { kind: "column", value: "b", order: null },
        ],
        name: null,
        type: null,
        unique: false,
        pk: true,
        note: null,
      },
    ]);
  });

  it("builds a primary key index per body: each partial's own pk columns, then the table's", () => {
    const doc = model(
      "TablePartial p {\n  a int [pk]\n  b int [pk]\n  indexes {\n    a\n  }\n}\nTablePartial q {\n  c int [pk]\n}\nTable t {\n  a int\n  x int [pk]\n  ~p\n  ~q\n  indexes {\n    x\n  }\n}\n",
    );
    const t = table(doc, "t");
    // `a` is the table's own (not pk); the partial's shadowed `a` still makes p's index with `b`.
    expect(t.columns.map((column) => [column.name, column.pk])).toEqual([
      ["a", false],
      ["x", true],
      ["b", false],
      ["c", true],
    ]);
    expect(t.indexes.map((index) => [index.columns.map((column) => column.value).join(), index.pk])).toEqual([
      ["a", false],
      ["a,b", true],
      ["x", false],
    ]);
  });

  it("links a column type to its enum, by name, schema or alias", () => {
    const doc = model(
      "enum e {\n  x\n}\nenum s.f as F {\n  y\n}\nTable t {\n  a e\n  b s.f\n  c F[]\n  d public.e(1)\n  g f\n  h text\n}\n",
    );
    expect(table(doc, "t").columns.map((column) => column.type.enum)).toEqual([
      { schema: "public", name: "e" },
      { schema: "s", name: "f" },
      { schema: "s", name: "f" },
      { schema: "public", name: "e" },
      null,
      null,
    ]);
  });

  it("resolves refs, aliases included, with each side's cardinality and the foreign key side", () => {
    const doc = model(`Table users as U {
  id int
}

Table posts {
  id int
  author int [ref: > U.id]
  editor int [ref: - users.id]
}

Ref fk: posts.id < s.likes.post_id [delete: cascade, update: no action, color: #fff, Team: 'x']
Ref: posts.id <> U.id
Ref: posts.(id, author) ?- users.(id, id)

Table s.likes {
  post_id int
}
`);
    expect(doc.refs).toEqual([
      {
        name: null,
        endpoints: [
          { schema: "public", table: "posts", columns: ["author"], relation: "*" },
          { schema: "public", table: "users", columns: ["id"], relation: "1" },
        ],
        foreignKey: 0,
        inline: true,
        onDelete: null,
        onUpdate: null,
        color: null,
        inactive: false,
        note: null,
        properties: [],
      },
      expect.objectContaining({
        endpoints: [
          { schema: "public", table: "posts", columns: ["editor"], relation: "1" },
          { schema: "public", table: "users", columns: ["id"], relation: "1" },
        ],
        foreignKey: 0,
        inline: true,
      }),
      {
        name: "fk",
        endpoints: [
          { schema: "public", table: "posts", columns: ["id"], relation: "1" },
          { schema: "s", table: "likes", columns: ["post_id"], relation: "*" },
        ],
        foreignKey: 1,
        inline: false,
        onDelete: "cascade",
        onUpdate: "no action",
        color: "#fff",
        inactive: false,
        note: null,
        properties: [{ name: "team", value: { kind: "string", value: "x" } }],
      },
      expect.objectContaining({ foreignKey: null }),
      expect.objectContaining({
        endpoints: [
          { schema: "public", table: "posts", columns: ["id", "author"], relation: "0..1" },
          { schema: "public", table: "users", columns: ["id", "id"], relation: "1" },
        ],
        foreignKey: 1,
      }),
    ]);
  });

  it("makes a partial column's inline ref once per table that injects it, unless the table shadows the column", () => {
    const doc = model(
      "TablePartial owned {\n  owner int [ref: > users.id]\n}\nTable users {\n  id int\n}\nTable a {\n  ~owned\n}\nTable b {\n  ~owned\n}\nTable c {\n  owner int\n  ~owned\n}\n",
    );
    expect(doc.refs.map((ref) => ref.endpoints.map((end) => `${end.table}.${end.columns}`))).toEqual([
      ["a.owner", "users.id"],
      ["b.owner", "users.id"],
    ]);
  });

  it("reaches an alias through the public schema, except from a table group", () => {
    const text =
      "enum e as E {\n  a\n}\nTable s.users as U {\n  id int\n}\nTable p {\n  uid int [ref: > public.U.id]\n  k public.E [default: public.E.a]\n}\nrecords public.U(id) {\n  1\n}\n";
    const doc = model(text);
    expect(doc.refs[0]!.endpoints[1]).toMatchObject({ schema: "s", table: "users" });
    expect(table(doc, "p").columns[1]!.type.enum).toEqual({ schema: "public", name: "e" });
    expect(table(doc, "users").records?.columns).toEqual(["id"]);
    expect(errors(`${text}TableGroup g {\n  public.U\n}\n`)).toEqual([
      { msg: 'Table "U" does not exist', start: at(15, 2) },
    ]);
  });

  it("lists the refs partials inject last, and drops one that repeats another ref's endpoints", () => {
    const doc = model(
      "TablePartial p {\n  a int [ref: > u.id]\n  b int [ref: > u.id]\n}\nTable u {\n  id int\n}\nTable t {\n  ~p\n}\nRef named: t.a > u.id\n",
    );
    expect(doc.refs.map((ref) => [ref.name, ref.inline, ref.endpoints[0].columns[0]])).toEqual([
      ["named", false, "a"],
      [null, true, "b"],
    ]);
  });

  it("attaches records to their table, from its body or the top level, through an alias", () => {
    const doc = model(
      "Table t {\n  a int\n  b int\n  records {\n    1, 2\n  }\n}\nTable u as U {\n  a int\n  b int\n}\nrecords U(b) {\n  3\n  ,\n}\n",
    );
    expect(table(doc, "t").records).toEqual({
      columns: ["a", "b"],
      rows: [
        {
          fields: [
            { kind: "number", value: 1 },
            { kind: "number", value: 2 },
          ],
        },
      ],
    });
    expect(table(doc, "u").records?.columns).toEqual(["b"]);
  });

  it("resolves table groups, sticky notes and the project", () => {
    const doc = model(`Project shop {
  database_type: 'PostgreSQL'
  owner: 'me'
  Note: 'The shop'
}

Table s.t as T {
  id int
}

TableGroup g [color: #123, note: 'setting note', Tier: 1] {
  T
  Note: 'item note'
}

Note s.todo [color: none] {
  'later'
}
`);
    expect(doc.project).toEqual({
      name: "shop",
      databaseType: "PostgreSQL",
      note: "The shop",
      properties: [
        { name: "database_type", value: "PostgreSQL" },
        { name: "owner", value: "me" },
      ],
    });
    expect(doc.tableGroups).toEqual([
      {
        name: "g",
        note: "item note",
        color: "#123",
        properties: [{ name: "tier", value: { kind: "number", value: 1 } }],
        tables: [{ schema: "s", name: "t" }],
      },
    ]);
    expect(doc.stickyNotes).toEqual([{ name: "todo", content: "later", color: "none" }]);
  });
});

describe("resolve: names", () => {
  it.each([
    [
      "a table defined twice",
      "Table t {\n  id int\n}\nTable t {\n  id int\n}\n",
      'Table "t" is defined twice',
      at(4, 6),
    ],
    [
      "a table defined twice, once with public",
      "Table public.t {\n  id int\n}\nTable t {\n  id int\n}\n",
      'Table "t" is defined twice',
      at(4, 6),
    ],
    [
      "a table defined twice in a schema",
      "Table s.t {\n  id int\n}\nTable s.t {\n  id int\n}\n",
      'Table "s.t" is defined twice',
      at(4, 6),
    ],
    [
      "a table named like an alias",
      "Table a as b {\n  id int\n}\nTable b {\n  id int\n}\n",
      'Table "b" is defined twice',
      at(4, 6),
    ],
    [
      "an alias used twice",
      "Table a as X {\n  id int\n}\nTable b as X {\n  id int\n}\n",
      'Table alias "X" is already a name in use',
      at(4, 11),
    ],
    ["an enum defined twice", "enum e {\n  a\n}\nenum e {\n  b\n}\n", 'Enum "e" is defined twice', at(4, 5)],
    [
      "an enum alias used twice",
      "enum e as X {\n  a\n}\nenum f as X {\n  b\n}\n",
      'Enum alias "X" is already a name in use',
      at(4, 10),
    ],
    [
      "an enum value defined twice",
      "enum s.e {\n  a\n  a\n}\n",
      'Enum value "a" is defined twice in enum "s.e"',
      at(3, 2),
    ],
    [
      "a column defined twice",
      "Table t {\n  id int\n  id int\n}\n",
      'Column "id" is defined twice in table "t"',
      at(3, 2),
    ],
    [
      "a partial column defined twice",
      "TablePartial p {\n  a int\n  a int\n}\n",
      'Column "a" is defined twice in table partial "p"',
      at(3, 2),
    ],
    [
      "a partial defined twice",
      "TablePartial p {\n  a int\n}\nTablePartial p {\n  b int\n}\n",
      'TablePartial "p" is defined twice',
      at(4, 13),
    ],
    [
      "a group defined twice",
      "Table a {\n  id int\n}\nTable b {\n  id int\n}\nTableGroup g {\n  a\n}\nTableGroup g {\n  b\n}\n",
      'TableGroup "g" is defined twice',
      at(10, 11),
    ],
    [
      "a sticky note defined twice, in another schema",
      "Note s.n {\n  'a'\n}\nNote n {\n  'b'\n}\n",
      'Note "n" is defined twice',
      at(4, 5),
    ],
    ["a second project", "Project a {\n}\nProject b {\n}\n", "A document can have only one Project", at(3, 8)],
  ])("reports %s", (_, text, msg, start) => {
    expect(errors(text)).toEqual([{ msg, start }]);
  });

  it("lets an alias repeat its own name", () => {
    expect(
      errors("Table a as a {\n  id int\n}\nTable b {\n  id int [ref: > a.id]\n}\nenum e as e {\n  x\n}\n"),
    ).toEqual([]);
  });

  it("keeps names case-sensitive and per schema", () => {
    expect(errors("Table T {\n  id int\n}\nTable t {\n  id int\n}\nTable s.t {\n  id int\n}\n")).toEqual([]);
    expect(errors("Table s.x {\n  a int\n}\nTable t as x {\n  a int\n}\nenum t {\n  a\n}\n")).toEqual([]);
  });

  it("leaves the second of two tables out of the model", () => {
    const { model: doc } = resolved("Table t {\n  a int\n}\nTable t {\n  b int\n}\n");
    expect(doc.schemas[0]!.tables.map((t) => t.columns.map((column) => column.name))).toEqual([["a"]]);
  });
});

describe("resolve: references", () => {
  it.each([
    ["a ref to an unknown table", "Table t {\n  id int\n}\nRef: t.id > u.id\n", 'Table "u" does not exist', at(4, 12)],
    [
      "a ref to an unknown schema",
      "Table t {\n  id int\n}\nRef: t.id > s.u.id\n",
      'Table "s.u" does not exist',
      at(4, 12),
    ],
    [
      "a ref to an unknown column",
      "Table t {\n  id int\n}\nRef: t.id > t.(x, id)\n",
      'Column "x" does not exist in table "t"',
      at(4, 15),
    ],
    [
      "an alias written with a schema",
      "Table s.t as T {\n  a int\n}\nTable u {\n  a int\n}\nRef: u.a > s.T.a\n",
      'Table "s.T" does not exist',
      at(7, 11),
    ],
    [
      "an inline ref to an unknown table",
      "Table t {\n  id int [ref: > u.id]\n}\n",
      'Table "u" does not exist',
      at(2, 17),
    ],
    [
      "an inline ref in an unused partial",
      "TablePartial p {\n  a int [ref: > u.id]\n}\n",
      'Table "u" does not exist',
      at(2, 16),
    ],
    [
      "an index on an unknown column",
      "Table t {\n  a int\n  indexes {\n    (a, b)\n  }\n}\n",
      'Column "b" does not exist in table "t"',
      at(4, 8),
    ],
    [
      "a partial index on a column only the table has",
      "TablePartial p {\n  a int\n  indexes {\n    b\n  }\n}\nTable t {\n  b int\n  ~p\n}\n",
      'Column "b" does not exist in table partial "p"',
      at(4, 4),
    ],
    ["an unknown partial", "Table t {\n  id int\n  ~p\n}\n", 'TablePartial "p" does not exist', at(3, 3)],
    [
      "an unknown group member",
      "Table t {\n  id int\n}\nTableGroup g {\n  t\n  u\n}\n",
      'Table "u" does not exist',
      at(6, 2),
    ],
    ["records for an unknown table", "records t(a) {\n  1\n}\n", 'Table "t" does not exist', at(1, 8)],
    [
      "records for an unknown column",
      "Table t {\n  a int\n  records (a, b) {\n    1, 2\n  }\n}\n",
      'Column "b" does not exist in table "t"',
      at(3, 14),
    ],
    [
      "a default naming an unknown enum",
      "Table t {\n  a int [default: s.e.x]\n}\n",
      'Enum "s.e" does not exist',
      at(2, 20),
    ],
    [
      "a default naming an unknown enum value",
      "enum e as E {\n  x\n}\nTable t {\n  a e [default: E.y]\n}\n",
      'Enum "e" has no value "y"',
      at(5, 18),
    ],
  ])("reports %s", (_, text, msg, start) => {
    expect(errors(text)).toEqual([{ msg, start }]);
  });

  it("doesn't check a partial's enum defaults, as @dbml/core doesn't", () => {
    expect(
      errors(
        "enum e {\n  y\n}\nTablePartial p {\n  a int [default: e.x]\n  b int [default: f.x]\n}\nTable t {\n  ~p\n}\n",
      ),
    ).toEqual([]);
  });

  it("finds a partial's columns in the table that injects it", () => {
    expect(
      errors(
        "TablePartial p {\n  x int\n}\nTable t {\n  a int\n  ~p\n  indexes {\n    x\n  }\n}\nRef: t.x > t.a\nrecords t(x) {\n  1\n}\n",
      ),
    ).toEqual([]);
  });

  it("leaves a ref with an unknown endpoint out of the model and resolves the rest", () => {
    const { model: doc, errors: found } = resolved("Table t {\n  a int\n  b int\n}\nRef: t.a > t.x\nRef: t.a > t.b\n");
    expect(found).toHaveLength(1);
    expect(doc.refs.map((ref) => ref.endpoints.map((end) => end.columns[0]))).toEqual([["a", "b"]]);
  });
});

describe("resolve: refs", () => {
  it.each([
    [
      "endpoints with different numbers of columns",
      "Table a {\n  x int\n  y int\n}\nRef: a.(x, y) > a.x\n",
      "The two endpoints of a ref have different numbers of columns",
      at(5, 0),
    ],
    [
      "a ref from a column to itself",
      "Table a {\n  x int\n}\nRef: a.x > a.x\n",
      "The two endpoints of a ref are the same",
      at(4, 0),
    ],
    [
      "a ref to itself through an alias",
      "Table a as A {\n  x int\n}\nRef: a.x - A.x\n",
      "The two endpoints of a ref are the same",
      at(4, 0),
    ],
    [
      "an inline ref to its own column",
      "Table a {\n  x int [ref: > a.x]\n}\n",
      "The two endpoints of a ref are the same",
      at(2, 9),
    ],
    [
      "two refs between the same endpoints, either way round",
      "Table a {\n  x int\n}\nTable b {\n  y int\n}\nRef: a.x > b.y\nRef: b.y - a.x\n",
      "Another ref already connects these endpoints",
      at(8, 0),
    ],
    [
      "an inline ref and a ref between the same endpoints",
      "Table a {\n  x int [ref: > b.y]\n}\nTable b {\n  y int\n}\nRef: a.x > b.y\n",
      "Another ref already connects these endpoints",
      at(7, 0),
    ],
    [
      "composite refs over the same columns in another order",
      "Table a {\n  x int\n  y int\n}\nTable b {\n  x int\n  y int\n}\nRef: a.(x, y) > b.(x, y)\nRef: a.(y, x) > b.(y, x)\n",
      "Another ref already connects these endpoints",
      at(10, 0),
    ],
  ])("reports %s", (_, text, msg, start) => {
    expect(errors(text)).toEqual([{ msg, start }]);
  });
});

describe("resolve: settings, notes and empty elements", () => {
  it.each([
    ["a repeated column setting", "Table t {\n  a int [pk, unique, pk]\n}\n", '"pk" is set more than once', at(2, 21)],
    [
      "pk and primary key together",
      "Table t {\n  a int [pk, primary key]\n}\n",
      '"primary key" is set more than once',
      at(2, 13),
    ],
    [
      "null with not null",
      "Table t {\n  a int [not null, null]\n}\n",
      '"null" and "not null" can\'t both be set',
      at(2, 19),
    ],
    [
      "a custom property repeated in another case",
      "Table t [owner: 'a', Owner: 'b'] {\n  a int\n}\n",
      '"owner" is set more than once',
      at(1, 21),
    ],
    [
      "a repeated ref action, in any case",
      "Table a {\n  x int\n}\nTable b {\n  y int\n}\nRef: a.x > b.y [delete: cascade, DELETE: restrict]\n",
      '"delete" is set more than once',
      at(7, 33),
    ],
    [
      "a repeated records setting",
      "Table t {\n  a int\n}\nrecords t(a) [example, example] {\n  1\n}\n",
      '"example" is set more than once',
      at(4, 23),
    ],
    [
      "a repeated index setting",
      "Table t {\n  a int\n  indexes {\n    a [unique, unique]\n  }\n}\n",
      '"unique" is set more than once',
      at(4, 15),
    ],
    [
      "a repeated enum value setting",
      "enum e {\n  a [note: 'x', note: 'y']\n}\n",
      '"note" is set more than once',
      at(2, 16),
    ],
    [
      "a header colour that isn't 3 or 6 hex digits",
      "Table t [headercolor: #12] {\n  a int\n}\n",
      '"headercolor" must be a color, # and 3 or 6 hex digits, not "#12"',
      at(1, 22),
    ],
    [
      "a custom property colour that isn't 3 or 6 hex digits",
      "Table t {\n  a int [accent: #3a5x]\n}\n",
      '"accent" must be a color, # and 3 or 6 hex digits, not "#3a5x"',
      at(2, 17),
    ],
    [
      "a descending column in a primary key index",
      "Table t {\n  a int\n  b int\n  indexes {\n    (a [desc], b) [pk]\n  }\n}\n",
      "A primary key index can't sort a column in descending order",
      at(5, 5),
    ],
    [
      "a repeated index column",
      "Table t {\n  a int\n  indexes {\n    (a, a)\n  }\n}\n",
      'Column "a" appears twice in this index',
      at(4, 8),
    ],
    [
      "a repeated note item",
      "Table t {\n  a int\n  Note: 'x'\n  Note: 'y'\n}\n",
      'Table "t" has more than one note',
      at(4, 2),
    ],
    ["a table with no columns", "Table t {\n  Note: 'x'\n}\n", 'Table "t" has no columns', at(1, 6)],
    [
      "a table whose partial has no columns",
      "TablePartial p {\n  Note: 'x'\n}\nTable t {\n  ~p\n}\n",
      'Table "t" has no columns',
      at(4, 6),
    ],
    ["an enum with no values", "enum e {\n}\n", 'Enum "e" has no values', at(1, 5)],
    [
      "a partial injected twice",
      "TablePartial p {\n  a int\n}\nTable t {\n  ~p\n  ~p\n}\n",
      'TablePartial "p" is injected twice',
      at(6, 3),
    ],
    [
      "a table in two groups",
      "Table t as T {\n  a int\n}\nTableGroup g {\n  t\n}\nTableGroup h {\n  T\n}\n",
      'Table "t" is already in table group "g"',
      at(8, 2),
    ],
    [
      "two records blocks for a table",
      "Table t {\n  a int\n  records {\n    1\n  }\n}\nrecords t(a) {\n  2\n}\n",
      'Table "t" has more than one records block',
      at(7, 8),
    ],
    [
      "a column listed twice in a top-level records block",
      "Table t {\n  a int\n}\nrecords t(a, a) {\n  1, 1\n}\n",
      'Column "a" is listed twice in this records block',
      at(4, 13),
    ],
  ])("reports %s", (_, text, msg, start) => {
    expect(errors(text)).toEqual([{ msg, start }]);
  });

  it("allows what @dbml/core allows: repeated refs and checks, a note item with a note setting, none on a sticky note", () => {
    expect(
      errors(
        "Table u {\n  id int\n  v int\n}\nTable t [note: 'x'] {\n  a int [ref: > u.id, ref: > u.v, check: `a > 0`, check: `a < 9`]\n  Note: 'y'\n}\nNote n [color: none] {\n  'z'\n}\nProject p {\n  Note: 'a'\n  Note: 'b'\n}\n",
      ),
    ).toEqual([]);
  });

  it("allows repeated dep: settings on a table and a column, as @dbml/core does", () => {
    expect(
      errors("Table s {\n  id int\n}\nTable t [dep: <- s, dep: <- s.id] {\n  a int [dep: <- s.id, dep: <- s]\n}\n"),
    ).toEqual([]);
  });

  it("reports a column's repeated setting once, whether its partial is injected or not", () => {
    expect(errors("TablePartial p {\n  a int [pk, pk]\n}\nTable t {\n  ~p\n}\nTable u {\n  ~p\n}\n")).toEqual([
      { msg: '"pk" is set more than once', start: at(2, 13) },
    ]);
  });
});

describe("resolve: errors", () => {
  it("lists errors in source order, and keeps resolving after each", () => {
    expect(
      errors("Table t {\n  a int [ref: > x.id]\n  a int\n}\nRef: t.a > y.id\nenum e {\n}\nTable t {\n  b int\n}\n"),
    ).toEqual([
      { msg: 'Table "x" does not exist', start: at(2, 16) },
      { msg: 'Column "a" is defined twice in table "t"', start: at(3, 2) },
      { msg: 'Table "y" does not exist', start: at(5, 11) },
      { msg: 'Enum "e" has no values', start: at(6, 5) },
      { msg: 'Table "t" is defined twice', start: at(8, 6) },
    ]);
  });

  it("runs on the tree diagnose() recovers, so an editor can show both kinds of error", () => {
    const { ast, errors: syntax } = dbml.diagnose("Table t {\n  id int [pk,]\n}\nRef: t.id > u.id\n");
    expect(syntax).toHaveLength(1);
    expect(resolve(ast).errors.map((error) => error.msg)).toEqual(['Table "u" does not exist']);
  });
});
