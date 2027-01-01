---
name: parser-kit-prisma
description: "Parse Prisma schemas (schema.prisma, the Prisma Schema Language) in JavaScript/TypeScript with @parser-kit/prisma, without Prisma's WASM engine: datasource, generator, model, enum, type and view blocks and every attribute to a typed, span-annotated AST with comments, error recovery for editors, schema folders, a lexer for highlighting, resolve() to the schema's model (relations included) with Prisma's validation errors, and stringify() to print a tree as prisma format does. Use when the project depends on @parser-kit/prisma or the user wants to read, lint, convert or rewrite Prisma schemas in code."
license: MIT
metadata:
  package: "@parser-kit/prisma"
  package-version: "0.1.1"
---

# Using @parser-kit/prisma

`@parser-kit/prisma` (since 0.1.0) is a typed Prisma Schema Language (PSL) parser built on `@parser-kit/core`. It reads the PSL that Prisma 6.19 and 7.10 accept and returns a **syntax tree**, comments included, in which nothing is resolved. A second entry, `@parser-kit/prisma/resolve`, reads a tree into the schema's model and reports Prisma's validation errors, and a third, `@parser-kit/prisma/print`, prints a tree back as `prisma format` lays it out. It is held to Prisma's own engine by a differential test, and needs no WASM, engine binary or file system.

## Read first

- **`node_modules/@parser-kit/prisma/README.md`** documents the installed version: the AST, resolving, printing, and the differences from Prisma's engine and from `prisma format`. When it and this skill disagree, the README wins. The installed version is in `node_modules/@parser-kit/prisma/package.json`.
- The node types, with comments, are in `node_modules/@parser-kit/prisma/src/grammar/` (one module per construct); the resolved model's in `src/resolve/model.ts`.
- Tested, runnable examples: [references/recipes.md](references/recipes.md).

## The API

| Export | What it is |
|---|---|
| `prismaSchema.parse(text)` (since 0.1.0) | A `PrismaDocument` (`{ type: "document", members, span }`), or throws the first `ParseError` |
| `prismaSchema.diagnose(text)` (since 0.1.0) | `{ ast: PrismaDocument, errors: ParseError[] }`; recovers and never throws |
| `prismaSchema.parseFiles(files)` (since 0.1.0) | A schema folder (`prismaSchemaFolder`) from the files you pass (`PrismaSourceFile[]`, `{ path, text }`; the package reads no files): `PrismaSchemaFiles`, `{ files: PrismaFile[] }` with `{ path, ast }`, or throws the first error of the first file that has one |
| `prismaSchema.diagnoseFiles(files)` (since 0.1.0) | `{ schema: PrismaSchemaFiles, errors: FileError[] }`, each error `{ path, error }` |
| `prismaLexer` (since 0.1.0) | The lexer, comments included, for highlighters; tokens are typed `PrismaTokenType` |
| AST types (since 0.1.0) | `PrismaDocument`, `TopMember`, `Datasource`, `Generator`, `Model`, `View`, `CompositeType`, `Enum`, `Field`, `FieldAttribute`, `BlockAttribute`, `Expression`, `Comment`, … (type-only) |
| `resolve(doc)`, `resolve(files)` (since 0.1.0) | From `@parser-kit/prisma/resolve`: `{ model: PrismaModel, errors, warnings }`; `ParseError`s for a document, `FileError`s for a folder; never throws |
| `stringify(doc, options?)` (since 0.1.0) | From `@parser-kit/prisma/print`: PSL text, as `prisma format` writes it; `StringifyOptions` are `indent` and `align`; throws `NotPrintableError` (with a `reason`) for a hand-built tree no PSL text gives |

The object is `prismaSchema`, not `prisma` (apps name their `PrismaClient` `prisma`). Its methods don't use `this`, so `const { parse } = prismaSchema` works. `ParseError`, `stripSpans` and `createInputStream` come from `@parser-kit/core`; if you import them, add `@parser-kit/core` to your dependencies in a range that matches the one `@parser-kit/prisma` declares, so `instanceof ParseError` sees one class.

## Workflow

1. **`prismaSchema.parse` for trusted input, `prismaSchema.diagnose` for editors.** `diagnose` reports every syntax error and keeps the rest; its first error is the one `parse` throws.
2. **Schema folders: pass every `.prisma` file** of the folder to `prismaSchema.parseFiles` (read them yourself, in the order you want errors reported). Prisma merges them; there are no imports.
3. **Walk `doc.members` with `switch (member.type)`**: `"datasource"`, `"generator"`, `"model"`, `"view"`, `"type"` (a composite type), `"enum"` and `"comment"`. Model, view and type bodies hold `"field"`, `"blockAttribute"` and `"comment"` members; enum bodies `"enumValue"`, `"blockAttribute"` and `"comment"`; config blocks `"property"` and `"comment"`.
4. **Need what the schema means** (which type is a model or an enum, ids, indexes, defaults, the relations and their names, database names) **or Prisma's validation errors? Call `resolve()`** rather than reading attributes off the tree yourself.
5. **Test** with `stripSpans` from `@parser-kit/core` when comparing nodes.

