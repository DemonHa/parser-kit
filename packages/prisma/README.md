# @parser-kit/prisma

A typed [Prisma Schema Language](https://www.prisma.io/docs/orm/prisma-schema) parser built on
[`@parser-kit/core`](../core), checked against Prisma's own schema engine.

**Work in progress, not published.** The package is private until its first release. So far it holds the scaffold and
the oracle its parser will be held to: Prisma's engine as WASM (the versions Prisma 6.19.3 and 7.10.1 ship), a corpus of
real-world and Prisma-authored schemas, and the harness around them. See [`AGENTS.md`](AGENTS.md) for the layout and
the rules, and `CONTRIBUTING.md`'s "Prisma oracle" at the repository root for the oracle.

So far it parses a schema file (`prismaSchema.parse` and `diagnose`): `datasource` and `generator` blocks, models,
enums, composite types (`type`), views and every attribute, which it reads generically. It reads a schema folder
(`prismaSchemaFolder`) with `prismaSchema.parseFiles` and `diagnoseFiles`, which take the files themselves
(`{ path, text }[]`; the package never reads a file system): each file parses on its own, as in Prisma, and errors
carry their file's path, in the order the files were given. It exports the lexer (`prismaLexer`) and the AST's
types. `@parser-kit/prisma/print` prints a tree back (`stringify`), laid out as `prisma format` lays it out.

`resolve()` (`@parser-kit/prisma/resolve`) reads a parsed document into a model: the datasource and generators,
models, views, composite types and enums, with their fields, ids, uniques, indexes, defaults, native types, database
names, schemas, ignored flags and documentation (as the engine's DMMF has it). It reports the semantic errors the
engine reports for names, types, attributes, keys, defaults and database names, and warns (never errs) on constructs
behind preview features (views, partial indexes, shard keys, database extensions).

Its model also holds the **relations** (`model.relations`; a relation field's `relation` is its index there), paired
as Prisma pairs them: by name, or by the two models when there is one relation between them. Each has Prisma's name
(`@relation("x")`, or the two model names sorted and joined by `To`), its kind (one-to-one, one-to-many or
many-to-many; an explicit many-to-many is two one-to-many relations to its join model), its two ends (the referencing
side first, with what each `@relation` wrote), the referential actions in effect (written, else Prisma's defaults:
`onUpdate` Cascade; `onDelete` SetNull, or Restrict for a required relation, NoAction on SQL Server with foreign
keys), the foreign key's `map`, and an implicit many-to-many's join table (`_` and the name, column A for the first
model by name). It reports the engine's relation errors: a missing opposite field, ambiguous or wrongly named
relations, unknown or non-scalar `fields` and `references`, lengths and types that differ, references that aren't
unique, a one-to-one's fields that aren't, arguments on the wrong side, `SetNull` on required fields, and the rules of
implicit and MongoDB many-to-many relations. The model is only guaranteed consistent when there are no errors: like
the engine, `resolve()` stops validating at an earlier error or an ambiguous relation, and keeps a relation no check
reached. It reads a document, or a schema folder's files
(`resolve(prismaSchema.parseFiles(files))`) as one namespace, as Prisma merges them, each error carrying its file's
path.

### What `resolve()` doesn't check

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

`resolve()` differs from the engine in one place: its walk for composite types that hold themselves enters each
type once per starting field. The engine's walk can loop for ever on a required cycle it enters past its first type
(`A → B → C → D → C`), and reports a field reached by two paths twice; `resolve()` reports the cycle, once.

Where the engine stops early on one of these (a configuration error, say), it never reaches its model-level
validations; `resolve()` doesn't see that error, so it may report a validation error the engine doesn't.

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

## The printer

`stringify(tree, { indent, align })` from `@parser-kit/prisma/print` prints a syntax tree as PSL text. With the
default options (`indent: 2`, `align: true`) it writes what `prisma format` writes for the same tree; `indent` takes a
number of spaces or a string of spaces and tabs, and `align: false` writes one space between a body's columns. A
parsed tree prints to text that parses back to the same tree and prints the same text again. A hand-built tree
(spans are optional) prints without blank lines but the ones the layout needs; a value no PSL text could give throws
`NotPrintableError`, whose `reason` is `bad-name`, `bad-path`, `bad-number`, `bad-string`, `bad-comment`,
`bad-documentation` or `bad-argument`.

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
