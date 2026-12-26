# AGENTS.md — @parser-kit/core

Workspace rules, commands and the plan and PR review loops are in the root
`AGENTS.md`; this file adds what is specific to this package.

A generic, zod-like parser toolkit: describe a grammar as schema **values** and
get the parser, the AST, and its TypeScript types out of one declaration
(`Infer<typeof rule>` reads the output type the way `z.infer` does). The kit
knows nothing about any particular language. See the root `README.md` and
`CONTRIBUTING.md` for workspace tooling, and `README.md` here for the full
user-facing guide.

## Orientation

Start with `README.md` (concepts + API) and then read `../../examples/js-lite/grammar.ts`
and `../sql/src/postgres/grammar.ts` (the published `@parser-kit/sql`) top to bottom — the two
grammars are the fastest way to learn the kit and are its genericity/integration tests.

## Public API

`src/index.ts` re-exports the parsing API (no default export); `src/print/index.ts` and `src/print/testing.ts` are the separate `@parser-kit/core/print` and `@parser-kit/core/print/testing` entries (see below). The parsing pieces:

- **Lexing** — `defineLexer`, the `readers.*` library (`number`, `string`,
  `dollarString`, `lineComment`, `blockComment`, `operator`, `regex`,
  `templateChunk`, `custom`), `LexContext`, mode/transition types.
- **Combinators** — `token`, `seq`, `field`, `skip`, `oneOf`, `attempt`,
  `optional`, `delimited`, `sepBy`, `repeat`, `lazy`, `custom`, `word`, `phrase`,
  `identifierLike`, and `bindTokens`.
- **Expressions** — `pratt`.
- **Grammars** — `defineExpression`, `defineGrammar` (each grammar exposes
  `parse` / `diagnose` / `parseValue`).
- **Support** — `ParseError`, `Infer`, `stripSpans`, `Position`/`Span`, the
  `describe*` label helpers, and the lower-level `Rule`/`ParseContext`/`Token`
  types for hand-written `custom()` rules.

**Changing the public API is a breaking change for published consumers.**
The kit is released to npm as `@parser-kit/core`, so a break is no longer a
same-repo refactor — it needs a major bump and a changeset that says so.
Its published consumers in this repo are `@parser-kit/sql` and
`@parser-kit/dbml`. Downstream,
[database.io](https://github.com/DemonHa/database.io) uses core through `@parser-kit/dbml` ^0.3.0 (`parse` and `resolve`, and
`stringify` from its `./print` entry), which publishes its core dependency as
`^<core version>`, plus the `Printable` type from `@parser-kit/core/print` in
its transpiler. So a core release reaches database.io through dbml, and a core
minor makes database.io bump core and dbml together (dbml's `^` range moves
with a new dbml release, and the transpiler's own core dependency must
follow). database.io's old `@database.io/dbml-parser` (which imports
`ParseError`, `Position`, `createInputStream` and the trie helpers) is still in
its tree until database.io deletes it, but it is pinned to core 0.1.x and
frozen, so core changes here don't reach it.

## Internals — layered, bottom-up

`src/` layers cleanly; each file depends only on the ones above it:

- `input-stream.ts` (char cursor, single snapshot slot), `position.ts`, `trie.ts`
  (prefix-tree matcher) — the primitives.
- `token.ts` (`Token`, `TokenMatch`, `matchesToken`), `describe.ts` (error
  labels), `error.ts` (`ParseError`).
- `lexer.ts` — `defineLexer` + the whole `readers` library and mode engine.
  Its hot paths have fast versions that must lex exactly as the general ones:
  a stream from `createInputStream` whose `eof`/`peek`/`next` are its own is scanned
  through that stream's internal `scan` (`input-stream.ts`, not exported from
  the package); string and stateless-RegExp character classes, and the start
  classes of readers made by `readers.custom` and the comment and operator
  readers, get 128-entry ASCII tables; one-unit punctuation that no longer token starts with skips the trie on a
  `createInputStream` stream with its own `eof`/`peek`/`next`. The scan and
  that shortcut step aside for any other stream (a copy, or one whose `eof`,
  `peek` or `next` was replaced); the class and reader tables apply to every
  stream but answer only for ASCII, so function classes and non-ASCII
  characters go through the predicates as before. A reader whose `startsWith`
  was replaced after the lexer was defined is always asked.
- `combinators.ts` — the `Rule` combinators and `bindTokens`.
- `pratt.ts` — precedence climbing, built on `ParseContext`.
- `rule.ts` — `makeRule`, `createParseContext`, `Infer`, first-set machinery.
- `grammar.ts` — `defineExpression` / `defineGrammar` tie a lexer + root rule
  together and add recovery/trivia/error-reporting policy.
- `strip-spans.ts` — `stripSpans` for structural test comparisons.
- `print/` — the `@parser-kit/core/print` entry: `doc.ts` (the document IR and
  its builders), `render.ts` (the iterative, width-aware renderer),
  `printer.ts` (`definePrinter` / `extendPrinter`, typed exhaustive dispatch
  per union), `precedence.ts` (parenthesisation from a Pratt table, reading
  each group's bp/assoc plus the printer-only `nodes` / `rhs` fields that
  `pratt.ts` declares and ignores) and `quoting.ts`. `print/testing.ts` is the
  separate `@parser-kit/core/print/testing` entry (`fieldCoverage`), kept out
  of `./print` so test helpers never count against a printer's bundle. None of
  them imports anything from the rest of `src/` at run time, and nothing in
  the parse path may import them, so parse-only bundles stay the same size; a
  test in `print/render.test.ts` enforces the second rule.
  `scripts/verify-packages.sh` checks both subpaths from ESM, CJS and
  TypeScript and holds `./print` to a 3 KB min+gz budget. Its bench is
  `bench/render.bench.ts`.

