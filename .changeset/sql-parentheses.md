---
"@parser-kit/sql": minor
---

The AST marks parentheses that change how PostgreSQL reads a statement, as `parens: true`, and `stringify` and `format` keep them, so the printed SQL no longer means something else. Every other tree is unchanged.

- A set-operation operand written in parentheses with its own `WITH`, on either side: `(WITH a AS (…) SELECT …) UNION SELECT …` printed with the `WITH` over the whole query, and `SELECT 0 UNION (WITH b AS (…) SELECT 1 INTERSECT SELECT 2)` with `b` dropped from `SELECT 2`.
- An index or `EXCLUDE` element written wholly in parentheses around a `COLLATE` (`(c COLLATE "C")`, an expression index), which printed as the column with its own collation; and one around a column (`(x)`), as PostgreSQL's tree has it. `CREATE STATISTICS` gains a `parens` list for a parenthesised column (`(b)`).
- `GROUPING SETS ((rollup(a)))`, a call to a function named `rollup`, which printed as the ROLLUP construct.
- `(current_schema)[1]` and `(current_catalog).f` (the functions, subscripted), which printed as quoted columns.
