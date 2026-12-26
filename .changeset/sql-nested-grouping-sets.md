---
"@parser-kit/sql": minor
---

`GROUPING SETS` now takes `ROLLUP (…)`, `CUBE (…)` and `GROUPING SETS (…)` nested in it, as PostgreSQL does. This fixes the last known wrong AST: a bare `rollup(a)` / `cube(a)` inside `GROUPING SETS` was parsed as a function call, and is now the nested construct.

**Breaking. Migrating from 0.2.0:**

- `groupingSets.sets` is now `(Expr[] | Exclude<GroupingElement, { kind: "emptyGrouping" }>)[]`. An item is either a grouping, as before (`[a]`, `[a, b]`, `[]` for `()`), or a nested `rollup` / `cube` / `groupingSets` element. Narrow items with `Array.isArray(item)`.
- `GROUPING SETS (rollup(a))` gives a `rollup` element instead of a `call`. A call there is written in its own parentheses, `GROUPING SETS ((rollup(a)))`, or quoted, `"rollup"(a)`.
- The `parens` field on a `call` node is removed. A call in that position is always a call now, so the marker carried no information. A hand-built tree whose lone unquoted `rollup` / `cube` call sits among `sets` now prints in its own parentheses, `((rollup(x)))`, so PostgreSQL reads a call rather than the construct.
- A bare `rollup(…)` / `cube(…)` inside `GROUPING SETS` that goes on as an expression is now rejected: `GROUPING SETS (rollup(a) + 1)`, `cube(b)::int`, `rollup(c) OVER ()`. PostgreSQL rejects these too. In its own parentheses, `(rollup(a) + 1)` still parses.
