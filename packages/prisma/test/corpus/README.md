# The Prisma corpus

Schemas the oracle checks against Prisma's own engine (`../oracle/`). `corpus.ts` lists every file here with the
verdict each engine gives it; `../corpus.test.ts` holds the list, the files and the engines to each other. The files
are test fixtures only: they are never published.

They are kept byte for byte (`.gitattributes` keeps them LF): the mutants' hashes in
`../oracle/verdicts.golden.json` and the line numbers the tests assert depend on the exact text. Don't reformat or
"fix" a file here; add a new one instead.

**Licences.** Only permissive licences (MIT, Apache-2.0, BSD): no GPL or AGPL file, even though fixtures aren't
published. Each source's licence text is in `licenses/`, and the Apache-2.0 files are attributed in `NOTICE`.

## hand

Documents written for this repository (MIT, like the rest of it), a few per construct, each added by the grammar
slice that covers it. Each is valid on both engines, realistic, and spread over several lines; datasource headers
start their line, so the oracle's normalisation finds them (`../oracle/normalise.ts`).

| File | What it covers |
|---|---|
| `hand/config-postgresql.prisma` | A Prisma 7 datasource with `schemas`, and three generators |
| `hand/config-prisma6.prisma` | A Prisma 6 datasource with every URL property and `relationMode`; `binaryTargets` |
| `hand/config-comments.prisma` | Comments in every place PSL allows: docs, trailing, after `{` and `}`, block comments |
| `hand/config-values.prisma` | Every kind of value: numbers, negatives, paths, calls, nested arrays, Unicode and keyword keys |
| `hand/config-providers.prisma` | A MongoDB datasource and community generators |
| `hand/config-keywords.prisma` | Block keywords as block names |
| `hand/models-basic.prisma` | A blog: every scalar type, optional and list fields, ids, defaults and relations |
| `hand/models-attributes-postgresql.prisma` | PostgreSQL: every field and block attribute, index arguments (`sort`, `ops`, `raw`, `type`), native types, `@@schema` |
| `hand/models-attributes-mysql.prisma` | MySQL: `@@fulltext`, index `length`, MySQL native types |
| `hand/models-comments.prisma` | Comments in every place a model or enum body allows: docs, trailing, after `{` and `}`, above a block attribute |
| `hand/enums.prisma` | Enums with mapped values and names, schemas, enum defaults and lists |
| `hand/views.prisma` | Views behind the `views` preview feature |
| `hand/composite-types-mongodb.prisma` | MongoDB composite types, `auto()` and `@db.ObjectId` keys |
| `hand/keywords-as-names.prisma` | Block keywords, `Unsupported`, `true` and `false` as model, field, type and enum-value names |
| `hand/resolve-postgresql.prisma` | What `resolve()` reads on PostgreSQL: defaults of every kind, named ids and uniques, index arguments, `Unsupported` and ignored fields and models, documentation in its forms |
| `hand/relations-mongodb.prisma` | Relations on MongoDB: a many-to-many written as lists of ids on both sides, and a one-to-many |
| `hand/relations-postgresql.prisma` | Relations on PostgreSQL: one-to-one, one-to-many, implicit and explicit many-to-many, self-relations, named pairs, a compound reference, actions and `map` |
| `hand/relations-sqlserver.prisma` | Relations on SQL Server: default `NoAction`, and a self-relation that breaks the cascade cycle |
| `hand/resolve-mysql.prisma` | What `resolve()` reads on MySQL: `@@fulltext`, index `length` and `sort` |
| `hand/resolve-sqlserver.prisma` | What `resolve()` reads on SQL Server: `clustered` keys and indexes, named default constraints |

## database-io

