---
"@parser-kit/sql": patch
---

Inside `ROLLUP`, `CUBE` and `GROUPING SETS`, an element that starts with a parenthesis and goes on as an expression (`CUBE ((a) + b)`, `ROLLUP ((a + b) * c)`) now parses, as PostgreSQL reads it. It was rejected. A parenthesised element that ends the element (`CUBE ((a, b), (c))`) is still a column group, as before.
