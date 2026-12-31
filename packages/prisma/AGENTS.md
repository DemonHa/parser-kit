# AGENTS.md — @parser-kit/prisma

Workspace rules, commands and the plan and PR review loops are in the root `AGENTS.md`; this file adds what is
specific to this package. Read `../dbml/AGENTS.md` too: this package is built like dbml, and its rules apply here
unless this file says otherwise. `../core/AGENTS.md` has the kit's internals and grammar-authoring gotchas.

A typed parser for the Prisma Schema Language (PSL), built on `@parser-kit/core` and held to Prisma's own schema
engine. **It is private (`"private": true`, version `0.0.0`) until its ship slice**: no changeset, no skill, no
`exports` map and no `verify-packages.sh` entry until then (`.changeset/config.json` has `privatePackages: false`, so
changesets neither versions nor publishes it). The target is the PSL that the Prisma 6.19 and 7.10 engines accept.

## Layout

- `src/` — the published code, once there is some.
  - `index.ts` — the parse-only entry (`prismaSchema` and the lexer, to come). It exports nothing yet.
  - The rest follows dbml: `text.ts`, `lexer.ts`, `grammar/` (one module per block, a `root.ts` registry, `common.ts`,
    `recovery.ts`), `files.ts` (schema folders), `print/` (the `./print` entry) and `resolve/` (the `./resolve`
    entry). The root `vitest.config.ts` already aliases `@parser-kit/prisma`, `/resolve` and `/print`.
- `test/` — vitest, one file per area.
  - `corpus/` — the schemas the oracle checks (`corpus.ts` lists them with each engine's verdict; `README.md`,
    `NOTICE` and `licenses/` give their provenance and licences). Groups: `database-io`, `real`, `examples`,
    `engine-tests` (prisma-engines' validation tests, each with the errors it recorded) and `multi` (schema folders).
  - `corpus.test.ts` — the manifest against the files, each entry's verdict on both engines, and each engine test's
    recorded errors against engine 7.
  - `oracle/` — the oracle harness (below).

## The oracle (`test/oracle/`)

- **The engines** (`engines.ts`): `@prisma/prisma-schema-wasm` as Prisma 6.19.3 and 7.10.1 ship it, through the catalog
  aliases `@prisma/prisma-schema-wasm-6` and `-7`, pinned in `../../scripts/prisma-oracle.json`. Test-only
  devDependencies: nothing in `src/` may import them. `loadEngines()` never throws; where the WASM can't load, the
  tests that need it skip with the reason in their title, and the pure tests still run. `ask()` normalises a
  document for an engine and maps its lines back. Moving a pin is its own change that re-runs every differential.
- **Normalisation** (`normalise.ts`): Prisma 7 rejects `url`, `directUrl` and `shadowDatabaseUrl` in a `datasource`, and
  Prisma 6 requires `url`. For 7 those lines are blanked; for 6 a `url` line is inserted after the datasource's `{`
  and the engine's lines are mapped back. **Our side (parse, diagnose, resolve, stringify) always reads the original
  text.** A mutant that drops or duplicates a datasource line is exempt and goes to the engines as it is.
- **Classes** (`classes.ts`): every engine message is `syntax`, `semantic` (with a category: names, types,
  attributes, keys, defaults, relations, mapping), `connector`, `config`, `preview` or `not-checked`. A message no rule
  covers throws, so a new engine message is never misread; add a rule (with a `classes.test.ts` case) rather than
  loosen one. Compare verdicts and lines with the engine, never messages: ours keep the kit's `Expected X but found
  Y` style.
- **Mutants** (`mutants.ts`): 50 per valid single-file document of the `database-io`, `real` and `examples` groups,
  seeded by the document's path, so adding a file only adds rows; at most 6,000 in all (`mutants.test.ts` fails past
  that: lower the quota in that PR). `engine-tests` are checked whole, never mutated; `multi` sets are checked whole
  until the schema-folder slice mutates them.
- **The verdict golden** (`verdicts.golden.json`, `verdicts.ts`): both engines' answers on every mutant, `[line,
  message]` per error. `pnpm test` reads it and never asks the engines about mutants; it fails when a mutant has no
  row or its text's hash differs, naming `pnpm oracle:prisma --update`. **Only `pnpm oracle:prisma --update`
  rewrites it** (`verdicts.oracle.test.ts`, run by `../../scripts/prisma-oracle.mjs`), never `pnpm test -- -u`.
  `--update` still fails on a pin mismatch, an engine that won't load, an unclassified message or too many mutants.

## Rules

- **The corpus is kept byte for byte** (`.gitattributes` keeps it LF). Mutant hashes and asserted line numbers depend
  on the exact text, and vendored files stay as their source has them. Add a file rather than edit one; a new file
  goes in `corpus.ts` with its verdicts and in `corpus/README.md` with its source, commit or version and licence.
  Permissive licences only (MIT, Apache-2.0, BSD); Apache-2.0 files also go in `corpus/NOTICE`.
- **Line-oriented.** Newlines are tokens and `\r` is whitespace; unlike dbml, newlines inside `( … )` and `[ … ]` are
  not whitespace, since the engine rejects arguments that span lines.
- **Keywords are case-sensitive and contextual, never reserved.** `model`, `enum`, `type`, `view`, `datasource` and
  `generator` start a block only at the start of a top-level line; every keyword gets a "keeps *word* usable as a
  name" test.
- **AST shape.** Blocks and members are discriminated by `type`, expressions by `kind`; every node has a `span`;
  fields that exist when a node is introduced are always present (`null` or `[]` when absent); flags are `?: true`.
  Expressions: `string` (decoded, its span covering the quotes), `number` (with dbml's `raw` rule), `constant`,
  `array` and `function`. Attribute names are paths (`@db.VarChar` is `{ namespace: "db", name: "VarChar" }`).
- **Comments stay in the AST**, unlike dbml: `prisma format` keeps them and the printer must reproduce them. A `///`
  run documents the declaration below it, or its own line's field when it trails; `//` is a `comment` member;
  `/* … */` is a `comment` with `block: true`.
- **Syntax errors only in `diagnose`.** Semantic checks live in `resolve()` and mirror the engine's, and no more.
- **Every intended difference from the engine** goes in the differential's allowlist with a reason and in the
  README's "Differences from Prisma" list.
