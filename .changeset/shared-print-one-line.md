---
"@parser-kit/sql": patch
---

Printing at a finite width (`stringify(…, { width: 80 })`, `stringifyScript`, `format`) is faster: a statement that fits on one line is now printed without the full layout pass, for PostgreSQL, MySQL and SQLite alike. The output is unchanged, byte for byte.
