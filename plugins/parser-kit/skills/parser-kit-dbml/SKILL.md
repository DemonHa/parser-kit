---
name: parser-kit-dbml
description: "Parse DBML (dbdiagram.io's Database Markup Language) in JavaScript/TypeScript with @parser-kit/dbml: Table, Ref, Enum, Project, TableGroup, TablePartial, records and notes to a typed, span-annotated AST, with error recovery for editors, a lexer for highlighting, a resolve() pass to @dbml/core's model with its validation errors, and stringify() to print a tree back to DBML text. Use when the project depends on @parser-kit/dbml or the user wants to adopt it to read DBML schemas, build DBML editor tooling, or replace @dbml/core's parser."
license: MIT
metadata:
  package: "@parser-kit/dbml"
  package-version: "0.3.0"
---

# Using @parser-kit/dbml

A fast, typed DBML parser built on `@parser-kit/core`. It reads the DBML language as `@dbml/core` 13 does and returns a **syntax tree**, in which nothing is resolved or validated. A separate entry, `@parser-kit/dbml/resolve` (since 0.2.0), resolves a tree to `@dbml/core`'s model and reports its validation errors, and a third, `@parser-kit/dbml/print` (since 0.3.0), prints a tree back to DBML text.

## Read first

- **`node_modules/@parser-kit/dbml/README.md`** documents the installed version: supported syntax, the AST, error recovery, the differences from `@dbml/core`, and what isn't supported yet. When it and this skill disagree, the README wins. The installed version is in `node_modules/@parser-kit/dbml/package.json`.
- The node types, with comments, are in `node_modules/@parser-kit/dbml/src/grammar/` (one module per construct). The declarations are in `node_modules/@parser-kit/dbml/build/esm/`.
- Tested, runnable examples: [references/recipes.md](references/recipes.md).

## The API

| Export | What it is |
|---|---|
| `dbml.parse(text)` | A `DbmlDocument` (`{ type: "document", elements, span }`), or throws the first `ParseError` |
| `dbml.diagnose(text)` | `{ ast: DbmlDocument, errors: ParseError[] }`; recovers and never throws |
| `dbml.parseWorkspace(entry, host)` (since 0.2.0) | Loads `entry` and every file its `use` / `reuse` reach through `host.read(path)` (the package reads no files itself): a `DbmlWorkspace` of `files` (`{ path, document, imports }`), or throws the first `ParseError` |
| `dbml.diagnoseWorkspace(entry, host)` (since 0.2.0) | `{ workspace: DbmlWorkspace, errors: FileError[] }`, each error with the `path` of its file; a missing import is reported at its `use` |
| `dbml.parseWorkspaceAsync` / `dbml.diagnoseWorkspaceAsync` (since 0.2.0) | The same, with a `read` that may return a promise (`AsyncWorkspaceHost`). A sync `read` that returns a promise, or any `read` that returns something other than a string or `undefined`, throws a `TypeError` (since 0.3.0; older versions fail inside the lexer) |
| `dbmlLexer` | The lexer, comments included, for highlighters; tokens are typed `DbmlTokenType` |
| AST types | `DbmlDocument`, `Element`, `Table`, `Column`, `Ref`, `Endpoint`, `Setting`, `Value`, `QualifiedName`, `Ident`, … (type-only) |
| Workspace types (since 0.2.0) | `WorkspaceHost`, `AsyncWorkspaceHost`, `DbmlWorkspace`, `DbmlFile`, `FileImport`, `FileError` (type-only) |
| `stringify(node, options?)` (since 0.3.0) | From `@parser-kit/dbml/print`: a `DbmlDocument`, an `Element` or a table item (`StringifyInput`, spans optional) as DBML text that parses back to the same tree; `StringifyOptions` are `indent` and `width`; throws `NotPrintableError` for a hand-built tree no DBML text gives |
| `resolve(doc)`, `resolve(workspace)` (since 0.2.0) | From `@parser-kit/dbml/resolve`: `{ model: DbmlModel, errors: ParseError[] }`, the document's model and its semantic errors; for a workspace from `dbml.diagnoseWorkspace`, the entry file's model and every file's errors as `{ path, error }`; never throws |

The methods don't use `this`, so `const { parse } = dbml` works. `ParseError` and `stripSpans` come from `@parser-kit/core`. If you import them, add `@parser-kit/core` to your dependencies in a range that matches the one `@parser-kit/dbml` declares, so `instanceof ParseError` sees one class.

## Workflow

