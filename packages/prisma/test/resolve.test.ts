import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { prismaSchema } from "../src/index";
import { type PrismaModel, resolve } from "../src/resolve/index";

const pg = (body: string) => `datasource db {\n  provider = "postgresql"\n}\n\n${body}`;
const mongo = (body: string) => `datasource db {\n  provider = "mongodb"\n}\n\n${body}`;

const run = (text: string) => resolve(prismaSchema.parse(text));
const modelOf = (text: string): PrismaModel => {
  const { model, errors } = run(text);
  expect(errors.map((e) => `${e.start.row}: ${e.msg}`)).toEqual([]);
  return model;
};
/** The errors, as `row: message`. */
const errorsOf = (text: string): string[] => run(text).errors.map((e) => `${e.start.row}: ${e.msg}`);
const warningsOf = (text: string): string[] => run(text).warnings.map((e) => `${e.start.row}: ${e.msg}`);
const only = (text: string) => modelOf(text).models[0]!;

describe("the validations' order", () => {
  it("checks a composite type's native types only while no error is reported, as the engine does", () => {
    // The composite type's own error (line 5) stops the engine before its fields' native-type prefixes (line 6).
    expect(
      errorsOf(pg("type T {\n  a String @x.Text\n}\n\nmodel A {\n  id Int @id\n}\n")).map((e) => e.split(":")[0]),
    ).toEqual(["5"]);
  });
});

