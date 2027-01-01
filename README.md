# parser-kit

[![CI](https://github.com/DemonHa/parser-kit/actions/workflows/ci.yml/badge.svg)](https://github.com/DemonHa/parser-kit/actions/workflows/ci.yml)
[![@parser-kit/sql](https://img.shields.io/npm/v/@parser-kit/sql.svg?label=%40parser-kit%2Fsql)](https://www.npmjs.com/package/@parser-kit/sql)
[![@parser-kit/dbml](https://img.shields.io/npm/v/@parser-kit/dbml.svg?label=%40parser-kit%2Fdbml)](https://www.npmjs.com/package/@parser-kit/dbml)
[![@parser-kit/prisma](https://img.shields.io/npm/v/@parser-kit/prisma.svg?label=%40parser-kit%2Fprisma)](https://www.npmjs.com/package/@parser-kit/prisma)
[![@parser-kit/core](https://img.shields.io/npm/v/@parser-kit/core.svg?label=%40parser-kit%2Fcore)](https://www.npmjs.com/package/@parser-kit/core)
[![license: MIT](https://img.shields.io/npm/l/@parser-kit/core.svg)](LICENSE)

Typed, source-aware parsers and printers, in TypeScript, for SQL (PostgreSQL, MySQL, SQLite and SQL Server), DBML and Prisma schemas, each held to its reference implementation by tests, plus the toolkit they're built on.

## Which package?

| You need to… | Package | npm |
|---|---|---|
| Parse, print or format SQL: PostgreSQL 17, MySQL 8.4 / 8.0, SQLite 3.55 / 3.39 or SQL Server 2022 / 2019, whole scripts included | [`@parser-kit/sql`](packages/sql/README.md) | [npm](https://www.npmjs.com/package/@parser-kit/sql) |
| Parse, resolve or print DBML (dbdiagram.io's schema language) | [`@parser-kit/dbml`](packages/dbml/README.md) | [npm](https://www.npmjs.com/package/@parser-kit/dbml) |
| Parse, resolve or print `schema.prisma` files and schema folders, without Prisma's WASM engine | [`@parser-kit/prisma`](packages/prisma/README.md) | [npm](https://www.npmjs.com/package/@parser-kit/prisma) |
| Write a typed parser of your own, for any language | [`@parser-kit/core`](packages/core/README.md) | [npm](https://www.npmjs.com/package/@parser-kit/core) |

The three parsers give a span-annotated AST with exported TypeScript types, and error recovery (`diagnose`) for editor tooling. Every package ships ESM and CommonJS builds with type declarations, for Node 18 or later.

## What each package is checked against

Each parser is tested against the implementation its language is defined by. The deliberate differences are listed in each package's README.

| Package | Checked against | Evidence |
|---|---|---|
| `@parser-kit/dbml` | [`@dbml/core`](https://www.npmjs.com/package/@dbml/core) 13.1.1: a differential test runs the corpus, malformed inputs and generated mutants through both parsers, and `resolve()` gets `@dbml/core`'s verdict and model | [Differences from @dbml/core](packages/dbml/README.md#differences-from-dbmlcore), [`differential.test.ts`](packages/dbml/test/differential.test.ts), [`resolve.differential.test.ts`](packages/dbml/test/resolve.differential.test.ts) |
| `@parser-kit/sql`, PostgreSQL | PostgreSQL 17's own parser ([libpg_query](https://github.com/pganalyze/libpg_query)): over the corpus, the parser accepts what PostgreSQL accepts, and PostgreSQL reads the printed and formatted SQL to the same tree as its source | [What is guaranteed](packages/sql/README.md#what-is-guaranteed), [Formatting SQL](packages/sql/README.md#formatting-sql), [Repository layout](packages/sql/README.md#repository-layout), [`libpg-query.differential.test.ts`](packages/sql/test/libpg-query.differential.test.ts) |
| `@parser-kit/sql`, MySQL | Real MySQL 8.4 and 8.0 servers: the parser accepts a statement exactly when either server's grammar does, and the printer's output behaves the same on them | [MySQL: what's supported](packages/sql/README.md#mysql-whats-supported), [`mysql/oracle.test.ts`](packages/sql/test/mysql/oracle.test.ts), [`mysql/acceptance.test.ts`](packages/sql/test/mysql/acceptance.test.ts) |
| `@parser-kit/sql`, SQLite | SQLite 3.55 and 3.39 engines: the parser accepts a statement exactly when either version's grammar does, and the printer and the script splitter are held to them too | [SQLite: what's supported](packages/sql/README.md#sqlite-whats-supported), [`sqlite/oracle.test.ts`](packages/sql/test/sqlite/oracle.test.ts), [`sqlite/acceptance.test.ts`](packages/sql/test/sqlite/acceptance.test.ts) |
| `@parser-kit/sql`, SQL Server | Real SQL Server 2022 and 2019 servers: the parser accepts a batch exactly when either server's parser does, and the printer's output behaves the same on them | [SQL Server: what's supported](packages/sql/README.md#sql-server-whats-supported), [`sqlserver/oracle.test.ts`](packages/sql/test/sqlserver/oracle.test.ts), [`sqlserver/acceptance.test.ts`](packages/sql/test/sqlserver/acceptance.test.ts) |
| `@parser-kit/prisma` | The schema engines of Prisma 6.19.3 and 7.10.1: syntax errors where the engines report them, `resolve()`'s model equal to the engines' DMMF, and `stringify` equal to `prisma format` where `format` only re-lays a schema out | [How it's checked against Prisma's engine](packages/prisma/README.md#how-its-checked-against-prismas-engine), [`acceptance.test.ts`](packages/prisma/test/acceptance.test.ts), [`resolve.differential.test.ts`](packages/prisma/test/resolve.differential.test.ts), [`print-format.test.ts`](packages/prisma/test/print-format.test.ts) |

The MySQL, SQLite and SQL Server servers' and engines' answers are pinned in golden files that every test run holds the parser to; `pnpm oracle:mysql`, `pnpm oracle:sqlite` and `pnpm oracle:sqlserver` ask the servers and engines again (CONTRIBUTING.md's [MySQL](CONTRIBUTING.md#mysql-oracle), [SQLite](CONTRIBUTING.md#sqlite-oracle) and [SQL Server](CONTRIBUTING.md#sql-server-oracle) oracle sections say what each needs). The package READMEs also have the benchmarks: `@parser-kit/sql` against node-sql-parser, `@parser-kit/dbml` against `@dbml/core` and `@dbml/parse`, and `@parser-kit/prisma` against Prisma's engine and `@mrleebo/prisma-ast`.

## Packages

| Package | Description |
|---|---|
| [`@parser-kit/sql`](packages/sql) | A typed SQL parser and printer built on the kit, one subpath per dialect: PostgreSQL 17 (`@parser-kit/sql/postgres`, also the package root), MySQL 8.4 / 8.0 (`@parser-kit/sql/mysql`), SQLite 3.55 / 3.39 (`@parser-kit/sql/sqlite`) and SQL Server 2022 / 2019 (`@parser-kit/sql/sqlserver`): DDL, DML, queries and whole psql, pg_dump, mysql client, mysqldump, sqlite3 CLI and sqlcmd scripts. Benchmarked against [`node-sql-parser`](https://www.npmjs.com/package/node-sql-parser); its [README](packages/sql/README.md) has the PostgreSQL coverage survey and the benchmark results |
| [`@parser-kit/dbml`](packages/dbml) | A typed [DBML](https://dbml.dbdiagram.io/docs/) parser built on the kit (`dbml.parse(text)`): `Project`, `Table`, `Ref`, `Enum`, indexes and checks, `TableGroup`, sticky notes, `TablePartial`, `records`, `Dep` (lineage), `DiagramView`, `Metadata`, `use` / `reuse` imports and front matter, with error recovery in `dbml.diagnose`, multi-file loading through a host you supply (`dbml.diagnoseWorkspace`), a semantic pass, `resolve` (`@parser-kit/dbml/resolve`), to `@dbml/core`'s model and validation errors, and a printer, `stringify` (`@parser-kit/dbml/print`), back to DBML text. Held to [`@dbml/core`](https://www.npmjs.com/package/@dbml/core) by a differential test and benchmarked against it; its [README](packages/dbml/README.md) lists the differences and the results |
| [`@parser-kit/prisma`](packages/prisma) | A typed [Prisma Schema Language](https://www.prisma.io/docs/orm/prisma-schema) parser built on the kit (`prismaSchema.parse(text)`): `datasource`, `generator`, `model`, `enum`, composite `type` and `view` blocks and every attribute, comments kept, with error recovery in `prismaSchema.diagnose`, schema folders (`prismaSchema.parseFiles`), a semantic pass, `resolve` (`@parser-kit/prisma/resolve`), to the schema's model, relations included, with Prisma's validation errors, and a printer, `stringify` (`@parser-kit/prisma/print`), laid out as `prisma format` lays it out. Held to Prisma's own schema engine by a differential test, with no WASM or engine binary; its [README](packages/prisma/README.md) lists the differences |
| [`@parser-kit/core`](packages/core) | The toolkit: lexer, combinators, Pratt engine, grammars; see [below](#the-toolkit-parser-kitcore) |

## The toolkit: `@parser-kit/core`

A zod-like parser toolkit for TypeScript. Describe a grammar as schema **values** and get the parser, the AST, and its types out of one declaration — no code generation, no `.grammar` files, no build step.

```sh
npm install @parser-kit/core
```

```ts
import { bindTokens, defineGrammar, defineLexer, field, type Infer, readers, seq, skip } from "@parser-kit/core";

const lexer = defineLexer({
  identifier: { type: "ident", start: /[a-z_]/i, part: /[a-z0-9_]/i, display: "an identifier" },
  punctuation: { type: "punc", tokens: [":", ","], display: "a symbol" },
  readers: [readers.number("num", { display: "a number" })],
});

const { token } = bindTokens<"ident" | "punc" | "num">();

const pair = seq(
  field("key", token("ident")),
  skip(token("punc", { values: [":"] })),
  field("value", token("num")),
);

type Pair = Infer<typeof pair>;
// { key: { type: "ident"; value: string; span: Span }; value: { type: "num"; ... }; span: Span }

const grammar = defineGrammar({ lexer, root: pair });
grammar.parse("answer: 42");   // → typed Pair, spans included
grammar.parse("answer 42");    // → ParseError: Expected ":" but found "42"
```

**[Read the full guide →](packages/core/README.md)** — lexing, combinators, Pratt expressions, error recovery, and the design notes.

### Why the toolkit

- **Types come from the grammar.** `Infer<typeof rule>` reads the AST type the way `z.infer` reads a schema. One declaration, no drift between parser and types.
- **Everything is a value.** Rules compose, `.map()`, and `.describe()`. No generator, no separate grammar language, no codegen step in your build.
- **Errors people can read.** `Expected "pk", "unique" or "note" but found a new line` — labels come from your lexer's `display` config, never from internal type names.
- **Recovery built in.** `diagnose()` collects every diagnostic instead of throwing at the first one, which is what editor tooling needs.
- **Context-sensitive lexing when you want it.** Modes and transitions handle JS regex-vs-division and template literals without a second pass.

## Example grammars

Two real grammars double as the kit's genericity and integration tests — and the fastest way to learn it. Read their `grammar.ts` top to bottom.

- **[`examples/js-lite/`](examples/js-lite/)** — a JavaScript subset: `const`/`let`, functions, control flow, full expression precedence, arrow functions, template literals. Exercises root-rule dispatch, backtracking, and lexer modes. Not published.
- **[`packages/sql/`](packages/sql/)** — the PostgreSQL, MySQL, SQLite and SQL Server grammars behind `@parser-kit/sql` (`src/postgres/`, `src/mysql/`, `src/sqlite/`, `src/sqlserver/`). PostgreSQL's: DDL, DML (`MERGE`, `COPY`, upserts), `SELECT` with CTEs and window functions, access control and utility statements, folded identifiers, dollar-quoted strings, keyword operators. The largest grammar in the repo, and the one to read for keyword tiers, Pratt operator tables, hand-written `custom` rules, backtracking and error recovery on a real language.

## Using with AI coding agents

The repository is also a Claude Code plugin marketplace. Its `parser-kit` plugin holds four [Agent Skills](https://agentskills.io), `parser-kit-core`, `parser-kit-sql`, `parser-kit-dbml` and `parser-kit-prisma`, that teach a coding agent to use the packages in your project: when to reach for each one, the workflow, the API, the pitfalls and how to test. They point the agent at the package README in `node_modules`, which matches your installed version.

In Claude Code:

```sh
/plugin marketplace add DemonHa/parser-kit
/plugin install parser-kit@parser-kit
```

[`plugins/parser-kit/README.md`](plugins/parser-kit/README.md) covers the rest: installing for a whole team through `.claude/settings.json`, updating, and copying the skills into `.agents/skills/` or `.claude/skills/` for other agents that read Agent Skills.

For an agent without skill support, paste this into your project's `AGENTS.md` (or the file your agent reads):

```markdown
## parser-kit

This project uses @parser-kit/sql (PostgreSQL, MySQL, SQLite and SQL Server parser, printer and formatter), @parser-kit/dbml (DBML parser and printer),
@parser-kit/prisma (Prisma schema parser and printer) and/or @parser-kit/core (parser toolkit). Before writing code against them, read
node_modules/@parser-kit/<package>/README.md, which matches the installed version, and the installed type
declarations. Don't guess AST shapes: check the README's AST section ("AST conventions" in sql,
"The AST at a glance" in dbml and prisma), and compare trees in tests with stripSpans from @parser-kit/core.
```

## Development

```sh
pnpm install
pnpm test          # core unit tests, @parser-kit/sql, @parser-kit/dbml, @parser-kit/prisma, js-lite, the .claude hook, the agent skills and the esbuild bundle check
pnpm types:check
pnpm lint
pnpm build
pnpm bench         # @parser-kit/sql vs node-sql-parser, @parser-kit/dbml vs @dbml/core, @parser-kit/prisma vs the Prisma engine and @mrleebo/prisma-ast
```

See [CONTRIBUTING.md](CONTRIBUTING.md).

## Security

Parsing untrusted input, or found a way to make the parser hang on some? See [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE) © DemonHa
