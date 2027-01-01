# @parser-kit/prisma recipes

Every block here is type-checked and run by the repository's tests, and each `// →` comment is asserted. They target the API marked (since 0.1.0) in [SKILL.md](../SKILL.md).

## List models and their fields

```ts
import { type Field, type Model, prismaSchema } from "@parser-kit/prisma";

const doc = prismaSchema.parse(`
model User {
  id    Int     @id @default(autoincrement())
  email String  @unique
  name  String?
  posts Post[]
}

model Post {
  id       Int  @id
  authorId Int
  author   User @relation(fields: [authorId], references: [id])
}
`);

const models = doc.members.filter((member): member is Model => member.type === "model");
const fields = (model: Model) => model.members.filter((member): member is Field => member.type === "field");
const describe = (field: Field) => {
  const type = field.fieldType.kind === "named" ? field.fieldType.name : `Unsupported(${field.fieldType.value})`;
  return `${field.name.value}: ${type}${field.fieldType.list ? "[]" : ""}${field.fieldType.optional ? "?" : ""}`;
};
models.map((model) => model.name.value); // → ["User", "Post"]
fields(models[0]!).map(describe); // → ["id: Int", "email: String", "name: String?", "posts: Post[]"]
```

## Read attributes off the tree

Attributes are generic: the namespace, the name and the arguments as written.

```ts
import { type Expression, type Field, prismaSchema } from "@parser-kit/prisma";

const doc = prismaSchema.parse('model A {\n  id    String @id @default(uuid(7))\n  title String @db.VarChar(200) @map("post_title")\n}\n');
const block = doc.members[0]!;
const title = block.type === "model" ? (block.members[1] as Field) : null;

const show = (value: Expression | null): string => {
  if (value === null) return "";
  switch (value.kind) {
    case "string":
      return JSON.stringify(value.value);
    case "number":
      return value.raw ?? String(value.value);
    case "constant":
      return value.value;
    case "array":
      return `[${value.items.map(show).join(", ")}]`;
    case "function":
      return `${value.name}(${value.args.map((arg) => show(arg.value)).join(", ")})`;
    case "object":
      return "{…}";
  }
};
title?.attributes.map((a) => `${a.namespace ?? ""}${a.namespace ? "." : ""}${a.name}(${(a.args ?? []).map((arg) => show(arg.value)).join(", ")})`); // → ["db.VarChar(200)", 'map("post_title")']
```

## Report every syntax error

```ts
import { prismaSchema } from "@parser-kit/prisma";

const { ast, errors } = prismaSchema.diagnose("model User {\n  id Int @id\n  email\n}\n\nenum Role {\n  USER\n}\n");
errors.map((error) => [error.start.row, error.msg]); // → [[3, "Expected a type but found a new line"]]
ast.members.map((block) => block.type); // → ["model", "enum"]
prismaSchema.parse("model User {\n  email\n}\n"); // throws: Expected a type but found a new line
```

## A schema folder

```ts
import { type PrismaSourceFile, prismaSchema } from "@parser-kit/prisma";
import { resolve } from "@parser-kit/prisma/resolve";

// Read every .prisma file of the folder yourself: the package never touches the file system.
const files: PrismaSourceFile[] = [
  { path: "schema/user.prisma", text: "model User {\n  id    Int    @id\n  posts Post[]\n}\n" },
  { path: "schema/post.prisma", text: "model Post {\n  id     Int  @id\n  userId Int\n  user   User @relation(fields: [userId], references: [id])\n}\n" },
];
const schema = prismaSchema.parseFiles(files);
const { model, errors } = resolve(schema);
errors; // → []
model.relations.map((relation) => relation.name); // → ["PostToUser"]
model.models.map((m) => m.source.path); // → ["schema/user.prisma", "schema/post.prisma"]

const broken = prismaSchema.diagnoseFiles([...files, { path: "schema/bad.prisma", text: "model {\n" }]);
broken.errors.map(({ path, error }) => [path, error.msg]); // → [["schema/bad.prisma", "Expected a name but found \"{\""]]
```

