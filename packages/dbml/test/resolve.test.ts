import { stripSpans } from "@parser-kit/core";
import { describe, expect, it } from "vitest";
import { dbml } from "../src/index";
import { type DbmlModel, resolve } from "../src/resolve/index";
import { type FileScope, resolveWith } from "../src/resolve/resolve";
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
      deps: [],
      tableGroups: [],
      stickyNotes: [],
      diagramViews: [],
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
        properties: [{ name: "team", value: { kind: "string", value: "x" }, origin: "setting" }],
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
      "Table t {\n  a int\n  b int\n  records {\n    1, 2\n  }\n}\nTable u as U {\n  a int\n  b int\n}\nrecords U(b) {\n  3\n}\n",
    );
    expect(table(doc, "t").records).toEqual({
      columns: ["a", "b"],
      rows: [
        {
          fields: [
            { kind: "number", value: 1 },
            { kind: "number", value: 2 },
          ],
          values: [
            { type: "integer", value: 1 },
            { type: "integer", value: 2 },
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
        properties: [{ name: "tier", value: { kind: "number", value: 1 }, origin: "setting" }],
        tables: [{ schema: "s", name: "t" }],
      },
    ]);
    expect(doc.stickyNotes).toEqual([{ name: "todo", content: "later", color: "none", properties: [] }]);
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
      errors(
        "Table s {\n  id int\n}\nTable u {\n  id int\n}\nTable t [dep: <- s, dep: <- u] {\n  a int [dep: <- s.id, dep: <- u.id]\n}\n",
      ),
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

describe("resolve: Deps", () => {
  it("resolves edges to upstream and downstream, whichever way the arrow points", () => {
    const doc = model(
      "Table raw.orders as O {\n  id int\n}\nTable raw {\n  orders int\n}\nTable facts {\n  id int\n}\nDep: raw.orders -> facts\nDep d [color: #abc, owner: 'x'] {\n  facts.id <- O.id [lag: 2]\n  note: 'derived'\n  kind: incremental view\n}\nDep: raw.orders <- facts.id\n",
    );
    expect(doc.deps).toEqual([
      {
        name: null,
        edges: [
          {
            upstream: { schema: "raw", table: "orders", columns: [] },
            downstream: { schema: "public", table: "facts", columns: [] },
          },
        ],
        inline: false,
        note: null,
        color: null,
        properties: [],
      },
      {
        name: "d",
        edges: [
          {
            upstream: { schema: "raw", table: "orders", columns: ["id"] },
            downstream: { schema: "public", table: "facts", columns: ["id"] },
          },
        ],
        inline: false,
        note: "derived",
        color: "#abc",
        properties: [
          { name: "owner", value: { kind: "string", value: "x" }, origin: "setting" },
          { name: "kind", value: { kind: "identifier", value: { value: "incremental view" } }, origin: "setting" },
          { name: "lag", value: { kind: "number", value: 2 }, origin: "setting" },
        ],
      },
      // `raw.orders` is the table `raw.orders`, not the column `orders` of table `raw`, when both exist.
      expect.objectContaining({
        edges: [
          {
            upstream: { schema: "public", table: "facts", columns: ["id"] },
            downstream: { schema: "raw", table: "orders", columns: [] },
          },
        ],
      }),
    ]);
  });

  it("reads two parts as a table and a column when no such schema-qualified table exists", () => {
    const doc = model("Table raw {\n  orders int\n}\nTable facts {\n  id int\n}\nDep: raw.orders -> facts\n");
    expect(doc.deps[0]!.edges[0]!.upstream).toEqual({ schema: "public", table: "raw", columns: ["orders"] });
  });

  it("makes each inline dep setting its own Dep, the table or column that carries it at its end", () => {
    const doc = model(
      "Table a {\n  id int\n}\nTable b [dep: <- a, dep: -> s.c] {\n  id int [dep: <- a.id]\n}\nTable s.c {\n  id int\n}\n",
    );
    expect(doc.deps.map((dep) => [dep.inline, dep.edges.map((edge) => [edge.upstream, edge.downstream])])).toEqual([
      [
        true,
        [
          [
            { schema: "public", table: "a", columns: [] },
            { schema: "public", table: "b", columns: [] },
          ],
        ],
      ],
      [
        true,
        [
          [
            { schema: "public", table: "b", columns: [] },
            { schema: "s", table: "c", columns: [] },
          ],
        ],
      ],
      [
        true,
        [
          [
            { schema: "public", table: "a", columns: ["id"] },
            { schema: "public", table: "b", columns: ["id"] },
          ],
        ],
      ],
    ]);
  });

  it("leaves a Dep with no edges out, as @dbml/core does", () => {
    expect(model("Dep empty {\n  note: 'nothing yet'\n}\n").deps).toEqual([]);
  });

  it("allows what @dbml/core allows: a table depending on itself, opposite edges, two Deps of one name", () => {
    expect(
      errors(
        "Table a {\n  id int\n}\nTable b {\n  id int\n}\nDep d: a -> a\nDep d: a -> b\nDep: b -> a\nDep: a -> b.id\n",
      ),
    ).toEqual([]);
  });

  it.each([
    ["an unknown table", "Table a {\n  id int\n}\nDep: a -> x\n", 'Table "x" does not exist', at(4, 10)],
    [
      "an unknown column",
      "Table a {\n  id int\n}\nTable b {\n  id int\n}\nDep: a.z -> b\n",
      'Column "z" does not exist in table "a"',
      at(7, 7),
    ],
    [
      "two parts naming neither a table nor a table's column",
      "Table b {\n  id int\n}\nDep: s.a -> b\n",
      'Neither table "s.a" nor table "s" exists',
      at(4, 5),
    ],
    [
      "a column depending on itself",
      "Table a {\n  id int\n}\nDep: a.id -> a.id\n",
      "A column can't depend on itself",
      at(4, 5),
    ],
    [
      "a block with two downstream tables",
      "Table a {\n  id int\n}\nTable b {\n  id int\n}\nTable c {\n  id int\n}\nDep d {\n  a -> b\n  a -> c\n}\n",
      "All edges of a Dep block must have the same downstream table",
      at(10, 0),
    ],
    [
      "a block mixing table and column edges",
      "Table a {\n  id int\n}\nTable b {\n  id int\n}\nDep d {\n  a -> b\n  a.id -> b.id\n}\n",
      "The edges of a Dep block must all link tables or all link columns",
      at(7, 0),
    ],
    [
      "an edge given twice, either way round",
      "Table a {\n  id int\n}\nTable b {\n  id int\n}\nDep: a -> b\nDep: b <- a\n",
      "Another Dep already has this edge",
      at(8, 5),
    ],
    [
      "an edge given inline and in a Dep",
      "Table a {\n  id int\n}\nTable b [dep: <- a] {\n  id int\n}\nDep: a -> b\n",
      "Another Dep already has this edge",
      at(7, 5),
    ],
    [
      "a key given in the header and the body",
      "Table a {\n  id int\n}\nTable b {\n  id int\n}\nDep d [owner: 'x'] {\n  a -> b\n  Owner: 'y'\n}\n",
      '"owner" is set more than once',
      at(9, 2),
    ],
    [
      "a note given twice",
      "Table a {\n  id int\n}\nTable b {\n  id int\n}\nDep d [note: 'x'] {\n  a -> b\n  Note: 'y'\n}\n",
      '"note" is set more than once',
      at(9, 2),
    ],
    [
      "a colour that isn't 3 or 6 hex digits",
      "Table a {\n  id int\n}\nTable b {\n  id int\n}\nDep: a -> b [color: #12]\n",
      '"color" must be a color, # and 3 or 6 hex digits, not "#12"',
      at(7, 20),
    ],
    [
      "a column dep naming only a column",
      "Table s {\n  id int\n}\nTable t {\n  a int [dep: <- s]\n}\n",
      "A column's dep must name a table and a column",
      at(5, 17),
    ],
    [
      "a table dep naming a column",
      "Table s {\n  id int\n}\nTable t [dep: <- s.id] {\n  a int\n}\n",
      'Table "s.id" does not exist',
      at(4, 17),
    ],
  ])("reports %s", (_, text, msg, start) => {
    expect(errors(text)).toEqual([{ msg, start }]);
  });
});

describe("resolve: DiagramViews", () => {
  it("keeps what each view shows: everything, a category's `*`, or resolved names", () => {
    const doc = model(
      "Table s.t as T {\n  id int\n}\nTable u {\n  id int\n}\nTableGroup g {\n  u\n}\nNote n {\n  'x'\n}\nDiagramView all {\n  *\n}\nDiagramView some {\n  Tables {\n    T\n    s.t\n    u\n  }\n  Notes {\n    *\n    n\n  }\n  TableGroups {\n    public.g\n  }\n  Schemas {\n    s\n  }\n}\nDiagramView none {\n  Tables {\n  }\n}\n",
    );
    expect(doc.diagramViews).toEqual([
      { name: "all", all: true, tables: null, stickyNotes: null, tableGroups: null, schemas: null },
      {
        name: "some",
        all: false,
        // `T` and `s.t` are one table, listed once.
        tables: {
          all: false,
          names: [
            { schema: "s", name: "t" },
            { schema: "public", name: "u" },
          ],
        },
        stickyNotes: { all: true, names: [] },
        tableGroups: { all: false, names: ["g"] },
        schemas: { all: false, names: ["s"] },
      },
      { name: "none", all: false, tables: null, stickyNotes: null, tableGroups: null, schemas: null },
    ]);
  });

  it("takes any schema a table, enum or sticky note is in, and public", () => {
    expect(
      errors(
        "enum e.x {\n  a\n}\nNote n.y {\n  'x'\n}\nDiagramView v {\n  Schemas {\n    e\n    n\n    public\n  }\n}\n",
      ),
    ).toEqual([]);
  });

  it.each([
    ["an unknown table", "DiagramView v {\n  Tables {\n    t\n  }\n}\n", 'Table "t" does not exist', at(3, 4)],
    ["an unknown note", "DiagramView v {\n  Notes {\n    n\n  }\n}\n", 'Note "n" does not exist', at(3, 4)],
    [
      "a note written in a schema",
      "Note s.n {\n  'x'\n}\nDiagramView v {\n  Notes {\n    n\n  }\n}\n",
      'Note "n" does not exist',
      at(6, 4),
    ],
    [
      "an unknown table group",
      "DiagramView v {\n  TableGroups {\n    g\n  }\n}\n",
      'TableGroup "g" does not exist',
      at(3, 4),
    ],
    ["an unknown schema", "DiagramView v {\n  Schemas {\n    s\n  }\n}\n", 'Schema "s" does not exist', at(3, 4)],
    [
      "a schema with two parts",
      "Table s.t {\n  id int\n}\nDiagramView v {\n  Schemas {\n    x.s\n  }\n}\n",
      'Schema "x" does not exist',
      at(6, 4),
    ],
    [
      "a table listed twice, in two blocks and two spellings",
      "Table t {\n  id int\n}\nDiagramView v {\n  Tables {\n    t\n  }\n  Tables {\n    public.t\n  }\n}\n",
      `"t" is listed twice in this DiagramView's Tables`,
      at(9, 4),
    ],
    [
      "* listed twice",
      "DiagramView v {\n  Notes {\n    *\n    *\n  }\n}\n",
      `"*" is listed twice in this DiagramView's Notes`,
      at(4, 4),
    ],
    [
      "a view defined twice",
      "DiagramView v {\n  *\n}\nDiagramView v {\n  *\n}\n",
      'DiagramView "v" is defined twice',
      at(4, 12),
    ],
  ])("reports %s", (_, text, msg, start) => {
    expect(errors(text)).toEqual([{ msg, start }]);
  });

  it("allows a table and its alias in one block, and a * with names, as @dbml/core does", () => {
    expect(
      errors(
        "Table t as T {\n  id int\n}\nDiagramView v {\n  Tables {\n    t\n    T\n    *\n  }\n}\nDiagramView V {\n}\n",
      ),
    ).toEqual([]);
  });
});

describe("resolve: Metadata", () => {
  it("sets known fields and merges custom properties, Metadata winning and keeping its key's case", () => {
    const doc = model(
      "Table s.t as T [Owner: 'inline', b: 1, note: 'inline'] {\n  id int [note: 'n']\n}\nMetadata Table T {\n  OWNER: 'meta'\n  note: 'meta note'\n  headercolor: #abc\n  c: 3\n}\nMetadata Table s.t {\n  c: 4\n}\nMetadata Column T.id {\n  note: 'column note'\n  pii: true\n}\n",
    );
    const t = table(doc, "t");
    expect([t.note, t.headerColor, t.columns[0]!.note]).toEqual(["meta note", "#abc", "column note"]);
    expect(t.properties.map(({ name, value, origin }) => [name, value, origin])).toEqual([
      ["OWNER", { kind: "string", value: "meta" }, "metadata"],
      ["b", { kind: "number", value: 1 }, "setting"],
      ["c", { kind: "number", value: 4 }, "metadata"],
    ]);
    expect(t.columns[0]!.properties).toEqual([
      { name: "pii", value: { kind: "boolean", value: true }, origin: "metadata" },
    ]);
  });

  it("applies to table groups, sticky notes, named refs and named Deps", () => {
    const doc = model(
      "Table a {\n  id int\n  x int\n}\nTableGroup g {\n  a\n}\nNote n [color: #111] {\n  'x'\n}\nRef r: a.id > a.x\nDep d: a.id -> a.x\nMetadata TableGroup g {\n  color: #222\n  note: 'group'\n}\nMetadata Note public.n {\n  color: none\n  note: 'a property'\n}\nMetadata Ref r {\n  color: #333\n  note: 'ref'\n}\nMetadata Dep d {\n  color: #444\n  k: 1\n}\n",
    );
    expect([doc.tableGroups[0]!.color, doc.tableGroups[0]!.note]).toEqual(["#222", "group"]);
    expect(doc.stickyNotes[0]).toMatchObject({
      color: "none",
      properties: [{ name: "note", value: { kind: "string", value: "a property" }, origin: "metadata" }],
    });
    expect([doc.refs[0]!.color, doc.refs[0]!.note]).toEqual(["#333", "ref"]);
    expect(doc.deps[0]).toMatchObject({
      color: "#444",
      properties: [{ name: "k", value: { kind: "number", value: 1 }, origin: "metadata" }],
    });
  });

  it("finds a column a partial injects but changes nothing on it, as @dbml/core does", () => {
    const doc = model("TablePartial p {\n  x int [k: 0]\n}\nTable t {\n  ~p\n}\nMetadata Column t.x {\n  k: 1\n}\n");
    expect(table(doc, "t").columns[0]!.properties).toMatchObject([
      { name: "k", value: { value: 0 }, origin: "setting" },
    ]);
  });

  it.each([
    ["an unknown table", "Metadata Table t {\n  k: 1\n}\n", 'Metadata target Table "t" does not exist', at(1, 15)],
    [
      "a table name of three parts",
      "Table s.t {\n  id int\n}\nMetadata Table x.s.t {\n  k: 1\n}\n",
      'Metadata target Table "x.s.t" does not exist',
      at(4, 15),
    ],
    [
      "a column without its table",
      "Table t {\n  id int\n}\nMetadata Column id {\n  k: 1\n}\n",
      'Metadata target Column "id" does not exist',
      at(4, 16),
    ],
    [
      "an unknown column",
      "Table t {\n  id int\n}\nMetadata Column t.x {\n  k: 1\n}\n",
      'Metadata target Column "t.x" does not exist',
      at(4, 16),
    ],
    [
      "a sticky note written in a schema",
      "Note s.n {\n  'x'\n}\nMetadata Note n {\n  k: 1\n}\n",
      'Metadata target Note "n" does not exist',
      at(4, 14),
    ],
    [
      "an unnamed ref",
      "Table a {\n  id int\n  x int\n}\nRef: a.id > a.x\nMetadata Ref r {\n  k: 1\n}\n",
      'Metadata target Ref "r" does not exist',
      at(6, 13),
    ],
    [
      "a Dep name used twice",
      "Table a {\n  id int\n}\nTable b {\n  id int\n}\nDep d: a -> b\nDep d: b -> a\nMetadata Dep d {\n  k: 1\n}\n",
      `Dep "d" is defined more than once, so Metadata can't tell which`,
      at(9, 13),
    ],
    [
      "a key given twice, in any case",
      "Table t {\n  id int\n}\nMetadata Table t {\n  k: 1\n  K: 2\n}\n",
      '"K" is set more than once in this Metadata block',
      at(6, 2),
    ],
    [
      "a colour that isn't 3 or 6 hex digits",
      "Table t {\n  id int\n}\nMetadata Table t {\n  headercolor: #ffff\n}\n",
      '"headercolor" must be a color, # and 3 or 6 hex digits, not "#ffff"',
      at(5, 15),
    ],
  ])("reports %s", (_, text, msg, start) => {
    expect(errors(text)).toEqual([{ msg, start }]);
  });
});

describe("resolve: names that are Object.prototype keys", () => {
  it("treats constructor, __proto__ and toString as ordinary names", () => {
    const text =
      "Table constructor {\n  __proto__ int\n}\nTable toString {\n  id int [ref: > constructor.__proto__]\n}\nTableGroup hasOwnProperty {\n  constructor\n}\nDep valueOf: constructor -> toString\nDiagramView __proto__ {\n  Tables {\n    constructor\n  }\n}\nMetadata Table constructor {\n  __proto__: 1\n  constructor: 2\n}\n";
    const doc = model(text);
    expect(table(doc, "constructor").properties.map((property) => property.name)).toEqual(["__proto__", "constructor"]);
    expect(doc.refs).toHaveLength(1);
    expect(doc.deps[0]!.name).toBe("valueOf");
    expect(doc.diagramViews[0]!.name).toBe("__proto__");
    expect(
      errors("Metadata Table constructor {\n  k: 1\n}\nDiagramView v {\n  Notes {\n    toString\n  }\n}\n"),
    ).toEqual([
      { msg: 'Metadata target Table "constructor" does not exist', start: at(1, 15) },
      { msg: 'Note "toString" does not exist', start: at(6, 4) },
    ]);
  });
});

describe("resolve: what @dbml/core resolves before it compares", () => {
  it.each([
    [
      "a table written with and without public",
      "Table a {\n  id int\n}\nTable b {\n  id int\n}\nDep: a -> b\nDep: public.a -> b\n",
      at(8, 5),
    ],
    [
      "a table written as its alias",
      "Table a as A {\n  id int\n}\nTable b {\n  id int\n}\nDep: A -> b\nDep: a -> b\n",
      at(8, 5),
    ],
    [
      "a column written with and without public, in one block",
      "Table a as A {\n  id int\n}\nTable b {\n  id int\n}\nDep x {\n  a.id -> b.id\n  public.A.id -> b.id\n}\n",
      at(9, 2),
    ],
    [
      "an inline dep and a Dep spelling its table differently",
      "Table a {\n  id int\n}\nTable public.b [dep: <- a] {\n  id int\n}\nDep: public.a -> b\n",
      at(7, 5),
    ],
  ])("keys a Dep edge on the tables it resolves to: %s", (_, text, start) => {
    expect(errors(text)).toEqual([{ msg: "Another Dep already has this edge", start }]);
  });

  it("takes any value in a Dep body's custom key, a colour's digits unchecked, as @dbml/core does", () => {
    const doc = model("Table a {\n  id int\n}\nTable b {\n  id int\n}\nDep d {\n  a -> b\n  k: #zz\n}\n");
    expect(doc.deps[0]!.properties).toMatchObject([{ name: "k", value: { kind: "color", value: "#zz" } }]);
    expect(errors("Table a {\n  id int\n}\nTable b {\n  id int\n}\nDep d {\n  a -> b\n  color: #12\n}\n")).toEqual([
      { msg: '"color" must be a color, # and 3 or 6 hex digits, not "#12"', start: at(9, 9) },
    ]);
  });

  it("finds a sticky note for Metadata by its name as written, schema included", () => {
    const doc = model("Note s.n {\n  'x'\n}\nMetadata Note s.n {\n  k: 1\n}\n");
    expect(doc.stickyNotes[0]!.properties).toMatchObject([{ name: "k", origin: "metadata" }]);
    expect(errors("Note s.n {\n  'x'\n}\nMetadata Note t.n {\n  k: 1\n}\n")).toEqual([
      { msg: 'Metadata target Note "t.n" does not exist', start: at(4, 14) },
    ]);
  });

  it("doesn't count a Dep with no edges as a Metadata target", () => {
    expect(errors("Dep d {\n  note: 'x'\n}\nMetadata Dep d {\n  k: 1\n}\n")).toEqual([
      { msg: 'Metadata target Dep "d" does not exist', start: at(4, 13) },
    ]);
    const doc = model("Table a {\n  id int\n}\nDep d {\n}\nDep d: a -> a\nMetadata Dep d {\n  k: 1\n}\n");
    expect(doc.deps[0]!.properties).toMatchObject([{ name: "k", origin: "metadata" }]);
  });

  it("adds public to a repeated DiagramView name only for tables", () => {
    expect(
      errors(
        "Table t {\n  id int\n}\nTableGroup g {\n  t\n}\nNote n {\n  'x'\n}\nDiagramView v {\n  Notes {\n    n\n    public.n\n  }\n  TableGroups {\n    g\n    public.g\n  }\n}\n",
      ),
    ).toEqual([]);
  });

  it("takes a schema written with public, and names the unknown part", () => {
    expect(errors("Table s.t {\n  id int\n}\nDiagramView v {\n  Schemas {\n    public.s\n  }\n}\n")).toEqual([]);
    expect(errors("Table s.t {\n  id int\n}\nDiagramView v {\n  Schemas {\n    public.x\n  }\n}\n")).toEqual([
      { msg: 'Schema "x" does not exist', start: at(6, 11) },
    ]);
  });
});

describe("resolve: qualified names @dbml/core reads part by part", () => {
  it("looks a DiagramView note or table group up by its last part, whatever its qualifier", () => {
    const doc = model(
      "Table t {\n  id int\n}\nTableGroup g {\n  t\n}\nNote n {\n  'x'\n}\nDiagramView v {\n  Notes {\n    x.n\n    n\n  }\n  TableGroups {\n    y.g\n  }\n}\n",
    );
    expect([doc.diagramViews[0]!.stickyNotes, doc.diagramViews[0]!.tableGroups]).toEqual([
      { all: false, names: ["n"] },
      { all: false, names: ["g"] },
    ]);
  });

  it("checks each part of a DiagramView schema name as a schema", () => {
    expect(
      errors("Table t.b {\n  id int\n}\nTable s.a {\n  id int\n}\nDiagramView v {\n  Schemas {\n    t.s\n  }\n}\n"),
    ).toEqual([]);
    expect(errors("Table s.a {\n  id int\n}\nDiagramView v {\n  Schemas {\n    s.x\n  }\n}\n")).toEqual([
      { msg: 'Schema "x" does not exist', start: at(6, 6) },
    ]);
    expect(errors("Table s.a {\n  id int\n}\nDiagramView v {\n  Schemas {\n    x.y\n  }\n}\n")).toEqual([
      { msg: 'Schema "x" does not exist', start: at(6, 4) },
      { msg: 'Schema "y" does not exist', start: at(6, 6) },
    ]);
  });

  it("finds a named Ref or Dep for Metadata written with public", () => {
    const doc = model(
      "Table a {\n  id int\n  x int\n}\nRef r: a.id > a.x\nDep d: a.id -> a.x\nMetadata Ref public.r {\n  note: 'ref'\n}\nMetadata Dep public.d {\n  note: 'dep'\n}\n",
    );
    expect([doc.refs[0]!.note, doc.deps[0]!.note]).toEqual(["ref", "dep"]);
    expect(errors("Table a {\n  id int\n  x int\n}\nRef r: a.id > a.x\nMetadata Ref x.r {\n  k: 1\n}\n")).toEqual([
      { msg: 'Metadata target Ref "x.r" does not exist', start: at(6, 13) },
    ]);
  });
});

describe("resolve: imports in a single document", () => {
  it("reports each use and reuse as not loaded, and resolves the rest as if they imported nothing", () => {
    const { model: doc, errors: found } = resolved(
      "use * from './base'\nreuse {\n  table users\n} from './auth'\nTable posts {\n  id int\n  author int [ref: > users.id]\n}\n",
    );
    expect(found.map(({ msg, start }) => ({ msg, start }))).toEqual([
      { msg: 'The import "./base" is not loaded: resolve() reads one document', start: at(1, 11) },
      { msg: 'The import "./auth" is not loaded: resolve() reads one document', start: at(4, 7) },
      { msg: 'Table "users" does not exist', start: at(7, 21) },
    ]);
    expect(doc.schemas[0]!.tables.map((table) => table.name)).toEqual(["posts"]);
  });
});

describe("resolve: a DiagramView's lines, as @dbml/core reads them", () => {
  const view = (body: string) =>
    model(
      `Table t {\n  id int\n}\nTable u {\n  id int\n}\nNote n {\n  'x'\n}\nNote m {\n  'y'\n}\nDiagramView v {\n${body}}\n`,
    ).diagramViews[0]!;

  it("shows everything for a * line only when it is the body's one line", () => {
    expect(view("  *\n").all).toBe(true);
    expect(view("  *\n  Tables {\n    t\n  }\n")).toMatchObject({
      all: false,
      tables: { all: false, names: [{ schema: "public", name: "t" }] },
    });
    expect(view("  *\n  *\n")).toMatchObject({ all: false, tables: null, stickyNotes: null });
  });

  it("lets a later non-empty block replace a category's list, an empty one changing nothing", () => {
    expect(view("  Tables {\n    t\n  }\n  Tables {\n    u\n  }\n  Tables {\n  }\n").tables).toEqual({
      all: false,
      names: [{ schema: "public", name: "u" }],
    });
    expect(view("  Notes {\n    *\n  }\n  Notes {\n    n\n  }\n").stickyNotes).toEqual({ all: false, names: ["n"] });
    expect(view("  Notes {\n    n\n  }\n  Notes {\n    *\n  }\n").stickyNotes).toEqual({ all: true, names: [] });
  });

  it("keeps a * in Tables or Schemas over a later block", () => {
    expect(view("  Tables {\n    *\n  }\n  Tables {\n    t\n  }\n").tables).toEqual({ all: true, names: [] });
    expect(view("  Schemas {\n    *\n  }\n  Schemas {\n    public\n  }\n").schemas).toEqual({ all: true, names: [] });
  });
});

describe("resolve: records", () => {
  it.each([
    [
      "a row with too few values",
      "Table t {\n  a int\n  b int\n}\nrecords t(a, b) {\n  1, 2\n  3\n}\n",
      "This row has 1 value for 2 columns",
      at(7, 2),
    ],
    [
      "a row with too many values, in a block listing every column",
      "Table t {\n  a int\n  records {\n    1, 2\n  }\n}\n",
      "This row has 2 values for 1 column",
      at(4, 4),
    ],
    [
      "an unknown enum in a row",
      "Table t {\n  a int\n}\nrecords t(a) {\n  e.x\n}\n",
      'Enum "e" does not exist',
      at(5, 2),
    ],
    [
      "an unknown enum value in a row",
      "enum s.e {\n  x\n}\nTable t {\n  a s.e\n}\nrecords t(a) {\n  s.e.y\n}\n",
      'Enum "s.e" has no value "y"',
      at(8, 6),
    ],
  ])("reports %s", (_, text, msg, start) => {
    expect(errors(text)).toEqual([{ msg, start }]);
  });

  it("checks an enum value in a row even when the block's table doesn't resolve", () => {
    expect(errors("records t(a) {\n  e.x\n}\n").map((error) => error.msg)).toEqual([
      'Table "t" does not exist',
      'Enum "e" does not exist',
    ]);
  });

  it("accepts what @dbml/core accepts: values that don't fit their column, and rows of a block that lists no columns", () => {
    expect(
      errors(
        "Table t {\n  a int [not null, unique]\n  b bool\n  c date\n}\nrecords t(a, b, c) {\n  'abc', 2, 'not a date'\n  null, 'maybe', 1\n  null, true, '2024-01-01'\n}\nTable u {\n  a int\n}\nrecords u() {\n  1, 2\n}\n",
      ),
    ).toEqual([]);
  });

  it("reads each value against its column's type, as @dbml/core types it", () => {
    const doc = model(
      "enum e {\n  x\n}\nTable t {\n  i int\n  b bool\n  v varchar\n  e e\n  u UUID\n  ts timestamp\n}\nrecords t(i, b, v, e, u, ts) {\n  -1.5, 'Yes', 1.50, e.x, 'id', '2024-01-01 10:00:00'\n  '7', 2, null, 'x', `gen()`, \n}\n",
    );
    expect(table(doc, "t").records!.rows.map((row) => row.values)).toEqual([
      [
        { type: "integer", value: -2 },
        { type: "bool", value: true },
        { type: "string", value: "1.5" },
        { type: "string", value: "x" },
        { type: "UUID", value: "id" },
        // Kept as written; `@dbml/core` rewrites it to ISO form (`2024-01-01T10:00:00`).
        { type: "datetime", value: "2024-01-01 10:00:00" },
      ],
      [
        { type: "integer", value: "7" },
        { type: "bool", value: "2" },
        { type: "string", value: null },
        { type: "string", value: "x" },
        { type: "expression", value: "gen()" },
        { type: "datetime", value: null },
      ],
    ]);
  });
});

describe("resolve: records values @dbml/core keeps no value for", () => {
  it("keeps an enum value's member name and a number's text in an enum-typed column", () => {
    const doc = model("enum e {\n  x\n}\nTable t {\n  a e\n}\nrecords t(a) {\n  e.x\n  2\n  true\n}\n");
    expect(table(doc, "t").records!.rows.map((row) => row.values[0])).toEqual([
      { type: "string", value: "x" },
      { type: "string", value: "2" },
      { type: "string", value: "true" },
    ]);
  });

  it('types a field with no column as "", keeping its text', () => {
    const { model: doc } = resolved("Table t {\n  a int\n}\nrecords t() {\n  1\n}\n");
    expect(doc.schemas[0]!.tables[0]!.records!.rows[0]!.values).toEqual([{ type: "", value: "1" }]);
  });
});

describe("resolve: warnings", () => {
  const warned = (text: string) =>
    resolve(dbml.parse(text)).warnings.map(({ msg, start }) => ({ msg, start: [start.row, start.col] }));
  const table = (columns: string, row: string, names = "a") =>
    `Table t {\n${columns}\n}\nrecords t(${names}) {\n  ${row}\n}\n`;

  it("reports each kind of value that doesn't fit its column, at the field", () => {
    const text = `Enum e {\n  x\n}\n${table(
      "  a int [not null]\n  b e\n  c int\n  d int\n  e decimal(4,2)\n  f decimal(4,2)\n  g bool\n  h date\n  i varchar\n  j varchar(3)",
      "null, 'y', 'z', 1.5, 123.456, 1.234, 'maybe', 'soon', e.x, 'abcd'",
      "a, b, c, d, e, f, g, h, i, j",
    )}`;
    expect(warned(text)).toEqual([
      { msg: 'Column "a" is not null and has no default, so it can\'t be null here', start: [17, 2] },
      { msg: '\'y\' is not a value of enum "e" (column "b")', start: [17, 8] },
      { msg: "Column \"c\" takes a number, not 'z'", start: [17, 13] },
      { msg: 'Column "d" takes an integer, not 1.5', start: [17, 18] },
      { msg: '123.456 has 6 digits; column "e" (decimal(4,2)) takes at most 4', start: [17, 23] },
      { msg: '1.234 has 3 decimal places; column "f" (decimal(4,2)) takes at most 2', start: [17, 32] },
      { msg: "Column \"g\" takes a boolean, not 'maybe'", start: [17, 39] },
      { msg: "Column \"h\" takes a date or time, not 'soon'", start: [17, 48] },
      { msg: 'Column "i" takes a string, not e.x', start: [17, 56] },
      { msg: "'abcd' is 4 bytes; column \"j\" (varchar(3)) takes at most 3", start: [17, 61] },
    ]);
  });

  it("keeps the values core accepts silent", () => {
    const text = table(
      "  a varchar\n  b bool\n  c bool\n  d date\n  e int [not null, default: 0]\n  f int [increment, not null]\n  g serial [not null]\n  h int [pk]\n  i decimal\n  j int\n  k varchar(max)",
      "1, 1, 'yes', '1/2/2020', null, null, null, 8, 1.23456, -3, 'abcdef'",
      "a, b, c, d, e, f, g, h, i, j, k",
    );
    expect(resolve(dbml.parse(text))).toMatchObject({ errors: [], warnings: [] });
    expect(warned(table("  a date [not null]", "`now()`"))).toEqual([]);
  });

  it("shows a value as written, cut to 40 characters", () => {
    const long = "x".repeat(50);
    expect(warned(table("  a int", `'${long}'`))).toEqual([
      { msg: `Column "a" takes a number, not '${"x".repeat(39)}…`, start: [5, 2] },
    ]);
    // Digits are counted as core counts them, on the number: 1.50 is 1.5.
    expect(warned(table("  a decimal(2,1)", "1.50"))).toEqual([]);
    expect(warned(table("  a decimal(2,0)", "1.50"))[0]!.msg).toBe(
      '1.5 has 1 decimal place; column "a" (decimal(2,0)) takes at most 0',
    );
  });

  it("checks a 100 KB value in linear time", () => {
    const long = "1".repeat(100_000);
    const started = performance.now();
    const found = warned(table("  a timestamp\n  b varchar(3)", `'${long}:', '${long}'`, "a, b"));
    expect(found.map(({ msg }) => msg.slice(0, 25))).toEqual([
      'Column "a" takes a date o',
      `'${"1".repeat(39)}…`.slice(0, 25),
    ]);
    expect(performance.now() - started).toBeLessThan(2000);
  });

  it("shows a value first in a message as written, not capitalized", () => {
    const enumTable = `Enum e {\n  x\n}\n${table("  a e", "e.x\n  true", "a")}`;
    expect(warned(enumTable).map(({ msg }) => msg)).toEqual([
      'e.x is not a value of enum "e" (column "a")',
      'true is not a value of enum "e" (column "a")',
    ]);
    expect(warned(table("  a varchar(3)", "true")).map(({ msg }) => msg)).toEqual([
      'true is 4 bytes; column "a" (varchar(3)) takes at most 3',
    ]);
  });

  it("is empty on a clean document", () => {
    expect(resolve(dbml.parse("Table t {\n  id int\n}\n")).warnings).toEqual([]);
  });

  it("warnings beside errors: none on a row with the wrong field count or a field with an error, nor in a block with one", () => {
    // Another row still draws its warnings.
    expect(warned(table("  a int\n  b int", "'x', 'y', 3\n  'z', 1", "a, b"))).toEqual([
      { msg: "Column \"a\" takes a number, not 'z'", start: [7, 2] },
    ]);
    expect(warned(`Enum e {\n  x\n}\n${table("  a e", "e.zz")}`)).toEqual([]);
    // A second records block draws none; the first still does.
    expect(warned(`${table("  a int", "'x'")}records t(a) {\n  'y'\n}\n`)).toEqual([
      { msg: "Column \"a\" takes a number, not 'x'", start: [5, 2] },
    ]);
    for (const text of [
      "records nope(a) {\n  'x'\n}\n",
      table("  a int", "'x', 1", "a, zz"),
      table("  a int", "'x', 'y'", "a, a"),
    ]) {
      const { errors, warnings } = resolve(dbml.parse(text));
      expect([errors.length > 0, warnings]).toEqual([true, []]);
    }
  });
});

describe("resolve: key and ref warnings", () => {
  const warned = (text: string) =>
    resolve(dbml.parse(text)).warnings.map(({ msg, start }) => [msg, start.row, start.col]);

  it("reports a key value in more than one row at every row's key fields", () => {
    expect(warned("Table t {\n  id int [pk]\n  u int [unique]\n}\nrecords t(id, u) {\n  1, 5\n  1, 5\n}\n")).toEqual([
      ['Primary key "t.id" is 1 in more than one row', 6, 2],
      ['Unique "t.u" is 5 in more than one row', 6, 5],
      ['Primary key "t.id" is 1 in more than one row', 7, 2],
      ['Unique "t.u" is 5 in more than one row', 7, 5],
    ]);
  });

  it("reports a composite key's duplicates and nulls at each of its fields", () => {
    const text =
      "Table t {\n  x int\n  y int\n  indexes {\n    (x, y) [pk]\n  }\n}\nrecords t(x, y) {\n  1, 2\n  1, 2\n  null, 3\n}\n";
    expect(warned(text)).toEqual([
      ['Primary key ("t.x", "t.y") is (1, 2) in more than one row', 9, 2],
      ['Primary key ("t.x", "t.y") is (1, 2) in more than one row', 9, 5],
      ['Primary key ("t.x", "t.y") is (1, 2) in more than one row', 10, 2],
      ['Primary key ("t.x", "t.y") is (1, 2) in more than one row', 10, 5],
      ['Primary key ("t.x", "t.y") can\'t be null', 11, 2],
      ['Primary key ("t.x", "t.y") can\'t be null', 11, 8],
    ]);
  });

  it("checks each pk column on its own, not as the composite key the model makes of them", () => {
    expect(warned("Table t {\n  x int [pk]\n  y int [pk]\n}\nrecords t(x, y) {\n  1, 1\n  1, 2\n}\n")).toEqual([
      ['Primary key "t.x" is 1 in more than one row', 6, 2],
      ['Primary key "t.x" is 1 in more than one row', 7, 2],
    ]);
  });

  it("reports primary key columns the records leave out, once per block, and skips the key", () => {
    const text =
      "Table t {\n  k int [pk]\n  j int\n  v int\n  indexes {\n    (k, j) [pk]\n  }\n}\nrecords t(v) {\n  1\n  1\n}\n";
    expect(warned(text)).toEqual([
      ['Primary key "t.k" is left out of the records, with no default', 9, 0],
      ['Primary key ("t.k", "t.j") is left out of the records, with no default', 9, 0],
    ]);
    // No rows, nothing to report.
    expect(warned("Table t {\n  k int [pk]\n  v int\n}\nrecords t(v) {\n}\n")).toEqual([]);
  });

  it("skips duplicates with increment, and fills a null or a missing column with its default", () => {
    expect(warned("Table t {\n  k int [pk, increment]\n}\nrecords t(k) {\n  1\n  1\n}\n")).toEqual([]);
    expect(warned("Table t {\n  k int [pk, default: 1]\n}\nrecords t(k) {\n  null\n  1\n}\n")).toEqual([
      ['Primary key "t.k" is 1 in more than one row', 5, 2],
      ['Primary key "t.k" is 1 in more than one row', 6, 2],
    ]);
  });

  it("checks a ref's values both ways, as core's cardinalities say, at the field", () => {
    const text =
      "Table a {\n  id int [pk]\n}\nrecords a(id) {\n  1\n}\nTable b {\n  id int [pk]\n  a_id int [ref: > a.id]\n}\nrecords b(id, a_id) {\n  1, 9\n  2, null\n}\n";
    expect(warned(text)).toEqual([
      ['Ref: "a.id" is 1, which "b.a_id" doesn\'t have', 5, 2],
      ['Ref: "b.a_id" is 9, which "a.id" doesn\'t have', 12, 5],
      ['Ref: "b.a_id" can\'t be null (it refers to "a.id")', 13, 5],
    ]);
    // An optional ref takes a null; `a`'s values are still checked against `b`'s.
    expect(warned(text.replace("[ref: > a.id]", "").replace("records b", "Ref: b.a_id >? a.id\nrecords b"))).toEqual([
      ['Ref: "a.id" is 1, which "b.a_id" doesn\'t have', 5, 2],
      ['Ref: "b.a_id" is 9, which "a.id" doesn\'t have', 13, 5],
    ]);
  });

  it("checks a ref to a table without records, but not one outside public, as core does", () => {
    const ref = (schema: string) =>
      `Table ${schema}a {\n  id int [pk]\n}\nTable b {\n  id int [pk]\n  a_id int [ref: > ${schema}a.id]\n}\nrecords b(id, a_id) {\n  1, 9\n}\n`;
    expect(warned(ref(""))).toEqual([['Ref: "b.a_id" is 9, which "a.id" doesn\'t have', 9, 5]]);
    expect(warned(ref("s."))).toEqual([]);
  });

  it("warns beside errors, leaving out rows with the wrong field count and refs that don't resolve", () => {
    const text = "Table a {\n  id int [pk]\n}\nrecords a(id) {\n  1\n  1, 2\n  1\n}\nRef: a.id > nope.id\n";
    const { errors, warnings } = resolve(dbml.parse(text));
    expect(errors.map((error) => error.msg)).toEqual([
      "This row has 2 values for 1 column",
      'Table "nope" does not exist',
    ]);
    expect(warnings.map(({ msg, start }) => [msg, start.row])).toEqual([
      ['Primary key "a.id" is 1 in more than one row', 5],
      ['Primary key "a.id" is 1 in more than one row', 7],
    ]);
  });

  it("leaves a row with a field in error out of the key and ref checks, like one with the wrong field count", () => {
    const text =
      "Enum e {\n  a\n}\nTable p {\n  id int [pk]\n}\nTable t {\n  k e [pk]\n  p_id int [ref: > p.id]\n}\nrecords p(id) {\n  1\n}\nrecords t(k, p_id) {\n  e.x, 1\n}\n";
    const { errors, warnings } = resolve(dbml.parse(text));
    expect(errors.map((error) => error.msg)).toEqual(['Enum "e" has no value "x"']);
    // Nothing at the bad row; `p`'s side of the ref no longer finds its `1`.
    expect(warnings.map((warning) => [warning.msg, warning.start.row])).toEqual([
      ['Ref: "p.id" is 1, which "t.p_id" doesn\'t have', 12],
    ]);
  });

  it("reports a warning that two keys find at one field once", () => {
    const text = "Table t {\n  id int [pk]\n  indexes {\n    id [pk]\n  }\n}\nrecords t(id) {\n  1\n  1\n}\n";
    expect(warned(text)).toEqual([
      ['Primary key "t.id" is 1 in more than one row', 8, 2],
      ['Primary key "t.id" is 1 in more than one row', 9, 2],
    ]);
  });

  it("reports a ref warning that two files' passes find once, in the file of its field", () => {
    const files: Record<string, string> = {
      "/main.dbml": "use * from './a'\nrecords t(id, a_id) {\n  1, 9\n}\n",
      "/a.dbml":
        "Table a {\n  id int [pk]\n}\nTable t {\n  id int [pk]\n  a_id int [ref: > a.id]\n}\nrecords a(id) {\n  1\n  1\n}\n",
    };
    const loaded = dbml.diagnoseWorkspace("/main.dbml", { read: (path) => files[path] });
    expect(
      resolve(loaded.workspace).warnings.map(({ path, error }) => [path, error.msg, error.start.row, error.start.col]),
    ).toEqual([
      ["/main.dbml", 'Ref: "t.a_id" is 9, which "a.id" doesn\'t have', 3, 5],
      ["/a.dbml", 'Ref: "a.id" is 1, which "t.a_id" doesn\'t have', 9, 2],
      ["/a.dbml", 'Primary key "a.id" is 1 in more than one row', 9, 2],
      ["/a.dbml", 'Ref: "a.id" is 1, which "t.a_id" doesn\'t have', 10, 2],
      ["/a.dbml", 'Primary key "a.id" is 1 in more than one row', 10, 2],
    ]);
  });
});

describe("resolve: one resolution's state", () => {
  it("keeps each source's path when another resolve() runs while it resolves", () => {
    const doc = dbml.parse("Table a {\n  id int\n}\nTable b {\n  id int [note: 'n']\n}\nRef: a.id > b.id\n");
    let inner = false;
    const scope: FileScope = {
      pathOf: () => "/a.dbml",
      imported: () => false,
      rename: () => {
        // A callback that resolves another document while this one resolves.
        if (!inner) {
          inner = true;
          resolve(dbml.parse("Table x {\n  id int\n}\n"));
        }
        return undefined;
      },
    };
    const model = resolveWith(doc, () => {}, scope);
    expect(inner).toBe(true);
    const tables = model.schemas.flatMap((schema) => schema.tables);
    const paths = [
      ...tables.flatMap((table) => [table.source.path, ...table.columns.map((column) => column.source.path)]),
      ...model.refs.map((ref) => ref.source.path),
    ];
    expect(paths).toEqual(Array(paths.length).fill("/a.dbml"));
  });
});

describe("resolve: workspaces", () => {
  /** `files` loaded from the first, then resolved. */
  const workspace = (files: Record<string, string>) => {
    const loaded = dbml.diagnoseWorkspace(Object.keys(files)[0]!, { read: (path) => files[path] });
    expect(loaded.errors).toEqual([]);
    return resolve(loaded.workspace);
  };
  const fileErrors = (files: Record<string, string>) =>
    workspace(files).errors.map(({ path, error }) => ({ path, msg: error.msg, start: error.start }));

  it("builds the entry file's model, imported declarations under their aliases, with each entity's file", () => {
    const { model: doc, errors: found } = workspace({
      "/main.dbml": "use { table users as u } from './users'\nTable posts {\n  id int\n  author int [ref: > u.id]\n}\n",
      "/users.dbml": "Table users as U {\n  id int\n}\nTable hidden {\n  id int\n}\nrecords users(id) {\n  1\n}\n",
    });
    expect(found).toEqual([]);
    expect(doc.schemas[0]!.tables.map((t) => [t.name, t.alias, t.source.path, t.records?.rows.length ?? 0])).toEqual([
      ["u", null, "/users.dbml", 1],
      ["posts", null, "/main.dbml", 0],
    ]);
    expect(doc.refs.map((ref) => [ref.endpoints.map((end) => end.table), ref.source.path])).toEqual([
      [["posts", "u"], "/main.dbml"],
    ]);
  });

  it("keeps the declaration an earlier pass found when a list import's alias fallback is later matched by name, as @dbml/core does", () => {
    // `a` re-exports `T` from `b`, where `T` is first `Table x as T` and later also a `reuse` of `c`'s `T`.
    const { model, errors } = workspace({
      "/e.dbml": "use { table T } from './a'\nRef: T.id > T.id2\n",
      "/a.dbml": "reuse { table T } from './b'\n",
      "/b.dbml": "Table x as T {\n  id int\n  bx int\n}\nreuse { table T } from './c'\n",
      "/c.dbml": "Table T {\n  id int\n  id2 int\n}\n",
    });
    // As in `@dbml/core` 13.1.1: the entry sees `b`'s `x` (so `T.id2` doesn't exist), and `b` has a conflict.
    // This is the alias corner D2 keeps pinned: a `@dbml/core` upgrade that reads it differently shows here.
    expect(
      model.schemas.flatMap((schema) =>
        schema.tables.map((table) => [table.source.path, table.columns.map((c) => c.name)]),
      ),
    ).toEqual([["/b.dbml", ["id", "bx"]]]);
    const found = errors.map(({ path, error }) => [path, error.msg]);
    expect(found).toContainEqual(["/e.dbml", 'Column "id2" does not exist in table "T"']);
    expect(found).toContainEqual(["/b.dbml", 'Table alias "T" is already a name in use']);
  });

  it("sees what use imports, but passes on only what reuse imports", () => {
    const files = {
      "/main.dbml": "use * from './a'\nTable m {\n  b int [ref: > b.id]\n  c int [ref: > c.id]\n}\n",
      "/a.dbml": "use * from './b'\nreuse * from './c'\n",
      "/b.dbml": "Table b {\n  id int\n}\n",
      "/c.dbml": "Table c {\n  id int\n}\n",
    };
    expect(fileErrors(files)).toEqual([{ path: "/main.dbml", msg: 'Table "b" does not exist', start: at(3, 16) }]);
  });

  it("brings an imported file's refs and Metadata where what they name is visible, Metadata in import order", () => {
    const { model: doc } = workspace({
      "/main.dbml": "use * from './a'\nuse * from './c'\nMetadata Table b {\n  k: 'main'\n}\n",
      "/a.dbml": "reuse * from './b'\nMetadata Table b {\n  k: 'a'\n  j: 'a'\n}\n",
      "/c.dbml": "reuse * from './b'\nMetadata Table b {\n  k: 'c'\n  j: 'c'\n}\n",
      "/b.dbml":
        "Table b [k: 'inline'] {\n  id int\n  x int\n}\nTable hidden {\n  id int\n}\nRef: b.id > b.x\nRef: hidden.id > b.id\n",
    });
    const [b] = doc.schemas[0]!.tables;
    expect(
      b!.properties.map(({ name, value, source: { path } }) => [name, value.kind === "string" && value.value, path]),
    ).toEqual([
      ["k", "main", "/main.dbml"],
      ["j", "c", "/c.dbml"],
    ]);
    // `hidden` is visible too: `a` and `c` reuse all of `b`.
    expect(doc.refs.map((ref) => ref.source.path)).toEqual(["/b.dbml", "/b.dbml"]);
  });

  it.each([
    [
      "a name the imported file doesn't have",
      { "/main.dbml": "use {\n  table users\n  enum users\n} from './a'\n", "/a.dbml": "Table users {\n  id int\n}\n" },
      [{ path: "/main.dbml", msg: 'Enum "users" is not in "./a"', start: at(3, 7) }],
    ],
    [
      "an import that clashes with a declaration",
      { "/main.dbml": "use * from './a'\nTable users {\n  id int\n}\n", "/a.dbml": "Table users {\n  id int\n}\n" },
      [{ path: "/main.dbml", msg: 'Table "users" is defined twice', start: at(2, 6) }],
    ],
    [
      "two imports of one name",
      {
        "/main.dbml": "use * from './a'\nuse * from './b'\n",
        "/a.dbml": "Table users {\n  id int\n}\n",
        "/b.dbml": "Table users {\n  id int\n}\n",
      },
      [{ path: "/main.dbml", msg: 'Table "users" is imported twice', start: at(2, 11) }],
    ],
    [
      "an imported table whose partial isn't imported",
      {
        "/main.dbml": "use { table users } from './a'\n",
        "/a.dbml": "TablePartial stamps {\n  at timestamp\n}\nTable users {\n  id int\n  ~stamps\n}\n",
      },
      [
        {
          path: "/main.dbml",
          msg: `Table "users" injects TablePartial "stamps", which isn't imported`,
          start: at(1, 25),
        },
      ],
    ],
    [
      "a table group listing an imported table",
      { "/main.dbml": "use * from './c'\nTableGroup g {\n  c\n}\n", "/c.dbml": "Table c {\n  id int\n}\n" },
      [{ path: "/main.dbml", msg: `TableGroup "g" can't list "c": the table is imported`, start: at(3, 2) }],
    ],
    [
      "the same ref brought by two imported files",
      {
        "/main.dbml": "use * from './a'\nuse * from './b'\n",
        "/a.dbml": "reuse * from './c'\nRef: c.id > d.id\n",
        "/b.dbml": "reuse * from './c'\nRef: c.id > d.id\n",
        "/c.dbml": "Table c {\n  id int\n}\nTable d {\n  id int\n}\n",
      },
      [{ path: "/main.dbml", msg: 'Another ref already connects these endpoints, in "/b.dbml"', start: at(2, 11) }],
    ],
    [
      "an error in an imported file, and in a file it imports",
      {
        "/main.dbml": "use * from './a'\n",
        "/a.dbml": "use * from './b'\n",
        "/b.dbml": "Table b {\n  id int [ref: > nope.id]\n}\n",
      },
      [
        { path: "/main.dbml", msg: 'The import "./a" has errors', start: at(1, 11) },
        { path: "/a.dbml", msg: 'The import "./b" has errors', start: at(1, 11) },
        { path: "/b.dbml", msg: 'Table "nope" does not exist', start: at(2, 17) },
      ],
    ],
  ])("reports %s", (_, files, expected) => {
    expect(fileErrors(files)).toEqual(expected);
  });

  it("drops a ref or Metadata an imported file brings when what it names isn't visible, without an error", () => {
    expect(
      fileErrors({
        "/main.dbml": "use { table a } from './a'\n",
        "/a.dbml": "Table a {\n  id int [ref: > b.id]\n}\nTable b {\n  id int\n}\nMetadata Table b {\n  k: 1\n}\n",
      }),
    ).toEqual([]);
  });

  it("reports each file's records warnings in that file, once", () => {
    const { warnings } = workspace({
      "/main.dbml": "use * from './a'\nTable m {\n  id int\n}\nrecords m(id) {\n  'x'\n}\n",
      "/a.dbml": "Table a {\n  b bool\n}\nrecords a(b) {\n  'maybe'\n}\n",
    });
    expect(warnings.map(({ path, error }) => [path, error.msg, error.start.row])).toEqual([
      ["/main.dbml", "Column \"id\" takes a number, not 'x'", 6],
      ["/a.dbml", "Column \"b\" takes a boolean, not 'maybe'", 5],
    ]);
  });

  it("resolves an empty workspace, whose entry wasn't found, to an empty model", () => {
    const loaded = dbml.diagnoseWorkspace("/nope.dbml", { read: () => undefined });
    expect(resolve(loaded.workspace)).toEqual({
      model: {
        frontMatter: null,
        project: null,
        schemas: [],
        refs: [],
        deps: [],
        tableGroups: [],
        stickyNotes: [],
        diagramViews: [],
      },
      errors: [],
      warnings: [],
    });
  });
});
