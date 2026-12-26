---
"@parser-kit/sql": minor
---

Parse the remaining PostgreSQL SET forms, and ALTER SYSTEM:

- `ALTER SYSTEM SET name {= | TO} value` and `ALTER SYSTEM RESET {name | ALL}`, as a new `alterSystem` statement whose action is an `AlterSystemAction`. Only a parameter name is taken, as PostgreSQL takes it: `ALTER SYSTEM SET TIME ZONE …`, `SET ROLE …` and `FROM CURRENT` are rejected.
- `SET TIME ZONE INTERVAL(p) 'value'`, as the existing `interval` node with its `precision`.
- `RESET` among a routine's options, in `CREATE FUNCTION` / `CREATE PROCEDURE` and `ALTER FUNCTION`, as a new `{ kind: "reset" }` `FunctionOption`.
- `ALTER PROCEDURE` / `ALTER ROUTINE` with `ALTER FUNCTION`'s attributes. These give an `alterFunction` node with a new `routine` field, which only goes with an attribute list. Their `RENAME TO` / `OWNER TO` / `SET SCHEMA` trees don't change.
- `SET TRANSACTION …` and `SET SESSION CHARACTERISTICS AS TRANSACTION …` in `ALTER ROLE` / `ALTER DATABASE`, as a new `setTransaction` member of `AlterConfigAction`.
- A trailing `RESTRICT` after an `ALTER FUNCTION` / `PROCEDURE` / `ROUTINE` attribute list, which PostgreSQL ignores. It is dropped.

A new statement kind and new union members can break an exhaustive `switch` at compile time. No existing tree changes.