describe("the model", () => {
  it("reads the datasource and the generators", () => {
    const model = modelOf(
      'datasource db {\n  provider = "postgresql"\n  schemas = ["a", "b"]\n  relationMode = "prisma"\n}\n\ngenerator client {\n  provider = "prisma-client-js"\n  previewFeatures = ["views"]\n}\ngenerator other {\n  provider = env("X")\n}\n',
    );
    expect(model.datasource).toEqual({
      name: "db",
      provider: "postgresql",
      schemas: ["a", "b"],
      relationMode: "prisma",
      source: { path: null, span: { start: { row: 1, col: 0 }, end: { row: 5, col: 1 } } },
    });
    expect(model.generators.map(({ source: _, ...g }) => g)).toEqual([
      { name: "client", provider: "prisma-client-js", previewFeatures: ["views"] },
      { name: "other", provider: null, previewFeatures: [] },
    ]);
  });

  it("has no datasource when there is none", () => {
    expect(modelOf("").datasource).toBeNull();
  });

  it("reads a model's fields: kinds, types, list and optional", () => {
    const model = modelOf(
      pg(
        'model A {\n  id Int @id\n  s String?\n  l Int[]\n  e E\n  b B[]\n  u Unsupported("circle")\n}\nmodel B {\n  id Int @id\n  a A[]\n}\nenum E {\n  X\n}\n',
      ),
    );
    const fields = model.models[0]!.fields.map((f) => [f.name, f.kind, f.type, f.list, f.optional]);
    expect(fields).toEqual([
      ["id", "scalar", "Int", false, false],
      ["s", "scalar", "String", false, true],
      ["l", "scalar", "Int", true, false],
      ["e", "enum", "E", false, false],
      ["b", "relation", "B", true, false],
      ["u", "unsupported", "circle", false, false],
    ]);
  });

  it("reads ids, uniques and indexes with every argument", () => {
    const model = only(
      pg(
        'model A {\n  a Int @unique(map: "a_key", sort: Desc, length: 3)\n  b String\n  c Int\n  @@id([b(length: 10), c(sort: Desc)], name: "bc", map: "pk")\n  @@index([b(ops: raw("text_ops")), c(ops: Int4BloomOps)], map: "i", type: Brin)\n  @@index([c], name: "legacy")\n  @@unique([b, c], name: "u", map: "u_key")\n}\n',
      ),
    );
    expect(model.primaryKey).toMatchObject({
      name: "bc",
      map: "pk",
      definedOnField: false,
      fields: [
        { path: "b", sort: null, length: 10, ops: null },
        { path: "c", sort: "Desc", length: null, ops: null },
      ],
    });
    expect(model.indexes.map(({ source: _, ...i }) => i)).toEqual([
      {
        kind: "unique",
        fields: [{ path: "a", sort: "Desc", length: 3, ops: null }],
        name: null,
        map: "a_key",
        type: null,
        clustered: null,
        definedOnField: true,
      },
      {
        kind: "normal",
        fields: [
          { path: "b", sort: null, length: null, ops: "text_ops" },
          { path: "c", sort: null, length: null, ops: "Int4BloomOps" },
        ],
        name: null,
        map: "i",
        type: "Brin",
        clustered: null,
        definedOnField: false,
      },
      {
        kind: "normal",
        fields: [{ path: "c", sort: null, length: null, ops: null }],
        name: null,
        map: "legacy",
        type: null,
        clustered: null,
        definedOnField: false,
      },
      {
        kind: "unique",
        fields: [
          { path: "b", sort: null, length: null, ops: null },
          { path: "c", sort: null, length: null, ops: null },
        ],
        name: "u",
        map: "u_key",
        type: null,
        clustered: null,
        definedOnField: false,
      },
    ]);
    expect(model.fields[0]!.unique).toBe(true);
  });

  it("reads @id on a field, clustered and @@fulltext", () => {
    const model = only(
      'datasource db {\n  provider = "mysql"\n}\n\nmodel A {\n  id Int @id(map: "pk", clustered: false)\n  t String\n  @@fulltext([t], map: "ft")\n}\n',
    );
    expect(model.primaryKey).toMatchObject({
      definedOnField: true,
      map: "pk",
      clustered: false,
      fields: [{ path: "id" }],
    });
    expect(model.fields[0]!.id).toBe(true);
    expect(model.indexes).toMatchObject([{ kind: "fulltext", map: "ft", fields: [{ path: "t" }] }]);
  });

  it("reads defaults of every kind", () => {
    const fields = only(
      pg(
        'model A {\n  id String @id @default(uuid(7))\n  s String @default("x")\n  n Decimal @default(1.50)\n  m Int @default(-1)\n  b Boolean @default(true)\n  e E @default(X)\n  l Int[] @default([1, 2])\n  d Int @default(dbgenerated("1"), map: "d_default")\n  t DateTime @default(now())\n}\nenum E {\n  X\n}\n',
      ),
    ).fields;
    expect(Object.fromEntries(fields.map((f) => [f.name, f.default]))).toEqual({
      id: { value: { kind: "function", name: "uuid", args: [{ kind: "number", value: 7 }] }, map: null },
      s: { value: { kind: "string", value: "x" }, map: null },
      n: { value: { kind: "number", value: 1.5, raw: "1.50" }, map: null },
      m: { value: { kind: "number", value: -1 }, map: null },
      b: { value: { kind: "boolean", value: true }, map: null },
      e: { value: { kind: "enum", value: "X" }, map: null },
      l: {
        value: {
          kind: "list",
          items: [
            { kind: "number", value: 1 },
            { kind: "number", value: 2 },
          ],
        },
        map: null,
      },
      d: { value: { kind: "function", name: "dbgenerated", args: [{ kind: "string", value: "1" }] }, map: "d_default" },
      t: { value: { kind: "function", name: "now", args: [] }, map: null },
    });
  });

  it("reads native types, @map, @@map, @@schema, @ignore, @@ignore and @updatedAt", () => {
    const model = modelOf(
      'datasource db {\n  provider = "postgresql"\n  schemas = ["auth"]\n}\n\nmodel A {\n  id Int @id\n  a String @map("a_col") @db.VarChar(200)\n  d Decimal @db.Decimal(10, 2)\n  u DateTime @updatedAt\n  x Int @ignore\n  @@map("as")\n  @@schema("auth")\n}\nmodel B {\n  id Int @id\n  @@ignore\n  @@schema("auth")\n}\nenum E {\n  X @map("x")\n  @@map("es")\n  @@schema("auth")\n}\n',
    );
    const [a, b] = model.models;
    expect([a!.dbName, a!.schema, a!.ignored, b!.ignored]).toEqual(["as", "auth", false, true]);
    expect(a!.fields.map((f) => [f.name, f.dbName, f.nativeType, f.updatedAt, f.ignored])).toEqual([
      ["id", null, null, false, false],
      ["a", "a_col", { name: "VarChar", args: ["200"] }, false, false],
      ["d", null, { name: "Decimal", args: ["10", "2"] }, false, false],
      ["u", null, null, true, false],
      ["x", null, null, false, true],
    ]);
    expect(
      model.enums.map(({ source: _, values, ...e }) => ({ ...e, values: values.map((v) => [v.name, v.dbName]) })),
    ).toEqual([{ name: "E", dbName: "es", schema: "auth", documentation: null, values: [["X", "x"]] }]);
  });

  it("reads views and composite types", () => {
    const model = modelOf(
      'datasource db {\n  provider = "mongodb"\n}\n\ngenerator c {\n  provider = "prisma-client-js"\n  previewFeatures = ["views"]\n}\n\ntype T {\n  a Int @map("x") @default(1)\n}\nmodel A {\n  id String @id @map("_id") @db.ObjectId\n  t T\n}\nview V {\n  id String @unique @map("_id")\n}\n',
    );
    expect(model.types).toMatchObject([
      { name: "T", fields: [{ name: "a", dbName: "x", default: { value: { kind: "number", value: 1 } } }] },
    ]);
    expect(model.models[0]!.fields[1]).toMatchObject({ name: "t", kind: "composite", type: "T" });
    expect(model.views).toMatchObject([{ kind: "view", name: "V" }]);
  });

  it("gives every entity its source", () => {
    const model = only(pg("model A {\n  id Int @id\n}\n"));
    expect(model.source).toEqual({ path: null, span: { start: { row: 5, col: 0 }, end: { row: 7, col: 1 } } });
    expect(model.fields[0]!.source.span.start).toEqual({ row: 6, col: 2 });
  });
});

