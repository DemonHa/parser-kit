---
"@parser-kit/sql": minor
---

Parse the role and routine long tail:

- `ALTER GROUP role {ADD | DROP} USER role, …` and `ALTER GROUP name RENAME TO new`, as a new `alterGroup` statement.
- `ALTER ROLE … [WITH] USER role, …` (undocumented in PostgreSQL), as the same `role` option CREATE ROLE's `ROLE` / `USER` give, printed as `USER` in ALTER.
- `CURRENT_USER`, `SESSION_USER` and `CURRENT_ROLE` in `DROP ROLE` / `USER` / `GROUP`.
- `SUPPORT fn` (CREATE FUNCTION, ALTER FUNCTION / PROCEDURE / ROUTINE) and `TRANSFORM FOR TYPE t, …` (CREATE FUNCTION / PROCEDURE), as new `support` and `transform` function options.
- Ordered-set aggregate signatures, `a(int ORDER BY int)`, wherever an aggregate is named, as a new optional `orderBy` on `DropSignature`, `createAggregate` and `alterAggregate`. A VARIADIC direct argument needs exactly one VARIADIC aggregated argument, as PostgreSQL requires; differing types are not checked.
- A routine name PostgreSQL takes though it reserves the word elsewhere (`left`, `join`, …), and any word after a routine name's dot (`pg_catalog.left`), wherever a routine is named.
- Any word after the dot in a `HANDLER` / `VALIDATOR` / `INLINE` name or a `SUPPORT` name (`HANDLER s.select`).

**Breaking. Migrating from 0.2.0:**

- In `DROP ROLE` / `USER` / `GROUP`, a quoted pseudo-role word (`"current_user"`) now carries `quoted: [true]`. An unmarked `current_user` there is the pseudo-role and prints as `CURRENT_USER`; it used to print quoted. A hand-built tree that meant a role named `current_user` needs `quoted: [true]`.
- `DROP ROLE none` (or `"none"`) is now rejected, as PostgreSQL rejects it.
