// Relations in `resolve()`: pairing, kinds, names, ends, the join table, referential actions and their
// defaults, `Field.relation`, and the relation errors (prisma-engines' parser-database `relations.rs` and
// psl-core's relation validations, at d1b3f377). The engines check most of this through the resolve
// differential (DMMF and verdicts); what neither DMMF nor `validate` shows (the join table, the default
// actions) is pinned here.

import { describe, expect, it } from "vitest";
import { prismaSchema } from "../src/index";
import { type PrismaModel, type ResolvedRelation, resolve } from "../src/resolve/index";

const ds = (provider: string, extra = "") => `datasource db {\n  provider = "${provider}"\n${extra}}\n\n`;
const pg = (body: string) => ds("postgresql") + body;

const run = (text: string) => resolve(prismaSchema.parse(text));
const modelOf = (text: string): PrismaModel => {
  const { model, errors } = run(text);
  expect(errors.map((e) => `${e.start.row}: ${e.msg}`)).toEqual([]);
  return model;
};
const errorsOf = (text: string): string[] => run(text).errors.map((e) => `${e.start.row}: ${e.msg}`);
const rowsOf = (text: string): number[] => run(text).errors.map((e) => e.start.row);
const relationsOf = (text: string): ResolvedRelation[] => modelOf(text).relations;

/** An end as `Model.field`, with its arguments when written. */
const end = (e: ResolvedRelation["ends"][number]) =>
  `${e.model}.${e.field}${e.fields.length > 0 ? `(${e.fields.join(",")} -> ${e.references.join(",")})` : ""}`;
const brief = (r: ResolvedRelation) =>
  `${r.kind} ${r.name}${r.self ? " self" : ""}: ${end(r.ends[0])} / ${end(r.ends[1])}` +
  (r.joinTable === null ? "" : ` table ${r.joinTable}`) +
  (r.onDelete === null ? "" : ` delete ${r.onDelete} update ${r.onUpdate}`);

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

