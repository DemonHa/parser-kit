---
"@parser-kit/sql": minor
---

Parse the remaining table, index and sequence actions:

- `ALTER TABLE t ADD [CONSTRAINT c] {UNIQUE | PRIMARY KEY} USING INDEX i [DEFERRABLE …]`, also on `ALTER FOREIGN TABLE`, as a new `IndexConstraint` (`{ kind: "indexConstraint"; name; constraint: "unique" | "primaryKey"; index }` plus the deferral keys) in `addConstraint.constraint`. CREATE TABLE still rejects `UNIQUE USING INDEX`, as PostgreSQL does.
- `ALTER SEQUENCE s OWNER TO r, SET LOGGED, OPTIONS (…)` as an action list. RENAME, SET SCHEMA and a run of sequence options (`INCREMENT 2 RESTART`) each stand alone, as in PostgreSQL.
- `[NO] DEPENDS ON EXTENSION e` on `ALTER FUNCTION | PROCEDURE | ROUTINE`, `ALTER TRIGGER`, `ALTER INDEX` and `ALTER MATERIALIZED VIEW`, as a new `dependsOnExtension` action (`no: true` when NO is written).
- `OPTIONS (ADD | SET | DROP …)` on `ALTER INDEX`, `ALTER [MATERIALIZED] VIEW` and `ALTER SEQUENCE`, as ALTER TABLE's `genericOptions` action.

**Breaking. Migrating from 0.2.0:**

- `alterSequence.action` is now `alterSequence.actions`, an array that is never empty. Read `actions[0]` where you read `action`; only OWNER TO, SET LOGGED / UNLOGGED and OPTIONS come more than one at a time.
- `addConstraint.constraint` may now be an `indexConstraint`, and the ALTER INDEX / VIEW / FUNCTION / SEQUENCE action unions and `alterObject.action` gain `dependsOnExtension` / `genericOptions`: an exhaustive `switch` over them needs the new cases.