describe("documentation, as the engine's DMMF has it", () => {
  const docOf = (body: string) => only(pg(`model A {\n${body}}\n`)).fields.map((f) => [f.name, f.documentation]);

  it("documents a block with the run directly above it", () => {
    expect(only(pg("/// a\n// skipped\n/* b */\nmodel A {\n  id Int @id\n}\n")).documentation).toBe("a\nb");
    expect(only(pg("/// floating\n\nmodel A {\n  id Int @id\n}\n")).documentation).toBeNull();
  });

  it("passes a run above a datasource or generator on to the next block", () => {
    const model = modelOf('/// for A\ngenerator g {\n  provider = "x"\n}\n\nmodel A {\n  id Int @id\n}\n');
    expect(model.models[0]!.documentation).toBe("for A");
  });

  it("documents a field with the last run before it, across blank lines and block attributes", () => {
    expect(docOf("  /// a\n\n  id Int @id\n")).toEqual([["id", "a"]]);
    expect(docOf('  /// a\n  @@map("x")\n  id Int @id\n')).toEqual([["id", "a"]]);
    expect(docOf("  /// a\n\n  // only a comment\n  id Int @id\n")).toEqual([["id", null]]);
  });

  it("lets a field take its run, so the next field starts afresh", () => {
    expect(docOf("  /// a\n  id Int @id\n  b Int\n")).toEqual([
      ["id", "a"],
      ["b", null],
    ]);
  });

  it("appends a trailing /// or /* */ comment, not a // one", () => {
    expect(docOf("  /// a\n  id Int @id /// t\n  b Int /* u */\n  c Int // no\n")).toEqual([
      ["id", "a\nt"],
      ["b", "u"],
      ["c", null],
    ]);
  });

  it("keeps the engine's cut of a /* */ line that isn't its run's first", () => {
    expect(docOf("  // first\n  /* second */\n  id Int @id\n")).toEqual([["id", "/* second"]]);
    expect(docOf("  /* first */\n  id Int @id\n")).toEqual([["id", "first"]]);
  });

  it("documents enum values", () => {
    const model = modelOf(pg("enum E {\n  /// x\n  X\n  Y /// y\n}\n"));
    expect(model.enums[0]!.values.map((v) => v.documentation)).toEqual(["x", "y"]);
  });
});

