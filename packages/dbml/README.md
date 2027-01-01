# @parser-kit/dbml

[![npm](https://img.shields.io/npm/v/@parser-kit/dbml.svg)](https://www.npmjs.com/package/@parser-kit/dbml)
[![CI](https://github.com/DemonHa/parser-kit/actions/workflows/ci.yml/badge.svg)](https://github.com/DemonHa/parser-kit/actions/workflows/ci.yml)

A typed [DBML](https://dbml.dbdiagram.io/docs/) parser and printer for JavaScript and TypeScript, built with [`@parser-kit/core`](https://www.npmjs.com/package/@parser-kit/core). It is for tools that read or write DBML and need a typed AST with source spans: editors, language servers, linters, formatters and schema tooling. It turns DBML into a span-annotated AST with exported TypeScript types, recovers from errors, loads multi-file workspaces, resolves a document to [`@dbml/core`](https://www.npmjs.com/package/@dbml/core)'s model and prints a tree back to DBML. A [differential test](https://github.com/DemonHa/parser-kit/blob/main/packages/dbml/test/differential.test.ts) holds it to `@dbml/core` 13.1.1, and the few deliberate [differences](#differences-from-dbmlcore) are listed below.

- **The DBML language as `@dbml/core` 13 reads it:** `Project`, `Table`, `Ref`, `Enum`, indexes and checks, `TableGroup`, sticky notes, `TablePartial`, `records`, `Dep` (data lineage), `DiagramView`, `Metadata` and `use` / `reuse` imports. The differential test runs the corpus, the malformed inputs and over 800 generated mutants through both parsers.
- **Fast.** About 1.8–2.3× faster than `@dbml/parse`'s lex and parse stage, and 8–21× faster than `@dbml/core`'s `Parser.parse`, which also validates and builds a model. See [Benchmarks](#benchmarks).
- **Recovers from errors.** `dbml.diagnose` reports every error it finds and keeps the rest of the document: a bad setting, line or element is dropped, not the whole file.
- **Resolves, when you ask.** `resolve()`, on its own `@parser-kit/dbml/resolve` entry, turns a document into `@dbml/core`'s model (partials merged, aliases and refs resolved, schemas defaulted) and reports what `@dbml/core`'s validator would. See [Resolving](#resolving).
- **Prints, too.** `stringify()`, on its own `@parser-kit/dbml/print` entry, prints a tree back to DBML text that parses back to the same tree. See [Printing DBML](#printing-dbml).
- **Typed.** Every element, table item, setting and value is a discriminated union member (`Element`, `TableItem`, `Setting`, `Value`, …), exported for `switch (node.type)` or `switch (node.kind)`.
- **Small.** About 16 KB minified and gzipped, `@parser-kit/core` included, with no other dependencies. `resolve()` adds about 11 KB and `stringify()` about 7 KB, each only to bundles that import it.
- **Dual ESM / CommonJS**, with type declarations. Node 18 or later.

## Compared with @dbml/core and @dbml/parse

`@dbml/core` is the reference DBML package: it parses DBML and SQL into its `Database` model and converts between them. `@dbml/parse` is the compiler that `@dbml/core` 13 depends on and [runs for DBML](https://github.com/DemonHa/parser-kit/blob/main/packages/dbml/bench/incumbent.ts) (`Parser.parse(text, "dbmlv2")`). Checked on 2027-01-01 against `@dbml/core` 13.1.1 and `@dbml/parse` 13.1.1. Our cells link the test, bench or README section that backs them, and sizes and licences come from [npm](https://www.npmjs.com/package/@parser-kit/dbml). Theirs cite [`@dbml/core`'s API docs](https://dbml.dbdiagram.io/js-module/core), the packages' npm metadata, or the type declarations `@dbml/parse` publishes (it ships no README).

| | `@parser-kit/dbml` | `@dbml/core` 13.1.1 | `@dbml/parse` 13.1.1 |
|---|---|---|---|
| What you get from DBML text | A typed AST: [discriminated unions](#the-ast-at-a-glance), plain objects | A `Database` model ([docs](https://dbml.dbdiagram.io/js-module/core)) | A syntax tree of `SyntaxNode` classes ([type declarations](https://www.npmjs.com/package/@dbml/parse?activeTab=code)) |
| Source spans | On every node ([AST](#the-ast-at-a-glance), [parity test](https://github.com/DemonHa/parser-kit/blob/main/packages/dbml/test/parity.test.ts)) | On the model's objects (tables, fields, indexes, refs, enum values, …): a `token` with their source position (type declarations) | `start` / `end` offsets and line/column positions on every node (type declarations) |
| Error recovery | `dbml.diagnose` ([tests](https://github.com/DemonHa/parser-kit/blob/main/packages/dbml/test/recovery.test.ts)) | Throws: `Parser.parse` on any syntax or semantic error ([as benched here](https://github.com/DemonHa/parser-kit/blob/main/packages/dbml/bench/incumbent.ts)), `parseDbmlProject` with `CompilerDiagnostics` ([docs](https://dbml.dbdiagram.io/js-module/core)) | Its parse stage collects syntax errors instead of throwing ([as benched here](https://github.com/DemonHa/parser-kit/blob/main/packages/dbml/bench/incumbent.ts)) |
| Multi-file (`use` / `reuse`) | `parseWorkspace` through a host you supply ([tests](https://github.com/DemonHa/parser-kit/blob/main/packages/dbml/test/workspace.test.ts)) | `setDbmlSource` and `parseDbmlProject` ([docs](https://dbml.dbdiagram.io/js-module/core)) | A `Compiler` over a project layout (type declarations) |
| `@dbml/core`'s model | `resolve()`, held to `@dbml/core`'s model and validator by a [differential test](https://github.com/DemonHa/parser-kit/blob/main/packages/dbml/test/resolve.differential.test.ts) | Its own model | Builds the raw JSON database that `@dbml/core` turns into its model |
| Editor services | None: no completion, go-to-definition or references | Through `@dbml/parse`: it re-exports the Monaco tokens, and `parser.DBMLCompiler` is that compiler (type declarations) | Diagnostics, completion, definition, references and code-action providers, and Monaco tokens (type declarations) |
| Back to DBML | `stringify()` from the AST, parsing back to the same tree ([round-trip tests](https://github.com/DemonHa/parser-kit/blob/main/packages/dbml/test/print-roundtrip.test.ts)) | From the model: `ModelExporter.export(database, "dbml")` ([docs](https://dbml.dbdiagram.io/js-module/core)); its own source edits on DBML text: rename a table or element, add a ref, set a note or setting, sync a Dep or DiagramView (type declarations) | No printer for a whole tree; source edits that return new DBML text or text edits: rename a table or element, add a ref, set a note or setting, remove an element, sync a Dep or DiagramView, `applyTextEdits` (type declarations) |
| DBML ↔ SQL | None | `importer.import` from MySQL, PostgreSQL, SQL Server, Snowflake, Oracle, schema.rb and JSON; `exporter.export` to MySQL, PostgreSQL, Oracle, SQL Server and JSON ([docs](https://dbml.dbdiagram.io/js-module/core)) | None |
| Size | About 16 KB min+gz with `@parser-kit/core` ([budget checked in CI](https://github.com/DemonHa/parser-kit/blob/main/scripts/verify-packages.sh)); 1.2 MB unpacked on npm, one dependency | 36.9 MB unpacked on npm; seven dependencies, among them `antlr4`, `lodash` and `luxon` ([npm](https://www.npmjs.com/package/@dbml/core)) | 1.8 MB unpacked on npm; three dependencies ([npm](https://www.npmjs.com/package/@dbml/parse)) |
| Speed (this repo's bench) | [Baseline](#benchmarks) | 8–21× slower in `Parser.parse`, which also validates and builds the model ([Benchmarks](#benchmarks)) | 1.8–2.3× slower in its lex and parse stage ([Benchmarks](#benchmarks)) |
| Licence | MIT | Apache-2.0 | Apache-2.0 |

- **Pick `@dbml/core`** when you need its DBML ↔ SQL importers and exporters, its `Database` model straight from SQL, or targeted edits to DBML text (rename a table, add a ref, sync a DiagramView). This package has no SQL conversion.
- **Pick `@dbml/parse`** when you want the editor services it ships (completion, go-to-definition, references, code actions) and the compiler `@dbml/core` itself runs.
- **Pick `@parser-kit/dbml`** when you want a typed, plain-object AST with spans, recovery, a printer and a small bundle, and `@dbml/core`'s model only when you ask for it through `resolve()`.

## Install

```sh
npm install @parser-kit/dbml
# or
pnpm add @parser-kit/dbml
```

`@parser-kit/core` comes along as a dependency. If you import from it directly (`ParseError` for an `instanceof` check, `stripSpans`), add it to your own dependencies too, in a range that matches the one `@parser-kit/dbml` declares, so both resolve to the same copy.

## Usage

| Export | What it is |
|---|---|
| `dbml.parse(text)` | Parses a DBML document into a `DbmlDocument`, or throws a `ParseError` at the first error |
| `dbml.diagnose(text)` | The same, but recovers: returns `{ ast: DbmlDocument, errors: ParseError[] }` |
| `dbmlLexer` | The lexer, comments included, for highlighters: a `Lexer<DbmlTokenType>` from `@parser-kit/core` |
| AST types | `DbmlDocument`, `Element`, `Table`, `Column`, `Ref`, `Setting`, `Value`, … (type-only exports) |
| `dbml.parseWorkspace(entry, host)` | Loads an entry file and every file its `use` / `reuse` statements reach, through a host you supply, into a `DbmlWorkspace`, or throws the first error. See [Multi-file workspaces](#multi-file-workspaces) |
| `dbml.diagnoseWorkspace(entry, host)` | The same, but recovers: returns `{ workspace: DbmlWorkspace, errors: FileError[] }`. `…Async` forms of both take a host whose `read` returns a promise |
| `stringify(node, options?)` | From `@parser-kit/dbml/print`: a document, an element or a table item as DBML text that parses back to the same tree; throws `NotPrintableError` for a hand-built tree no DBML text gives. See [Printing DBML](#printing-dbml) |
| `resolve(doc)`, `resolve(workspace)` | From `@parser-kit/dbml/resolve`: a document's model and its semantic errors, `{ model: DbmlModel, errors: ParseError[] }`, or a workspace's: its entry file's model and every file's errors as `{ path, error }`. See [Resolving](#resolving) |

```ts
import { dbml } from "@parser-kit/dbml";

const doc = dbml.parse(`
Table users {
  id integer [pk, increment]
  email varchar(255) [unique, not null]
}

Table posts {
  id integer [pk]
  user_id integer [ref: > users.id]
  title text
}
`);

for (const element of doc.elements) {
  if (element.type === "table") console.log(element.name.name.value, element.items.length);
}
// users 2
// posts 3
```

`parse` throws a `ParseError` (exported by `@parser-kit/core`) at the first error. Its `msg` is the message, `start` and `end` are positions, and `message` adds the position:

```ts
dbml.parse("Table users {\n  id integer [pk, uniq]\n}");
// ParseError: Expected ":" but found "]" (2:22)
```

`diagnose` never throws. It returns everything it could read alongside every error, which is what an editor wants:

```ts
const { ast, errors } = dbml.diagnose(`
Table users {
  id integer [pk, uniq]
  email varchar [not null]
  name
}

Enum status {
  active
}
`);
// errors: Expected ":" but found "]" (3:22)
//         Expected a column type but found a new line (5:6)
// ast.elements: the users table (columns id and email) and the status enum
```

The methods don't use `this`, so `const { parse } = dbml` and `sources.map(dbml.parse)` work.

## Multi-file workspaces

`use` and `reuse` name other files. `dbml.diagnoseWorkspace` loads an entry file and every file those statements reach, each once and in breadth-first order, so import cycles are fine. The package reads no files itself: you pass a host whose `read(path)` returns a file's text, or `undefined` when there is none. Anything else is a `TypeError`; when a `read` returns a promise, the error names the `…Async` forms, which take one.

```ts
import { dbml } from "@parser-kit/dbml";

const files = new Map([
  ["/main.dbml", "use { table users } from './auth/users'\nuse * from './billing'\n\nTable posts {\n  id integer [pk]\n}"],
  ["/auth/users.dbml", "Table users {\n  id integer [pk]\n}"],
]);
const { workspace, errors } = dbml.diagnoseWorkspace("/main.dbml", { read: (path) => files.get(path) });
console.log(workspace.files.map((file) => file.path));
// [ '/main.dbml', '/auth/users.dbml' ]
for (const { path, error } of errors) console.log(path, error.message);
// /main.dbml Cannot find "./billing" (resolved to "/billing.dbml") (2:11)
```

- **Paths** are resolved the way `@dbml/core` resolves them: `\` read as `/`, relative to the importing file's folder, `.` and `..` segments applied but never above the root, and `.dbml` added unless the path already ends in it. A `use` path that starts at a root once its `.` and `..` are applied (`/`, `\`, `C:/`, `C:\`, a bare `C:`) isn't resolved (`Cannot resolve "/lib" from "/main.dbml"`), as in `@dbml/core`. The entry path gets the same treatment, but no `.dbml`: it names the file as it is. A host can replace all this with its own `resolvePath(importer, specifier)`, which returns the path or `undefined` for none, and gets the entry as given.
- **The workspace** has the `entry` path and its `files`, entry first. Each file has its `path`, its `document` (the tree `dbml.diagnose` returns) and its `imports`: each `use` statement, the path it resolved to (`null` if none) and whether the host had that file.
- **Errors** are `{ path, error }`: each file's syntax errors and missing imports, in source order, file by file. `dbml.parseWorkspace` throws the first one. A host that throws stops the load, and the error passes through.
- **Resolving a workspace.** `resolve(workspace)` follows its imports, as `@dbml/core`'s `parseDbmlProject` does (see [Resolving](#resolving)). `resolve(doc)` on a single document reports each `use` in it as not loaded (`The import "./users" is not loaded: resolve() reads one document`).

On Node, a host reads from disk. Keep it inside one folder, since a `use` path comes from the file being read:

```ts
import { readFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { dbml, type WorkspaceHost } from "@parser-kit/dbml";

const root = resolve("schema");
const host: WorkspaceHost = {
  read(path) {
    const file = join(root, path);
    const inside = relative(root, file);
    if (inside.startsWith("..") || isAbsolute(inside)) return undefined; // outside the folder
    try {
      return readFileSync(file, "utf8");
    } catch {
      return undefined; // no such file
    }
  },
};
const workspace = dbml.parseWorkspace("/main.dbml", host);
```

## Supported syntax

Everything below parses to its own node. Keywords are case-insensitive (`Table`, `table`, `TABLE`) and contextual, never reserved: a table, column, enum value or alias may be called `note`, `ref`, `table`, `indexes`, `records`, `pk`, `null` and so on. The one exception follows `@dbml/core`: a Project property key may not be an element keyword (see Project below).

- **Project:** `Project name { … }`, name optional, with one `key: 'string'` property (`database_type: 'PostgreSQL'`) or note per line, in both note forms. A key may be any word but an element keyword other than `Note` (`table`, `ref`, `dep`, `Project`, `indexes`, …), which `@dbml/core` reads as an element that can't appear there.
- **Table:** a schema-qualified or quoted name (`Table s."order items"`), an alias (`as U`), settings (`[headercolor: #3498DB, note: '…']` plus custom properties, multi-word keys included), and a single-line body (`Table a { id int }`).
  - **Columns:** types with arguments (`varchar(255)`, `decimal(10, 2)`, `varchar(MAX)`), array suffixes (`int[]`, `int[3]`), quoted (`"double precision"`) and schema-qualified (`s.status`) types.
  - **Column settings:** `pk` / `primary key`, `null` / `not null`, `unique`, `increment`, `default:` (number, signed or with an exponent, string, backtick expression, `true` / `false` / `null`, enum value), `note:`, inline `ref:` (repeatable), `check:` (repeatable) and custom properties. A bare `pk` or `unique` may follow the type (`id int pk`). A settings list may span lines.
  - **Notes:** `Note: '…'` and `Note { '…' }`.
  - **Indexes:** `indexes { … }` with single, composite (`(a, b)`), expression (`` (`lower(email)`) ``) and mixed entries, several fields per line, a per-column `[asc]` / `[desc]`, and the settings `pk`, `unique`, `name`, `type` and `note`.
  - **Checks:** `` checks { `price >= 0` [name: 'positive_price'] } ``.
- **Ref:** short (`Ref name: a.b > c.d`), long (`Ref name { a.b > c.d }`) and inline (`[ref: > users.id]`) forms; the relations `<`, `>`, `-` and `<>` with optional sides (`>?`, `?<>?`, …); composite (`t.(a, b)`) and schema-qualified (`s.t.c`) endpoints; the settings `delete:` / `update:` (`cascade`, `restrict`, `set null`, `set default`, `no action`), `color:`, `inactive`, `note:` and custom properties.
- **Dep (data lineage):** short (`Dep name: raw_orders -> stg_orders`), long (`Dep name [color: #hex] { a -> b  note: '…'  materialized: 'table' }`) and inline (`Table t [dep: <- source]`, `c int [dep: -> report.total]`) forms. `->` points from upstream to downstream and `<-` the other way. An endpoint is a table or a column (`t`, `t.c`, `s.t`, `s.t.c`), kept as written because `a.b` may be either. A Dep takes `note`, `color` and custom properties, in its header list, after an edge and as `key: value` body lines; unlike elsewhere, a custom value may be bare words (`owner: data team`, kept as one identifier `"data team"`) or `null`.
- **Enum:** schema-qualified names, an alias (`enum v2.job_status as JobStatus`), quoted values and value notes (`"on hold" [note: '…']`).
- **TableGroup:** `TableGroup name [color: #hex, note: '…'] { … }`, custom settings included, with one member (`users`, `s.posts`) or `Note` per line.
- **Sticky notes:** `Note name [color: #hex] { '…' }` at the top level.
- **TablePartial and injection:** `TablePartial name [headercolor: #hex, note: '…'] { … }`, whose body takes columns, notes, indexes and checks, and `~name` inside a table. Injections are kept where they are written, not merged.
- **records:** top level (`records users(id, name) [example] { … }`) and inside a table (`records (id, name) { … }`, column list optional). One row per line, fields separated by commas; a field may be a string, a signed number, `true` / `false` / `null`, a backtick expression or an enum value (`status.active`), or empty (`1, , 3`).
- **DiagramView:** `DiagramView name { Tables { … }  Notes { … }  TableGroups { … }  Schemas { … } }`, block keywords in any case. Each block lists one name per line (`users`, `sales.orders`), or `*` for everything in its category; a `*` line in the view's own body shows everything; a view or a block may be empty (`DiagramView v {}`, `Tables { }`).
- **Metadata:** `Metadata <Table|Column|TableGroup|Note|Ref|Dep> name { key: value … }`, the kind in any case, a name of one to three parts (`users`, `users.id`, `auth.users.id`), one `key: value` per line with a one-word key and a value a custom property takes (a string, a signed number, a boolean, a color or `none`). A kind's known keys take one type, as in core: `note` a string (Table, Column, TableGroup, Ref, Dep), `headercolor` a color (Table), `color` a color (TableGroup, Ref, Dep) or a color or `none` (Note); their keys are lowercased. Whether the target exists and a key given twice are checked by `resolve()`, which also applies the block to its target.
- **Imports:** `use * from './base'`, `use { table users as u  enum status  tablepartial base  note n  schema auth  tablegroup g } from './base'` (one specifier per line, kinds in any case, an optional alias), and `reuse` in place of `use` to pass the imports on to files that import this one. The path is a single-quoted string (`.dbml` optional), decoded like any string but not resolved. `dbml.parse` reads the statement only; `dbml.diagnoseWorkspace` loads the files it names (see [Multi-file workspaces](#multi-file-workspaces)).
- **Front matter:** `key: value` lines between two `---` lines at the very start of a file (`title: E-commerce`, quoted or not), in `doc.frontMatter`. They are read the way `@dbml/core` reads them, which is not YAML: each line splits at its first `:`, keys and values are trimmed, a value loses one quote from each end, and a line with no key is skipped. A file whose `diagram_type` is `arch` or `architecture` is an architecture file, a different language: its front matter is read, and its first element is an error.
- **Lexical:** `//` and `/* */` comments anywhere whitespace may go; `'…'` strings with escapes (`\'`, `\n`, `\t`, `\uHHHH`, line continuation, …); `'''…'''` multi-line strings; `"…"` quoted names; backtick expressions (raw, may span lines); colors (`#3498DB`); Unicode and digit-led names (`bảng`, `2fa_code`); CRLF line endings.

## The AST at a glance

`dbml.parse` returns a `DbmlDocument`: `{ type: "document", elements, span }`, plus `frontMatter` when the file has front matter: `{ type: "frontMatter", entries, span }`, each entry `{ type: "entry", key, value, span }` with `key` and `value` as `{ value: string, span }`. The document's span then starts at the front matter. Elements and table items are discriminated by `type`; values and settings by `kind`.

| Element `type` | Node | Main fields |
|---|---|---|
| `"project"` | `Project` | `name`, `items` (`ProjectProperty` and `Note`) |
| `"table"` | `Table` | `name` (`QualifiedName`), `alias`, `settings`, `items`: `Column`, `Note`, `Indexes`, `Checks`, `PartialInjection`, `Records` |
| `"ref"` | `Ref` | `name`, `form` (`"short"` / `"long"`), `left`, `relation`, `right`, `settings` |
| `"enum"` | `Enum` | `name`, `alias`, `values` |
| `"tableGroup"` | `TableGroup` | `name`, `settings`, `items` (members and `Note`) |
| `"stickyNote"` | `StickyNote` | `name`, `settings`, `value` |
| `"tablePartial"` | `TablePartial` | `name`, `settings`, `items` (`Column`, `Note`, `Indexes`, `Checks`) |
| `"records"` | `Records` | `table`, `columns`, `settings`, `rows` |
| `"dep"` | `Dep` | `name`, `form` (`"short"` / `"long"`), `settings`, `items`: `DepEdge` (`from`, `arrow`, `to`, `settings`; an endpoint is `{ path: Ident[] }`), `Note`, `DepProperty` |
| `"diagramView"` | `DiagramView` | `name`, `blocks`: `{ type: "block", category: "tables" \| "notes" \| "tableGroups" \| "schemas", entries }` or `{ type: "all" }` for a `*` line, each entry `{ type: "name", name }` or `{ type: "all" }` for `*` |
| `"metadata"` | `Metadata` | `target` (`"table"`, `"column"`, `"tableGroup"`, `"note"`, `"ref"`, `"dep"`), `name` (`Ident[]`, as written), `items`: `{ type: "property", key, value }` |
| `"use"` | `Use` | `reexport` (`true` for `reuse`), `imports` (`null` for `*`, or `{ type: "specifier", importKind, name, alias }[]`), `path` |

Inline refs are settings on their column (`{ kind: "ref", relation, target }`), not `Ref` elements, and an inline `dep:` is a setting too (`{ kind: "dep", arrow, target }`). A column, with spans removed by `stripSpans` from `@parser-kit/core`:

```ts
import { stripSpans } from "@parser-kit/core";

const [table] = dbml.parse("Table t {\n  price decimal(10, 2) [default: 1.50, note: 'it\\'s']\n}").elements;
if (table?.type === "table") stripSpans(table.items[0]);
// {
//   type: "column",
//   name: { value: "price" },
//   dataType: {
//     name: { schema: null, name: { value: "decimal" } },
//     args: [{ kind: "number", value: 10 }, { kind: "number", value: 2 }],
//     arraySizes: [],
//   },
//   settings: [
//     { kind: "default", value: { kind: "number", value: 1.5, raw: "1.50" } },
//     { kind: "note", value: { kind: "string", value: "it's" } },
//   ],
// }
```

- **Spans.** Every element, item, name, value and setting has a `span: { start, end }`. Each end is a `{ row, col }`, with a 1-based `row` and a 0-based `col` (the `(2:22)` in error messages). String and quoted-name spans include their quotes. A span starts and ends at real tokens, so a comment after a node is outside it.
- **Names** keep their case as written. An `Ident` is `{ value, quoted?: true, span }`, and a quoted name is decoded (`"full name"` gives `{ value: "full name", quoted: true }`). A dotted name is a `QualifiedName`, `{ schema: Ident | null, name: Ident }`. A ref endpoint is `{ table: QualifiedName, columns: Ident[], composite }`: the last part is the column, the one before it the table and the one before that the schema.
- **Strings are decoded.** `'it\'s'` gives `"it's"`. A `'''…'''` string carries `multiline: true`, and double-quoted text where a string is expected (`[note: "x"]`) carries `doubleQuoted: true`. Note text is dedented the way `@dbml/core` does it (except an index's `note:`, which core keeps as written too); other strings keep their text as written. Backtick expressions are kept raw.
- **Numbers.** A number is `{ kind: "number", value }`, with any sign folded in. It also has `raw`, the text as written, whenever `value` alone would lose it: `1.50`, `1e5`, `007`, `-0`, or an integer beyond `Number.MAX_SAFE_INTEGER`. `42` and `-7` have no `raw`.
- **Settings** are an ordered list in source order, duplicates kept. Known flags and keys have their own `kind` (`pk`, `null`, `unique`, `default`, `note`, `ref`, `action`, `check`, …); other `key: value` settings, and known ones that only carry a value (`headercolor`, `color`, an index's `name` and `type`, a check's `name`), are `{ kind: "property", key, value }`.
- **Absent fields** are `null` or `[]` (`alias: null`, `args: null` without parentheses). Optional flags are `?: true`, present only when set (`quoted`, `multiline`, `leftOptional`, …); a few yes/no fields are plain booleans, always present (`not` on a `null` setting, `composite` on an endpoint).
- **Comments are not kept.** `dbmlLexer` still emits them as `comment` tokens.
- **Nothing is resolved in the tree.** It is a syntax tree: schemas are not defaulted, partials are not merged, and refs, enum types, group members and records targets are not checked against the tables they name. [`resolve()`](#resolving) does that.

## Error recovery

`dbml.diagnose` resynchronises at three levels, innermost first:

| Where the error is | What is dropped | Where reading resumes |
|---|---|---|
| A settings list `[…]`, or a records column list `(…)` | the setting | the list's next `,` or `]` |
| A `{ … }` body: table, partial, project, enum, group, indexes, checks, records rows, Dep, a DiagramView and its blocks, Metadata, a `use` list | the line | the next line, or the body's `}`; the body ends at a line that starts an element |
| The top level | the element | the next element keyword that starts a line, outside braces |

Junk after a complete item (`id int pk junk`) keeps the item and reports the junk once. Errors come out in source order, and an error that is a consequence of an earlier one (an unclosed list at the end of input, closers swallowed by an unterminated string) is reported once, not again for every body around it. In an architecture file (front matter with `diagram_type: arch`), `diagnose` reports one error at the first element and reads nothing after the front matter, lexer errors included. `diagnose` costs about what `parse` does.

`dbml.parse` still throws at the first error, and it is always the error `diagnose` reports first.

Two errors end what they leave open at the most likely place. A body whose `}` is missing ends at the next line that starts an element (such as an element keyword, its name and its `{` on that line, or `Ref:` / `Dep:` outside a Project, Metadata or Dep body; not `Note` or `records`, which bodies hold too), with `Expected "}" but found "Table"` there; the element is read as usual. A list left open (`[` or `(` with no closer) ends at its first line break after a value (`Expected "," or "]" but found a new line`), so the next line is read as the next item. `parse` reports these errors at the same places.

Recovery is still a best effort. A header with a settings list (`Table b [headercolor: #fff] {`), or whose `{` is on a later line, doesn't end a body; a list left open runs to the next brace as before when a lexer error comes between it and that brace; and on a line that starts with an element keyword, a lexer error later on that line, outside brackets, is reported and an earlier grammar error on it is not. An element written inside a body whose `}` is there ends the body the same way, and its `}` (or those of the nested bodies it ends) are then taken as their own.

## Resolving

`resolve` is the semantic pass. It lives on its own entry, `@parser-kit/dbml/resolve`, so a bundle that only parses leaves it out. It takes a parsed document and returns what the document means, as `@dbml/core`'s model reads it, with the errors `@dbml/core`'s validator would report:

```ts
import { dbml } from "@parser-kit/dbml";
import { resolve } from "@parser-kit/dbml/resolve";

const { model, errors } = resolve(
  dbml.parse(`
TablePartial stamps {
  created_at timestamp
}

Table users as U {
  id integer [pk]
  ~stamps
}

Table posts {
  id integer [pk]
  author_id integer [ref: > U.id]
  editor_id integer [ref: > editors.id]
}
`),
);
for (const table of model.schemas[0]!.tables) console.log(table.name, table.columns.map((column) => column.name));
// users [ 'id', 'created_at' ]
// posts [ 'id', 'author_id', 'editor_id' ]
for (const ref of model.refs) console.log(ref.endpoints.map((end) => `${end.table}.${end.columns}`).join(" > "));
// posts.author_id > users.id
for (const error of errors) console.log(error.message);
// Table "editors" does not exist (14:28)
```

```ts
import { dbml } from "@parser-kit/dbml";
import { resolve } from "@parser-kit/dbml/resolve";

const { warnings } = resolve(
  dbml.parse(`
Table users {
  id int [pk]
  name varchar(5) [not null]
  active bool
}
records users(id, name, active) {
  1, 'Alexandra', true
  2, null, 'maybe'
}
`),
);
for (const warning of warnings) console.log(warning.message);
// 'Alexandra' is 9 bytes; column "name" (varchar(5)) takes at most 5 (8:5)
// Column "name" is not null and has no default, so it can't be null here (9:5)
// Column "active" takes a boolean, not 'maybe' (9:11)
```

- **The model** (`DbmlModel`) has `schemas`, each with its `tables` and `enums` (an unqualified name is in `public`, and an alias can also be written `public.alias`, except as a table group member), `refs`, `deps`, `tableGroups`, `stickyNotes`, `diagramViews`, `project`, and `frontMatter` (each key's last value, as `@dbml/core` keeps it, or `null`). Names are plain strings. A custom property's name is lowercased, as `@dbml/core` keys it, and its value stays the AST `Value`; `origin` says whether a settings list or a `Metadata` block set it.
- **Tables** have their partials merged as `@dbml/core` merges them: a partial's columns take the place of its injection, a column the table defines wins over a partial's, and among partials the last injected wins (`column.partial` says where a column came from). When two or more of one body's columns (the table's own, or one partial's) are `pk`, they become a primary key index. A ref a partial injects is dropped, without an error, when another ref has the same endpoints. A table's records, from its body or the top level, are on `table.records`: each row's `fields` as written, and its `values` read against their columns' types as `@dbml/core` reads them (`{ type: "integer", value: 1 }`; a number in an integer column rounded down, a boolean column's `'Y'` / `'n'` / `1` / `0` booleans, any value in a string column its text, a value that doesn't fit kept as written). Unlike core, a date or time keeps its text rather than being rewritten to ISO form, and in an enum-typed column an enum value keeps its member's name and a number its text, where core keeps no value. A column type naming an enum, or its alias, links to it (`type.enum`).
- **Refs** are `Ref` elements and inline refs alike (`inline` tells them apart). Their endpoints are resolved through aliases to a schema, a table and columns, with a cardinality per side (`1`, `*`, `0..1`, `0..*`), and `foreignKey` is the endpoint that holds the foreign key: the many side, the second endpoint of a one-to-one `Ref`, or the column of a one-to-one inline ref.
- **Deps** are `Dep` elements and inline `[dep: …]` settings (each setting its own Dep, `inline: true`), with their `note`, `color` and custom properties. Each edge has an `upstream` and a `downstream` end, whichever way its arrow was written, each a schema, a table and, for a column-level edge, its columns. A two-part endpoint is `schema.table` when that table exists and `table.column` otherwise, as in `@dbml/core`. A Dep with no edges is left out.
- **DiagramViews** keep what each view shows, read as `@dbml/core` reads its lines: `all` when a `*` is the body's one line, and per category (`tables`, `stickyNotes`, `tableGroups`, `schemas`) either `null` (no block, or only empty ones), `{ all: true }` for a `*`, or the names it lists, resolved (a table alias names its table) and listed once. A later non-empty block replaces an earlier one, except that a `*` in Tables or Schemas holds. `@dbml/core` then derives one category's visibility from another (a `*` in Tables shows every group and schema); the model leaves that out.
- **Metadata** is applied to its target in source order, so a later block wins over an earlier one, and both over the target's own settings. `note` and the target's colour key (`headercolor` for a table, `color` for a group, sticky note, ref or Dep) set those fields; any other key is a custom property, merged with the target's own by name in any case, the block's spelling and value winning. A Ref or Dep target must be named, and named once. A Metadata block for a column a partial injects changes nothing, as in `@dbml/core`.
- **No references into the AST.** Every entity has `source: { path, span }` instead, `path` being `null` for a single document, so the model is plain data that survives `JSON.stringify`. The AST values it keeps (defaults, custom property values, records fields) are copies, so changing the model never changes the tree.
- **Errors** are `ParseError`s in source order. Their messages state the problem (`Table "users" is defined twice`), and each points at the name at fault, or at the ref, setting or value when there is no name. `resolve` makes the checks `@dbml/core`'s validator makes: names defined twice; names that don't resolve (ref endpoints, inline refs, index columns, partials, group members, records targets and columns, enum defaults); refs whose endpoints differ in column count, refs from an endpoint to itself, and two refs between the same endpoints; empty tables and enums; repeated settings and notes; `null` with `not null`; a table in two groups; a descending column in a primary key index; colours that aren't 3 or 6 hex digits; Dep endpoints that don't resolve, a column depending on itself, an edge given twice, a Dep block with more than one downstream table or mixing table and column edges, and a Dep key given twice; DiagramView names that don't resolve or are listed twice, and a view defined twice; Metadata targets that don't resolve, and a Metadata key given twice; and each `use` or `reuse` import, which a single document can't load (the rest resolves as if it imported nothing). Records: a row whose field count differs from its column list, and an enum value (`e.x`) that doesn't exist. A value that doesn't fit its column's type (`'abc'` in an `int` column), and a `null` in a `not null` column, are accepted, as `@dbml/core` accepts them, and reported as warnings (below).
- **Warnings** (`warnings`, always present, `ParseError`s in source order) are what `@dbml/core`'s compiler reports about records: values that don't fit their column, keys and refs. Values, at the field: a `null` or empty field in a `not null` column with no default, no `increment` and no serial type; a value outside an enum column's values (core takes a quoted value there, or a bare `true` / `false` that names a member, so `e.x` counts too); a value that isn't a number in an integer or real column, or a decimal in an integer one; more digits than a real type's precision, or decimal places than its scale (`decimal(4,2)`, counted on the number, so `1.50` is `1.5`); a boolean column's value other than `true`/`false`, `0`/`1` or core's yes/no words; a date, time or timestamp column's text in none of core's formats or ISO 8601's extended forms (`'2020-01-31'`, `'1/31/2020'`, `'31 Jan 2020'`, `'10:20:30'`, `'2020-01-31T10:20Z'`, …); an enum value in a string column; and a string column's text longer, in UTF-8 bytes, than its type's length (`varchar(3)`). Keys and refs: a primary key column the records leave out, with no default or `increment` (at the records block); `null` in a primary key; a primary key or unique value, a column's or an index's, in more than one row (unchecked for a primary key with `increment`; an empty field takes the default); and a ref's value that is `null`, or that the other table's records don't have, on the sides core checks for the ref's operator (a ref is checked once either table has records, but not when one of its tables is outside `public` and has no records block, which core doesn't find). `@dbml/core`'s compiler reports these as *infos* (code 3085); its `Parser.parse` drops them, so they show in editors such as dbdiagram, not in its model. A row whose field count is wrong, a field with an error, and a records block `resolve` rejects (an unknown table or column, a column listed twice, a second block for a table) draw none; a row with a wrong field count or a field in error also takes no part in the key and ref checks (so a ref to it can find its value missing).
- **Workspaces.** `resolve(workspace)` takes what `dbml.diagnoseWorkspace` loaded and resolves each file as `@dbml/core`'s `parseDbmlProject` does:
  - A file sees its own declarations and what its imports bring. `use` makes them visible in the file; `reuse` also passes them on to the files that import it, so `use` isn't transitive and `reuse` is.
  - A list imports the declarations it names (`table`, `enum`, `tablepartial`, `note`), everything in a `schema`, or a `tablegroup` with its tables; `*` imports everything the file passes on. An alias renames what it imports and hides the name it had. A table's or enum's own alias (`Table users as U`) is visible beside its name through `*` alone; a list or a table group makes it visible by the name it is listed by. A `schema` import brings what the file shows in that schema, each by its declaration's own alias or else its own name, whatever name the file itself imported it by; `public` is always there, and holds the file's table groups, which bring their tables.
  - Refs, records, Deps and Metadata come along from the files a file reaches, when every name they use is visible in it (an imported table brings its records and its refs to other imported tables). Metadata applies in import order, a later import's winning, and the file's own last.
  - The model is the entry file's: imported declarations under the names it sees them by, and every entity's `source.path` the file it is written in.
  - Warnings are `{ path, error }` too, file by file, each in the file of the field or records block it points at, once. A ref warning can come from another file's ref, and then names tables as that file sees them (`x.id` for a table imported as `x`), as in `@dbml/core`.
  - Errors are `{ path, error }`, file by file. A name a list imports that the file doesn't have, a declaration imported twice under one name, an imported table whose partial isn't imported too, and a conflict between refs, records or Deps that two imported files bring are reported at the import; a table group may list only its own file's tables. So is an import of a file in which `resolve` finds errors, or that imports one (`The import "./users" has errors`), as in `@dbml/core`. A file's load and syntax errors are `dbml.diagnoseWorkspace`'s to report, and don't make its importers' imports errors here.
- **It recovers.** A bad item is reported and left out of the model, and the rest still resolves. `resolve` also takes the tree `dbml.diagnose` recovered, so an editor can show syntax and semantic errors together.

## Printing DBML

`stringify` prints a syntax tree back to DBML text. It lives on its own entry, `@parser-kit/dbml/print`, so a bundle that only parses leaves it out. It takes a whole document, one element or one table-body item:

```ts
import { dbml } from "@parser-kit/dbml";
import { stringify } from "@parser-kit/dbml/print";

const doc = dbml.parse(`table users [headercolor: #3498DB] {
  id   int   [PK, increment]
  "full name" varchar(255)
}
Ref: posts.user_id > users.id`);
const text = stringify(doc, { indent: "\t" });
// Table users [headercolor: #3498DB] {
// 	id int [pk, increment]
// 	"full name" varchar(255)
// }
//
// Ref: posts.user_id > users.id
```

- **It reads back the same.** The text parses back to the same tree, spans aside, and printing that tree again gives the same text. This holds for every tree `dbml.parse` returns and every tree `dbml.diagnose` recovers, under every option.
- **The tree decides every spelling.** A name keeps its quotes (`quoted`), a string its form (`'…'`, `'''…'''` with `multiline`, `"…"` with `doubleQuoted`), a number its text as written (`raw`), a Ref, Dep or Note its short or long form, a `pk` its spelling, and a column its bare `pk` / `unique`. Keywords are written in one case (`Table`, `Ref`, `pk`), since the tree doesn't keep theirs, and so are front-matter values: the reader drops their quotes, so a value is written bare, or in `"…"` when it has whitespace or a quote at either end.
- **The options change only layout.** `indent` is one indentation level, a number of spaces or a string of spaces and tabs (default 2). `width` is where a settings list or a `( … )` column list breaks onto one item per line (default `Infinity`: never). A bad option throws a `TypeError`.
- **Comments aren't kept**: the tree has none.
- **Hand-built trees** need no spans. A name that can't be written bare is quoted (it reads back with `quoted: true`), and a number without `raw` prints its value (`1.5`, `-0`). Anything else no DBML text could give throws `NotPrintableError`, with the offending `node` and a stable `reason` (`bad-number`, `bad-setting`, `note-dedent`, …): a `NaN`, a backtick in an expression, a key that isn't bare words, a value of a kind its place doesn't take (a color as a `default`), a setting its list doesn't take, a note's value that the parser's dedent wouldn't give back (leading blank lines, or indentation every line shares; an index's `note:` isn't dedented, so any value prints there), a Dep's bare-word value that isn't bare words joined by single spaces or is `true`, `false` or `null` alone, a Dep endpoint or Metadata name of more than three parts, a front-matter key that is empty, has whitespace at either end, holds a `:` or a newline (`\n`) or starts with `---`, a front-matter value with a newline, or an architecture file's front matter (`diagram_type: arch`) together with elements.
- **Names read the same in `@dbml/core`.** A name is written bare exactly when this lexer reads it as one name, which is also when `@dbml/core` 13 does: keywords, Unicode letters and digit-led words (`2fa`) stay bare.

## Differences from @dbml/core

`@parser-kit/dbml` follows `@dbml/core` 13.1.1's `dbmlv2` parser, not its docs, where the two disagree. Its differential test runs the whole corpus, the malformed inputs and over 800 generated mutants through both parsers. These are the deliberate differences, mostly syntactic edge cases:

**Semantic checks are left to `resolve()`.** `@dbml/core` validates as part of parsing; `dbml.parse` and `dbml.diagnose` don't, so they accept documents core rejects for duplicate names or settings (`[unique, unique]`), unknown tables or columns in refs, empty tables, records whose field count differs from the column list, colors that aren't 3- or 6-digit hex (`#3a5x`), and so on. [`resolve()`](#resolving) reports those.

**Rejected here, accepted by `@dbml/core`'s parser:**

- More than two parts in a table, enum, sticky-note, group-member, records-target or `use` specifier name (`Table a.b.c`), more than three in a ref endpoint, or more than three in a records field's enum value (`s.e.v.w`). Core's parser reads these as a nested schema.
- A single-part inline ref target (`[ref: > id]`).
- More tokens after a Metadata known key's value (`note: 'x' 'y'`, `headercolor: #fff #000`), which core drops after checking the first.
- A Metadata header with an alias or a settings list (`Metadata Table a as A { … }`), which core ignores, and a Metadata name of more than three parts.
- A Dep endpoint of more than three parts (`x.s.t.id`, also in `[dep: <- …]`) or a composite one (`a.(id, x)`), which core reports only when it can't resolve it.
- In a Dep: a value of several tokens that aren't all bare words (`k: 1 2`, `owner: data 2`), which core keeps as source text; and a body note with a name, two strings or a settings list (`Note n { 'x' }`, `note: 'x' 'y'`, `Note [color: #fff] { 'x' }`, `note: 'x' [k: 1]`), which core takes there, keeping the first string, but not in a table or group.
- A DiagramView block line that isn't one name or `*` (`a, b`, `s.*`, `'a'`, `` `a` ``, `* a`, a nested block, a three-part name), and a DiagramView or block keyword followed by more than its `{` (`Tables x { … }`, an empty list `DiagramView v [] {}` or `Tables [] { … }`). Core drops or ignores these.
- Repeated signs (`--1`, `- -1`) in a default or a records field.
- Chained type suffixes (`int(1)(2)`, `int[](1)`) and comma-separated array sizes (`int[1,2]`).
- The elements of an architecture file (front matter with `diagram_type: arch` or `architecture`). Core reads them as its architecture language; this package doesn't parse that language yet.
- An empty Ref or Note body, and an empty composite after a schema (`s.a.()`). Core rejects these too, but only in its validator.
- A glued comment or a CRLF line break between a field and a later-line `[`: an index sort order (`id// c⏎[desc]`, `id\r\n[desc]`) or a column type's array suffix (`text// c⏎[]`), and a glued block comment before `[` (`text/* c */[3]`, `id/* c */[desc]`).

**Accepted here, rejected by `@dbml/core`:**

- A comment as the only separator between glued tokens (`id/**/int`, `(id)/* c */[unique]`, `Tables/* c */{ a }`), and a `\r` before a header's settings list (`Table a\r\n[note: 'x']`). This package drops comments and `\r` before parsing.
- `(id)// c⏎[unique]`: a later-line `[` after a glued line comment starts a new index entry.
- A color that isn't 3 or 6 hex digits as a Metadata custom value (`c: #zz`), which core rejects as a Metadata value. Here colors are a semantic check, which `resolve()` makes.

**Read differently:** `text/* c */[]` is the type `text` and an empty settings list here, and the array type `text[]` in core.

**Crashes in `@dbml/core`:** a setting named `constructor` or `__proto__` (`[constructor]`, `[__proto__: 1]`) makes core 13.1.1 fail inside its own lookup tables. Here it is read like any other unknown word: an unknown flag is an error, and a `key: value` is a custom property where the context takes them.

**Workspaces:** an empty `use` path (`use * from ''`) is an error here (`Cannot resolve ""`); core skips it without one. A drive letter after the first segment of a `use` path (`../C:`, `../../c:/y`), or in an entry path (`c:/db/main.dbml`), is an ordinary folder name here, where core applies Windows drive rules to it. A relative entry path (`main.dbml`) loads here, where core needs an absolute one (a `use` path that starts with `//` but isn't a root, `///.x`, is then read from the relative root, as `.x.dbml`), and a missing entry is an error here, where core returns an empty model. `resolve(workspace)` accepts and rejects workspaces as core does on ordinary imports (`use` and `reuse`, `*`, lists, aliases, `schema`, `tablegroup`). Where own aliases, schema-qualified names, `schema` imports, re-exported table groups and import aliases combine, core's lookups follow its symbol tables rather than a rule, and the verdicts can differ: `use { table s.a }` from a file without schema `s` imports nothing and is no error in core; `reuse { schema public }` doesn't pass a table or table group on to a later `use { table a }` or `use { tablegroup g }` in core; `Table s.a as A` is visible as `A` through `schema public` in core; and a `schema` import of a file that only `use`s something in that schema is no error in core, though it brings nothing. Its model names some imported declarations differently: a table group imported under an alias goes by the alias (core keeps the group's own name), a table renamed by a `reuse` alias goes by that alias in a file that imports it further (core keeps its own name), a table made visible by its own alias through `*` keeps its name, its alias beside it (core names it by the alias), one an import makes visible by a single name goes by that name with no alias (core keeps the alias, and its name varies with the import), a table a `schema` import brings from a file that imported it by a list or a table group goes by the name visible here, with no alias (core keeps the name and alias it had in that file), and a declaration imported under several names is one entity, under the first (core makes one of each name).

**Model details:** an empty note is `""` here (core: `null`), and index fields keep their source order.

**Records warnings:** a date or timestamp in a key is keyed by its text here; core keys it by its ISO form, so `'2020-01-01'` and `'1/1/2020'`, or `'2020-01-01 10:00:00'` and `'2020-01-01T10:00:00'`, repeat a key there but not here. A leading empty field (`, 2, 3`) draws its warning at the field here, at the row's start; core puts it at the end of the row before. A trailing empty field (`2,`) in a ref or primary key column draws its warning at the field here, one per row; core puts it at the records block's `{`, once for all such rows in the block. Date and time texts in rarer ISO 8601 forms that core takes, through Luxon, draw a warning here: basic format (`20200101T1000`), week and ordinal dates (`2020-W01-1`, `2020-123`), a comma fraction (`10:20:30,5`), an extended year (`+002020-01-01`) and a bracketed zone (`…[Europe/Paris]`). Core reports no infos at all once it finds most errors in a document (an unknown name, a duplicate, conflicting settings); `resolve` still returns the warnings of every field and row that isn't at fault. A bare `True` or `False` in an enum column is compared with the members as `true` / `false` here (the parser folds it); core compares it as written. In a workspace, records for an imported table whose enum the file doesn't import draw no enum warning here (the file doesn't see the enum); core links the column through the table's own file and checks the value. And core still checks the values of some records blocks it, like `resolve`, rejects; `resolve` draws no warnings there.

## Not yet supported

- Architecture files (front matter with `diagram_type: arch`): the front matter is read, the elements are an error.
- Warnings for a ref whose operator doesn't fit its columns (a nullable column under `>`, a unique one under `<`), which `@dbml/core`'s compiler also reports as infos.
- Keeping comments in the AST.

## Benchmarks

Measured with vitest bench against `@dbml/core` 13.1.1 and `@dbml/parse` 13.1.1, on Node 22.24 in a shared cloud container (4 vCPUs, Intel Xeon @ 2.10 GHz). Each range covers three runs, and the committed `bench-baseline.json` is the second. Absolute numbers move between runs and machines, so trust the ratios.

| Input | `@parser-kit/dbml` | vs `@dbml/parse` (lex + parse) | vs `@dbml/core` `Parser.parse` (full) |
|---|---|---|---|
| Whole corpus (120 documents, 26.2 KB) | 135–145 ops/s | 1.8–1.9× faster | 19–21× faster |
| Six realistic schemas (10.7 KB) | 409–460 ops/s | 1.9–2.0× faster | 16–18× faster |
| Generated, 1,035 lines (23 KB) | 5.4–7.7 ms | 1.9–2.2× faster | 8.5–13× faster |
| Generated, 5,052 lines (115 KB) | 26.9–31.0 ms | 1.9–2.1× faster | 13–15× faster |
| Generated, 20,090 lines (463 KB) | 109–122 ms | 1.9–2.3× faster | 16–17× faster |

- **Like for like** is the `@dbml/parse` column: its compiler's lex and parse stage, which builds a syntax tree and collects syntax errors but doesn't validate or bind. The bench skips that stage's front-matter re-lex, which a real `@dbml/core` call pays, so the ratio there is conservative.
- **`Parser.parse`** is what a `@dbml/core` user calls. It also validates, binds and builds its model, so it is not like for like; it is shown for scale.
- **Cost per KB** is about 230–330 µs in the runs above, flat from 23 KB to 463 KB. On a single long string or backtick expression (about 500 KB each in the bench), the two parsers are about even.
- **`diagnose`** costs what `parse` costs on valid input, and is about 1.6–2.4× faster than `@dbml/parse`'s recovering parse stage on input with syntax errors.

From a clone of the repository root: `pnpm vitest bench --run packages/dbml/bench`.

## Using with AI coding agents

The [parser-kit repository](https://github.com/DemonHa/parser-kit) is a Claude Code plugin marketplace whose `parser-kit` plugin includes a `parser-kit-dbml` skill: it teaches a coding agent the workflow, API and pitfalls of `@parser-kit/dbml`, and points it at this README. In Claude Code:

```sh
/plugin marketplace add DemonHa/parser-kit
/plugin install parser-kit@parser-kit
```

For other agents, and for team setup, see [Using with AI coding agents](https://github.com/DemonHa/parser-kit#using-with-ai-coding-agents).

## Contributing

Run everything from the repository root (`pnpm test`, `pnpm types:check`, `pnpm lint`). The repo-wide workflow is in [CONTRIBUTING.md](https://github.com/DemonHa/parser-kit/blob/main/CONTRIBUTING.md), and the package's layout and rules are in [`AGENTS.md`](https://github.com/DemonHa/parser-kit/blob/main/packages/dbml/AGENTS.md).

## License

MIT
