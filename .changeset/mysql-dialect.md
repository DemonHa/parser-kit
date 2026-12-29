---
"@parser-kit/sql": minor
---

Add the MySQL dialect, on its own subpaths: `@parser-kit/sql/mysql` (`mysql`: `parse`, `diagnose`, `parseScript`, `diagnoseScript`, `lexer`, `scriptLexer`, `stringify`, `stringifyScript`, `format`) and the parse-only `@parser-kit/sql/mysql/parser`. It reads MySQL 8.4, and what 8.0 accepts, as both servers' grammars do: queries, DML, CREATE / ALTER / DROP for tables, indexes, views, databases and triggers, users, roles, GRANT / REVOKE, and the session statements. `mysql.withMode([...])` gives the dialect for another sql_mode (ANSI_QUOTES, PIPES_AS_CONCAT, NO_BACKSLASH_ESCAPES, HIGH_NOT_PRECEDENCE and IGNORE_SPACE change parsing; the other individual modes are accepted). `parseScript` reads scripts as the mysql client runs them (DELIMITER, `\g`, `\G` and the other client commands), mysqldump output included, and `format` keeps comments and versioned comments. Not yet supported: stored procedures, functions and events (a dump that holds them reads through `diagnoseScript`), and TABLESPACE, LOGFILE GROUP, SERVER, ALTER INSTANCE, RESOURCE GROUP and SPATIAL REFERENCE SYSTEM DDL.

The package root (`@parser-kit/sql`) is unchanged: it exports `postgres` and `NotPrintableError` only, and MySQL is not re-exported there. `NotPrintableError` is one class for every dialect.

The build's `package.json` stubs now declare `sideEffects: false`, so a bundler drops an entry nothing is used from (a bare `import "@parser-kit/sql/postgres"` bundles to nothing).
