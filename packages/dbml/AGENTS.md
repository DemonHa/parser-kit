# AGENTS.md — @parser-kit/dbml

Workspace rules, commands and the plan and PR review loops are in the root
`AGENTS.md`; this file adds what is specific to this package.

A typed DBML parser built on `@parser-kit/core`. The incumbent, and the de facto
spec, is [`@dbml/core`](https://www.npmjs.com/package/@dbml/core) 13.x (its
`dbmlv2` parser). The package entry is a `dbml` object with `parse` and
`diagnose`, plus the lexer (`dbmlLexer`, `DbmlTokenType`) for highlighters. The
semantic pass, `resolve`, is a second entry, `@parser-kit/dbml/resolve`, and
the printer, `stringify`, a third, `@parser-kit/dbml/print`. It
is published to npm as `@parser-kit/dbml` (first release 0.1.0). See
`../core/AGENTS.md` for the kit's internals and grammar-authoring gotchas, and
`../sql` for the package this one mirrors.

## Layout

The layout below is where code goes; a new construct follows it.

- `src/` — the published code.
  - `index.ts` — the package entry.
  - `workspace.ts` — the multi-file loader behind `dbml.parseWorkspace` and
    its siblings: one generator yields each path to read, and a sync and an
    async driver feed it, so the two can't drift. It reads through the
    caller's host only; the package never touches a file system.
  - `text.ts` — the lexical rules the lexer and the printer share: the
    word-character classes, `isBareWord` (whether a name may be written
    bare) and the note dedent (`dedentNote`, which `lexer.ts` re-exports for
    the grammar). Its own module so the printer doesn't load the lexer.
  - `lexer.ts` — the lexer, the parse-stream wrapper (comments dropped,
    identifiers case-folded, and line breaks restored inside brackets after an
    unterminated string, for `diagnose`, and where a list was left open) and
    the raw-name lookup. Front matter at the very start of a file is one
    `frontMatter` token.
  - `grammar/` — one module per construct (`table.ts`, `column.ts`, `ref.ts`,
    `enum.ts`, `project.ts`, `note.ts`, `indexes.ts`, `group.ts`,
    `partial.ts`, `injection.ts`, `records.ts`, `front-matter.ts`, `dep.ts`, `diagram-view.ts`, `metadata.ts`, `use.ts`), the shared rules in `common.ts` (names,
    strings, values, the settings framework, the `{ … }` body reader and
    `defineElement`), `recovery.ts` (what `diagnose` skips after an error, and
    which errors it drops as cascades), and two registries: `root.ts`
    (`ELEMENTS`, the top-level elements, plus the top-level loop and its
    recovery) and `table-items.ts`
    (`TABLE_ITEMS`, what may appear in a table body besides columns). Each
    module defines its AST types next to its rules; `src/ast.ts` only
    re-exports them. A new construct is a new module plus one line in a
    registry; a new setting is one line in its context's `SettingsSpec`
    (`COLUMN_SETTINGS`, `TABLE_SETTINGS`, …), plus a member of the `Setting`
    union in `common.ts` when it has a new `kind`. An element whose header
    may end in `:` (`Ref:`, `Dep:`) or that may have no name passes
    `colonHeader` / `nameOptional` to `defineElement` (and `use` / `reuse`,
    whose header is `*` or `{`, pass `importHeader`), which the top-level
    recovery reads; a context whose custom values differ (a Dep's take bare
    words) sets `customValue` on its spec.
  - `resolve/` — the `@parser-kit/dbml/resolve` entry (`index.ts`): the
    semantic pass (`resolve.ts`), what each file of a workspace sees of its
    imports (`workspace.ts`) and the types of the model it returns
    (`model.ts`). It imports the AST's types and `ParseError`, never the
    grammar, so that a bundle that only parses leaves it out, and the
    grammar never imports it.
  - `print/` — the `@parser-kit/dbml/print` entry (`index.ts`: `stringify`,
    `NotPrintableError`, the options): `context.ts` (the error, the layout
    state and helpers), `values.ts` (names, strings, numbers, values, and the
    checks on fields printed verbatim), `settings.ts` (each settings list's
    context, mirroring the grammar's `SettingsSpec`s), `table.ts` (table-body
    items) and `elements.ts` (elements and the document). It imports the
    AST's types, `../text` and `@parser-kit/core/print` only, never the lexer
    or the grammar (`test/print-grammar.test.ts` checks).
- `test/` — vitest, one file per area (`table.test.ts`, `ref.test.ts`, …) so
  parallel changes add files instead of editing a shared one. `entry.test.ts`
  pins the public surface, and `readme.test.ts` runs the README's examples. The corpus (`corpus.ts`; documents that import other files are in `workspace-corpus.ts`, outside `CORPUS`, with their own golden, along with `WORKSPACE_SETS`, whole workspaces the differential loads with `@dbml/core`'s `parseDbmlProject` through `coreWorkspace` in `differential-shared.ts`), the parity harness and its
  goldens (`parity.*.golden.json`) and the differential tests against
  `@dbml/core` live here too: `differential.test.ts` (the parser's verdicts,
  and the models on a common shape: `projection.ts` maps `resolve()`'s model,
  `core-projection.ts` core's) and `resolve.differential.test.ts` (`resolve()`
  against core's validator, and its warnings against core's infos through
  `coreInfos`, on `RECORDS_WARNINGS` and the corpus), which share
  `differential-shared.ts`.
