# @parser-kit/sql

[![npm](https://img.shields.io/npm/v/@parser-kit/sql.svg)](https://www.npmjs.com/package/@parser-kit/sql)
[![CI](https://github.com/DemonHa/parser-kit/actions/workflows/ci.yml/badge.svg)](https://github.com/DemonHa/parser-kit/actions/workflows/ci.yml)

A typed SQL parser, printer and formatter for JavaScript and TypeScript, for **PostgreSQL 17**, **MySQL 8.4 and 8.0**, **SQLite 3.55 and 3.39** and **SQL Server 2022 and 2019**. It reads single statements and whole scripts (psql, pg_dump, mysql client, mysqldump, sqlite3 CLI and sqlcmd / SSMS) into a span-annotated AST with exported TypeScript types, prints trees back to SQL, and reformats scripts with their comments kept. It is for tools that read real SQL: migration checks, schema import, editors and language servers (it can recover from errors), and formatters. Each dialect is checked against the database's own parser: MySQL, SQLite and SQL Server by oracles that run the test corpus on the real servers and engines, and PostgreSQL by a differential test against [libpg_query](https://github.com/pganalyze/libpg_query), PostgreSQL 17's own parser. See [Why @parser-kit/sql](#why-parser-kitsql).

Each dialect is its own subpath: `@parser-kit/sql/postgres`, `@parser-kit/sql/mysql` (MySQL 8.4, with what 8.0 accepts), `@parser-kit/sql/sqlite` (SQLite 3.55, with what 3.39 accepts) and `@parser-kit/sql/sqlserver` (SQL Server 2022, with what 2019 accepts). It is built with [`@parser-kit/core`](https://www.npmjs.com/package/@parser-kit/core).

- **SQL Server 2022 and 2019** (T-SQL) as both servers' parsers read them, checked against both servers, `GO`-separated sqlcmd and SSMS scripts, procedure, function and trigger bodies, and both QUOTED_IDENTIFIER settings included. See [Usage (SQL Server dialect)](#usage-sql-server-dialect) and [SQL Server coverage](#sql-server-coverage).
- **SQLite 3.55 and 3.39** as both versions' grammars read them, checked against SQLite itself, sqlite3 CLI scripts and `.dump` output included. See [Usage (SQLite dialect)](#usage-sqlite-dialect) and [SQLite coverage](#sqlite-coverage).
- **MySQL 8.4 and 8.0** as both servers' grammars read them, every sql_mode that changes parsing included. See [Usage (MySQL dialect)](#usage-mysql-dialect) and [MySQL coverage](#mysql-coverage).
- **Nearly all of PostgreSQL 17.** It accepts all 610 statements in the [coverage battery](#compared-with-node-sql-parser) (node-sql-parser: 235), and every statement in the [pg_dump corpus](#pg_dump-corpus). See [PostgreSQL coverage](#postgresql-coverage) for what is still missing.
- **Fast.** 2–8× faster than [`node-sql-parser`](https://www.npmjs.com/package/node-sql-parser) at parsing PostgreSQL on most [benchmarks](#benchmarks) (1.1–1.3× on a bulk `INSERT`), 1.5–3× for MySQL, 1.6–2.8× for [SQLite](#sqlite-sqlitebenchts) and 3–4.9× for [SQL Server](#sql-server-sqlserverbenchts), measured only on input both parsers accept. SQLite's and SQL Server's printing is still slower than node-sql-parser's `sqlify`.
- **Typed.** Every node is a discriminated union member (`Stmt`, `Query`, `Expr`, …), exported for `switch (node.kind)`.
- **Prints back to SQL.** `postgres.stringify` turns any tree, parsed or built by hand, back into PostgreSQL, on one line or laid out for a line width, and the output parses back to the same tree. See [Printing SQL](#printing-sql).
- **Formats SQL, comments kept.** `postgres.format` reformats a script's text and keeps every comment. See [Formatting SQL](#formatting-sql).
- **Dual ESM / CommonJS**, with type declarations. Node 18 or later.

## Why @parser-kit/sql

Use it when a tool has to read the SQL people actually ship (migrations, dumps, ORM output, hand-written scripts) and act on its structure: check a migration before it runs, import a schema, drive an editor or language server, or format SQL. What it offers for that:

- **One typed AST per dialect, with spans.** Statements, expressions, column definitions, constraints, table references and their aliases carry their source span, and so do DML targets, CTE names and INSERT column lists, and the node types are exported, so a tool can point back at the text and `switch (node.kind)` over it. See [AST conventions](#ast-conventions).
- **Whole scripts and dumps, not only single statements.** `parseScript` splits a script the way the database's own client does, and `diagnoseScript` reports errors and reads on after them, so one bad statement doesn't hide the rest of the file. See [Whole psql scripts](#whole-psql-scripts), [mysql client scripts](#mysql-client-scripts), [sqlite3 CLI scripts](#sqlite3-cli-scripts) and [sqlcmd and SSMS scripts](#sqlcmd-and-ssms-scripts).
- **Printing and formatting that are checked, too.** `stringify` prints a tree back to SQL and `format` reformats a script with its comments put back. For PostgreSQL, printed SQL parses back to the same tree and PostgreSQL's own parser agrees (see [What is guaranteed](#what-is-guaranteed)); the other dialects' printers are held to their servers and engines (below).
- **Plain TypeScript.** No WebAssembly and no native code; its one dependency is `@parser-kit/core`. ESM and CommonJS, Node 18 or later, and [parse-only entries](#bundles-that-only-parse) for bundles.

### What each dialect is checked against

| Dialect | Checked against | Where |
|---|---|---|
| PostgreSQL 17 | PostgreSQL 17's own parser ([libpg_query](https://github.com/pganalyze/libpg_query)): the parser accepts what PostgreSQL accepts over the test corpus, apart from listed differences, and PostgreSQL reads printed and formatted output to the same tree as the source. Also a 610-statement coverage battery and real pg_dump output | [`libpg-query.differential.test.ts`](https://github.com/DemonHa/parser-kit/blob/main/packages/sql/test/libpg-query.differential.test.ts), [pg_dump corpus](#pg_dump-corpus), [Accepted, but PostgreSQL rejects](#accepted-but-postgresql-rejects) |
| MySQL 8.4 and 8.0 | Both servers: every oracle corpus statement is sent to them, and the parser accepts a text exactly when either server's grammar does, and printed SQL is checked on them too | [MySQL: what's supported](#mysql-whats-supported), [`acceptance.golden.json`](https://github.com/DemonHa/parser-kit/blob/main/packages/sql/test/mysql/acceptance.golden.json), [mysqldump corpus](#mysqldump-corpus) |
| SQLite 3.55 and 3.39 | Both engines, in-process: every oracle corpus statement is prepared on them, and the parser accepts a text exactly when either version's grammar does, and printed SQL is checked on them too | [SQLite: what's supported](#sqlite-whats-supported), [`acceptance.golden.json`](https://github.com/DemonHa/parser-kit/blob/main/packages/sql/test/sqlite/acceptance.golden.json), [sqlite3 .dump corpus](#sqlite3-dump-corpus) |
| SQL Server 2022 and 2019 | Both servers, under `SET PARSEONLY ON`: the parser accepts a batch exactly when either server's parser does, and printed SQL is checked on them too | [SQL Server: what's supported](#sql-server-whats-supported), [`acceptance.golden.json`](https://github.com/DemonHa/parser-kit/blob/main/packages/sql/test/sqlserver/acceptance.golden.json) |

The server and engine answers are committed goldens, so `pnpm test` checks the parser against them without a database; the oracles themselves (`pnpm oracle:mysql`, `pnpm oracle:sqlite`, `pnpm oracle:sqlserver`) re-ask the databases. What isn't covered yet is listed per dialect, for example [PostgreSQL: not yet supported](#not-yet-supported) and [Known wrong ASTs](#known-wrong-asts).

### Compared with other JavaScript SQL parsers

Against node-sql-parser, the closest multi-dialect parser, this README measures both acceptance and speed on input both parsers accept: see the batteries for [PostgreSQL](#compared-with-node-sql-parser), [MySQL](#mysql-compared-with-node-sql-parser), [SQLite](#sqlite-compared-with-node-sql-parser) and [SQL Server](#sql-server-compared-with-node-sql-parser), and the [benchmarks](#benchmarks). For the other parsers below, the table gives only what their own npm metadata and READMEs say; it makes no speed claims about them.

Checked on 2027-01-01, at each package's latest npm version:

| Package | Dialects | Tree | Runtime | Licence |
|---|---|---|---|---|
| **@parser-kit/sql** | PostgreSQL 17, MySQL 8.4 / 8.0, SQLite 3.55 / 3.39, SQL Server 2022 / 2019 | Typed AST with source spans | TypeScript, no WASM | MIT |
| [node-sql-parser](https://www.npmjs.com/package/node-sql-parser) 5.4.0 | Athena, BigQuery, DB2, Hive, MariaDB, MySQL, PostgreSQL, Redshift, SQLite, TransactSQL, FlinkSQL, Snowflake (alpha), Noql | AST, with table and column lists; `types.d.ts` | JavaScript | Apache-2.0 |
| [pgsql-ast-parser](https://www.npmjs.com/package/pgsql-ast-parser) 12.0.2 | PostgreSQL, "the most common syntaxes"; no PL/pgSQL | Typed AST | JavaScript (nearley) | MIT |
| [pgsql-parser](https://github.com/constructive-io/pgsql-parser#readme) 18.4.14 | PostgreSQL 18, through libpg-query 18.3.0 | PostgreSQL's own parse tree, with a deparser | PostgreSQL's C parser compiled to WebAssembly | MIT |
| [sql-parser-cst](https://www.npmjs.com/package/sql-parser-cst) 0.48.0 | SQLite 3.45 and BigQuery ("full support"); MySQL 8, MariaDB 10, PostgreSQL 16 and PL/pgSQL ("experimental") | Concrete syntax tree: every token and comment, to re-create the source exactly | JavaScript, with TypeScript types | GPL-2.0-or-later |

Sources: each package's README (pgsql-parser's on GitHub, as its npm page has none) and its npm registry metadata (version, licence, dependencies), read on that date. The node-sql-parser comparisons in this README use version 5.1.0, the one pinned in this repository's dev dependencies.

### Pick another parser when…

- **You need a dialect this package doesn't cover,** such as BigQuery, Snowflake, Oracle, Redshift or MariaDB's own syntax. node-sql-parser and sql-parser-cst list several of them.
- **You need a lossless concrete syntax tree** that re-creates the source byte for byte. This package's tree is an AST: `format` keeps comments but lays the SQL out its own way. sql-parser-cst keeps every token (it is GPL-licensed).
- **You need PostgreSQL's exact C parser and its parse-tree shape,** PL/pgSQL or a PostgreSQL version other than 17. pgsql-parser and libpg-query wrap it, as WebAssembly.
- **You need names checked against a schema.** This package checks syntax: an unknown table or column parses, as the MySQL, SQLite and SQL Server "not yet supported" lists say.

## Install

```sh
npm install @parser-kit/sql
# or
pnpm add @parser-kit/sql
```

`@parser-kit/core` comes along as a dependency. If you import from it directly (`ParseError` for an `instanceof` check, `stripSpans`), add it to your own dependencies too, in a range that matches the one `@parser-kit/sql` declares, so both resolve to the same copy.

## Usage (PostgreSQL dialect)

Each dialect is one object. PostgreSQL's is `postgres`:

| Method | Reads | Returns |
|---|---|---|
| `postgres.parse(sql)` | SQL as the server receives it | `Stmt[]`, or throws a `ParseError` |
| `postgres.diagnose(sql)` | the same, recovering at each `;` | `{ ast: Stmt[], errors: ParseError[] }` |
| `postgres.parseScript(text)` | a whole psql script, pg_dump output included | `ScriptItem[]`, or throws a `ParseError` |
| `postgres.diagnoseScript(text)` | the same, recovering at each `;` and meta-command line | `{ ast: ScriptItem[], errors: ParseError[] }` |
| `postgres.lexer` / `postgres.scriptLexer` | tokens, comments included, for highlighters | a `Lexer<PostgresTokenType>` from `@parser-kit/core` |
| `postgres.stringify(node, options?)` | statements, one statement, an expression or a type | SQL text (see [Printing SQL](#printing-sql)) |
| `postgres.stringifyScript(items, options?)` | `parseScript`'s items | a psql script |
| `postgres.format(text, options?)` | a whole psql script | the script reformatted, comments kept (see [Formatting SQL](#formatting-sql)) |

`Diagnosis<T>` is `{ ast: T, errors: ParseError[] }`, the same for every dialect.

Import it from the dialect's own subpath, which also exports the AST types unqualified and keeps a bundle to that one dialect. Each dialect has one (`@parser-kit/sql/postgres`, `@parser-kit/sql/mysql`, `@parser-kit/sql/sqlite`). The package root (`@parser-kit/sql`) carries PostgreSQL alone, as it did before there were other dialects; every other dialect is on its subpath only:

```ts
import { postgres, type Stmt } from "@parser-kit/sql/postgres";
// or: import { postgres, type Postgres } from "@parser-kit/sql"; // Postgres.Stmt

const ast = postgres.parse("SELECT id, count(DISTINCT tag) FROM posts WHERE created_at > now() - interval '7 days' GROUP BY id");
// → Stmt[]: one node per statement, statements and expressions carrying a { start, end } span
```

The root is a list of statements. `;` separates them, and the last one may leave it out. Empty statements (`;;`, a leading `;`, input that is only comments) produce no node, and `SELECT 1 SELECT 2` is still an error. Unquoted identifiers fold ASCII letters to lower case, as PostgreSQL does, and quoted ones keep their case. Keywords PostgreSQL treats as unreserved (`type`, `role`, `comment`, `data`, `rows`, …) stay usable as names. Comments (`--` and nested `/* */`) are allowed anywhere whitespace is, and they are not kept in the AST. The node types (`Stmt`, `Query`, `Expr`, `ScriptItem`, …) are exported unqualified from `@parser-kit/sql/postgres`, and from the root as the `Postgres` namespace (`Postgres.Stmt`); the root carries PostgreSQL alone, and other dialects' types are on their own subpaths. `PostgresDialect`, `PostgresParser` (the [parse-only](#bundles-that-only-parse) object's type), `PostgresTokenType` (the token type), `Diagnosis` and `NotPrintableError` come from both; the printer's option and input types from the subpath only. The methods don't use `this`, so `const { parse, stringify } = postgres` and `sources.map(postgres.parse)` work.

`parse` throws a `ParseError` (exported by `@parser-kit/core`) at the first problem:

```ts
postgres.parse("SELECT id FROM users WHERE;");
// Parse Error: Expected a number or a string or … or "(" or a name but found ";" (1:26)
```

`diagnose` recovers at each `;` instead. It returns everything it could parse alongside every error, which is the mode editor tooling wants:

```ts
const { ast, errors } = postgres.diagnose("SELECT 1;\nSELECT FROM WHERE;\nDELETE FROM t WHERE id = 1;");
// ast: the SELECT and the DELETE
// errors: [Expected a name but found "where" (2:12)]
```

### Whole psql scripts

`postgres.parse` reads SQL the way the PostgreSQL server receives it, so a psql meta-command (`\connect db`) or the rows after `COPY … FROM stdin` or `\copy … from stdin` are errors there, as they are for the server. `postgres.parseScript` and `postgres.diagnoseScript` read a whole file the way psql runs it. That includes pg_dump and pg_dumpall output:

```ts
import { postgres } from "@parser-kit/sql";

postgres.parseScript("\\connect app\nCOPY t (a, b) FROM stdin;\n1\tx\n2\ty\n\\.\nSELECT 1;\n");
// → ScriptItem[]:
//   { kind: "psqlMeta", command: "connect", args: "app" }
//   { kind: "copy", …, data: "1\tx\n2\ty\n" }
//   { kind: "select", … }
```

The statements are read by the same rules as `postgres.parse`'s, so a script differs from plain SQL only in what sits between statements. `diagnoseScript` also resumes at a meta-command line: a statement left unfinished before one is reported as an error, and the meta-command and what follows it are kept.

**Limits, by design.**

- A meta-command that starts a line inside an unfinished statement is reported as an error. psql would keep the statement buffer instead; matching it needs a stateful psql emulation.
- Text after a `COPY … FROM stdin`'s `;` on the same line, other than whitespace or a `--` comment, is an error. psql would run it after the copy. pg_dump never writes any.
- A `BEGIN ATOMIC` body is framed by counting `begin` / `case` / `end` words, as psql does, so it mis-frames exactly where psql does. A column named `begin` inside a body can throw recovery off, and in a script the COPY framing of later statements too. psql mis-frames such a script the same way.

## Printing SQL

`postgres.stringify` prints a tree back as PostgreSQL. It takes what `parse` returns (a `Stmt[]`), a single statement, an expression or a type, parsed or built by hand (spans are optional). By default it writes each statement on one line, ended by `;`:

```ts
import { postgres } from "@parser-kit/sql/postgres";

const [stmt] = postgres.parse("select id,name from users where id=$1");
if (stmt?.kind === "select") stmt.limit = { kind: "number", value: 1 };

postgres.stringify(stmt!);        // "SELECT id, name FROM users WHERE id = $1 LIMIT 1;"
postgres.stringify(stmt!.where!); // "id = $1"
```

The output is canonical. Keyword case, quoting, spacing, parentheses and keyword spellings come from the options and the tree, never from the text the tree was parsed from: `cast(a as int)` prints as `a::int`, `END` as `COMMIT;`, and a name is quoted only when it has to be (`"MyTable"`, `"select"`).

| Option | Default | |
|---|---|---|
| `width` | `Infinity` | The line width to lay the output out for. `Infinity` writes every statement on one line; a number (`80`) breaks clauses, lists and parentheses onto indented lines where a line would be longer. |
| `indent` | `2` | One level of indentation when the output breaks: a number of spaces or a string (`"\t"`). |
| `keywordCase` | `"upper"` | `"upper"` or `"lower"`. Names are never re-cased. |
| `identifierQuote` | `"minimal"` | `"minimal"` quotes a name only when it must be (not a lower-case word, or a reserved one). `"always"` quotes every table, column and alias name; function and type names stay minimal, since quoting one can change it (`int` is `int4`, `"int"` is looked up as written). |
| `semicolons` | `"always"` | When printing statements: `;` after every one, only `"between"` them, or `"never"` (several statements then don't parse back as one text). |
| `strings` | `"standard"` | `"standard"` writes every string as `'…'` (`'` doubled), which is how a server with `standard_conforming_strings = on`, the default since PostgreSQL 9.1, reads it. `"escape"` writes one holding a backslash or a control character as `E'…'`, which every server reads the same way. |

The options type is `StringifyOptions`, exported from `@parser-kit/sql/postgres`, as are `StringifyInput` (what `stringify` takes) and `NotPrintableError`.

### Pretty printing

Give a `width` to lay the output out for it. A group that fits stays on one line; one that doesn't breaks, its parts on indented lines:

```ts
postgres.stringify(postgres.parse(sql), { width: 60 });
```

```sql
WITH
  recent AS (
    SELECT id, total
    FROM orders
    WHERE created_at > now() - INTERVAL '7 days'
  )
SELECT c.name, sum(r.total) AS revenue
FROM recent AS r JOIN customers AS c ON c.id = r.id
GROUP BY c.name
ORDER BY revenue DESC
LIMIT 10;
```

Each statement starts on a line of its own. A line is longer than `width` only where nothing in it can break (a long name or string).

### Printing scripts

`postgres.stringifyScript` prints `parseScript`'s items back as a psql script: each statement as `stringify` prints it, always ended by `;` (so it takes every option but `semicolons`), each meta-command on a line of its own, and each `COPY … FROM stdin`'s or `\copy … from stdin`'s rows (`data`) after it, ended by a `\.` line:

```ts
const items = postgres.parseScript("\\connect app\ncopy t (a, b) from stdin;\n1\tx\n\\.\nselect 1;\n");
postgres.stringifyScript(items);
// "\\connect app\nCOPY t (a, b) FROM STDIN;\n1\tx\n\\.\nSELECT 1;"
```

A `COPY … FROM STDIN` with no `data` (from `parse`, or one at the end of a script) gets an empty block, since psql reads rows after every one, and so does a `\copy … from stdin` with none. `stringify` prints the same COPY without its rows, since the server never receives them as SQL. `stringifyScript` throws a `TypeError` for what it can't write: rows on a COPY that isn't `FROM STDIN` or on a meta-command that isn't a `\copy … from stdin`, a row that is exactly `\.`, or a meta-command whose name holds whitespace or a backslash, or whose arguments hold a line break.

psql counts every bare `begin` in a `CREATE FUNCTION` / `CREATE PROCEDURE` as opening a `BEGIN ATOMIC` body, so the printer quotes a name `begin` there (`"begin"`), in `stringify`'s output too.

### What is guaranteed

For every tree `postgres.parse` or `postgres.parseScript` returns, printing it and parsing the result gives the same tree back, spans aside, at any width and with any options (with `semicolons: "never"`, one statement at a time). Printing is also stable: printing the reparsed tree gives the same text. The tests check both over every statement the package's test corpora hold, about 2,300 of them including two pg_dump files, at widths `Infinity`, 80, 40 and 1 and with every non-default option.

The same tree is not the same meaning if both spellings parse to one tree, so the output is also checked against PostgreSQL 17's own parser ([libpg_query](https://github.com/pganalyze/libpg_query)): for those statements, PostgreSQL reads the printed SQL to the same parse tree as the original, apart from a few listed differences where both trees mean the same, or PostgreSQL rejects both (see the limits below).

### Known limits

- **Comments are dropped**, and so is the source's layout. `postgres.format` keeps the comments: see [Formatting SQL](#formatting-sql).
- **Spellings that share a tree print in one form.** Most of these mean the same to PostgreSQL: `cast(a AS t)` and `a::t`, `ABORT` and `ROLLBACK`, `FETCH FIRST n ROWS ONLY` and `LIMIT n`, `LIMIT ALL` and no limit, `int[3]` and `int[]`, `N'x'` and `bpchar 'x'`, a string's escape or dollar quoting (routine bodies are written `$$…$$`, `DO` bodies `'…'`), an index element `(c) COLLATE "C"` and `c COLLATE "C"`, a `PARTITION BY` or `ON CONFLICT` element `((a))` and `(a)`, `ALTER FUNCTION … RESTRICT` and the same without `RESTRICT`, a rule's `DO ALSO` and `DO`, its `DO NOTHING`, `DO ()` and `DO (;)`, and the two orders of a `CREATE TRANSFORM`'s `FROM SQL` and `TO SQL` (printed FROM first). Spellings that PostgreSQL reads differently, quoted names (a role `"current_user"`, `DROP TYPE "int"`, `SET "time zone" = …`, `"system_user"`, `"rollup"(a)`) and parentheses (`(WITH a … SELECT …) UNION …`, an index element `(c COLLATE "C")`), are marked in the tree and print as written (see [AST conventions](#ast-conventions)). Inside `GROUPING SETS`, a bare `rollup(a)` is the nested ROLLUP construct and `(rollup(a))` a call, two different trees, each printed in its own form.
- **Hand-built trees are printed as they are, not validated.** A quoting marker (`quoted`, see [AST conventions](#ast-conventions)) on a name that means the same quoted or not just prints the name quoted, and a `parens` marker on an element prints its parentheses. A lone unquoted `rollup` / `cube` call among a `GROUPING SETS`'s `sets` prints in its own parentheses, as a call. A shape the parser never produces (an empty list where one is required, an empty name, a call named `row`, `trim`, `position` or `extract` that isn't in that construct's shape, a `PARTITION BY` key with `opclassOptions`, which only an `ON CONFLICT` element takes, a TYPE or DOMAIN whose `type` / `types` entry holds a plain dotted name, an `alterType` or `alterSequence` with an empty `actions` or a stand-alone action beside another, a `createTransform` with neither function, or a TRANSFORM `drop` without `type` and `language`) may print SQL that doesn't parse, or parses to a different tree. A number node with no `raw` must hold a finite `value`; `NaN` throws a `TypeError`. So does a GRANT, REVOKE or ALTER DEFAULT PRIVILEGES whose `objectType` isn't a privilege target PostgreSQL has for that form (`ALL TYPES IN SCHEMA`, `ON LARGE OBJECTS`).
- **`NotPrintableError`** is thrown for a statement kind the parser reads but the printer can't print yet, rather than printing something wrong. Every statement kind prints today; it is there for kinds a later version learns to parse before it can print them.

### Bundles that only parse

The `postgres` object's methods can't be tree-shaken apart, so importing it brings the printer and the formatter along (about 27 KB minified and gzipped, on top of the parser's 62 KB). Code that only parses can import `@parser-kit/sql/postgres/parser` instead: the same object without `stringify`, `stringifyScript` and `format` (its type is `PostgresParser`), with the same AST types, and without the printer.

```ts
import { postgres, type Stmt } from "@parser-kit/sql/postgres/parser";
```

### Coming from node-sql-parser

`postgres.parse` is `astify` and `postgres.stringify` is `sqlify`, each on its own AST. `sqlify` writes one line, quoting table and alias names but not columns; the closest here is `postgres.stringify(ast, { identifierQuote: "always" })`, which quotes columns too.

## Formatting SQL

`postgres.format(text, options?)` is text to text: it parses a script as `parseScript` does, prints it as `stringifyScript` does, and puts its comments back. It takes `stringifyScript`'s options (every option but `semicolons`; each statement ends in `;`), and the output ends in a line break unless it is empty.

```ts
postgres.format(`-- Active users
select id, name -- the columns we show
from users where active; /* cheap */

/* the rest */ select 2`);
```

```sql
-- Active users
-- the columns we show
SELECT id, name FROM users WHERE active; /* cheap */

/* the rest */
SELECT 2;
```

The statements are printed from the tree, so the SQL is canonical as `stringify`'s is. The comments are placed this way:

- A comment between statements that starts on the line the statement before it ends on stays after that statement's `;`, on the same line, unless a `--` comment is already there.
- Any other comment between statements, or before the first or after the last, goes on a line of its own where it was.
- A comment inside a statement moves to just before that statement, on a line of its own, and comments keep their order. After a `COPY … FROM STDIN`'s `;` psql allows a single `--` comment, before the rows. That is the comment after the `;` in the source if there is one (psql reads it to the end of the line), otherwise a trailing `--` comment, unless a comment on a later line before the `;` moves before the statement: then that trailing one moves too, so the order holds. Any other comment on that line moves before the statement too (`COPY t FROM stdin /* x */;`).
- One blank line is kept where the source had one or more between two of these.

Comments are copied verbatim, nested block comments and all. `--` inside a string, a quoted name or a dollar-quoted body is not a comment and is left in it. A line break is an LF, a CRLF or a bare CR, for placing comments and keeping blank lines alike. The output's own line breaks are `\n`, and so is each line break inside a block comment. COPY rows are data and are kept byte for byte, CRLFs included. A comment never shares a line with SQL after it, so a `--` comment can't swallow the code that follows.

**What is guaranteed.**

- `format` never changes meaning: `parseScript(format(text))` gives the same items as `parseScript(text)`, spans aside.
- It keeps every comment's text, line breaks aside.
- It is idempotent: `format(format(text))` is `format(text)`.

The tests check all three over the test corpora, both pg_dump files and a list of comment-heavy scripts, at widths `Infinity`, 80, 40 and 1 and with every non-default option. They check them again, at the default width and width 1, with a comment put before every token of each source. PostgreSQL 17's own parser (libpg_query) reads the formatted SQL to the same statement trees as the source. The tree guarantee is `stringify`'s, so its [known limits](#known-limits) apply here too.

**Limits.**

- Comments are placed at statement level: one inside a statement moves out of it, ahead of the statement. Keeping comments between clauses or list items would need spans on more of the AST.
- The text is read as a psql script, so the rows after a `COPY … FROM STDIN;` or a `\copy … from stdin` line are data and must end with a `\.` line. A last `COPY … FROM STDIN` with no `;` and no rows gets an empty rows block, as in `stringifyScript`.
- SQL that doesn't parse throws the first `ParseError`. Nothing is formatted.
- psql reads a meta-command, a COPY's rows and the `--` comment after a COPY's `;` up to the LF, past any bare CR, so a bare CR inside one of those is kept as it is. A COPY with rows places the comments between its last word and its `;` by LF lines too: those on the LF line its last word is on trail the statement or move before it, and one on a later LF line moves before the statement, since psql reads every line after the `;` as rows.

## Usage (MySQL dialect)

MySQL's object is `mysql`, imported from `@parser-kit/sql/mysql` (it is not on the package root). It reads MySQL 8.4, and also what 8.0 accepts: a statement parses when either server's grammar takes it. It has the same methods as `postgres`, plus `withMode`:

| Method | Reads | Returns |
|---|---|---|
| `mysql.parse(sql)` | SQL as the server receives it | `Stmt[]`, or throws a `ParseError` |
| `mysql.diagnose(sql)` | the same, recovering at each `;` | `{ ast: Stmt[], errors: ParseError[] }` |
| `mysql.parseScript(text)` | a script as the mysql client runs it, mysqldump output included | `ScriptItem[]` (`Stmt` or `ClientCommand`), or throws a `ParseError` |
| `mysql.diagnoseScript(text)` | the same, recovering: each query stops at its first error, and the next goes on | `{ ast: ScriptItem[], errors: ParseError[] }` |
| `mysql.lexer` / `mysql.scriptLexer` | tokens, comments and versioned-comment markers included; the script lexer adds `clientcmd` and `delimiter` tokens | a `Lexer<MysqlTokenType>` |
| `mysql.stringify(node, options?)` | statements (a list or one) or an expression | SQL text |
| `mysql.stringifyScript(items, options?)` | `parseScript`'s items | a script the mysql client runs the same way |
| `mysql.format(text, options?)` | a whole script | the script reformatted, comments kept |
| `mysql.withMode(modes)` | a list of sql_mode names | the dialect object for that sql_mode |

```ts
import { mysql, type Stmt } from "@parser-kit/sql/mysql";

const ast: Stmt[] = mysql.parse("SELECT `id`, COUNT(*) FROM `orders` WHERE created_at > NOW() - INTERVAL 7 DAY GROUP BY `id`");
mysql.parse("SELECT id FROM users WHERE;");
// Parse Error: Expected an expression but found ";" (1:26)
```

The node types (`Stmt`, `Query`, `Expr`, `ScriptItem`, `ClientCommand`, …) are exported unqualified from `@parser-kit/sql/mysql`, with `MysqlDialect`, `MysqlParser`, `MysqlTokenType`, `MysqlSqlMode`, `Diagnosis`, `NotPrintableError` and the printer's types (`StringifyOptions`, `StringifyScriptOptions`, `FormatOptions`, `StringifyInput`, `StringifyScriptInput`, and `MysqlScriptPrintOptions`, the same type as `StringifyScriptOptions`). Their shapes are MySQL's own, not PostgreSQL's: where the two dialects mean the same thing, the node kinds share names. Names are kept as written, backticks removed and case kept (MySQL's table names can be case-sensitive), and a qualified name is one element per part. Comments are not in the AST. The methods don't use `this`, so they can be detached.

### sql_mode

`mysql` reads MySQL's default sql_mode. `mysql.withMode(modes)` gives the dialect for another one: a list of individual mode names, as `SET sql_mode = …` takes them. Five of them change how MySQL parses:

- `ANSI_QUOTES`: `"x"` is a name, not a string.
- `PIPES_AS_CONCAT`: `||` concatenates rather than meaning OR.
- `NO_BACKSLASH_ESCAPES`: a backslash in a string is an ordinary character.
- `HIGH_NOT_PRECEDENCE`: `NOT a BETWEEN b AND c` is `(NOT a) BETWEEN b AND c`.
- `IGNORE_SPACE`: a space is allowed between a builtin function's name and its `(`. Without it, as on the server, a space-sensitive builtin (the aggregates but AVG, NOW, SUBSTRING, TRIM, CAST and the others both servers treat so) followed by a space and `(` is a call to a stored function of that name: `SELECT count (*)` is a syntax error, and `SELECT now ()` is a call to the stored function `now`, marked `quoted: true`.

The other individual modes (`STRICT_TRANS_TABLES`, `ONLY_FULL_GROUP_BY`, `NO_ZERO_DATE`, …) are accepted and change nothing. Combined modes (`ANSI`, `TRADITIONAL`) and unknown names throw. `withMode` sets the mode, as `SET sql_mode` does, rather than adding to the object's, and it keeps one object per set of parsing modes: `mysql.withMode([])` and `mysql.withMode(["STRICT_TRANS_TABLES"])` are `mysql` itself.

```ts
mysql.parse("SELECT count (*)"); // throws: Expected an expression but found "*"
mysql.withMode(["IGNORE_SPACE"]).parse("SELECT count (*)"); // the COUNT(*) aggregate

const ansi = mysql.withMode(["ANSI_QUOTES"]);
ansi.stringify(ansi.parse('select "col" from "t"'));
// SELECT `col` FROM `t`;
```

A tree is the same whatever the mode it was read under, and each object prints for its own mode. Names are always backticked, which every mode reads. Strings use doubled quotes, and backslashes are doubled unless the mode has NO_BACKSLASH_ESCAPES. Concatenation prints as `||` under PIPES_AS_CONCAT and as `CONCAT(…)` otherwise, so `mysql.stringify(pipes.parse("select 'a' || 'b'"))` gives `SELECT CONCAT('a', 'b');`. Text printed by an object parses back to the same tree under that object's mode.

### mysql client scripts

`mysql.parse` reads SQL as the server receives it: statements separated by `;`. `mysql.parseScript` reads a file as the `mysql` command-line client runs it, mysqldump output included. It splits the text as the client does (a port of the 8.4 client's own reader, held to both servers' clients), so it follows `DELIMITER`, ends a statement at `\g` or `\G`, and reads the client's other commands (`use`, `source`, `\c`, …). Each command is a `clientCommand` item, and each query the client would send is parsed as the server reads it, with spans in the script's coordinates.

```ts
mysql.parseScript(`DELIMITER ;;
CREATE TRIGGER t_bi BEFORE INSERT ON t FOR EACH ROW BEGIN
  SET NEW.a = 1;
END;;
DELIMITER ;
SELECT * FROM t\\G
`); // `\\G` in a template literal is the text \G
// clientCommand (delimiter ;;), createTrigger, clientCommand (delimiter ;), query, clientCommand (ego)
```

- A trigger with a `BEGIN … END` body needs `DELIMITER` in a script, as it does in the client. `mysql.parse` reads one without it.
- One mode set reads the whole script. A `SET sql_mode` inside it changes nothing: pick the mode with `withMode`.
- `stringifyScript` ends each statement with the current delimiter, or with `\g` or `\G` where a `go` or `ego` item follows it. A statement the delimiter would split is wrapped in `DELIMITER ;;` lines.

### Printing and formatting

`mysql.stringify` and `mysql.stringifyScript` take the options `postgres.stringify` does that apply to MySQL: `width` (default `Infinity`, one line per statement), `indent` and, for `stringify`, `semicolons`. The output is canonical: keyword case, quoting, spacing and spellings come from the tree, which keeps the spellings MySQL's digest keeps (`KEY` or `INDEX`, `AS`, …) and folds the ones MySQL's lexer reads as one (`SCHEMA` is `DATABASE`, `CHARSET` is `CHARACTER SET`).

```ts
mysql.stringify(mysql.parse("select o.id, o.total, c.name from orders o join customers c on c.id = o.customer_id where o.status in ('paid', 'shipped') order by o.total desc limit 10"), { width: 60 });
```

```sql
SELECT `o`.`id`, `o`.`total`, `c`.`name`
FROM
  `orders` `o`
    JOIN `customers` `c` ON `c`.`id` = `o`.`customer_id`
WHERE `o`.`status` IN ('paid', 'shipped')
ORDER BY `o`.`total` DESC
LIMIT 10;
```

`NotPrintableError` (the same class `@parser-kit/sql/postgres` exports) is thrown in two cases where a tree can't be printed for the target mode, rather than printing something that reads differently. Its message says the statement is "not yet printable" and its `kind` names the node:

- `kind: "rawBody"`: a trigger's body is kept as written until stored programs are supported, and its meaning depends on the mode it was read under, so it prints only for that mode.
- `kind: "check"`: a `CHECK … NOT ENFORCED` can't be printed under HIGH_NOT_PRECEDENCE, which reads it differently.

`mysql.format(text, options?)` reads a script as `parseScript` does, prints it as `stringifyScript` does and keeps its comments, placed at statement level as `postgres.format` places them (one inside a statement moves to just before it). **Versioned comments** (`/*!NNNNN … */`, whose content MySQL runs as SQL) are the one place it changes text beyond whitespace and comments:

- a wrapper around a whole statement is kept;
- wrappers around part of a statement are dropped when every version is a 5-digit one at most 80000, or has none: every server the dialect targets runs that content, so the plain statement means the same;
- otherwise the statement is left as written (mysqldump's `/*!80023 INVISIBLE */` columns, 6-digit versions, and a trigger with a marker inside its body).

```ts
mysql.format(`/*!40101 SET NAMES utf8mb4 */;
-- users
create table t (a int /*!80023 INVISIBLE */, b int) /*!50100 ENGINE=InnoDB */;
select /*!40001 SQL_NO_CACHE */ a from t; # done
`);
```

```sql
/*!40101 SET NAMES utf8mb4 */;
-- users
create table t (a int /*!80023 INVISIBLE */, b int) /*!50100 ENGINE=InnoDB */;
SELECT SQL_NO_CACHE `a` FROM `t`; # done
```

### Bundles that only parse (MySQL)

The printer and formatter add about 18 KB minified and gzipped to the parser's 55 KB. Code that only parses can import `@parser-kit/sql/mysql/parser`: the same `mysql` object without `stringify`, `stringifyScript` and `format` (a `MysqlParser`), whose `withMode` returns parse-only objects, with the same AST types. Nothing is built when either entry is imported: each mode set's grammar, lexers and printer are built on first use.

```ts
import { mysql, type Stmt } from "@parser-kit/sql/mysql/parser";
```

## Usage (SQLite dialect)

SQLite's object is `sqlite`, imported from `@parser-kit/sql/sqlite` (it is not on the package root). It reads SQLite 3.55, and also what 3.39 accepts: a statement parses when either version's grammar takes it. It has the same methods as `postgres`, plus `complete`:

| Method | Reads | Returns |
|---|---|---|
| `sqlite.parse(sql)` | SQL as SQLite reads it, statements separated by `;` | `Stmt[]`, or throws a `ParseError` |
| `sqlite.diagnose(sql)` | the same, recovering after each failed statement | `{ ast: Stmt[], errors: ParseError[] }` |
| `sqlite.parseScript(text)` | a sqlite3 CLI script, `.dump` output included | `ScriptItem[]` (`Stmt` or `DotCommand`), or throws a `ParseError` |
| `sqlite.diagnoseScript(text)` | the same, recovering after each failed statement and at each dot-command | `{ ast: ScriptItem[], errors: ParseError[] }` |
| `sqlite.complete(text)` | text | whether it ends a complete statement, as SQLite's `sqlite3_complete` says |
| `sqlite.lexer` / `sqlite.scriptLexer` | tokens, comments included; the script lexer adds `dotcommand` tokens and reads `#` lines as comments | a `Lexer<SqliteTokenType>` |
| `sqlite.stringify(node, options?)` | statements (a list or one) or an expression | SQL text |
| `sqlite.stringifyScript(items, options?)` | `parseScript`'s items | a sqlite3 CLI script |
| `sqlite.format(text, options?)` | a whole script | the script reformatted, every comment kept |

```ts
import { sqlite, type Stmt } from "@parser-kit/sql/sqlite";

const ast: Stmt[] = sqlite.parse('CREATE TABLE "User" (id INTEGER PRIMARY KEY AUTOINCREMENT, [email] TEXT NOT NULL UNIQUE) STRICT');
sqlite.parse("select 1a");
// Parse Error: unrecognized token: "1a" (1:7)
```

The node types (`Stmt`, `Query`, `Expr`, `ScriptItem`, `DotCommand`, …) are exported unqualified from `@parser-kit/sql/sqlite`, with `SqliteDialect`, `SqliteParser`, `SqliteTokenType`, `Diagnosis`, `NotPrintableError` and the printer's types (`StringifyOptions`, `StringifyScriptOptions`, `FormatOptions`, `StringifyInput`, `StringifyScriptInput`, and `SqliteScriptPrintOptions` and `SqliteFormatOptions`, the same types as `StringifyScriptOptions`). Their shapes are SQLite's own. Names are kept as written, with the quote they were written in (`"x"`, `` `x` `` or `[x]`, in a `quote` or `quotes` field) and their case: SQLite compares names case-insensitively, so the AST doesn't fold them. Comments are not in the AST. The methods don't use `this`, so they can be detached.

The parser reads what SQLite's grammar reads, including the checks SQLite makes while it parses (an unknown table option, `?0`, ORDER BY before UNION, the statements a trigger body refuses), with SQLite's messages. Like SQLite's own parser, it doesn't resolve names: SQL that SQLite refuses only after parsing (an unknown table or function, a row value misused) parses.

### Errors and recovery

`sqlite.diagnose` reports one error per failed statement, the first, as SQLite stops there, and goes on after the statement's end as `sqlite3_complete` finds it: the first `;` after the error, outside quotes and comments, or for CREATE TRIGGER the `;` after its `END`. The statements around it parse.

```ts
const { ast, errors } = sqlite.diagnose("select 1;\nselect from where;\ninsert into t values (1);");
ast.map((stmt) => stmt.kind); // ["select", "insert"]
errors[0].message; // 'Expected an expression but found "from" (2:7)'
```

`sqlite.complete(text)` is `sqlite3_complete`, which the sqlite3 CLI uses to decide when to run what it has read: a REPL or an editor can feed lines until it says yes. Empty text and a trigger without its `END;` are not complete.

### sqlite3 CLI scripts

`sqlite.parse` reads SQL as SQLite receives it. `sqlite.parseScript` reads a file as the `sqlite3` command-line shell runs it, `.dump` output included (its rules are a port of the 3.55 shell's line reader, held to the real CLI):

- A line that starts with `.` where a statement would start is a **dot-command** (`.mode csv`, `.headers on`): a `{ kind: "dotCommand", text, span }` item, one line, kept as written and never read further. Heredoc dot-commands (`.import <<EOF`) and `.if` blocks are read one line each, so their bodies parse as SQL.
- A line that starts with `#` there is a **comment**, as the CLI drops it. SQLite itself refuses `#`, so `sqlite.parse` and `sqlite.diagnose` report both kinds of line as errors.
- The CLI runs what it has read each time a line ends a complete statement. A statement that such a line end falls inside (it would reach SQLite in pieces) is refused with `a statement can't run over a sqlite3 CLI line`.
- `diagnoseScript` reports one error per failed statement, as `diagnose` does, and resumes at a dot-command too. The CLI instead skips the rest of what it read at once.

```ts
const items = sqlite.parseScript("PRAGMA foreign_keys=OFF;\nBEGIN TRANSACTION;\nCREATE TABLE t(a);\nINSERT INTO t VALUES(1);\nCOMMIT;\n.mode csv\n# dropped by the CLI\nselect * from t;\n");
items.map((item) => (item.kind === "dotCommand" ? item.text : item.kind));
// ["pragma", "begin", "createTable", "insert", "commit", ".mode csv", "select"]
```

### Printing and formatting (SQLite)

`sqlite.stringify` and `sqlite.stringifyScript` take `width` (default `Infinity`, one line per statement), `indent` and, for `stringify`, `semicolons`. Keywords print upper case, blobs as `X'…'`, and the tree's spellings and quotes are kept (`LIMIT 5, 10`, `[a]`, `1_000`, `$a::b(c)`). `stringifyScript` ends every statement with `;` and prints each dot-command as written.

```ts
sqlite.stringify(sqlite.parse("select [a], `b`, \"c\" from t where x=?1 limit 5, 10"));
// SELECT [a], `b`, "c" FROM t WHERE x = ?1 LIMIT 5, 10;
```

**Printing can rename result columns.** SQLite names an unaliased result column by its source text, so `select (a) + (b) from t` names its column `(a) + (b)`, and its printed form, `SELECT a + b FROM t;`, names it `a + b`. Give a column an alias when its name matters. Printed SQL is otherwise held to SQLite itself: the same bytecode for queries and DML, the same values for expressions and the same schema for DDL.

`sqlite.format(text, options?)` reads a script as `parseScript` does, prints it as `stringifyScript` does and keeps every comment, placed as `postgres.format` places them (one inside a statement moves to just before it); `#` lines and dot-commands stay where they were.

```ts
sqlite.format("-- users\ncreate table t (a int /* key */, b text);\n.mode csv\n# shell comment\nselect a from t; -- done\n");
```

```sql
-- users
/* key */
CREATE TABLE t (a int, b text);
.mode csv
# shell comment
SELECT a FROM t; -- done
```

`NotPrintableError` (the same class `@parser-kit/sql/postgres` exports) is thrown for a hand-built tree the printer can't write back as SQLite would read it: a `dotCommand` whose text isn't one line starting with `.`, a table with no columns, a name of more than its parts allow. Its `kind` describes what can't be printed.

### Bundles that only parse (SQLite)

The printer and formatter add about 11 KB minified and gzipped to the parser's 25 KB. Code that only parses can import `@parser-kit/sql/sqlite/parser`: the same `sqlite` object without `stringify`, `stringifyScript` and `format` (a `SqliteParser`), with the same AST types. Nothing is built when either entry is imported: the grammar, lexers and printer are built on first use.

```ts
import { sqlite, type Stmt } from "@parser-kit/sql/sqlite/parser";
```

## Usage (SQL Server dialect)

SQL Server's object is `sqlserver`, imported from `@parser-kit/sql/sqlserver` (it is not on the package root). It reads T-SQL as SQL Server 2022 reads it, and also what 2019 accepts: a statement parses when either server's parser takes it. It has the same methods as `postgres`, plus `withMode`:

| Method | Reads | Returns |
|---|---|---|
| `sqlserver.parse(sql)` | one batch as the server receives it; `;` between statements is optional | `Stmt[]`, or throws a `ParseError` |
| `sqlserver.diagnose(sql)` | the same, recovering at each `;` and at the next statement's first word | `{ ast: Stmt[], errors: ParseError[] }` |
| `sqlserver.parseScript(text)` | a sqlcmd or SSMS script: batches split at `GO` lines | `ScriptItem[]` (each a `Batch`: `{ kind: "batch", statements, go }`), or throws a `ParseError` |
| `sqlserver.diagnoseScript(text)` | the same, recovering in each batch as `diagnose` does | `{ ast: ScriptItem[], errors: ParseError[] }` |
| `sqlserver.withMode(modes)` | `["QUOTED_IDENTIFIER_OFF"]`, or `[]` for the default (ON) | the dialect for that setting |
| `sqlserver.lexer` / `sqlserver.scriptLexer` | tokens, comments included; the script lexer adds `go` tokens | a `Lexer<SqlServerTokenType>` |
| `sqlserver.stringify(node, options?)` | statements (a list or one) or an expression | T-SQL text |
| `sqlserver.stringifyScript(items, options?)` | `parseScript`'s batches | a script with its `GO` lines |
| `sqlserver.format(text, options?)` | a whole script | the script reformatted, every comment kept |

```ts
import { sqlserver, type Stmt } from "@parser-kit/sql/sqlserver";

const ast: Stmt[] = sqlserver.parse("SELECT TOP (10) o.Id FROM dbo.[Order] o WITH (NOLOCK) WHERE o.Total > $100 SELECT 2");
ast.map((stmt) => stmt.kind); // ["select", "select"]
sqlserver.parse("SELECT id FROM users WHERE");
// Parse Error: Expected an expression but found end of input (1:26)
```

The node types (`Stmt`, `Query`, `Expr`, `Batch`, `GoLine`, `ScriptItem`, …) are exported unqualified from `@parser-kit/sql/sqlserver`, with `SqlServerDialect`, `SqlServerParser`, `SqlServerTokenType`, `SqlServerMode`, `Diagnosis`, `NotPrintableError` and the printer's types (`StringifyOptions`, `StringifyScriptOptions`, `FormatOptions`, `StringifyInput`, `StringifyScriptInput`). Their shapes are SQL Server's own. **A `ScriptItem` is a batch**, not a statement as in the other dialects: `parseScript` returns `GO`-separated batches, each a list of statements. Names are kept as written, with their case (bracketed and quoted names lose their quotes in the tree); keywords are case-insensitive. Comments are not in the AST. The methods don't use `this`, so they can be detached.

**Statements need no `;`.** As the server reads a batch, a statement ends where the next statement's first word starts, so `SELECT 1 SELECT 2` is two statements; where T-SQL needs a `;` (after a MERGE, before a `WITH` or a `THROW`), the parser asks for it. The parser checks syntax, plus the checks the servers make while parsing (a view, procedure, function, trigger or schema first in its batch, a name's parts and length, the permissions a class takes), with messages of its own. Like `SET PARSEONLY ON`, it doesn't bind: what the server refuses only when compiling (an unknown table or column, a type mismatch) parses.

`sqlserver.diagnose` reports each failed statement's first error and goes on at the next `;` or the next statement's first word:

```ts
const { ast, errors } = sqlserver.diagnose("SELECT 1\nSELECT FROM WHERE\nINSERT INTO t VALUES (1)");
ast.map((stmt) => stmt.kind); // ["select", "insert"]
errors.length; // 1
```

### QUOTED_IDENTIFIER

The default object reads `"x"` as a name, as SQL Server does with `QUOTED_IDENTIFIER ON` (the setting SSMS and most drivers connect with). `sqlserver.withMode(["QUOTED_IDENTIFIER_OFF"])` reads it as a string. The objects are kept, one per setting, and `withMode` sets the setting rather than adding to it (`withMode([])` is the default object). A `SET QUOTED_IDENTIFIER ON | OFF` switches how the rest of its batch reads, and the batches after it, as the server does. The printer's output reads the same under both settings: names are bracketed where they need quoting and strings are written `'…'`.

```ts
const off = sqlserver.withMode(["QUOTED_IDENTIFIER_OFF"]);
off.stringify(off.parse('select "hello" from t')); // SELECT 'hello' FROM t;
sqlserver.stringify(sqlserver.parse('select "hello" from t')); // SELECT hello FROM t;
```

### sqlcmd and SSMS scripts

`sqlserver.parse` reads one batch, as the server receives it. `sqlserver.parseScript` reads a file as sqlcmd (and SSMS) runs it: split into batches at `GO` lines, which the server never sees. Its rules are sqlcmd 18's, held to the real client: `GO` alone on its line, in any case, with blanks, an optional count (`GO 3`) and a `--` comment; not inside a string, a bracketed name or a comment. Each batch is read as `parse` reads it. sqlcmd's `:` commands (`:setvar`, `:r`) and its `exit`, `quit`, `reset`, `ed` and `!!` lines are refused with an error. `diagnoseScript` reports each such line and reads on at the next line, as sqlcmd goes on after running it (so a `sqlpackage /Action:Script` file, which starts with `:setvar` lines, reads whole): `reset` also drops the pending batch's text, as sqlcmd does, and `exit`, `quit`, `:exit` and `:quit` end the script there, as they end sqlcmd's (the batch they stand in is dropped, as a bare `exit` drops it).

Schema import from SSMS's "Generate Scripts" output walks the batches:

```ts
import { sqlserver, type CreateTable } from "@parser-kit/sql/sqlserver";

const script = `SET ANSI_NULLS ON
GO
SET QUOTED_IDENTIFIER ON
GO
CREATE TABLE [dbo].[Customer](
	[Id] [int] IDENTITY(1,1) NOT NULL,
	[Name] [nvarchar](100) NOT NULL,
 CONSTRAINT [PK_Customer] PRIMARY KEY CLUSTERED ([Id] ASC)
) ON [PRIMARY]
GO
ALTER TABLE [dbo].[Customer] ADD CONSTRAINT [DF_Customer_Name] DEFAULT (N'') FOR [Name]
GO
`;
const batches = sqlserver.parseScript(script);
batches.map((batch) => batch.statements.map((stmt) => stmt.kind));
// [["setOnOff"], ["setOnOff"], ["createTable"], ["alterTable"]]
const tables = batches.flatMap((batch) => batch.statements).filter((s): s is CreateTable => s.kind === "createTable");
tables.map((table) => table.name.join(".")); // ["dbo.Customer"]
```

The repository's `test/fixtures/sqlserver/` holds longer scripts in this shape (two in SSMS's, one from `sqlpackage`), and every one parses, prints and parses back to the same tree.

### Printing and formatting (SQL Server)

`sqlserver.stringify` takes `width` (default `Infinity`, one line per statement), `indent` and `semicolons`. It ends every statement with `;` (`semicolons: "between"` leaves the last one off), which is valid at every T-SQL statement end and keeps two statements from reading as one; a MERGE always keeps its own. Keywords print upper case, names keep their case, and brackets stay only where a name needs them. A procedure, function or trigger body runs to its batch's end, so `stringify` refuses one with other statements in its list (`NotPrintableError`). A view or schema must be first in its list, as in a batch: the printer doesn't check it, and the server (and `parse`) refuse the text if it isn't. `stringifyScript` and `format` take `width` and `indent`, and every statement in a script ends in `;`.

```ts
sqlserver.stringify(sqlserver.parse("select [Id], [order], [a b] from [dbo].[Order]"));
// SELECT Id, [order], [a b] FROM dbo.[Order];
sqlserver.stringifyScript(sqlserver.parseScript("select 1\ngo 2\nselect 2"));
// SELECT 1;
// GO 2
// SELECT 2;
```

`sqlserver.format(text, options?)` reads a script as `parseScript` does, prints it as `stringifyScript` does and keeps every comment, placed as `postgres.format` places them; no comment crosses a `GO` line, and inside a procedure's or trigger's body a comment moves to just before its body statement.

```ts
sqlserver.format("-- users\ncreate table dbo.t (a int /* key */, b nvarchar(max))\ngo\nselect a from dbo.t -- done\ngo 2\n");
```

```sql
-- users
/* key */
CREATE TABLE dbo.t (a int, b nvarchar(MAX));
GO
SELECT a FROM dbo.t; -- done
GO 2
```

`NotPrintableError` (the same class `@parser-kit/sql/postgres` exports) is thrown for a hand-built tree the printer can't write back as SQL Server would read it. Its `kind` describes what can't be printed.

### Bundles that only parse (SQL Server)

The printer and formatter add about 17 KB minified and gzipped to the parser's 54 KB. Code that only parses can import `@parser-kit/sql/sqlserver/parser`: the same `sqlserver` object without `stringify`, `stringifyScript` and `format` (a `SqlServerParser`, whose `withMode` returns parse-only objects), with the same AST types. Nothing is built when either entry is imported: each setting's grammar and lexers, and the printer, are built on first use.

```ts
import { sqlserver, type Stmt } from "@parser-kit/sql/sqlserver/parser";
```

### Coming from node-sql-parser (SQL Server)

`astify(sql, { database: "TransactSQL" })` is `sqlserver.parse(sql)` (or `parseScript` for a script with `GO` lines), and `sqlify` is `sqlserver.stringify`; the AST is entirely different, so rewrite tree-walking code against these types.

## AST conventions

- **Spans.** Statements, expressions, column definitions, constraints, FROM items (table references, subqueries, joins, …) and CTE entries have a `span: { start, end }`, in every dialect. In PostgreSQL, other structural parts such as select items, `ORDER BY` items, locking clauses and assignments don't (MySQL's, SQLite's and SQL Server's select items do). Each end is a `{ row, col }`, with a 1-based `row` and a 0-based `col` (the `(1:26)` in error messages). A span starts and ends at real tokens, so a comment after a node is outside its span, and covers whole tokens: a string's or quoted name's span takes in its quotes and any prefix (`E'…'`, `N'…'`, `U&'…' UESCAPE '!'`, `$$…$$`), and a statement's starts at its first word (`CREATE`, not the `TABLE` after it; `WITH`, or the `(` of a parenthesised query), so slicing the source by a node's span gives that node's text. `stripSpans` from `@parser-kit/core` removes them recursively, and the unit tests compare span-stripped trees.
- **Where names were written.** Table references' names and aliases, DML targets, CTE names and INSERT column list entries are located too, so a tool can underline `u` in `FROM users u`. Where the located field is an object, it carries its own `span`: an alias in MySQL, SQLite and SQL Server (`ref.alias.span`, a select item's alias too in MySQL and SQLite), and SQLite's names (`ref.name.span`, `insert.table.span`, `insert.columns[i].span`, `cte.name.span`). Where the field is a string, its position is a **sub-span**: a member of the owning node's `span` named after the field, so `node.span.<field>` is where `node.<field>` was written (`node.span.<field>[i]` for a list). A sub-span is the name's own tokens, quotes included (`sales."Users"`, not `ONLY` or `*`); an alias's is its token, without `AS`. Sub-spans are optional in the types (a hand-built tree needs none) and set by the parser:

  | Dialect | Node | Sub-spans |
  |---|---|---|
  | PostgreSQL | `FromItem` (every kind) | `span.alias` (when aliased); a `table` also `span.name` |
  | PostgreSQL | `Cte` | `span.name` |
  | PostgreSQL | `Insert` | `span.table`, `span.alias`, `span.columns[i]` (the names, without `[1]` or `.f`) |
  | PostgreSQL | `Update`, `Delete` | `span.table`, `span.alias` |
  | MySQL | `TableRef` `table`, a CTE, `DeleteTarget` | `span.name` (a `DeleteTarget`'s without `.*`) |
  | MySQL | `Insert` | `span.table`, `span.columns[i]` |
  | MySQL | `DeleteSingle` | `span.table` |
  | SQL Server | `TableRef` `table` (DML targets too), `Cte` | `span.name` |
  | SQL Server | `Insert` | `span.columns[i]` |

  So those nodes' `span` can hold members beside `start` and `end`: a test that compares such a span with `toEqual({ start, end })`, or code that serializes or spreads it, sees them. `stripSpans` removes them with the span.
- **Absent fields.** The fields of the original node shapes are always present, with `null` (or `false`) when the clause isn't written: `alias: null`, `where: null`, `ifExists: false`. Fields added since are optional, and they are **left out** when the clause is absent, never `null`. A flag typed `?: true` (`natural?: true` on a join, `withTies?: true` beside `limit`, `only?: true` on a target, `notValid?: true` on a constraint, `variadic?: true` on a call) is either `true` or missing. A `?: boolean` field is present only when the clause is written, and is `false` when its negative spelling is (`NOT MATERIALIZED`, `NOT DEFERRABLE`, `NO INDENT`, `ASYMMETRIC`). Test such a field with `in` or `=== true`/`=== false`, not by comparing to `null`.
- **Names.** A dotted name is a `string[]` with one element per part, folded to lower case unless quoted: `pg_catalog.int4` gives `["pg_catalog", "int4"]` and `"MySchema".f` gives `["MySchema", "f"]`. A quoted part that holds a dot stays one element, so `"a.b"(1)` (one function named `a.b`) gives `name: ["a.b"]` while `a.b(1)` (function `b` in schema `a`) gives `["a", "b"]`. This holds for every name: tables, columns (`{ kind: "name", parts }`), calls, type names (`ColType.name`, including a cast's and a typed literal's type), `RANGE` type option values, and configuration parameters in `SET`, `SHOW`, `RESET`, a routine's `SET` and `RESET`, `ALTER ROLE` / `ALTER DATABASE … SET | RESET`, and `ALTER SYSTEM`. A multi-word keyword spelling is a single element: `x::double precision` gives `["double precision"]`, `timestamp(3) with time zone` gives `name: ["timestamp with time zone"], args: [3]`, and `SHOW TIME ZONE` gives `name: ["time zone"]`. A quoted type name that spells one of these (`x::"double precision"`) carries `quoted: true`, as `"char"` and `"int"` do, and as `"varchar"`, `"numeric"`, `"time"`, `"timestamp"`, `"interval"` and `"json"` do (bare, each is pg_catalog's; quoted, it is looked up on the search path).
- **Parentheses PostgreSQL reads differently.** Like quoting, parentheses are recorded only where they change the reading, as `parens: true`: on a set-operation operand with its own `WITH` (see "Where a WITH lands"); on an index or `EXCLUDE` element written wholly in parentheses around a one-part name or a `COLLATE` (`(x)`, `(c COLLATE "C")`, an expression element, where `x` is the column and `c COLLATE "C"` the column with its own collation); and on `CREATE STATISTICS`, as `parens`, one `true` or `null` per `on` item, for a parenthesised one-part name.
- **Quoted spellings PostgreSQL reads differently.** Quoting is recorded only where the quoted word means something other than the bare one, so every other tree is unchanged.
  - A role field (`grantees`, `owner`, `authorization`, `grantedBy`, the role lists of DROP OWNED, REASSIGN OWNED (and its `newRole`), policies, role options and ALTER DEFAULT PRIVILEGES, the `ownedBy` of ALTER … ALL IN TABLESPACE, ALTER ROLE's `name`, ALTER GROUP's `name` and `users`, a user mapping's `user`) is a `RoleName`: a string, or `{ name, quoted: true }` for a role written `"current_user"`, `"current_role"` or `"session_user"`, which PostgreSQL reads as a role of that name rather than the pseudo-role. The bare keyword stays the string `"current_user"`. RENAME's role is always a string. The object form's type is exported as `QuotedRole`.
  - `DROP ROLE` / `USER` / `GROUP` carry `quoted`, one `true` or `null` per name, when some name is a quoted pseudo-role word (`DROP ROLE "current_user", CURRENT_USER` gives `names: [["current_user"], ["current_user"]]`, `quoted: [true, null]`); an unmarked pseudo-role word is the pseudo-role.
  - `DROP TYPE` / `DROP DOMAIN` carry `quoted`, one `true` or `null` per name, when some name is a quoted keyword type (`DROP TYPE "int", int` gives `quoted: [true, null]`). An `ObjectRef` naming a TYPE or DOMAIN (COMMENT ON, SECURITY LABEL, ALTER EXTENSION ADD / DROP) carries `quoted: true` the same way. A TYPE or DOMAIN written as a full type spelling no dotted name can hold (`int[]`, `double precision`, `setof int`) is a `ColType`: an `ObjectRef`'s `type`, with no `name`, and in DROP an entry of `types`, one per name and `null` for a plain one, whose `names` entry is `[]` and `quoted` entry `null`. A plain name is always `name`.
  - `generic: true` on `SET`, `SHOW`, `RESET`, a routine's `SET` and `RESET`, `ALTER ROLE` / `ALTER DATABASE … SET | RESET` and `ALTER SYSTEM` marks a special form's name written as an ordinary parameter: `SET "time zone" = 'UTC'`, `SET schema = 'x'`, `RESET "all"`, `SHOW "time zone"`. PostgreSQL reads each as a parameter of that literal name (which doesn't exist), not as the form. `SHOW "all"` and `SET role = …` read as the form, and carry nothing.
  - `quoted: true` on a one-part name node marks a quoted `"system_user"`, `"current_catalog"` or `"current_schema"` (a column; bare, PostgreSQL's function, which an expression reads as a `sqlValueFunction` node; an unmarked hand-built `name` of them there prints bare and reads back as the function, and in a `SET` value is the word), and on a one-part call a quoted `"rollup"` or `"cube"` (a user function; bare inside `GROUPING SETS`, the construct). These two are set wherever the spelling stands.
- **The generic ALTER.** `alterObject.action` is an `AlterObjectAction`: RENAME / OWNER / SET SCHEMA / DEPENDS ON EXTENSION, or a long-tail kind's own (`enable`, `disable`, `setStatistics`, `refreshVersion`, `setDefinition`, `addItems`, `dropItems`, the MAPPING forms, `definition`). `ifExists` is ALTER POLICY's and ALTER STATISTICS'.
- **Rules and transforms.** A `createRule`'s `actions` is `[]` for `DO NOTHING`; each action is a query, `insert`, `update`, `delete` or `notify` node. `DROP TRANSFORM` is a `drop` with `names: []` and the transform's `type` and `language`, the pair a TRANSFORM `ObjectRef` holds.
- **Action lists.** `alterTable`, `alterIndex`, `alterView`, `alterType` and `alterSequence` hold `actions`, never empty; an action that is a PostgreSQL statement of its own (a RENAME, SET SCHEMA, ATTACH PARTITION, DEPENDS ON EXTENSION, a sequence-options run, ALTER TYPE's ADD VALUE or SET (…)) stands alone there. ALTER TABLE's `addConstraint.constraint` is a `TableConstraint` or, for `UNIQUE | PRIMARY KEY USING INDEX i`, an `IndexConstraint`, which CREATE TABLE's `items` can't hold.
- **Option lists.** An option entry is `{ namespace?, name, value }`. Each list takes what PostgreSQL's list of that kind takes: a `namespace` only in storage parameters (`WITH (toast.x = 1)`, `SET (…)`, `RESET (…)`), a value after `=` in storage parameters and in publication, subscription and constraint `WITH (…)` lists, and a value without `=` in `COPY` and utility options (`EXPLAIN (format json)`). A `star` value is `= *` in the first kinds, or a bare `*` in `COPY`; an `optionList` value (`force_null (a, 'b')`) is `COPY`'s alone, of words and strings. A `CREATE` / `ALTER DATABASE` option keeps every form.
- **Implicit values.** A value PostgreSQL supplies for a left-out clause part is a node marked `implicit: true`, so it can be told from a written one. The only one is the count of 1 in a count-less `FETCH FIRST ROW ONLY` / `FETCH NEXT ROWS WITH TIES`: `{ kind: "number", value: 1, implicit: true }`. PostgreSQL gives that constant no location, so its span is the `ROW` / `ROWS` word, the real token standing where the count would be written. A written count, `FETCH FIRST 1 ROW ONLY` included, has no `implicit` key.
- **Numbers.** A number is `{ kind: "number", value: number }`. It also gets a `raw?: string` holding the literal's text (`_` separators dropped, and the sign included where the grammar folds one in) when `value` alone loses something PostgreSQL reads from that text:
  - **Type and scale.** Every decimal literal except the plain digits `String(value)` gives back has `raw`. That covers every literal with a `.` or an exponent, which PostgreSQL types `numeric` rather than `integer` (`1/2` is `0` but `1.0/2` is `0.5`) and whose scale it keeps (`1.50`). So `1.0` gives `{ value: 1, raw: "1.0" }`, `5.` gives `{ value: 5, raw: "5." }`, `1e2` gives `{ value: 100, raw: "1e2" }`. Any other spelling `String(value)` doesn't give back keeps its text too, though PostgreSQL types it `integer`: `007` gives `{ value: 7, raw: "007" }`.
  - **Precision.** A value whose magnitude is 2^53 or more (`9007199254740993`, `1e16`, `0xFFFFFFFFFFFFFFFF`), where a double may not hold every digit, has `raw`, as does one that overflows to ±Infinity (`1e400`, which JSON would write as `null`).

  A plain decimal integer or a `0x` / `0o` / `0b` integer, either below 2^53 (`42`, `1_000`, `0x1F`), has no `raw`. `value` keeps double precision only: `0.1000000000000000055511151231257827` rounds, and `1e-400` reads as `0` (both keep their text in `raw`).
- **Comments** are dropped from the token stream the grammar sees. `postgres.lexer` and `postgres.scriptLexer` still emit `comment` tokens, for highlighters and formatters that tokenize directly.
- **Strings** are decoded. `E'\x41'`, `U&'\0041'` and `'A'` all give `{ kind: "string", value: "A" }`, and `'foo'` + newline + `'bar'` gives `"foobar"`. `N'…'` is a `typedLiteral` of type `bpchar`, as PostgreSQL reads it.
- **Script items.** `postgres.parseScript` returns `ScriptItem[]` (`Stmt | PsqlMeta`) in source order:
  - A meta-command line is `{ kind: "psqlMeta", command, args }`. `command` is the name without its backslash, up to whitespace or another backslash, as psql reads it (`connect`, `restrict`, `.`, `dt+`). `args` is the rest of the line, trimmed and unparsed. psql's own argument syntax (quoting, `:var`, backticks) is not modelled.
  - A `\copy … from stdin` (or `from stdout`) line whose rows follow it gets `data?: string` too, as a COPY's. The meta-command's span stays its line's own. A line takes rows as psql's `\copy` reads it: an optional `binary`, a table with at most one `.` part, an optional column list, then `from stdin` or `from stdout` unquoted, in any case. `\copy (query) …` takes none, since the server rejects `COPY (query) FROM`.
  - A `COPY … FROM STDIN` whose rows follow it gets `data?: string`: the lines up to the `\.` terminator, verbatim and undecoded, newlines included and the terminator excluded. The copy node's span stays the statement's own. `postgres.parse` never sets `data`.
- **Lists still open at end of input fail.** Because the last `;` is optional, the grammar turns on core's `strictDelimited` option. A `(…)` list that reaches end of input fails with `Expected ")" but found end of input` instead of closing there, so `INSERT INTO t VALUES (1` is an error, not a complete statement.
- **Where a WITH lands.** A `WITH` written over a set operation whose first arm has its own `WITH` goes on the `setOp` node. Every other `WITH` goes on the leftmost `SELECT` (or `VALUES` / `TABLE`) arm, as before. A set-operation operand written in parentheses with its own `WITH` (`(WITH a … SELECT …) UNION …`, on either side) carries `parens: true`: its `WITH`, on its leftmost leaf, is scoped to that operand, not to the whole query.
- **Set-operation tails.** An `ORDER BY` / `LIMIT` / `OFFSET` / locking tail written after a set operation or a parenthesised query applies to the whole query. On a set operation it sits on the `setOp` node as optional fields, and the arms carry no tail.

## Repository layout

The package lives at [`packages/sql`](https://github.com/DemonHa/parser-kit/tree/main/packages/sql) in the parser-kit repo. Only `src/` and its build output are published. The tests, corpora, fixtures and benchmarks stay in the repo.

| File | What it is |
|---|---|
| `src/postgres/lexer.ts` | Tokens: identifier folding (ASCII only, non-ASCII letters allowed), quoted and `U&"…"` identifiers, `'…'` / `E'…'` / `$tag$…$tag$` / `B'…'` / `X'…'` / `U&'…'` / `N'…'` strings with every escape PostgreSQL decodes, PostgreSQL numbers (`1e5`, `.5`, `5.`, `0xff`, `0o17`, `0b101`, `1_000`, with PostgreSQL 15+'s rejection of `123abc`), `$1` parameters, comments, and the operator reader. `sqlLexer` (public as `postgres.lexer`) emits `comment` tokens. The internal `sqlParseLexer`, which the grammar uses, drops them. `sqlScriptLexer` (public as `postgres.scriptLexer`) adds psql meta-command lines; the internal `sqlScriptParseLexer` wraps it and also reads COPY data blocks |
| `src/postgres/grammar.ts` | The grammar: the AST types, the reserved-word set, the expression Pratt table, one rule per statement, and the two root grammars (SQL and psql scripts) |
| `src/postgres/ast.ts` | The public AST types: an explicit, type-only list of `grammar.ts`'s exported types |
| `src/postgres/parser.ts` | The parse-only `postgres` object and its public types: the `@parser-kit/sql/postgres/parser` entry |
| `src/postgres/index.ts` | The `postgres` dialect object, the parse-only one plus the printer, and its public types: the `@parser-kit/sql/postgres` entry |
| `src/dialect.ts` | Types every dialect shares (`Diagnosis`) |
| `src/index.ts` | The package root, `@parser-kit/sql`: the `postgres` object, with its AST types as the `Postgres` namespace. Other dialects are on their subpaths only |
| `src/mysql/` | The MySQL dialect: the lexer, one rule file per statement family (`grammar.ts`, `select.ts`, `tables.ts`, `dml.ts`, `session.ts`, `ddl.ts`, `accounts.ts`), the client-script splitter and reader (`split.ts`, `script.ts`), the sql_mode names (`modes.ts`) and the printer and formatter (`print/`) |
| `src/mysql/ast.ts`, `parser.ts`, `index.ts` | The public AST types (an explicit list), the parse-only `mysql` object (`@parser-kit/sql/mysql/parser`) and the full one (`@parser-kit/sql/mysql`); `dialect.ts` builds the parse-only objects, one per mode set, lazily |
| `src/sqlite/` | The SQLite dialect: the lexer, one rule file per statement family (`grammar.ts`, `tables.ts`, `select.ts`, `dml.ts`, `session.ts`), the sqlite3 CLI script reader and `sqlite3_complete` (`script.ts`), the keyword lists generated from the engines (`engine-lists.ts`) and the printer and formatter (`print/`) |
| `src/sqlite/ast.ts`, `parser.ts`, `index.ts` | The public AST types (an explicit list), the parse-only `sqlite` object (`@parser-kit/sql/sqlite/parser`) and the full one (`@parser-kit/sql/sqlite`) |
| `src/sqlserver/` | The SQL Server dialect: the lexer, one rule file per statement family (`grammar.ts`, `tables.ts`, `select.ts`, `dml.ts`, `objects.ts`, `permissions.ts`, `modules.ts`, `procedural.ts`), the sqlcmd `GO` splitter and batch stream (`script.ts`), QUOTED_IDENTIFIER (`modes.ts`), the reserved words generated from the servers (`server-lists.ts`) and the printer and formatter (`print/`) |
| `src/sqlserver/ast.ts`, `parser.ts`, `index.ts` | The public AST types (an explicit list), the parse-only `sqlserver` object (`@parser-kit/sql/sqlserver/parser`) and the full one (`@parser-kit/sql/sqlserver`); `dialect.ts` builds the parse-only objects, one per QUOTED_IDENTIFIER setting, lazily |
| `src/shared/` | Dialect-neutral pieces the dialects build on: comment collection, grammar helpers, the printer's family registry and `NotPrintableError` |
| `src/postgres/print/` | The printer, AST back to SQL, one module per statement family, and the formatter (`format.ts`). Public only through `postgres.stringify`, `postgres.stringifyScript` and `postgres.format` |
| `test/postgres.test.ts` | Unit tests, one `describe` per feature |
| `test/entry.test.ts` | Pins the nine entries' exports (the root, `/postgres`, `/postgres/parser`, `/mysql`, `/mysql/parser`, `/sqlite`, `/sqlite/parser`, `/sqlserver`, `/sqlserver/parser`) and the `postgres`, `mysql`, `sqlite` and `sqlserver` objects' shapes |
| `test/psql-split.ts` | A test helper that splits a dump file into statements the way psql does |
| `test/corpus.ts` | The statements the benchmark measures and the parity golden pins |
| `test/harness/` + `test/harness.test.ts` + `test/postgres-adapter.ts` | The test runners every dialect uses (round trips, `format`'s check, property runs, parity, coverage), each taking a dialect adapter and returning its result (failures, a golden's text, or a coverage report); PostgreSQL's adapter; and a test that breaks one behaviour per runner to prove it reports it |
| `test/spans.test.ts` + `test/harness/spans.ts` | Spans as source slices: each quoted token's and CREATE statement's span, statements that start with `WITH` or `(` in every dialect, and the property that every node spans whole tokens and that every sub-span does too, inside its node and naming one of its fields, over every dialect's corpora (PostgreSQL's expressions also re-parse from their sliced text) |
| `test/reference-spans.test.ts` | Where names were written, per dialect: table references' names and aliases, DML targets, CTE names and INSERT column lists, each span's exact position and text |
| `test/parity.test.ts` + `test/parity.*.golden.json` | Byte-exact AST (spans included) and `diagnose()` output for the corpus plus the lists in `test/parity-corpus.ts` (runner in `test/harness/`) |
| `test/stringify.test.ts` + `test/stringify-cases/` + `test/stringify.*.golden.sql` + `test/stringify-options.ts` | The printer's round trips over the corpus, the parity lists, the accepted coverage-battery rows, the pg_dump statements that parse and each statement family's own cases, at every option set in `stringify-options.ts` (PostgreSQL's options; the widths come from `test/harness/`), and its width-80 output per family (`STRINGIFY_REPORT=1` prints the statements not yet printable) |
| `test/stringify-api.test.ts` | The round trip through `postgres.stringify` and `postgres.stringifyScript`, whole pg_dump files included, and the script printer's framing |
| `test/format.test.ts` + `test/format-cases.ts` | `postgres.format` over the corpora, the pg_dump files and comment-heavy scripts: same items back, every comment kept, idempotent. `format-cases.ts` binds that check (`tree`, `problem`, from `test/harness/`) to PostgreSQL, holds `LAYOUTS`, and re-exports the `PLAIN` token set (defined in `test/postgres-adapter.ts`), for the other suites |
| `test/property.test.ts` + `test/arbitraries.ts` | Property-based round trips (fast-check) over random expressions, statements and scripts with comments: `stringify` gives back the same tree and the same text at every option set, and `format` keeps its guarantees. Seeded and capped for CI; `PROPERTY_RUNS` (with no timeout) and `PROPERTY_SEED` explore further |
| `test/libpg-query.differential.test.ts` | The differential test against PostgreSQL 17's own parser (libpg_query): over the corpus, `postgres.parse` accepts what PostgreSQL accepts, and PostgreSQL parses every printable statement's output, and `format`'s, to the same tree as its source. Deliberate differences are listed in the file with their reasons (`LIBPG_QUERY_REPORT=1` prints the counts). It also pins the README's "Not yet supported" and "Accepted, but PostgreSQL rejects" lists through `test/readme-examples.ts` |
| `test/readme-examples.ts` | One example statement for each parse-time item of those two README lists |
| `test/sources.ts` | Source lists several test files share: each statement family's cases, the pg_dump files and their statements |
| `test/pg-coverage.ts` + `test/pg-coverage.test.ts` | The PostgreSQL coverage battery: 610 statements with the bucket each one lands in (runner in `test/harness/`) |
| `test/pg-dump-corpus.ts` + `test/pg-dump-corpus.test.ts` | The pg_dump corpus: whether each statement of the dumps in `test/fixtures/pg-dump/` parses, and whether each file parses whole through `postgres.parseScript` |
| `bench/postgres.bench.ts` | Throughput over the corpus, per category |
| `bench/postgres.large.bench.ts` | Throughput on 64 KB / 256 KB / 1 MB multi-statement files, and on the pagila schema dump |
| `bench/postgres.workloads.bench.ts` | Throughput on real-world workloads |
| `bench/stringify.bench.ts` | Printing speed against node-sql-parser's `sqlify` |
| `bench/mysql.bench.ts` | MySQL parsing and printing against node-sql-parser's MySQL mode |
| `bench/sqlite.bench.ts` | SQLite parsing and printing against node-sql-parser's Sqlite mode, and `parseScript` of the `.dump` fixtures |
| `bench/sqlserver.bench.ts` | SQL Server parsing and printing against node-sql-parser's TransactSQL mode, and `parseScript` of the SSMS and sqlpackage fixtures |

## PostgreSQL coverage

### What's supported

The target is PostgreSQL 17's `gram.y`. The lists below are grouped the way the coverage battery is.

**Queries**

- `SELECT` with `DISTINCT [ON]`, the empty select list (`SELECT;`, `SELECT FROM t`), `SELECT INTO`, `TABLE name`, standalone `VALUES`.
- Every join type. `NATURAL` is recorded. Also `USING (…) [AS alias]`, `LATERAL`, and parenthesised and right-nested joins (`a JOIN b JOIN c ON p ON q`).
- Subqueries and derived tables, including `(VALUES …)`, `(TABLE …)` and parenthesised set operations as expression subqueries.
- `ONLY` and the inheritance `*`, alias column lists, column definition lists for record-returning functions (`f() AS x(a int)`), `TABLESAMPLE … REPEATABLE`, `ROWS FROM (…)` and `WITH ORDINALITY`.
- `GROUP BY [DISTINCT | ALL]` with `ROLLUP` / `CUBE` / `GROUPING SETS` and `()`, and `ROLLUP` / `CUBE` / `GROUPING SETS` nested in `GROUPING SETS` (`sets` items are then elements, not `Expr[]` groupings), `HAVING`, `WINDOW`, `ORDER BY … USING op` (or `USING OPERATOR(schema.op)`) and `NULLS FIRST | LAST`.
- `LIMIT` / `OFFSET` / `FETCH {FIRST | NEXT} … {ROWS ONLY | WITH TIES}`, with `withTies` recorded. A count-less `FETCH FIRST ROW ONLY` gets the count of 1 PostgreSQL reads, marked `implicit` (see [AST conventions](#ast-conventions)).
- Every locking clause (`FOR [NO KEY] UPDATE`, `FOR [KEY] SHARE`, `OF`, `NOWAIT`, `SKIP LOCKED`, `FOR READ ONLY`), before or after the limit.
- `UNION` / `INTERSECT` / `EXCEPT [ALL | DISTINCT]` with PostgreSQL's precedence (`INTERSECT` binds tighter).
- CTEs can be `RECURSIVE`, `[NOT] MATERIALIZED`, use `SEARCH` and `CYCLE`, and be data-modifying. A `WITH` may lead any DML statement.

**Expressions**

- PostgreSQL's operator precedence table, unary minus and `AT TIME ZONE` / `COLLATE` included (`-2 ^ 2` is `(-2) ^ 2`).
- Any operator, not just a fixed table (`&&`, `<->`, `-|-`, `~~`, `^@`, `^-`, …). Also prefix operators (`|/`, `||/`, `@`, `~`, …) and `OPERATOR(schema.op)`.
- `LIKE` / `ILIKE` / `SIMILAR TO` with `ESCAPE`, regex operators, `ANY` / `SOME` / `ALL` after any operator (`LIKE ANY (…)`, `x ~ ALL (…)`), `IN`, `EXISTS`, `BETWEEN [SYMMETRIC]`, `OVERLAPS`.
- `IS [NOT] DISTINCT FROM`, `IS [NOT] NULL / TRUE / FALSE / UNKNOWN`, postfix `ISNULL` / `NOTNULL`, `IS [NOT] [NFC | NFD | NFKC | NFKD] NORMALIZED`, `IS [NOT] DOCUMENT`, `IS JSON [VALUE | OBJECT | ARRAY | SCALAR] [WITH | WITHOUT UNIQUE [KEYS]]`.
- `AT TIME ZONE`, PostgreSQL 17's `AT LOCAL`, `COLLATE`.
- JSON and jsonpath operators (`->`, `->>`, `#>`, `#>>`, `@>`, `<@`, `?`, `?|`, `?&`, `@?`, `@@`, `#-`).
- `::` casts and `CAST`, `CASE`, `ROW(…)` and implicit rows, `ARRAY[…]` (nested `ARRAY[[…], […]]` included), `ARRAY(subquery)`, subscripts and slices, field selection (`(row).field`, `(f()).*`, `$1.f`).
- Special-syntax functions: `EXTRACT`, `POSITION`, `SUBSTRING … FROM … FOR` and `SUBSTRING … SIMILAR … ESCAPE`, `TRIM`, `OVERLAY`, `NORMALIZE(x, NFC)`, `COLLATION FOR (x)`. Also the niladic `CURRENT_DATE` / `CURRENT_TIMESTAMP(p)` / `LOCALTIME` / `CURRENT_USER` family, with `CURRENT_SCHEMA` / `CURRENT_CATALOG` / `SYSTEM_USER` (a `sqlValueFunction` node).
- Call arguments: `=>` and `:=` named arguments, `VARIADIC`. Aggregate modifiers: `DISTINCT`, `ALL`, `ORDER BY` inside the call, `FILTER (WHERE …)`, `WITHIN GROUP`. `OVER` with `ROWS` / `RANGE` / `GROUPS` frames and `EXCLUDE`.

**Types and lexical**

- Multi-word types (`double precision`, `character varying(n)`, `timestamp(p) with time zone`, `bit varying`, `nchar varying(n)`, `interval day to second(p)`), array types including the `int ARRAY` / `int ARRAY[n]` spelling, schema-qualified and quoted types, `SETOF`.
- Typed literals for any type name: `DATE '…'`, `jsonb '{}'`, `timestamptz '…'`, `int4 '42'`, `s.t '…'`, `INTERVAL '…' HOUR TO MINUTE`, `INTERVAL(3) '…'`, `INTERVAL '…' SECOND(3)`.
- Strings: `E'…'` with every PostgreSQL escape, dollar quotes, bit / hex / `U&'…'` strings with `UESCAPE`, `N'…'`, and string constants continued across a line break. `U&"…"` identifiers. Non-ASCII unquoted identifiers.
- Numbers: decimal, hex, octal and binary integers, `_` separators, trailing-dot and exponent forms. Exact text is kept for values a double can't hold (see [AST conventions](#ast-conventions)).

**DML**

- `INSERT` with `DEFAULT VALUES`, `DEFAULT` row items (`(DEFAULT)` too), `OVERRIDING`, a target alias, subscript and field targets (`INSERT INTO t (a[1], b.f)`, a reserved word as a field: `b.select`), `VALUES` rows followed by a set operation or a query tail (`VALUES (1) UNION SELECT 2`, a `select` source), and `RETURNING`.
- `ON CONFLICT` with column, expression, `COLLATE` and operator-class targets (with options, `ops (k = v)`) and a partial-index `WHERE`, or `ON CONSTRAINT`, then `DO NOTHING` / `DO UPDATE … WHERE`.
- `UPDATE … FROM` with multi-column `(a, b) = (…)` / `= (SELECT …)` assignments, subscript and field targets (`SET a[1] = …`, `SET c.f = …`, a reserved word as a field: `SET c.from = …`), and `SET col = DEFAULT` or `(DEFAULT)` (also in `ON CONFLICT DO UPDATE` and `MERGE … UPDATE SET`).
- `DELETE … USING`. `UPDATE` / `DELETE` with `WHERE CURRENT OF cursor`. `UPDATE`, `DELETE` and `TRUNCATE` take `ONLY` / `name *` targets.
- `MERGE` with every `WHEN [NOT] MATCHED [BY SOURCE | TARGET]` form, plus `RETURNING`.
- `COPY` to and from a file, `STDIN` / `STDOUT` or a `PROGRAM`, with a parenthesised option list, the pre-9.0 bare-word options (`CSV HEADER`, `DELIMITER ','`, `BINARY`, `FORCE QUOTE *`, …), and `WHERE`.
- `TRUNCATE` with `RESTART | CONTINUE IDENTITY` and `CASCADE | RESTRICT`.

**Transactions and session**

- `BEGIN` / `START TRANSACTION` with isolation modes, `COMMIT` / `ROLLBACK` / `END` / `ABORT` with `AND [NO] CHAIN`, savepoints, two-phase commit (`PREPARE TRANSACTION`, `COMMIT PREPARED`, `ROLLBACK PREPARED`).
- `SET` / `SHOW` / `RESET`, including `SET TRANSACTION`, `SET SESSION CHARACTERISTICS`, `SET CONSTRAINTS`, `SET [LOCAL] TIME ZONE`, `SET SESSION AUTHORIZATION`, `SET … FROM CURRENT`, `SET TIME ZONE INTERVAL(p) '…'` and the multi-word `SHOW` / `RESET` targets. `ALTER SYSTEM SET | RESET` of a parameter. Each `SET` value is a simple token, as in PostgreSQL (`on`, a word, a string or a number), not an expression. A comma list (`SET search_path = a, b`) works.
- `PREPARE` / `EXECUTE` / `DEALLOCATE`, cursors (`DECLARE` / `FETCH` / `MOVE` / `CLOSE`), `LISTEN` / `NOTIFY` / `UNLISTEN`, `DISCARD`, `LOAD`, `LOCK`, `CALL`, `DO`.

**Utility and maintenance**

- `EXPLAIN` (option list and legacy forms), `ANALYZE`, `VACUUM`, `CLUSTER` and `REINDEX` (all PostgreSQL 17 forms), `CHECKPOINT`, `REFRESH MATERIALIZED VIEW`.

**Tables and indexes**

- **`CREATE TABLE`:**
  - column and table constraints, named column constraints included;
  - `NOT VALID`, `NO INHERIT`, and `DEFERRABLE` / `INITIALLY`;
  - PK / `UNIQUE` with `INCLUDE`, `WITH` and `USING INDEX TABLESPACE`, and `UNIQUE NULLS [NOT] DISTINCT`;
  - foreign-key actions (including `ON DELETE SET NULL (cols)`) and `MATCH`, and `EXCLUDE`, its elements taking an operator class with options, `ASC` / `DESC`, `NULLS` and `WITH OPERATOR(schema.op)`;
  - `DEFAULT` as PostgreSQL's restricted expression, so `DEFAULT nextval('s') NOT NULL` works;
  - identity columns and stored generated columns (PostgreSQL 18's `VIRTUAL` is accepted too; see [below](#accepted-but-postgresql-rejects));
  - column `COLLATE`, `STORAGE` and `COMPRESSION`;
  - `LIKE … INCLUDING`, `INHERITS`, typed tables (`OF type`);
  - range / list / hash partitioning and `PARTITION OF … FOR VALUES`;
  - `USING method`, `WITH (…)`, `WITHOUT OIDS`, `TABLESPACE`, `ON COMMIT`, `TEMP` / `UNLOGGED`;
  - `AS SELECT` / `AS TABLE` / `AS EXECUTE … WITH [NO] DATA`.
- **`ALTER TABLE [IF EXISTS] [ONLY] name [*]`**, with action lists that:
  - add and drop columns (`DROP COLUMN IF EXISTS … CASCADE`) and constraints (`ADD CONSTRAINT … NOT VALID`, `VALIDATE`, `ALTER CONSTRAINT`), including an existing index made one (`ADD [CONSTRAINT c] UNIQUE | PRIMARY KEY USING INDEX i`, on `ALTER FOREIGN TABLE` too; `CREATE TABLE` takes no such form, as in PostgreSQL);
  - change a column's type (`TYPE … COLLATE … USING`), default and not-null, and drop an expression;
  - run identity sub-commands (`ADD GENERATED … AS IDENTITY (SEQUENCE NAME …)`, `SET GENERATED`, `RESTART`, `DROP IDENTITY`);
  - set column statistics, storage, compression and `(…)` options;
  - rename, `SET SCHEMA`, `OWNER TO`, `SET TABLESPACE`, `SET ACCESS METHOD`, `SET LOGGED | UNLOGGED`, `[NO] INHERIT`, `OF` / `NOT OF`;
  - manage triggers, rules and row-level security (`ENABLE | DISABLE | FORCE | NO FORCE`);
  - `ATTACH` / `DETACH PARTITION`, storage parameters, `REPLICA IDENTITY`, `CLUSTER ON`, foreign-table `OPTIONS (…)`.
  - `ALTER TABLE ALL IN TABLESPACE` is supported too.
- **Indexes:** `CREATE INDEX` with `CONCURRENTLY`, `ON ONLY`, `USING`, opclasses, `INCLUDE`, `NULLS [NOT] DISTINCT`, `WITH`, `TABLESPACE` and partial `WHERE`. `ALTER INDEX` with rename, `SET` / `RESET`, `SET TABLESPACE`, `ALTER COLUMN … SET STATISTICS`, `ATTACH PARTITION`, `[NO] DEPENDS ON EXTENSION` and `OPTIONS (…)` (which PostgreSQL's grammar takes there, though only foreign tables use it).

**Other schema objects**

- Views: `CREATE [OR REPLACE] [TEMP] [RECURSIVE] VIEW`, materialized views (`UNLOGGED`, `USING`, `TABLESPACE`, `WITH [NO] DATA`), and `ALTER` on both (rename, `SET SCHEMA`, `OWNER TO`, `SET` / `RESET (…)`, and `OPTIONS (…)` as on an index). A materialized view also takes `[NO] DEPENDS ON EXTENSION`. A view also takes `ALTER [COLUMN] … SET | DROP DEFAULT`. A materialized view also takes the table actions PostgreSQL allows on one: `SET TABLESPACE`, `CLUSTER ON`, `SET WITHOUT CLUSTER`, `SET ACCESS METHOD`, `REPLICA IDENTITY`, and `ALTER [COLUMN] … SET STATISTICS | STORAGE | COMPRESSION` and `SET | RESET (…)`.
- Sequences, domains, schemas (with schema elements), databases, extensions and tablespaces: `CREATE`, `ALTER` and `DROP`. `ALTER SEQUENCE` also takes `OWNER TO`, `SET LOGGED | UNLOGGED` and `OPTIONS (…)` as a list (`OWNER TO r, SET LOGGED`); RENAME, `SET SCHEMA` and a run of sequence options each stand alone, as in PostgreSQL. `ALTER EXTENSION` covers `ADD` / `DROP` member, `SET SCHEMA` and `UPDATE`.
- Types: enum, composite (with a per-attribute `COLLATE`), range, base (`CREATE TYPE t (INPUT = …)`) and shell (`CREATE TYPE t`). `ALTER TYPE` supports `ADD VALUE`, `RENAME VALUE`, `RENAME`, `OWNER TO`, `SET SCHEMA`, a composite type's `ADD | DROP | ALTER ATTRIBUTE` as a list and `RENAME ATTRIBUTE`, and `SET (property = value, …)`; its `actions` hold one action or, for the attribute actions, several. A TYPE or DOMAIN object (DROP, COMMENT ON, SECURITY LABEL, ALTER EXTENSION) may be any type spelling: `int[]`, `double precision`, `setof int`.
- Rules: `CREATE [OR REPLACE] RULE … AS ON event TO table [WHERE …] DO [ALSO | INSTEAD] {NOTHING | action | (action; …)}`, where an action is a query, `INSERT`, `UPDATE`, `DELETE` or `NOTIFY`. Transforms: `CREATE [OR REPLACE] TRANSFORM FOR type LANGUAGE lang (FROM SQL WITH FUNCTION …, TO SQL WITH FUNCTION …)`.
- Routines: functions, procedures and aggregates, with SQL-standard bodies (`RETURN expr`, `BEGIN ATOMIC … END`). A routine's options take `SET` and `RESET`, and `ALTER PROCEDURE` / `ALTER ROUTINE` take `ALTER FUNCTION`'s attributes (and its trailing `RESTRICT`, which PostgreSQL ignores). Functions, procedures, routines and triggers take `[NO] DEPENDS ON EXTENSION`. Also triggers, including `CREATE CONSTRAINT TRIGGER`, `REFERENCING OLD | NEW TABLE` and `WHEN`. A routine takes `SUPPORT fn` (a function) and `TRANSFORM FOR TYPE t, …` (CREATE only), and an aggregate's signature may be ordered-set (`a(int ORDER BY int)`) wherever an aggregate is named. A routine's name may be a word PostgreSQL takes as one though it is reserved elsewhere (`left`, `join`, …), and any word after its dot (`pg_catalog.left`). A `HANDLER` / `VALIDATOR` / `INLINE` or `SUPPORT` name takes any word after its dot (`s.select`), but no reserved word unqualified, as in PostgreSQL.
- Policies, publications and subscriptions: `CREATE`, `ALTER` and `DROP`.
- The long tail: `CAST`, `COLLATION`, `CONVERSION`, `STATISTICS`, `EVENT TRIGGER`, `LANGUAGE`, `ACCESS METHOD`, `TEXT SEARCH {PARSER | DICTIONARY | TEMPLATE | CONFIGURATION}`, and `OPERATOR [CLASS | FAMILY]` (`CREATE` and `DROP`). Generic `ALTER … RENAME TO | OWNER TO | SET SCHEMA` covers those kinds, plus procedures, routines, rules, triggers and large objects, as far as PostgreSQL allows each. The long-tail kinds also take their own actions: `ALTER EVENT TRIGGER … ENABLE [REPLICA | ALWAYS] | DISABLE`, `ALTER STATISTICS [IF EXISTS] … SET STATISTICS`, `ALTER COLLATION … REFRESH VERSION`, `ALTER OPERATOR … SET (…)`, `ALTER OPERATOR FAMILY … ADD | DROP`, `ALTER TEXT SEARCH CONFIGURATION … ADD | ALTER | DROP MAPPING` and `ALTER TEXT SEARCH DICTIONARY … (…)`.
- `COMMENT ON` every object kind, and `SECURITY LABEL [FOR provider] ON` the kinds PostgreSQL labels.
- `DROP` for every object kind above, `RULE` and `TRANSFORM` included. `DROP ROUTINE` takes signatures as `DROP FUNCTION` / `PROCEDURE` do.

**Roles and privileges**

- `CREATE` / `ALTER` / `DROP ROLE` and `USER`, and `CREATE` / `ALTER` / `DROP GROUP` (`ALTER GROUP … ADD | DROP USER`, `RENAME`). `DROP ROLE` takes the `CURRENT_USER` / `SESSION_USER` / `CURRENT_ROLE` pseudo-roles. `ALTER ROLE` covers options (its undocumented `USER role_list` included), `RENAME` and `[IN DATABASE] SET` / `RESET`, `SET TRANSACTION` and `SET SESSION CHARACTERISTICS` included (as in `ALTER DATABASE`).
- `GRANT` / `REVOKE` on every object kind, routines with argument lists included (`ON FUNCTION f(int)`), `ALL … IN SCHEMA`, column privileges, `GRANTED BY`, and role membership with `WITH ADMIN | INHERIT | SET`.
- `ALTER DEFAULT PRIVILEGES`, `DROP OWNED`, `REASSIGN OWNED`.

**SQL/JSON**

- Constructors: `JSON_OBJECT(k VALUE v | k : v, … [{NULL | ABSENT} ON NULL] [{WITH | WITHOUT} UNIQUE [KEYS]] [RETURNING t [FORMAT JSON [ENCODING e]]])`, `JSON_ARRAY(v [FORMAT JSON], …)` and its query form `JSON_ARRAY(SELECT …)`, or over a parenthesised query a set operation or tail goes on from (`JSON_ARRAY((SELECT 1) UNION (SELECT 2))`; `JSON_ARRAY((SELECT 1))` is a one-element array, as in PostgreSQL).
- Aggregates: `JSON_OBJECTAGG(k VALUE v …)` and `JSON_ARRAYAGG(v [ORDER BY …] …)`, with `FILTER` and `OVER`.
- Query functions: `JSON_VALUE`, `JSON_QUERY` and `JSON_EXISTS`, with `PASSING`, `RETURNING`, the wrapper and `QUOTES` clauses, and `ON EMPTY` / `ON ERROR`, each taking only the clauses PostgreSQL gives it.
- `JSON_TABLE` as a FROM item, with `FOR ORDINALITY`, regular, `EXISTS` and `NESTED [PATH] … COLUMNS (…)` columns.
- `JSON(v [WITH | WITHOUT UNIQUE [KEYS]])`, `JSON_SCALAR(x)` and `JSON_SERIALIZE(v [RETURNING t])`.
- Each name is a PostgreSQL column-name keyword, and follows gram.y as one. Bare and followed by `(`, it always opens its SQL/JSON form, written with clauses or not: `json_array(1, 2)`, `JSON_OBJECT()` and `JSON_VALUE(j, '$')` give their SQL/JSON nodes. A call shape outside the form is an error (`json_objectagg(k, v)`, `json_arrayagg(DISTINCT a)`, `json_array(a => 1)`). The one plain `call` is JSON_OBJECT's legacy form, `json_object('{a,1}')` / `json_object(keys, values)`, which PostgreSQL also builds as an ordinary function call. A quoted or qualified name is an ordinary function. The names stay usable as column, table and alias names.
- In `FROM`, each SQL/JSON function but `JSON_TABLE` is a table function, its aggregates without `FILTER` or `OVER`. `JSON_TABLE` is a FROM item of its own, and nowhere else, `ROWS FROM` included.

**XML**

- `XMLELEMENT(NAME …, XMLATTRIBUTES(…), …)`, `XMLFOREST`, `XMLPI`, `XMLROOT`, `XMLPARSE`, `XMLSERIALIZE`, `XMLEXISTS`, `XMLCONCAT`, and `XMLTABLE` (with `XMLNAMESPACES`) as a FROM item. Each is a keyword form only when written bare and followed by `(`.

**Foreign data**

- Foreign-data wrappers, servers, user mappings and foreign tables (including `PARTITION OF` and column `OPTIONS`): `CREATE`, `ALTER` and `DROP`. Also `IMPORT FOREIGN SCHEMA` and generic `OPTIONS (ADD | SET | DROP …)` lists.

**psql scripts** (`postgres.parseScript`)

- psql meta-command lines and `COPY … FROM stdin` data blocks, between statements, and the rows after a `\copy … from stdin` (or `from stdout`) meta-command, which psql reads from the script too. Both pg_dump corpus files, `\restrict` lines and COPY blocks included, parse end to end.

### Compared with node-sql-parser

The battery in `test/pg-coverage.ts` has 610 distinct statements, all syntactically valid in PostgreSQL 17 (a few need 17 rather than 16). They cover the command reference and the query and expression chapters, from everyday idioms (upserts, pagination, `date_trunc` reports, pg_dump-style DDL) to the long tail. Each statement goes through `postgres.parse(sql)` and node-sql-parser 5.1.0's `new Parser().astify(sql, { database: "PostgreSQL" })`:

| Area | Statements | Both | @parser-kit/sql only | node-sql-parser only | Neither |
|---|---:|---:|---:|---:|---:|
| Queries | 99 | 64 | 35 | 0 | 0 |
| Expressions | 87 | 51 | 36 | 0 | 0 |
| Types and lexical | 37 | 20 | 17 | 0 | 0 |
| DML | 77 | 38 | 39 | 0 | 0 |
| Transactions and session | 72 | 19 | 53 | 0 | 0 |
| Utility and maintenance | 35 | 2 | 33 | 0 | 0 |
| Tables and indexes | 84 | 15 | 69 | 0 | 0 |
| Other schema objects | 93 | 18 | 75 | 0 | 0 |
| Roles and privileges | 26 | 8 | 18 | 0 | 0 |
| **Total** | **610** | **235** | **375** | **0** | **0** |

So @parser-kit/sql accepts all 610 statements (100.0%), and node-sql-parser accepts 235 (38.5%). No statement is accepted by node-sql-parser alone.

"Accepts" means "parses without throwing". It is a necessary condition for a correct AST, not a sufficient one. Known cases where @parser-kit/sql parses a statement into the wrong tree are listed [below](#known-wrong-asts).

The test fails if any statement changes bucket. To print the table above:

```sh
PG_COVERAGE_REPORT=1 pnpm vitest run packages/sql/test/pg-coverage.test.ts
```

### pg_dump corpus

`test/pg-dump-corpus.test.ts` runs real pg_dump output through `postgres.parse`, one statement at a time. `test/psql-split.ts` splits each file the way psql does. It respects strings, dollar quotes and `BEGIN ATOMIC` bodies. It also sets aside `COPY … FROM stdin` data blocks and `\` meta-command lines (`\connect`, `\restrict`, …), which `postgres.parse` doesn't take. Every statement's outcome is pinned in `test/pg-dump-corpus.ts`, so a statement that starts or stops parsing fails the test. The test then parses each file whole with `postgres.diagnoseScript`. The errors must fall in exactly the pinned failing statements, and its meta-command and COPY items must match what the splitter found. A file with no failing statement must pass `postgres.parseScript`. The dumps live in `test/fixtures/pg-dump/` (repository only, not in the npm package):

- `pagila-schema.sql` is the [pagila](https://github.com/devrimgunduz/pagila) sample database's schema (pg_dump 15beta2 of a 12.11 server), vendored unmodified under the PostgreSQL License (`pagila-LICENSE.txt`).
- `handwritten-pg17.sql` is written by hand in the shape pg_dumpall/pg_dump 17.6 produce. It covers what the sample dump lacks: `\restrict`, roles, row-level security and policies, default privileges, publications, identity columns, `ALTER INDEX … ATTACH PARTITION`, `BEGIN ATOMIC` bodies and COPY blocks.

| File | Statements | Parse | Rate | COPY blocks | Meta-commands | Parses whole |
|---|---:|---:|---:|---:|---:|---|
| `handwritten-pg17.sql` | 110 | 110 | 100.0% | 4 | 7 | yes |
| `pagila-schema.sql` | 388 | 388 | 100.0% | 0 | 0 | yes |
| **Total** | **498** | **498** | **100.0%** | **4** | **7** | **2 / 2** |

To print the table, or to rewrite `pg-dump-corpus.ts` after a grammar change (review the diff: no row may move to `fail`):

```sh
PG_DUMP_CORPUS_REPORT=1 pnpm vitest run packages/sql/test/pg-dump-corpus.test.ts
PG_DUMP_CORPUS_WRITE=1 pnpm vitest run packages/sql/test/pg-dump-corpus.test.ts
```

### Not yet supported

Every item here was checked against the current grammar and fails to parse.

**Statements**

- `USE db` is a MySQL-ism with no PostgreSQL equivalent. It is rejected **on purpose**, and `pg-coverage.test.ts` pins that.

**Actions on objects that are otherwise supported**


**Clauses and expressions**

- A reserved word after the dot in an expression's dotted name, field selection or call (`a.from`, `(a).from`, `pg_catalog.left('a', 1)`). Quote it (`a."from"`). An assignment target's field step takes one (`SET c.from = …`).
- A reserved word after the dot in other qualified names (`CREATE TABLE s.select`). Routine names, `HANDLER` / `VALIDATOR` / `INLINE` names and `SUPPORT` take one.

**Scripts** (`postgres.parseScript`)

- A `;` inside parentheses doesn't end a statement only in `CREATE RULE` (its `DO ( …; … )` list); psql ignores such a `;` in every statement. So a rule with an unclosed `(` takes in the rows of a later `COPY … FROM stdin`, which then lex as SQL, as psql frames them.
- An error in a `CREATE RULE` before its action list resyncs at the list's first `;`, so a second error follows at the list's `)`. An error inside the list is recovered within it.

### Known wrong ASTs

No input is known to parse into the wrong tree. Report any as a bug.

A number's `value` alone is a double; where that loses digits, type or scale, the literal's text is kept in `raw` (see [AST conventions](#ast-conventions)).

### Accepted, but PostgreSQL rejects

The grammar is deliberately more permissive than PostgreSQL in places. These inputs are syntax errors in PostgreSQL but parse here:

- **Expression shapes PostgreSQL's grammar forbids:**
  - non-associative chains: `a LIKE b LIKE c`, `a IS DISTINCT FROM b IS NULL`;
  - `DEFAULT (a, b) OVERLAPS (c, d)` in a column `DEFAULT`;
  - subscripting without parentheses: `f(x)[1]`, `ARRAY[1, 2][1]`, `ARRAY(SELECT …)[1]`, `current_schema[1]` (PostgreSQL requires `(f(x))[1]`).
- **The `at` and `similar` guards look only at the next token**, so `SELECT a + b at FROM t` reads `at` as an alias, and `substring(a = b SIMILAR 'x' ESCAPE '#')` parses. PostgreSQL rejects both.
- **Aliases:** AS_LABEL keywords other than `isnull` / `notnull` / `overlaps` (`day`, `over`, …) are accepted as bare aliases. `isnull`, `notnull` and `overlaps` are refused as bare aliases, but accepted as table aliases after `AS`.
- **`IGNORE NULLS` / `RESPECT NULLS`** after a window function call (`lag(x) IGNORE NULLS OVER w`), which PostgreSQL 17's grammar doesn't have.
- **A `COLLATE` in `BETWEEN`'s lower bound** (`a BETWEEN b COLLATE "C" AND c`), which PostgreSQL reads as a b_expr, where `COLLATE` can't appear. Parenthesise it there.
- **Window frames PostgreSQL rejects** (`ROWS BETWEEN CURRENT ROW AND UNBOUNDED PRECEDING`, `ROWS 1 FOLLOWING`, and the other three cases PostgreSQL's grammar raises its own frame errors for). Kept on purpose: matching PostgreSQL's five messages costs more parser size than the check is worth, and each frame reads unambiguously.
- **Type modifiers PostgreSQL's grammar doesn't take:**
  - on a type that has none (`x::int(4)`, `boolean(1)`);
  - more than one on a type that takes one (`varchar(3, 4)`, `float(4, 2)`);
  - a precision after the zone clause (`timestamp with time zone(3)`), printed before it (`timestamp(3) with time zone`);
  - a whole-valued float on a type that takes an integer (`varchar(3.0)`), printed as the integer (`varchar(3)`);
  - an empty `()`, which is dropped (`x::numeric()` prints `x::numeric`).

  Kept on purpose: checking modifiers type by type would cost parser size for spellings with one clear reading. They are printed as written, except in the last three cases.
- **An index or EXCLUDE element that isn't a column, a call or a parenthesised expression** (`CREATE INDEX i ON t (d isnull)`, `CREATE INDEX i ON t (a + b)`). It is read as the expression and printed parenthesised, a spelling PostgreSQL takes. Kept on purpose: the check would cost parser size for input with one clear reading.
- **Named parameters** such as `$name`. PostgreSQL only has positional ones (`$1`). @parser-kit/sql keeps `$name` for templated SQL.
- **`UESCAPE` with no string after it:** `SELECT U&'x' uescape FROM t` reads `uescape` as an alias. Kept on purpose: PostgreSQL's own message would cost parser size, and the alias reading is unambiguous.
- **Names PostgreSQL restricts:**
  - `SET TIME ZONE` with a non-reserved keyword as the zone (`SET TIME ZONE zone`);
  - configuration parameter names that are `type_func_name` keywords (`SET outer = 1`, `SHOW authorization`);
  - `COPY binary FROM stdin` copies a table named `binary`, where `BINARY` is a `type_func_name` keyword in PostgreSQL.
- **Column-name keywords as routine or type names.** PostgreSQL never takes a bare SQL/JSON or XML function name (`json_array`, `xmlelement`, …) as a `func_name` or a type name. Here those positions still take one: `CALL json_array()`, `CREATE FUNCTION json_value() …`, `x::xmlelement`. In an expression or a `FROM` item, the bare name followed by `(` is always the keyword form, as in PostgreSQL.
- **An ordered-set aggregate's VARIADIC types that differ** (`a(VARIADIC int ORDER BY VARIADIC text)`). PostgreSQL wants the two the same type; this parser checks only that there is one VARIADIC aggregated argument.
- **`none` as a role** in `OWNER TO`, `GRANT … TO` and the other role reads (`ALTER TABLE t OWNER TO none`). PostgreSQL's role specifier reserves it; `DROP ROLE` and `ALTER GROUP` refuse it here too.
- **PostgreSQL 18's `GENERATED ALWAYS AS (…) VIRTUAL`** columns parse (pagila's schema dump has one), though PostgreSQL 17 requires `STORED`. The PostgreSQL 18 spelling with neither keyword is rejected.

Some errors PostgreSQL raises during analysis rather than parsing are also accepted:

- a pseudo-role (`CURRENT_USER`, …) in `DROP ROLE` / `USER` / `GROUP`;
- `ALTER PROCEDURE … SUPPORT fn`;
- `VALUES` rows of different lengths;
- `ON CONFLICT DO UPDATE` without a conflict target;
- four-part names like `a.b.c.d` (a cross-database reference);
- a locking clause on `VALUES` or on a set operation (`VALUES (1) FOR UPDATE`, `SELECT 1 UNION SELECT 2 FOR UPDATE`);
- `ALTER OPERATOR FAMILY … ADD STORAGE`, and more than two types in an `ALTER OPERATOR FAMILY … DROP OPERATOR | FUNCTION n (…)` item.

node-sql-parser also accepts the `ON CONFLICT` one.

Two smaller divergences: quoted identifiers longer than 63 bytes are not truncated, and when an invalid `E'…'` literal has several errors, the one reported can differ from PostgreSQL's.

### Behaviour changes

Breaks since the first npm release are listed first, under the version that makes them. The rest landed before that release, most of them while the grammar was the unpublished `examples/sql-lite` example in the parser-kit repo, and are listed for anyone who tracked it there.

**In 0.8.0.**

- **Spans:** a PostgreSQL statement or query that starts with `WITH` or `(` spans from that token: a WITH-led query, INSERT, UPDATE, DELETE or MERGE began at its body (`WITH c AS (…) SELECT 1` spanned `SELECT 1`), a parenthesised one inside its parenthesis. A set operation spans its left operand's parentheses (`(SELECT 1) UNION (SELECT 2)` spanned `SELECT 1) UNION (SELECT 2)`), a join its left item's, and a query whose parentheses the query rule reads spans them: `((SELECT 1))` in FROM, `CREATE VIEW v AS (SELECT 1)`, `INSERT INTO t (SELECT 1)` and the like. MySQL, SQLite and SQL Server already did.
- **Spans:** in every dialect some nodes' `span` now carries sub-spans beside `start` and `end` (see "Where names were written"): PostgreSQL's INSERT, UPDATE and DELETE; MySQL's table references, CTEs, INSERTs and multi-table DELETE targets; SQL Server's table references, CTEs and INSERTs. Its type is still a `Span` (a subtype of it), but a deep comparison or a serialization of such a span sees the new keys.

**In 0.7.3.**

- **Spans:** a quoted token's span takes in its quotes and prefix: a string (`'…'`, `E'…'`, `B'…'`, `X'…'`, `N'…'`, `U&'…'` with its `UESCAPE` tail, `$$…$$`, joined constants up to the last closing quote) and a quoted name (`"…"`, `U&"…"`) used to span their body alone, and so did every node that starts or ends with one (`'a'::text` spanned `a'::text`). Every CREATE statement spans from its `CREATE`; the ones without `OR REPLACE` used to start at the word after it (`TABLE`, `INDEX`, a `TEMP`), schema elements too. Errors that point at a quoted token point at its opening quote, as PostgreSQL's do.

**In 0.4.0.**

- **Rejected:** a script whose `\copy … from stdin` (or `from stdout`) line isn't followed by rows ended by a `\.` line (`COPY data is not terminated`), since psql reads the rest of the script as its rows. Those lines used to parse as SQL.
- **Printing:** `stringifyScript` prints an empty `\.` block after a `\copy … from stdin` item with no `data`, and throws a `TypeError` for `data` on any other meta-command.
- **Rejected:** what PostgreSQL 17's grammar rejects:
  - in an option list, what that list's PostgreSQL kind doesn't take: a value without `=` in a storage parameter list (`WITH (fillfactor 70)`) or a publication, subscription or constraint `WITH (…)`; a namespace (`ns.x`) outside storage parameters; `=` in `COPY` and utility options (`EXPLAIN (analyze = true)`); a bare `*` (with no `=`) and value lists outside `COPY`; numbers in a `COPY` value list (`list (1)`);
  - a hash bound's `MODULUS` / `REMAINDER` other than an unsigned integer constant (`4.0`, `+4`, `-0`, `MODULUS = 4`), and an array bound other than an integer constant (`int[5.]`);
  - an empty column list: `USING ()`, `PRIMARY KEY ()`, `UNIQUE ()`, `FOREIGN KEY ()`, `REFERENCES p ()`, `INCLUDE ()`, a view's, a CTE's or `GRANT`'s `()`;
  - `CREATE INDEX IF NOT EXISTS` with no index name, and `CREATE OR REPLACE MATERIALIZED VIEW`;
  - an empty aggregate signature (`CREATE AGGREGATE agg () (…)`);
  - `*` in a call with another argument or an `ORDER BY` (`f(a, *)`, `f(*, a)`, `count(* ORDER BY a)`);
  - `operator(x)` as a call where an operand starts (`SELECT operator(x)`): PostgreSQL reads `operator (` there as `OPERATOR(op)`. It stays a call in an index, exclusion, partition or statistics element, an `ON CONFLICT` target and a `FETCH FIRST` count, and quoted or qualified (`"operator"(x)`, `s.operator(x)`);
  - `()` inside `ROLLUP` / `CUBE` (it stays in `GROUPING SETS` and `GROUP BY`).
- **Printing:** a `CREATE AGGREGATE` with no arguments and no `ORDER BY` always prints in the old style (`agg (BASETYPE = int, …)`); a hand-built one no longer prints `agg()`, which PostgreSQL has no spelling for.
- **Tree shape:** a bare `current_schema`, `current_catalog` or `system_user` in an expression is a `sqlValueFunction` node (`{ kind: "sqlValueFunction", name: "current_schema" }`), as PostgreSQL reads it, not a `name`; `SqlValueFunctionName` gains the three names. That includes element positions, bare or parenthesised: `ON CONFLICT (current_schema)` gives `inference` rather than `target`, and a `CREATE INDEX` / `EXCLUDE` / statistics element or a partition key is an expression element rather than a column; a wholly parenthesised index, `EXCLUDE` or statistics element loses its `parens: true` name for an unmarked `sqlValueFunction`. A quoted one is still a `name` with `quoted: true`, and `current_schema()`, `current_schema.t` and a `SET` value `current_schema` are unchanged.
- **Printing:** those three print upper case (`CURRENT_SCHEMA`), and as an element parenthesised (`ON CONFLICT ((CURRENT_SCHEMA))`, `CREATE INDEX ON t ((CURRENT_SCHEMA))`, `PARTITION BY RANGE ((CURRENT_SCHEMA))`, a statistics item `(CURRENT_SCHEMA)`); `(current_schema)[1]` prints `(CURRENT_SCHEMA)[1]`.
- **Printing:** `format` puts a comment on a later line before a `COPY … FROM STDIN`'s `;` before the statement; it used to go after the rows. A trailing `--` comment on the statement's last line then moves before the statement with it, in order; it used to stay after the `;`.
- **Printing:** an element of `ROLLUP`, `CUBE` or `GROUPING SETS` gets an extra pair of parentheses only where PostgreSQL would read its own as the grouping's: `ROLLUP ((a + b) * c)` used to print `ROLLUP (((a + b) * c))`.
- **Printing:** a hand-built GRANT, REVOKE or ALTER DEFAULT PRIVILEGES with an `objectType` PostgreSQL has no privilege target for throws a `TypeError`; it used to print SQL that doesn't parse.

**In 0.3.0.**

- **Rejected:** a bare `rollup(…)` / `cube(…)` inside `GROUPING SETS` that goes on as an expression (`GROUPING SETS (rollup(a) + 1)`, `cube(b)::int`, `rollup(c) OVER ()`). PostgreSQL reads `rollup(a)` there as the ROLLUP construct and rejects these; in its own parentheses (`(rollup(a) + 1)`) it is still an expression.
- **Tree shape:** `groupingSets.sets` items are `Expr[]` groupings or nested `rollup` / `cube` / `groupingSets` elements (a bare `rollup(a)` in `GROUPING SETS` was a `call`). The `parens` marker on a `call` is gone: a lone unquoted `rollup` / `cube` call in `GROUPING SETS` is always written, and printed, in its own parentheses.
- **Tree shape:** `alterType.action` is now `actions`, an array: one action, or several attribute actions (`ADD ATTRIBUTE …, DROP ATTRIBUTE …`).
- **Tree shape:** `alterSequence.action` is now `actions`, an array: one action, or several of OWNER TO, SET LOGGED | UNLOGGED and OPTIONS. `addConstraint.constraint` may be an `indexConstraint` (`UNIQUE | PRIMARY KEY USING INDEX`).
- **Tree shape:** `DROP TYPE setof CASCADE` (and `RESTRICT`) now reads as PostgreSQL reads it, as dropping SETOF of a type named `cascade`, with no behavior; it read as dropping a type `setof` with CASCADE.
- **Tree shape:** in `DROP ROLE` / `USER` / `GROUP`, a quoted pseudo-role word (`"current_user"`) is marked `quoted: [true]`, and an unmarked `current_user` is the pseudo-role, printed `CURRENT_USER`; it was printed quoted.
- **Rejected:** `DROP ROLE none` (or `"none"`), which PostgreSQL rejects too.

**Before the first npm release.**

**Inputs that used to parse and are now rejected**, because PostgreSQL rejects them, almost all in its grammar. Two (`GRANT r TO u WITH GRANT OPTION`, `SEQUENCE NAME` in `CREATE SEQUENCE`) are post-parse errors there, refused here because the check is local:

- **Literals and lexing:**
  - unterminated `'…'`, `E'…'`, `"…"`, `B'…'`, `X'…'`, `U&'…'`, `U&"…"` or `/* …` at end of input;
  - the zero-length identifiers `""` and `U&""`;
  - invalid `E'…'` escapes: NUL (`E'\0'`, `E'\x00'`, `E'\u0000'`), invalid UTF-8 (`E'\xC3'`, `E'\777'`), short escapes (`E'\u12'`, `E'\U0041'`), unpaired surrogates (`E'\uD83D'`), and out-of-range code points (`E'\U00110000'`);
  - `U&'x' UESCAPE 'é'`, because the escape character isn't one byte;
  - junk after a number or parameter: `123abc`, `1.5x`, `1e`, `1e+`, `1_`, `1__2`, `0x`, `0xg`, `0x_g`, `0b102`, `0o8`, `$1abc`, `$1_000`.
- **Queries:**
  - a join other than `CROSS` or `NATURAL` with no `ON` / `USING`, wherever a FROM item is read: `a JOIN b`, `a LEFT JOIN b`, and `a JOIN b JOIN c ON p` (the inner join takes the only `ON`, leaving the outer one without a qualifier);
  - `NATURAL CROSS JOIN`;
  - a second `LIMIT` or `OFFSET` (`LIMIT 1 LIMIT 2`, `LIMIT … FETCH FIRST …`), including across parentheses (`(SELECT 1 LIMIT 1) LIMIT 2`, `(… ORDER BY 1) ORDER BY 1`);
  - `WITH TIES` without `ORDER BY`, or with `SKIP LOCKED`;
  - a `FETCH` missing `FIRST | NEXT`, `ROW | ROWS` or `ONLY | WITH TIES`;
  - a tail on an unparenthesised set-operation arm (`SELECT 1 ORDER BY 1 UNION SELECT 2`). Parenthesise the arm;
  - locking on both sides of the limit (`FOR UPDATE LIMIT 1 FOR UPDATE`);
  - a second `WITH` on a parenthesised query that has its own (`WITH a AS (…) (WITH b AS (…) SELECT …)`): `multiple WITH clauses not allowed`.
- **Empty lists:** `x [NOT] IN ()`, `VALUES ()`, `INSERT … VALUES ()`, `SELECT DISTINCT ON ()`, `INSERT INTO t () …`, `ON CONFLICT () …`, and empty subscripts (`a[]`, `SET a[] = 1`).
- **Expressions:**
  - `count(DISTINCT)`, `count(DISTINCT *)`, `f(VARIADIC a, b)`, `ARRAY()`, `ARRAY(1)`, and mixed rows and expressions in `ARRAY[…]`;
  - bare `isnull`, `notnull` and `overlaps` as aliases (`SELECT a overlaps FROM t`, `FROM t isnull`). `AS overlaps` still works;
  - `normalize(x, 'NFC')` and other non-keyword forms;
  - `substring(x SIMILAR p)` without `ESCAPE`;
  - bare `xmlattributes(…)` / `xmlnamespaces(…)` outside XMLELEMENT / XMLTABLE, `xmltable(…)` in an expression, and XML function names in ordinary call shapes (`xmlparse(x)`, `xmlpi(x)`). These used to parse as plain calls;
  - SQL/JSON function names in call shapes their gram.y forms don't take: `json_objectagg(k, v)`, `json_arrayagg(DISTINCT a)`, `json_arrayagg(a, b)`, `json_array(a => 1)`, `json_array(*)`, `json_array(a ORDER BY a)`, `json_value(a)`, `json_exists()`, `json_scalar(a, b)`, `json()`, `WITHIN GROUP` on an aggregate (`json_arrayagg(a) WITHIN GROUP (ORDER BY a)`), a `FILTER` / `OVER` on a non-aggregate (`json_array(1) OVER ()`), and `DISTINCT`, `VARIADIC`, `*`, `ORDER BY` or `OVER` on the legacy `json_object(…)` call. These used to parse as plain calls. A quoted or qualified name still does;
  - `json_table(…)` in an expression or in `ROWS FROM`, and a bare `json_table(…)` in `FROM` without its path string and `COLUMNS` (`FROM json_table(a, b)`), which used to parse as a table-function call.
- **Types:** interval field specs outside PostgreSQL's thirteen (`DAY TO YEAR`, `MONTH TO DAY`), a precision on anything but `SECOND`, `int ARRAY[]`, `int ARRAY[3][4]`, `RETURNS SETOF SETOF int`.
- **DDL:**
  - in a column or domain `DEFAULT`: `IS` tests other than `DISTINCT FROM`, `AT TIME ZONE`, `NOT` / `AND` / `OR`, `LIKE` / `ILIKE` / `SIMILAR TO`, `IN`, `BETWEEN` and `= ANY (…)` (each still parses in parentheses);
  - `COMMENT ON SCHEMA a.b`, since a schema name is one word;
  - multi-part names after `SCHEMA`, `DATABASE`, `LANGUAGE`, `TABLESPACE` and `FOREIGN SERVER` in `GRANT` / `REVOKE`;
  - `GRANT ALL TO u`, `GRANT r TO GROUP u`, `GRANT … ON t TO u WITH ADMIN OPTION`, `GRANT r TO u WITH GRANT OPTION`, `REVOKE GRANT OPTION FOR r FROM u`, `REVOKE ADMIN OPTION FOR SELECT ON t FROM u`;
  - `ALTER ROLE CURRENT_USER RENAME …`, and the reserved role names `public` / `none` around `RENAME`;
  - `rename`, `set`, `reset` or `refresh` as a `CREATE | ALTER DATABASE` option name, and `OWNER TO` inside the option run;
  - `ALTER FUNCTION … SET SCHEMA s` after other attributes: the schema must be a string there, as PostgreSQL's routine `SET` takes one;
  - `ALTER COLUMN … SET AS | RESTART | OWNED BY …`, more than one sequence option per `SET`, and `SEQUENCE NAME` in `CREATE | ALTER SEQUENCE`;
  - `ALTER INDEX IF EXISTS i ATTACH PARTITION j`.
- **Session and utility:**
  - `SET` values that are expressions (`SET x = 1 + 2`, `SET x = lower('A')`, `SET x = null`), also in a routine's `SET` option;
  - `SET NAMES utf8` (an unquoted value), `SET ROLE DEFAULT`, `SET SCHEMA DEFAULT`, `SET TIME ZONE true`, and a trailing comma in a transaction-mode list;
  - `ABORT TO SAVEPOINT`, `END PREPARED`, `COMMIT WORK PREPARED`, `COMMIT | ROLLBACK PREPARED` without a string, and `NOTIFY ch, <non-string>`.

**Trees that changed shape:**

- A count-less `FETCH FIRST ROW ONLY` / `FETCH NEXT ROWS WITH TIES` gives `limit: { kind: "number", value: 1, implicit: true }`, not `limit: null`.
- A bare SQL/JSON function written with none of its clauses gives its SQL/JSON node, not a `call`: `json_array(1, 2)` is a `jsonArray`, `JSON_OBJECT()` a `jsonObject` with no entries, `json_arrayagg(x ORDER BY x)` a `jsonArrayAgg`, `JSON_VALUE(j, '$')` a `jsonValue`, `json(x)` a `jsonParse`, `json_serialize(x)` a `jsonSerialize`, and `JSON_SCALAR(x)` the new `jsonScalar`. So does one written as a `FROM` item (`FROM json_array(1, 2)`). JSON_OBJECT's legacy form stays a `call`.
- Operator precedence follows PostgreSQL. `-2 ^ 2` is `(-2) ^ 2`, `-x COLLATE "C"` is `(-x) COLLATE "C"`, and chained `AT TIME ZONE` nests to the left.
- `2^-2` lexes as the single operator `^-`, as in PostgreSQL. `2 ^ -2` (spaced) is unchanged.
- `INTERSECT` binds tighter than `UNION` / `EXCEPT`, so `SELECT 1 UNION SELECT 2 INTERSECT SELECT 3` is `1 ∪ (2 ∩ 3)`. A tail after a set operation moved from the right arm to the `setOp` node.
- `DEFAULT 'a' COLLATE "C"` is a `default` constraint followed by a column `collate` constraint. It used to be a `collate` expression inside the default.
- `SET TIME ZONE LOCAL` gives `values: "default"`, as PostgreSQL treats `LOCAL`.
- `x::setof int` is a cast to a `setof: true` type, not a cast to `setof` aliased `int`. `f(setof int)` in a routine signature is one unnamed argument. `1::"char"` carries `quoted: true`.
- `U&"…"` is one identifier, and `E'…'` escapes are decoded.
- `SELECT a ISNULL FROM t` is the null test, not an alias. `SELECT x at FROM t` and `SELECT y similar FROM t` read the alias again.
- `COLLATION FOR (x)` is a `collationFor` node, not a column followed by a locking clause.
- Qualified names that were joined with `.` into one string are now a `string[]` of their parts, as table and column names already were: a call's `name` (`pg_catalog.now()` gives `["pg_catalog", "now"]`), a type's `name` (casts, columns, typed literals, routine signatures), a `RANGE` type option's `value`, and a configuration parameter's `name` in `SET` / `SHOW` / `RESET` and `ALTER ROLE` / `ALTER DATABASE … SET | RESET`, and its `parameter` in a routine's `SET`. `"a.b"(1)` and `a.b(1)` used to give the same `name: "a.b"`; they now give `["a.b"]` and `["a", "b"]`. A multi-word spelling is one element (`["double precision"]`, `["time zone"]`, `["all"]` for `SHOW ALL`).
- A number written with a `.`, an exponent or any other spelling `String(value)` doesn't reproduce now carries `raw` (`1.0` gives `{ value: 1, raw: "1.0" }`), so `1` and `1.0` are no longer the same tree. See "AST conventions".

**TypeScript surface.** These widen existing types or add union members, so exhaustive `switch`es and direct field reads may need updating:

- `Assignment.value` is `Expr | DefaultValue`, `SetStmt.values` is `Expr[] | "default" | "fromCurrent"`, and `CreateTableAs.query` is `Query | Execute`.
- A `comment` statement is `{ kind: "comment" } & ObjectRef & { comment }`, so its `name` is optional (`COMMENT ON CAST` has none).
- `Query` has a new kind, `tableCmd`. `Expr` has `fieldSelect`, `arraySubquery`, `isNormalized`, `isDocument`, `normalize`, `collationFor`, `substringSimilar`, `atLocal` and the `xml*` nodes. `Stmt` has many new kinds. `Expr` also has the SQL/JSON nodes (`jsonObject`, `jsonArray`, `jsonArrayQuery`, `jsonObjectAgg`, `jsonArrayAgg`, `jsonValue`, `jsonQuery`, `jsonExists`, `jsonParse`, `jsonScalar`, `jsonSerialize`), and FROM items have `jsonTable` and `xmlTable`.
- The `number` node has an optional `implicit: true`. A composite `createType`'s `attributes` are `ColumnDefinition`s, with an optional `collate`. `AlterViewAction` adds the materialized view's table actions (`setStatistics`, `setStorage`, `setCompression`, `setColumnOptions`, `resetColumnOptions`, `clusterOn`, `setWithoutCluster`, `setAccessMethod`, `replicaIdentity`), and `AlterSequenceAction` adds `setLogged` and `setUnlogged`.
- `anyAll.op` can be `like`, `ilike`, `not like` or `not ilike`. `unary`, `binary`, `anyAll`, an `OrderItem` (`USING OPERATOR(…)`) and an `ExclusionElement` (`WITH OPERATOR(…)`) can carry `opSchema`.
- `ColType.name`, a `call`'s `name`, `RangeOption.value`, the `name` of `SetStmt`, `Show`, `Reset` and the `set` / `reset` actions of `ALTER ROLE` / `ALTER DATABASE`, and a routine `set` option's `parameter` are `string[]`, not `string`.
- The script parser (now `postgres.parseScript`) returns `ScriptItem[]`, not `Stmt[]`.

**Entry points.** The example's `sqlLite` and `sqlLiteScript` grammars are now the `postgres` dialect object: `sqlLite.parse` / `.diagnose` are `postgres.parse` / `.diagnose`, and `sqlLiteScript.parse` / `.diagnose` are `postgres.parseScript` / `.diagnoseScript`. The grammars' `parseValue` is not exposed. `sqlLexer` and `sqlScriptLexer` are `postgres.lexer` and `postgres.scriptLexer`, and `SqlTokenType` is `PostgresTokenType`. The AST types come unqualified from `@parser-kit/sql/postgres`, or as `Postgres.*` from the root. `sqlParseLexer`, `sqlScriptParseLexer`, `copyDataError` and `routineDepth` are no longer exported.

## MySQL coverage

### MySQL: what's supported

MySQL 8.4, and what 8.0 accepts, in every sql_mode that changes parsing: queries (WITH, set operations, window functions, JSON_TABLE, LATERAL, locking, INTO, index hints, partitions), INSERT / REPLACE (VALUES, SET, a query, ON DUPLICATE KEY UPDATE, the row alias), UPDATE and DELETE (multi-table too), LOAD DATA / XML, CALL, DO; CREATE TABLE (every column attribute, generated columns, keys with prefix lengths, foreign keys, CHECK, table options, partitioning, LIKE, AS query) and CREATE INDEX; ALTER TABLE in full, DROP, TRUNCATE, RENAME; databases, views, triggers (their bodies kept as written); users, roles, GRANT and REVOKE; and the session statements (SET in all its forms, USE, LOCK / UNLOCK, transactions, XA, PREPARE / EXECUTE, SHOW, EXPLAIN / DESCRIBE).

It is held to the servers themselves: every statement in its corpus (about 23,000 rows, keyword sweeps included) is sent to MySQL 8.4 and 8.0 (`pnpm oracle:mysql`), and the parser accepts a text exactly when either server's grammar does. The printer is held to them too: printed expressions evaluate alike, printed statements digest alike, and printed DDL, queries and DML create, return and change the same things.

### MySQL compared with node-sql-parser

`test/mysql-coverage.ts` is a battery of 195 statements in the forms schema import meets: ORM queries and migrations, mysqldump output, reporting and hand-written SQL. @parser-kit/sql accepts all 195; node-sql-parser 5.1.0 in its MySQL mode accepts 124. Every statement node-sql-parser accepts, @parser-kit/sql accepts too. "Accepts" only means "parses without throwing".

### mysqldump corpus

`test/mysql/dumps/` holds dumps of three scripted schemas (tables, triggers, routines and events), each made by MySQL 8.4's and 8.0's own mysqldump with `--routines --triggers --events`. Every statement but the stored procedures, functions and events (see below) parses, prints and parses back to the same tree; the dumps without routines or events parse whole through `parseScript` and keep their text through `format`.

### MySQL: not yet supported

- **Stored programs:** CREATE PROCEDURE, CREATE FUNCTION (a stored function), CREATE EVENT and compound statements. A trigger's `BEGIN … END` body is read, but kept as written (`{ kind: "rawBody", text }`), not as a tree. A dump made with `--routines` or `--events` that holds any of these throws in `parseScript` and `format`; `diagnoseScript` reports each one and reads the rest of the dump.
- **Long-tail DDL:** CREATE / ALTER TABLESPACE, LOGFILE GROUP, SERVER, ALTER INSTANCE, CREATE / ALTER RESOURCE GROUP and CREATE SPATIAL REFERENCE SYSTEM (their DROP forms parse).
- The parser checks syntax only: what MySQL refuses while building its tree (a default its type doesn't allow, an unknown collation, a name that doesn't exist) parses.

## SQLite coverage

### SQLite: what's supported

SQLite 3.55, and what 3.39 accepts: CREATE TABLE (free-form type names, column constraints in any order with conflict clauses, generated columns, table constraints, STRICT, WITHOUT ROWID, AS query), CREATE INDEX (expressions, collations, partial), CREATE VIRTUAL TABLE (module arguments kept as written), ALTER TABLE (RENAME, RENAME COLUMN, ADD, DROP COLUMN, ALTER COLUMN SET / DROP NOT NULL, ADD / DROP CONSTRAINT), views, triggers and DROP; queries (WITH and MATERIALIZED, compound queries, VALUES, every join kind, INDEXED BY, table-valued functions, window functions with GROUPS and EXCLUDE, FILTER, NULLS FIRST / LAST, both LIMIT forms, `->` and `->>`); INSERT and REPLACE (OR conflict, DEFAULT VALUES, upsert chains, RETURNING), UPDATE (OR, FROM, row-value SET, RETURNING), DELETE; PRAGMA, ATTACH / DETACH, transactions and savepoints, VACUUM [INTO], ANALYZE, REINDEX, the EXPLAIN [QUERY PLAN] prefix; every literal and parameter form (`x'..'` blobs, hex, `1_000` digit separators, `?`, `?NNN`, `:name`, `@name`, `$name` with TCL suffixes); and sqlite3 CLI scripts.

It is held to SQLite itself, in-process (no server): every statement in its corpus (about 4,400 rows, keyword probes included) is prepared on SQLite 3.55 (the official WASM build) and 3.39 (sql.js), and the parser accepts a text exactly when either version's grammar does, with SQLite's error positions and its parse-time checks' messages (`pnpm oracle:sqlite`). The printer is held to it too (above), and the script splitter to `sqlite3_complete` and the real 3.55 CLI.

### SQLite compared with node-sql-parser

`test/sqlite-coverage.ts` is a battery of 181 statements in the forms schema import meets: Prisma, Drizzle, Django, Rails, knex and Sequelize migrations and queries, sqlite3 `.dump` output, and hand-written SQL. @parser-kit/sql accepts all 181; node-sql-parser 5.1.0 in its Sqlite mode accepts 65. Every statement node-sql-parser accepts, @parser-kit/sql accepts too. "Accepts" only means "parses without throwing".

| Area | Statements | Both | @parser-kit/sql only |
|---|---:|---:|---:|
| tables and indexes | 31 | 12 | 19 |
| virtual tables | 5 | 0 | 5 |
| ALTER/DROP | 13 | 6 | 7 |
| queries | 35 | 14 | 21 |
| views | 7 | 5 | 2 |
| DML | 23 | 9 | 14 |
| upserts | 9 | 0 | 9 |
| triggers | 7 | 5 | 2 |
| pragmas and session | 35 | 2 | 33 |
| dumps | 16 | 12 | 4 |

### sqlite3 .dump corpus

`test/sqlite/fixtures/dump/` holds the real sqlite3 3.55 CLI's `.dump` of four databases: ORM-style tables and rows, views and triggers with partial and expression indexes, generated columns, STRICT and WITHOUT ROWID tables, FTS5 and R*Tree tables with their shadow tables, and the Chinook sample schema. Each parses whole through `parseScript`, every statement prints and parses back to the same tree, and `format` keeps every comment; the oracle runs each dump and its formatted text on SQLite 3.55 and checks they build the same database.

### SQLite: not yet supported

- **Optional-build syntax:** `ORDER BY` and `LIMIT` on UPDATE and DELETE (`SQLITE_ENABLE_UPDATE_DELETE_LIMIT`) and `WITHIN GROUP` (`SQLITE_ENABLE_ORDERED_SET_AGGREGATES`) are refused, as the stock builds refuse them.
- **A target version:** the parser reads the union of 3.55 and 3.39; there is no option to accept only one version's syntax. Versions before 3.39 are read as far as their syntax is a subset.
- **libSQL and SQLCipher** extensions, and the CLI's heredoc dot-commands and `.if` blocks (read one line at a time).
- The parser checks syntax only: what SQLite refuses after parsing (an unknown table, column, function or module) parses.

## SQL Server coverage

### SQL Server: what's supported

SQL Server 2022, and what 2019 accepts: CREATE / ALTER TABLE and CREATE INDEX (IDENTITY, computed and PERSISTED columns, CLUSTERED / NONCLUSTERED keys and indexes with INCLUDE, WHERE and WITH options, temporal tables and periods, masking, storage `ON` and TEXTIMAGE_ON, every ALTER TABLE action SSMS writes); SELECT (TOP, INTO, every join kind, CROSS / OUTER APPLY, PIVOT / UNPIVOT, TABLESAMPLE, FOR SYSTEM_TIME, table and query hints, GROUP BY with ROLLUP / CUBE / GROUPING SETS, OFFSET … FETCH, set operations, WITH and XMLNAMESPACES, FOR XML / JSON / BROWSE, OPENJSON, OPENXML, OPENQUERY and OPENROWSET); views; INSERT (EXEC included), UPDATE and DELETE with OUTPUT and FROM … JOIN, MERGE and TRUNCATE TABLE; procedures, functions and triggers with their bodies as statement trees; schemas, types (table types too), sequences, synonyms, basic databases, users, roles, logins, GRANT / DENY / REVOKE with their class prefixes; and the procedural statements (DECLARE, SET, IF … ELSE, BEGIN … END, WHILE, labels and GOTO, RETURN, WAITFOR, TRY … CATCH, THROW, RAISERROR, PRINT, EXEC in its forms, EXECUTE AS and REVERT, cursors and transactions). Expressions cover T-SQL's literals (`N'…'`, money, `0x…`), `@variables` and `@@functions`, CAST / CONVERT / PARSE and their TRY_ forms, IIF, CHOOSE, CASE, windows, WITHIN GROUP, JSON_OBJECT / JSON_ARRAY, AT TIME ZONE, COLLATE, NEXT VALUE FOR, ODBC escapes and `::` calls.

It is held to the servers: every row of its oracle corpus (about 9,500, keyword probes included) is sent to SQL Server 2022 and 2019 containers under `SET PARSEONLY ON`, and the parser accepts a batch exactly when either server's parser does (`pnpm oracle:sqlserver`). The printer is held to them too: expressions evaluate alike, queries and DML give the same plan hash and result shape, tables the same catalog, and modules are created from their printed form. The `GO` splitter is held to sqlcmd 18.

### SQL Server compared with node-sql-parser

`test/sqlserver-coverage.ts` is a battery of 141 statements in the forms schema import and everyday scripts meet: SSMS's "Generate Scripts" output, ORM migrations, and hand-written DDL, queries, DML and procedural code. @parser-kit/sql accepts all 141; node-sql-parser 5.1.0 in its TransactSQL mode accepts 55. Every statement node-sql-parser accepts, @parser-kit/sql accepts too. "Accepts" only means "parses without throwing".

| Area | Statements | Both | @parser-kit/sql only |
|---|---:|---:|---:|
| tables and indexes | 29 | 12 | 17 |
| queries | 25 | 12 | 13 |
| expressions | 6 | 3 | 3 |
| types and lexical | 3 | 2 | 1 |
| DML | 12 | 5 | 7 |
| transactions and session | 13 | 5 | 8 |
| utility and maintenance | 16 | 6 | 10 |
| scripts and batches | 9 | 3 | 6 |
| other schema objects | 19 | 5 | 14 |
| roles and privileges | 9 | 2 | 7 |

### SQL Server: not yet supported

- **Statements:** `UPDATE STATISTICS`; SERVER ROLE and APPLICATION ROLE; ALTER DATABASE, and CREATE DATABASE's file and option clauses; DATABASE SCOPED CREDENTIAL, AUDIT SPECIFICATION and ENCRYPTION KEY; ALTER AUTHORIZATION; Service Broker; OPEN / CLOSE SYMMETRIC KEY and MASTER KEY.
- **Row sources:** OPENDATASOURCE and CHANGETABLE.
- **CLR:** CLR types and modules (`EXTERNAL NAME`).
- **Forms:** the implicit EXEC (a procedure name alone as a batch's first statement) and natively compiled modules' BEGIN ATOMIC.
- **sqlcmd:** its `:` commands and `$(var)` substitution, and its `exit`, `quit`, `reset`, `ed` and `!!` lines, are refused (`diagnoseScript` reads on past all but `exit` and `quit`).
- **Other platforms:** Azure SQL Database, Synapse and Fabric syntax, and SQL Server 2025's additions.
- The parser checks syntax only: what the server refuses while compiling (an unknown table, column or type) parses.

## Benchmarks

Three bench files compare @parser-kit/sql's PostgreSQL parsing with node-sql-parser 5.1.0 in PostgreSQL mode, and a fourth (`stringify.bench.ts`) its printing with `sqlify`; `mysql.bench.ts`, `sqlite.bench.ts` and `sqlserver.bench.ts` do both for MySQL, SQLite and SQL Server (below). **Every head-to-head group uses only input both parsers accept,** except the malformed-input group, whose inputs both parsers reject. `postgres.workloads.bench.ts` checks this at load time and refuses to run if either parser rejects a workload. PostgreSQL syntax that node-sql-parser rejects (`DELETE … RETURNING`, `FOR UPDATE SKIP LOCKED`, `ALTER TABLE … RENAME COLUMN`, …) is left out of the comparisons. A real application's SQL would include some of it.

### Real-world workloads (`postgres.workloads.bench.ts`)

| Workload | @parser-kit/sql ops/s | mean | node-sql-parser ops/s | mean | Relative |
|---|---:|---:|---:|---:|---|
| OLTP mix: 16 statements, one `parse` call each | 1,052–1,185 | 0.84–0.95 ms | 255–290 | 3.45–3.92 ms | @parser-kit/sql 3.9–4.2× faster |
| Analytics report: 2 CTEs, 3 window functions, 3 joins, `CASE` | 1,344–1,795 | 0.56–0.74 ms | 494–562 | 1.78–2.02 ms | @parser-kit/sql 2.4–3.6× faster |
| Migration script: 19 DDL statements in one 1.6 KB file | 1,404–1,619 | 0.62–0.71 ms | 311–409 | 2.45–3.22 ms | @parser-kit/sql 4.0–4.5× faster |
| Bulk `INSERT`: 10,000 rows of 5 values, 406.5 KB | 3.55–3.89 | 257–282 ms | 2.85–3.35 | 299–351 ms | @parser-kit/sql 1.1–1.3× faster |
| Wide `SELECT`: 1,000 columns, 21.3 KB | 52.5–70.9 | 14.1–19.0 ms | 16.0–21.0 | 47.6–62.4 ms | @parser-kit/sql 3.2–3.4× faster |
| Malformed input: 8 statements, every one throws | 4,267–4,917 | 0.20–0.23 ms | 543–806 | 1.24–1.84 ms | @parser-kit/sql 5.4–7.9× faster |

The bulk `INSERT` is the closest workload. Nearly all of that input is literals and commas, so the work is per token. @parser-kit/sql costs roughly 26–28 µs per 5-value row at 10,000 rows. Malformed input shows the widest gap.

### Statement corpus and large files

| Group | @parser-kit/sql ops/s | node-sql-parser ops/s | Relative |
|---|---:|---:|---|
| Whole shared corpus (28 statements) | 725–950 | 204–261 | 3.2–3.6× |
| `select` (5) | 5,496–8,717 | 1,735–2,607 | 3.1–3.3× |
| `select-adv` (4) | 5,406–7,139 | 1,302–1,730 | 4.0–5.5× |
| `cte` (2) | 14,091–16,680 | 4,509–6,380 | 2.6–3.7× |
| `dml` (4) | 6,064–7,168 | 2,770–3,569 | 2.0–2.6× |
| `ddl` (6) | 4,009–5,747 | 939–1,568 | 3.7–4.3× |
| `expr` (7) | 3,275–5,041 | 813–1,327 | 3.4–5.7× |
| 64 KB file (1,722 statements) | 16.9–19.5 | 4.05–6.13 | 2.8–4.8× |
| 256 KB file (6,889 statements) | 5.04–5.09 | 1.38–1.53 | 3.3–3.7× |
| 1 MB file (27,557 statements) | 0.95–1.34 | 0.30–0.37 | 3.0–3.9× |
| pagila schema dump (388 statements) | 49.4–59.4 | — | @parser-kit/sql only |

"Relative" is @parser-kit/sql's speed-up over node-sql-parser. `postgres.large.bench.ts` also has a group for @parser-kit/sql alone that parses the pagila schema dump statement by statement. node-sql-parser rejects most pg_dump DDL, so there is no comparison.

### MySQL (`mysql.bench.ts`)

`mysql.parse` against node-sql-parser 5.1.0 in MySQL mode, on the coverage battery's statements both accept (by area) and the statements of 8.4's mysqldump of the tables schema both accept; and `mysql.stringify` against `sqlify`, each printing its own parser's AST. Two runs on the machine below (the mysqldump group, one); the committed baseline is the second:

| Group | @parser-kit/sql ops/s | node-sql-parser ops/s | Relative |
|---|---:|---:|---|
| queries | 620–867 | 238–305 | 2.6–2.8× faster |
| dml | 1,203–1,229 | 403–441 | 2.7–3.1× faster |
| tables and indexes | 631–747 | 300–347 | 2.1–2.2× faster |
| session | 4,645–5,914 | 1,905–2,345 | 2.4–2.5× faster |
| ddl | 888–1,100 | 454–561 | 1.6–2.4× faster |
| accounts | 5,923–10,387 | 3,249–4,988 | 1.8–2.1× faster |
| mysqldump statements | 232 | 156 | 1.5× faster |
| stringify (compact) vs sqlify | 1,201–1,464 | 1,091–1,858 | 1.3× slower to 1.1× faster |
| stringify (width 80) vs sqlify | 810–1,293 | 1,091–1,858 | 1.3–1.4× slower |

Printing is about level with `sqlify`, which writes one line from its own AST, while `stringify` lays out a document for the width and backticks and checks every name.

### SQLite (`sqlite.bench.ts`)

`sqlite.parse` against node-sql-parser 5.1.0 in Sqlite mode, on the coverage battery's statements both accept, by area; and `sqlite.stringify` against `sqlify`, each printing its own parser's AST. Two runs on the machine below; the committed baseline is the second:

| Group | @parser-kit/sql ops/s | node-sql-parser ops/s | Relative |
|---|---:|---:|---|
| tables and indexes | 1,817–2,322 | 1,092–1,199 | 1.7–1.9× faster |
| ALTER/DROP | 8,573–10,710 | 5,007–5,234 | 1.7–2.0× faster |
| queries | 1,876–1,968 | 1,023–1,063 | 1.8–1.9× faster |
| views | 6,372–7,728 | 3,261–3,365 | 1.9–2.4× faster |
| DML | 6,225–6,562 | 2,666–2,731 | 2.3–2.4× faster |
| triggers | 5,603–5,981 | 2,635–2,851 | 2.1× faster |
| pragmas and session | 50,202–52,162 | 28,762–32,345 | 1.6–1.8× faster |
| dumps | 2,812–3,057 | 1,097–1,203 | 2.3–2.8× faster |
| stringify (compact) vs sqlify | 2,059–2,970 | 2,882–3,524 | 1.2–1.4× slower |
| stringify (width 80) vs sqlify | 1,582–1,857 | 2,882–3,524 | 1.8–1.9× slower |
| `parseScript` of the four `.dump` fixtures | 145–153 | — | @parser-kit/sql only |

Parsing is 1.6–2.8× faster than node-sql-parser on every group, and the SQLite parser also accepts all 181 battery statements and mirrors SQLite's parse-time checks, where node-sql-parser accepts 65. Printing is slower than `sqlify`, which writes one line from its own AST, while `stringify` lays out a document for the width and quotes and checks every name; most of its time is in that layout. Printing is the noisiest group here: run warm and interleaved, compact printing is about level with `sqlify` and width 80 about 1.4× slower.

### SQL Server (`sqlserver.bench.ts`)

`sqlserver.parse` against node-sql-parser 5.1.0 in TransactSQL mode, on the coverage battery's statements both accept, by area (the "scripts and batches" rows, which hold `GO` lines, through `sqlserver.parseScript`, whole); and `sqlserver.stringify` against `sqlify`, each printing its own parser's AST. Two runs on the machine below; the committed baseline is the second:

| Group | @parser-kit/sql ops/s | node-sql-parser ops/s | Relative |
|---|---:|---:|---|
| tables and indexes | 4,792–4,906 | 1,028 | 4.7–4.8× faster |
| queries | 4,428–4,617 | 896–1,022 | 4.5–4.9× faster |
| expressions | 18,032–22,559 | 5,485–5,611 | 3.3–4.0× faster |
| types and lexical | 54,991–55,060 | 12,127–12,838 | 4.3–4.5× faster |
| DML | 14,199–16,139 | 2,977–3,646 | 4.4–4.8× faster |
| transactions and session | 41,708–42,774 | 11,223–11,918 | 3.5–3.8× faster |
| utility and maintenance | 14,452–15,201 | 3,353–3,690 | 4.1–4.3× faster |
| other schema objects | 14,067–20,937 | 4,689–5,765 | 3.0–3.6× faster |
| roles and privileges | 71,840–76,322 | 15,636–16,066 | 4.6–4.8× faster |
| `parseScript` of the scripts and batches rows | 10,550–11,041 | 2,969–3,261 | 3.4–3.6× faster |
| stringify (compact) vs sqlify | 6,429–6,477 | 6,760–7,057 | 1.1× slower |
| stringify (width 80) vs sqlify | 5,281–5,444 | 6,760–7,057 | 1.2–1.3× slower |
| `parseScript` of the three fixtures | 356–439 | — | @parser-kit/sql only |

Parsing is 3.0–4.9× faster than node-sql-parser on every group, and the SQL Server parser also accepts all 141 battery statements, where node-sql-parser accepts 55. Printing is slightly slower than `sqlify`, which writes one line from its own AST, while `stringify` lays out a document for the width and checks every name.

### Methodology

- These are [vitest bench](https://vitest.dev/guide/features.html#benchmarking) (tinybench) results: ops/s is iterations of the whole group body per second, and mean is the time per iteration. Each PostgreSQL range covers three runs; the MySQL, SQLite and SQL Server ranges, two.
- Each workload is built once at module load. Generated inputs are deterministic (no `Math.random`), so every run parses identical text.
- Both parsers are called the way an application would call them: `postgres.parse(sql)` against `new Parser().astify(sql, { database: "PostgreSQL" })`, with one `Parser` instance reused.
- **Recorded on:** 2026-12-25 (SQLite: 2026-12-29; SQL Server: 2026-12-30, against `astify(sql, { database: "TransactSQL" })`, on a similar container at 2.30 GHz; SQLite's on the same kind of machine), with Node 22.24.0, vitest 3.2.7 and node-sql-parser 5.1.0. The machine was a shared Linux cloud container with 4 vCPUs (Intel Xeon @ 2.10 GHz) and 15 GB RAM, with nothing else running.
- **The numbers are noisy.** Absolute ops/s move between machines and runs, so compare the ratios, not raw ops/s across runs.

### Running them

From a clone of the repository root:

```sh
pnpm bench                                                               # every bench file
pnpm vitest bench --run packages/sql/bench/postgres.workloads.bench.ts   # just the workloads
pnpm bench:compare                                                       # diff against bench-baseline.json
pnpm bench:save                                                          # re-record bench-baseline.json
pnpm bench:merge packages/sql/bench/sqlite.bench.ts                      # re-record one file's entries only
```

The committed `bench-baseline.json` covers every bench file: the per-construct corpus, the large files, the pagila dump, the workloads and printing (`stringify.bench.ts`), MySQL (`mysql.bench.ts`), SQLite (`sqlite.bench.ts`) and SQL Server (`sqlserver.bench.ts`), each merged in on its own with `pnpm bench:merge`, so the other files' numbers stayed as recorded, as well as the dbml benches and core's renderer. Its PostgreSQL, dbml and core entries are the second of the three runs behind the PostgreSQL tables above, its MySQL entry is the second of the two runs behind the MySQL table (the only one for the mysqldump group), its SQLite entry is the second of the two runs behind the SQLite table, and its SQL Server entry is the second of the two runs behind the SQL Server table, so `bench:compare` shows a delta for every group. The PostgreSQL printing group (`stringify.bench.ts`) was re-recorded on 2026-12-29, after the one-line layout shortcut, by a `bench:merge` run on a similar container (4 vCPUs, Intel Xeon @ 2.30 GHz). Group names carry no counts or measured sizes, so a corpus change keeps their rows. Benchmarks don't run in CI.

## Using with AI coding agents

The [parser-kit repository](https://github.com/DemonHa/parser-kit) is a Claude Code plugin marketplace whose `parser-kit` plugin includes a `parser-kit-sql` skill: it teaches a coding agent the workflow, API and pitfalls of `@parser-kit/sql`, and points it at this README. In Claude Code:

```sh
/plugin marketplace add DemonHa/parser-kit
/plugin install parser-kit@parser-kit
```

For other agents, and for team setup, see [Using with AI coding agents](https://github.com/DemonHa/parser-kit#using-with-ai-coding-agents).

## Contributing

Run everything from the repository root (`pnpm test`, `pnpm types:check`, `pnpm lint`). The repo-wide workflow is in [CONTRIBUTING.md](https://github.com/DemonHa/parser-kit/blob/main/CONTRIBUTING.md). Specific to this grammar:

- **Tests first, at the level the change lives.** New syntax gets a `describe` block in `test/postgres.test.ts` asserting the span-stripped AST with `toEqual`, plus the error message for the nearest malformed input.
- **Follow the [AST conventions](#ast-conventions).** A new field is optional and left out when absent, so trees for input that doesn't use the construct stay byte-identical.
- **Prove new keywords stay unreserved.** PostgreSQL leaves most keywords usable as names, and so does this grammar: only the words in `RESERVED` are refused as bare names. Every feature that matches a new word by value comes with a "keeps … unreserved as names and aliases" test showing the word still works as a column, table and alias (for example `SELECT rows, ordinality FROM t AS rows;`). Don't add to `RESERVED` to make a parse work.
- **Pin observable output in the parity golden.** `parity.test.ts` serialises the full AST, spans included, for every `corpus.ts` row and the `SUPPLEMENTAL` / `MULTI_LINE` / `LEXER_EDGE_CASES` lists in `parity-corpus.ts`, plus `diagnose()` output for `MALFORMED`. New node shapes go in `SUPPLEMENTAL`, not `corpus.ts`. `stringify.test.ts` reads the same rows (and the accepted `pg-coverage.ts` ones), so a new row is round-tripped through the printer too, and a new `corpus.ts` or `SUPPLEMENTAL` row of a printed statement family moves its `stringify.<family>.golden.sql`. The benchmark times the corpus's shared rows, so a new `pg: true` corpus row changes what it measures: `pnpm bench:compare` shows that as a delta until `bench-baseline.json` is refreshed. When output is *meant* to move, regenerate with `pnpm test -- -u` (the `--` matters) and call the diff out in review. Never regenerate to make a refactor pass.
- **Update the coverage battery.** If a change makes a `pg-coverage.ts` statement parse (or stop parsing), `pg-coverage.test.ts` fails with an `expected -> actual` line per moved row. Update the row's bucket, re-print the table with `PG_COVERAGE_REPORT=1`, and update the numbers in this README. Update the "Not yet supported", "Known wrong ASTs" and "Accepted, but PostgreSQL rejects" lists too, and add any input that stops parsing to "Behaviour changes". `libpg-query.differential.test.ts` fails on any corpus input whose acceptance differs from PostgreSQL's and isn't in its `PARSER_DIFFERENCES`, so a statement that starts or stops parsing adds or removes an entry there. The parse-time examples of the "Not yet supported" and "Accepted, but PostgreSQL rejects" lists are pinned the same way by `test/readme-examples.ts`, whose lists generate their entries: delete an item's example there when the item is fixed, and add one for a new parse-time bullet.
- **Update the pg_dump corpus.** If a change makes a dump statement parse (or stop parsing), `pg-dump-corpus.test.ts` fails the same way. Regenerate `pg-dump-corpus.ts` with `PG_DUMP_CORPUS_WRITE=1`, check that no row moved to `fail`, and update the [pg_dump corpus](#pg_dump-corpus) table from `PG_DUMP_CORPUS_REPORT=1`.