describe("errors", () => {
  it("names the second of two duplicates", () => {
    expect(errorsOf(pg("model A {\n  id Int @id\n}\nmodel A {\n  id Int @id\n}\n"))).toEqual([
      "8: The model A can't be declared: model A already is",
    ]);
    expect(errorsOf(pg("enum E {\n  A\n  A\n}\n"))).toEqual(["7: The enum E has the value A twice"]);
    expect(errorsOf(pg("model A {\n  id Int @id\n  id Int\n}\n"))).toEqual(["7: The model A has the field id twice"]);
  });

  it("reports a datasource or generator named like a scalar", () => {
    expect(
      errorsOf('generator String {\n  provider = "x"\n}\ndatasource Int {\n  provider = "postgresql"\n}\n'),
    ).toEqual([
      "1: String is a built-in type and can't name a generator",
      "4: Int is a built-in type and can't name a datasource",
    ]);
  });

  it("keeps block keywords usable as model and enum names: they aren't reserved", () => {
    expect(errorsOf(pg("model model {\n  id Int @id\n}\nenum view {\n  A\n}\n"))).toEqual([]);
  });

  it("reports bad and reserved names", () => {
    expect(errorsOf(pg("model A {\n  id Int @id\n  a-b Int\n}\n"))).toEqual([
      '7: The name of a field can\'t hold "-": a-b',
    ]);
    expect(errorsOf(pg("model PrismaClient {\n  id Int @id\n}\n"))).toEqual([
      "5: The model name PrismaClient is reserved",
    ]);
    expect(errorsOf(pg("model String {\n  id Int @id\n}\n"))).toEqual([
      "5: String is a built-in type and can't name a model",
    ]);
    expect(errorsOf(pg("enum E {\n}\n"))).toEqual(["5: The enum E has no values"]);
  });

  it("reports unknown types, with a near name", () => {
    expect(errorsOf(pg("model A {\n  id Int @id\n  a Nope\n  b string\n}\n"))).toEqual([
      "7: Unknown type Nope",
      "8: Unknown type string; did you mean String?",
    ]);
  });

  it("reports an optional list", () => {
    expect(errorsOf(pg("model A {\n  id Int @id\n  a Int[]?\n}\n"))).toEqual([
      "7: A list can't be optional: write Type[] or Type?",
    ]);
  });

  it("reports unknown and repeated attributes and arguments", () => {
    expect(errorsOf(pg("model A {\n  id Int @id @nope\n  @@nope\n}\n"))).toEqual([
      "6: Unknown attribute @nope",
      "7: Unknown attribute @@nope",
    ]);
    expect(errorsOf(pg("model A {\n  id Int @id\n  a Int @unique @unique\n}\n"))).toEqual([
      "7: The attribute @unique can only appear once",
      "7: The attribute @unique can only appear once",
    ]);
    expect(errorsOf(pg("model A {\n  id Int @id(foo: 1)\n}\n"))).toEqual(["6: foo is not an argument of @id"]);
    expect(errorsOf(pg("model A {\n  id Int @id\n  a Int @map()\n}\n"))).toEqual(["7: @map needs the argument name"]);
    expect(errorsOf(pg("model A {\n  id Int @id @map(1)\n}\n"))).toEqual([
      "6: Expected a string but found a number (1)",
    ]);
  });

  it("knows which attributes a composite type's field takes", () => {
    expect(errorsOf(mongo("type T {\n  a Int @id\n  b Int @ignore\n}\n"))).toEqual([
      "6: A composite type's field can't take @id",
      "6: Unknown attribute @id",
      "7: Unknown attribute @ignore",
    ]);
  });

  it("reports keys", () => {
    expect(errorsOf(pg("model A {\n  id Int @id\n  b Int @id\n}\n"))).toEqual([
      "5: The model A marks more than one field with @id",
    ]);
    expect(errorsOf(pg("model A {\n  id Int? @id\n}\n"))).toEqual([
      "6: id isn't required (it is optional or a list), so it can't be the id",
    ]);
    expect(errorsOf(pg("model A {\n  id Int @id\n  @@index([nope])\n}\n"))).toEqual([
      "7: @@index names unknown fields: nope",
    ]);
    expect(errorsOf(pg("model A {\n  a Int\n}\n"))).toEqual([
      "5: The model A needs a unique criterion on required fields: @id, @unique, @@id or @@unique",
    ]);
  });

  it("takes a list as not required for an id, but as not optional for a unique criterion", () => {
    expect(errorsOf(pg("model A {\n  id Int[] @id\n}\n"))).toEqual([
      "6: id isn't required (it is optional or a list), so it can't be the id",
    ]);
    expect(errorsOf(pg("model A {\n  a Int[]\n  b Int\n  @@id([a, b])\n}\n"))).toEqual([
      "8: @@id can only name required fields: a is optional or a list",
    ]);
    // A list isn't optional, though: it counts in a unique criterion, as in the engine.
    expect(errorsOf(pg("model A {\n  a Int[] @unique\n}\n"))).toEqual([]);
    expect(errorsOf(pg("model A {\n  a Int[]\n  b Int\n  @@unique([a, b])\n}\n"))).toEqual([]);
  });

  it("judges a composite path's unique criterion by its last field, as the engine does", () => {
    expect(errorsOf(mongo("type T {\n  b String?\n}\nmodel N {\n  a T\n  @@unique([a.b])\n}\n"))).toEqual([
      "8: The model N needs a unique criterion on required fields: @id, @unique, @@id or @@unique",
    ]);
    expect(errorsOf(mongo("type T {\n  b String\n}\nmodel N {\n  a T?\n  @@unique([a.b])\n}\n"))).toEqual([]);
  });

  it("reports a custom id or unique name that a field, or another name, already has", () => {
    expect(errorsOf(pg('model A {\n  id Int @id\n  b Int\n  @@unique([b, id], name: "b")\n}\n'))).toEqual([
      "5: The name b of a @@unique is already a field's name in A",
    ]);
    expect(errorsOf(pg('model A {\n  a Int\n  b Int\n  @@id([a, b], name: "a")\n}\n'))).toEqual([
      "5: The name a of a @@id is already a field's name in A",
    ]);
    expect(
      errorsOf(
        pg('model A {\n  id Int @id\n  a Int\n  b Int\n  @@unique([a], name: "x")\n  @@unique([b], name: "x")\n}\n'),
      ),
    ).toEqual([
      "9: The name x is given to more than one key of A",
      "10: The name x is given to more than one key of A",
    ]);
    expect(errorsOf(pg('model A {\n  id Int @id\n  a Int\n  b Int\n  @@unique([a, b], name: "a-b")\n}\n'))).toEqual([
      "9: The name of a @@unique can only hold the characters _, a-z, A-Z and 0-9",
    ]);
  });

  it("reports a composite type that holds itself, by a required path", () => {
    expect(errorsOf(mongo('type T {\n  t T\n}\nmodel A {\n  id String @id @map("_id")\n  t T\n}\n'))).toEqual([
      "6: The composite type T holds itself through a required field: make one optional or a list",
    ]);
    expect(errorsOf(mongo('type T {\n  t T?\n}\nmodel A {\n  id String @id @map("_id")\n  t T\n}\n'))).toEqual([]);
  });

  it("ends on a cycle its walk enters past its first type, and still reports it", { timeout: 2000 }, () => {
    const text = mongo(
      'type A {\n  b B\n}\ntype B {\n  c C\n}\ntype C {\n  d D\n}\ntype D {\n  c C\n}\nmodel M {\n  id String @id @map("_id")\n  a A\n}\n',
    );
    expect(errorsOf(text).length).toBeGreaterThan(0);
    expect(errorsOf(text).every((e) => e.includes("holds itself"))).toBe(true);
  });

  it("reports defaults that don't fit", () => {
    expect(errorsOf(pg('model A {\n  id Int @id\n  a Int @default("x")\n}\n'))).toEqual([
      '7: Expected a Int default but found a string ("x")',
    ]);
    expect(errorsOf(pg("model A {\n  id String @id @default(autoincrement())\n}\n"))).toEqual([
      "6: autoincrement() can't be the default of a String field",
    ]);
    expect(errorsOf(pg("model A {\n  id String @id @default(uuid(5))\n}\n"))).toEqual([
      "6: uuid() takes no argument, or 4 or 7",
    ]);
    expect(errorsOf(pg("model A {\n  id Int @id\n  e E @default(Y)\n}\nenum E {\n  X\n}\n"))).toEqual([
      "7: Y is not a value of the field's enum",
    ]);
    expect(errorsOf(pg("model A {\n  id Int @id\n  a Int @updatedAt\n}\n"))).toEqual([
      "7: @updatedAt is for DateTime fields; a isn't one",
    ]);
  });

  it("knows sequence() on CockroachDB only", () => {
    expect(errorsOf(pg("model A {\n  id Int @id @default(sequence())\n}\n"))).toEqual([
      "6: Unknown default function sequence()",
    ]);
    expect(
      errorsOf('datasource db {\n  provider = "cockroachdb"\n}\nmodel A {\n  id Int @id @default(sequence())\n}\n'),
    ).toEqual([]);
  });

  it("reports database names that clash", () => {
    expect(errorsOf(pg('model A {\n  id Int @id\n}\nmodel B {\n  id Int @id\n  @@map("A")\n}\n'))).toEqual([
      "10: The database name A is taken: A has it too",
    ]);
  });

  it("reports composite types outside MongoDB", () => {
    expect(errorsOf(pg("type T {\n  a Int\n}\n"))).toEqual([
      "5: Composite types are only supported on MongoDB; the provider is postgresql",
    ]);
  });

  it("runs the validation checks only when nothing earlier failed, as the engine does", () => {
    // No unique criterion and an unknown type: the engine stops before its validations.
    expect(errorsOf(pg("model A {\n  a Nope\n}\n"))).toEqual(["6: Unknown type Nope"]);
  });

  it("reports in position order", () => {
    expect(errorsOf(pg("model A {\n  id Int @id\n  a Nope\n}\nmodel A {\n  id Int @id\n}\n"))).toEqual([
      "7: Unknown type Nope",
      "9: The model A can't be declared: model A already is",
    ]);
  });

  it("resolves a tree diagnose recovered, without throwing", () => {
    const { ast, errors } = prismaSchema.diagnose(
      pg("model A {\n  id Int @id\n  bad bad bad\n  b String\n}\nmodel A B {\n}\n"),
    );
    expect(errors.length).toBeGreaterThan(0);
    expect(() => resolve(ast)).not.toThrow();
    expect(resolve(ast).model.models.map((m) => m.name)).toEqual(["A"]);
  });
});

