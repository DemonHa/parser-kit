# AGENTS.md — @parser-kit/prisma

Workspace rules, commands and the plan and PR review loops are in the root `AGENTS.md`; this file adds what is
specific to this package. Read `../dbml/AGENTS.md` too: this package is built like dbml, and its rules apply here
unless this file says otherwise. `../core/AGENTS.md` has the kit's internals and grammar-authoring gotchas.

A typed parser for the Prisma Schema Language (PSL), built on `@parser-kit/core` and held to Prisma's own schema
engine. It is published like dbml: three entries (`.`, `./resolve`, `./print`) in its `exports` map, pinned by
`test/entry.test.ts`; a changeset for every user-visible change; its agent skill
(`plugins/parser-kit/skills/parser-kit-prisma/`) updated in the same PR as a public-API or documented-behaviour change;
and its tarball, imports and size budgets checked by `scripts/verify-packages.sh` (raising a budget is called out in
the PR). `README.md` is the npm page; `test/readme.test.ts` runs its examples. The target is the PSL that the Prisma
6.19 and 7.10 engines accept.

## Layout

- `src/` — the published code.
  - `index.ts` — the parse-only entry: `prismaSchema` (`parse`, `diagnose`, `parseFiles`, `diagnoseFiles`),
    `prismaLexer`, `PrismaTokenType`, the AST's types and the schema-folder types. `prismaSchema` and the lexer are
    built on first use, so a bare import builds nothing (`test/lazy-entry.test.ts`).
  - `text.ts` — the lexical rules: word characters, whitespace, escapes and `isBareName`. The printer shares the
    name rules (`isBareName`, `isDigit`); it writes strings with its own escape table.
  - `lexer.ts` — the lexer (`prismaLexerDef()` builds its definition). Comments are tokens, not trivia: the grammar
    reads them, as they stay in the AST.
  - `grammar/` — `common.ts` (names, expressions, arguments, comments and documentation, `readBody`, the one
    `{ … }` body reader every block uses with its own member reader, and `readBlock`, a block's header and body),
    `config.ts` (`datasource`, `generator`), `model.ts` (`model`, `view` and `type`, which share one body: fields
    and their types), `enum.ts` (`enum`: values), `attribute.ts` (field and block attributes, read generically),
    `root.ts` (`BLOCKS`, the registry: a block is one module plus one line there, and the top-level loop) and
    `recovery.ts`. Each module defines its AST types; `src/ast.ts` re-exports them.
  - `resolve/` — the `./resolve` entry (`resolve()`, below): `index.ts` (the entry), `model.ts` (the resolved
    model's types, prefixed `Resolved…`), `resolve.ts` (the passes), `attributes.ts` (the attribute visitor and the
    argument coercions), `defaults.ts` (which `@default` fits which field), `documentation.ts` (the engine's
    documentation), `errors.ts` (reporting and how messages show values), `relations.ts` (`@relation`'s arguments,
    the engine's relation inference, the default referential actions and the relation validations) and `reserved.ts`
    (the engine's reserved names). It imports the AST's types, never the grammar or the lexer (`test/resolve.test.ts` checks).
  - `files.ts` — schema folders (`prismaSchemaFolder`): `parseFiles` and `diagnoseFiles` over the files the caller
    passes (`PrismaSourceFile`: `path`, `text`; the package never reads a file system). Each file parses on its own,
    as in the engine (a block left open at a file's end doesn't run into the next), with its own rows; files keep
    the order given (duplicate paths included), and errors (`FileError`: `path`, `error`) come in that order, as the
    engine reports them. `parseFiles` throws the first of them. It takes `diagnose` from `index.ts`, so it builds
    nothing itself. Which names the files share is `resolve()`'s.
  - `print/` — the `./print` entry (`stringify`, `NotPrintableError`): `context.ts` (the error, the settings, the
    name and path checks), `values.ts` (expressions, arguments, attributes, field types), `blocks.ts` (comments, the
    body table, blocks, the document) and `index.ts`. It imports only the AST's types, `../text` and
    `@parser-kit/core/print` (`print-grammar.test.ts` checks that). See "The printer" below.
  - The root `vitest.config.ts` aliases `@parser-kit/prisma`, `/resolve` and `/print`.
- `bench/` — the benchmarks (`pnpm bench`, rows in `bench-baseline.json`), against Prisma 7's engine (`validate`,
  `get_dmmf`) and `@mrleebo/prisma-ast` (`incumbent.ts` says what each measures): `prisma.bench.ts` on the corpus,
  `prisma.large.bench.ts` on generated schemas of about 1k, 5k and 17k lines and two long tokens, from
  `generate.ts` (deterministic; `withErrors` adds a syntax error to every nth model). `test/generated.test.ts`
  holds the generated schema to what the benches assume: clean here and in both engines, in `format`'s layout,
  and `withErrors`'s errors on the engines' lines. The lexer reads ASCII words from tables and builds long token
  text in a number buffer (`TextBuffer`): keep both when changing it, and compare `pnpm bench:compare`.
- `test/` — vitest, one file per area (`lexer`, `config`, `model`, `enum`, `attribute`, `comment`, `recovery`,
  `entry`, `lazy-entry`, `files`, `parity` with `parity.*.golden.json` and `malformed.ts`, `lexer-reference` over
  `lexer-samples.ts` and the corpus, and `acceptance`, the differential against the engines, over what `covered.ts`
  lists: every single-file corpus document (`SINGLE_DOCUMENTS`) and every `multi` set read whole (`COVERED_SETS`);
  `COVERED` also lists each set's files, which parity's AST golden holds file by file; its `SYNTAX_INVALID` names
  the ones both engines reject as syntax, which parity keeps out of the AST golden). `parity.files.golden.json`
  holds `diagnoseFiles` on the sets and on `MALFORMED_SETS`. The printer's: `print` (exact output, rule by rule),
  `print-format` (against the engines' `format`, with `FORMAT_DIFFERENCES` and `LEFT_OUT`, and the edge-case fixture
  in `print/`), `print-roundtrip`, `print-hand-built`, `print-golden` (`print.golden.json`), `print-grammar` and
  `print-helpers.ts`.
  - `print/` — `edge-cases.prisma` and its pinned `format` output `edge-cases.formatted.prisma`: not a corpus
    document, so it has no mutants. Written so that `format` only re-lays it out. The pinned output is read and
    compared, never a snapshot: regenerate it only from the engines, with `PRISMA_PRINT_FIXTURE_WRITE=1 pnpm exec
    vitest run packages/prisma/test/print-format.test.ts`, which writes it when both engines' `format` agree.
  - `corpus/` — the schemas the oracle checks (`corpus.ts` lists them with each engine's verdict; `README.md`,
    `NOTICE` and `licenses/` give their provenance and licences). Groups: `hand` (written for this repo, a few per construct, added by each grammar slice), `database-io`, `real`, `examples`,
    `engine-tests` (prisma-engines' validation tests, each with the errors it recorded) and `multi` (schema folders).
  - `corpus.test.ts` — the manifest against the files, each entry's verdict on both engines, and each engine test's
    recorded errors against engine 7.
  - `oracle/` — the oracle harness (below).
  - `resolve.test.ts` — the model, documentation, each check's error, the preview warnings, and `resolve()` on
    every mutant's recovered tree; `relations.test.ts` — relations: kinds, pairing, names, ends, join tables, the
    default referential actions per provider and mode, `Field.relation`, which relations the model keeps, and the
    relation errors' lines (every relation check also has a `SEMANTIC` entry in `resolve/semantic.ts`, whose line both
    engines must give; where another check fires on the same line, `relations.test.ts` pins the message); `resolve.differential.test.ts` — the resolve differential (below), with
    `resolve/projection.ts` (the model in DMMF's shape) and `resolve/semantic.ts` (the `SEMANTIC` and `PREVIEW`
    entries).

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
- **Mutants** (`mutants.ts`): 50 per valid single-file document of the `hand`, `database-io`, `real` and `examples` groups,
  and 50 per file of a valid `multi` set, each seeded by the file's path, so adding a file only adds rows; at most
  6,000 in all (`mutants.test.ts` fails past that: lower the quota in that PR). A set file's mutant carries `files`,
  the whole set with that file mutated, and is asked whole (sent un-normalised when it is exempt: each corpus set has
  its datasource in one file). `engine-tests` are checked whole, never mutated.
- **Across files** (`acceptance.test.ts`): "first" is in file order (the order given, which is the engines'), then
  line. Every file before the engines' first syntax error's must have no error of ours, or one an intended difference
  explains, and our first error in that file must be on its line.
- **The verdict golden** (`verdicts.golden.json`, `verdicts.ts`): both engines' answers on every mutant, `[line,
  message]` per error, or `[line, message, path]` for an error in another file of a set than the mutated one.
  `pnpm test` reads it and never asks the engines about mutants; it fails when a mutant has no row or its hash
  differs (its text's, or for a set file's mutant the whole set's: paths and texts in order), naming
  `pnpm oracle:prisma --update`. **Only `pnpm oracle:prisma --update`
  rewrites it** (`verdicts.oracle.test.ts`, run by `../../scripts/prisma-oracle.mjs`), never `pnpm test -- -u`.
  `--update` still fails on a pin mismatch, an engine that won't load, an unclassified message or too many mutants.

## Rules

- **The corpus is kept byte for byte** (`.gitattributes` keeps it LF). Mutant hashes and asserted line numbers depend
  on the exact text, and vendored files stay as their source has them. Add a file rather than edit one; a new file
  goes in `corpus.ts` with its verdicts and in `corpus/README.md` with its source, commit or version and licence.
  Permissive licences only (MIT, Apache-2.0, BSD); Apache-2.0 files also go in `corpus/NOTICE`.
- **Line-oriented.** Line breaks are tokens: `\n`, `\r\n` and a lone `\r` (the engine's `NEWLINE`), so `\r` is never
  whitespace. Rows count `\n` only, as the engines' line numbers do, so a lone `\r` ends a line without starting a
  row: anything that depends on lines (documentation, rule 1's multi-line comment) reads line-break tokens or the
  text, not rows. Unlike dbml, line breaks inside `( … )`, `[ … ]` and `{ … }` values are not whitespace, since the
  engine rejects values that span lines. The line rules: after a block's `{` only one comment may follow on its line
  (D-1), and it must end there (D-2); `}` closes a body only as the first item of a line; one member per line.
- **Keywords are case-sensitive and contextual, never reserved.** `model`, `enum`, `type`, `view`, `datasource` and
  `generator` start a block only where a top-level item starts: at the start of a line, or after a block's `}` or a
  comment on the same line (`} generator b {`, as in the engine); every keyword gets a "keeps *word* usable as a
  name" test.
- **AST shape.** Blocks and members are discriminated by `type`, expressions by `kind`; every node has a `span`;
  fields that exist when a node is introduced are always present (`null` or `[]` when absent); flags are `?: true`.
  Expressions: `string` (decoded, its span covering the quotes), `number` (with dbml's `raw` rule), `constant` (a
  path as written), `array`, `function` and `object` (which only the Prisma 7 engine reads: the parser accepts the
  union of what the two engines accept). Attribute names are paths (`@db.VarChar` is `{ namespace: "db", name: "VarChar" }`).
- **Comments stay in the AST**, unlike dbml: `prisma format` keeps them and the printer must reproduce them. A `///`
  run on the lines directly above a declaration (no blank line or other comment between) is its `documentation`;
  every other comment is a `comment` member (`doc: true` for `///`, `block: true` for `/* … */`), and the one that
  ends an item's line is the item's `comment` (a trailing `///` there is `resolve()`'s documentation for it).
- **The AST of models, enums and attributes** (`grammar/model.ts`, `enum.ts`, `attribute.ts`). The schema-folder,
  printer and `resolve()` slices build on it at once, so a change to a node's shape is called out in its PR and
  agreed with the coordinator first.
  - `model`, `view` and `type` blocks share one shape, `ModelBlock<K>` (`Model`, `View`, `CompositeType`):
    `name`, `documentation`, `comment` (after `{`), `members` (`ModelMember`: `Field | BlockAttribute | Comment`) and
    `span` (keyword to `}`; the last member, or the `{`, when `}` is missing). An `enum` has the same shape with
    `members` of `EnumMember` (`EnumValue | BlockAttribute | Comment`).
  - A `field` has `name`, `fieldType`, `attributes` (`FieldAttribute[]`), `documentation`, `comment` and a `span`
    from its name to its last attribute (or type). An `enumValue` is the same without `fieldType`.
  - `fieldType` is `{ kind: "named", name, optional?, list?, span }` or
    `{ kind: "unsupported", value, optional?, list?, span }` for `Unsupported("…")` (`value` decoded); its `span`
    runs from the name (or `Unsupported`) to the `?` or `]` after it, if any (else to the name, or the `)`). `Type[]?` parses (`list` and `optional`): `resolve()` rejects it, as
    the engine's validator does. A type is a name, never a path, and may be digit-led (`resolve()` reports an
    unknown type). The engine's legacy forms (`a: Int`, `Int!`, `[Int]`), a missing type, a space inside `[]` and a
    type alias (`type A = String`) are syntax errors on their line, as in the engine.
  - A `fieldAttribute` (`@…`) and a `blockAttribute` (`@@…`, a member line, with its line's `comment`) have
    `namespace` (the path's first word when it has a dot: `db` in `@db.VarChar`), `name` (the rest as written:
    `VarChar`, `b.c` in `@a.b.c`, empty in `@a.`) and `args` (`null` without parentheses, `[]` for `()`).
    Attributes are generic: the grammar knows no attribute names.
  - A block attribute takes no documentation: a `///` above `@@x` stays a `comment` member.
- **The engine's documentation, for `resolve()`.** The AST's `documentation` is syntactic (above); the engine's
  (DMMF `documentation`) differs, and `resolve()` computes it from the members. Probed on both engines: inside a
  body, the last comment run before a field or enum value documents it even across blank lines and block attributes;
  in a run, `///` and `/* */` lines count (`/* */` trimmed), `//` lines are skipped, and the lines are joined with
  `\n`; a trailing `///` or `/* */` comment is appended on a new line. At the top level, a run documents a block only
  when it ends on the line directly above it (and one above a `datasource` or `generator` passes on to the next block).
  A `/* */` line that isn't its run's first keeps part of its `/*`: the engine cuts two characters off its match,
  which starts at the line's indentation (`resolve/documentation.ts`).
- **The printer** (`print/`) lays a tree out as `prisma format`'s layout pass does (prisma-engines'
  `psl/schema-ast/src/reformat.rs` and `renderer/table.rs` at `d1b3f377`): a body is a table of columns (a field's
  name, type and attributes; a property's name and `= value`; an enum value's name and its attributes, concatenated),
  padded per alignment group in UTF-8 bytes, a blank line starting a new group; one blank line after every block;
  the block attributes at a body's end after one blank line. It never edits the tree: it doesn't sort attributes,
  move block attributes, drop the comment after a `{`, rewrite a block comment or add a relation field, all of which
  `format` does, so `print-format.test.ts` compares only documents `format` merely re-lays out (`LEFT_OUT` pins the
  rest). Blank lines aren't nodes: it reads them from spans (a hand-built tree prints without them), unlike dbml's printer
  and despite core's `Printable` doc ("A printer never reads spans"). It keeps a `///`
  comment member apart from an item below it with a blank line, so it doesn't read back as documentation, and keeps an
  item on a block's `}` line there (`format` isn't idempotent on it). Every intended difference from `format` goes in
  `FORMAT_DIFFERENCES` with its reason and documents and in the README's "Differences from `prisma format`";
  `LEFT_OUT` and the summary counts are pinned, and a moved count is called out in the PR. Spans count only when
  in order, so a tree edited after parsing doesn't read wrong blank lines. Strings are re-encoded from their value:
  the AST keeps no escapes.