| File | Source | Licence |
|---|---|---|
| `database-io/schema.prisma` | [DemonHa/database.io](https://github.com/DemonHa/database.io) `apps/backend/prisma/schema.prisma` at `0242a62a6d038e989d3c106caf15c2709ac77d49` | MIT (`licenses/database.io.LICENSE`) |

A Prisma 6 schema (SQLite, cuid ids, named relations). Prisma 7 rejects its `url` in `datasource`; the oracle
normalises that line away for 7 (`../oracle/normalise.ts`).

## real

Real-world schemas, each copied from the npm tarball of the version named (the files are in the package as published).

| File | Source | Licence |
|---|---|---|
| `real/umami-mysql.prisma` | [umami](https://github.com/umami-software/umami) 2.10.0 (npm `umami`), `db/mysql/schema.prisma` | MIT (`licenses/umami.LICENSE`) |
| `real/umami-postgresql.prisma` | umami 2.10.0, `db/postgresql/schema.prisma` | MIT (`licenses/umami.LICENSE`) |
| `real/create-t3-app-base.prisma` | [create-t3-app](https://github.com/t3-oss/create-t3-app) 7.40.0, `template/extras/prisma/schema/base.prisma` | MIT (`licenses/create-t3-app.LICENSE`) |
| `real/create-t3-app-with-auth.prisma` | create-t3-app 7.40.0, `…/with-auth.prisma` | MIT |
| `real/create-t3-app-with-better-auth.prisma` | create-t3-app 7.40.0, `…/with-better-auth.prisma` | MIT |
| `real/create-t3-app-with-auth-planetscale.prisma` | create-t3-app 7.40.0, `…/with-auth-planetscale.prisma` | MIT |
| `real/create-redwood-app.prisma` | [create-redwood-app](https://github.com/redwoodjs/redwood) 8.9.0, `templates/ts/api/db/schema.prisma` | MIT (`licenses/create-redwood-app.LICENSE`) |
| `real/blitz-app.prisma` | [@blitzjs/generator](https://github.com/blitz-js/blitz) 3.0.2, `dist/templates/app/db/schema.prisma` | MIT (`licenses/blitzjs-generator.LICENSE`) |
| `real/prisma-docs-generator.prisma` | [prisma-docs-generator](https://github.com/pantharshit00/prisma-docs-generator) 0.8.0, `prisma/schema.prisma` | MIT (`licenses/prisma-docs-generator.LICENSE`) |

## examples

From [prisma/prisma-examples](https://github.com/prisma/prisma-examples) at `a39404ce1913bd81f99e1629f561343487743aeb`, Apache-2.0
(`licenses/apache-2.0.LICENSE`, `NOTICE`). Each is `<path with / as ->/prisma/schema.prisma`, one per provider the
repository covers plus distinct shapes (PostGIS `Unsupported`, Better Auth, TypedSQL, Accelerate); near-identical
User/Post starters were left out.

| File | Source path |
|---|---|
| `examples/accelerate-accelerate-hacker-news.prisma` | `accelerate/accelerate-hacker-news/prisma/schema.prisma` |
| `examples/databases-cockroachdb.prisma` | `databases/cockroachdb/prisma/schema.prisma` |
| `examples/databases-mongodb.prisma` | `databases/mongodb/prisma/schema.prisma` |
| `examples/databases-postgresql-supabase.prisma` | `databases/postgresql-supabase/prisma/schema.prisma` |
| `examples/databases-sql-server.prisma` | `databases/sql-server/prisma/schema.prisma` |
| `examples/databases-turso.prisma` | `databases/turso/prisma/schema.prisma` |
| `examples/orm-ai-sdk-nextjs.prisma` | `orm/ai-sdk-nextjs/prisma/schema.prisma` |
| `examples/orm-authjs-nextjs.prisma` | `orm/authjs-nextjs/prisma/schema.prisma` |
| `examples/orm-betterauth-nextjs.prisma` | `orm/betterauth-nextjs/prisma/schema.prisma` |
| `examples/orm-graphql-auth.prisma` | `orm/graphql-auth/prisma/schema.prisma` |
| `examples/orm-postgis-express.prisma` | `orm/postgis-express/prisma/schema.prisma` |
| `examples/orm-starter.prisma` | `orm/starter/prisma/schema.prisma` |
| `examples/orm-testing-express.prisma` | `orm/testing-express/prisma/schema.prisma` |
| `examples/orm-typedsql.prisma` | `orm/typedsql/prisma/schema.prisma` |

## engine-tests

From [prisma/prisma-engines](https://github.com/prisma/prisma-engines) at `d1b3f377ca835d73fd50954a5e22128b9ebdd6b8` (the commit of the engine Prisma
7.10.1 ships), Apache-2.0 (`licenses/apache-2.0.LICENSE`, `NOTICE`): a selection of `psl/psl/tests/validation/`,
at the same relative paths under `engine-tests/`. Each file ends with the errors that engine reported, as a `//`
comment (empty when the schema is valid); `../corpus.test.ts` checks engine 7 still reports exactly those. They
seed the semantic checks of later slices and are checked whole, never mutated.

## multi

Schema folders (`prismaSchemaFolder`), each checked whole, and mutated a file at a time (each mutant asked with its whole folder). None of the real projects above uses one, so two are hand-made:

| Folder | Source | Licence |
|---|---|---|
| `multi/database-io/` | `database-io/schema.prisma` split by hand into `db.prisma` (generator, datasource), `users.prisma`, `boards.prisma` and `teams.prisma`, relations crossing files | MIT (`licenses/database.io.LICENSE`) |
| `multi/shop/` | written for this corpus: an enum in one file used by a model in another, relations across files, `@@map`, `@@index`, a view and doc comments | MIT (this repository) |
| `multi/align_blocks/` | prisma-engines at `d1b3f377ca835d73fd50954a5e22128b9ebdd6b8`, `psl/psl/tests/reformatter_multi_file/align_blocks/` (odd layout, no final newline) | Apache-2.0 (`NOTICE`) |