describe("preview features: warnings, never errors", () => {
  const partial = 'model A {\n  a Int\n  @@index([a], where: raw("a > 0"))\n}\n';

  it("warns on a partial index without partialIndexes, and still runs the validation checks", () => {
    const text = pg(partial);
    expect(warningsOf(text)).toEqual([
      "7: Partial indexes (where:) are a preview feature (partialIndexes) that resolve() keeps out of its model",
    ]);
    expect(errorsOf(text)).toEqual([
      "5: The model A needs a unique criterion on required fields: @id, @unique, @@id or @@unique",
    ]);
  });

  it("warns on a partial index with partialIndexes too: the model keeps it out", () => {
    const text = `generator g {\n  provider = "x"\n  previewFeatures = ["partialIndexes"]\n}\n${pg(partial)}`;
    expect(warningsOf(text)).toEqual([
      "11: Partial indexes (where:) are a preview feature that resolve() keeps out of its model",
    ]);
    expect(errorsOf(text)).toEqual([
      "9: The model A needs a unique criterion on required fields: @id, @unique, @@id or @@unique",
    ]);
    expect(run(text).model.models[0]!.indexes).toMatchObject([{ kind: "normal", fields: [{ path: "a" }] }]);
  });

  it("warns on a view without views, and keeps it", () => {
    const view = "view V {\n  id Int @unique\n}\n";
    expect(warningsOf(pg(view))).toEqual(["5: Views are a preview feature (views)"]);
    expect(run(pg(view)).model.views).toHaveLength(1);
    expect(warningsOf(`generator g {\n  provider = "x"\n  previewFeatures = ["views"]\n}\n${pg(view)}`)).toEqual([]);
  });

  it("warns on extensions and shard keys", () => {
    expect(warningsOf('datasource db {\n  provider = "postgresql"\n  extensions = [citext]\n}\n')).toEqual([
      "3: Database extensions are a preview feature (postgresqlExtensions) that resolve() keeps out of its model",
    ]);
    expect(warningsOf(pg("model A {\n  id Int @id @shardKey\n}\n"))).toEqual([
      "6: Shard keys are a preview feature (shardKeys) that resolve() keeps out of its model",
    ]);
  });
});

