---
"@parser-kit/sql": minor
---

Add the SQLite dialect, on its own subpaths: `@parser-kit/sql/sqlite` (`sqlite`: `parse`, `diagnose`, `parseScript`, `diagnoseScript`, `complete`, `lexer`, `scriptLexer`, `stringify`, `stringifyScript`, `format`) and the parse-only `@parser-kit/sql/sqlite/parser`. It reads SQLite 3.55, and what 3.39 accepts: CREATE TABLE (STRICT, WITHOUT ROWID, generated columns), indexes, virtual tables, views, triggers, ALTER and DROP, queries, INSERT / REPLACE with upserts and RETURNING, UPDATE … FROM, DELETE, PRAGMA, transactions, ATTACH and the maintenance statements, checked against SQLite itself. `diagnose` reports one error per failed statement and resumes where `sqlite3_complete` ends it. `parseScript` reads sqlite3 CLI scripts, `.dump` output included: dot-commands are opaque `dotCommand` items and `#` lines are comments. `complete(text)` is SQLite's `sqlite3_complete`. `format` keeps every comment. Names keep their quote style. Printing can rename an unaliased result column, which SQLite names by its text. Not yet supported: what only optional SQLite builds accept (`ORDER BY` / `LIMIT` on UPDATE and DELETE, `WITHIN GROUP`).

The package root (`@parser-kit/sql`) is unchanged: SQLite is not re-exported there.