## AST conventions that trip agents

- **Attributes are generic.** `@id`, `@default(now())`, `@@index([a, b])` and `@db.VarChar(200)` are all `{ type: "fieldAttribute" | "blockAttribute", namespace, name, args }`: `namespace` is `"db"` in `@db.VarChar` and `null` otherwise; `args` is `null` without parentheses and `[]` for `()`. An argument is `{ name: Name | null, value }`, positional when `name` is null. The parser knows no attribute names, so an unknown one parses; `resolve()` reports it.
- **A field's type** is `fieldType`: `{ kind: "named", name, optional?: true, list?: true }`, or `{ kind: "unsupported", value }` for `Unsupported("…")`. The tree doesn't know whether `name` is a scalar, an enum or a model: `resolve()` does (`kind` on a resolved field).
- **Expressions** are discriminated by `kind`: `string` (decoded), `number` (`raw` when the text isn't `String(value)`: `1.50`), `constant` (a bare word or path: `true`, `Cascade`, `Desc`), `array`, `function` (`autoincrement()`, `env("URL")`) and `object`.
- **Comments are in the tree.** A run of `///` lines directly above an item is its `documentation` (`Comment[]`); other comments are `{ type: "comment", text, doc?, block? }` members, and the comment ending a line is its item's `comment`. `resolve()`'s `documentation` is the engine's string, which differs (it also reads `///` runs across blank lines).
- **Keywords are case-sensitive and never reserved**: a field may be called `model`; `Model A {}` is an error.
- **PSL is line-oriented**: one member per line, `{` ends its line (only a comment may follow), `}` starts its line, and `( )` / `[ ]` don't span lines. Generated text must keep to that; `stringify` does.
- **Absent fields are `null` or `[]`**, flags are `?: true`. Spans have a 1-based `row` and a 0-based `col`.

## Resolving

`resolve(doc)` from `@parser-kit/prisma/resolve` (since 0.1.0) returns `{ model, errors, warnings }`. `model` is a `PrismaModel`: `datasource` (`provider`, `schemas`, `relationMode`), `generators`, `models` and `views` (each `ResolvedModel`: `name`, `dbName` from `@@map`, `schema`, `fields`, `primaryKey`, `indexes`, `documentation`, `ignored`), composite `types`, `enums` (values with their `dbName`) and `relations`. A field has `kind`, `type`, `list`, `optional`, `id`, `unique`, `default` (a `DefaultValue`: literals, enum values, lists, functions with their arguments), `nativeType` (`{ name, args }`) and `relation`, its index in `model.relations`. A relation has Prisma's `name` (`@relation("x")`, or the model names sorted and joined by `To`), `kind` (`"one-to-one"`, `"one-to-many"`, `"many-to-many"`), its two `ends` (the side with `fields` and `references` first), `onDelete` / `onUpdate` in effect (Prisma's defaults when not written), `map`, and an implicit many-to-many's `joinTable` (`_PostToTag`). Every entity has `source: { path, span }`; the model keeps no AST nodes.

`errors` are the engine's semantic errors (unknown types, duplicate names, bad attributes and arguments, missing ids, defaults that don't fit, database-name clashes, the relation rules), sorted by position; for a folder (`resolve(prismaSchema.parseFiles(files))`) they are `FileError`s in file order. `warnings` mark preview features (views, partial indexes, shard keys, extensions), never errors. A bad item is reported and left out; the model is only guaranteed consistent when there are no errors. `resolve()` doesn't check native types per connector, connector capabilities or datasource and generator configuration (`url`, `env()`): see the README's "What `resolve()` doesn't check".

## Printing

`stringify(doc)` from `@parser-kit/prisma/print` (since 0.1.0) writes the tree as `prisma format` would for the same tree: columns aligned per group, one blank line between blocks, comments kept. Options: `indent` (spaces, or a string such as `"\t"`; default 2) and `align` (default `true`; `false` writes one space between columns). It only lays out: unlike `format`, it never sorts attributes or adds a missing back-relation field. A parsed tree prints to text that parses back to the same tree. For a hand-built tree (spans optional), a value no PSL text gives throws `NotPrintableError`, with a stable `reason` (`bad-name`, `bad-string`, …).

## Limits

- **Syntax differences from Prisma's engine are few and listed** in the README's "Differences from Prisma": text after a block's `{` is an error (the engine drops it silently), and so is a block comment starting on a `{` line that runs onto the next. Where the 6.19 and 7.10 engines differ, the parser accepts either.
- **Error messages are the kit's** (`Expected a type but found a new line (3:7)`), not Prisma's; positions match the engine's line, apart from the differences above.
- **Not supported:** Prisma 8's own TypeScript PSL front end and anything it adds; `prisma.config.ts`; migrations. Preview features parse; `resolve()` warns on them.

Report bugs at <https://github.com/DemonHa/parser-kit/issues>.
