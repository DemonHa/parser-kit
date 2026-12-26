---
"@parser-kit/sql": minor
---

Parse ALTER TYPE's attribute actions, and full type spellings as TYPE / DOMAIN objects:

- `ALTER TYPE t ADD ATTRIBUTE a int [COLLATE c] [CASCADE | RESTRICT], DROP ATTRIBUTE [IF EXISTS] b …, ALTER ATTRIBUTE c [SET DATA] TYPE text …` as a list, with new `addAttribute`, `dropAttribute` and `alterAttributeType` action kinds.
- `ALTER TYPE t RENAME ATTRIBUTE a TO b` (`renameAttribute`) and `ALTER TYPE t SET (property = value, …)` (`setDefinition`), each standing alone, as in PostgreSQL.
- A full type spelling after TYPE or DOMAIN in `DROP`, `COMMENT ON`, `SECURITY LABEL ON` and `ALTER EXTENSION ADD | DROP`: `int[]`, `double precision`, `character varying(5)`, `setof int`. It is a `ColType`, in the object's `type` (with no `name`) or in DROP's new `types` list (`null` for a plain name). A typed DROP item's `names` entry is `[]`. Plain dotted names keep their trees.
- `DROP TYPE setof CASCADE` (or `RESTRICT`) now reads as PostgreSQL reads it: dropping SETOF of a type named `cascade`, with no behavior.

**Breaking. Migrating from 0.2.0:**

- `alterType.action` is now `alterType.actions`, an array that is never empty. Read `actions[0]` where you read `action`; only the attribute actions come more than one at a time.
- `DROP TYPE` / `DROP DOMAIN` items may have an empty `names` entry, with the type in `types`.
