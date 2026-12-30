---
"@parser-kit/sql": patch
---

PostgreSQL: a string literal's or quoted name's span now covers its quotes and prefix (`'…'`, `E'…'`, `B'…'`, `X'…'`, `N'…'`, `U&'…'` with its `UESCAPE` tail, `$$…$$`, `"…"`), so slicing the source by an expression's span gives its text (`'a'::text` used to slice as `a'::text`). Every CREATE statement's span now starts at `CREATE` (CREATE TABLE, INDEX, SEQUENCE, ROLE and the other targets without `OR REPLACE` used to start at the word after it). Errors pointing at a quoted token point at its opening quote.
