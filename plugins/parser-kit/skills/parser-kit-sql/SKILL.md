---
name: parser-kit-sql
description: "Parse, analyse, rewrite, print or format PostgreSQL, MySQL, SQLite or SQL Server (T-SQL) in JavaScript/TypeScript with @parser-kit/sql: SQL or whole psql, pg_dump, mysql client, mysqldump, sqlite3 CLI (.dump) or sqlcmd/SSMS (GO-separated) scripts to a typed, span-annotated AST, error recovery for editors, AST back to SQL, and a comment-keeping formatter. Use when the project depends on @parser-kit/sql or the user wants to adopt it for PostgreSQL, MySQL, SQLite or SQL Server tooling (linters, migration checks, schema import, query rewriting, SQL editors), or is moving from node-sql-parser. PostgreSQL 17, MySQL 8.4/8.0, SQLite 3.55 (3.39+) and SQL Server 2022/2019 only."
license: MIT
metadata:
  package: "@parser-kit/sql"
  package-version: "0.8.0"
---

# Using @parser-kit/sql

A typed SQL parser built on `@parser-kit/core`. Its dialects are **PostgreSQL 17**, **MySQL 8.4** (since 0.5.0), with what 8.0 accepts, **SQLite 3.55** (since 0.6.0), with what 3.39 accepts, and **SQL Server 2022** (since 0.7.0), with what 2019 accepts, each on its own subpath. Other dialects (Oracle, Azure Synapse, SQL Server 2025's additions, …) are not supported: don't use it for them. Everything below but the [MySQL](#mysql), [SQLite](#sqlite) and [SQL Server](#sql-server) sections is PostgreSQL's, the closing Limits included (the other dialects' limits are in their own sections). Their objects have the same methods; SQL Server's `parseScript` returns batches (`ScriptItem` is a `Batch` of statements), not statements.

## Read first

- **`node_modules/@parser-kit/sql/README.md`** documents the installed version: the API, the AST conventions, what is and isn't supported, and the printer's and formatter's guarantees. When it and this skill disagree, the README wins. The installed version is in `node_modules/@parser-kit/sql/package.json`.
- The AST types are the documentation of each node's shape: read them in `node_modules/@parser-kit/sql/build/esm/postgres/` (declarations) or, with comments, in `node_modules/@parser-kit/sql/src/postgres/grammar.ts`. Search that file for the node `kind` you need; it is large.
- Tested, runnable examples: [references/recipes.md](references/recipes.md).

## Pick the entry

| Import | Gives |
|---|---|
| `@parser-kit/sql/postgres` | `postgres` (parse, print, format) and every AST type unqualified (`Stmt`, `Query`, `Expr`, `ScriptItem`, …), plus `StringifyOptions`, `StringifyScriptOptions`, `StringifyInput`, `StringifyScriptInput`, `FormatOptions`, `PostgresDialect`, `PostgresParser`, `PostgresTokenType`, `Diagnosis` and `NotPrintableError`. The usual choice. |
| `@parser-kit/sql/mysql` (since 0.5.0) | `mysql` (parse, print, format, `withMode`) and MySQL's AST types unqualified (`Stmt`, `Expr`, `ScriptItem`, `ClientCommand`, …), plus `StringifyOptions`, `StringifyScriptOptions`, `MysqlScriptPrintOptions`, `StringifyInput`, `StringifyScriptInput`, `FormatOptions`, `MysqlDialect`, `MysqlParser`, `MysqlTokenType`, `MysqlSqlMode`, `Diagnosis` and `NotPrintableError` (the same class as `/postgres`'s). MySQL is on this subpath only, not on the root. |
| `@parser-kit/sql/mysql/parser` (since 0.5.0) | A parse-only `mysql` (a `MysqlParser`, whose `withMode` returns parse-only objects), the AST types, `Diagnosis`, `MysqlParser`, `MysqlTokenType` and `MysqlSqlMode`. The printer adds about 18 KB min+gz to the parser's 55 KB. |
| `@parser-kit/sql/sqlite` (since 0.6.0) | `sqlite` (parse, print, format, `complete`) and SQLite's AST types unqualified (`Stmt`, `Expr`, `ScriptItem`, `DotCommand`, …), plus `StringifyOptions`, `StringifyScriptOptions`, `SqliteScriptPrintOptions`, `StringifyInput`, `StringifyScriptInput`, `FormatOptions`, `SqliteFormatOptions`, `SqliteDialect`, `SqliteParser`, `SqliteTokenType`, `Diagnosis` and `NotPrintableError` (the same class as `/postgres`'s). SQLite is on this subpath only, not on the root. |
| `@parser-kit/sql/sqlite/parser` (since 0.6.0) | A parse-only `sqlite` (a `SqliteParser`), the AST types, `Diagnosis`, `SqliteParser` and `SqliteTokenType`. The printer and formatter add about 11 KB min+gz to the parser's 25 KB. |
| `@parser-kit/sql/sqlserver` (since 0.7.0) | `sqlserver` (parse, print, format, `withMode`) and SQL Server's AST types unqualified (`Stmt`, `Expr`, `Batch`, `GoLine`, `ScriptItem`, …), plus `StringifyOptions`, `StringifyScriptOptions`, `StringifyInput`, `StringifyScriptInput`, `FormatOptions`, `SqlServerDialect`, `SqlServerParser`, `SqlServerTokenType`, `SqlServerMode`, `Diagnosis` and `NotPrintableError` (the same class as `/postgres`'s). SQL Server is on this subpath only, not on the root. |
| `@parser-kit/sql/sqlserver/parser` (since 0.7.0) | A parse-only `sqlserver` (a `SqlServerParser`, whose `withMode` returns parse-only objects), the AST types, `Diagnosis`, `SqlServerParser`, `SqlServerTokenType` and `SqlServerMode`. The printer and formatter add about 17 KB min+gz to the parser's 54 KB. |
| `@parser-kit/sql` | PostgreSQL only, for compatibility: the same `postgres` object, `NotPrintableError`, `PostgresDialect`, `PostgresParser`, `PostgresTokenType` and `Diagnosis`, with the AST types under the `Postgres` namespace (`Postgres.Stmt`). Prefer the subpaths. The printer's option and input types (`StringifyOptions`, `FormatOptions`, …) are exported from `@parser-kit/sql/postgres` only. |
| `@parser-kit/sql/postgres/parser` | A parse-only `postgres` (a `PostgresParser`, no `stringify` / `stringifyScript` / `format`), the AST types, `Diagnosis`, `PostgresParser` and `PostgresTokenType`, but none of the printer's types, `PostgresDialect` or `NotPrintableError`. Use it in bundles that only parse: the printer and formatter add about 27 KB min+gz to the parser's 62 KB. |

