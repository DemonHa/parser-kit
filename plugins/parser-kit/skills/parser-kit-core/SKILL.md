---
name: parser-kit-core
description: "Build or extend a lexer, grammar, Pratt expression parser or AST printer in TypeScript with @parser-kit/core, the zod-like toolkit where rules are plain values and Infer<typeof rule> gives the AST type. Use when the project depends on @parser-kit/core or the user wants a hand-written, typed parser for their own language, or is debugging its lexing, parse errors or precedence. Not for parsing SQL, DBML or Prisma schemas: @parser-kit/sql, @parser-kit/dbml and @parser-kit/prisma already do that (see the parser-kit-sql, parser-kit-dbml and parser-kit-prisma skills)."
license: MIT
metadata:
  package: "@parser-kit/core"
  package-version: "0.3.4"
---

# Using @parser-kit/core

A generic parser toolkit: describe a grammar as schema **values** and get the parser, the AST **and its TypeScript types** from one declaration. No code generation, no grammar files. The kit knows nothing about any language.

## Read first

- **`node_modules/@parser-kit/core/README.md`** is the full API guide, and it matches the installed version. When it and this skill disagree, the README wins. The installed version is in `node_modules/@parser-kit/core/package.json`.
- `node_modules/@parser-kit/core/src/` ships the sources and `build/esm/` the type declarations: read them when the README is not enough.
- Example grammars, best read top to bottom before designing a new one:
  - [examples/js-lite/grammar.ts](https://github.com/DemonHa/parser-kit/blob/main/examples/js-lite/grammar.ts): root-rule dispatch, newline as whitespace, a full `pratt()` table, load-bearing `attempt()`, template-literal lexer modes.
  - [packages/sql/src/postgres/grammar.ts](https://github.com/DemonHa/parser-kit/blob/main/packages/sql/src/postgres/grammar.ts) (also in `node_modules/@parser-kit/sql/src/` when sql is installed): a folding lexer with `word()` / `phrase()` keywords, keyword tiers, Pratt keyword operators, hand-written `custom()` rules, `diagnose()` recovery. Large: search it, don't read it whole.
  - [packages/dbml/src/grammar/](https://github.com/DemonHa/parser-kit/tree/main/packages/dbml/src/grammar): a keyword-led, newline-significant language, one module per construct, settings lists.
- Tested, runnable examples of everything below: [references/recipes.md](references/recipes.md). Printing an AST back to text: [references/printing.md](references/printing.md).

## Workflow for a new grammar

1. **Lexer first** (`defineLexer`). Decide the token vocabulary as a string union (`"kw" | "ident" | "punc" | "num" | "str" | "comment"`). Prefer the built-in `readers.*` over `readers.custom`: they already handle backtracking, end of input and span/value separation.
2. **Bind tokens once**: `const { token, match, word, phrase } = bindTokens<TT>()`, so call sites don't repeat the generic. `match` exists only here, not as a top-level export.
3. **Statements from combinators**: `seq` with `field` / `skip`, `oneOf`, `optional`, `delimited`, `sepBy`, `repeat`, `lazy`. Name output properties with `field`, drop syntax with `skip`, reshape with `.map((value, span) => …)`.
4. **Expressions with `pratt()`**. Never hand-roll precedence with nested `oneOf`.
5. **Wrap with `defineGrammar`**: the `root:` form for languages without leading statement keywords, or `expressions: [defineExpression(…)]` for keyword-led languages (it derives the root loop, the top-level error message and the recovery sync set).
6. **Types come out, not in**: `type Node = Infer<typeof rule>`. A recursive rule needs exactly one explicit `Rule<T, TT>` annotation, the same limitation as `z.lazy`.
7. **Test** each sub-rule with `grammar.parseValue(rule, text)` and compare with `stripSpans` (see Testing).

## Key decisions

- **Newlines are not skipped by default.** Lex `"\n"` as punctuation (newline-significant languages, DBML style) or add it to `whitespace` (JS style). For ASI-style rules use `ctx.newlineBefore()` in a `custom()` rule, not a newline token.
- **Keyword strategy**, two mutually exclusive approaches:
  - A keyword token type: `keywords: { type: "kw", words: ["table", ["primary", "key"]], caseInsensitive: true }`. Multi-word entries match across whitespace.
  - A folding lexer (PostgreSQL style): the identifier rule gets `fold: "lower"`, keywords never get their own token type, and rules match them by value with `word("ident", "select")` / `phrase("ident", "primary", "key")`. `identifierLike("ident", { exclude })` is "an identifier that isn't reserved".
- **`oneOf` is LL(1).** It dispatches on `first()` sets with no backtracking; a value-specific branch beats a type-only one, and overlapping committed branches are an error, thrown by the oneOf's first parse. A shared prefix (`(a, b) => a` vs `(a + b)`) needs `attempt(rule)`, which opts that branch into snapshot and rollback. Use `attempt` sparingly: it hides better error messages. `errorReporting: { preferFarthest: true }` on the grammar reports the deepest failure instead.
- **`optional` and `oneOf` don't backtrack** unless the branch is `attempt`-wrapped: `optional(name)` before a reserved word commits on the type-only first set and then fails, so write `optional(attempt(name))`.
- **`token()` returns a `Rule`, `match()` a `TokenMatch`.** Use rules in `seq` / `skip` / `oneOf` / `optional`. Use `match()` only where a `TokenMatch` is expected: `delimited`'s open, close and separator, and a Pratt group's `match` form.
- **`delimited` flavours**: `interleaved: true` for comma-style lists; `false` for separator-terminated lines, where blank and comment lines collapse. `recover: true` keeps the sibling items in `diagnose()` when one item fails.
- **Reader order matters.** Readers run in listed order, before keywords, identifiers and punctuation. Comment readers go before `readers.operator` and `readers.regex`, and `readers.operator`'s `chars` must not overlap the punctuation tokens.
- **Error labels.** Every lexer rule and reader takes `display: "a number"`: these are the words users see in `Expected … but found …`. Always set them, and use `.describe(label)` on rules for the same reason. Never leak internal type names.
- **Grammar options**, all off by default: `errorReporting.propagateLexerErrors` (a lexer error inside an `attempt()` branch is reported instead of silently rolled back), `strictDelimited` (a list still open at end of input is an error instead of closing there), `errorReporting.preferFarthest`.

## Pitfalls

- Compare ASTs with spans removed: `stripSpans(value)`. Every engine-made node carries `span: { start, end }`, each a `{ row, col }` with a 1-based row and a 0-based column.
- `.map(fn)` receives `(value, span)`: take the span from there when you build your own nodes.
- Context-sensitive lexing (JS regex vs division, template literals) is built in through lexer **modes**, **transitions** and `LexContext`. Don't write a second lexer pass. A `pop` at the root mode is a no-op by design, so a stray `}` becomes a parse error.
- Pratt tables: higher `bp` binds tighter. Operators sharing a leading token (`NOT LIKE`, `NOT IN`) must be **one** group that dispatches internally. Same-precedence comparisons go in one `assoc: "nonassoc"` group so mixed chains error. A custom `parse` re-enters with `h.parseRhs(minBp)`, never through the whole expression rule. A `when: (ctx, left) => boolean` guard lets a group decline a token; keep it pure.
- `custom(parseFn, { expected, first })` is the last-resort escape hatch over a `ParseContext`; it must declare `first` to take part in `oneOf` dispatch.
- `parse` throws the first `ParseError` (`msg`, `start`, `end`; `message` adds the position). `diagnose` returns `{ ast, errors }` and never throws. Subclass `ParseError` to keep your own error identity.
- If your package exposes a grammar built on core, list `@parser-kit/core` in `dependencies` and let consumers share it: two copies mean two `ParseError` classes, and `instanceof` fails across them.
- Deprecated, don't use: `Rule.print`, `Rule.inverse`, `custom(…, { print })`, the second argument of `map(fn, inverse)` and the `Printer` type. Printing lives in `@parser-kit/core/print` ([references/printing.md](references/printing.md)).

## API map

| Need | Use (all from `@parser-kit/core`) |
|---|---|
| Tokenize | `defineLexer` → `Lexer` (`lexer.tokenize(createInputStream(text))` returns a stream whose `next()` gives a `Token` or `null`); `readers.number`, `readers.string`, `readers.dollarString`, `readers.lineComment`, `readers.blockComment`, `readers.operator`, `readers.regex`, `readers.templateChunk`, `readers.custom` (a `Reader`); `CharClass`; `LexContext` |
| Match tokens | `token`, `word`, `phrase`, `identifierLike`, `bindTokens`; `TokenMatch` |
| Combine | `seq`, `field`, `skip`, `oneOf`, `attempt`, `optional`, `delimited`, `sepBy`, `repeat`, `lazy`, `custom` (over a `ParseContext`) |
| Expressions | `pratt` with a `PrattDef`; `PrattHelpers` (`h.parseRhs`) in custom `parse` callbacks |
| Grammar | `defineGrammar` → `Grammar` (`parse`, `diagnose`, `parseValue`); `defineExpression` → `ExpressionRule`, with a `KeywordMatch` |
| Types and utilities | `Infer`, `Rule`, `Span`, `Position`, `stripSpans`, `ParseError`, `InputStream` |
| Print an AST | `@parser-kit/core/print` and `@parser-kit/core/print/testing` ([references/printing.md](references/printing.md)) |

The label helpers (`describeFound`, `describeType`, `quoteList`, `renderLiteral`, `TypeLabels`) build `Expected … but found …` messages inside a `custom()` rule, the way the built-in rules do.

## Testing

- Unit-test sub-rules with `grammar.parseValue(rule, text)` and `expect(stripSpans(value)).toEqual(…)`.
- Test the lexer separately: tokenize a string and compare `type` / `value` pairs.
- Pin error messages: the `Expected … but found …` text is part of your grammar's contract. Test `parse` throwing (`msg`, `start`) and what `diagnose` collects on malformed input.
- When adding syntax, cover the lexer level, the rule level and one error case.

Report kit bugs at <https://github.com/DemonHa/parser-kit/issues>.