- `bench/` — comparisons against `@dbml/core` (its full `Parser.parse`) and
  `@dbml/parse` (its lex + parse stage alone); `incumbent.ts` says what each
  one measures, `generate.ts` builds the large schemas. `bench-baseline.json`
  at the repo root keys on their file paths and group names.

Only `build/`, `src/` and the changelog are published (`files` in
`package.json`), plus the files npm always adds; CI's Package job
(`../../scripts/verify-packages.sh`) fails if tests, benches, goldens or
fixtures reach the tarball.

## Rules

- **The public API is `src/index.ts`, `src/resolve/index.ts` and
  `src/print/index.ts`** (the `./resolve` and `./print` subpaths). `test/entry.test.ts` pins their exported values, the
  parameters and return types of the `dbml` methods and `resolve`,
  and the package's `exports` map; any change to the exports updates it. Don't
  export grammar internals (rules, the raw-name lookup). A new subpath also
  needs a `typesVersions` entry, and `verify-packages.sh` entries (required
  files, ESM and CJS smoke imports, TypeScript consumer checks, a size budget).
- **Add a changeset** (`@parser-kit/dbml`) for every user-visible change: new
  syntax, a moved AST shape or error message, a new export. The package is
  pre-1.0, so breaking changes are `minor` (see `../../CONTRIBUTING.md`).
- **Match `@dbml/core`'s syntax.** Accept what it accepts and reject what it
  rejects, syntactically. Where its docs and its implementation disagree,
  follow the implementation. Semantic checks (unknown tables, duplicates, empty
  tables, partial merging, colour validation) are not parse errors. Every
  intended difference goes in the differential test's allowlist with a
  reason, and in the README's "Differences from @dbml/core" list. An input
  `@dbml/core` crashes on (rather than rejects) has no verdict to compare: it
  goes in `CORE_CRASHES` in `test/corpus.ts` instead, which the differential
  test pins as a crash and the benches leave out, and in that README list.
- **Keywords are case-insensitive and contextual, never reserved.** `Table`,
  `table` and `TABLE` are the same keyword, and a column, table, enum value or
  alias may still be named `note`, `ref`, `indexes`, `checks`, `records`,
  `table`, `enum`, `project`, `pk`, `null`, `default` or `as`. Every keyword gets
  a "keeps *word* usable as a name" test. Decide between a keyword and a name
  with token lookahead in a `custom()` rule, not with `attempt()`.
  The one exception follows `@dbml/core`, which reads `keyword: value` in a
  Project body as a nested element: a Project property key may not be an
  element keyword other than `note` (`ELEMENT_KEYS` in `grammar/project.ts`).
- **Newlines are tokens.** DBML is line-oriented, but newlines inside `[ … ]`
  and `( … )` are whitespace. Treat `\r` as whitespace so CRLF files parse.
- **AST shape.** Elements and items are discriminated by `type`, values and
  settings by `kind`. Every node carries a `span`; string and identifier spans
  include their quotes. Identifiers keep their raw case and a `quoted?: true`
  flag; the one exception is the key of a known `key: value` setting stored
  as a `property` (`headercolor`, a Ref's `color`, an index's `name` and
  `type`, a check's `name`, a Dep body's `color`, a Metadata kind's known
  keys), which is lowercased so it reads like the other
  known settings. Settings are an ordered list in source order, duplicates kept. Fields
  that existed when a node was introduced are always present (`null` or `[]`
  when absent); fields added later are optional and left out when absent, so
  existing trees stay byte-identical. Flags are `?: true`.
- **Numbers keep their source text unless it is a plain integer.** A number is
  `{ kind: "number", value, raw? }`. `raw` is the literal as written with any
  sign folded in (a space after the sign is dropped: `- 1.5` gives `-1.5`), and
  is present whenever that text is not exactly what
  `String(value)` gives back for an integer: any `.`, exponent, trailing zeros,
  leading zeros or a value outside the safe-integer range. `42` and `-7` have no
  `raw`; `1.50`, `1e5`, `-0.0` and `007` do. This matches `@parser-kit/sql`.
- **Strings are decoded.** `'…'` is single-line and processes escapes;
  `'''…'''` may span lines, processes escapes and carries `multiline: true`.
  Only note values are dedented, `'…'` and `'''…'''` alike, with
  `dedentNote` (`src/text.ts`) (as `@dbml/core` does); an index's `note:` setting is the
  exception, and other strings, such as a `'''` default, keep their text as
  written. Double-quoted text where a string is expected (a note, a default, a
  property value) is a string too, as in `@dbml/core`, flagged
  `doubleQuoted: true`. Backtick expressions are kept raw.
