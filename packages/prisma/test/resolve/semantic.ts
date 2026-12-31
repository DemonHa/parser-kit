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

const ds = (provider: string) => `datasource db {\n  provider = "${provider}"\n}\n\n`;
const gen = (features: string) =>
  `generator client {\n  provider        = "prisma-client-js"\n  previewFeatures = [${features}]\n}\n\n`;

const USER_POST = `model User {
  id    Int    @id
  posts Post[]
}

model Post {
  id       Int  @id
  authorId Int
  author   User @relation(fields: [authorId], references: [id])
}
`;

const ONE_TO_ONE = `model User {
  id      Int      @id
  profile Profile?
}

model Profile {
  id     Int  @id
  userId Int  @unique
  user   User @relation(fields: [userId], references: [id])
}
`;

const AMBIGUOUS = `model User {
  id      Int    @id
  written Post[]
  edited  Post[]
}

model Post {
  id       Int  @id
  authorId Int
  editorId Int
  author   User @relation(fields: [authorId], references: [id])
  editor   User @relation(fields: [editorId], references: [id])
}
`;

const MONGO_M2M = `model Post {
  id     String   @id @default(auto()) @map("_id") @db.ObjectId
  tagIds String[] @db.ObjectId
  tags   Tag[]    @relation(fields: [tagIds], references: [id])
}

model Tag {
  id      String   @id @default(auto()) @map("_id") @db.ObjectId
  postIds String[] @db.ObjectId
  posts   Post[]   @relation(fields: [postIds], references: [id])
}
`;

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
  // Relations. USER_POST: User.posts (line 7) and Post.author (line 13).
  {
    id: "relations/missing-opposite",
    category: "relations",
    line: 13,
    text: pg(USER_POST.replace("  posts Post[]\n", "  n     Int\n")),
  },
  {
    id: "relations/lone-back",
    category: "relations",
    line: 7,
    text: pg("model User {\n  id    Int    @id\n  posts Post[]\n}\n\nmodel Post {\n  id Int @id\n}\n"),
  },
  {
    id: "relations/unknown-fields",
    category: "relations",
    line: 13,
    text: pg(USER_POST.replace("fields: [authorId]", "fields: [nope]")),
  },
  {
    id: "relations/relation-in-fields",
    category: "relations",
    line: 13,
    text: pg(USER_POST.replace("fields: [authorId]", "fields: [author]")),
  },
  {
    id: "relations/unknown-references",
    category: "relations",
    line: 13,
    text: pg(USER_POST.replace("references: [id]", "references: [nope]")),
  },
  {
    id: "relations/relation-in-references",
    category: "relations",
    line: 13,
    text: pg(USER_POST.replace("references: [id]", "references: [posts]")),
  },
  {
    id: "keys/relation-field-twice",
    category: "keys",
    line: 13,
    text: pg(
      USER_POST.replace("fields: [authorId]", "fields: [authorId, authorId]").replace(
        "references: [id]",
        "references: [id, id]",
      ),
    ),
  },
  {
    id: "relations/lengths",
    category: "relations",
    line: 16,
    text: pg(
      USER_POST.replace("posts Post[]", "posts Post[]\n  n     Int\n\n  @@unique([id, n])").replace(
        "references: [id]",
        "references: [id, n]",
      ),
    ),
  },
  {
    id: "relations/references-not-unique",
    category: "relations",
    line: 14,
    text: pg(
      USER_POST.replace("posts Post[]", "posts Post[]\n  n     Int").replace("references: [id]", "references: [n]"),
    ),
  },
  {
    id: "relations/types-differ",
    category: "relations",
    line: 13,
    text: pg(USER_POST.replace("authorId Int\n", "authorId String\n")),
  },
  {
    id: "relations/required-over-optional",
    category: "relations",
    line: 13,
    text: pg(USER_POST.replace("authorId Int\n", "authorId Int?\n")),
  },
  {
    id: "relations/set-null-required",
    category: "relations",
    line: 13,
    text: ds("mysql") + USER_POST.replace("references: [id])", "references: [id], onDelete: SetNull)"),
  },
  {
    id: "relations/unknown-action",
    category: "relations",
    line: 13,
    text: pg(USER_POST.replace("references: [id])", "references: [id], onDelete: Explode)")),
  },
  {
    id: "relations/empty-name",
    category: "relations",
    line: 13,
    text: pg(USER_POST.replace("@relation(", '@relation("", ')),
  },
  {
    id: "relations/empty-map",
    category: "relations",
    line: 13,
    text: pg(USER_POST.replace("references: [id])", 'references: [id], map: "")')),
  },
  {
    id: "relations/one-to-many-without-arguments",
    category: "relations",
    line: 13,
    text: pg(USER_POST.replace(" @relation(fields: [authorId], references: [id])", "")),
  },
  {
    id: "relations/one-to-many-back-actions",
    category: "relations",
    line: 7,
    text: pg(USER_POST.replace("posts Post[]", "posts Post[] @relation(onDelete: Cascade)")),
  },
  {
    id: "relations/one-to-many-back-fields",
    category: "relations",
    line: 8,
    text: pg(
      USER_POST.replace(
        "  id    Int    @id\n  posts Post[]",
        "  id    Int    @id\n  n     Int\n  posts Post[] @relation(fields: [n], references: [id])",
      ),
    ),
  },
  {
    id: "relations/one-to-one-not-unique",
    category: "relations",
    line: 13,
    text: pg(USER_POST.replace("posts Post[]", "posts Post?")),
  },
  {
    id: "relations/one-to-one-required-back",
    category: "relations",
    line: 7,
    text: pg(USER_POST.replace("posts Post[]", "posts Post").replace("authorId Int\n", "authorId Int @unique\n")),
  },
  {
    id: "relations/one-to-one-fields-on-both",
    category: "relations",
    line: 8,
    text: pg(
      "model A {\n  id  Int  @id\n  bId Int? @unique\n  b   B?   @relation(fields: [bId], references: [id])\n}\n\nmodel B {\n  id  Int  @id\n  aId Int? @unique\n  a   A?   @relation(fields: [aId], references: [id])\n}\n",
    ),
  },
  {
    id: "relations/one-to-one-no-fields",
    category: "relations",
    line: 7,
    text: pg("model A {\n  id Int @id\n  b  B?\n}\n\nmodel B {\n  id Int @id\n  a  A?\n}\n"),
  },
  {
    id: "relations/one-to-one-actions-on-both",
    category: "relations",
    line: 7,
    text: pg(
      ONE_TO_ONE.replace("profile Profile?", "profile Profile? @relation(onDelete: Cascade)").replace(
        "references: [id])",
        "references: [id], onUpdate: Cascade)",
      ),
    ),
  },
  {
    id: "relations/one-to-one-back-actions",
    category: "relations",
    line: 7,
    text: pg(ONE_TO_ONE.replace("profile Profile?", "profile Profile? @relation(onDelete: Cascade)")),
  },
  {
    id: "relations/one-to-one-mixup",
    category: "relations",
    line: 7,
    text: pg(
      ONE_TO_ONE.replace("profile Profile?", "profile Profile? @relation(references: [userId])").replace(
        ", references: [id])",
        ")",
      ),
    ),
  },
  {
    id: "relations/one-to-one-wrong-side",
    category: "relations",
    line: 8,
    text: pg(
      "model User {\n  id      Int      @id\n  pid     Int?     @unique\n  profile Profile? @relation(fields: [pid], references: [id])\n}\n\nmodel Profile {\n  id   Int  @id\n  user User\n}\n",
    ),
  },
  { id: "relations/ambiguous", category: "relations", line: 7, text: pg(AMBIGUOUS) },
  {
    id: "relations/wrongly-named",
    category: "relations",
    line: 7,
    text: pg(
      'model User {\n  id      Int    @id\n  written Post[] @relation("X")\n  edited  Post[] @relation("X")\n}\n\nmodel Post {\n  id       Int  @id\n  authorId Int\n  author   User @relation("X", fields: [authorId], references: [id])\n}\n',
    ),
  },
  {
    id: "relations/self-unnamed",
    category: "relations",
    line: 8,
    text: pg(
      "model User {\n  id        Int    @id\n  managerId Int?\n  manager   User?  @relation(fields: [managerId], references: [id])\n  reports   User[]\n}\n",
    ),
  },
  {
    id: "relations/self-three-named",
    category: "relations",
    line: 8,
    text: pg(
      'model User {\n  id        Int    @id\n  managerId Int?\n  manager   User?  @relation("R", fields: [managerId], references: [id])\n  reports   User[] @relation("R")\n  others    User[] @relation("R")\n}\n',
    ),
  },
  {
    id: "relations/explicit-generated-name",
    category: "relations",
    line: 7,
    text: pg(
      'model A {\n  id Int @id\n  x  B[] @relation("AToB")\n  y  B[]\n}\n\nmodel B {\n  id  Int @id\n  aId Int\n  a   A   @relation("AToB", fields: [aId], references: [id])\n}\n',
    ),
  },
  {
    id: "relations/ignored-target",
    category: "relations",
    line: 15,
    text: pg(USER_POST.replace("posts Post[]\n}", "posts Post[]\n\n  @@ignore\n}")),
  },
  {
    id: "relations/many-to-many-no-single-id",
    category: "relations",
    line: 15,
    text: pg("model A {\n  x Int\n  y Int\n  b B[]\n\n  @@id([x, y])\n}\n\nmodel B {\n  id Int @id\n  a  A[]\n}\n"),
  },
  {
    id: "relations/many-to-many-references-not-id",
    category: "relations",
    line: 7,
    text: pg(
      "model A {\n  id Int @id\n  b  B[] @relation(references: [n])\n}\n\nmodel B {\n  id Int @id\n  n  Int @unique\n  a  A[]\n}\n",
    ),
  },
  {
    id: "relations/many-to-many-actions",
    category: "relations",
    line: 7,
    text: pg(
      "model A {\n  id Int @id\n  b  B[] @relation(onDelete: Cascade)\n}\n\nmodel B {\n  id Int @id\n  a  A[]\n}\n",
    ),
  },
  {
    id: "relations/many-to-many-view",
    category: "relations",
    line: 12,
    text: gen('"views"') + pg("model A {\n  id Int @id\n  b  B[]\n}\n\nview B {\n  id Int @unique\n  a  A[]\n}\n"),
  },
  {
    id: "relations/mongodb-one-reference",
    category: "relations",
    line: 8,
    text: mongo(
      MONGO_M2M.replace(
        "tags   Tag[]    @relation(fields: [tagIds], references: [id])",
        "tags   Tag[]    @relation(fields: [tagIds])",
      ),
    ),
  },
  {
    id: "relations/mongodb-references-id",
    category: "relations",
    line: 8,
    text: mongo(
      MONGO_M2M.replace(
        "  postIds String[] @db.ObjectId\n",
        "  postIds String[] @db.ObjectId\n  code    String   @unique @db.ObjectId\n",
      ).replace("references: [id])\n}\n\nmodel Tag", "references: [code])\n}\n\nmodel Tag"),
    ),
  },
  {
    id: "relations/mongodb-list-type",
    category: "relations",
    line: 8,
    text: mongo(MONGO_M2M.replace("tagIds String[] @db.ObjectId", "tagIds String   @db.ObjectId")),
  },
  {
    id: "relations/mongodb-actions",
    category: "relations",
    line: 8,
    text: mongo(
      MONGO_M2M.replace("references: [id])\n}\n\nmodel Tag", "references: [id], onDelete: Cascade)\n}\n\nmodel Tag"),
    ),
  },
  {
    id: "relations/self-three-unnamed",
    category: "relations",
    line: 7,
    text: pg("model User {\n  id Int   @id\n  a  User?\n  b  User?\n  c  User?\n}\n"),
  },
  {
    id: "relations/one-to-one-mixup-references-forward",
    category: "relations",
    line: 13,
    text: pg(
      "model User {\n  id      Int      @id\n  pid     Int?     @unique\n  profile Profile? @relation(fields: [pid])\n}\n\nmodel Profile {\n  id   Int  @id\n  user User @relation(references: [id])\n}\n",
    ),
  },
  {
    id: "relations/mongodb-one-field",
    category: "relations",
    line: 8,
    text: mongo(MONGO_M2M.replace("@relation(fields: [tagIds], references: [id])", "@relation(references: [id])")),
  },
  {
    id: "relations/many-to-many-references-only",
    category: "relations",
    line: 7,
    text: pg(
      "model A {\n  id Int @id\n  b  B[] @relation(references: [id])\n}\n\nmodel B {\n  id Int @id\n  a  A[]\n}\n",
    ),
  },
  {
    id: "relations/one-to-one-no-references",
    category: "relations",
    line: 7,
    text: pg(
      "model A {\n  id Int @id\n  b  B?\n}\n\nmodel B {\n  id  Int  @id\n  aId Int? @unique\n  a   A?   @relation(fields: [aId])\n}\n",
    ),
  },
  {
    id: "relations/one-to-one-references-on-both",
    category: "relations",
    line: 7,
    text: pg(
      "model A {\n  id Int @id\n  b  B?  @relation(references: [id])\n}\n\nmodel B {\n  id  Int  @id\n  aId Int? @unique\n  a   A?   @relation(fields: [aId], references: [id])\n}\n",
    ),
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
