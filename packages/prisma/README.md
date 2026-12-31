# @parser-kit/prisma

[![npm](https://img.shields.io/npm/v/@parser-kit/prisma.svg)](https://www.npmjs.com/package/@parser-kit/prisma)

A typed [Prisma Schema Language](https://www.prisma.io/docs/orm/prisma-schema) (PSL) parser for JavaScript and
TypeScript, built with [`@parser-kit/core`](https://www.npmjs.com/package/@parser-kit/core). It reads `schema.prisma`
files and schema folders into a span-annotated AST, resolves them to the schema's model with Prisma's own validation
errors, and prints them back, laid out as `prisma format` lays them out. No WASM, no native engine, no file system.

- **The PSL that Prisma 6.19 and 7.10 accept:** `datasource`, `generator`, `model`, `enum`, composite `type` and `view`
  blocks, every field and block attribute (read generically, so a new attribute parses unchanged), native types,
  `Unsupported("…")`, comments and `///` documentation. It is held to Prisma's own schema engine, as Prisma 6.19.3 and
  7.10.1 ship it, by a differential test; the few deliberate [differences](#differences-from-prisma) are listed below.
- **Recovers from errors.** `prismaSchema.diagnose` reports every syntax error and keeps the rest of the schema, for
  editors and linters.
- **Schema folders.** `prismaSchema.parseFiles` reads a `prismaSchemaFolder` from the files you pass it.
- **Resolves, when you ask.** `resolve()`, on its own `@parser-kit/prisma/resolve` entry, reads a schema into its model
  (fields, ids, indexes, defaults, native types, database names and the relations between models, paired and named as
  Prisma pairs and names them) and reports the semantic errors Prisma's engine reports. See [Resolving](#resolving).
- **Prints, too.** `stringify()`, on its own `@parser-kit/prisma/print` entry, writes what `prisma format` writes for
  the same tree, byte for byte. See [Printing](#printing).
- **Typed.** Every block, member and expression is a discriminated union member, exported for `switch (node.type)` or
  `switch (node.kind)`.
- **Small.** About 10.5 KB minified and gzipped, `@parser-kit/core` included, with no other dependencies. The
  `./resolve` entry is about 14 KB and `./print` about 3 KB, each only in bundles that import it.
- **Dual ESM / CommonJS**, with type declarations. Node 18 or later.

## Install

```sh
npm install @parser-kit/prisma
# or
pnpm add @parser-kit/prisma
```

`@parser-kit/core` comes along as a dependency. If you import from it directly (`ParseError` for an `instanceof`
check, `stripSpans`, `createInputStream`), add it to your own dependencies too, in a range that matches the one
`@parser-kit/prisma` declares, so both resolve to the same copy.

## Usage

| Export | What it is |
|---|---|
| `prismaSchema.parse(text)` | Parses a schema into a `PrismaDocument`, or throws a `ParseError` at the first syntax error |
| `prismaSchema.diagnose(text)` | `{ ast, errors }`: every syntax error, and the tree it recovered; never throws |
| `prismaSchema.parseFiles(files)` | Parses a schema folder (`{ path, text }[]`) into `{ files: { path, ast }[] }`, or throws the first error of the first file that has one |
| `prismaSchema.diagnoseFiles(files)` | `{ schema, errors }`, each error a `FileError` (`{ path, error }`) |
| `prismaLexer` | The lexer, comments included, for highlighters; tokens are typed `PrismaTokenType` |
| `resolve(doc)`, `resolve(files)` | From `@parser-kit/prisma/resolve`: `{ model, errors, warnings }`, the schema's `PrismaModel`, its semantic errors and its warnings (preview features) |
| `stringify(doc, options?)` | From `@parser-kit/prisma/print`: the tree as PSL text; throws `NotPrintableError` for a hand-built tree no PSL text gives |

The methods don't use `this`, so `const { parse } = prismaSchema` works. The object is called `prismaSchema` rather
than `prisma`, which apps conventionally give their `PrismaClient`.

```ts
import { prismaSchema } from "@parser-kit/prisma";

const doc = prismaSchema.parse(`
datasource db {
  provider = "postgresql"
}

/// A registered user.
model User {
  id    Int    @id @default(autoincrement())
  email String @unique
  posts Post[]
}

model Post {
  id       Int    @id
  title    String @db.VarChar(200)
  authorId Int
  author   User   @relation(fields: [authorId], references: [id])
}
`);

for (const block of doc.members) {
  if (block.type !== "model") continue;
  const fields = block.members.filter((member) => member.type === "field");
  console.log(block.name.value, fields.map((field) => field.name.value).join(", "));
}
// User id, email, posts
// Post id, title, authorId, author
```

`diagnose` never throws. Its first error is always the one `parse` throws, and the rest of the document is kept: a
bad line is dropped, not its block.

```ts
import { prismaSchema } from "@parser-kit/prisma";

const { ast, errors } = prismaSchema.diagnose("model User {\n  id    Int @id\n  email String @unique(\n}\n\nenum Role {\n  USER\n}\n");
errors.map((error) => error.message);
// ["Expected an argument or \")\" but found a new line (3:23)"]
ast.members.map((block) => block.type);
// ["model", "enum"]
```

An error is core's `ParseError`: `msg`, and `start` and `end` positions (`row` from 1, `col` from 0).

### Schema folders

Prisma merges every `.prisma` file of a schema folder (`prismaSchemaFolder`), with no imports between them. So
`parseFiles` and `diagnoseFiles` take the files themselves; the package never reads a file system. Each file parses on
its own, files keep the order you give, and each error carries its file's `path`. `resolve()` reads them as one
namespace.

```ts
import { prismaSchema } from "@parser-kit/prisma";

const { schema, errors } = prismaSchema.diagnoseFiles([
  { path: "schema/user.prisma", text: "model User {\n  id Int @id\n}\n" },
  { path: "schema/post.prisma", text: "model Post {\n  id Int @id @\n}\n" },
]);
errors.map(({ path, error }) => `${path}: ${error.message}`);
// ["schema/post.prisma: Expected an attribute name but found a new line (2:14)"]
schema.files.map((file) => file.ast.members.length);
// [1, 1]
```

## The AST at a glance

The node types are exported from `@parser-kit/prisma` (`PrismaDocument`, `TopMember`, `Model`, `Field`, `Enum`,
`Expression`, …), with comments in `src/grammar/`.

- **A document** is `{ type: "document", members, span }`. Its members are blocks, discriminated by `type`:
  `"datasource"` and `"generator"` (members are `property` lines, `name = value`), `"model"`, `"view"` and `"type"`
  (one shape, `ModelBlock`: members are `field`s, `blockAttribute`s and comments) and `"enum"` (`enumValue`s,
  `blockAttribute`s and comments), plus top-level `comment`s.
- **A field** has `name`, `fieldType` (`{ kind: "named", name, optional?, list? }`, or `{ kind: "unsupported", value }`
  for `Unsupported("…")`), `attributes`, `documentation` and `comment`. `Type[]?` parses; `resolve()` rejects it, as
  the engine does.
- **Attributes are generic.** `@id`, `@@index([a])` and `@db.VarChar(200)` are all `{ namespace, name, args }`
  (`namespace` is `"db"` in `@db.VarChar`, else `null`; `args` is `null` without parentheses). An argument is
  positional (`name: null`) or named. The grammar knows no attribute names: `resolve()` reads the known ones.
- **Expressions** are discriminated by `kind`: `string` (decoded; the AST keeps no escapes), `number` (with `raw` when
  `value` alone loses the text: `1.50`, `007`), `constant` (a bare path: `true`, `Cascade`, `Desc`), `array`,
  `function` (`env("URL")`, `uuid(7)`) and `object` (`{ a: 1 }`).
- **Comments stay in the tree**, as `prisma format` keeps them. A run of `///` comments directly above a block, field,
  enum value or property is its `documentation`; every other comment is a `comment` member (`doc: true` for `///`,
  `block: true` for `/* … */`), and the one that ends a line is its item's `comment`.
- **Keywords are case-sensitive and never reserved:** a field may be called `model` or `type`, and `Model A` isn't a
  block.
- **Absent fields are `null` or `[]`**; flags are `?: true`, present only when set. Every node has a `span` (`row` from
  1, `col` from 0). Compare trees with `stripSpans` from `@parser-kit/core`.

## Resolving

`resolve()` from `@parser-kit/prisma/resolve` is the semantic pass: it reads a parsed document, or a schema folder
from `parseFiles`, into a `PrismaModel` and reports the errors Prisma's engine reports. It is a separate entry, so a
bundle that only parses leaves it out.

```ts
import { prismaSchema } from "@parser-kit/prisma";
import { resolve } from "@parser-kit/prisma/resolve";

const { model, errors } = resolve(
  prismaSchema.parse(`
model User {
  id    Int    @id
  posts Post[]
}

model Post {
  id       Int    @id
  title    String @db.VarChar(200)
  authorId Int
  author   User   @relation(fields: [authorId], references: [id], onDelete: Cascade)
}
`),
);
errors.length;
// 0
model.relations.map((relation) => `${relation.name}: ${relation.kind}, onDelete ${relation.onDelete}`);
// ["PostToUser: one-to-many, onDelete Cascade"]
model.models[1]!.fields[1]!.nativeType;
// { name: "VarChar", args: ["200"] }
resolve(prismaSchema.parse("model A {\n  id Int @id\n  b  Bee\n}\n")).errors.map((error) => error.message);
// ["Unknown type Bee (3:5)"]
```

- **The model** holds the `datasource` (provider, schemas, relation mode), the `generators`, and the `models`, `views`,
  composite `types` and `enums`, each in source order with its database name (`@map` / `@@map`), `schema`,
  documentation (as the engine's DMMF has it) and `source` (`{ path, span }`; the model holds no AST nodes). A field
  has its `kind` (`scalar`, `enum`, `relation`, `composite` or `unsupported`), `type`, `list`, `optional`, `id`,
  `unique`, `updatedAt`, `ignored`, `default` and `nativeType`; a model its `primaryKey` and `indexes`.
- **Relations** (`model.relations`; a relation field's `relation` is its index there) are paired as Prisma pairs them:
  by name, or by the two models when there is one relation between them. Each has Prisma's name (`@relation("x")`, or
  the two model names sorted and joined by `To`), its kind (one-to-one, one-to-many or many-to-many; an explicit
  many-to-many is two one-to-many relations to its join model), its two `ends` (the referencing side first, with what
  each `@relation` wrote), the referential actions in effect (written, else Prisma's defaults: `onUpdate` Cascade;
  `onDelete` SetNull, or Restrict for a required relation, NoAction on SQL Server with foreign keys), the foreign key's
  `map`, and an implicit many-to-many's `joinTable` (`_` and the name; column A for the first model by name).
- **Errors** are `ParseError`s sorted by position, or for a schema folder `FileError`s in file order: duplicate and
  reserved names, unknown types, unknown or misplaced attributes and arguments, missing or conflicting keys, defaults
  that don't fit their field, database-name clashes, and the relation errors (a missing opposite field, ambiguous or
  wrongly named relations, bad `fields` and `references`, `SetNull` on required fields, and the rules of implicit and
  MongoDB many-to-many relations). A bad item is reported and left out of the model.
- **Warnings** (never errors) mark constructs behind preview features: views, partial indexes (`where:`), shard keys
  and database extensions. Views are modelled; the others are left out.
- The model is only guaranteed consistent when there are no errors: like the engine, `resolve()` stops validating at
  an earlier error or an ambiguous relation.

## What `resolve()` doesn't check

Checks the engine makes that `resolve()` leaves out on purpose:

- native types per connector (which `@db.X` exist and their arguments): `nativeType` is kept as written;
- connector capabilities, apart from composite types outside MongoDB and CockroachDB's `sequence()`: among them, for
  relations, the referential actions a connector allows, `map` without named foreign keys (SQLite, MongoDB), the
  field order of a compound reference (SQL Server), cascade cycles (SQL Server, `relationMode = "prisma"`) and
  multiple cascade paths (SQL Server), which many-to-many relations a connector has (an implicit one on MongoDB keeps
  its `joinTable`, which means nothing there, and a MongoDB-style one elsewhere stays a many-to-many), and MongoDB's native types for relation fields;
- datasource and generator configuration (`url`, `env()`, providers, preview feature names);
- database name lengths and constraint-name clashes per provider, and `lint`'s deprecations;
- the engine's warnings: `SetNull` on a required relation on PostgreSQL with foreign keys (an error elsewhere, which
  `resolve()` reports), and missing indexes on relations with `relationMode = "prisma"`.

`resolve()` differs from the engine in one place, R-1 under [Differences from Prisma](#differences-from-prisma).

Where the engine stops early on one of these (a configuration error, say), it never reaches its model-level
validations; `resolve()` doesn't see that error, so it may report a validation error the engine doesn't.

## Printing

`stringify(tree, { indent, align })` from `@parser-kit/prisma/print` prints a syntax tree as PSL text. With the default
options (`indent: 2`, `align: true`) it writes what `prisma format` writes for the same tree; `indent` takes a number
of spaces or a string of spaces and tabs, and `align: false` writes one space between a body's columns.

```ts
import { prismaSchema } from "@parser-kit/prisma";
import { stringify } from "@parser-kit/prisma/print";

const doc = prismaSchema.parse("model A {\n id Int @id\n  name String?   @unique // the name\n}");
stringify(doc);
// "model A {\n  id   Int     @id\n  name String? @unique // the name\n}\n"
stringify(doc, { indent: "\t", align: false });
// "model A {\n\tid Int @id\n\tname String? @unique // the name\n}\n"
```

A parsed tree prints to text that parses back to the same tree and prints the same text again. A hand-built tree
(spans are optional) prints without blank lines but the ones the layout needs; a value no PSL text could give (a name
with a space, a string with a raw line break) throws `NotPrintableError`, whose `reason` is `bad-name`, `bad-path`,
`bad-number`, `bad-string`, `bad-comment`, `bad-documentation` or `bad-argument`.

### Differences from `prisma format`

`format` edits a schema as well as laying it out; the printer only lays out the tree it is given. So it doesn't sort
field or block attributes, move block attributes to the end of a body, drop a comment after a `{`, rewrite a
`/* … */` comment as `/** … */` lines, drop the `=` of a property with no value, or add missing relation fields. Where
`format` only re-lays a schema out, the printer's output is the same byte for byte, apart from these:

- **F-1. String escapes** (in values and in `Unsupported("…")`). The tree keeps a string's decoded value, so the printer writes `"`, `\`, `\b`, `\f`, `\n`,
  `\r`, `\t` and other control characters as escapes and everything else as is; `format` keeps the string as it was
  written (`\u00e9`, `\/`).
- **F-2. An item on a block's `}` line** (`} // c`, `} generator g {`) stays there. `format` moves it to the next line,
  which a second `format` then separates with a blank line.
- **F-3. Lone `\r` line ends.** Blank lines are read from the tree's spans, which count `\n` only, so such a
  document prints without its blank lines, and with each top-level item after a block on the `}` line.

## How it compares with Prisma's engine

Prisma's own PSL parser and validator is Rust, shipped to Node as WASM (`@prisma/prisma-schema-wasm`, about 3 MB
unpacked). This package is plain TypeScript, and it is checked against that engine, as Prisma 6.19.3 and 7.10.1 ship
it, in its test suite:

- **Acceptance.** On a corpus of hand-written, real-world and Prisma-authored schemas and schema folders, and on
  thousands of mutants of them, `diagnose` reports a syntax error exactly when the engines do, and its first error is
  on their line (and in their file).
- **The model.** On every schema both engines accept, `resolve()` reports no error and its model, projected onto the
  engine's DMMF, equals `get_dmmf`'s. On every schema the engines reject with a semantic error, `resolve()` reports one
  on the engine's line.
- **The printer.** Where `format` only re-lays a schema out, `stringify` matches it byte for byte.

The differences are deliberate and listed below. Error messages differ: the engine's syntax errors say only "This
line is invalid"; this package names what it expected (`Expected a type but found a new line`).

**Speed.** Benchmarked against the engine (Prisma 7.10.1's: `validate`, its parse plus all its validation, and
`get_dmmf`) and [`@mrleebo/prisma-ast`](https://www.npmjs.com/package/@mrleebo/prisma-ast) (a JavaScript PSL parser):
on the test corpus, `parse` is about 1.6–1.9× faster than `validate`; on a generated 17k-line schema it is 1.0–1.4×
faster, and `parse` plus `resolve` is about 14× faster than `get_dmmf` but slower than `validate`. `parse` is 1.3–1.9×
faster than prisma-ast at every size. From a clone of the repository root: `pnpm vitest bench --run packages/prisma/bench`.

**Out of scope:** Prisma 8's own TypeScript PSL front end and anything it adds (Prisma 8 reads `schema.prisma` through
Prisma 7, which this package covers), `prisma.config.ts`, and migrations.

## Differences from Prisma

The parser accepts what the Prisma 6.19.3 and 7.10.1 engines accept, syntactically, apart from these:

- **D-1. Text after a block's `{` on its line** (other than one comment) is a syntax error. The engine drops it
  silently, so `generator g { provider = "x"` loses its property there, and a model's field on that line is lost.
- **D-2. A block comment that starts on a `{` line and runs onto the next** is a syntax error. The engine drops the
  `{` line only up to its first line break, inside the comment, and reads the comment's later lines as schema lines:
  `generator g { /* a` then `  provider = "x" // */` is a valid generator to it, whose comment holds a property.
  Where it rejects such a comment, its first error is the first of those lines that isn't valid PSL, which can be
  later than ours, at the comment's first line break.
- **Where the engines differ, the union.** An object value (`{ a: 1 }`) is read by the 7.10.1 engine and rejected by
  6.19.3's; the parser accepts it.
- **R-1. Composite types that hold themselves.** `resolve()`'s walk for such cycles enters each type once per starting
  field. The engine's walk can loop for ever on a required cycle it enters past its first type
  (`A → B → C → D → C`), and reports a field reached by two paths twice; `resolve()` reports the cycle, once.

## Using with AI coding agents

The [parser-kit repository](https://github.com/DemonHa/parser-kit) is a Claude Code plugin marketplace whose
`parser-kit` plugin includes a `parser-kit-prisma` skill: it teaches a coding agent the workflow, API and pitfalls of
`@parser-kit/prisma`, and points it at this README. In Claude Code:

```sh
/plugin marketplace add DemonHa/parser-kit
/plugin install parser-kit@parser-kit
```

For other agents, and for team setup, see [Using with AI coding agents](https://github.com/DemonHa/parser-kit#using-with-ai-coding-agents).

## Contributing

Run everything from the repository root (`pnpm test`, `pnpm types:check`, `pnpm lint`). The repo-wide workflow is in
[CONTRIBUTING.md](https://github.com/DemonHa/parser-kit/blob/main/CONTRIBUTING.md), the oracle in its "Prisma oracle"
section, and the package's layout and rules in
[`AGENTS.md`](https://github.com/DemonHa/parser-kit/blob/main/packages/prisma/AGENTS.md).

## License

MIT
