// SEMANTIC: one small document per check `resolve()` mirrors, each with the engine error it provokes:
// its category and line (1-based, in the document as written). The resolve differential asks both
// engines live and holds them to it (so an entry stays honest), and holds `resolve` to an error on that
// line. `engines` narrows an entry to one engine, with the reason the other answers otherwise.
//
// PREVIEW: the same for constructs behind preview features: the engine's preview error (or, for an
// engine that lacks the feature, what it says instead) and `resolve`'s warning on that line.

import type { SemanticCategory } from "../oracle/classes";
import type { EngineVersion } from "../oracle/engines";

export interface SemanticEntry {
  id: string;
  category: SemanticCategory;
  line: number;
  text: string;
  /** Only these engines are held to the entry, with the reason. */
  engines?: { only: EngineVersion; reason: string };
}

const pg = (body: string) => `datasource db {\n  provider = "postgresql"\n}\n\n${body}`;
const mongo = (body: string) => `datasource db {\n  provider = "mongodb"\n}\n\n${body}`;

export const SEMANTIC: readonly SemanticEntry[] = [
  // Names
  {
    id: "names/duplicate-model",
    category: "names",
    line: 8,
    text: pg("model A {\n  id Int @id\n}\nmodel A {\n  id Int @id\n}\n"),
  },
  {
    id: "names/model-and-enum",
    category: "names",
    line: 8,
    text: pg("model A {\n  id Int @id\n}\nenum A {\n  X\n}\n"),
  },
  { id: "names/duplicate-field", category: "names", line: 7, text: pg("model A {\n  id Int @id\n  id String\n}\n") },
  {
    id: "names/duplicate-db-field",
    category: "names",
    line: 8,
    text: pg('model A {\n  id Int @id\n  a Int @map("x")\n  b Int @map("x")\n}\n'),
  },
  {
    id: "names/map-onto-field",
    category: "names",
    line: 7,
    text: pg('model A {\n  id Int @id\n  a Int @map("b")\n  b Int\n}\n'),
  },
  { id: "names/duplicate-value", category: "names", line: 7, text: pg("enum E {\n  A\n  A\n}\n") },
  { id: "names/digit-model", category: "names", line: 5, text: pg("model 1A {\n  id Int @id\n}\n") },
  { id: "names/dash-field", category: "names", line: 7, text: pg("model A {\n  id Int @id\n  a-b Int\n}\n") },
  { id: "names/reserved-model", category: "names", line: 5, text: pg("model PrismaClient {\n  id Int @id\n}\n") },
  { id: "names/reserved-enum", category: "names", line: 5, text: pg("enum async {\n  A\n}\n") },
  { id: "names/scalar-model", category: "names", line: 5, text: pg("model String {\n  id Int @id\n}\n") },
  {
    id: "names/two-datasources",
    category: "names",
    line: 5,
    text: pg('datasource other {\n  provider = "postgresql"\n}\n'),
  },
  {
    id: "names/duplicate-generator",
    category: "names",
    line: 8,
    text: pg('generator g {\n  provider = "x"\n}\ngenerator g {\n  provider = "y"\n}\n'),
  },
  { id: "names/duplicate-ct-field", category: "names", line: 7, text: mongo("type T {\n  a Int\n  a String\n}\n") },
  // Types
  { id: "types/unknown", category: "types", line: 7, text: pg("model A {\n  id Int @id\n  b Nope\n}\n") },
  { id: "types/case", category: "types", line: 7, text: pg("model A {\n  id Int @id\n  b string\n}\n") },
  { id: "types/optional-list", category: "types", line: 7, text: pg("model A {\n  id Int @id\n  b Int[]?\n}\n") },
  {
    id: "types/composite-on-postgres",
    category: "types",
    line: 5,
    text: pg("type T {\n  a Int\n}\nmodel A {\n  id Int @id\n  t T\n}\n"),
  },
  {
    id: "types/relation-in-type",
    category: "types",
    line: 9,
    text: mongo('model A {\n  id String @id @map("_id") @db.ObjectId\n}\ntype T {\n  a A\n}\n'),
  },
  // Attributes
  { id: "attributes/unknown-field", category: "attributes", line: 6, text: pg("model A {\n  id Int @id @nope\n}\n") },
  {
    id: "attributes/unknown-block",
    category: "attributes",
    line: 7,
    text: pg("model A {\n  id Int @id\n  @@nope\n}\n"),
  },
  {
    id: "attributes/twice",
    category: "attributes",
    line: 7,
    text: pg("model A {\n  id Int @id\n  a Int @unique @unique\n}\n"),
  },
  {
    id: "attributes/native-twice",
    category: "attributes",
    line: 7,
    text: pg("model A {\n  id Int @id\n  a String @db.Text @db.VarChar(3)\n}\n"),
  },
  {
    id: "attributes/no-such-argument",
    category: "attributes",
    line: 6,
    text: pg("model A {\n  id Int @id(foo: 1)\n}\n"),
  },
  {
    id: "attributes/missing-argument",
    category: "attributes",
    line: 7,
    text: pg("model A {\n  id Int @id\n  a Int @map()\n}\n"),
  },
  {
    id: "attributes/string-expected",
    category: "attributes",
    line: 6,
    text: pg("model A {\n  id Int @id @map(1)\n}\n"),
  },
  {
    id: "attributes/sort",
    category: "attributes",
    line: 8,
    text: pg("model A {\n  id Int @id\n  a Int\n  @@index([a(sort: Up)])\n}\n"),
  },
  {
    id: "attributes/unnamed-twice",
    category: "attributes",
    line: 7,
    text: pg('model A {\n  id Int @id\n  a Int @map("a", "b")\n}\n'),
  },
  { id: "attributes/no-value", category: "attributes", line: 6, text: pg("model A {\n  id Int @id(map: )\n}\n") },
  {
    id: "attributes/ct-ignore",
    category: "attributes",
    line: 7,
    text: mongo("type T {\n  a Int\n  b Int @ignore\n}\n"),
  },
  { id: "attributes/ct-id", category: "attributes", line: 6, text: mongo("type T {\n  a Int @id\n}\n") },
  {
    id: "attributes/relation-map",
    category: "attributes",
    line: 7,
    text: pg(
      'model A {\n  id Int @id\n  b B @relation(fields: [bId], references: [id]) @map("x")\n  bId Int\n}\nmodel B {\n  id Int @id\n  a A[]\n}\n',
    ),
  },
  {
    id: "attributes/enum-native",
    category: "attributes",
    line: 7,
    text: pg("model A {\n  id Int @id\n  e E @db.Text\n}\nenum E {\n  X\n}\n"),
  },
  {
    id: "attributes/native-prefix",
    category: "attributes",
    line: 7,
    text: pg("model A {\n  id Int @id\n  a String @pg.Text\n}\n"),
  },
  // Keys
  { id: "keys/two-ids", category: "keys", line: 5, text: pg("model A {\n  id Int @id\n  b Int @id\n}\n") },
  {
    id: "keys/id-and-block-id",
    category: "keys",
    line: 5,
    text: pg("model A {\n  id Int @id\n  b Int\n  @@id([id, b])\n}\n"),
  },
  { id: "keys/optional-id", category: "keys", line: 6, text: pg("model A {\n  id Int? @id\n}\n") },
  { id: "keys/no-unique", category: "keys", line: 5, text: pg("model A {\n  a Int\n}\n") },
  { id: "keys/optional-unique-only", category: "keys", line: 5, text: pg("model A {\n  a Int?\n  @@unique([a])\n}\n") },
  {
    id: "keys/unknown-index-field",
    category: "keys",
    line: 7,
    text: pg("model A {\n  id Int @id\n  @@index([nope])\n}\n"),
  },
  { id: "keys/unknown-id-field", category: "keys", line: 7, text: pg("model A {\n  a Int\n  @@id([a, nope])\n}\n") },
  {
    id: "keys/relation-index-field",
    category: "keys",
    line: 9,
    text: pg(
      "model A {\n  id Int @id\n  b B @relation(fields: [bId], references: [id])\n  bId Int\n  @@index([b])\n}\nmodel B {\n  id Int @id\n  a A[]\n}\n",
    ),
  },
  { id: "keys/ct-block-id", category: "keys", line: 7, text: mongo("type T {\n  a Int\n  @@id([a])\n}\n") },
  { id: "keys/ct-block-index", category: "keys", line: 7, text: mongo("type T {\n  a Int\n  @@index([a])\n}\n") },
  { id: "keys/list-id", category: "keys", line: 6, text: pg("model A {\n  id Int[] @id\n}\n") },
  {
    id: "keys/list-in-block-id",
    category: "keys",
    line: 8,
    text: pg("model A {\n  a Int[]\n  b Int\n  @@id([a, b])\n}\n"),
  },
  {
    id: "names/unique-name-is-a-field",
    category: "names",
    line: 5,
    text: pg('model A {\n  id Int @id\n  b Int\n  @@unique([b, id], name: "b")\n}\n'),
  },
  {
    id: "names/id-name-is-a-field",
    category: "names",
    line: 5,
    text: pg('model A {\n  a Int\n  b Int\n  @@id([a, b], name: "a")\n}\n'),
  },
  {
    id: "names/unique-names-twice",
    category: "names",
    line: 9,
    text: pg('model A {\n  id Int @id\n  a Int\n  b Int\n  @@unique([a], name: "x")\n  @@unique([b], name: "x")\n}\n'),
  },
  {
    id: "names/unique-name-characters",
    category: "names",
    line: 9,
    text: pg('model A {\n  id Int @id\n  a Int\n  b Int\n  @@unique([a, b], name: "a-b")\n}\n'),
  },
  {
    id: "types/composite-cycle",
    category: "types",
    line: 6,
    text: mongo('type T {\n  t T\n}\nmodel A {\n  id String @id @map("_id")\n  t T\n}\n'),
  },
  // Defaults
  {
    id: "defaults/string-on-int",
    category: "defaults",
    line: 7,
    text: pg('model A {\n  id Int @id\n  a Int @default("x")\n}\n'),
  },
  {
    id: "defaults/autoincrement-on-string",
    category: "defaults",
    line: 6,
    text: pg("model A {\n  id String @id @default(autoincrement())\n}\n"),
  },
  {
    id: "defaults/now-on-int",
    category: "defaults",
    line: 7,
    text: pg("model A {\n  id Int @id\n  a Int @default(now())\n}\n"),
  },
  {
    id: "defaults/now-args",
    category: "defaults",
    line: 7,
    text: pg("model A {\n  id Int @id\n  a DateTime @default(now(1))\n}\n"),
  },
  {
    id: "defaults/uuid-version",
    category: "defaults",
    line: 6,
    text: pg("model A {\n  id String @id @default(uuid(5))\n}\n"),
  },
  {
    id: "defaults/nanoid-length",
    category: "defaults",
    line: 6,
    text: pg("model A {\n  id String @id @default(nanoid(1))\n}\n"),
  },
  {
    id: "defaults/unknown-function",
    category: "defaults",
    line: 7,
    text: pg("model A {\n  id Int @id\n  a String @default(nope())\n}\n"),
  },
  {
    id: "defaults/sequence-off-cockroach",
    category: "defaults",
    line: 6,
    text: pg("model A {\n  id Int @id @default(sequence())\n}\n"),
  },
  {
    id: "defaults/enum-value",
    category: "defaults",
    line: 7,
    text: pg("model A {\n  id Int @id\n  e E @default(Y)\n}\nenum E {\n  X\n}\n"),
  },
  {
    id: "defaults/boolean",
    category: "defaults",
    line: 7,
    text: pg("model A {\n  id Int @id\n  a Boolean @default(yes)\n}\n"),
  },
  {
    id: "defaults/list-on-scalar",
    category: "defaults",
    line: 7,
    text: pg("model A {\n  id Int @id\n  a Int @default([1])\n}\n"),
  },
  {
    id: "defaults/scalar-on-list",
    category: "defaults",
    line: 7,
    text: pg("model A {\n  id Int @id\n  a Int[] @default(1)\n}\n"),
  },
  {
    id: "defaults/relation",
    category: "defaults",
    line: 7,
    text: pg(
      "model A {\n  id Int @id\n  b B @relation(fields: [bId], references: [id]) @default(1)\n  bId Int\n}\nmodel B {\n  id Int @id\n  a A[]\n}\n",
    ),
  },
  {
    id: "defaults/updated-at",
    category: "defaults",
    line: 7,
    text: pg("model A {\n  id Int @id\n  a Int @updatedAt\n}\n"),
  },
  {
    id: "defaults/dbgenerated-empty",
    category: "defaults",
    line: 7,
    text: pg('model A {\n  id Int @id\n  a Int @default(dbgenerated(""))\n}\n'),
  },
  // Mapping
  {
    id: "mapping/models",
    category: "mapping",
    line: 11,
    text: pg('model A {\n  id Int @id\n}\nmodel B {\n  id Int @id\n\n  @@map("A")\n}\n'),
  },
];

export interface PreviewEntry {
  id: string;
  line: number;
  text: string;
  /** Per engine: `preview` (its preview error), `semantic` (an engine without the feature rejects the construct), `config` (it doesn't know the feature: excluded) or `none` (no error). */
  expect: Record<EngineVersion, "preview" | "semantic" | "config" | "none">;
}

const gen = (features: string) =>
  `generator client {\n  provider        = "prisma-client-js"\n  previewFeatures = [${features}]\n}\n\n`;

export const PREVIEW: readonly PreviewEntry[] = [
  {
    id: "views/without",
    line: 5,
    text: pg("view V {\n  id Int @unique\n}\n"),
    expect: { "6": "preview", "7": "preview" },
  },
  {
    id: "partial-index/without",
    line: 7,
    text: pg('model A {\n  id Int @id\n  @@index([id], where: raw("id > 0"))\n}\n'),
    expect: { "6": "semantic", "7": "preview" },
  },
  {
    id: "partial-index/with",
    line: 12,
    text: gen('"partialIndexes"') + pg('model A {\n  id Int @id\n  @@index([id], where: raw("id > 0"))\n}\n'),
    expect: { "6": "config", "7": "none" },
  },
];