## Resolve relations and errors

```ts
import { prismaSchema } from "@parser-kit/prisma";
import { type PrismaModel, resolve } from "@parser-kit/prisma/resolve";

const { model, errors, warnings } = resolve(
  prismaSchema.parse(`
datasource db {
  provider = "postgresql"
}

model Post {
  id     Int   @id
  tags   Tag[]
  userId Int
  user   User  @relation(fields: [userId], references: [id])
}

model Tag {
  id    Int    @id
  posts Post[]
}

model User {
  id    Int    @id
  email String @unique @map("email_address")
  posts Post[]
}
`),
);
errors; // → []
warnings; // → []
const summary = (m: PrismaModel) => m.relations.map((r) => `${r.name} ${r.kind} ${r.ends[0].model}.${r.ends[0].field} ${r.joinTable ?? r.onDelete}`);
summary(model); // → ["PostToTag many-to-many Post.tags _PostToTag", "PostToUser one-to-many Post.user Restrict"]
model.models[2]!.fields[1]!.dbName; // → "email_address"
model.datasource?.provider; // → "postgresql"

const bad = resolve(prismaSchema.parse("model A {\n  id Int @id\n  b  B\n}\n"));
bad.errors.map((error) => error.message); // → ["Unknown type B (3:5)"]
```

## Print, or rewrite and print

`stringify` lays a tree out as `prisma format` does. To rewrite a schema, edit the parsed tree and print it.

```ts
import { prismaSchema } from "@parser-kit/prisma";
import { NotPrintableError, type StringifyOptions, stringify } from "@parser-kit/prisma/print";

const doc = prismaSchema.parse("model user {\n id Int @id\n  name String? // shown\n}");
stringify(doc); // → "model user {\n  id   Int     @id\n  name String? // shown\n}\n"
const options: StringifyOptions = { indent: "\t", align: false };
stringify(doc, options); // → "model user {\n\tid Int @id\n\tname String? // shown\n}\n"

// Rename the model: blank lines come from spans, so edits keep the layout.
const block = doc.members[0]!;
if (block.type === "model") block.name.value = "User";
stringify(doc).split("\n")[0]; // → "model User {"

// A name PSL can't hold throws, with a stable reason.
if (block.type === "model") block.name.value = "two words";
const reason = (() => {
  try {
    stringify(doc);
    return null;
  } catch (error) {
    return error instanceof NotPrintableError ? error.reason : null;
  }
})();
reason; // → "bad-name"
```

## Highlight with the lexer

`prismaLexer` emits every token, comments included. Keywords are `ident` tokens (they are contextual), and line breaks are `punc` tokens (PSL is line-oriented).

```ts
import { createInputStream } from "@parser-kit/core";
import { type PrismaTokenType, prismaLexer } from "@parser-kit/prisma";

const tokens: [PrismaTokenType, string][] = [];
const stream = prismaLexer.tokenize(createInputStream("id Int @id // key\n/// doc"));
for (let token = stream.next(); token; token = stream.next()) tokens.push([token.type, token.value]);
tokens; // → [["ident", "id"], ["ident", "Int"], ["punc", "@"], ["ident", "id"], ["comment", " key"], ["punc", "\n"], ["docComment", " doc"]]
```

## Check a FileError

```ts
import { ParseError } from "@parser-kit/core";
import { type FileError, type PrismaSchemaFiles, prismaSchema } from "@parser-kit/prisma";

const { schema, errors }: { schema: PrismaSchemaFiles; errors: FileError[] } = prismaSchema.diagnoseFiles([{ path: "a.prisma", text: "model A {\n  id Int @\n}\n" }]);
errors[0]?.error instanceof ParseError; // → true
schema.files.map((file) => file.path); // → ["a.prisma"]
```