1. **`dbml.parse` for trusted input, `dbml.diagnose` for editors.** `diagnose` reports every error and keeps the rest of the document, and its first error is always the one `parse` throws.
2. **Walk `doc.elements` with `switch (element.type)`**: `"table"`, `"ref"`, `"enum"`, `"project"`, `"tableGroup"`, `"stickyNote"`, `"tablePartial"`, `"records"`, `"dep"` (since 0.2.0), `"metadata"` (since 0.2.0; `target`, `name` as `Ident[]`, `items` of `{ key, value }`), `"use"` (since 0.2.0; `reexport` for `reuse`, `imports` or `null` for `*`, `path`), and `"diagramView"` (since 0.2.0; `blocks` of `{ type: "block", category, entries }` or `{ type: "all" }` for a `*` line, an entry being a name or `*`). Table items are discriminated by `type` (`"column"`, `"note"`, `"indexes"`, `"checks"`, `"partialInjection"`, `"records"`); settings and values by `kind`.
3. **Need what the schema means** (merged partials, every ref with resolved endpoints, defaulted schemas) **or `@dbml/core`'s validation errors? Call `resolve(doc)`** (since 0.2.0) rather than rebuilding it from the tree (see below).
4. **Test** with `stripSpans` from `@parser-kit/core` when comparing nodes.

## AST conventions that trip agents

Full details: the README's [The AST at a glance](https://github.com/DemonHa/parser-kit/blob/main/packages/dbml/README.md#the-ast-at-a-glance).