`ParseError` and `stripSpans` come from `@parser-kit/core`. If you import them, add `@parser-kit/core` to your own dependencies in a range that matches the one `@parser-kit/sql` declares, so both resolve to one copy; otherwise `instanceof ParseError` can fail.

## The API

| Call | Reads | Returns |
|---|---|---|
| `postgres.parse(sql)` | SQL as the server receives it | `Stmt[]`, or throws the first `ParseError` |
| `postgres.diagnose(sql)` | the same, recovering at each `;` | `{ ast: Stmt[], errors: ParseError[] }` (a `Diagnosis<Stmt[]>`), never throws |
| `postgres.parseScript(text)` | a psql script: meta-commands (`\connect`), `COPY … FROM stdin` rows, `\copy … from stdin` rows (since 0.4.0), pg_dump output | `ScriptItem[]` (`Stmt` or `PsqlMeta`) |
| `postgres.diagnoseScript(text)` | the same, also recovering at meta-command lines | `{ ast: ScriptItem[], errors }` |
| `postgres.stringify(node, options?)` | `Stmt[]`, one statement, an expression or a type, parsed or hand-built | canonical SQL |
| `postgres.stringifyScript(items, options?)` | `parseScript`'s items | a psql script |
| `postgres.format(text, options?)` | a psql script | the script reformatted, **comments kept** |
| `postgres.lexer` / `postgres.scriptLexer` | text | tokens, comments included, for highlighters |

