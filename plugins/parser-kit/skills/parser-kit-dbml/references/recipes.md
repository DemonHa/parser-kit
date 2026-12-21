# @parser-kit/dbml recipes

Every block below is a complete module that the parser-kit repo type-checks and runs against the current source. A line ending in `// → value` states what the expression on that line evaluates to, and `// throws: message` the `ParseError` message it throws. The recipes take DBML as a string; read files with your runtime's own API.

## Contents

- [Tables and columns](#tables-and-columns)
- [Every relationship, inline refs included](#every-relationship-inline-refs-included)
- [Editor diagnostics](#editor-diagnostics)
- [Expand table partials](#expand-table-partials)
- [Tokens for highlighting](#tokens-for-highlighting)

## Tables and columns

```ts
import { type Column, dbml, type QualifiedName } from "@parser-kit/dbml";

const source = `
Table core.users as U {
  id integer [pk, increment]
  email varchar(255) [unique, not null, note: 'login']
  Note: 'People who sign in'
}
`;

const qualified = (name: QualifiedName) => (name.schema ? `${name.schema.value}.${name.name.value}` : name.name.value);
const typeOf = (column: Column) =>
  qualified(column.dataType.name) + (column.dataType.args ? `(${column.dataType.args.map((arg) => ("value" in arg ? arg.value : "")).join(", ")})` : "");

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
        notNull: column.settings.some((setting) => setting.kind === "null" && setting.not),
      })),
    },
  ];
});

tables; // → [{ name: "core.users", alias: "U", columns: [{ name: "id", type: "integer", primaryKey: true, notNull: false }, { name: "email", type: "varchar(255)", primaryKey: false, notNull: true }] }]
dbml.parse("Table users {\n  id integer [pk, uniq]\n}"); // throws: Expected ":" but found "]"
```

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

The tree doesn't check that `users.id` exists: compare the links against your table list if you need that. Inline refs on a `TablePartial`'s columns are not collected here: they apply to every table that injects the partial, so read them while [expanding partials](#expand-table-partials) if your schemas use them.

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

`~name` stays a `partialInjection` item where it is written. To get the columns a table really has, splice in the partial's columns. In `@dbml/core`, a table's own column wins over an injected one with the same name.

```ts
import { type Column, dbml, type TablePartial } from "@parser-kit/dbml";

const doc = dbml.parse(`
TablePartial timestamps {
  created_at timestamp
  updated_at timestamp
}
Table posts {
  id int [pk]
  ~timestamps
  updated_at timestamptz
}
`);

const partials = new Map<string, TablePartial>();
for (const element of doc.elements) if (element.type === "tablePartial") partials.set(element.name.value, element);

function columnsOf(table: string): string[] {
  const element = doc.elements.find((e) => e.type === "table" && e.name.name.value === table);
  if (element?.type !== "table") return [];
  const own = element.items.filter((item): item is Column => item.type === "column");
  const names = new Set(own.map((column) => column.name.value));
  return element.items.flatMap((item) => {
    if (item.type === "column") return [item.name.value];
    if (item.type !== "partialInjection") return [];
    const partial = partials.get(item.name.value);
    return (partial?.items ?? [])
      .filter((p): p is Column => p.type === "column" && !names.has(p.name.value))
      .map((column) => column.name.value);
  });
}

columnsOf("posts"); // → ["id", "created_at", "updated_at"]
```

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
