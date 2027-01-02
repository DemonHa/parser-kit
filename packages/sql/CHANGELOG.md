# @parser-kit/sql

## 0.8.0

### Minor Changes

- [#241](https://github.com/DemonHa/parser-kit/pull/241) [`42b6759`](https://github.com/DemonHa/parser-kit/commit/42b6759124350b74a8e10ea3a435b3efef1ba1d9) Thanks [@DemonHa](https://github.com/DemonHa)! - Source spans for where names were written, for tools that point back at the SQL (a query visualizer, an editor's hover): table references' names and aliases, INSERT, UPDATE and DELETE targets, CTE names and INSERT column list entries, in every dialect. An alias object (MySQL, SQLite, SQL Server) and SQLite's located names carry their own `span`; a string field is located by a sub-span of its node's `span`, named after the field (`span.name`, `span.alias`, `span.table`, `span.columns[i]`). PostgreSQL's FROM items and CTEs get a `span`, and MySQL's single-table DELETE target one too. `stripSpans` removes all of them.
  
  Some nodes' `span` therefore carries members beside `start` and `end` (its type is a subtype of `Span`): PostgreSQL's INSERT, UPDATE and DELETE, MySQL's table references, CTEs, INSERTs and multi-table DELETE targets, SQL Server's table references, CTEs and INSERTs. A deep comparison or a serialization of such a span sees them.
  
  Fix: a PostgreSQL statement or query that starts with `WITH` or `(` now spans from that token (a WITH-led query, INSERT, UPDATE, DELETE or MERGE began at its body, a parenthesised query inside its parenthesis), a set operation and a join span their left operand's parentheses, and a query whose parentheses the query rule reads spans them (`CREATE VIEW v AS (SELECT 1)`). MySQL, SQLite and SQL Server already did.

## 0.7.5

### Patch Changes

- [#230](https://github.com/DemonHa/parser-kit/pull/230) [`1827e15`](https://github.com/DemonHa/parser-kit/commit/1827e1537ded1590f2c2c1826391a5b7e56fc485) Thanks [@DemonHa](https://github.com/DemonHa)! - Shorten the npm description to 240 characters so npm no longer cuts it off, with the pitch first: a typed parser, printer and formatter for PostgreSQL, MySQL, SQLite and SQL Server, checked against each database's own parser. The keywords now cover only what ships (printer, formatter, error recovery) and drop `pg`, `sqlite3`, `stringify` and `lexer`.

- [#235](https://github.com/DemonHa/parser-kit/pull/235) [`917b766`](https://github.com/DemonHa/parser-kit/commit/917b76663b1db88787dfb3835de414ebf929efac) Thanks [@DemonHa](https://github.com/DemonHa)! - The README now opens with what the package is, who it is for and what each dialect is checked against, with a CI badge, a dated comparison with other JavaScript SQL parsers and when to pick another one.
- Updated dependencies [[`20a790f`](https://github.com/DemonHa/parser-kit/commit/20a790f17d96fa0464760a182ecb32463a007698), [`1827e15`](https://github.com/DemonHa/parser-kit/commit/1827e1537ded1590f2c2c1826391a5b7e56fc485)]:
  - @parser-kit/core@0.3.4

## 0.7.4

### Patch Changes

- [#216](https://github.com/DemonHa/parser-kit/pull/216) [`000a11b`](https://github.com/DemonHa/parser-kit/commit/000a11b5a3a5e96481d37fe258a60302805836f1) Thanks [@DemonHa](https://github.com/DemonHa)! - PostgreSQL: a string literal's or quoted name's span now covers its quotes and prefix (`'…'`, `E'…'`, `B'…'`, `X'…'`, `N'…'`, `U&'…'` with its `UESCAPE` tail, `$$…$$`, `"…"`), so slicing the source by an expression's span gives its text (`'a'::text` used to slice as `a'::text`). Every CREATE statement's span now starts at `CREATE` (CREATE TABLE, INDEX, SEQUENCE, ROLE and the other targets without `OR REPLACE` used to start at the word after it). Errors pointing at a quoted token point at its opening quote.

## 0.7.3

### Patch Changes

- [#215](https://github.com/DemonHa/parser-kit/pull/215) [`092d3fd`](https://github.com/DemonHa/parser-kit/commit/092d3fd5497171df366b6adf3062507d52d68add) Thanks [@DemonHa](https://github.com/DemonHa)! - Make MySQL's and SQLite's `parseScript` and `diagnoseScript` (and the MySQL `scriptLexer` and SQLite's `diagnose`) linear in the input's size. The MySQL script splitter searched for a NUL from every line to the end of the input, copied a statement's offsets again on each of its lines, rescanned the whole statement (or an open `/*!` comment, as in mysqldump's triggers) on each line to see whether it held only comments, and searched past a backslash command's line for a delimiter, so a 1 MB mysqldump took several seconds and a 5 MB one about two minutes. SQLite's script reader searched the script's line breaks from the first for every statement, and its recovery (`diagnoseScript` and `diagnose`) rebuilt a set of every statement end for every statement that failed. Output is unchanged.

## 0.7.2

### Patch Changes

- [#213](https://github.com/DemonHa/parser-kit/pull/213) [`7bf4b7e`](https://github.com/DemonHa/parser-kit/commit/7bf4b7e33af1741f07b179d1be20790d8e1397e9) Thanks [@DemonHa](https://github.com/DemonHa)! - SQL Server: `diagnoseScript` reads on after a sqlcmd command line (`:setvar`, `:r`, `:on error`, `:connect`, `:out`, `!!`, `ed`, …) instead of losing the rest of the script. The line keeps its error and is skipped, as sqlcmd goes on after running it, so a `sqlpackage /Action:Script` file reads whole; `reset` also drops the pending batch, as sqlcmd does, and `exit`, `quit`, `:exit` and `:quit` still end the script, dropping the batch they stand in. `parseScript` still refuses these lines.

## 0.7.1

### Patch Changes

- [#211](https://github.com/DemonHa/parser-kit/pull/211) [`041df66`](https://github.com/DemonHa/parser-kit/commit/041df660798178b4e3e233fbd10b51a8771171c5) Thanks [@DemonHa](https://github.com/DemonHa)! - Stop MySQL's `diagnose` and `diagnoseScript` from hanging on input that ends inside a versioned comment, such as `SELECT 1 /*!50100 x` or a mysqldump cut off in `/*!50100 PARTITION BY …`. Since 0.5.0 they never returned and used memory until the process ran out (`parse` and `parseScript` threw as they should). They now report "Unterminated versioned comment" once, at the comment's start as `parse` does, and keep the statements before it. `mysql.scriptLexer` likewise threw its first error on every read after it, so a grammar with error recovery built on it never finished; it now throws the error once and then ends.

- [#210](https://github.com/DemonHa/parser-kit/pull/210) [`32c3a65`](https://github.com/DemonHa/parser-kit/commit/32c3a65592d9f230d28745618bcdc3a4db12f80d) Thanks [@DemonHa](https://github.com/DemonHa)! - Load under esbuild bundles, notably Vite's dev server: `import "@parser-kit/sql/postgres"` (and the root and `/postgres/parser` entries) no longer fails with `Cannot read properties of undefined (reading 'first')`, so an `optimizeDeps.exclude` workaround is no longer needed. The fix is in `@parser-kit/core`; every SQL entry and `@parser-kit/dbml` are now checked to load and parse through an esbuild ESM bundle before each release.
- Updated dependencies [[`32c3a65`](https://github.com/DemonHa/parser-kit/commit/32c3a65592d9f230d28745618bcdc3a4db12f80d)]:
  - @parser-kit/core@0.3.3

## 0.7.0

### Minor Changes

- [#208](https://github.com/DemonHa/parser-kit/pull/208) [`32a7cf1`](https://github.com/DemonHa/parser-kit/commit/32a7cf153f703fdf3f8d4aa7ab8e63e9377a3116) Thanks [@DemonHa](https://github.com/DemonHa)! - Add the SQL Server (T-SQL) dialect, on its own subpaths: `@parser-kit/sql/sqlserver` (`sqlserver`: `parse`, `diagnose`, `parseScript`, `diagnoseScript`, `lexer`, `scriptLexer`, `withMode`, `stringify`, `stringifyScript`, `format`) and the parse-only `@parser-kit/sql/sqlserver/parser`. It reads SQL Server 2022, and what 2019 accepts, checked against both servers: CREATE / ALTER TABLE and indexes (IDENTITY, computed and temporal columns, CLUSTERED / NONCLUSTERED keys, storage and options), SELECT (TOP, INTO, APPLY, PIVOT / UNPIVOT, OFFSET … FETCH, FOR XML / JSON, table and query hints), INSERT / UPDATE / DELETE with OUTPUT and FROM … JOIN, MERGE, views, procedures, functions and triggers with their bodies as statement trees, schemas, types, sequences, synonyms, users, roles and logins, GRANT / DENY / REVOKE, and the procedural statements (DECLARE, SET, IF, WHILE, TRY … CATCH, THROW, RAISERROR, EXEC, cursors and transactions). Statements need no `;` between them. `parseScript` reads sqlcmd and SSMS scripts as `GO`-separated batches (`GO n` keeps its count), carrying `SET QUOTED_IDENTIFIER` from batch to batch; `withMode(["QUOTED_IDENTIFIER_OFF"])` reads `"…"` as a string. The printer ends every statement with `;` and brackets names only where they need it; `format` keeps every comment. Not yet supported: `UPDATE STATISTICS`, OPENDATASOURCE, CHANGETABLE, SERVER and APPLICATION ROLE, sqlcmd's `:` commands, CLR types and modules, ALTER DATABASE and CREATE DATABASE's file and option clauses, DATABASE SCOPED CREDENTIAL, AUDIT SPECIFICATION, ENCRYPTION KEY, ALTER AUTHORIZATION, the implicit EXEC, Service Broker, BEGIN ATOMIC, and OPEN / CLOSE SYMMETRIC and MASTER KEY.
  
  The package root (`@parser-kit/sql`) is unchanged: SQL Server is not re-exported there.

## 0.6.1

### Patch Changes

- [#204](https://github.com/DemonHa/parser-kit/pull/204) [`c87d3b5`](https://github.com/DemonHa/parser-kit/commit/c87d3b584263935aec5c29ed4c329511b5f19611) Thanks [@DemonHa](https://github.com/DemonHa)! - Printing at a finite width (`stringify(…, { width: 80 })`, `stringifyScript`, `format`) is faster: a statement that fits on one line is now printed without the full layout pass, for PostgreSQL, MySQL and SQLite alike. The output is unchanged, byte for byte.

## 0.6.0

### Minor Changes

- [#197](https://github.com/DemonHa/parser-kit/pull/197) [`63ee995`](https://github.com/DemonHa/parser-kit/commit/63ee9959f951cfec1f51532209a9163fb1ce4b61) Thanks [@DemonHa](https://github.com/DemonHa)! - Add the SQLite dialect, on its own subpaths: `@parser-kit/sql/sqlite` (`sqlite`: `parse`, `diagnose`, `parseScript`, `diagnoseScript`, `complete`, `lexer`, `scriptLexer`, `stringify`, `stringifyScript`, `format`) and the parse-only `@parser-kit/sql/sqlite/parser`. It reads SQLite 3.55, and what 3.39 accepts: CREATE TABLE (STRICT, WITHOUT ROWID, generated columns), indexes, virtual tables, views, triggers, ALTER and DROP, queries, INSERT / REPLACE with upserts and RETURNING, UPDATE … FROM, DELETE, PRAGMA, transactions, ATTACH and the maintenance statements, checked against SQLite itself. `diagnose` reports one error per failed statement and resumes where `sqlite3_complete` ends it. `parseScript` reads sqlite3 CLI scripts, `.dump` output included: dot-commands are opaque `dotCommand` items and `#` lines are comments. `complete(text)` is SQLite's `sqlite3_complete`. `format` keeps every comment. Names keep their quote style. Printing can rename an unaliased result column, which SQLite names by its text. Not yet supported: what only optional SQLite builds accept (`ORDER BY` / `LIMIT` on UPDATE and DELETE, `WITHIN GROUP`).
  
  The package root (`@parser-kit/sql`) is unchanged: SQLite is not re-exported there.

## 0.5.0

### Minor Changes

- [#194](https://github.com/DemonHa/parser-kit/pull/194) [`35edb2d`](https://github.com/DemonHa/parser-kit/commit/35edb2d45dd4cd3b3a648d3505265d5af4745acc) Thanks [@DemonHa](https://github.com/DemonHa)! - Add the MySQL dialect, on its own subpaths: `@parser-kit/sql/mysql` (`mysql`: `parse`, `diagnose`, `parseScript`, `diagnoseScript`, `lexer`, `scriptLexer`, `stringify`, `stringifyScript`, `format`) and the parse-only `@parser-kit/sql/mysql/parser`. It reads MySQL 8.4, and what 8.0 accepts, as both servers' grammars do: queries, DML, CREATE / ALTER / DROP for tables, indexes, views, databases and triggers, users, roles, GRANT / REVOKE, and the session statements. `mysql.withMode([...])` gives the dialect for another sql_mode (ANSI_QUOTES, PIPES_AS_CONCAT, NO_BACKSLASH_ESCAPES, HIGH_NOT_PRECEDENCE and IGNORE_SPACE change parsing; the other individual modes are accepted). `parseScript` reads scripts as the mysql client runs them (DELIMITER, `\g`, `\G` and the other client commands), mysqldump output included, and `format` keeps comments and versioned comments. Not yet supported: stored procedures, functions and events (a dump that holds them reads through `diagnoseScript`), and TABLESPACE, LOGFILE GROUP, SERVER, ALTER INSTANCE, RESOURCE GROUP and SPATIAL REFERENCE SYSTEM DDL.
  
  The package root (`@parser-kit/sql`) is unchanged: it exports `postgres` and `NotPrintableError` only, and MySQL is not re-exported there. `NotPrintableError` is one class for every dialect.
  
  The build's `package.json` stubs now declare `sideEffects: false`, so a bundler drops an entry nothing is used from (a bare `import "@parser-kit/sql/postgres"` bundles to nothing).

## 0.4.0

### Minor Changes

- [#163](https://github.com/DemonHa/parser-kit/pull/163) [`3f6b48d`](https://github.com/DemonHa/parser-kit/commit/3f6b48de566884555672cef05639bfff918b01c4) Thanks [@DemonHa](https://github.com/DemonHa)! - Read a bare `current_schema`, `current_catalog` or `system_user` in an expression as PostgreSQL does, as its function: a `sqlValueFunction` node (`{ kind: "sqlValueFunction", name: "current_schema" }`), printed upper case (`CURRENT_SCHEMA`). `SqlValueFunctionName` gains the three names.
  
  **Breaking. Migrating from 0.3.0:**
  
  - A tree that matched `{ kind: "name", parts: ["current_schema"] }` (or `current_catalog`, `system_user`) for the bare word in an expression now sees a `sqlValueFunction` node. That includes element positions, bare or parenthesised:
    - `ON CONFLICT (current_schema)` gives an `inference` element rather than a `target` column;
    - a `CREATE INDEX` / `EXCLUDE` / `CREATE STATISTICS` element or a partition key is an expression element rather than a column, and a wholly parenthesised index, `EXCLUDE` or statistics element loses its `parens: true` name for an unmarked `sqlValueFunction` (partition keys never carried the marker).
  - The printed case changes: `current_schema` prints `CURRENT_SCHEMA`, and as an element `(CURRENT_SCHEMA)` (`ON CONFLICT ((CURRENT_SCHEMA))`).
  - Unchanged: a quoted `"current_schema"` (a `name` with `quoted: true`, the column), `current_schema()`, `current_schema.t`, a `SET` value `current_schema` (the word), and typed literals. A hand-built unmarked `name` of these words in an expression still prints bare and reads back as the function, which 0.2.0 already documented as its meaning.

- [#159](https://github.com/DemonHa/parser-kit/pull/159) [`94ca3f6`](https://github.com/DemonHa/parser-kit/commit/94ca3f68fdc1cba64ee443efcb1dd103aeead0c2) Thanks [@DemonHa](https://github.com/DemonHa)! - Read the rows after a psql `\copy … from stdin` meta-command in scripts. psql reads them from the script itself, as it does after `COPY … FROM stdin;`, and also after `\copy … from stdout`.
  
  - `parseScript` / `diagnoseScript` put the rows on the `psqlMeta` item's new `data?: string`, verbatim, up to the `\.` line, as `Copy.data`. A line takes rows as psql's `\copy` reads it: an optional `binary`, a table with at most one `.` part, an optional column list, then `from stdin` or `from stdout`, unquoted and in any case. `\copy (query) …` takes none.
  - `stringifyScript` and `format` print the rows after the line, ended by `\.`. A hand-built `\copy … from stdin` item with no `data` now prints an empty `\.` block, as a `COPY … FROM STDIN` does, and `data` on any other meta-command throws a `TypeError`.
  - A script whose `\copy … from stdin` line isn't followed by rows ended by a `\.` line is now an error (`COPY data is not terminated by a "\." line`), since psql reads the rest of the script as its rows. Those lines used to parse as SQL.

- [#161](https://github.com/DemonHa/parser-kit/pull/161) [`d88a515`](https://github.com/DemonHa/parser-kit/commit/d88a5150d9dd095c18d0c9cfda56c1f2e826d6ea) Thanks [@DemonHa](https://github.com/DemonHa)! - Reject more of what PostgreSQL 17's grammar rejects:
  
  - **Option lists** now take what PostgreSQL's list of each kind takes.
    - Storage parameters (`WITH (…)`, `SET (…)`, `RESET (…)`, an opclass's `(…)`) need `=` before a value and take no list value.
    - Publication, subscription and constraint `WITH (…)` lists take the same rule, and no namespace.
    - `COPY` and utility options (`EXPLAIN`, `VACUUM`, `ANALYZE`, `CLUSTER`, `REINDEX`) take no `=` and no namespace.
    - Only `COPY` takes a bare `*` and a value list, and its list holds words and strings only.
  - **A hash partition bound's `MODULUS` / `REMAINDER`** must be an unsigned integer constant (no `4.0`, `+4`, `-0` or `MODULUS = 4`). An array bound must be an integer constant (no `int[5.]`).
  - **An empty column list** (`USING ()`, `PRIMARY KEY ()`, `UNIQUE ()`, `FOREIGN KEY ()`, `REFERENCES p ()`, `INCLUDE ()`, a view's, a CTE's or `GRANT`'s `()`) is rejected.
  - **`CREATE INDEX IF NOT EXISTS`** needs an index name, and **`CREATE OR REPLACE MATERIALIZED VIEW`** is rejected.
  - **`CREATE AGGREGATE agg () (…)`** is rejected: PostgreSQL spells a zero-argument aggregate `(*)`. A `CREATE AGGREGATE` with no arguments and no `ORDER BY` now always prints in the old style (`agg (BASETYPE = int, …)`), a hand-built one included, rather than as `agg()`.
  - **A bare `*` in a call** must be the only argument, with no `ORDER BY` (`f(a, *)`, `f(*, a)` and `count(* ORDER BY a)` are rejected).
  - **`operator(x)` where an operand starts** is read as PostgreSQL reads it, as `OPERATOR(op)`, so a non-operator inside is rejected (`SELECT operator(x)`). It stays a call in an index, exclusion, partition or statistics element, an `ON CONFLICT` target and a `FETCH FIRST` count, and when quoted or qualified.
  - **`()` inside `ROLLUP` / `CUBE`** is rejected; it stays in `GROUPING SETS` and `GROUP BY`.
  
  The README now documents the window frames, type modifiers, index elements and `UESCAPE` spellings PostgreSQL rejects as kept on purpose.

### Patch Changes

- [#164](https://github.com/DemonHa/parser-kit/pull/164) [`25d1e27`](https://github.com/DemonHa/parser-kit/commit/25d1e278690ea41f1a522614398b9f5caae1b575) Thanks [@DemonHa](https://github.com/DemonHa)! - `format` puts a comment written on a later line before a `COPY … FROM STDIN`'s `;` before the statement, where it used to go after the rows, keeping comments in source order. `ROLLUP`, `CUBE` and `GROUPING SETS` elements print with an extra pair of parentheses only where PostgreSQL needs one (`ROLLUP ((a + b) * c)`). A hand-built GRANT, REVOKE or ALTER DEFAULT PRIVILEGES with an `objectType` PostgreSQL has no privilege target for throws a `TypeError`. The README names the `QuotedRole` type and lists the by-design script limits.

## 0.3.0

### Minor Changes

- [#153](https://github.com/DemonHa/parser-kit/pull/153) [`779ad0f`](https://github.com/DemonHa/parser-kit/commit/779ad0fed8ef9534238e942034daf1b2e17d705c) Thanks [@DemonHa](https://github.com/DemonHa)! - Parse ALTER TYPE's attribute actions, and full type spellings as TYPE / DOMAIN objects:
  
  - `ALTER TYPE t ADD ATTRIBUTE a int [COLLATE c] [CASCADE | RESTRICT], DROP ATTRIBUTE [IF EXISTS] b …, ALTER ATTRIBUTE c [SET DATA] TYPE text …` as a list, with new `addAttribute`, `dropAttribute` and `alterAttributeType` action kinds.
  - `ALTER TYPE t RENAME ATTRIBUTE a TO b` (`renameAttribute`) and `ALTER TYPE t SET (property = value, …)` (`setDefinition`), each standing alone, as in PostgreSQL.
  - A full type spelling after TYPE or DOMAIN in `DROP`, `COMMENT ON`, `SECURITY LABEL ON` and `ALTER EXTENSION ADD | DROP`: `int[]`, `double precision`, `character varying(5)`, `setof int`. It is a `ColType`, in the object's `type` (with no `name`) or in DROP's new `types` list (`null` for a plain name). A typed DROP item's `names` entry is `[]`. Plain dotted names keep their trees.
  - `DROP TYPE setof CASCADE` (or `RESTRICT`) now reads as PostgreSQL reads it: dropping SETOF of a type named `cascade`, with no behavior.
  
  **Breaking. Migrating from 0.2.0:**
  
  - `alterType.action` is now `alterType.actions`, an array that is never empty. Read `actions[0]` where you read `action`; only the attribute actions come more than one at a time.
  - `DROP TYPE` / `DROP DOMAIN` items may have an empty `names` entry, with the type in `types`.

- [#157](https://github.com/DemonHa/parser-kit/pull/157) [`612d883`](https://github.com/DemonHa/parser-kit/commit/612d88326d034088ae186451d6bdce70071b7d3a) Thanks [@DemonHa](https://github.com/DemonHa)! - Parse the long-tail `ALTER` actions on the generic ALTER, as a new exported `AlterObjectAction` (the `alterObject.action` union, widened):
  
  - `ALTER EVENT TRIGGER … ENABLE [REPLICA | ALWAYS]` and `… DISABLE` (`enable`, `disable`);
  - `ALTER STATISTICS [IF EXISTS] … SET STATISTICS {n | DEFAULT}` (`setStatistics`; IF EXISTS only with it, as in PostgreSQL);
  - `ALTER COLLATION … REFRESH VERSION` (`refreshVersion`);
  - `ALTER OPERATOR … SET (…)` (`setDefinition`);
  - `ALTER OPERATOR FAMILY … ADD item, …` and `… DROP {OPERATOR | FUNCTION} n (types), …` (`addItems`, `dropItems` with a new exported `OpFamilyDropItem`);
  - `ALTER TEXT SEARCH CONFIGURATION … ADD | ALTER | DROP MAPPING …` (`addMapping`, `alterMapping`, `replaceMapping`, `dropMapping`);
  - `ALTER TEXT SEARCH DICTIONARY … (…)` (`definition`).
  
  An exhaustive `switch` over `alterObject.action` needs the new cases.

- [#144](https://github.com/DemonHa/parser-kit/pull/144) [`66092ad`](https://github.com/DemonHa/parser-kit/commit/66092ad17766858926ee28ca7b5625c81f02975e) Thanks [@DemonHa](https://github.com/DemonHa)! - `GROUPING SETS` now takes `ROLLUP (…)`, `CUBE (…)` and `GROUPING SETS (…)` nested in it, as PostgreSQL does. This fixes the last known wrong AST: a bare `rollup(a)` / `cube(a)` inside `GROUPING SETS` was parsed as a function call, and is now the nested construct.
  
  **Breaking. Migrating from 0.2.0:**
  
  - `groupingSets.sets` is now `(Expr[] | Exclude<GroupingElement, { kind: "emptyGrouping" }>)[]`. An item is either a grouping, as before (`[a]`, `[a, b]`, `[]` for `()`), or a nested `rollup` / `cube` / `groupingSets` element. Narrow items with `Array.isArray(item)`.
  - `GROUPING SETS (rollup(a))` gives a `rollup` element instead of a `call`. A call there is written in its own parentheses, `GROUPING SETS ((rollup(a)))`, or quoted, `"rollup"(a)`.
  - The `parens` field on a `call` node is removed. A call in that position is always a call now, so the marker carried no information. A hand-built tree whose lone unquoted `rollup` / `cube` call sits among `sets` now prints in its own parentheses, `((rollup(x)))`, so PostgreSQL reads a call rather than the construct.
  - A bare `rollup(…)` / `cube(…)` inside `GROUPING SETS` that goes on as an expression is now rejected: `GROUPING SETS (rollup(a) + 1)`, `cube(b)::int`, `rollup(c) OVER ()`. PostgreSQL rejects these too. In its own parentheses, `(rollup(a) + 1)` still parses.

- [#151](https://github.com/DemonHa/parser-kit/pull/151) [`2474ea8`](https://github.com/DemonHa/parser-kit/commit/2474ea83a7563957bfa94f29a2be2570c8b14c2f) Thanks [@DemonHa](https://github.com/DemonHa)! - Parse more PostgreSQL query and DML spellings:
  
  - `INSERT … VALUES (…)` followed by a set operation or a query tail (`VALUES (1) UNION SELECT 2`, `VALUES (1) LIMIT 1`). The source is then a `select` source holding the query; bare rows stay the `values` source.
  - `JSON_ARRAY` over a parenthesised query that a set operation or tail goes on from (`JSON_ARRAY((SELECT 1) UNION (SELECT 2))`), as the `jsonArrayQuery` node.
  - Indirection straight after a parameter: `$1.f`, `$1.*`, `$1[1].f`. These give the same `fieldSelect` / `subscript` tree as `($1).f`.
  - Any word, reserved included, as an assignment target's field step: `SET c.from = …`, `INSERT INTO t (c.select) …`.
  - A parenthesised DEFAULT (`SET c = (DEFAULT)`, `VALUES ((DEFAULT))`), as the same `default` node.
  - Operator-class options on an `ON CONFLICT` element (`ON CONFLICT (a ops (k = v))`), as the new optional `PartitionKey.opclassOptions`.
  - `OPERATOR(schema.op)` in `ORDER BY … USING` and an exclusion constraint's `WITH`, as the new optional `opSchema` on `OrderItem` and `ExclusionElement`.
  - An exclusion element's operator class, options, `ASC` / `DESC` and `NULLS FIRST | LAST`, as the new optional `opclass`, `opclassOptions`, `dir` and `nulls` on `ExclusionElement`.
  
  The new fields are optional and left out when not written. Existing trees don't change.

- [#158](https://github.com/DemonHa/parser-kit/pull/158) [`9c73909`](https://github.com/DemonHa/parser-kit/commit/9c73909c4b686105697d4979299cf4caeaf19c50) Thanks [@DemonHa](https://github.com/DemonHa)! - Parse the role and routine long tail:
  
  - `ALTER GROUP role {ADD | DROP} USER role, …` and `ALTER GROUP name RENAME TO new`, as a new `alterGroup` statement.
  - `ALTER ROLE … [WITH] USER role, …` (undocumented in PostgreSQL), as the same `role` option CREATE ROLE's `ROLE` / `USER` give, printed as `USER` in ALTER.
  - `CURRENT_USER`, `SESSION_USER` and `CURRENT_ROLE` in `DROP ROLE` / `USER` / `GROUP`.
  - `SUPPORT fn` (CREATE FUNCTION, ALTER FUNCTION / PROCEDURE / ROUTINE) and `TRANSFORM FOR TYPE t, …` (CREATE FUNCTION / PROCEDURE), as new `support` and `transform` function options.
  - Ordered-set aggregate signatures, `a(int ORDER BY int)`, wherever an aggregate is named, as a new optional `orderBy` on `DropSignature`, `createAggregate` and `alterAggregate`. A VARIADIC direct argument needs exactly one VARIADIC aggregated argument, as PostgreSQL requires; differing types are not checked.
  - A routine name PostgreSQL takes though it reserves the word elsewhere (`left`, `join`, …), and any word after a routine name's dot (`pg_catalog.left`), wherever a routine is named.
  - Any word after the dot in a `HANDLER` / `VALIDATOR` / `INLINE` name or a `SUPPORT` name (`HANDLER s.select`).
  
  **Breaking. Migrating from 0.2.0:**
  
  - In `DROP ROLE` / `USER` / `GROUP`, a quoted pseudo-role word (`"current_user"`) now carries `quoted: [true]`. An unmarked `current_user` there is the pseudo-role and prints as `CURRENT_USER`; it used to print quoted. A hand-built tree that meant a role named `current_user` needs `quoted: [true]`.
  - `DROP ROLE none` (or `"none"`) is now rejected, as PostgreSQL rejects it.

- [#155](https://github.com/DemonHa/parser-kit/pull/155) [`6929f5c`](https://github.com/DemonHa/parser-kit/commit/6929f5c59557b8f3c8c0e02e8bda8b11eccefc41) Thanks [@DemonHa](https://github.com/DemonHa)! - Parse `CREATE` / `DROP RULE` and `CREATE` / `DROP TRANSFORM`, the last statements of the coverage battery: @parser-kit/sql now accepts all 610.
  
  - `CREATE [OR REPLACE] RULE name AS ON {SELECT | INSERT | UPDATE | DELETE} TO table [WHERE …] DO [ALSO | INSTEAD] {NOTHING | action | (action; …)}` as a new `createRule` statement. Its `actions` (a new exported `RuleAction` type: a query, INSERT, UPDATE, DELETE or NOTIFY) is `[]` for NOTHING. `DO (SELECT 1) UNION SELECT 2` reads as PostgreSQL reads it.
  - `CREATE [OR REPLACE] TRANSFORM FOR type LANGUAGE lang (FROM SQL WITH FUNCTION f(…), TO SQL WITH FUNCTION g(…))` as a new `createTransform` statement with `fromSql` / `toSql` (a new exported `TransformFunction`).
  - `DROP RULE [IF EXISTS] r ON table` as a `drop` with `table`, and `DROP TRANSFORM [IF EXISTS] FOR type LANGUAGE lang` as a `drop` with `names: []` and new optional `type` and `language` keys.
  - Scripts: a `;` inside a rule's `DO ( …; … )` list doesn't end the statement, for recovery or for COPY framing, as psql frames it. So a rule left with an unclosed `(` takes in the rows of a later `COPY … FROM stdin`, which then lex as SQL. An error inside the list is recovered within it.

- [#152](https://github.com/DemonHa/parser-kit/pull/152) [`36a81e1`](https://github.com/DemonHa/parser-kit/commit/36a81e10c837a4965a40270c444fd167b9c540c5) Thanks [@DemonHa](https://github.com/DemonHa)! - Parse the remaining PostgreSQL SET forms, and ALTER SYSTEM:
  
  - `ALTER SYSTEM SET name {= | TO} value` and `ALTER SYSTEM RESET {name | ALL}`, as a new `alterSystem` statement whose action is an `AlterSystemAction`. Only a parameter name is taken, as PostgreSQL takes it: `ALTER SYSTEM SET TIME ZONE …`, `SET ROLE …` and `FROM CURRENT` are rejected.
  - `SET TIME ZONE INTERVAL(p) 'value'`, as the existing `interval` node with its `precision`.
  - `RESET` among a routine's options, in `CREATE FUNCTION` / `CREATE PROCEDURE` and `ALTER FUNCTION`, as a new `{ kind: "reset" }` `FunctionOption`.
  - `ALTER PROCEDURE` / `ALTER ROUTINE` with `ALTER FUNCTION`'s attributes. These give an `alterFunction` node with a new `routine` field, which only goes with an attribute list. Their `RENAME TO` / `OWNER TO` / `SET SCHEMA` trees don't change.
  - `SET TRANSACTION …` and `SET SESSION CHARACTERISTICS AS TRANSACTION …` in `ALTER ROLE` / `ALTER DATABASE`, as a new `setTransaction` member of `AlterConfigAction`.
  - A trailing `RESTRICT` after an `ALTER FUNCTION` / `PROCEDURE` / `ROUTINE` attribute list, which PostgreSQL ignores. It is dropped.
  
  A new statement kind and new union members can break an exhaustive `switch` at compile time. No existing tree changes.

- [#154](https://github.com/DemonHa/parser-kit/pull/154) [`677b307`](https://github.com/DemonHa/parser-kit/commit/677b307d28ed57c085ca6c6239d0db85f61ccf0a) Thanks [@DemonHa](https://github.com/DemonHa)! - Parse the remaining table, index and sequence actions:
  
  - `ALTER TABLE t ADD [CONSTRAINT c] {UNIQUE | PRIMARY KEY} USING INDEX i [DEFERRABLE …]`, also on `ALTER FOREIGN TABLE`, as a new `IndexConstraint` (`{ kind: "indexConstraint"; name; constraint: "unique" | "primaryKey"; index }` plus the deferral keys) in `addConstraint.constraint`. CREATE TABLE still rejects `UNIQUE USING INDEX`, as PostgreSQL does.
  - `ALTER SEQUENCE s OWNER TO r, SET LOGGED, OPTIONS (…)` as an action list. RENAME, SET SCHEMA and a run of sequence options (`INCREMENT 2 RESTART`) each stand alone, as in PostgreSQL.
  - `[NO] DEPENDS ON EXTENSION e` on `ALTER FUNCTION | PROCEDURE | ROUTINE`, `ALTER TRIGGER`, `ALTER INDEX` and `ALTER MATERIALIZED VIEW`, as a new `dependsOnExtension` action (`no: true` when NO is written).
  - `OPTIONS (ADD | SET | DROP …)` on `ALTER INDEX`, `ALTER [MATERIALIZED] VIEW` and `ALTER SEQUENCE`, as ALTER TABLE's `genericOptions` action.
  
  **Breaking. Migrating from 0.2.0:**
  
  - `alterSequence.action` is now `alterSequence.actions`, an array that is never empty. Read `actions[0]` where you read `action`; only OWNER TO, SET LOGGED / UNLOGGED and OPTIONS come more than one at a time.
  - `addConstraint.constraint` may now be an `indexConstraint`, and the ALTER INDEX / VIEW / FUNCTION / SEQUENCE action unions and `alterObject.action` gain `dependsOnExtension` / `genericOptions`: an exhaustive `switch` over them needs the new cases.

## 0.2.0

### Minor Changes

- [#137](https://github.com/DemonHa/parser-kit/pull/137) [`129fd15`](https://github.com/DemonHa/parser-kit/commit/129fd150df872e3868995b4c2c13f46c39df1f08) Thanks [@DemonHa](https://github.com/DemonHa)! - The AST marks parentheses that change how PostgreSQL reads a statement, as `parens: true`, and `stringify` and `format` keep them, so the printed SQL no longer means something else. Every other tree is unchanged.
  
  - A set-operation operand written in parentheses with its own `WITH`, on either side: `(WITH a AS (…) SELECT …) UNION SELECT …` printed with the `WITH` over the whole query, and `SELECT 0 UNION (WITH b AS (…) SELECT 1 INTERSECT SELECT 2)` with `b` dropped from `SELECT 2`.
  - An index or `EXCLUDE` element written wholly in parentheses around a `COLLATE` (`(c COLLATE "C")`, an expression index), which printed as the column with its own collation; and one around a column (`(x)`), as PostgreSQL's tree has it. `CREATE STATISTICS` gains a `parens` list for a parenthesised column (`(b)`).
  - `GROUPING SETS ((rollup(a)))`, a call to a function named `rollup`, which printed as the ROLLUP construct.
  - `(current_schema)[1]` and `(current_catalog).f` (the functions, subscripted), which printed as quoted columns.

- [#129](https://github.com/DemonHa/parser-kit/pull/129) [`314d352`](https://github.com/DemonHa/parser-kit/commit/314d352a2be36ff42a4b0dae1f637c4c3aa5190e) Thanks [@DemonHa](https://github.com/DemonHa)! - The AST marks quoted spellings that PostgreSQL reads differently from the bare word, and `stringify` and `format` print them as written instead of as the keyword form, which changed what the statement did. Every other tree is unchanged.
  
  - **Roles (breaking for TypeScript).** A role field (`grantees`, `owner`, `authorization`, `grantedBy`, the role lists of DROP OWNED, REASSIGN OWNED (and its `newRole`), policies, role options and ALTER DEFAULT PRIVILEGES, the `ownedBy` of ALTER … ALL IN TABLESPACE, ALTER ROLE's `name`, a user mapping's `user`) is now a `RoleName`: a string as before, or `{ name, quoted: true }` for a role written `"current_user"`, `"current_role"` or `"session_user"`, which is a role of that name rather than the pseudo-role. `GRANT … TO "current_user"` used to print as `TO CURRENT_USER`. Code that reads these fields as `string` must narrow (`typeof role === "string"`). `RoleName` and `QuotedRole` are exported with the other AST types.
  - **Type names.** `DROP TYPE` / `DROP DOMAIN` gain `quoted` (one `true` or `null` per name), and a TYPE or DOMAIN `ObjectRef` (COMMENT ON, SECURITY LABEL, ALTER EXTENSION) gains `quoted: true`, for a quoted keyword type such as `"int"`, which used to print as the built-in `int`. `ColType.quoted` now also marks `"varchar"`, `"numeric"`, `"time"`, `"timestamp"`, `"interval"` and `"json"`.
  - **Configuration parameters.** `generic: true` on SET, SHOW, RESET, a routine's SET and ALTER ROLE / ALTER DATABASE SET / RESET marks a special form's name written as a parameter (`SET "time zone" = 'UTC'`, `SET schema = 'x'`, `RESET "all"`), which used to print as the form (`SET TIME ZONE 'UTC'`, `RESET ALL`).
  - **Names and calls.** `quoted: true` marks a quoted `"system_user"`, `"current_catalog"` or `"current_schema"` name (a column, not the function) and a quoted `"rollup"` / `"cube"` call (a user function, not the GROUPING SETS construct).

### Patch Changes

- [#140](https://github.com/DemonHa/parser-kit/pull/140) [`7da796a`](https://github.com/DemonHa/parser-kit/commit/7da796a861f9322a97b5760773f7513bd22f771a) Thanks [@DemonHa](https://github.com/DemonHa)! - The README's benchmarks are re-measured, as ranges over three runs.

- [#127](https://github.com/DemonHa/parser-kit/pull/127) [`015a39f`](https://github.com/DemonHa/parser-kit/commit/015a39ffcdfd5dbd4c4e7b33b43f499301dd2211) Thanks [@DemonHa](https://github.com/DemonHa)! - Inside `ROLLUP`, `CUBE` and `GROUPING SETS`, an element that starts with a parenthesis and goes on as an expression (`CUBE ((a) + b)`, `ROLLUP ((a + b) * c)`) now parses, as PostgreSQL reads it. It was rejected. A parenthesised element that ends the element (`CUBE ((a, b), (c))`) is still a column group, as before.

- [#139](https://github.com/DemonHa/parser-kit/pull/139) [`689c912`](https://github.com/DemonHa/parser-kit/commit/689c91263bbb5235701a1f559c9105d6a9522679) Thanks [@DemonHa](https://github.com/DemonHa)! - A `GROUPING SETS` grouping that opens with a bare `rollup(…)` or `cube(…)` call but is more than that call (`GROUPING SETS ((rollup(a) + 1))`, `((cube(b)::int))`) keeps its parentheses. Printed without them it opened the ROLLUP / CUBE construct, which PostgreSQL rejects.

- [#124](https://github.com/DemonHa/parser-kit/pull/124) [`8ae9e67`](https://github.com/DemonHa/parser-kit/commit/8ae9e677619d78d2c82a3151de1c24de020c1cc4) Thanks [@DemonHa](https://github.com/DemonHa)! - `nchar varying` is read as one type name, as PostgreSQL reads it: `x::nchar varying(3)` and `CREATE TABLE t (c nchar varying(3))` now parse, and `f(nchar varying)` is one unnamed argument instead of an argument named `nchar` of type `varying`. `postgres.format` counts a bare CR as a line break, as it does an LF and a CRLF, so a script with old-Mac line endings keeps its own-line comments and blank lines, and a bare CR inside a block comment is written as an LF.

- [#136](https://github.com/DemonHa/parser-kit/pull/136) [`d881691`](https://github.com/DemonHa/parser-kit/commit/d881691c7c4aebb6f29cf5196b77c0b91f0973c2) Thanks [@DemonHa](https://github.com/DemonHa)! - A smaller printer: `postgres.stringify`, `stringifyScript` and `format` add about 2 KB less to a bundle (min+gz), with the same output. Along the way, a few statements print so that they read back:
  
  - SET, SHOW and RESET of a parameter named like an `Object.prototype` key: `SET constructor TO 1` threw, and `SHOW constructor` or `RESET "toString"` printed the keyword alone.
  - `ALTER ROLE … SET SESSION AUTHORIZATION "on"` and a routine's `SET SESSION AUTHORIZATION "on"` keep the quotes (they printed `ON`, which doesn't parse there).
  - `ALTER MATERIALIZED VIEW … ALTER COLUMN c SET STATISTICS -0` keeps its `-0`, as ALTER TABLE does.
  - Hand-built SET trees: a multi-part value name, TIME ZONE name or XML OPTION value prints whole, in the generic form.
- Updated dependencies [[`c49fb34`](https://github.com/DemonHa/parser-kit/commit/c49fb3417a2c6238993abff30ec7613e57539b66)]:
  - @parser-kit/core@0.3.2

## 0.1.1

### Patch Changes

- [#106](https://github.com/DemonHa/parser-kit/pull/106) [`ffc46df`](https://github.com/DemonHa/parser-kit/commit/ffc46df63164ee1fc6673539572c6125dd994c5e) Thanks [@DemonHa](https://github.com/DemonHa)! - README: a "Using with AI coding agents" section on installing the parser-kit Claude Code plugin, whose agent skills teach coding agents to use this package.
- Updated dependencies [[`ffc46df`](https://github.com/DemonHa/parser-kit/commit/ffc46df63164ee1fc6673539572c6125dd994c5e)]:
  - @parser-kit/core@0.3.1

## 0.1.0

### Minor Changes

- [#104](https://github.com/DemonHa/parser-kit/pull/104) [`c4c83df`](https://github.com/DemonHa/parser-kit/commit/c4c83df3cf8b5fc79188e0a206d8d0fc39fdeaf6) Thanks [@DemonHa](https://github.com/DemonHa)! - Add `postgres.format(text, options?)`, a text-to-text formatter that keeps comments. It parses a psql script as `parseScript` does and prints it as `stringifyScript` does, taking the same options, and puts every comment back. A comment between statements stays where it was: after the statement's `;` when it starts on the line that statement ends on (unless a `--` comment is already there), otherwise on a line of its own. A comment inside a statement moves to just before that statement, as does any comment on a `COPY … FROM STDIN`'s line but the one `--` comment psql allows after its `;`. One blank line is kept where the source had any. Comments are copied verbatim, except that line endings are written `\n`: inside a block comment any run of CRs before an LF becomes `\n`, and CRs ending a `--` comment are dropped. `format` never changes meaning: the output parses back to the same items, spans aside. It keeps every comment's text and is idempotent. The formatter comes with the `postgres` object of the root and `@parser-kit/sql/postgres` entries, adding about 1 KB minified and gzipped. The parse-only `@parser-kit/sql/postgres/parser` entry doesn't include it. `FormatOptions` is exported from `@parser-kit/sql/postgres`. Parsing is unchanged: the parse lexers report the comments they skip only while `format` runs, and the AST holds none.

- [#79](https://github.com/DemonHa/parser-kit/pull/79) [`0f24cc2`](https://github.com/DemonHa/parser-kit/commit/0f24cc20cb326e25fba97de9728612c4bb4e311d) Thanks [@DemonHa](https://github.com/DemonHa)! - First release of `@parser-kit/sql`: the PostgreSQL 17 grammar that lived in the repo as the `examples/sql-lite` example, now published as a package with a dialect-first API. `postgres.parse(sql)` parses SQL into a span-annotated `Stmt[]` and throws a `ParseError` at the first problem; `postgres.diagnose(sql)` recovers at each `;` and returns `{ ast, errors }`. `postgres.parseScript(text)` and `postgres.diagnoseScript(text)` read whole psql / pg_dump scripts into `ScriptItem[]`, meta-command lines and `COPY … FROM stdin` data included. `postgres.lexer` and `postgres.scriptLexer` tokenize SQL with comments kept, for highlighters. `@parser-kit/sql/postgres` exports the `postgres` object with the AST types (`Stmt`, `Query`, `Expr`, `ScriptItem`, …), `PostgresDialect`, `PostgresTokenType` and `Diagnosis`. The package root exports the same object and types, with the AST types namespaced as `Postgres.Stmt` and so on, so that later dialects (each with its own subpath) can sit beside it without name clashes. Ships as dual ESM/CommonJS with type declarations, and depends on `@parser-kit/core`.

- [#102](https://github.com/DemonHa/parser-kit/pull/102) [`f14acc9`](https://github.com/DemonHa/parser-kit/commit/f14acc9fc451540518df0066a0d525073ac2f48e) Thanks [@DemonHa](https://github.com/DemonHa)! - Add `postgres.stringify` and `postgres.stringifyScript`, which print an AST back as PostgreSQL. `stringify(node, options?)` takes what `postgres.parse` returns, a single statement, an expression or a type, parsed or built by hand, and returns canonical SQL that parses back to the same tree (with `semicolons: "never"`, one statement at a time). By default each statement is written on one line, ended by `;`, with upper-case keywords and names quoted only where they must be. The options are `width` (default `Infinity`; a number such as `80` lays the output out to fit), `indent` (`2`, or a string such as `"\t"`), `keywordCase` (`"upper"` / `"lower"`), `identifierQuote` (`"minimal"` / `"always"`), `semicolons` (`"always"` / `"between"` / `"never"`) and `strings` (`"standard"` / `"escape"`). `stringifyScript(items, options?)` prints `postgres.parseScript`'s items back as a psql script, with meta-command lines and each `COPY … FROM stdin`'s rows. Comments are not kept. `@parser-kit/sql/postgres` also exports the `StringifyOptions`, `StringifyScriptOptions`, `StringifyInput` and `StringifyScriptInput` types, and `NotPrintableError`, which the package root exports too, with the new `PostgresParser` type.
  
  The printer comes with the `postgres` object of the root and `@parser-kit/sql/postgres` entries, about 26 KB minified and gzipped on top of the parser's 57 KB, since an object's methods can't be tree-shaken apart. Bundles that only parse can import the new `@parser-kit/sql/postgres/parser` entry instead: the same object without the printer (typed `PostgresParser`), with the same AST types.

### Patch Changes

- [#85](https://github.com/DemonHa/parser-kit/pull/85) [`8309ba8`](https://github.com/DemonHa/parser-kit/commit/8309ba8c01d6b7c3819e020811fafbc45f0711a3) Thanks [@DemonHa](https://github.com/DemonHa)! - Keep qualified-name parts and numeric literal text in the AST. A call's `name`, a type's `name`, a `RANGE` option's `value` and a configuration parameter's name (`SET` / `SHOW` / `RESET`, `ALTER ROLE` / `ALTER DATABASE … SET | RESET`, and `parameter` on a routine's `SET`) are now `string[]` with one element per part, so `"a.b"(1)` (`["a.b"]`) and `a.b(1)` (`["a", "b"]`) no longer parse to the same tree. A quoted type name that spells a multi-word type (`"double precision"`) carries `quoted: true`. A number now keeps `raw` whenever its decimal text is anything but the plain integer `String(value)` gives back (`1.0`, `1.50`, `5.`, `1e2`), so its PostgreSQL type (`numeric` vs `integer`) and scale survive; a `0x` / `0o` / `0b` integer below 2^53 still has none. Breaking for code written against the `examples/sql-lite` shapes that reads these fields as strings.
- Updated dependencies [[`7ed2825`](https://github.com/DemonHa/parser-kit/commit/7ed2825629a1f8e19fcc3670a3945966d04c4dc8), [`2c0567b`](https://github.com/DemonHa/parser-kit/commit/2c0567b63b3b71d8ec31b8ca7e623c93a9ca46f1), [`87a9cbd`](https://github.com/DemonHa/parser-kit/commit/87a9cbd8e023c43d05ce29e33e7acc939eb3ce3c)]:
  - @parser-kit/core@0.3.0