describe("kinds and pairing", () => {
  it("reads a one-to-many from its forward side, the list as its back side", () => {
    expect(relationsOf(pg(USER_POST)).map(brief)).toEqual([
      "one-to-many PostToUser: Post.author(authorId -> id) / User.posts delete Restrict update Cascade",
    ]);
  });

  it("reads a one-to-one: a unique scalar and a single back field", () => {
    const text = pg(`model User {
  id      Int      @id
  profile Profile?
}

model Profile {
  id     Int  @id
  userId Int  @unique
  user   User @relation(fields: [userId], references: [id])
}
`);
    expect(relationsOf(text).map(brief)).toEqual([
      "one-to-one ProfileToUser: Profile.user(userId -> id) / User.profile delete Restrict update Cascade",
    ]);
  });

  it("reads an optional one-to-one from the side with fields, whichever comes first", () => {
    const text = pg(`model A {
  id Int @id
  b  B?
}

model B {
  id  Int  @id
  aId Int? @unique
  a   A?   @relation(fields: [aId], references: [id])
}
`);
    expect(relationsOf(text).map(brief)).toEqual([
      "one-to-one AToB: B.a(aId -> id) / A.b delete SetNull update Cascade",
    ]);
  });

  it("reads an implicit many-to-many, A the first model by name, with its join table", () => {
    const text = pg(`model Tag {
  id    Int    @id
  posts Post[]
}

model Post {
  id   Int   @id
  tags Tag[]
}
`);
    expect(relationsOf(text).map(brief)).toEqual(["many-to-many PostToTag: Post.tags / Tag.posts table _PostToTag"]);
  });

  it("names a join table after an explicit name", () => {
    const text = pg(`model Post {
  id   Int   @id
  tags Tag[] @relation("Tagging")
}

model Tag {
  id    Int    @id
  posts Post[] @relation("Tagging")
}
`);
    expect(relationsOf(text).map((r) => r.joinTable)).toEqual(["_Tagging"]);
  });

  it("orders a self many-to-many's ends by field name", () => {
    const text = pg(`model User {
  id         Int    @id
  following  User[] @relation("Follows")
  followedBy User[] @relation("Follows")
}
`);
    expect(relationsOf(text).map(brief)).toEqual([
      "many-to-many Follows self: User.followedBy / User.following table _Follows",
    ]);
  });

  it("reads an explicit many-to-many as two one-to-many relations to the join model", () => {
    const text = pg(`model Post {
  id   Int       @id
  tags PostTag[]
}

model Tag {
  id    Int       @id
  posts PostTag[]
}

model PostTag {
  postId Int
  tagId  Int
  post   Post @relation(fields: [postId], references: [id])
  tag    Tag  @relation(fields: [tagId], references: [id])

  @@id([postId, tagId])
}
`);
    expect(relationsOf(text).map((r) => `${r.kind} ${r.name}`)).toEqual([
      "one-to-many PostToPostTag",
      "one-to-many PostTagToTag",
    ]);
  });

  it("pairs self-relations by name, and two named relations between one pair of models", () => {
    const text = pg(`model User {
  id        Int    @id
  managerId Int?
  manager   User?  @relation("Reports", fields: [managerId], references: [id])
  reports   User[] @relation("Reports")
  written   Post[] @relation("Written")
  edited    Post[] @relation("Edited")
}

model Post {
  id       Int  @id
  authorId Int
  editorId Int
  author   User @relation("Written", fields: [authorId], references: [id], onDelete: Cascade)
  editor   User @relation("Edited", fields: [editorId], references: [id], onUpdate: NoAction)
}
`);
    expect(relationsOf(text).map(brief)).toEqual([
      "one-to-many Reports self: User.manager(managerId -> id) / User.reports delete SetNull update Cascade",
      "one-to-many Written: Post.author(authorId -> id) / User.written delete Cascade update Cascade",
      "one-to-many Edited: Post.editor(editorId -> id) / User.edited delete Restrict update NoAction",
    ]);
  });

  it("reads a relation to a view", () => {
    const text = `${ds("postgresql")}generator client {\n  provider        = "prisma-client-js"\n  previewFeatures = ["views"]\n}\n\nmodel User {\n  id   Int   @id\n  info Info?\n}\n\nview Info {\n  id     Int  @unique\n  userId Int  @unique\n  user   User @relation(fields: [userId], references: [id])\n}\n`;
    expect(relationsOf(text).map(brief)).toEqual([
      "one-to-one InfoToUser: Info.user(userId -> id) / User.info delete Restrict update Cascade",
    ]);
  });

  it("keeps each end's arity, written actions and source", () => {
    const [relation] = relationsOf(
      pg(USER_POST.replace("references: [id])", 'references: [id], onDelete: SetDefault, map: "fk")')),
    );
    expect(relation!.ends.map((e) => [e.list, e.optional, e.onDelete, e.onUpdate, e.source.span.start.row])).toEqual([
      [false, false, "SetDefault", null, 13],
      [true, false, null, null, 7],
    ]);
    expect(relation!.map).toBe("fk");
    expect(relation!.onDelete).toBe("SetDefault");
  });

  it("indexes each relation field's relation, and gives other fields none", () => {
    const model = modelOf(pg(USER_POST));
    expect(model.models.map((m) => m.fields.map((f) => `${f.name}:${f.relation}`))).toEqual([
      ["id:null", "posts:0"],
      ["id:null", "authorId:null", "author:0"],
    ]);
  });

  it("pairs an explicit AToB with an unnamed field only by name: they don't pair", () => {
    const text = pg(`model A {
  id Int @id
  b  B[]
}

model B {
  id  Int @id
  aId Int
  a   A   @relation("AToB", fields: [aId], references: [id])
}
`);
    // Unpaired, each is missing its opposite. Nor are they ambiguous: each model has one field to the other.
    expect(rowsOf(text)).toEqual([7, 13]);
  });

  it("relates models across a folder's files", () => {
    const files = prismaSchema.parseFiles([
      { path: "a.prisma", text: `${ds("postgresql")}model User {\n  id    Int    @id\n  posts Post[]\n}\n` },
      { path: "b.prisma", text: USER_POST.slice(USER_POST.indexOf("model Post")) },
    ]);
    const { model, errors } = resolve(files);
    expect(errors).toEqual([]);
    expect(model.relations.map((r) => r.ends.map((e) => e.source.path))).toEqual([["b.prisma", "a.prisma"]]);
  });
});

