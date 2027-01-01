# AGENTS.md — parser-kit

The guide for coding agents (Claude Code, Codex, Cursor, Copilot and others) working in this repo. Humans: `CONTRIBUTING.md` covers the same ground in more depth. Claude Code reads this file through `CLAUDE.md`, which adds only Claude-specific notes.

## Repo map

| Path | What it is |
|---|---|
| `packages/core` | `@parser-kit/core`, the published toolkit (lexer, combinators, Pratt engine, grammars, `./print`) |
| `packages/sql` | `@parser-kit/sql`, the published PostgreSQL, MySQL, SQLite and SQL Server parsers and printers (one subpath per dialect) |
| `packages/dbml` | `@parser-kit/dbml`, the published DBML parser and printer, held to `@dbml/core` by a differential test |
| `packages/prisma` | `@parser-kit/prisma`, the published Prisma schema parser and printer (`prismaSchema`, `./resolve`, `./print`), held to Prisma's own engine (two pinned `@prisma/prisma-schema-wasm` engines, its corpus and verdict golden) by the acceptance, resolve and `format` differentials, and benchmarked against the engine and `@mrleebo/prisma-ast` |
| `examples/js-lite` | A JavaScript subset; not published; a genericity guard for core |
| `scripts/verify-packages.sh` | Packs and checks every tarball (contents, manifests, ESM/CJS/TS imports, size budgets) |
| `.github/workflows` | `ci.yml` (lint, types, tests on Node 18–24, the Package job), `sql-oracles.yml` (the advisory MySQL, SQLite and SQL Server oracles, a job per dialect, each run only when its files change), `prisma-oracle.yml` (the advisory Prisma engine oracle, run only when its files change) and `release.yml` (versions, publishes, then tags and releases each published version) |
| `.claude/` | Claude Code settings, the plan review hook, reviewer subagents and skills |
| `llms.txt`, `context7.json` | Pointers for AI tools that read a repo on demand: `llms.txt` (the llms.txt format) links the READMEs, skills and key docs by raw GitHub URL; `context7.json` tells Context7 what to index. Both are checked by `test/skills/llms.test.ts` |
| `plugins/parser-kit`, `.claude-plugin/` | The Claude Code plugin and marketplace: agent skills for people using the packages, tested by `test/skills/` (which also checks the root and package READMEs' links) |

**Before changing a package, read its `AGENTS.md`** (`packages/core/AGENTS.md`, `packages/sql/AGENTS.md`, `packages/dbml/AGENTS.md`, `packages/prisma/AGENTS.md`). They hold the internals, layout and rules this file doesn't repeat. Not every tool loads them on its own.

## Commands

Run from the repo root (Node >= 18 for published code; pnpm via `corepack enable`):

```sh
pnpm install
pnpm test                         # every suite: core, sql, dbml, prisma, js-lite, the .claude hook, the agent skills, the release script and the esbuild bundle check
pnpm types:check                  # tsc --noEmit in every package
pnpm lint                         # biome; pnpm lint:fix to apply fixes
pnpm build                        # packages/*/build
bash scripts/verify-packages.sh   # after pnpm build: what a consumer would install
pnpm bench:compare                # benchmarks against the committed baseline (not in CI)
pnpm oracle:mysql                 # the MySQL server oracle; needs docker, or MYSQL_ORACLE_84 / MYSQL_ORACLE_80
pnpm oracle:sqlite                # the SQLite engine oracle, in-process (Node >= 22); --update rewrites its goldens
pnpm oracle:sqlserver             # the SQL Server oracle; needs docker and SQLSERVER_ORACLE_ACCEPT_EULA=1, or SQLSERVER_ORACLE_2022 / _2019 with SQLSERVER_ORACLE_SQLCMD
pnpm oracle:prisma                # the Prisma engine oracle, in-process; --update rewrites its verdict golden
```

`pre-commit` runs `pnpm lint && pnpm test`; `commit-msg` runs commitlint.

## Conventions

- **Tests live at the level the change lives** (lexer, combinator, pratt, rule, grammar), and a user-facing core feature is also exercised end to end in one of the grammars.
- **Never regenerate a golden or snapshot to make a change pass.** The `parity.*.golden.json`, `print.golden.json` and `stringify.*.golden.sql` files pin observable output byte for byte. When output is meant to move, regenerate with `pnpm test -- -u` (the `--` matters: a bare `-u` is swallowed by pnpm, which exits 0 without running anything) and call the diff out in the PR.
- **`packages/sql/test/mysql/acceptance.golden.json` and `server-lists.golden.json`** hold MySQL servers' answers, so they are regenerated only through `pnpm oracle:mysql` (or from the artifact of the `sql-oracles` workflow's `mysql` job), never by `pnpm test -- -u`; after `server-lists.golden.json` moves, run `node scripts/mysql-keywords.mjs`.
- **`packages/sql/test/sqlite/acceptance.golden.json` and `engine-lists.golden.json`** hold the SQLite engines' answers, so they are regenerated only through `pnpm oracle:sqlite --update` (or from the artifact of the `sql-oracles` workflow's `sqlite` job), never by `pnpm test -- -u`; after `engine-lists.golden.json` moves, run `node scripts/sqlite-keywords.mjs`.
- **`packages/sql/test/sqlite/fixtures/dump/*.sql`** are the real sqlite3 3.55 CLI's `.dump` output (provenance in that folder's `README.md`), so they are regenerated only with that CLI, or with `pnpm oracle:sqlite --dumps` as a fallback, never by `pnpm test -- -u`.
- **`packages/sql/test/sqlserver/acceptance.golden.json` and `server-lists.golden.json`** hold SQL Server's answers, so they are regenerated only through `pnpm oracle:sqlserver` (or from the artifact of the `sql-oracles` workflow's `sqlserver` job), then `node scripts/sqlserver-keywords.mjs` if `server-lists.golden.json` moved.
- **`packages/sql/test/mysql/dumps/*-84.sql` and `*-80.sql`** are made by the oracle's real servers' own mysqldump, so they are regenerated only through `pnpm oracle:mysql` (or from the artifact of the `sql-oracles` workflow's `mysql` job), never by `pnpm test -- -u`; after they move, rewrite `dump-corpus.ts` with `MYSQLDUMP_CORPUS_WRITE=1 pnpm exec vitest run packages/sql/test/mysql/dump-corpus.test.ts`.
- **`packages/prisma/test/oracle/verdicts.golden.json`** holds the Prisma engines' answers on the corpus's mutants, so it is regenerated only through `pnpm oracle:prisma --update` (or from the artifact of the `prisma-oracle` workflow), never by `pnpm test -- -u`.
- **`packages/prisma/test/print/edge-cases.formatted.prisma`** is the Prisma engines' `format` output, so it is regenerated only with `PRISMA_PRINT_FIXTURE_WRITE=1 pnpm exec vitest run packages/prisma/test/print-format.test.ts`, never by `pnpm test -- -u`.
- **Public API** is each package's `src/index.ts`, plus each shipped SQL dialect's `packages/sql/src/<dialect>/index.ts` and `parser.ts` (postgres, mysql, sqlite, sqlserver), `packages/dbml/src/resolve/index.ts`, `packages/dbml/src/print/index.ts`, `packages/prisma/src/resolve/index.ts`, `packages/prisma/src/print/index.ts` and core's `./print` entries. Changing it is a breaking change for npm consumers.
- **Changesets.** Run `pnpm changeset` for every user-visible change to a published package; skip it for CI, tests, internal docs and agent tooling. The packages are pre-1.0: breaking changes and features are `minor`, fixes and docs `patch`.
- **Size budgets** live in `scripts/verify-packages.sh`. Raising one is a decision to call out in the PR, with the before and after sizes.
- Biome formats and lints everything not gitignored (2 spaces, 120 columns, double quotes); `*.golden.json` is excluded on purpose.

## Releases

Maintainers only; agents never publish. Merging to `main` with pending changesets opens the "chore(release): version packages" PR; merging that publishes through npm trusted publishing (OIDC). Never use `npm publish` or `changeset publish` (only `pnpm publish` rewrites `catalog:` and `workspace:` specifiers), and never add an `NPM_TOKEN`. After publishing, the workflow's `scripts/release-tags.mjs` tags each published `name@version` on the version-packages commit that set it and creates its GitHub Release (`latest=false`); it only warns on failure. Agents run it only with `GITHUB_TOKEN` unset, which makes it a dry run that creates nothing. Details are in `CONTRIBUTING.md`.

## Git

- Branch off the latest `main`; never push to `main`.
- Conventional commits (`feat(sql): …`, `fix(lexer): …`, `docs: …`, `chore: …`); commitlint enforces them.
- **No attribution.** No `Co-Authored-By:`, `Claude-Session:` or other agent trailers in commits, and no agent session links or "generated with" lines in PR bodies. The history stays clean.
- Never force-push once a PR is open; push fixes as new commits.
- Before every push: `pnpm lint`, `pnpm types:check`, `pnpm build`, `pnpm test`, `bash scripts/verify-packages.sh`.

## Plan review loop

Any non-trivial change starts with a plan the user signs off. Before you show it to them, review it in rounds:

1. **Write the plan** to `.plans/<slug>.md` (gitignored; Claude Code's plan mode writes there too).
2. **Run a round.** Start a fresh reviewer subagent (new context each round, never resumed) whose prompt starts with `Plan: <path>` and quotes the user's request. In Claude Code that is the `plan-reviewer` subagent, or `/review-plan`. It reports one finding per line, tagged:
   - substantive: `[blocker]`, `[bug]`, `[gap]` (missing step, test or requirement), `[risk]`, `[scope]` (does something not asked, misses something asked, or doesn't match the user's intent);
   - minor: `[misalignment]` (parts of the plan, or the plan and a repo fact, disagree in wording; fixed by editing text, not the design), `[docs]` (wording, typos, unclear prose).

   Out-of-scope ideas go under "Follow-ups", not into findings. The reply ends with exactly one of `VERDICT: clean`, `VERDICT: minor`, `VERDICT: changes`.
3. **Act on the verdict.**
   - `changes`: fix every substantive finding, then run the next round. A fix to code the plan describes names the test that will fail first.
   - `minor`: fix the misalignment and docs findings (text only), then stop. No more rounds.
   - `clean`: stop.
   - **At most 10 rounds.** After round 10, list what's unresolved as open questions in the plan and tell the user.
4. **Log each round** in the plan's `## Review log` section (one line: round, verdict, what changed). Keep status and sign-off notes in that section too.
5. **Get sign-off.** The plan file isn't in git, so show it to the user: Claude Code's plan-mode prompt shows it; otherwise put it in your reply (or a shareable page where your tool has one) and wait.

After a loop has ended, edits in the same turn are limited to the minor fixes and the log; a change after the user has spoken again starts a new loop. In Claude Code a hook (`.claude/hooks/plan-review.mjs`) enforces this loop; other tools should follow it as written.

## PR review loop

The user's rule, verbatim:

> Before you open the PR try to do review loops using subagents until there are no more review findings then you can push it up and open the PR if the only finding from the last review was docs only just fix those up and no more review rounds. When you are done and the changes looks good open a PR and wait for the CI to turn green and validate + fix + resolve any review comments

How to run it (Claude Code: `/review-pr`, with the `code-reviewer` subagent):

1. Each round, a fresh reviewer subagent reviews `git diff main...HEAD` against the PR's stated purpose, with the same tags and verdict line as plan reviews. In this loop only `[docs]` findings end it early: a `[misalignment]` (a comment or README that disagrees with the code) is substantive and gets another round. There is no round cap; repeat until a round is clean, or has only docs findings (fix those, no more rounds).
2. **Every code or behaviour fix comes with a test that failed before the fix.**
3. **Reviewers are scoped to the PR's purpose.** Out-of-scope findings go to a "Follow-ups" list in the PR body, not into the loop. Without these two rules the loops don't converge.
4. Run the pre-push checks, push, open the PR against `main` (title in conventional-commit form; body: summary, approach, tests, follow-ups; no attribution).
5. Wait for CI to go green and fix any failure. Then validate each review comment: fix it (with a failing-first test for code) or reply why not, and resolve the thread.
   - **The advisory `sql-oracles` workflow** (its `mysql`, `sqlite` and `sqlserver` jobs, checks `SQL oracle (mysql)`, `SQL oracle (sqlite)` and `SQL oracle (sqlserver)`; not required checks): investigate a red job like any failure. A real failure (a server's or engine's answer that disagrees, a stale golden) is fixed in the PR. An infrastructure failure (MySQL and SQL Server: an image pull, a server that won't start; SQLite: an install or a WASM load failure) gets one re-run of the failed job; if it persists, name it in the PR body. It doesn't block the merge. A job its PR doesn't touch shows as skipped, which is not a failure.
   - **The advisory `prisma-oracle` workflow** (check `Prisma oracle`; not a required check) is handled the same way: a real failure (an engine answer that disagrees with `verdicts.golden.json`, an unclassified engine message) is fixed in the PR; an infrastructure failure (an install or a WASM load failure) gets one re-run, then is named in the PR body. It runs only when its files change.

## Agent skills

`plugins/parser-kit/` is a Claude Code plugin, listed by the marketplace in `.claude-plugin/marketplace.json`. Its skills (`skills/parser-kit-{core,sql,dbml,prisma}/`) teach coding agents in *other* projects to use the published packages; they are not instructions for working on this repo. `test/skills/` keeps them honest: it type-checks and runs every `ts` block (`// → value` and `// throws: message` comments are assertions), checks the frontmatter against the Agent Skills spec and the links, and checks that every public export and dialect method is covered or allowlisted with a reason.

- **A change to a package's public API or documented behaviour updates its skill in the same PR.** The skills test fails on a new export or method nobody has covered, and on an example that no longer runs.
- **Mark API that isn't on npm yet `(unreleased)`** (or `(unreleased; details)`, which keeps its details). The plugin follows `main`, but users run the released package. The marker is allowed only while a pending changeset names that package, and `pnpm changeset:version` (`scripts/sync-skill-versions.mjs`) turns it into `(since X.Y.Z)` and bumps each skill's `metadata.package-version` in the release PR.
- **Use only spec frontmatter fields** (`name`, `description`, `license`, `compatibility`, `metadata`, `allowed-tools`), so the skills also work outside Claude Code.
- **Links:** relative links stay inside their own skill folder. Point anywhere else with a `https://github.com/DemonHa/parser-kit/blob/main/…` URL or a `node_modules/@parser-kit/<pkg>/…` path that the package publishes.
- The plugin has no `version`, on purpose: Claude Code versions it by the last commit that changed `plugins/parser-kit/`, so every merged skill change reaches users who update. Plugin-only changes need no changeset.
- Before a PR that touches the plugin, also run `claude plugin validate .` and `claude plugin validate plugins/parser-kit`. The expected warnings are the missing version (on purpose) and, from the plugin-directory checks, the missing icon (the plugin isn't submitted to that directory).

## More

`CONTRIBUTING.md` (workflow, versioning, benchmarks, release setup), `SECURITY.md` (untrusted input, hangs), and the package `AGENTS.md` files.