The methods don't use `this`, so `const { parse } = postgres` and `sources.map(postgres.parse)` work.

## Workflow

1. **Choose `parse` or `parseScript`.** A meta-command or COPY data is an error for `parse`, as it is for the server. `parseScript` reads the rows after a `\copy … from stdin` (or `from stdout`) line into that `psqlMeta` item's `data` (since 0.4.0). Use `parseScript` for `.sql` files run by psql, migrations and dumps.
2. **Choose throwing or recovering.** `parse` for trusted input and CLIs; `diagnose` / `diagnoseScript` for editors and linters, to report every error and keep the rest.
3. **Walk the tree with `switch (node.kind)`.** Every node is a member of a discriminated union, so TypeScript narrows each case. Check the type in `grammar.ts` rather than guessing a shape.
4. **To rewrite, mutate or build a tree, then `postgres.stringify` it.** To reformat text and keep its comments, use `postgres.format` instead.
5. **Test** with `stripSpans` from `@parser-kit/core` when comparing trees, and pin printed SQL as exact strings.

## AST conventions that trip agents

The full list is the README's [AST conventions](https://github.com/DemonHa/parser-kit/blob/main/packages/sql/README.md#ast-conventions) section.

- **Names are `string[]`**, one element per dotted part, folded to lower case unless quoted: `MyTable` gives `["mytable"]`, `"MyTable"` gives `["MyTable"]`, `s.t` gives `["s", "t"]`. Compare against folded names. (since 0.2.0) Where a quoted word means something else to PostgreSQL, the tree marks it: a role field is a `RoleName`, a string or `{ name, quoted: true }` for a quoted `"current_user"` / `"current_role"` / `"session_user"` (a real role, not the pseudo-role), so narrow with `typeof role === "string"`; SET / SHOW / RESET carry `generic: true` for a special form's name written as a parameter (`SET "time zone" = …`), and so (since 0.3.0) do `ALTER SYSTEM` (a new `alterSystem` statement) and a routine's `RESET` option; see the README's AST conventions.
- **Absent fields differ by age.** The original fields are always present, with `null` or `false` when the clause isn't written (`where: null`, `ifExists: false`). Fields added later are **left out** when absent, never `null`, and flags typed `?: true` are `true` or missing. Test them with `"field" in node` or `=== true`, not `!== null`.
- **Only some nodes have spans:** statements, expressions, column definitions and constraints; (since 0.8.0) FROM items and CTE entries too (PostgreSQL's had none), and where table names, aliases, DML targets, CTE names and INSERT columns were written, as sub-spans of a node's `span` (`span.name`, `span.alias`, `span.table`, `span.columns[i]`) or an alias object's own `span` (see the recipes' "Where names were written"). PostgreSQL's select items and ORDER BY items don't have one (MySQL's, SQLite's and SQL Server's select items do, and their aliases too in MySQL and SQLite). (since 0.8.0) A statement that starts with `WITH` or `(` spans from that token in PostgreSQL too.
- **Numbers** are `{ kind: "number", value }`, plus `raw` (the literal's text) when `value` alone loses something: `1.50`, `1e2`, `007`, or values beyond 2^53. Use `raw` when it's there.
- **Strings are decoded**: `E'\x41'` and `'A'` both give `value: "A"`.
- **Comments are not in the AST.** `postgres.format` keeps them; `stringify` can't.
- **A set operation's tail sits on the `setOp` node.** In `SELECT … UNION SELECT … ORDER BY x LIMIT 5`, `orderBy` and `limit` are on the `setOp` node, not on the right arm. On a `setOp` they're optional fields; on a `select` they're `null` when absent.
- **Where a `WITH` lands.** A `WITH` usually lands on the leftmost `SELECT` arm (`with_`), and on the `setOp` node only when that arm has its own. (since 0.2.0) A set-operation operand written in parentheses with its own `WITH` carries `parens: true`, and its leaf's `with_` covers that operand only; index and `EXCLUDE` elements carry `parens` where the parentheses change the reading too, and `CREATE STATISTICS` a `parens` list (one `true` or `null` per `on` item).
- **`GROUPING SETS` items** (since 0.3.0) are an `Expr[]` grouping (`[a]`, `[a, b]`, `[]` for `()`) or a nested `rollup` / `cube` / `groupingSets` element: narrow with `Array.isArray(item)`. A bare `rollup(a)` there is the ROLLUP construct; a call is written `(rollup(a))`.
- **Optional fields from index elements and `OPERATOR(…)`** (since 0.3.0). An `OrderItem` (`ORDER BY a USING OPERATOR(s.<)`) and an `ExclusionElement` (`EXCLUDE (c WITH OPERATOR(s.=))`) carry `opSchema` as `binary` does. An `ExclusionElement` also carries an index column's `opclass`, `opclassOptions`, `dir` and `nulls`, and an ON CONFLICT element (a `PartitionKey`) `opclassOptions`. Each is present only when written.
- **`alterType.actions`** (since 0.3.0) is an array: one action, or several attribute actions (`ADD ATTRIBUTE …, DROP ATTRIBUTE …`); it was `action`. So is **`alterSequence.actions`** (since 0.3.0): one action, or several of OWNER TO, SET LOGGED | UNLOGGED and OPTIONS. ALTER TABLE's `addConstraint.constraint` may be an `indexConstraint` (since 0.3.0; for `UNIQUE USING INDEX i`), and FUNCTION / PROCEDURE / ROUTINE / TRIGGER / INDEX / MATERIALIZED VIEW take a `dependsOnExtension` action (since 0.3.0). **`createRule`** and **`createTransform`** (since 0.3.0) are statements of their own: a rule's `actions` is `[]` for `DO NOTHING`, a transform holds `fromSql` / `toSql`. `DROP TRANSFORM` is a `drop` with `names: []` and its `type` and `language` (since 0.3.0). The generic `alterObject.action` is an **`AlterObjectAction`** (since 0.3.0): besides RENAME / OWNER / SET SCHEMA it holds the long-tail kinds' own actions (EVENT TRIGGER `enable` / `disable`, STATISTICS `setStatistics`, COLLATION `refreshVersion`, OPERATOR `setDefinition`, OPERATOR FAMILY `addItems` / `dropItems`, TEXT SEARCH CONFIGURATION's MAPPING forms, TEXT SEARCH DICTIONARY `definition`). New in the role and routine long tail (since 0.3.0): an `alterGroup` statement; `FunctionOption`'s `support` and `transform`; an ordered-set aggregate's `orderBy` on `DropSignature`, `createAggregate` and `alterAggregate`; and in DROP ROLE / USER / GROUP, a quoted pseudo-role word marked in `quoted`, an unmarked one being the pseudo-role. A TYPE or DOMAIN written as a full type spelling (`int[]`, `double precision`) is a `ColType`: an `ObjectRef`'s `type` (no `name`), or in DROP an entry of `types` (its `names` entry `[]`).
- **A list still open at end of input is an error.** `INSERT INTO t VALUES (1` fails rather than closing the list.

## Printing and formatting

- `stringify` output is **canonical**: keyword case, quoting, spacing and spellings come from the options and the tree, never from the original text (`cast(a as int)` prints `a::int`). Options (`StringifyOptions`): `width` (default `Infinity`, one line per statement), `indent`, `keywordCase`, `identifierQuote`, `semicolons`, `strings`.
- **The guarantee is at tree level.** Printing a parsed tree and parsing the result gives the same tree back, spans aside. Spellings that share a tree mean the same to PostgreSQL; where quoting or parentheses change the meaning, the tree marks them (`quoted`, `generic`, `parens`) and they print as written. The README's "Known limits" lists the rest.
- **Hand-built trees are printed as they are, not validated.** A shape the parser never produces may print SQL that doesn't parse. A number node with no `raw` and a non-finite value (`NaN`, `Infinity`) throws a `TypeError`, and `stringifyScript` throws one for COPY rows or a meta-command it can't write. Rows on a meta-command other than `\copy … from stdin` count as rows it can't write (since 0.4.0). A GRANT, REVOKE or ALTER DEFAULT PRIVILEGES whose `objectType` PostgreSQL has no privilege target for throws one too (since 0.4.0). `NotPrintableError` is thrown for a statement kind the printer can't print. None exist today, but catch it if you print arbitrary trees.
- `format` places comments at statement level (a comment inside a statement moves to just before it). It **throws the first `ParseError`** on text that doesn't parse, so it can't format a broken buffer in an editor.

## MySQL

(since 0.5.0) `import { mysql } from "@parser-kit/sql/mysql"`. It reads MySQL 8.4 and what 8.0 accepts: a statement parses when either server's grammar takes it. Examples: [references/recipes.md](references/recipes.md#mysql).

| Call | Reads | Returns |
|---|---|---|
| `mysql.parse(sql)` / `mysql.diagnose(sql)` | SQL as the server receives it, `;`-separated | `Stmt[]` / `{ ast, errors }` |
| `mysql.parseScript(text)` / `mysql.diagnoseScript(text)` | a script as the mysql client runs it: `DELIMITER`, `\g`, `\G` and the client's other commands; mysqldump output | `ScriptItem[]` (`Stmt` or `ClientCommand`) / `{ ast, errors }` |
| `mysql.stringify(node, options?)` | statements (a list or one) or an expression | SQL for this object's sql_mode |
| `mysql.stringifyScript(items, options?)` / `mysql.format(text, options?)` | items / a script | a client script; `format` keeps comments |
| `mysql.lexer` / `mysql.scriptLexer` | text | tokens; the script lexer adds `clientcmd` and `delimiter` |
| `mysql.withMode(modes)` | a list of sql_mode names | the dialect for that sql_mode |

- **sql_mode.** `mysql` is MySQL's default mode. `mysql.withMode(["ANSI_QUOTES"])` (a `MysqlSqlMode[]`) **sets** the mode, as `SET sql_mode` does; it doesn't add to the receiver's. ANSI_QUOTES, PIPES_AS_CONCAT, NO_BACKSLASH_ESCAPES, HIGH_NOT_PRECEDENCE and IGNORE_SPACE change parsing; the other individual names are accepted and ignored; combined names (`ANSI`, `TRADITIONAL`) throw. Read with the server's mode, or `"a"` and `a || b` mean different things.
- **IGNORE_SPACE is respected.** Without it, a space-sensitive builtin followed by a space and `(` is a stored function's call, as on the server: `SELECT count (*)` fails, and `now ()` is a `call` marked `quoted: true`.
- **Scripts.** Use `mysql.parseScript` for `.sql` files and dumps: `mysql.parse` treats `DELIMITER` as an error, as the server does. One mode set reads the whole script; a `SET sql_mode` in it changes nothing.
- **Names are kept as written**, backticks removed, case kept: `` `MyTab` `` and `MyTab` both give `["MyTab"]`. Each object prints names backticked and prints for its own mode: concatenation is `||` under PIPES_AS_CONCAT and `CONCAT(…)` otherwise.
- **`format`** keeps comments as `postgres.format` does, and is the one place a versioned comment (`/*!NNNNN … */`) changes: a wrapper around a whole statement is kept, partial ones at or below 8.0.0 (`80000`) are dropped, and anything else is left as written.
- **`NotPrintableError`** is thrown when a tree can't be printed for the target mode: a trigger body (kept as text, `kind: "rawBody"`) printed for a mode set other than its own, or `CHECK … NOT ENFORCED` under HIGH_NOT_PRECEDENCE (`kind: "check"`).
- **Not supported yet:** stored procedures, functions and events (`parseScript` and `format` throw on a dump that holds them; `mysql.diagnoseScript` reports them and reads the rest), and TABLESPACE, LOGFILE GROUP, SERVER, ALTER INSTANCE, RESOURCE GROUP and SPATIAL REFERENCE SYSTEM DDL. A trigger's `BEGIN … END` body is kept as text, not a tree.
- **Coming from node-sql-parser's MySQL mode:** `astify` is `mysql.parse`, `sqlify` is `mysql.stringify`; the AST is entirely different.

## SQLite

(since 0.6.0) `import { sqlite } from "@parser-kit/sql/sqlite"`. It reads SQLite 3.55 and what 3.39 accepts: a statement parses when either version's grammar takes it. Examples: [references/recipes.md](references/recipes.md#sqlite).

| Call | Reads | Returns |
|---|---|---|
| `sqlite.parse(sql)` / `sqlite.diagnose(sql)` | SQL as SQLite reads it, `;`-separated | `Stmt[]` / `{ ast, errors }`, one error per failed statement |
| `sqlite.parseScript(text)` / `sqlite.diagnoseScript(text)` | a sqlite3 CLI script: statements, dot-commands, `#` lines; `.dump` output | `ScriptItem[]` (`Stmt` or `DotCommand`) / `{ ast, errors }` |
| `sqlite.complete(text)` | text | whether it ends a complete statement, as `sqlite3_complete` says |
| `sqlite.stringify(node, options?)` | statements (a list or one) or an expression | SQL |
| `sqlite.stringifyScript(items, options?)` / `sqlite.format(text, options?)` | items / a script | a CLI script; `format` keeps every comment |
| `sqlite.lexer` / `sqlite.scriptLexer` | text | tokens; the script lexer adds `dotcommand` tokens and reads `#` lines as comments |

- **Recovery.** `sqlite.diagnose` and `sqlite.diagnoseScript` report each failed statement's first error and go on after the statement's end as `sqlite3_complete` finds it (for a trigger, the `;` after its `END`). The sqlite3 CLI instead skips the rest of what it read at once.
- **Scripts are sqlite3 CLI scripts.** A line starting with `.` where a statement would start is a `dotCommand` item, one line, kept as written and never read (a heredoc dot-command such as `.import <<EOF` is read one line at a time, so its body parses as SQL); a `#` line there is a comment, as the CLI drops it. `sqlite.parse` reads both as SQL errors, as SQLite does. A statement the CLI would run in pieces (it reads a line as complete inside the statement) is refused.
- **Names are kept as written**, with the quote they were written in (`"x"`, `` `x` ``, `[x]`) and their case; printing keeps the quote. Unquoted names are case-insensitive to SQLite but kept as written.
- **Printing can rename result columns.** SQLite names an unaliased result column by its source text, so `select (a) + (b)` prints as `SELECT a + b` and its column's name changes. Alias columns whose names matter.
- **`format`** keeps every comment as `postgres.format` does (comments inside a statement move to just before it).
- **`NotPrintableError`** is thrown for a hand-built tree that can't be printed (a `dotCommand` whose text isn't one line starting with `.`, a table with no columns); its `kind` describes what can't be printed.
- **Not supported yet:** what only optional builds accept (`ORDER BY` / `LIMIT` on UPDATE and DELETE, `WITHIN GROUP`), a target-version option, and libSQL or SQLCipher syntax. It doesn't resolve names, so SQL that SQLite refuses only after parsing (an unknown table or function) parses.
- **Coming from node-sql-parser's Sqlite mode:** `astify` is `sqlite.parse`, `sqlify` is `sqlite.stringify`; the AST is entirely different.

