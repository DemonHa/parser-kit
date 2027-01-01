# Contributing

Thanks for taking a look. The kit is small and deliberately unmagical — most changes are a new combinator, a new lexer reader, or a fix in how an error reads.

## Setup

Requires Node >= 18 and pnpm (the repo pins its version via `packageManager`, so `corepack enable` is enough).

```sh
pnpm install
pnpm test
```

## Layout

| Path | What it is |
|---|---|
| `packages/core` | `@parser-kit/core` — the published toolkit |
| `packages/sql` | `@parser-kit/sql` — the published SQL parser, one directory per dialect under `src/`. Shipped: postgres, mysql, sqlite, sqlserver (each exported as its object, `postgres`, `mysql`, `sqlite` or `sqlserver`, on its subpath `@parser-kit/sql/<dialect>` and the parse-only `/<dialect>/parser`; the root re-exports PostgreSQL alone). Plus its benchmarks, coverage batteries and dump corpora |
| `packages/dbml` | `@parser-kit/dbml` — the published DBML parser and printer, one grammar module per construct under `src/grammar/`, plus its corpus, parity goldens, differential test against `@dbml/core` and benchmarks |
| `packages/prisma` | `@parser-kit/prisma` — the published Prisma schema parser and printer: the lexer, the grammar (config blocks, models, enums, composite types, views and attributes), schema folders (`parseFiles`, `diagnoseFiles`), the `./resolve` and `./print` entries, the Prisma engine oracle, its corpus and its verdict golden (see "Prisma oracle" below), and benchmarks against the Prisma engine and `@mrleebo/prisma-ast` |
| `examples/js-lite` | A JavaScript subset. Not published |
| `plugins/parser-kit` | The Claude Code plugin (marketplace in `.claude-plugin/`) with agent skills for the packages' users. `test/skills/` tests it, and also checks the links in the root and package READMEs (a package README may link only its own headings and absolute URLs, since npm breaks relative links); the rules are in `AGENTS.md` under "Agent skills" |

`packages/*` means "things this repo publishes". `@parser-kit/sql`, `@parser-kit/dbml`, `@parser-kit/prisma` and the js-lite example import `@parser-kit/core` by name the way you would. Tests and typechecks resolve that specifier to core's **source**, so you never need to build before running them; the grammar packages' own builds resolve it to core's build output, which the root `pnpm build` produces first.

`packages/sql/README.md` has the SQL grammar's own workflow: the coverage battery, the pg_dump corpus and the lists to keep up to date. `packages/dbml/AGENTS.md` has the DBML grammar's: its layout, the `@dbml/core` differential test and the rules for new constructs. `packages/dbml/README.md` lists the differences from `@dbml/core`, and `packages/dbml/test/readme.test.ts` runs its examples, so a change that moves one of them updates the README too.

Coding agents start from the root `AGENTS.md` (Claude Code reads it through `CLAUDE.md`): the same rules in a checklist, plus the plan and PR review loops agents follow.

`packages/core/AGENTS.md` is the internals guide — the module layering and the gotchas that bite when authoring a grammar. Read it before changing `src/`.

## Everyday commands

Run these from the repo root:

```sh
pnpm test          # core unit tests, @parser-kit/sql, @parser-kit/dbml, @parser-kit/prisma, js-lite, the .claude hook, the agent skills and the esbuild bundle check
pnpm types:check   # tsc --noEmit across every package
pnpm lint          # biome
pnpm lint:fix
pnpm build         # tsc → packages/{core,sql,dbml,prisma}/build/{esm,cjs}
pnpm bench         # @parser-kit/sql vs node-sql-parser, @parser-kit/dbml vs @dbml/core, @parser-kit/prisma vs the Prisma engine and @mrleebo/prisma-ast
pnpm oracle:mysql  # the MySQL server oracle; needs docker, or MYSQL_ORACLE_84 / MYSQL_ORACLE_80
pnpm oracle:sqlite  # the SQLite engine oracle, in-process (Node >= 22); --update rewrites its goldens
pnpm oracle:sqlserver  # the SQL Server oracle; needs docker and SQLSERVER_ORACLE_ACCEPT_EULA=1, or SQLSERVER_ORACLE_2022 / _2019 with SQLSERVER_ORACLE_SQLCMD
pnpm oracle:prisma  # the Prisma engine oracle, in-process; --update rewrites its verdict golden
```

