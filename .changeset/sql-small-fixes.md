---
"@parser-kit/sql": patch
---

`format` puts a comment written on a later line before a `COPY … FROM STDIN`'s `;` before the statement, where it used to go after the rows, keeping comments in source order. `ROLLUP`, `CUBE` and `GROUPING SETS` elements print with an extra pair of parentheses only where PostgreSQL needs one (`ROLLUP ((a + b) * c)`). A hand-built GRANT, REVOKE or ALTER DEFAULT PRIVILEGES with an `objectType` PostgreSQL has no privilege target for throws a `TypeError`. The README names the `QuotedRole` type and lists the by-design script limits.