- **Error recovery.** `diagnose` resynchronises at a settings list's next `,`
  or `]`, a body's next line and the next element that starts a line, and
  records errors through `report` in `recovery.ts`, never `ctx.report`
  directly, so cascades are dropped in one place. A body read with `readBody`
  and a list read with `readSettings` recover with no extra code; a header
  with a list before its `{` also passes on `openSwallowed` (see
  `readHeaderSettings`), for a `{` an unterminated string took with it. Look ahead
  with `lookAhead` / `peekPastNewlines`, not `ctx.peekAhead`, so a lexer error
  met in lookahead is recorded rather than losing the item. A body ends, with a missing-`}` error, at a
  line that starts an element (`startsElementInBody`: its scan stays outside brackets and stops at a `}`,
  `Note` and `records` don't count, and a `keyed` body of `key: value` lines
  takes only a `{` header; a stray `}` the top level meets after it is taken as
  that body's own, one per body ended), and the parse stream ends a list left open at
  its first line break after a value (`forParsing`). Neither may fire on a
  valid document. `parse` must still
  throw exactly `diagnose`'s first error; the parity harness checks it.
- **Semantic checks live in `resolve()`, never in the grammar.** It mirrors the
  checks `@dbml/core`'s validator and model make, and no more: a check core
  doesn't make is out of scope. The differential tests hold it to core: every
  `CORPUS` document resolves with no errors to core's model; every `SEMANTIC`
  document (`corpus.ts`: valid syntax, one validator error, tagged with core's
  code) is rejected by both; and every corpus mutant this package parses gets
  the same verdict from `resolve()` as from core, apart from the mutants listed
  under a parse-level known difference. A new check adds a `SEMANTIC` entry and
  a test in `resolve.test.ts`. `resolve()` also mirrors the infos `@dbml/core`'s
  compiler reports about records values, as `warnings`; a new warning adds a
  `RECORDS_WARNINGS` case (`corpus.ts`) rather than a `SEMANTIC` entry, and the
  differential compares them with core's (`coreInfos`), apart from the pinned
  `RECORDS_WARNING_DIFFERENCES`. A bad item is reported and left out of the
  model, and resolution goes on. The model holds no AST references: each entity
  has `source: { path, span }`.
- **Error messages.** Parse errors use the core style, `Expected X but found Y`,
  with readable displays (`"Table"`, `a column type`, …). Semantic errors
  from `resolve()` state the problem plainly instead (`Table "users" is defined
  twice`), as core's validator does, and point at the name at fault (or at
  the ref, setting or value when there is none). Error
  tests match `ParseError.msg` exactly, plus `start`.
- **Unit tests** compare `stripSpans(ast)` with `toEqual`, and assert spans on at
  least one multi-line document per construct. A change that adds a construct
  also adds realistic multi-line documents to `test/corpus.ts`.
- **Never regenerate a golden to make a change pass.** `test/parity.*.golden.json`
  pin every corpus AST (spans included) and every `diagnose()` message. When
  output is meant to move, regenerate with `pnpm test -- -u` from the repo root
  (a bare `-u` is swallowed by pnpm), rebase on the latest `main` first, and call
  the diff out in the PR. Biome ignores `*.golden.json`.
- **The printer** (`src/print/`). Every parsed tree, `diagnose`'s recovered
  trees included, prints to text that parses back to the same tree (spans
  aside), and printing that again gives the same text, under every option;
  `test/print-roundtrip.test.ts` holds it over the corpora and the mutants.
  The tree's flags decide every spelling (`quoted`, `multiline`,
  `doubleQuoted`, `raw`, a Ref's or Note's `form`, a `pk`'s spelling, a
  column's bare flags); the options (`indent`, `width`) change only layout. A
  field written verbatim is checked first, and a hand-built value no DBML
  text gives throws `NotPrintableError` with a stable `reason`; a name that
  can't stand bare is quoted instead (`isBareWord`, which is also
  `@dbml/core`'s rule). A note value prints only when `dedentNote` gives it
  back. A new construct, setting or value kind adds its printer case (the
  `definePrinter` tables fail the build until it does), its context in
  `print/settings.ts` (checked against the `SettingsSpec`s by
  `test/print-grammar.test.ts`) and round-trip coverage; `print.golden.json`
  pins the printed corpus. Dep, DiagramView, Metadata, `use` / `reuse`, front
  matter and the `dep:` setting throw `not-yet-printable` until their printers
  land; `PRINT_PENDING` (`test/print-helpers.ts`) names the documents that
  use them.
- **`@dbml/core` is only ever a test and bench dependency**, pinned to an exact
  version in the workspace catalog, and so is `@dbml/parse` (bench only), kept
  at the version `@dbml/core` depends on. Upgrading them is its own change that
  re-runs the differential test and updates the allowlist.
- **README.** `README.md` is the npm page. A change that adds syntax, moves
  the AST, changes recovery or adds a difference from `@dbml/core` updates it
  in the same change. `test/readme.test.ts` reads its code examples out of the
  README and runs them, and checks its prose claims with equivalent inputs, so
  keep the two in step.
- **Before pushing**, run the checks listed in the root `AGENTS.md`
  (`verify-packages.sh` included).