## SQL Server

(since 0.7.0) `import { sqlserver } from "@parser-kit/sql/sqlserver"`. It reads T-SQL as SQL Server 2022 and what 2019 accepts: a statement parses when either server's parser takes it. Examples: [references/recipes.md](references/recipes.md#sql-server).

| Call | Reads | Returns |
|---|---|---|
| `sqlserver.parse(sql)` / `sqlserver.diagnose(sql)` | one batch as the server gets it; `;` is optional between statements | `Stmt[]` / `{ ast, errors }`, recovering at each `;` and at the next statement's first word |
| `sqlserver.parseScript(text)` / `sqlserver.diagnoseScript(text)` | a sqlcmd or SSMS script: batches split at `GO` lines (`GO n` keeps its count) | `ScriptItem[]` (`Batch`: `{ kind: "batch", statements, go }`) / `{ ast, errors }` |
| `sqlserver.stringify(node, options?)` | statements (a list or one) or an expression | T-SQL |
| `sqlserver.stringifyScript(items, options?)` / `sqlserver.format(text, options?)` | batches / a script | a script with its `GO` lines; `format` keeps every comment |
| `sqlserver.withMode(["QUOTED_IDENTIFIER_OFF"])` | | the dialect with `"…"` read as a string (`[]` is the default, ON) |
| `sqlserver.lexer` / `sqlserver.scriptLexer` | text | tokens; the script lexer adds `go` tokens |