`pre-commit` runs `pnpm lint && pnpm test`, and `commit-msg` runs commitlint.

## Making a change

1. **Branch off `main`.**
2. **Add tests at the level the change lives** — lexer, combinator, pratt, rule, or grammar. If it's user-facing, also exercise it end-to-end in one of the grammars (`packages/sql`, `packages/dbml` or `examples/js-lite`). They are the genericity guard: they're what catches a "generic" feature that quietly assumes DBML or SQL.

   Keep each test file well under a minute. Vitest's worker reports to the main process over RPC with a 60 s timeout, and a long run of synchronous tests starves it: the run fails with `Timeout calling "onTaskUpdate"` though every test passed. `test/yield.ts` (vitest's `setupFiles`) yields to the event loop after each test so the replies get in; don't remove it. A file that grows past ~20 s on a local run is still worth splitting, as `packages/sql/test/mysql/format-corpus.*.test.ts` split MySQL's format corpus.
3. **Never regenerate a golden or a snapshot to make a change pass.** A diff there means observable parse or error output moved, which is the thing under test. That goes double for the `packages/sql/test/parity.*.golden.json`, `packages/dbml/test/parity.*.golden.json` and `examples/js-lite/parity.*.golden.json` files: they pin every corpus AST (spans and all) and every `diagnose()` message byte-for-byte, so they're what proves a "behaviour-preserving" refactor actually preserved behaviour. When output *is* meant to move, regenerate with `pnpm test -- -u` — the `--` matters, since pnpm eats a bare `-u` and exits 0 without running vitest — and call the diff out in review.
4. **Write a conventional commit.** `feat:`, `fix:`, `docs:`, `refactor:`, `test:`, `build:`, `chore:` — commitlint enforces it. Scope by area where it helps: `feat(lexer):`, `fix(pratt):`.
5. **Add a changeset** for anything user-visible:

   ```sh
   pnpm changeset
   ```

   Pick the package (`@parser-kit/core`, `@parser-kit/sql`, `@parser-kit/dbml` or `@parser-kit/prisma`), pick a bump, and describe the change the way a release note should read — this text becomes the CHANGELOG entry. Skip it only for changes with no consumer impact (CI, internal docs, tests).

## Versioning

The kit is pre-1.0 and its API is still settling, so:

- **minor** (`0.x.0`) — new features *and* breaking changes
- **patch** (`0.0.x`) — fixes and docs

Every published package follows these rules. Anything that changes a package's public surface (its `src/index.ts`) is a break, even if it type-checks downstream. Say so in the changeset.

## Benchmarks

`bench-baseline.json` is committed so `pnpm bench:compare` shows per-benchmark deltas as the grammar grows.

```sh
pnpm bench:compare   # diff against the committed baseline
pnpm bench:save      # refresh it after an intentional change
pnpm bench:merge packages/sql/bench/mysql.bench.ts  # refresh one file's entries only
```