- **Syntax errors only in `diagnose`.** Semantic checks live in `resolve()` and mirror the engine's, and no more.
- **`resolve()`** ports the engine's passes in its order: names, types, attributes (an attribute set is visited by
  name; what no visit takes is unknown, and an argument no visit takes is not an argument; `@relation`'s arguments
  among them), the relation inference (`relations.ts`, always run: each relation field paired with its opposite by
  explicit name and model, and the kind from the two arities and whether `fields` are written), then the validations, which run only when nothing
  earlier failed, as the engine returns early. They follow `validations.rs`'s order: composite cycles and composite
  types outside MongoDB, unknown default functions, database-name clashes, then per model and view (models first)
  its unique criterion and keys, its scalar fields (client names, native-type prefixes), its relation fields
  (ambiguity, which **ends the validations** as the engine `return`s there, then client names and ignored related
  models) and its indexes; enums' database names; then each relation's checks. Relation checks that depend on the
  connector's capabilities are left out (classed `connector`); the relation mode is `relationMode`, or the deprecated
  `referentialIntegrity` the engine still reads. A construct behind a preview feature gets a warning, never an error, and stops nothing.
  For a document, errors and warnings are plain `ParseError`s, sorted by position; for a schema folder
  (`PrismaSchemaFiles`, one namespace across its files) they are `FileError`s, in file order, then by position, and
  each entity's `source.path` is its file's. A bad item is reported and left out. The model holds no AST nodes.
- **The resolve differential** (`test/resolve.differential.test.ts`), on both engines: every single-file covered
  document and folder both accept resolves with no errors and projects onto `get_dmmf`'s datamodel, relation fields and
  `isReadOnly` included; every `SEMANTIC` entry, and every engine test both reject with semantic errors only, gets a
  `resolve` error on an engine's line; every `PREVIEW` entry a warning; the default referential actions match those
  the engines' cascade-cycle errors name (DMMF shows only written actions); on every mutant that parses, `resolve`
  errs exactly when an engine has a semantic error (`config`, `connector` and `not-checked` answers are excluded and
  counted; an `attributes` error on a datasource or
  generator line, a value of the wrong kind in configuration, counts as `config`). Its counts are pinned; there is no allowlisted
  difference yet (one would be an R-n entry, with its reason, there and in the README); the composite-cycle walk's,
  which no engine answer can show, is the README's R-1.
- **Every intended difference from the engine** goes in the differential's allowlist (`DIFFERENCES` in
  `test/acceptance.test.ts`) with a reason and in the README's "Differences from Prisma" list. The differential's
  summary test pins its counts; a moved number is called out in the PR.
