---
"@parser-kit/sql": patch
---

A `GROUPING SETS` grouping that opens with a bare `rollup(…)` or `cube(…)` call but is more than that call (`GROUPING SETS ((rollup(a) + 1))`, `((cube(b)::int))`) keeps its parentheses. Printed without them it opened the ROLLUP / CUBE construct, which PostgreSQL rejects.
