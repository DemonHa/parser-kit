---
"@parser-kit/sql": minor
---

Read a bare `current_schema`, `current_catalog` or `system_user` in an expression as PostgreSQL does, as its function: a `sqlValueFunction` node (`{ kind: "sqlValueFunction", name: "current_schema" }`), printed upper case (`CURRENT_SCHEMA`). `SqlValueFunctionName` gains the three names.

**Breaking. Migrating from 0.3.0:**

- A tree that matched `{ kind: "name", parts: ["current_schema"] }` (or `current_catalog`, `system_user`) for the bare word in an expression now sees a `sqlValueFunction` node. That includes element positions, bare or parenthesised:
  - `ON CONFLICT (current_schema)` gives an `inference` element rather than a `target` column;
  - a `CREATE INDEX` / `EXCLUDE` / `CREATE STATISTICS` element or a partition key is an expression element rather than a column, and a wholly parenthesised index, `EXCLUDE` or statistics element loses its `parens: true` name for an unmarked `sqlValueFunction` (partition keys never carried the marker).
- The printed case changes: `current_schema` prints `CURRENT_SCHEMA`, and as an element `(CURRENT_SCHEMA)` (`ON CONFLICT ((CURRENT_SCHEMA))`).
- Unchanged: a quoted `"current_schema"` (a `name` with `quoted: true`, the column), `current_schema()`, `current_schema.t`, a `SET` value `current_schema` (the word), and typed literals. A hand-built unmarked `name` of these words in an expression still prints bare and reads back as the function, which 0.2.0 already documented as its meaning.