describe("the resolve entry", () => {
  it("imports neither the grammar nor the lexer", () => {
    const dir = join(import.meta.dirname, "../src/resolve");
    for (const file of readdirSync(dir)) {
      const text = readFileSync(join(dir, file), "utf8");
      expect(text, file).not.toMatch(/from "\.\.\/(grammar|lexer|index)/);
    }
  });
});

describe("schema folders", () => {
  const folder = (...files: [string, string][]) =>
    resolve(prismaSchema.parseFiles(files.map(([path, text]) => ({ path, text }))));

  it("resolves names across files, as one namespace", () => {
    const { model, errors } = folder(
      ["a.prisma", pg("model A {\n  id Int @id\n  e E\n}\n")],
      ["b.prisma", "enum E {\n  X\n}\n"],
    );
    expect(errors).toEqual([]);
    expect(model.models[0]!.fields[1]).toMatchObject({ kind: "enum", type: "E" });
    expect(model.models[0]!.source.path).toBe("a.prisma");
    expect(model.enums[0]!.source.path).toBe("b.prisma");
  });

  it("reports a duplicate across files in the second file, with its path", () => {
    const { errors } = folder(
      ["a.prisma", pg("model A {\n  id Int @id\n}\n")],
      ["b.prisma", "model A {\n  id Int @id\n}\n"],
    );
    expect(errors.map((e) => [e.path, e.error.start.row, e.error.msg])).toEqual([
      ["b.prisma", 1, "The model A can't be declared: model A already is"],
    ]);
  });

  it("gives errors and warnings in file order, then by position, duplicate paths included", () => {
    const { errors, warnings } = folder(
      ["x.prisma", pg("model A {\n  id Int @id\n  a Nope\n}\nview V {\n  id Int @unique\n}\n")],
      ["y.prisma", "model B {\n  id Int @id\n  b Nope\n}\n"],
      ["x.prisma", "model C {\n  c Nope\n  id Int @id\n}\nview W {\n  id Int @unique\n}\n"],
    );
    expect(errors.map((e) => [e.path, e.error.start.row])).toEqual([
      ["x.prisma", 7],
      ["y.prisma", 3],
      ["x.prisma", 2],
    ]);
    expect(warnings.map((e) => [e.path, e.error.start.row])).toEqual([
      ["x.prisma", 9],
      ["x.prisma", 5],
    ]);
  });

  it("counts datasources per file, as the engine does, and shares their names", () => {
    const ds = (name: string) => `datasource ${name} {\n  provider = "postgresql"\n}\n`;
    expect(folder(["a.prisma", ds("a")], ["b.prisma", ds("b")]).errors).toEqual([]);
    expect(
      folder(["a.prisma", ds("a")], ["b.prisma", ds("a")]).errors.map((e) => [e.path, e.error.start.row, e.error.msg]),
    ).toEqual([["b.prisma", 1, "The datasource a is declared twice"]]);
    expect(folder(["a.prisma", ds("a") + ds("b")]).errors.map((e) => e.error.msg)).toEqual([
      "A schema has one datasource; this is one of 2",
      "A schema has one datasource; this is one of 2",
    ]);
  });
});

describe("recovered trees", () => {
  it("never throws on diagnose's tree of any mutant, rejected ones included", async () => {
    const { allMutants } = await import("./oracle/mutants");
    for (const mutant of allMutants())
      for (const [, text] of mutant.files ?? [[mutant.source, mutant.text]])
        expect(() => resolve(prismaSchema.diagnose(text).ast), mutant.id).not.toThrow();
  });
});
