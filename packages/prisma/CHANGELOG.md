# @parser-kit/prisma

## 0.1.1

### Patch Changes

- [#230](https://github.com/DemonHa/parser-kit/pull/230) [`1827e15`](https://github.com/DemonHa/parser-kit/commit/1827e1537ded1590f2c2c1826391a5b7e56fc485) Thanks [@DemonHa](https://github.com/DemonHa)! - Shorten the npm description to 235 characters so npm no longer cuts it off, with the pitch first: a typed schema.prisma parser, resolver and printer in plain TypeScript, no WASM, held to Prisma's own schema engine. The keywords drop `orm` and `lexer` and add `printer` and `error-recovery`.

- [#238](https://github.com/DemonHa/parser-kit/pull/238) [`80469c7`](https://github.com/DemonHa/parser-kit/commit/80469c7063105b7b7d79d5fc31259a6d3706bbb1) Thanks [@DemonHa](https://github.com/DemonHa)! - Docs: the README opens with what the package is, who it's for and how it is tested against Prisma's engines, adds a CI badge and a dated comparison with `@mrleebo/prisma-ast`, `@prisma/prisma-schema-wasm` and `@prisma/internals` (with when to pick another), and links the engine differentials and benchmarks.
- Updated dependencies [[`20a790f`](https://github.com/DemonHa/parser-kit/commit/20a790f17d96fa0464760a182ecb32463a007698), [`1827e15`](https://github.com/DemonHa/parser-kit/commit/1827e1537ded1590f2c2c1826391a5b7e56fc485)]:
  - @parser-kit/core@0.3.4

## 0.1.0

### Minor Changes

- [#228](https://github.com/DemonHa/parser-kit/pull/228) [`a3fc744`](https://github.com/DemonHa/parser-kit/commit/a3fc744f3a776dbc163f0e8d8a32c2a10f3123dd) Thanks [@DemonHa](https://github.com/DemonHa)! - First release of `@parser-kit/prisma`: a typed Prisma Schema Language parser and printer built on `@parser-kit/core`, held to Prisma's own schema engine (as Prisma 6.19.3 and 7.10.1 ship it) by a differential test, with no WASM, engine binary or file system.
  
  - `prismaSchema.parse` and `prismaSchema.diagnose` read a `schema.prisma` into a span-annotated AST: `datasource`, `generator`, `model`, `enum`, composite `type` and `view` blocks, every field and block attribute (read generically), native types, `Unsupported("…")`, comments and `///` documentation. `diagnose` recovers and reports every syntax error.
  - `prismaSchema.parseFiles` and `prismaSchema.diagnoseFiles` read a schema folder (`prismaSchemaFolder`) from the files you pass, each error carrying its file's path.
  - `prismaLexer` emits every token, comments included, for highlighters.
  - `resolve()` (`@parser-kit/prisma/resolve`) reads a schema, or a folder, into its model: the datasource and generators, models, views, composite types and enums with their ids, indexes, defaults, native types and database names, and the relations between models, paired and named as Prisma does, with the referential actions in effect and implicit many-to-many join tables. It reports the semantic errors Prisma's engine reports, and warns on preview features.
  - `stringify()` (`@parser-kit/prisma/print`) prints a tree as `prisma format` lays it out, byte for byte where `format` only re-lays a schema out; `NotPrintableError` reports a hand-built tree no PSL text gives.
