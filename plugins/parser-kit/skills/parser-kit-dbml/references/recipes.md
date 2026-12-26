# @parser-kit/dbml recipes

Every block below is a complete module that the parser-kit repo type-checks and runs against the current source. A line ending in `// → value` states what the expression on that line evaluates to, and `// throws: message` the `ParseError` message it throws. The recipes take DBML as a string; read files with your runtime's own API.

## Contents

- [Tables and columns](#tables-and-columns)
- [Every relationship, inline refs included](#every-relationship-inline-refs-included)
- [Editor diagnostics](#editor-diagnostics)
- [Expand table partials](#expand-table-partials)
- [Resolve to the model, with validation errors](#resolve-to-the-model-with-validation-errors)
- [Multi-file workspaces](#multi-file-workspaces)
- [Tokens for highlighting](#tokens-for-highlighting)

## Tables and columns

```ts
import { type Column, dbml, type QualifiedName, type Value } from "@parser-kit/dbml";

const source = `
Table core.users as U {
  id integer [pk, increment]
  email varchar(255) [unique, not null, note: 'login']
  nickname nvarchar(max)
  tags text[]
  role enum('admin', 'member')
  Note: 'People who sign in'
}
`;

const qualified = (name: QualifiedName) => (name.schema ? `${name.schema.value}.${name.name.value}` : name.name.value);
// A type argument is a number (`varchar(255)`), a name (`nvarchar(max)`) or a string (`enum('a', 'b')`).
const argText = (arg: Value): string => {
  if (arg.kind === "number") return arg.raw ?? String(arg.value); // keep the number's text as written
  if (arg.kind === "identifier") return arg.value.value;
  // Escape backslashes first, then quotes, so the text parses back to the same value.
  if (arg.kind === "string") return `'${arg.value.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}'`;
  throw new Error(`unexpected type argument: ${arg.kind}`);
};
const typeOf = ({ dataType }: Column) =>
  qualified(dataType.name) +
  (dataType.args ? `(${dataType.args.map(argText).join(", ")})` : "") +
  dataType.arraySizes.map((size) => `[${size === null ? "" : argText(size)}]`).join("");

const tables = dbml.parse(source).elements.flatMap((element) => {
  if (element.type !== "table") return [];
  const columns = element.items.filter((item): item is Column => item.type === "column");
  return [
    {
      name: qualified(element.name),
      alias: element.alias?.value ?? null,
      columns: columns.map((column) => ({
        name: column.name.value,
        type: typeOf(column),
        primaryKey: column.settings.some((setting) => setting.kind === "pk"),
        // A primary key is NOT NULL even when it doesn't say so, as every exporter treats it.
        notNull: column.settings.some((setting) => setting.kind === "pk" || (setting.kind === "null" && setting.not)),
      })),
    },
  ];
});

tables[0]?.columns.map((column) => column.type); // → ["integer", "varchar(255)", "nvarchar(max)", "text[]", "enum('admin', 'member')"]
tables[0]?.columns[0]; // → { name: "id", type: "integer", primaryKey: true, notNull: true }
tables[0]?.columns[1]; // → { name: "email", type: "varchar(255)", primaryKey: false, notNull: true }
const escaped = String.raw`enum('C:\\tmp', 'it\'s')`;
const [table] = dbml.parse(`Table t {\n  path ${escaped}\n}`).elements;
table?.type === "table" && table.items[0]?.type === "column" && typeOf(table.items[0]) === escaped; // → true
dbml.parse("Table users {\n  id integer [pk, uniq]\n}"); // throws: Expected ":" but found "]"
```

`primaryKey` reads column settings only. A key declared in an `indexes { (a, b) [pk] }` block is an `Indexes` table item: read those too if your schemas use them.

## Every relationship, inline refs included

Top-level `Ref`s and inline `[ref: …]` column settings describe the same thing. Normalize both into one list.

```ts
import { dbml, type Endpoint, type Ident, type QualifiedName, type Relation } from "@parser-kit/dbml";

interface Link {
  from: string;
  op: Relation["op"];
  to: string;
}

const qualified = (name: QualifiedName) => (name.schema ? `${name.schema.value}.${name.name.value}` : name.name.value);
const endpoint = (end: Endpoint) => `${qualified(end.table)}.${end.columns.map((column) => column.value).join(",")}`;

function links(source: string): Link[] {
  const out: Link[] = [];
  for (const element of dbml.parse(source).elements) {
    if (element.type === "ref") {
      out.push({ from: endpoint(element.left), op: element.relation.op, to: endpoint(element.right) });
    }
    if (element.type === "table") {
      for (const item of element.items) {
        if (item.type !== "column") continue;
        for (const setting of item.settings) {
          if (setting.kind !== "ref") continue;
          const self: Ident[] = [item.name];
          out.push({ from: endpoint({ table: element.name, columns: self, composite: false, span: item.span }), op: setting.relation.op, to: endpoint(setting.target) });
        }
      }
    }
  }
  return out;
}

const found = links(`
Table users { id int [pk] }
Table posts {
  id int [pk]
  author_id int [ref: > users.id]
}
Ref: posts.(id, author_id) - audit.post_log.(post_id, user_id)
`);
found; // → [{ from: "posts.author_id", op: ">", to: "users.id" }, { from: "posts.id,author_id", op: "-", to: "audit.post_log.post_id,user_id" }]
```

The tree doesn't check that `users.id` exists, and it doesn't resolve table aliases (`Ref: U.id > …` names the alias `U`): compare the links against your table list, aliases included, if you need that. Inline refs on a `TablePartial`'s columns are not collected here: they apply to every table that injects the partial, so read them while [expanding partials](#expand-table-partials) if your schemas use them.

## Editor diagnostics

`diagnose` keeps everything it could read and returns every error. Positions have a **1-based row and a 0-based column**; editors such as VS Code (and LSP) use 0-based lines.

```ts
import { dbml } from "@parser-kit/dbml";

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

ast.elements.map((element) => element.type); // → ["table", "enum"]
errors.map((error) => error.message); // → ['Expected ":" but found "]" (3:22)', "Expected a column type but found a new line (5:6)"]
errors.map((error) => ({ line: error.start.row - 1, character: error.start.col, message: error.msg }))[0]; // → { line: 2, character: 22, message: 'Expected ":" but found "]"' }
```

## Expand table partials

`~name` stays a `partialInjection` item where it is written. `resolve()` (since 0.2.0; see the next recipe) merges partials for you; on a version without it, merge the partials' columns in the way `@dbml/core` 13 does. Each column appears once. A table's own column wins over an injected one with the same name and keeps its own position. A later partial's column replaces an earlier partial's and takes the later position.

```ts
import { type Column, dbml, type QualifiedName, type TablePartial } from "@parser-kit/dbml";

const doc = dbml.parse(`
TablePartial timestamps {
  created_at timestamp
  updated_at timestamp
}
TablePartial audited {
  created_at timestamptz
  created_by int
}
Table posts {
  id int [pk]
  ~timestamps
  updated_at timestamptz
}
Table blog.posts {
  id int [pk]
  ~timestamps
  ~audited
}
`);

const qualified = (name: QualifiedName) => (name.schema ? `${name.schema.value}.${name.name.value}` : name.name.value);
const partials = new Map<string, TablePartial>();
for (const element of doc.elements) if (element.type === "tablePartial") partials.set(element.name.value, element);

/** The table's columns in order, each the node that wins for its name. */
function columnsOf(table: string): Column[] {
  const element = doc.elements.find((e) => e.type === "table" && qualified(e.name) === table);
  if (element?.type !== "table") return [];
  const own = new Set(element.items.flatMap((item) => (item.type === "column" ? [item.name.value] : [])));
  const columns = new Map<string, Column>(); // a Map keeps each key at its first position
  for (const item of element.items) {
    if (item.type === "column") columns.set(item.name.value, item);
    if (item.type !== "partialInjection") continue;
    for (const injected of partials.get(item.name.value)?.items ?? []) {
      if (injected.type !== "column" || own.has(injected.name.value)) continue;
      // A later partial's column replaces an earlier partial's and moves to the later position.
      columns.delete(injected.name.value);
      columns.set(injected.name.value, injected);
    }
  }
  return [...columns.values()];
}
const names = (table: string) => columnsOf(table).map((column) => column.name.value);

names("posts"); // → ["id", "created_at", "updated_at"]
names("blog.posts"); // → ["id", "updated_at", "created_at", "created_by"]
// posts keeps its own updated_at; in blog.posts, audited's created_at replaces timestamps' and moves after updated_at.
columnsOf("posts")[2]?.dataType.name.name.value; // → "timestamptz"
columnsOf("blog.posts")[2]?.dataType.name.name.value; // → "timestamptz"
```

## Resolve to the model, with validation errors

`resolve` (since 0.2.0) comes from its own entry, `@parser-kit/dbml/resolve`. It merges partials, resolves aliases and refs, defaults schemas to `public`, and reports what `@dbml/core`'s validator would, without throwing. Its `warnings` (since 0.3.0) are records values that don't fit their column, repeated or missing keys, and ref values the records at the other end don't have (on both sides under `>`, `<` and `<>`), which core's compiler reports as infos.

```ts
import { dbml } from "@parser-kit/dbml";
import { resolve } from "@parser-kit/dbml/resolve";

const { model, errors, warnings } = resolve(
  dbml.parse(`
TablePartial timestamps {
  created_at timestamp
  updated_at timestamp
}
TablePartial audited {
  created_at timestamptz
  created_by int
}
Table blog.posts as P {
  id int [pk]
  ~timestamps
  ~audited
}
Table comments {
  id int [pk]
  post_id int [ref: > P.id]
  author_id int [ref: > users.id]
}
`),
);

const posts = model.schemas.find((schema) => schema.name === "blog")?.tables[0];
posts?.columns.map((column) => `${column.name} ${column.type.name}`); // → ["id int", "updated_at timestamp", "created_at timestamptz", "created_by int"]
posts?.columns.map((column) => column.partial); // → [null, "timestamps", "audited", "audited"]

// Inline refs are refs like any other; the alias P is resolved to blog.posts.
const [ref] = model.refs;
ref?.endpoints.map((end) => `${end.schema}.${end.table}.${end.columns.join()} ${end.relation}`); // → ["public.comments.post_id *", "blog.posts.id 1"]
ref?.foreignKey; // → 0

// The unknown table is reported and its ref left out; everything else resolves.
model.refs.length; // → 1
errors.map((error) => error.message); // → ['Table "users" does not exist (18:24)']
// No records here, so no records values to warn about.
warnings.length; // → 0
```

Lineage and Metadata come resolved too: each Dep edge has an `upstream` and a `downstream` end, whichever way its arrow points, and a Metadata block is merged into its target.

```ts
import { dbml } from "@parser-kit/dbml";
import { resolve } from "@parser-kit/dbml/resolve";

const { model } = resolve(
  dbml.parse(`
Table raw_orders {
  id int
}
Table orders [owner: 'sales'] {
  id int [dep: <- raw_orders.id]
}
Dep nightly: orders <- raw_orders
Metadata Table orders {
  owner: 'data'
  tier: 1
}
`),
);

model.deps.map((dep) => `${dep.edges[0]?.upstream.table} -> ${dep.edges[0]?.downstream.table} (${dep.name ?? "inline"})`); // → ["raw_orders -> orders (inline)", "raw_orders -> orders (nightly)"]
const orders = model.schemas[0]?.tables.find((table) => table.name === "orders");
orders?.properties.map((property) => `${property.name} ${property.origin}`); // → ["owner metadata", "tier metadata"]
```

## Multi-file workspaces

`use` / `reuse` (since 0.2.0) name other files. `dbml.parseWorkspace` loads them through a `read` you supply; with Node, read from disk inside a folder you trust (`resolve` and `readFileSync` from `node:path` and `node:fs`), and refuse paths outside it.

```ts
import { dbml, type WorkspaceHost } from "@parser-kit/dbml";

const files: Record<string, string> = {
  "/main.dbml": "use * from './users'\nTable posts {\n  user_id int [ref: > users.id]\n}",
  "/users.dbml": "Table users {\n  id int [pk]\n}",
};
const host: WorkspaceHost = { read: (path) => files[path] };

const workspace = dbml.parseWorkspace("/main.dbml", host);
workspace.files.map((file) => file.path); // → ["/main.dbml", "/users.dbml"]
workspace.files[0]!.imports.map((link) => [link.path, link.found]); // → [["/users.dbml", true]]

const { errors } = dbml.diagnoseWorkspace("/main.dbml", { read: (path) => (path === "/main.dbml" ? "use * from './gone'" : undefined) });
errors.map((error) => `${error.path}: ${error.error.msg}`); // → ['/main.dbml: Cannot find "./gone" (resolved to "/gone.dbml")']
```

Paths resolve as in `@dbml/core`: `\` read as `/`, relative to the importing file, never above the root, `.dbml` added; an empty `use` path or one starting at a root (`/`, `\`, `C:/`, a bare `C:`) is reported as `Cannot resolve`, and the entry path is read the same way but with no `.dbml` added. Pass `resolvePath(importer, specifier)` on the host to resolve paths your own way. `resolve()` takes one document today; following imports across a workspace comes later.

## Tokens for highlighting

`dbmlLexer` emits every token, comments included. Keywords are `ident` tokens (DBML keywords are contextual), so a highlighter matches their values itself.

```ts
import { createInputStream } from "@parser-kit/core";
import { type DbmlTokenType, dbmlLexer } from "@parser-kit/dbml";

const tokens: [DbmlTokenType, string][] = [];
const stream = dbmlLexer.tokenize(createInputStream("Table t { id int } // users"));
for (let token = stream.next(); token; token = stream.next()) tokens.push([token.type, token.value]);
tokens; // → [["ident", "Table"], ["ident", "t"], ["punc", "{"], ["ident", "id"], ["ident", "int"], ["punc", "}"], ["comment", " users"]]
```