describe("default referential actions", () => {
  const REQUIRED = USER_POST;
  const OPTIONAL = USER_POST.replace("authorId Int\n", "authorId Int?\n").replace(
    "author   User @",
    "author   User? @",
  );
  const actions = (text: string) => {
    const [r] = relationsOf(text);
    return `${r!.onDelete}/${r!.onUpdate}`;
  };

  it.each([
    ["postgresql", "", "Restrict/Cascade"],
    ["cockroachdb", "", "Restrict/Cascade"],
    ["mysql", "", "Restrict/Cascade"],
    ["sqlite", "", "Restrict/Cascade"],
    ["sqlserver", "", "NoAction/Cascade"],
    ["sqlserver", '  relationMode = "prisma"\n', "Restrict/Cascade"],
    ["sqlserver", '  referentialIntegrity = "prisma"\n', "Restrict/Cascade"],
    ["postgresql", '  relationMode = "prisma"\n', "Restrict/Cascade"],
    ["sqlite", '  relationMode = "prisma"\n', "Restrict/Cascade"],
  ])("a required relation on %s%s is %s", (provider, extra, expected) => {
    expect(actions(ds(provider, extra) + REQUIRED)).toBe(expected);
  });

  it("a required relation with no datasource is Restrict/Cascade", () => {
    expect(actions(REQUIRED)).toBe("Restrict/Cascade");
  });

  it("a required relation on MongoDB (relationMode prisma) is Restrict/Cascade", () => {
    const text =
      ds("mongodb") +
      REQUIRED.replace(/Int( +)@id/g, 'String$1@id @map("_id")').replace(/authorId Int/, "authorId String");
    expect(actions(text)).toBe("Restrict/Cascade");
  });

  it.each(["postgresql", "sqlserver"])("an optional relation on %s is SetNull/Cascade", (provider) => {
    expect(actions(ds(provider) + OPTIONAL)).toBe("SetNull/Cascade");
  });

  it("an optional relation field over a required scalar is required", () => {
    const text = ds("sqlserver") + USER_POST.replace("author   User @", "author   User? @");
    expect(actions(text)).toBe("NoAction/Cascade");
  });

  it("reads referentialIntegrity as the relation mode when relationMode is absent", () => {
    const text = `${ds("sqlserver", '  referentialIntegrity = "prisma"\n')}model A {\n  id Int @id\n}\n`;
    expect(modelOf(text).datasource!.relationMode).toBe("prisma");
  });

  it("gives a many-to-many no actions", () => {
    const text = pg("model A {\n  id Int @id\n  b  B[]\n}\n\nmodel B {\n  id Int @id\n  a  A[]\n}\n");
    expect(relationsOf(text).map((r) => [r.onDelete, r.onUpdate])).toEqual([[null, null]]);
  });
});

