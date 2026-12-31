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
types. The printer and `resolve()` come next.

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