## Authoring a grammar — gotchas that will bite you

- **TT is not inferable from a constraint-only position.** `seq`/`oneOf`/
  `defineExpression` derive the token union from their arguments, but standalone
  `token`/`word`/`phrase`/`identifierLike` can't. Call `bindTokens<TT>()` once
  per grammar module and use the bound factories so you don't repeat the generic.
- **`token()` returns a `Rule`; `match()` returns a `TokenMatch`.** Use the Rule
  form in `seq`/`skip`/`oneOf`/`optional`. Use `match()` only where a
  `TokenMatch` is expected — `delimited` open/close and `pratt` `match`-form
  operator args. Passing a `TokenMatch` where a `Rule` is required (e.g. `skip`)
  is a type error; wrap the token in a Rule instead.
- **Recursive rules need exactly one explicit annotation.** `const expr:
  Rule<Expr, TT> = pratt<Expr, TT>({...})` — same limitation as `z.lazy`. Use
  `lazy(() => rule)` for forward references.
- **`oneOf` commits on the first-set match; value-specific beats type-only.** A
  `word("ident","select")` branch wins over an `identifierLike` branch. Overlapping
  *committed* branches are a definition-time error; branches behind `lazy()` are
  validated on first parse instead. Wrap a shared-prefix branch in `attempt()`
  to opt it into full backtracking.
- **`optional`/`oneOf` don't backtrack unless `attempt`-wrapped.** An
  `optional(nameWord)` before a reserved keyword commits on the type-only first
  set then rejects — use `optional(attempt(nameWord))`.
- **Reader ordering matters.** In the `readers` array, comment readers must come
  before `operator` and `regex` (so `--`/`/*`/`//` win). `operator`'s `chars`
  must not overlap the punctuation trie's tokens — partition the character space.
- **Newline is not whitespace by default.** Either lex it as punctuation (DBML
  style) or add it to `whitespace` (JS style).

## Tests

Vitest, co-located as `*.test.ts` per module, plus the `packages/sql/test/`,
`packages/dbml/test/` and `examples/js-lite/` suites. One `pnpm test` at the repo root runs them all
(`pnpm types:check` / `pnpm lint` / `pnpm build` likewise). When you add a
feature:

- Add unit tests at the level it lives (lexer / combinator / pratt / rule /
  grammar) **and** exercise it end-to-end in one of the grammars
  (`packages/sql`, `packages/dbml`, `examples/js-lite`) if it's user-facing —
  the grammars are the genericity guard. `@parser-kit/sql` and
  `@parser-kit/dbml` are published consumers of core, so a core change that
  moves their output is a user-visible change in those packages too.
- **Keep every feature opt-in.** The kit's tests must stay green, and so must
  the parity goldens below: they are the sharpest check that observable
  parse/error output did not shift. They are also database.io's check now:
  its 93 byte-exact dbml goldens belong to its old parser (frozen on core
  0.1.x, and deleted with it). Its corpus inputs that the dbml corpus didn't
  already cover live on in `packages/dbml/test/corpus.ts` as the
  `database.io: …` entries, pinned by the dbml goldens, and
  `packages/dbml/test/print.golden.json` pins the DBML printer's output, which
  database.io's transpiler emits. Never regenerate a golden to make a change
  pass.
- **The parity harness is that check.**
  `packages/sql/test/parity.test.ts`, `packages/dbml/test/parity.test.ts` and
  `examples/js-lite/parity.test.ts` serialise the full AST — spans included, nothing
  stripped — for every statement in each grammar's corpus, plus the messages
  `diagnose()` collects for a fixed malformed-input list, and compare the result
  byte-for-byte against committed `parity.*.golden.json` files. A refactor
  that's meant to preserve behaviour (a performance rewrite, an internal data
  structure swap) is only green if those files are untouched. Regenerating them
  (`pnpm test -- -u` — a bare `-u` is swallowed by pnpm, which then exits 0
  without running anything) is a claim that observable output moved on purpose,
  and needs the same scrutiny and its own changeset line. Biome is configured
  not to format them, so `pnpm lint:fix` can't quietly rewrite the baseline.
- **The lexer differentials.** `test-support/lexer-compare.ts` (test-only, not
  built or published) lexes a text with two lexers, each on its own core's
  stream, and reports the first difference. `src/lexer.fastpath.test.ts` uses
  it for a seeded fuzz against `@parser-kit/core-0.3.1` (the published 0.3.1,
  an npm alias in the catalog) plus checks of `createInputStream` and the trie
  helpers, primitives database.io's old parser imported, which stay public
  API; `packages/sql`, `packages/dbml` and `examples/js-lite` each run their
  lexer definitions through both cores in `lexer-reference.test.ts`. A
  guard test fails if the alias stops resolving to the registry copy. When a
  lexer change is meant to change output, call the difference out as for a
  golden; once a release ships the current lexer, move the reference to it:
  rename the alias (`@parser-kit/core-<version>`) in the catalog, the four
  `package.json` files and the four test imports, and update the guard's path
  and the lockfile, so its name keeps saying which release it is.
- The `build` (`tsconfig.build.json`) compiles `src/` only; tests are excluded
  from it but are type-checked by `types:check`, as are the grammars in `../sql`
  and `examples/`. The published tarball ships `build/` plus `src/` (minus tests) so the emitted
  declaration maps resolve to real sources in editors. Don't commit `build/`.