describe("MongoDB's many-to-many", () => {
  it("reads lists of ids on both sides as an embedded many-to-many, with no join table", () => {
    const text = `${ds("mongodb")}model Post {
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
    expect(relationsOf(text).map(brief)).toEqual([
      "many-to-many PostToTag: Post.tags(tagIds -> id) / Tag.posts(postIds -> id)",
    ]);
  });
});

describe("relation errors", () => {
  it("reports a relation field with no opposite", () => {
    const text = pg(
      "model User {\n  id Int @id\n}\n\nmodel Post {\n  id     Int  @id\n  uid    Int\n  author User @relation(fields: [uid], references: [id])\n}\n",
    );
    expect(rowsOf(text)).toEqual([12]);
    expect(run(text).model.relations).toEqual([]);
  });

  it("reports a lone back field", () => {
    expect(
      rowsOf(pg("model User {\n  id    Int    @id\n  posts Post[]\n}\n\nmodel Post {\n  id Int @id\n}\n")),
    ).toEqual([7]);
  });

  it.each([
    ["unknown fields", "fields: [authorId]", "fields: [nope]"],
    ["relation fields in fields", "fields: [authorId]", "fields: [author]"],
    ["unknown references", "references: [id]", "references: [nope]"],
    ["relation fields in references", "references: [id]", "references: [posts]"],
  ])("reports %s, on the field's line", (_, from, to) => {
    expect(rowsOf(pg(USER_POST.replace(from, to)))).toEqual([13]);
  });

  it("reports fields and references of different lengths", () => {
    expect(rowsOf(pg(USER_POST.replace("references: [id]", "references: [id, id]")))).toEqual([13]);
  });

  it("reports references that aren't a unique criterion", () => {
    const text = pg(
      USER_POST.replace("posts Post[]", "posts Post[]\n  n     Int").replace("references: [id]", "references: [n]"),
    );
    expect(errorsOf(text).map((e) => e.split(":")[0])).toEqual(["14"]);
  });

  it("reports scalar types that differ", () => {
    expect(rowsOf(pg(USER_POST.replace("authorId Int\n", "authorId String\n")))).toEqual([13]);
  });

  it("reports a required relation field over optional scalars", () => {
    expect(rowsOf(pg(USER_POST.replace("authorId Int\n", "authorId Int?\n")))).toEqual([13]);
  });

  it("reports SetNull on required scalars, except on PostgreSQL with foreign keys", () => {
    const body = USER_POST.replace("references: [id])", "references: [id], onDelete: SetNull)");
    expect(rowsOf(ds("mysql") + body)).toEqual([13]);
    expect(rowsOf(ds("postgresql") + body)).toEqual([]);
    expect(rowsOf(ds("postgresql", '  relationMode = "prisma"\n') + body)).toEqual([14]);
  });

  it("reports an unknown referential action on its value", () => {
    expect(rowsOf(pg(USER_POST.replace("references: [id])", "references: [id], onDelete: Explode)")))).toEqual([13]);
  });

  it("reports an empty relation name and an empty map", () => {
    expect(rowsOf(pg(USER_POST.replace("@relation(", '@relation("", ')))).toEqual([13]);
    expect(rowsOf(pg(USER_POST.replace("references: [id])", 'references: [id], map: "")')))).toEqual([13]);
  });

  it("reports a field named twice in fields", () => {
    expect(rowsOf(pg(USER_POST.replace("fields: [authorId]", "fields: [authorId, authorId]")))).toEqual([13]);
  });

  it("reports a one-to-many whose forward side lacks fields or references", () => {
    expect(rowsOf(pg(USER_POST.replace("@relation(fields: [authorId], references: [id])", "")))).toEqual([13, 13]);
  });

  it("reports actions on a one-to-many's back side", () => {
    expect(rowsOf(pg(USER_POST.replace("posts Post[]", "posts Post[] @relation(onDelete: Cascade)")))).toEqual([7]);
  });

  it("reports a one-to-one whose fields aren't unique", () => {
    const text = pg(USER_POST.replace("posts Post[]", "posts Post?"));
    expect(rowsOf(text)).toEqual([13]);
  });

  it("reports a required back side of a one-to-one", () => {
    const text = pg(
      USER_POST.replace("posts Post[]", "posts Post").replace("authorId Int\n", "authorId Int @unique\n"),
    );
    expect(rowsOf(text)).toEqual([7]);
  });

  it("reports fields on both sides of an optional one-to-one, twice, and keeps neither relation", () => {
    const text = pg(`model A {
  id  Int  @id
  bId Int? @unique
  b   B?   @relation(fields: [bId], references: [id])
}

model B {
  id  Int  @id
  aId Int? @unique
  a   A?   @relation(fields: [aId], references: [id])
}
`);
    const { model, errors } = run(text);
    expect([...new Set(errors.map((e) => e.start.row))]).toEqual([8, 14]);
    expect(model.relations).toEqual([]);
    expect(model.models.flatMap((m) => m.fields.filter((f) => f.kind === "relation").map((f) => f.relation))).toEqual([
      null,
      null,
    ]);
  });

  it("leaves out a relation whose @relation doesn't read", () => {
    const { model, errors } = run(pg(USER_POST.replace("fields: [authorId]", "fields: [nope]")));
    expect(errors).not.toEqual([]);
    expect(model.relations).toEqual([]);
    expect(model.models.flatMap((m) => m.fields.map((f) => f.relation))).toEqual([null, null, null, null, null]);
  });

  it("keeps a relation inferred twice once, when an earlier error stops the checks that would drop both", () => {
    const text = pg(`model A {
  id  Int  @id
  bId Int? @unique
  b   B?   @relation(fields: [bId], references: [id])
}

model B {
  id  Int  @id
  aId Int? @unique
  a   A?   @relation(fields: [aId], references: [id])
  x   Nope
}
`);
    const { model, errors } = run(text);
    expect(errors.map((e) => e.start.row)).toEqual([15]);
    expect(model.relations.map((r) => r.ends.map((e) => `${e.model}.${e.field}`))).toEqual([["A.b", "B.a"]]);
    expect(model.models.flatMap((m) => m.fields.filter((f) => f.kind === "relation").map((f) => f.relation))).toEqual([
      0, 0,
    ]);
  });

  it("reports references on both sides of a one-to-one, which keeps the engine from its mix-up check", () => {
    const text = pg(`model A {
  id Int @id
  b  B?  @relation(references: [id])
}

model B {
  id  Int  @id
  aId Int? @unique
  a   A?   @relation(fields: [aId], references: [id])
}
`);
    expect(errorsOf(text)).toEqual([
      "7: Both B.a and A.b give references: give them on one side only",
      "13: Both B.a and A.b give references: give them on one side only",
    ]);
  });

  it("reports ambiguous relations between two models", () => {
    const text = pg(`model User {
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
`);
    expect(rowsOf(text)).toEqual([7]);
  });

  it("reports two fields of a model under one explicit name to another model", () => {
    const text = pg(`model User {
  id      Int    @id
  written Post[] @relation("X")
  edited  Post[] @relation("X")
}

model Post {
  id       Int  @id
  authorId Int
  author   User @relation("X", fields: [authorId], references: [id])
}
`);
    expect(rowsOf(text)).toEqual([7]);
  });

  it("reports an unnamed self-relation", () => {
    const text = pg(
      "model User {\n  id        Int    @id\n  managerId Int?\n  manager   User?  @relation(fields: [managerId], references: [id])\n  reports   User[]\n}\n",
    );
    expect(rowsOf(text)).toEqual([8]);
  });

  it("reports an explicit AToB next to an unnamed field as ambiguous", () => {
    const text = pg(`model A {
  id Int @id
  x  B[] @relation("AToB")
  y  B[]
}

model B {
  id  Int @id
  aId Int
  a   A   @relation("AToB", fields: [aId], references: [id])
}
`);
    expect(rowsOf(text)).toEqual([7]);
  });

  it("stops every later validation at an ambiguity, as the engine does", () => {
    const ambiguous = `model User {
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
    // A later model with no unique criterion is not reported.
    expect(rowsOf(pg(`${ambiguous}\nmodel Later {\n  a Int\n}\n`))).toEqual([7]);
    // Nor is the ambiguous field's own clash with a key's client name, which the engine checks after it.
    const clash = ambiguous.replace(
      "  edited  Post[]\n}",
      '  edited  Post[]\n  a       Int\n  b       Int\n\n  @@unique([a, b], name: "written")\n}',
    );
    expect(rowsOf(pg(clash))).toEqual([7]);
    // Without the ambiguity, the clash is reported (on the model).
    expect(
      rowsOf(
        pg(
          clash
            .replace("  edited  Post[]\n", "")
            .replace("  editorId Int\n", "")
            .replace("  editor   User @relation(fields: [editorId], references: [id])\n", ""),
        ),
      ),
    ).toEqual([5]);
  });

  it("reports a relation field whose related model is ignored, unless it is ignored too", () => {
    const text = pg(USER_POST.replace("posts Post[]\n}", "posts Post[]\n\n  @@ignore\n}"));
    expect(rowsOf(text)).toEqual([15]);
    expect(
      rowsOf(
        pg(
          USER_POST.replace("posts Post[]\n}", "posts Post[]\n\n  @@ignore\n}").replace(
            "references: [id])",
            "references: [id]) @ignore",
          ),
        ),
      ),
    ).toEqual([]);
  });

  it("reports an implicit many-to-many whose model has no single @id, and actions on it", () => {
    const noId = pg(
      "model A {\n  x Int\n  y Int\n  b B[]\n\n  @@id([x, y])\n}\n\nmodel B {\n  id Int @id\n  a  A[]\n}\n",
    );
    // On the field whose related model has no single id: B.a.
    expect(rowsOf(noId)).toEqual([15]);
    const actions = pg(
      "model A {\n  id Int @id\n  b  B[] @relation(onDelete: Cascade)\n}\n\nmodel B {\n  id Int @id\n  a  A[]\n}\n",
    );
    expect(rowsOf(actions)).toEqual([7]);
  });

  it("reports nothing on a valid schema's relations", () => {
    expect(errorsOf(pg(USER_POST))).toEqual([]);
  });
});