`bench:save` re-records every file on the machine it runs on. A PR that adds a bench file (a new dialect's) runs `bench:merge` with that file instead, so the other files' entries stay as committed and the diff shows only the new one.

Keep bench group names free of counts and sizes taken from the data (`whole corpus`, not `whole corpus (120 documents)`); code constants and generator targets are fine (`bulk INSERT (10000 rows)`, `generated schema: ~1000 lines`): `bench:compare` matches rows by name, so a name that changes with the corpus loses its baseline row.

Absolute numbers drift with machine load — trust the ratios against the incumbents (node-sql-parser, @dbml/core, the Prisma engine, @mrleebo/prisma-ast) and the compare deltas over raw `hz`. Benchmarks don't run in CI.

## MySQL oracle

The MySQL dialect is checked against real servers, MySQL 8.4 and 8.0.

- **Corpus.** `packages/sql/test/mysql/oracle-corpus.ts` lists whole statements read by hand (`sql` rows: what this package's reading of MySQL says the server does, and how the lexer reads it; those marked `query` are also held to the statement parser), `expression-rows.ts` lists expressions (`expr` rows, sent as `SELECT 0, <expr> AS v`) and `table-rows.ts` CREATE TABLE and CREATE INDEX statements and `query-rows.ts` queries (`stmt` rows, sent as written); an `expr` or `stmt` row's `expect` is what the parser does. The keyword rows are generated from the servers' own keyword lists.
- **Oracle.** `oracle.test.ts` asks both servers about every row (`STATEMENT_DIGEST_TEXT`, under each row's sql_modes) and pins their answers in `acceptance.golden.json`, and their keyword and character-set lists in `server-lists.golden.json`. A refusal is classed through a server-side `PREPARE`: `rejected` for a syntax error, `invalid` (with the errno) for a check MySQL makes while building its tree, such as a default its type doesn't allow. The oracle also checks the printer: expressions (the corpus, the round-trip sources, generated ones and the cross-mode table) and their printed form must give the same value; statements and their printed form must digest alike, once the spellings the printer folds are normalised; a table created from a statement and one from its printed form must show alike (`SHOW CREATE TABLE`), the server's own `SHOW CREATE TABLE` text parsing and re-creating the table; a query and its printed form must return the same rows; and a DML statement and its printed form, each run in a transaction that is rolled back, must report the same affected-row count and leave the same tables. The table checks run in a scratch database, `oracle_ddl`, which they create and drop; the query and DML checks in `oracle_query`, which holds the fixtures `t` and `u` and is dropped at the end. A text with a `?` placeholder is classed by `PREPARE` alone, in `oracle_query`, since the digest refuses it.
- **Ordinary suite.** `acceptance.test.ts` holds the corpus to those goldens on every `pnpm test`, with no server: an `expr` or `stmt` row must parse exactly when either server's grammar took it (`accepted` or `invalid`), and fail when both refuse it as syntax.

```sh
pnpm oracle:mysql                # starts both pinned images with docker, runs the oracle, rewrites the goldens
node scripts/mysql-keywords.mjs  # after server-lists.golden.json moves: regenerates src/mysql/server-lists.ts
MYSQLDUMP_CORPUS_WRITE=1 pnpm exec vitest run packages/sql/test/mysql/dump-corpus.test.ts  # after the dumps move
```

The mysqldump fixtures (`packages/sql/test/mysql/dumps/*-84.sql`, `*-80.sql`) are made the same way: the oracle loads `dumps/schemas/*.sql` into each server and dumps them with that server's own mysqldump, so they too are regenerated only by `pnpm oracle:mysql` (or the `mysql` job's artifact), never by `pnpm test -- -u`. After they move, rewrite `dump-corpus.ts` with the command above and review its diff.

Without docker, start the servers yourself and set `MYSQL_ORACLE_84` and `MYSQL_ORACLE_80` to their URLs (`mysql://user:password@host:port/database`); they must match the versions and flags in `scripts/mysql-oracle.json`, which the oracle checks first, and the user needs `GRANT ALL ON oracle_ddl.* TO … WITH GRANT OPTION` and `GRANT ALL ON oracle_query.* TO …` for the two scratch databases, and, for the account check, `GRANT CREATE USER, CREATE ROLE, DROP ROLE ON *.*`, `GRANT ROLE_ADMIN ON *.*` and `GRANT SELECT ON mysql.*` (never SYSTEM_USER, SET_USER_ID, SET_ANY_DEFINER or SUPER, which the oracle checks it lacks); the servers need `--log-bin-trust-function-creators=ON` for the trigger check (the docker runner grants and sets all of this). The account check changes only an allowlist of scratch accounts, but those grants can read and change other accounts too, so use a dedicated throwaway server: never point the oracle at a server holding data or accounts you care about. The goldens are regenerated only this way: while those two variables are exported, `pnpm test -- -u` would rewrite them too, so unset them before regenerating other goldens. The `mysql` job of the `sql-oracles` workflow runs the oracle on PRs that touch MySQL's dialect files (`src/mysql/`, `test/mysql/`, `test/mysql-*`), its scripts (`scripts/mysql-*`), the shared SQL code (`src/shared/`, `test/harness/`), core's source, the dependency files or the workflow; it is advisory. When only a golden is stale it uploads the regenerated goldens as an artifact; an evaluation, digest, execution, result or effect mismatch is never answered that way.

## SQLite oracle

The SQLite dialect is checked against SQLite itself: 3.55 (`@sqlite.org/sqlite-wasm`, the official WASM build) and 3.39, the oldest version the dialect accepts (`sql.js` 1.8.0, which bundles 3.39.3). Both run inside the vitest process, so there is no Docker and no server; both are test-only devDependencies of `packages/sql`, pinned in the catalog and checked against `scripts/sqlite-oracle.json`. The WASM build needs Node 22 or later; the oracle runs on Node 24 in CI.

- **Corpus.** `packages/sql/test/sqlite/oracle-corpus.ts` lists `sql` rows (whole statements, with what this package's reading of SQLite says each engine answers; the sentinels prove the setup and the classifier) and `lex` rows (every case in `lexer-cases.ts`). The parser's `expr` and `stmt` rows come with the grammar.
- **Oracle.** `oracle.test.ts` prepares every row on both engines (`sqlite3_prepare_v3`, never stepped) against a fixture schema (`fixtures/schema.sql`; `schema-floor.sql` for 3.39, without FTS5), statement by statement, and pins the answers in `acceptance.golden.json`. A refusal is classed from its message by `oracle-classes.ts`: `rejected` (the tokenizer or the grammar), `check` (a parse-time shape rule the parser mirrors; the row's note starts `parse-check: <name>`), `stopped` (a name check partway through, after which the engine read nothing: `stopped:`), `invalid` (after the parse: the parser accepts) or `limit` (a size limit: `lax: limit`). A message no rule covers fails the run. The oracle also probes every keyword as a column name and as a bare alias on both engines, into `engine-lists.golden.json`, and checks that each `invalid` SELECT prepares inside a view, where the engines don't resolve names.
- **Ordinary suite.** `acceptance.test.ts` holds the corpus to the goldens on every `pnpm test`, with no engine: each row's answers and notes, and the lexer, which must fail exactly where the engines' tokenizer does (same message, same offset) and read all of what either engine parses.

```sh
pnpm oracle:sqlite                # checks the engines, runs the oracle against the goldens
pnpm oracle:sqlite --update       # rewrites the goldens from the engines' answers, then runs the whole oracle against them
node scripts/sqlite-keywords.mjs  # after engine-lists.golden.json moves: regenerates src/sqlite/engine-lists.ts
```

The goldens are regenerated only this way. While `SQLITE_ORACLE=1` is exported (`node scripts/sqlite-oracle.mjs --start-only` prints it outside CI), `pnpm test -- -u` would rewrite them too, so unset it before regenerating other goldens. The `sqlite` job of the `sql-oracles` workflow runs the oracle on PRs that touch the SQLite dialect (or the shared code and the dependency files); it is advisory, fails when the suite was skipped, and uploads regenerated goldens as an artifact only when a golden was stale.

The sqlite3 `.dump` fixtures (`packages/sql/test/sqlite/fixtures/dump/*.sql`) are the real sqlite3 3.55 CLI's output, each database built from `fixtures/dump/sources/` (provenance and licences in that folder's `README.md`). Regenerate them only with that CLI, or with `pnpm oracle:sqlite --dumps` as a fallback, whose output the oracle holds equal to the CLI's; never with `pnpm test -- -u`.

## SQL Server oracle

The SQL Server dialect is checked against real servers, SQL Server 2022 and 2019 (Developer edition containers, pinned by digest in `scripts/sqlserver-oracle.json`).

- **Licence.** Starting the images accepts Microsoft's SQL Server Developer edition licence (`ACCEPT_EULA=Y`). The runner starts them only when `SQLSERVER_ORACLE_ACCEPT_EULA=1` says you accept it; the `sqlserver` job of the `sql-oracles` workflow sets it, on the repository owner's acceptance. Each run makes a throwaway `sa` password, which never leaves the run.
- **Corpus.** `packages/sql/test/sqlserver/oracle-corpus.ts` holds the sentinel rows and `lexer-rows.ts` the lexer's: whole batches the parser doesn't read yet (`sql` rows), each with what this package's reading of T-SQL says SQL Server 2022 answers (`v2019` where 2019 differs), the error numbers where they tell the readings apart, and the lexer's reading under each mode it runs in (`DEFAULT`, or `QUOTED_IDENTIFIER_OFF`).
- **Oracle.** `oracle.test.ts` sends each row to both servers as one batch on a connection with `SET PARSEONLY ON`, so nothing runs or binds, and pins every error number the batch reports in `acceptance.golden.json`: no error is `accepted`, a syntax error (102, 103, 105, 113, 156, 193, 1038) `rejected`, any other error `invalid`, which needs a `check:` note. It also probes every word on Microsoft's reserved, ODBC and future keyword lists (`keyword-candidates.ts`) as `SELECT 1 AS <word>` and pins those refused in `server-lists.golden.json`, from which `scripts/sqlserver-keywords.mjs` generates `src/sqlserver/server-lists.ts`.
- **Ordinary suite.** `acceptance.test.ts` holds the corpus to those goldens on every `pnpm test`, with no server: each row's answers, its lexer reading under every mode, and `server-lists.ts`. A row with no golden entry fails it, naming `pnpm oracle:sqlserver`.

```sh
SQLSERVER_ORACLE_ACCEPT_EULA=1 pnpm oracle:sqlserver  # starts both pinned images with docker, runs the oracle, rewrites the goldens
node scripts/sqlserver-keywords.mjs                   # after server-lists.golden.json moves: regenerates src/sqlserver/server-lists.ts
```

Without docker, start the servers yourself and set `SQLSERVER_ORACLE_2022` and `SQLSERVER_ORACLE_2019` to their URLs (`mssql://user:password@host:port`, percent-encoding the password); no licence opt-in is asked for then. The script rows run through sqlcmd 18: with servers of your own, set `SQLSERVER_ORACLE_SQLCMD` to a sqlcmd on this machine (it connects with `-S host,port` from each URL, in `master`); with the runner's containers, it uses each image's own. The oracle first checks each against `scripts/sqlserver-oracle.json` (version, `@@LANGID` 0 for English messages, the database's default compatibility level), and connects with encryption on and the server's certificate trusted, as for a throwaway local server. Never point it at a server holding data you care about. With servers of your own, the objects check (T8: it runs logins, users, roles and GRANT / DENY / REVOKE as a non-sysadmin login it creates, on scratch names only) is skipped unless you set `SQLSERVER_ORACLE_SECURITY=1`, which the runner sets for its own containers; set it only on a dedicated, throwaway server. The goldens are regenerated only this way: while those two variables are exported, `pnpm test -- -u` would rewrite them too, so unset them before regenerating other goldens. The `sqlserver` job of the `sql-oracles` workflow runs the oracle on PRs that touch SQL Server's files (or the shared code and the dependency files); it is advisory. When only a golden is stale it uploads the regenerated goldens as the `sqlserver-oracle-goldens` artifact; a failed setup check is never answered that way.

## Prisma oracle

`@parser-kit/prisma` is checked against Prisma's own schema engine, `@prisma/prisma-schema-wasm`, as two Prisma releases ship it: 6.19.3 (`7.1.1-3.c2990dca…`) and 7.10.1 (`8.1.0-1.d1b3f377…`). Two, because Prisma 7 rejects `url` in a `datasource` and Prisma 6 requires it. Both are test-only devDependencies of `packages/prisma`, through the catalog aliases `@prisma/prisma-schema-wasm-6` and `-7`, pinned in `scripts/prisma-oracle.json` (an alias guard in `engines.test.ts` checks them). They run inside the vitest process: no Docker, no server and no network. They load on Node 18 to 24; where they don't, the tests that need them skip with the reason in their title.

- **Corpus.** `packages/prisma/test/corpus/`: documents written for this repo (`hand/`, a few per construct, added by each grammar slice), database.io's own schema, real-world schemas under permissive licences, Prisma's examples, a selection of prisma-engines' validation tests (each with the errors it recorded) and schema folders. `corpus.ts` lists every file with each engine's verdict; provenance and licences are in that folder's `README.md`, `NOTICE` and `licenses/`. Its files are kept byte for byte (`.gitattributes`).
- **Normalisation.** Before asking an engine, `test/oracle/normalise.ts` fits a document to its datasource rules without moving the lines compared: for 7 it blanks `url`, `directUrl` and `shadowDatabaseUrl` lines, for 6 it inserts a `url` and maps the engine's lines back. Our own side always reads the original text.
- **Classes.** `test/oracle/classes.ts` sorts each engine message (`syntax`, `semantic` with a category, `connector`, `config`, `preview`, `not-checked`); a message no rule covers fails the run.
- **Mutants and the verdict golden.** Each valid single-file document, and each file of a valid schema folder, gets 50 mutants (`test/oracle/mutants.ts`: drop or duplicate a line, delete a token, splice in a keyword), seeded by its path, at most 6,000 in all; a folder file's mutant is asked with its whole folder. Both engines' answers on every mutant are cached in `test/oracle/verdicts.golden.json`. `pnpm test` never asks the engines about mutants: it fails, naming `pnpm oracle:prisma --update`, when a mutant has no row or its hash differs (its text's, or its whole folder's). It does ask them about the corpus documents themselves (`corpus.test.ts`), which takes a second or two.
- **The acceptance differential** (`test/acceptance.test.ts`). On every corpus document and schema folder (`test/covered.ts`; a folder is read whole with `prismaSchema.diagnoseFiles`) and every mutant, we report a syntax error exactly when the engines do, our first error in the file of their first syntax error and on its line (first in file order, then line). Where the two engines disagree, the parser accepts the union; intended differences are allowlisted there with a reason and listed in the package README's "Differences from Prisma". A summary test pins the counts.

```sh
pnpm oracle:prisma           # checks the pinned engines, asks them about every mutant, compares with the golden
pnpm oracle:prisma --update  # rewrites the golden from the engines' answers, then runs the oracle against it
```

The golden is regenerated only this way, never by `pnpm test -- -u`. `--update` still fails on a pin mismatch, an engine that won't load, an unclassified message or too many mutants, so a passing `--update` means only verdicts moved. The `prisma-oracle` workflow runs the oracle on Node 24 on PRs that touch `packages/prisma/`, core's source, the oracle's scripts, `vitest.config.ts`, the dependency files or the workflow; it is advisory. When the oracle fails and `--update` passes, it uploads the regenerated golden as the `prisma-oracle-golden` artifact.

## Releases

Maintainers only. Merging to `main` with pending changesets makes the Release workflow open a **"chore(release): version packages"** PR that accumulates the version bump and CHANGELOG. Merging *that* PR publishes to npm.

Two constraints worth knowing before touching the release setup:

- **Publishing goes through `pnpm publish`, never `npm publish` or `changeset publish`.** Dependency versions live in the `catalog:` block of `pnpm-workspace.yaml`, and only pnpm rewrites those specifiers into real versions when packing — npm ships the literal string `catalog:`. CI's Package job (`scripts/verify-packages.sh`, which you can run locally after `pnpm build`) fails if a `catalog:` or `workspace:` string reaches a packed manifest, if tests, benches, goldens or fixtures leak into a tarball, if `@dbml/core` or `@dbml/parse` (test and bench dependencies only) reach `@parser-kit/dbml`'s runtime dependencies or are imported by a published file, if anything but `@parser-kit/core` reaches `@parser-kit/prisma`'s runtime dependencies or a published file imports Prisma's engines (`@prisma/prisma-schema-wasm`, the oracle) or `@mrleebo/prisma-ast` (a bench baseline), if a package (or `@parser-kit/sql`'s dialect subpaths) fails to import from ESM, CJS or TypeScript, if a bundle grows past its size budget, if an entry fails to load and parse once bundled by esbuild as ESM (the way Vite's dev server pre-bundles dependencies), if `@parser-kit/sql`'s root gains another dialect's exports or bytes, or if a bare import of an SQL entry, or of `@parser-kit/prisma` or its `./resolve` entry, keeps any code (tree-shaking).
- **There is no `NPM_TOKEN`.** Releases use npm's [trusted publishing](https://docs.npmjs.com/trusted-publishers) over OIDC: the workflow requests `id-token: write`, and npm exchanges that short-lived token for a package-scoped publish credential. `pnpm publish` has no OIDC support of its own — it packs a tarball and shells out to `npm publish`, and npm performs the exchange. That needs npm >= 11.5.1, newer than what Node 20 bundles, so the workflow enforces a floor. Provenance attestations are generated automatically.

Setting this up on npmjs.com (one-time, per package): **Settings → Trusted Publisher → GitHub Actions**, with repository `DemonHa/parser-kit` and workflow `release.yml`. A package that doesn't exist on npm yet has no settings page, so the workflow can't publish a brand-new package on its own. `@parser-kit/prisma` went through this: 0.1.0 was published by hand before the version PR that first released it was merged. Before merging the version PR that first releases one, publish that version once by hand from a maintainer machine, on the version PR's branch so the bumped version is what goes out (`pnpm build`, then `pnpm publish --access public --no-git-checks` in the package directory: pnpm, so `catalog:` and `workspace:` are rewritten; that one release has no provenance attestation), then add the trusted publisher on npmjs.com as above. If the same version PR also bumps `@parser-kit/core`, the hand-published package depends on a core version that only reaches npm when the workflow publishes it, so it can't be installed until then: merge the version PR right after. (The first `@parser-kit/sql` and `@parser-kit/dbml` releases were in this case. The first `@parser-kit/prisma` release wasn't: its core source was 0.3.3's, already on npm.) `--no-git-checks` is needed because pnpm only publishes from `main` without asking, and the version PR's branch is `changeset-release/main`. Later releases go through the workflow, and `pnpm -r publish` skips the version that is already on the registry. Adding an `NPM_TOKEN` secret would put a static credential back in front of the OIDC exchange — don't.

Two gotchas inherited from this setup:

- The publish must run on a **GitHub-hosted runner**. npm rejects OIDC from self-hosted runners with HTTP 422.
- `changesets/action`'s own `published` output is **always `false`** here. It detects a release by parsing changesets' `New tag:` lines, which only `changeset publish` prints — `pnpm publish` doesn't. For the same reason it creates no tags or GitHub Releases. Don't gate anything on it: the tag step below asks the npm registry whether each package's version at the pushed commit is published, and finds the commit that set it.

### Tags and GitHub Releases

After `changesets/action`, the Release workflow runs `scripts/release-tags.mjs` on every push to `main`. For each public package it takes the version in `package.json` at the pushed commit (`GITHUB_SHA`, not the checkout: in version mode the action leaves the checkout on `changeset-release/main`). Once that version is on npm, it:

- tags it `name@version` (changesets' format, e.g. `@parser-kit/core@0.3.3`) on the `chore(release): version packages` commit that set it, found on `main`'s first-parent chain. It never tags HEAD. A version set by any other commit, or not yet on npm, is skipped and reported. An existing tag is never moved: one at the right commit is kept, one elsewhere is reported;
- creates a GitHub Release for the tag, with `latest=false` and the package's CHANGELOG section for that version as its notes (a link to the CHANGELOG, with a warning, if the section is missing). An existing release is left alone.

It is idempotent, so any push to `main` catches up on what an earlier run missed. That includes a version the registry hadn't served yet: npm can take minutes to serve a version just published, so a 404 is retried with backoff (5, 10, 20, then every 30 seconds) until 4 minutes after the run started. That window is shared by all the packages, so a version that never shows up costs it once, not once per package, and no package is started after 5 minutes (the step's timeout is 8). It only ever looks at current versions, so versions released before it existed have no tags. Its first run, on the push that merges the step, tags the versions current then; if it misses any, a later push catches up. Failures never fail the release job: the script turns them into `::warning::` annotations, exits 0 and writes a report to the job summary, and the step has `continue-on-error` and a timeout. The job's `contents: write` covers tags and releases. To see what it would do, run `node scripts/release-tags.mjs` with `GITHUB_TOKEN` unset: without a token it's a dry run that creates nothing (`GITHUB_SHA` picks the commit, HEAD by default). Tags made with the workflow's `GITHUB_TOKEN` don't trigger other workflows.

The tarball is also verified in CI rather than merely built: it must carry `LICENSE`, `README.md`, both module builds, and no test files, and it's installed into a scratch project and imported through both ESM and CJS entry points.