- **Names keep their case** as written (unlike `@parser-kit/sql`, which folds them). An `Ident` is `{ value, quoted?: true, span }`, and a dotted name is a `QualifiedName`: `{ schema: Ident | null, name: Ident }`. Keywords are case-insensitive and never reserved, so a column may be called `note` or `table`; the one exception, as in `@dbml/core`, is a Project property key, which may not be an element keyword other than `Note` (since 0.3.0): `table: 'x'` is an error.
- **Inline refs are column settings**, not `Ref` elements: `[ref: > users.id]` is `{ kind: "ref", relation, target }` in the column's `settings`. Collecting relationships means reading both.
- **Data lineage** (since 0.2.0): `Dep` elements (`type: "dep"`) hold `DepEdge` items `{ from, arrow: "->" | "<-", to, settings }`, plus notes and `key: value` properties in the long form. An endpoint is `{ path: Ident[] }`, as written: `a.b` may be a schema and table or a table and column, so let `resolve(doc)` (since 0.2.0) read it, or resolve it yourself. An inline `[dep: <- source]` on a table or column is a `{ kind: "dep", arrow, target }` setting. Older versions reject `Dep`.
- **A ref endpoint** is `{ table: QualifiedName, columns: Ident[], composite }`. The last part is the column, the one before it the table and the one before that the schema. `relation` is `{ op: "<" | ">" | "-" | "<>" }`, plus `leftOptional` / `rightOptional` for `?` marks.
- **Settings are an ordered list**, duplicates kept. Known ones have their own `kind` (`pk`, `null` with a `not` flag, `unique`, `increment`, `default`, `note`, `ref`, `check`, `action`, …). Others, and value-only keys such as `headercolor`, are `{ kind: "property", key, value }`.
- **Absent fields are `null` or `[]`** (`alias: null`, `args: null`). Optional flags are `?: true`, present only when set (`quoted`, `multiline`, `leftOptional`). A few yes/no fields are always-present booleans (`composite`, a `null` setting's `not`).
- **Values**: strings are decoded, and note text is dedented as `@dbml/core` does it. A number has `raw` when `value` alone loses the text (`1.50`, `1e5`, `007`). Backtick expressions are kept raw.
- **Front matter** (since 0.2.0): `doc.frontMatter`, present only when the file opens with a `---` block, holds `entries` of `{ key, value }`, each `{ value: string, span }`. It is read as `@dbml/core` reads it, not as YAML. A file with `diagram_type: arch` is an architecture file: its elements are an error.
- **Spans** have a 1-based `row` and a 0-based `col`. **Comments are not in the AST**, but `dbmlLexer` emits them.

## The tree is not resolved; `resolve()` is

`dbml.parse` returns a syntax tree, not `@dbml/core`'s model, and does no semantic pass:

- schemas are not defaulted (`schema: null` means "not written", not `public`);
- `TablePartial`s are not merged into the tables that inject them (`~name` stays a `partialInjection` item);
- refs, enum types, group members and `records` targets are not checked against the tables they name;
- duplicates, empty tables and mismatched record rows are accepted.

`resolve(doc)` from `@parser-kit/dbml/resolve` (since 0.2.0) does that pass. Its `DbmlModel` has `schemas` (each with `tables` and `enums`, unqualified names in `public`), `refs` (inline refs included, endpoints resolved through aliases, a cardinality per side, `foreignKey` for the side that holds it), `deps` (each edge's `upstream` and `downstream` table and columns, inline `[dep: …]` settings included), `tableGroups`, `stickyNotes`, `diagramViews` (what each view lists, resolved, or `all` for `*`), `project` and `frontMatter` (a key → value map, or `null`). Tables have their partials merged as `@dbml/core` merges them, and their records attached. `Metadata` blocks are applied to their targets (a later block wins; a property's `origin` says it came from Metadata). Each entity has `source: { path, span }` (no AST references), and names are plain strings. Its `errors` are what `@dbml/core`'s validator reports (duplicates, unknown names, refs to themselves, empty tables, repeated settings, bad colours, …), as `ParseError`s in source order. It checks records' field counts and enum values, and types each records value against its column (`row.values`, beside `row.fields`), but, like core, doesn't reject a value that doesn't fit its column's type. It reports one in `warnings` instead (since 0.3.0; always present, `ParseError`s in source order): a value that doesn't fit its column's type, precision, scale or length, a value outside an enum, or `null` in a `not null` column with no default; a primary key left out of the records with no default, a `null` primary key, a primary key or unique value repeated across rows, and a ref whose value is `null` or that the records at its other end don't have (on both sides under `>`, `<` and `<>`), which `@dbml/core`'s compiler reports as infos. See the recipes and the README's [Resolving](https://github.com/DemonHa/parser-kit/blob/main/packages/dbml/README.md#resolving) section.

On a package version without `resolve`, do what your tool needs on top of the tree (the recipes normalize refs into one list and expand partials), and don't promise users the validation errors `@dbml/core` reports.

## Printing a tree (since 0.3.0)

`stringify` from `@parser-kit/dbml/print` writes a tree back as DBML. The tree's own flags decide every spelling, keywords aside, which print in one case (a name's `quoted`, a string's `multiline` or `doubleQuoted`, a number's `raw`, a Ref's or Note's `form`), so a parsed tree prints to text that parses back to the same tree, spans aside. The options change only layout: `indent` (spaces, or a string such as `"\t"`; default 2) and `width` (where settings lists and `( … )` lists break; default never). Comments aren't in the tree, so they aren't printed.

```ts
import { dbml } from "@parser-kit/dbml";
import { NotPrintableError, type StringifyInput, type StringifyOptions, stringify } from "@parser-kit/dbml/print";

const doc = dbml.parse("table users {\n id int [PK]\n}");
stringify(doc); // → "Table users {\n  id int [pk]\n}\n"
const options: StringifyOptions = { indent: "\t" };
stringify(doc, options); // → "Table users {\n\tid int [pk]\n}\n"

// A hand-built node: no spans needed. A name that needs quotes gets them.
const column: StringifyInput = {
  type: "column",
  name: { value: "full name" },
  dataType: { name: { schema: null, name: { value: "varchar" } }, args: [{ kind: "number", value: 255 }], arraySizes: [] },
  settings: [{ kind: "note", value: { kind: "string", value: "it's shown" } }],
};
stringify(column); // → "\"full name\" varchar(255) [note: 'it\\'s shown']"

// A value no DBML text gives throws, naming the node and a stable reason.
const reason = (() => {
  try {
    stringify({ ...column, settings: [{ kind: "default", value: { kind: "number", value: Number.NaN } }] });
    return null;
  } catch (error) {
    return error instanceof NotPrintableError ? error.reason : null;
  }
})();
reason; // → "bad-number"
```

What a hand-built tree must respect: a note's value must be one the parser's dedent gives back (no leading blank lines, no indentation every line shares), keys are bare words, a number's `raw` is a literal for its `value`, an expression holds no backtick, a value's kind is one its position reads, a Dep's bare-word value is words joined by single spaces (not `true`, `false` or `null` alone), and a front-matter key or value holds no newline (`\n`) (a value with whitespace or a quote at either end is written in `"…"`). Every element prints: `Dep`, `DiagramView`, `Metadata`, `use` / `reuse` and front matter included, and the `dep:` setting.

## Limits

- **Printing (since 0.3.0) keeps no comments.** On a version without `@parser-kit/dbml/print`, generate DBML text yourself, or use `@dbml/core`'s exporters.
- **Not yet supported** (parse errors today): architecture files. `use` / `reuse` statements parse (since 0.2.0), and `dbml.diagnoseWorkspace` loads the files they name (since 0.2.0); `resolve(workspace)` (since 0.2.0) follows the imports as `@dbml/core`'s `parseDbmlProject` does (`use` not transitive, `reuse` re-exports, aliases rename); where own aliases, schema-qualified names, `schema` imports, re-exported table groups and import aliases combine, its verdict can differ from core's (`use { table s.a }` from a file without schema `s` is an error here, and imports nothing silently in core; see the README's differences), while `resolve(doc)` on one document reports each `use` as not loaded. Front matter is read (since 0.2.0); older versions reject any front matter.
- **Recovery is best effort.** A body whose `}` is missing ends at the next line that starts an element (since 0.3.0; older versions read the following elements as lines of that body). A `[` or `(` left open ends at its first line break after a value (since 0.3.0; older versions run it until the next brace).
- **Small syntactic differences from `@dbml/core`** are listed in the README's "Differences from @dbml/core". Check them before migrating a corpus that relies on edge cases.

Report bugs at <https://github.com/DemonHa/parser-kit/issues>.
