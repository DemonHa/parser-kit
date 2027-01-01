# @parser-kit/dbml

## 0.3.2

### Patch Changes

- [#239](https://github.com/DemonHa/parser-kit/pull/239) [`04cf101`](https://github.com/DemonHa/parser-kit/commit/04cf10121606298cccaeb0e3044eb7246e18b85f) Thanks [@DemonHa](https://github.com/DemonHa)! - Docs: the README opens with what the package is and who it is for, adds a CI badge, and compares it with `@dbml/core` and `@dbml/parse` in a dated table whose cells link the tests, benchmarks and docs behind them.

- [#230](https://github.com/DemonHa/parser-kit/pull/230) [`1827e15`](https://github.com/DemonHa/parser-kit/commit/1827e1537ded1590f2c2c1826391a5b7e56fc485) Thanks [@DemonHa](https://github.com/DemonHa)! - Rewrite the npm description to lead with what the package is and how it is tested (held to @dbml/core by a differential test), and update the keywords to what ships: drop `erd` and `lexer`, add `printer` and `error-recovery`.
- Updated dependencies [[`20a790f`](https://github.com/DemonHa/parser-kit/commit/20a790f17d96fa0464760a182ecb32463a007698), [`1827e15`](https://github.com/DemonHa/parser-kit/commit/1827e1537ded1590f2c2c1826391a5b7e56fc485)]:
  - @parser-kit/core@0.3.4

## 0.3.1

### Patch Changes

- [#210](https://github.com/DemonHa/parser-kit/pull/210) [`32c3a65`](https://github.com/DemonHa/parser-kit/commit/32c3a65592d9f230d28745618bcdc3a4db12f80d) Thanks [@DemonHa](https://github.com/DemonHa)! - Load under esbuild bundles, notably Vite's dev server: `import "@parser-kit/sql/postgres"` (and the root and `/postgres/parser` entries) no longer fails with `Cannot read properties of undefined (reading 'first')`, so an `optimizeDeps.exclude` workaround is no longer needed. The fix is in `@parser-kit/core`; every SQL entry and `@parser-kit/dbml` are now checked to load and parse through an esbuild ESM bundle before each release.
- Updated dependencies [[`32c3a65`](https://github.com/DemonHa/parser-kit/commit/32c3a65592d9f230d28745618bcdc3a4db12f80d)]:
  - @parser-kit/core@0.3.3

## 0.3.0

### Minor Changes

- [#131](https://github.com/DemonHa/parser-kit/pull/131) [`88fc0a8`](https://github.com/DemonHa/parser-kit/commit/88fc0a812c571862c60dd23a8910268c297de20d) Thanks [@DemonHa](https://github.com/DemonHa)! - Print a DBML syntax tree back to DBML text with `stringify` from the new `@parser-kit/dbml/print` entry. Every construct prints, the `Dep`, `DiagramView`, `Metadata` and `use` / `reuse` elements, front matter and the `dep:` setting included. The output parses back to the same tree (spans aside), and the tree's own flags decide every spelling but keywords' case: a name's quotes, a string's form, a number's raw text, a Ref's, Dep's or Note's form. A Dep's bare-word values (`owner: data team`) are written as is, Metadata's known keys in lowercase, and a front-matter value with whitespace or a quote at either end in `"…"`, so every one reads back the same. The options, `indent` (default 2 spaces) and `width` (default: never break), change only layout. A hand-built tree no DBML text could produce throws `NotPrintableError`; a name that can't be written bare is quoted. Comments aren't kept. The README has a new "Printing DBML" section.

- [#121](https://github.com/DemonHa/parser-kit/pull/121) [`c702d1a`](https://github.com/DemonHa/parser-kit/commit/c702d1a343597d7adc10f663d3d957ac5b2d8da5) Thanks [@DemonHa](https://github.com/DemonHa)! - A Project property key that is an element keyword other than `Note` (`table:`, `ref:`, `dep:`, `Project:`, `indexes:`, …) is now a parse error, as in `@dbml/core`, which reads it as an element that can't appear in a project. These keys parsed as custom properties before.

- [#138](https://github.com/DemonHa/parser-kit/pull/138) [`9c02b44`](https://github.com/DemonHa/parser-kit/commit/9c02b4406a8eb8ed9616077d8271501cec210318) Thanks [@DemonHa](https://github.com/DemonHa)! - `resolve()`'s `warnings` now also cover records keys and refs, as `@dbml/core`'s compiler reports them as infos: a primary key column left out of the records with no default or increment, a `null` primary key, a primary key or unique value repeated across rows, and a ref whose value is `null` or that the records at its other end don't have (core checks the referenced side too under `>`, `<` and `<>`). In a workspace, each warning is in the file of the field or records block it points at, and a ref warning can come from another file's ref.

- [#135](https://github.com/DemonHa/parser-kit/pull/135) [`e6d8c12`](https://github.com/DemonHa/parser-kit/commit/e6d8c12300d814382c80cdb16aaedd42413db7f4) Thanks [@DemonHa](https://github.com/DemonHa)! - `resolve()` returns `warnings` beside `errors`: records values that don't fit their column, at the field. They cover a value of the wrong type, more digits than a real type's precision or scale, a string longer than its type's length, a value outside an enum, and `null` in a `not null` column with no default. `@dbml/core`'s compiler reports the same as infos. `warnings` is always present (`ParseError[]` for a document, `FileError[]` for a workspace), so code that spreads or compares the whole result sees a new key; no existing field changes.

### Patch Changes

- [#140](https://github.com/DemonHa/parser-kit/pull/140) [`7da796a`](https://github.com/DemonHa/parser-kit/commit/7da796a861f9322a97b5760773f7513bd22f771a) Thanks [@DemonHa](https://github.com/DemonHa)! - The README's benchmarks are re-measured against `@dbml/core` and `@dbml/parse` 13.1.1 (they named 12.1.0), as ranges over three runs.

- [#133](https://github.com/DemonHa/parser-kit/pull/133) [`c49fb34`](https://github.com/DemonHa/parser-kit/commit/c49fb3417a2c6238993abff30ec7613e57539b66) Thanks [@DemonHa](https://github.com/DemonHa)! - Parsing is faster: the lexer's identifier classes now take core's ASCII fast path. Output is unchanged.

- [#125](https://github.com/DemonHa/parser-kit/pull/125) [`182c531`](https://github.com/DemonHa/parser-kit/commit/182c53179158b509e0f9fb22b80241db93fb658e) Thanks [@DemonHa](https://github.com/DemonHa)! - `diagnose` recovers better from a missing `}`: the body now ends at the next line that starts an element (`Expected "}" but found "Table"`), instead of reading the elements after it as its own lines. A `[` or `(` left open now ends at its first line break after a value (`Expected "," or "]" but found a new line`), instead of running to the next brace. `parse` reports these errors at the same places as `diagnose`.

- [#141](https://github.com/DemonHa/parser-kit/pull/141) [`9dc2699`](https://github.com/DemonHa/parser-kit/commit/9dc26999589252c28d561701ce4fac0f681126e7) Thanks [@DemonHa](https://github.com/DemonHa)! - The README's known differences now note that a trailing empty field in a ref or primary key column draws its warning at the field, one per row, where `@dbml/core` puts it at the records block's `{`, once for all such rows in the block.

- [#126](https://github.com/DemonHa/parser-kit/pull/126) [`5ba61d4`](https://github.com/DemonHa/parser-kit/commit/5ba61d4957cd755cbbce3aa7dc1807d74f1a09f8) Thanks [@DemonHa](https://github.com/DemonHa)! - A workspace host's `read` that returns something other than a string or `undefined` now throws a clear `TypeError` instead of failing inside the lexer (`input.charAt is not a function`). A sync `read` that returns a promise names `dbml.parseWorkspaceAsync` and `dbml.diagnoseWorkspaceAsync`, which take one. The README also says how a relative entry reads a `use` path such as `///.x`.
- Updated dependencies [[`c49fb34`](https://github.com/DemonHa/parser-kit/commit/c49fb3417a2c6238993abff30ec7613e57539b66)]:
  - @parser-kit/core@0.3.2

## 0.2.0

### Minor Changes

- [#111](https://github.com/DemonHa/parser-kit/pull/111) [`c50dfec`](https://github.com/DemonHa/parser-kit/commit/c50dfec491b65b0495db307d00c51ed3af1c3170) Thanks [@DemonHa](https://github.com/DemonHa)! - Parse data lineage, `Dep`, as `@dbml/core` 13 reads it:
  
  - the short form `Dep name: raw_orders -> stg_orders [settings]`;
  - the long form `Dep name [settings] { a -> b  note: '…'  key: value }`;
  - inline `[dep: <- source]` / `[dep: -> target]` settings on tables and columns.
  
  A new `Dep` element (`type: "dep"`) holds `DepEdge` items with endpoints kept as written (`{ path: Ident[] }`), plus notes and `key: value` properties. The exported `Element` union gains `Dep` and the `Setting` union gains `{ kind: "dep", arrow, target }`, so an exhaustive `switch` over either needs a new case.
  
  `dbmlLexer` now emits `->` and `<-` as single punctuation tokens. They used to be two tokens each (`-` and `>`, `<` and `-`). A `[dep: …]` setting that used to be a custom property is now read as lineage, as in `@dbml/core`, except in a table partial, where it stays a custom property. The top-level error message's list of elements now ends in `"records" or "Dep"`.

- [#112](https://github.com/DemonHa/parser-kit/pull/112) [`c396866`](https://github.com/DemonHa/parser-kit/commit/c3968660287938b840b7266cd7ec50a80ee19b09) Thanks [@DemonHa](https://github.com/DemonHa)! - Parse `DiagramView name { Tables { … }  Notes { … }  TableGroups { … }  Schemas { … } }`, as `@dbml/core` 13 reads it. Each block lists one name per line, or `*` for everything in its category; a `*` line in the view's own body shows everything; a view or block may be empty. A new `DiagramView` element (`type: "diagramView"`) holds `blocks`: `{ type: "block", category, entries }`, or `{ type: "all" }` for a `*` line. The exported `Element` union gains a member, so an exhaustive `switch` over it needs a new case. The top-level error message's list of elements now ends in `"Dep" or "DiagramView"`.

- [#110](https://github.com/DemonHa/parser-kit/pull/110) [`c89101d`](https://github.com/DemonHa/parser-kit/commit/c89101dbd0e4b22bd6d536e7183c994ecc85f9ac) Thanks [@DemonHa](https://github.com/DemonHa)! - Parse front matter: `key: value` lines between two `---` lines at the very start of a file. They land in a new optional `frontMatter` field on the document (`{ type: "frontMatter", entries, span }`), read the way `@dbml/core` reads them. An architecture file (`diagram_type: arch` or `architecture`) still fails, now at its first element with `Expected a schema element but found an architecture file (diagram_type: …)`, and `diagnose` reports that once. `resolve()`'s model gains `frontMatter`: each key's last value, or `null`, as `@dbml/core` keeps it.
  
  `DbmlTokenType` gains `"frontMatter"`: `dbmlLexer` emits the block at the start of a file as one token, where it used to emit `-` punctuation. An exhaustive `switch` over token types needs a new case.

- [#113](https://github.com/DemonHa/parser-kit/pull/113) [`1e6864c`](https://github.com/DemonHa/parser-kit/commit/1e6864c7805ac36fd3d3abc61ca8cecf8c06c383) Thanks [@DemonHa](https://github.com/DemonHa)! - Parse `Metadata <Table|Column|TableGroup|Note|Ref|Dep> name { key: value … }` blocks, as `@dbml/core` 13 reads them. A new `Metadata` element (`type: "metadata"`) holds its `target` kind, its `name` as written (one to three parts), and `items` of `{ type: "property", key, value }`; values are those a custom property takes, except that each kind's known keys (`note`, `headercolor`, `color`) take one type, as in `@dbml/core`, and are stored lowercased. Whether the target exists, and a key given twice, are left to `resolve()`, which doesn't apply Metadata yet. The exported `Element` union gains a member, so an exhaustive `switch` over it needs a new case. The top-level error message's list of elements now ends in `"DiagramView" or "Metadata"`.

- [#116](https://github.com/DemonHa/parser-kit/pull/116) [`c27bd11`](https://github.com/DemonHa/parser-kit/commit/c27bd11090ed1dd32c663638a39b3eff2dd03919) Thanks [@DemonHa](https://github.com/DemonHa)! - `resolve()` now resolves Deps, DiagramViews and Metadata, as `@dbml/core` 13 does. The model gains `deps` and `diagramViews`:
  
  - **`deps`.** Every `Dep` element, and each inline `[dep: …]` setting as a Dep of its own. Each Dep has its `note`, `color` and custom properties, and edges with an `upstream` and a `downstream` end (a schema, a table and, for a column-level edge, its columns), whichever way the arrow was written.
  - **`diagramViews`.** What each view lists, per category, read as `@dbml/core` reads its lines: `null`, `{ all: true }` for `*`, or the names it lists, resolved.
  
  Metadata blocks are applied to their targets in source order:
  - `note` and the target's colour key set those fields;
  - any other key is a custom property, merged with the target's own by name in any case, the block winning.
  
  Every custom property now has an `origin` (`"setting"` or `"metadata"`). Sticky notes gain `properties`. A Dep with no edges is left out of the model, as in `@dbml/core`.
  
  New errors:
  - **Deps:** an endpoint that doesn't resolve; a column that depends on itself; an edge given twice; a Dep block with more than one downstream table, or with both table and column edges; a Dep key given twice; a colour that isn't 3 or 6 hex digits.
  - **DiagramViews:** a name that doesn't resolve; a name listed twice; a view defined twice.
  - **Metadata:** a target that doesn't resolve, or a Ref or Dep name defined more than once; a key given twice; a colour that isn't 3 or 6 hex digits.
  - **Imports:** each `use` or `reuse` in a single document is reported as not loaded, and the rest resolves as if it imported nothing.

- [#117](https://github.com/DemonHa/parser-kit/pull/117) [`83d2b2a`](https://github.com/DemonHa/parser-kit/commit/83d2b2a2a28da44e39af25432280b0b9010bd881) Thanks [@DemonHa](https://github.com/DemonHa)! - `resolve()` now checks records as `@dbml/core` does, and types their values.
  
  New errors:
  - a row whose number of values differs from its block's column list;
  - an enum value in a row (`status.deleted`) whose enum or member doesn't exist.
  
  Each records row in the model gains `values` beside `fields`: each field read against its column's type, as `@dbml/core` types it (`{ type: "integer" | "real" | "bool" | "string" | "date" | "time" | "datetime" | "expression" | <type name>, value }`). For example, a number in an integer column is rounded down, `'Y'` and `0` in a boolean column are booleans, and any value in a string column is its text.
  
  Like `@dbml/core`, `resolve()` accepts a value that doesn't fit its column's type and keeps it as written; core reports such a value only as a warning. Unlike core, date and time values keep their text rather than being rewritten to ISO form, and in an enum-typed column an enum value keeps its member's name and a number its text, where core keeps no value.

- [#119](https://github.com/DemonHa/parser-kit/pull/119) [`34baa38`](https://github.com/DemonHa/parser-kit/commit/34baa38d6ddddc504668f641077f45c723d4a4fc) Thanks [@DemonHa](https://github.com/DemonHa)! - `resolve()` now takes a loaded workspace as well as a single document: `resolve(workspace)`, with the workspace `dbml.diagnoseWorkspace` returns, resolves every file as `@dbml/core`'s `parseDbmlProject` does. It returns `{ model, errors }`, where the model is the entry file's and the errors are `{ path, error }`, file by file.
  
  What a file sees:
  - its own declarations, and what its imports bring;
  - `use` makes the imports visible in the file, and `reuse` also passes them on to the files that import it, so `use` isn't transitive and `reuse` is;
  - a list imports the declarations it names (`table`, `enum`, `tablepartial`, `note`), everything in a `schema`, or a `tablegroup` with its tables, and `*` imports everything the file passes on;
  - an alias renames what it imports and hides the name it had;
  - a table's or enum's own alias is visible beside its name through `*` alone: a list or a table group makes it visible by the name it is listed by, and a `schema` import by its declaration's own alias or else its own name, in the schema it is shown in; `public` is always there, and holds table groups, which bring their tables.
  
  Refs, records, Deps and Metadata come along from the files a file reaches, when every name they use is visible in it. Metadata applies in import order (a later import's wins), and the file's own last. Every model entity's `source.path` is the file it is written in.
  
  New errors, at the import:
  - a name a list imports that the file doesn't have;
  - a declaration imported twice under one name;
  - an imported table whose partial isn't imported too;
  - a conflict between refs, records or Deps that two imported files bring;
  - an import of a file in which `resolve()` finds errors, or that imports one (load and syntax errors stay `dbml.diagnoseWorkspace`'s).
  
  A table group may list only its own file's tables; listing an imported one is an error at the group's member line.
  
  It accepts and rejects workspaces as `@dbml/core` does on ordinary imports (`use` and `reuse`, `*`, lists, aliases, `schema`, `tablegroup`). Where own aliases, schema-qualified names, `schema` imports, re-exported table groups and import aliases combine, the verdicts can differ, as the README lists: `use { table s.a }` from a file without schema `s`, for one, is an error here and imports nothing silently in `@dbml/core`. The model names a few imported declarations differently, as the README lists: a table group imported under an alias, or a table renamed by a `reuse` alias seen from a file further down, goes by that alias; a table made visible by its own alias keeps its own name through `*`, and goes by the one name another import makes it visible by, with no alias, also when a `schema` import brings it from a file that listed it; and a declaration imported under several names is one entity.

- [#109](https://github.com/DemonHa/parser-kit/pull/109) [`5c96eda`](https://github.com/DemonHa/parser-kit/commit/5c96edaf02d8b93398b9ef08f2acbbc1ae3add2b) Thanks [@DemonHa](https://github.com/DemonHa)! - Add `resolve()`, a semantic pass, on a new entry: `import { resolve } from "@parser-kit/dbml/resolve"`. It takes a parsed `DbmlDocument` and returns `{ model, errors }`. The model is what the document means, as `@dbml/core`'s model reads it: tables and enums filed by schema (`public` by default), table partials merged into the tables that inject them, two or more `pk` columns of one body (the table's, or one partial's) turned into a primary key index, inline refs listed with the other refs, aliases resolved, each ref side's cardinality and the side that holds the foreign key, records attached to their table, column types linked to their enum. Every entity carries `source: { path, span }` instead of a reference into the AST, so the model is plain data. The errors are `ParseError`s, in source order, for what `@dbml/core`'s validator rejects: names defined twice, names that don't resolve (ref endpoints, inline refs, index columns, partials, group members, records targets and columns, enum defaults), refs with different numbers of columns, refs from an endpoint to itself and two refs between the same endpoints, empty tables and enums, repeated settings and notes, `null` with `not null`, a table in two groups, a descending column in a primary key index, and colours that aren't 3 or 6 hex digits. A bad item is reported and left out of the model, and the rest still resolves. Record field counts and value types are not checked yet. The entry is separate so that a bundle that only parses leaves it out; the main entry is unchanged.

- [#115](https://github.com/DemonHa/parser-kit/pull/115) [`5340baa`](https://github.com/DemonHa/parser-kit/commit/5340baa42440e79a302ed185d7ca629ec1c32d85) Thanks [@DemonHa](https://github.com/DemonHa)! - Parse `use` and `reuse` imports, as `@dbml/core` 13 reads them: `use * from './base'`, `use { table users as u  enum status } from './base'` (one specifier per line; the kinds `table`, `enum`, `tablepartial`, `note`, `schema` and `tablegroup`, in any case), and `reuse` to pass the imports on. A new `Use` element (`type: "use"`) holds `reexport`, `imports` (`null` for `*`) and the `path` as written. `dbml.parse` reads the statements only; loading the files they name comes with the multi-file API. The exported `Element` union gains a member, so an exhaustive `switch` over it needs a new case. The top-level error message's list of elements now ends in `"use" or "reuse"`.

- [#118](https://github.com/DemonHa/parser-kit/pull/118) [`140a677`](https://github.com/DemonHa/parser-kit/commit/140a67721b02aafbca2976b049d113192dffd290) Thanks [@DemonHa](https://github.com/DemonHa)! - Load multi-file workspaces. `dbml.parseWorkspace(entry, host)` and `dbml.diagnoseWorkspace(entry, host)` load an entry file and every file its `use` / `reuse` statements reach, each once, in breadth-first order (cycles are fine), and `parseWorkspaceAsync` / `diagnoseWorkspaceAsync` take a host whose `read` returns a promise. The package reads no files itself: the host's `read(path)` returns a file's text or `undefined`, and an optional `resolvePath(importer, specifier)` replaces the default, which resolves paths as `@dbml/core` does (`\` read as `/`, relative to the importer, never above the root, `.dbml` added, an empty path or one starting at a root, `C:` included, not resolved) and applies the same to the entry path, without adding `.dbml`. The result is a `DbmlWorkspace` (the entry and its `files`, each with its `path`, `document` and `imports`), with errors as `FileError`s (`{ path, error }`), a missing file reported at the `use` that names it. New type exports: `WorkspaceHost`, `AsyncWorkspaceHost`, `DbmlWorkspace`, `DbmlFile`, `FileImport` and `FileError`. `resolve()` still takes one document; resolving names across files comes later.

### Patch Changes

- [#106](https://github.com/DemonHa/parser-kit/pull/106) [`ffc46df`](https://github.com/DemonHa/parser-kit/commit/ffc46df63164ee1fc6673539572c6125dd994c5e) Thanks [@DemonHa](https://github.com/DemonHa)! - README: a "Using with AI coding agents" section on installing the parser-kit Claude Code plugin, whose agent skills teach coding agents to use this package.

- [#108](https://github.com/DemonHa/parser-kit/pull/108) [`8eb81d8`](https://github.com/DemonHa/parser-kit/commit/8eb81d8055f881581d45a76b6829f0098be002b7) Thanks [@DemonHa](https://github.com/DemonHa)! - The README now says `@parser-kit/dbml` follows `@dbml/core` 13.1.1, the version its differential test now compares against (it was 12.1.0). Parsing is unchanged: the whole differential suite gives the same results against 13.1.1, with no new known differences. The benchmark figures in the README are still the ones measured against 12.1.0.

- [#114](https://github.com/DemonHa/parser-kit/pull/114) [`68611d0`](https://github.com/DemonHa/parser-kit/commit/68611d014365acf4e5f3f306bf27423e30f9d56a) Thanks [@DemonHa](https://github.com/DemonHa)! - Fix settings named after `Object.prototype` members. A settings list read `constructor` and `__proto__` through the prototype of its own lookup tables, so `[constructor]` produced a setting with no `kind`, `[__proto__]` threw a plain `TypeError` from `dbml.parse` and `dbml.diagnose` instead of a `ParseError`, and `[constructor: 1]` was rejected. These words now read like any other unknown word in every settings context: an unknown flag is a `ParseError`, and a `key: value` is a custom property where the context takes them. This is a robustness fix for untrusted input (see `SECURITY.md`): `parse` throws only `ParseError`s, `diagnose` never throws, and neither builds malformed nodes on these inputs.
- Updated dependencies [[`ffc46df`](https://github.com/DemonHa/parser-kit/commit/ffc46df63164ee1fc6673539572c6125dd994c5e)]:
  - @parser-kit/core@0.3.1

## 0.1.0

### Minor Changes

- [#103](https://github.com/DemonHa/parser-kit/pull/103) [`5e3d190`](https://github.com/DemonHa/parser-kit/commit/5e3d1905c9455526bba32bfd50dad347f9cdc249) Thanks [@DemonHa](https://github.com/DemonHa)! - First release of `@parser-kit/dbml`, a typed DBML parser built on `@parser-kit/core`. `dbml.parse(text)` parses a DBML document into a span-annotated `DbmlDocument` and throws a `ParseError` at the first error; `dbml.diagnose(text)` recovers at each settings list, body line and top-level element, and returns `{ ast, errors }` with every error it finds. It reads the DBML language as `@dbml/core` 12 does: `Project`, `Table` (schemas, aliases, settings, custom properties, column types and settings, notes), `Ref` in short, long and inline form with optional sides and composite endpoints, `Enum`, `indexes` and `checks`, `TableGroup`, sticky notes, `TablePartial` with `~partial` injection, and `records`. Keywords are case-insensitive and contextual, so they stay usable as names. `dbmlLexer` tokenizes DBML with comments kept, for highlighters, and every AST node type is exported. The package parses only: it doesn't resolve names, merge partials or validate. The README lists the deliberate differences from `@dbml/core` and what isn't supported yet (`DiagramView`, `Dep`, `Metadata`, `use` / `reuse`). Ships as dual ESM/CommonJS with type declarations, and depends only on `@parser-kit/core`.

### Patch Changes

- Updated dependencies [[`7ed2825`](https://github.com/DemonHa/parser-kit/commit/7ed2825629a1f8e19fcc3670a3945966d04c4dc8), [`2c0567b`](https://github.com/DemonHa/parser-kit/commit/2c0567b63b3b71d8ec31b8ca7e623c93a9ca46f1), [`87a9cbd`](https://github.com/DemonHa/parser-kit/commit/87a9cbd8e023c43d05ce29e33e7acc939eb3ce3c)]:
  - @parser-kit/core@0.3.0
