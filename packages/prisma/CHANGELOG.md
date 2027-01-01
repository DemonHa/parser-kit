# @parser-kit/prisma

## 0.1.0

### Minor Changes

- [#228](https://github.com/DemonHa/parser-kit/pull/228) [`a3fc744`](https://github.com/DemonHa/parser-kit/commit/a3fc744f3a776dbc163f0e8d8a32c2a10f3123dd) Thanks [@DemonHa](https://github.com/DemonHa)! - First release of `@parser-kit/prisma`: a typed Prisma Schema Language parser and printer built on `@parser-kit/core`, held to Prisma's own schema engine (as Prisma 6.19.3 and 7.10.1 ship it) by a differential test, with no WASM, engine binary or file system.
  
  - `prismaSchema.parse` and `prismaSchema.diagnose` read a `schema.prisma` into a span-annotated AST: `datasource`, `generator`, `model`, `enum`, composite `type` and `view` blocks, every field and block attribute (read generically), native types, `Unsupported("…")`, comments and `///` documentation. `diagnose` recovers and reports every syntax error.
  - `prismaSchema.parseFiles` and `prismaSchema.diagnoseFiles` read a schema folder (`prismaSchemaFolder`) from the files you pass, each error carrying its file's path.
  - `prismaLexer` emits every token, comments included, for highlighters.
  - `resolve()` (`@parser-kit/prisma/resolve`) reads a schema, or a folder, into its model: the datasource and generators, models, views, composite types and enums with their ids, indexes, defaults, native types and database names, and the relations between models, paired and named as Prisma does, with the referential actions in effect and implicit many-to-many join tables. It reports the semantic errors Prisma's engine reports, and warns on preview features.
  - `stringify()` (`@parser-kit/prisma/print`) prints a tree as `prisma format` lays it out, byte for byte where `format` only re-lays a schema out; `NotPrintableError` reports a hand-built tree no PSL text gives.
