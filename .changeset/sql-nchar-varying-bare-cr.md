---
"@parser-kit/sql": patch
---

`nchar varying` is read as one type name, as PostgreSQL reads it: `x::nchar varying(3)` and `CREATE TABLE t (c nchar varying(3))` now parse, and `f(nchar varying)` is one unnamed argument instead of an argument named `nchar` of type `varying`. `postgres.format` counts a bare CR as a line break, as it does an LF and a CRLF, so a script with old-Mac line endings keeps its own-line comments and blank lines, and a bare CR inside a block comment is written as an LF.
