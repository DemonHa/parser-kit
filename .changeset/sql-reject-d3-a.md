---
"@parser-kit/sql": minor
---

Reject more of what PostgreSQL 17's grammar rejects:

- **Option lists** now take what PostgreSQL's list of each kind takes.
  - Storage parameters (`WITH (…)`, `SET (…)`, `RESET (…)`, an opclass's `(…)`) need `=` before a value and take no list value.
  - Publication, subscription and constraint `WITH (…)` lists take the same rule, and no namespace.
  - `COPY` and utility options (`EXPLAIN`, `VACUUM`, `ANALYZE`, `CLUSTER`, `REINDEX`) take no `=` and no namespace.
  - Only `COPY` takes a bare `*` and a value list, and its list holds words and strings only.
- **A hash partition bound's `MODULUS` / `REMAINDER`** must be an unsigned integer constant (no `4.0`, `+4`, `-0` or `MODULUS = 4`). An array bound must be an integer constant (no `int[5.]`).
- **An empty column list** (`USING ()`, `PRIMARY KEY ()`, `UNIQUE ()`, `FOREIGN KEY ()`, `REFERENCES p ()`, `INCLUDE ()`, a view's, a CTE's or `GRANT`'s `()`) is rejected.
- **`CREATE INDEX IF NOT EXISTS`** needs an index name, and **`CREATE OR REPLACE MATERIALIZED VIEW`** is rejected.
- **`CREATE AGGREGATE agg () (…)`** is rejected: PostgreSQL spells a zero-argument aggregate `(*)`. A `CREATE AGGREGATE` with no arguments and no `ORDER BY` now always prints in the old style (`agg (BASETYPE = int, …)`), a hand-built one included, rather than as `agg()`.
- **A bare `*` in a call** must be the only argument, with no `ORDER BY` (`f(a, *)`, `f(*, a)` and `count(* ORDER BY a)` are rejected).
- **`operator(x)` where an operand starts** is read as PostgreSQL reads it, as `OPERATOR(op)`, so a non-operator inside is rejected (`SELECT operator(x)`). It stays a call in an index, exclusion, partition or statistics element, an `ON CONFLICT` target and a `FETCH FIRST` count, and when quoted or qualified.
- **`()` inside `ROLLUP` / `CUBE`** is rejected; it stays in `GROUPING SETS` and `GROUP BY`.

The README now documents the window frames, type modifiers, index elements and `UESCAPE` spellings PostgreSQL rejects as kept on purpose.