- **No `;` needed.** T-SQL statements end where the next statement's first word starts (`SELECT 1 SELECT 2` is two statements), as the server reads them. The printer always ends each statement with `;` (`semicolons: "between"` drops the last one in `stringify`); in `stringifyScript` and `format` every statement ends in `;`, since some statements (MERGE, one before `WITH` or `THROW`) need it.
- **Batches.** `GO` is a client separator, never sent to the server: `parseScript` splits on it as sqlcmd does (alone on its line, any case, an optional count and `--` comment). A procedure, function, trigger, view or schema must be first in its batch, and a procedure's or trigger's body runs to the batch's end; so `stringify` refuses a module with other statements in its list (`NotPrintableError`); keep a view or schema first in its list yourself, since the printer doesn't check it.
- **QUOTED_IDENTIFIER.** ON by default, as SSMS and drivers connect: `"x"` is a name. `withMode(["QUOTED_IDENTIFIER_OFF"])` reads it as a string. A `SET QUOTED_IDENTIFIER ON | OFF` switches how the rest of its batch and the following batches read, as the server does. Printing brackets names where they need quoting (`[order]`), so output reads the same under both settings.
- **Names are kept as written**, with their case; brackets are dropped where the name doesn't need them. Keywords are case-insensitive.
- **`format`** keeps every comment; no comment crosses a `GO` line, and comments inside a statement move before it (inside a procedure's or trigger's body, before its body statement).
- **It parses, it doesn't bind.** Like `SET PARSEONLY ON`, it accepts statements that the server refuses only when compiling (an unknown table, a type mismatch).
- **Not supported yet:** `UPDATE STATISTICS`, OPENDATASOURCE and CHANGETABLE; SERVER ROLE and APPLICATION ROLE; sqlcmd's `:` commands and `exit` / `quit` / `reset` / `ed` / `!!` lines (refused with an error; `diagnoseScript` reports each and reads on at the next line, `reset` dropping the pending batch, but stops at `exit` / `quit`, as sqlcmd does (since 0.7.2)); CLR types and modules (`EXTERNAL NAME`); ALTER DATABASE, and CREATE DATABASE's file and option clauses; DATABASE SCOPED CREDENTIAL, AUDIT SPECIFICATION, ENCRYPTION KEY and ALTER AUTHORIZATION; the implicit EXEC (a procedure name alone as a batch's first statement); Service Broker; BEGIN ATOMIC; OPEN / CLOSE SYMMETRIC KEY and MASTER KEY.
- **Coming from node-sql-parser's TransactSQL mode:** `astify` is `sqlserver.parse`, `sqlify` is `sqlserver.stringify`; the AST is entirely different.

## Limits

- **Not a validator.** It parses; it doesn't resolve names or types, and it accepts some SQL PostgreSQL rejects. Run the SQL against PostgreSQL when correctness matters.
- **Coverage is nearly all of PostgreSQL 17.** Before promising support for a rare statement, check the README's "Not yet supported", "Known wrong ASTs" and "Accepted, but PostgreSQL rejects" lists, or try it with `postgres.diagnose`.
- **Coming from node-sql-parser:** `astify` is `postgres.parse` and `sqlify` is `postgres.stringify`, but the AST is entirely different. Rewrite tree-walking code against these types; don't adapt the old shapes.

Report bugs at <https://github.com/DemonHa/parser-kit/issues>.
