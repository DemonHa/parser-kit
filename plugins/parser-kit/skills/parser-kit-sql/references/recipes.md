# @parser-kit/sql recipes

Every block below is a complete module that the parser-kit repo type-checks and runs against the current source. A line ending in `// → value` states what the expression on that line evaluates to, and `// throws: message` the `ParseError` message it throws. The recipes take SQL as a string; read files with your runtime's own API.

## Contents

- [Parse, and handle errors](#parse-and-handle-errors)
- [Editor diagnostics](#editor-diagnostics)
- [The tables a query reads](#the-tables-a-query-reads)
- [Where names were written](#where-names-were-written)
- [Cap the rows a query returns](#cap-the-rows-a-query-returns)
- [A schema from CREATE TABLE statements](#a-schema-from-create-table-statements)
- [Print and format](#print-and-format)
- [psql scripts and pg_dump output](#psql-scripts-and-pg_dump-output)
- [Tokens for highlighting](#tokens-for-highlighting)
- [MySQL](#mysql)
- [SQLite](#sqlite)
- [SQL Server](#sql-server)

## Parse, and handle errors

```ts
import { ParseError } from "@parser-kit/core";
import { postgres, type Stmt } from "@parser-kit/sql/postgres";

const [stmt]: Stmt[] = postgres.parse("SELECT id, name FROM users WHERE id = $1");
stmt?.kind; // → "select"
stmt?.kind === "select" && stmt.where?.kind; // → "binary"

postgres.parse("SELECT 1; SELECT 2;").length; // → 2
postgres.parse("SELECT FROM t WHERE x AND"); // throws: Expected a number or a string or a bit string or a hex string or "true" or "false" or "null" or a parameter or "case" or "exists" or "cast" or "array" or a keyword like "current_date" or "(" or a name but found end of input

try {
  postgres.parse("DELETE FROM WHERE id = 1");
} catch (error) {
  if (!(error instanceof ParseError)) throw error;
  error.msg; // → 'Expected a name but found "where"'
  error.start; // → { row: 1, col: 12 }
  error.message; // → 'Expected a name but found "where" (1:12)'
}
```

## Editor diagnostics

`diagnose` recovers at each `;`, returns every statement it could read and never throws. Positions have a **1-based row and a 0-based column**; editors such as VS Code (and LSP) use 0-based lines.

```ts
import { postgres } from "@parser-kit/sql/postgres";

const { ast, errors } = postgres.diagnose("SELECT 1;\nSELECT FROM WHERE;\nDELETE FROM t WHERE id = 1;");
ast.map((stmt) => stmt.kind); // → ["select", "delete"]

const diagnostics = errors.map((error) => ({
  message: error.msg,
  range: {
    start: { line: error.start.row - 1, character: error.start.col },
    end: { line: error.end.row - 1, character: error.end.col },
  },
}));
diagnostics; // → [{ message: 'Expected a name but found "where"', range: { start: { line: 1, character: 12 }, end: { line: 1, character: 17 } } }]
```

## The tables a query reads

A generic walk visits every node, so subqueries in `WHERE`, `JOIN`s and set-operation arms are covered without a case per node kind. Two traps: names a CTE defines are not tables, and `TABLE name` is a query kind of its own (`tableCmd`).

```ts
import { type Copy, type FromItem, postgres, type Query } from "@parser-kit/sql/postgres";

/** Calls `visit` on every object in the tree that has a `kind`. */
function walk(node: unknown, visit: (node: { kind: string }) => void): void {
  if (Array.isArray(node)) {
    for (const child of node) walk(child, visit);
  } else if (node !== null && typeof node === "object") {
    if (typeof (node as { kind?: unknown }).kind === "string") visit(node as { kind: string });
    for (const child of Object.values(node)) walk(child, visit);
  }
}

type TableRef = Extract<FromItem, { kind: "table" }>;
/** FROM items are the only `kind: "table"` nodes that carry an `alias`. */
const isTableRef = (node: { kind: string }): node is TableRef => node.kind === "table" && "alias" in node;
const isTableCmd = (node: { kind: string }): node is Extract<Query, { kind: "tableCmd" }> => node.kind === "tableCmd";
const isCopy = (node: { kind: string }): node is Copy => node.kind === "copy";

function tablesRead(sql: string): string[] {
  const tables = new Set<string>();
  const cteNames = new Set<string>();
  walk(postgres.parse(sql), (node) => {
    const ctes = (node as { with_?: { name: string }[] | null }).with_;
    for (const cte of ctes ?? []) cteNames.add(cte.name);
    if (isTableRef(node)) tables.add(node.name.join("."));
    if (isTableCmd(node)) tables.add(node.name.join("."));
    // `COPY t TO …` reads its table; `COPY t FROM …` writes it.
    if (isCopy(node) && node.table && node.direction === "to") tables.add(node.table.join("."));
  });
  return [...tables].filter((name) => !cteNames.has(name)).sort();
}

const tables = tablesRead(`
  WITH recent AS (SELECT * FROM orders WHERE created_at > now() - interval '7 days')
  SELECT c.name, sum(r.total) FROM recent r JOIN "Customers" c ON c.id = r.customer_id
  WHERE c.id NOT IN (SELECT customer_id FROM app.blocked)
  GROUP BY c.name
  UNION ALL TABLE archive.totals
`);
tables; // → ["Customers", "app.blocked", "archive.totals", "orders"]
// The walk reaches queries inside other statements too.
tablesRead("explain analyze create table s as select * from a join b using (id)"); // → ["a", "b"]
tablesRead("copy (select * from c) to stdout; copy d to stdout; copy e from stdin"); // → ["c", "d"]
```

These are the tables a statement *reads*: the target of an `INSERT`, `UPDATE`, `DELETE` or `MERGE` (its `table` field), of `CREATE TABLE … AS` and of `COPY … FROM` isn't included unless the statement also reads it. Names come back as written for quoted parts and folded to lower case otherwise. A name qualified with a schema is never a CTE. This sketch drops CTE names everywhere in the input, so a CTE that shadows a real table (`WITH orders AS (SELECT * FROM orders) …`) hides that table too; track CTE scope per query if that matters.

## Where names were written

(since 0.8.0) To underline a table, an alias or a column name in the source, or to rewrite one in place, read its span. Where the name is a string field, its position is a *sub-span* of the node's own `span`, named after the field (`span.name`, `span.alias`, `span.table`, `span.columns[i]`). Where the field is an object (MySQL's, SQLite's and SQL Server's aliases, SQLite's names), the object carries its own `span`. Spans are `{ row, col }` pairs, rows from 1 and columns from 0.

```ts
import type { Span } from "@parser-kit/core";
import { mysql } from "@parser-kit/sql/mysql";
import { postgres } from "@parser-kit/sql/postgres";

/** The text `span` covers in `source`. */
function slice(source: string, span: Span): string {
  const lines = source.split("\n");
  const offset = (p: Span["start"]) => lines.slice(0, p.row - 1).reduce((n, line) => n + line.length + 1, 0) + p.col;
  return source.slice(offset(span.start), offset(span.end));
}

const sql = 'SELECT u.email FROM sales."Users" AS u';
const [select] = postgres.parse(sql);
if (select?.kind !== "select") throw new Error("expected a SELECT");
const [users] = select.from ?? [];
if (users?.kind !== "table") throw new Error("expected a table");
slice(sql, users.span!); // → 'sales."Users" AS u'
slice(sql, users.span!.name!); // → 'sales."Users"'
slice(sql, users.span!.alias!); // → "u"

const insert = "INSERT INTO orders (id, total) VALUES (1, 2)";
const [stmt] = postgres.parse(insert);
if (stmt?.kind !== "insert") throw new Error("expected an INSERT");
slice(insert, stmt.span.table!); // → "orders"
stmt.span.columns!.map((span) => slice(insert, span)); // → ["id", "total"]

// MySQL's alias is an object with a span of its own.
const my = "SELECT * FROM `db`.`t` AS a";
const [query] = mysql.parse(my);
if (query?.kind !== "query" || query.body.kind !== "select") throw new Error("expected a SELECT");
const [t] = query.body.from ?? [];
if (t?.kind !== "table") throw new Error("expected a table");
slice(my, t.span.name!); // → "`db`.`t`"
slice(my, t.alias!.span!); // → "a"
```

A sub-span is the name's own tokens, quotes included, without `ONLY`, `*` or `AS`. The members make such a node's `span` more than `{ start, end }`, so compare spans by their `start` and `end`; `stripSpans` removes them with the span. PostgreSQL's FROM items and CTEs have a `span` of their own too (since 0.8.0).

## Cap the rows a query returns

A tree you change prints back with `stringify`. A set operation keeps its `LIMIT` on the `setOp` node, and that field is optional there, but `null` on a `select`.

```ts
import { type Expr, postgres, type Query, type Stmt } from "@parser-kit/sql/postgres";

const QUERY_KINDS = new Set(["select", "values", "tableCmd", "setOp"]);
const isQuery = (stmt: Stmt): stmt is Query => QUERY_KINDS.has(stmt.kind);

function cap(query: Query, max: number): void {
  const limit = query.limit;
  const keep = limit?.kind === "number" && limit.raw === undefined && limit.value <= max && query.withTies !== true;
  if (keep) return;
  // Parsed trees are typed with spans, so a node put into one needs a span; the printer never reads it.
  const count: Expr = { kind: "number", value: max, span: query.span };
  query.limit = count;
  delete query.withTies;
}

function capRows(sql: string, max: number): string {
  const stmts = postgres.parse(sql);
  for (const stmt of stmts) {
    if (isQuery(stmt)) cap(stmt, max);
    // `COPY (query) TO …` sends the query's rows too.
    else if (stmt.kind === "copy" && stmt.query && isQuery(stmt.query)) cap(stmt.query, max);
  }
  return postgres.stringify(stmts);
}

capRows("select * from t", 100); // → "SELECT * FROM t LIMIT 100;"
capRows("select * from t limit 5", 100); // → "SELECT * FROM t LIMIT 5;"
capRows("select a from t union select a from u order by a", 10); // → "SELECT a FROM t UNION SELECT a FROM u ORDER BY a LIMIT 10;"
capRows("delete from t where id = 1", 10); // → "DELETE FROM t WHERE id = 1;"
// WITH TIES can return more rows than its count, so it is never kept.
capRows("select * from t order by a fetch first 5 rows with ties", 10); // → "SELECT * FROM t ORDER BY a LIMIT 10;"
capRows("copy (select * from t) to stdout", 10); // → "COPY (SELECT * FROM t LIMIT 10) TO STDOUT;"
// EXPLAIN returns a plan and CREATE TABLE AS no rows, so their queries are left alone.
capRows("explain select * from t", 10); // → "EXPLAIN SELECT * FROM t;"
```

`stringify` also takes a tree built from scratch without spans (its input types make `span` optional). `FETCH FIRST n ROWS WITH TIES` (`withTies`) can return more than n rows, so it is replaced too. A `LIMIT $1` or `LIMIT ALL` is replaced too, since it isn't a number at most `max`. A `SELECT … INTO new_table` is capped like any query, which changes what it writes; skip `stmt.into` if that matters. Only the statement's own query is capped (and a `COPY`'s): a query inside `EXPLAIN`, `CREATE TABLE … AS`, `DECLARE … CURSOR` or a CTE is left as written.

## A schema from CREATE TABLE statements

```ts
import { type ColumnDef, postgres } from "@parser-kit/sql/postgres";

const ddl = `
CREATE TABLE app.users (id bigint PRIMARY KEY, email varchar(255) NOT NULL UNIQUE, tags text[]);
CREATE TABLE posts (id serial, user_id bigint REFERENCES app.users (id), body text);
CREATE TABLE events (id bigint, at timestamp(3) with time zone, PRIMARY KEY (id));
CREATE TABLE jobs (id int GENERATED ALWAYS AS IDENTITY, note text);
`;

const SERIAL_TYPES = new Set(["smallserial", "serial2", "serial", "serial4", "bigserial", "serial8"]);

const schema = postgres.parseScript(ddl).flatMap((item) => {
  if (item.kind !== "createTable") return [];
  // A primary key can be a column constraint or a table-level item: count both.
  const tableKey = new Set(item.items.flatMap((entry) => (entry.kind === "primaryKey" ? entry.columns : [])));
  const columns = item.items
    .filter((entry): entry is ColumnDef => entry.kind === "column")
    .map((column) => ({
      name: column.name,
      // stringify prints a type the way PostgreSQL spells it: `timestamp(3) with time zone`, `numeric(10, 2)`, `text[]`.
      type: postgres.stringify(column.dataType),
      // PostgreSQL also makes serial and identity columns NOT NULL without saying so.
      notNull:
        tableKey.has(column.name) ||
        SERIAL_TYPES.has(column.dataType.name.join(".")) ||
        column.constraints.some((c) => c.kind === "notNull" || c.kind === "primaryKey" || c.kind === "identity"),
    }));
  return [{ table: item.name.join("."), columns }];
});

schema[0]; // → { table: "app.users", columns: [{ name: "id", type: "bigint", notNull: true }, { name: "email", type: "varchar(255)", notNull: true }, { name: "tags", type: "text[]", notNull: false }] }
schema[1]?.columns.map((column) => column.type); // → ["serial", "bigint", "text"]
schema[1]?.columns[0]?.notNull; // → true
schema[3]?.columns.map((column) => column.notNull); // → [true, false]
schema[2]; // → { table: "events", columns: [{ name: "id", type: "bigint", notNull: true }, { name: "at", type: "timestamp(3) with time zone", notNull: false }] }
```

Type names are kept as written, not resolved (`serial` stays `serial`, `int` stays `int`). In the tree a multi-word type is one name element with its arguments apart (`timestamp(3) with time zone` is `name: ["timestamp with time zone"], args: [3]`), so print types with `postgres.stringify` rather than joining the parts.

## Print and format

`stringify` prints a tree as canonical SQL; `format` reformats text and keeps its comments.

```ts
import { postgres, type StringifyOptions } from "@parser-kit/sql/postgres";

const stmts = postgres.parse("select a,b from t where x=1 and y in (1,2,3) order by a");
postgres.stringify(stmts); // → "SELECT a, b FROM t WHERE x = 1 AND y IN (1, 2, 3) ORDER BY a;"

const pretty: StringifyOptions = { width: 30, keywordCase: "lower" };
postgres.stringify(stmts, pretty); // → "select a, b\nfrom t\nwhere x = 1 and y in (1, 2, 3)\norder by a;"

// Print one expression; `semicolons: "never"` leaves out the `;` after statements.
const [select] = stmts;
select?.kind === "select" && select.where && postgres.stringify(select.where); // → "x = 1 AND y IN (1, 2, 3)"
postgres.stringify(stmts, { semicolons: "never" }); // → "SELECT a, b FROM t WHERE x = 1 AND y IN (1, 2, 3) ORDER BY a"

// Comments survive `format`, placed at statement level.
postgres.format("select id, name -- cols\nfrom users where active; /* x */\n\nselect 2"); // → "-- cols\nSELECT id, name FROM users WHERE active; /* x */\n\nSELECT 2;\n"
postgres.format("select from where"); // throws: Expected a name but found "where"
```

## psql scripts and pg_dump output

`parseScript` reads what psql runs: meta-commands become `psqlMeta` items, and a `COPY … FROM stdin` carries its rows in `data`, as does a `\copy … from stdin` `psqlMeta` item (since 0.4.0). `stringifyScript` prints them back.

```ts
import { postgres, type ScriptItem } from "@parser-kit/sql/postgres";

const script = "\\connect app\nCOPY t (a, b) FROM stdin;\n1\tx\n2\ty\n\\.\nSELECT 1;\n";
const items: ScriptItem[] = postgres.parseScript(script);
items.map((item) => item.kind); // → ["psqlMeta", "copy", "select"]
const [meta, copy] = items;
meta?.kind === "psqlMeta" && [meta.command, meta.args]; // → ["connect", "app"]
copy?.kind === "copy" && copy.data; // → "1\tx\n2\ty\n"

postgres.stringifyScript(items); // → "\\connect app\nCOPY t (a, b) FROM STDIN;\n1\tx\n2\ty\n\\.\nSELECT 1;"
postgres.parse(script); // throws: Unexpected character "\"
postgres.diagnoseScript("\\connect app\nSELECT FROM WHERE;\nSELECT 2;").ast.map((item) => item.kind); // → ["psqlMeta", "select"]
```

## Tokens for highlighting

`postgres.lexer` emits every token, comments included; its type is `PostgresTokenType`.

```ts
import { createInputStream } from "@parser-kit/core";
import { postgres, type PostgresTokenType } from "@parser-kit/sql/postgres";

const tokens: { type: PostgresTokenType; text: string }[] = [];
const stream = postgres.lexer.tokenize(createInputStream("SELECT 'a' -- note\nFROM t"));
for (let token = stream.next(); token; token = stream.next()) tokens.push({ type: token.type, text: token.value });
tokens.map((token) => token.type); // → ["ident", "string", "comment", "ident", "ident"]
```

Keywords are `ident` tokens here: the lexer folds identifiers and the grammar tells keywords apart by value. A highlighter needs its own keyword list.

## MySQL

(since 0.5.0) `@parser-kit/sql/mysql`. Names keep their case, and each `withMode` object reads and prints for its own sql_mode.

```ts
import { ParseError } from "@parser-kit/core";
import { mysql, type Stmt } from "@parser-kit/sql/mysql";

const [stmt]: Stmt[] = mysql.parse("SELECT `id`, name FROM `Users` WHERE id = ?");
stmt?.kind; // → "query"
const table = stmt?.kind === "query" && stmt.body.kind === "select" ? stmt.body.from?.[0] : undefined;
table?.kind === "table" && table.name; // → ["Users"]

mysql.diagnose("SELECT 1;\nSELECT FROM WHERE;\nDELETE FROM t WHERE id = 1;").ast.map((s) => s.kind); // → ["query", "delete"]
mysql.parse("SELECT count (*)"); // throws: Expected an expression but found "*"
mysql.withMode(["IGNORE_SPACE"]).parse("SELECT count (*)").length; // → 1

const pipes = mysql.withMode(["PIPES_AS_CONCAT"]);
mysql.stringify(mysql.parse("select 'a' || 'b'")); // → "SELECT 'a' OR 'b';"
pipes.stringify(pipes.parse("select 'a' || 'b'")); // → "SELECT 'a' || 'b';"
mysql.stringify(pipes.parse("select 'a' || 'b'")); // → "SELECT CONCAT('a', 'b');"
mysql.withMode(["STRICT_TRANS_TABLES"]) === mysql; // → true

try {
  mysql.withMode(["ANSI" as never]);
} catch (error) {
  error instanceof ParseError; // → false
  (error as Error).message; // → "Unknown or combined sql_mode name: ANSI"
}
```

Scripts follow the mysql client: `DELIMITER`, `\g` and `\G` are client commands, and `format` keeps comments and whole-statement versioned comments.

```ts
import { mysql } from "@parser-kit/sql/mysql";

const items = mysql.parseScript("DELIMITER ;;\nCREATE TRIGGER t_bi BEFORE INSERT ON t FOR EACH ROW BEGIN\n  SET NEW.a = 1;\nEND;;\nDELIMITER ;\nSELECT * FROM t\\G\n");
items.map((item) => (item.kind === "clientCommand" ? item.command : item.kind)); // → ["delimiter", "createTrigger", "delimiter", "query", "ego"]
mysql.stringifyScript(items); // → "DELIMITER ;;\nCREATE TRIGGER `t_bi` BEFORE INSERT ON `t` FOR EACH ROW BEGIN\n  SET NEW.a = 1;\nEND;;\nDELIMITER ;\nSELECT * FROM `t`\\G\n"

mysql.format("/*!40101 SET NAMES utf8mb4 */;\nselect /*!40001 SQL_NO_CACHE */ a from t; # done\n"); // → "/*!40101 SET NAMES utf8mb4 */;\nSELECT SQL_NO_CACHE `a` FROM `t`; # done\n"

// A dump with a stored procedure: diagnoseScript reports it and reads the rest.
const { ast, errors } = mysql.diagnoseScript("DELIMITER ;;\nCREATE PROCEDURE p() BEGIN SELECT 1; END;;\nDELIMITER ;\nSELECT 2;\n");
ast.map((item) => item.kind); // → ["clientCommand", "clientCommand", "query"]
errors.length; // → 1
```

Bundles that only parse import `@parser-kit/sql/mysql/parser`; tools that print use the full entry's types.

```ts
import type { FormatOptions, MysqlDialect, MysqlScriptPrintOptions, MysqlSqlMode, StringifyInput, StringifyOptions, StringifyScriptInput, StringifyScriptOptions } from "@parser-kit/sql/mysql";
import { mysql as parser, type Diagnosis, type MysqlParser, type MysqlTokenType, type Stmt } from "@parser-kit/sql/mysql/parser";
import { mysql, NotPrintableError } from "@parser-kit/sql/mysql";

const modes: MysqlSqlMode[] = ["ANSI_QUOTES"];
const ansi: MysqlParser = parser.withMode(modes);
"stringify" in ansi; // → false
const result: Diagnosis<Stmt[]> = ansi.diagnose('SELECT "a"');
result.ast.length; // → 1
const token: MysqlTokenType = "ident";
token; // → "ident"

const dialect: MysqlDialect = mysql;
const input: StringifyInput = mysql.parse("select 1");
const options: StringifyOptions = { width: 80, semicolons: "never" };
dialect.stringify(input, options); // → "SELECT 1"
const items: StringifyScriptInput = mysql.parseScript("select 1;");
const scriptOptions: StringifyScriptOptions & MysqlScriptPrintOptions & FormatOptions = { width: 80 };
mysql.stringifyScript(items, scriptOptions); // → "SELECT 1;\n"

// A trigger body prints only for the sql_mode it was read under.
const trigger = mysql.parse("CREATE TRIGGER tr BEFORE INSERT ON t FOR EACH ROW SET NEW.a = 1");
try {
  mysql.withMode(["ANSI_QUOTES"]).stringify(trigger);
} catch (error) {
  error instanceof NotPrintableError && error.kind; // → "rawBody"
}
```

## SQLite

(since 0.6.0) `@parser-kit/sql/sqlite`. Names keep their case and their quote style (`"x"`, `` `x` ``, `[x]`).

```ts
import { ParseError } from "@parser-kit/core";
import { sqlite, type Stmt } from "@parser-kit/sql/sqlite";

const [stmt]: Stmt[] = sqlite.parse('CREATE TABLE "User" (id INTEGER PRIMARY KEY AUTOINCREMENT, [email] TEXT NOT NULL UNIQUE) STRICT');
stmt?.kind; // → "createTable"
stmt?.kind === "createTable" && stmt.name.parts; // → ["User"]
stmt?.kind === "createTable" && stmt.options; // → ["strict"]

// One error per failed statement; the others are kept.
const { ast, errors } = sqlite.diagnose("select 1;\nselect from where;\ninsert into t values (1);");
ast.map((s) => s.kind); // → ["select", "insert"]
errors[0] instanceof ParseError; // → true
sqlite.parse("select 1a"); // throws: unrecognized token: "1a"

sqlite.stringify(sqlite.parse("select [a], `b`, \"c\" from t where x=?1 limit 5, 10")); // → "SELECT [a], `b`, \"c\" FROM t WHERE x = ?1 LIMIT 5, 10;"
// An unaliased result column is named by its text, so printing can rename it.
sqlite.stringify(sqlite.parse("select (a) + (b) from t")); // → "SELECT a + b FROM t;"
```

Scripts follow the sqlite3 CLI: dot-commands are items of their own, `#` lines are comments, and `complete` is SQLite's own `sqlite3_complete`.

```ts
import { sqlite } from "@parser-kit/sql/sqlite";

const dump = "PRAGMA foreign_keys=OFF;\nBEGIN TRANSACTION;\nCREATE TABLE t(a);\nINSERT INTO t VALUES(1);\nCOMMIT;\n.mode csv\n# dropped by the CLI\nselect * from t;\n";
const items = sqlite.parseScript(dump);
items.map((item) => (item.kind === "dotCommand" ? item.text : item.kind)); // → ["pragma", "begin", "createTable", "insert", "commit", ".mode csv", "select"]
sqlite.stringifyScript(items); // → "PRAGMA foreign_keys = OFF;\nBEGIN TRANSACTION;\nCREATE TABLE t (a);\nINSERT INTO t VALUES (1);\nCOMMIT;\n.mode csv\nSELECT * FROM t;"

sqlite.format("-- users\ncreate table t (a int /* key */, b text);\n.mode csv\n# shell comment\nselect a from t; -- done\n"); // → "-- users\n/* key */\nCREATE TABLE t (a int, b text);\n.mode csv\n# shell comment\nSELECT a FROM t; -- done\n"

// A REPL feeds lines until the statement is complete.
sqlite.complete("create trigger t after insert on x begin select 1;"); // → false
sqlite.complete("create trigger t after insert on x begin select 1; end;"); // → true

// diagnoseScript recovers at each statement and dot-command.
sqlite.diagnoseScript("select (;\n.print x\nselect 2;\n").ast.map((item) => item.kind); // → ["dotCommand", "select"]
```

Bundles that only parse import `@parser-kit/sql/sqlite/parser`; tools that print use the full entry's types.

```ts
import type { FormatOptions, SqliteDialect, SqliteFormatOptions, SqliteScriptPrintOptions, StringifyInput, StringifyOptions, StringifyScriptInput, StringifyScriptOptions } from "@parser-kit/sql/sqlite";
import { sqlite as parser, type Diagnosis, type DotCommand, type SqliteParser, type SqliteTokenType, type Stmt } from "@parser-kit/sql/sqlite/parser";
import { NotPrintableError, sqlite } from "@parser-kit/sql/sqlite";

const reader: SqliteParser = parser;
"stringify" in reader; // → false
const result: Diagnosis<Stmt[]> = reader.diagnose("select 1; selec 2;");
result.errors.length; // → 1
const token: SqliteTokenType = "ident";
token; // → "ident"

const dialect: SqliteDialect = sqlite;
const input: StringifyInput = sqlite.parse("select 1");
const options: StringifyOptions = { width: 80, semicolons: "never" };
dialect.stringify(input, options); // → "SELECT 1"
const items: StringifyScriptInput = sqlite.parseScript(".headers on\nselect 1;");
const scriptOptions: StringifyScriptOptions & SqliteScriptPrintOptions & FormatOptions & SqliteFormatOptions = { width: 80 };
sqlite.stringifyScript(items, scriptOptions); // → ".headers on\nSELECT 1;"

// A hand-built dot-command must be one line starting with ".".
const bad: DotCommand = { kind: "dotCommand", text: "mode csv", span: { start: { row: 1, col: 0 }, end: { row: 1, col: 8 } } };
try {
  sqlite.stringifyScript([bad]);
} catch (error) {
  error instanceof NotPrintableError; // → true
}
```

## SQL Server

(since 0.7.0) `@parser-kit/sql/sqlserver`. T-SQL needs no `;` between statements, and a script is a list of `GO`-separated batches.

```ts
import { ParseError } from "@parser-kit/core";
import { sqlserver, type Stmt } from "@parser-kit/sql/sqlserver";

const stmts: Stmt[] = sqlserver.parse("SELECT TOP (10) o.Id FROM dbo.[Order] o WITH (NOLOCK) WHERE o.Total > $100 SELECT 2");
stmts.map((s) => s.kind); // → ["select", "select"]
sqlserver.parse("SELECT id FROM users WHERE"); // throws: Expected an expression but found end of input

// One error per failed statement; reading goes on at the next statement's first word.
const { ast, errors } = sqlserver.diagnose("SELECT 1\nSELECT FROM WHERE\nINSERT INTO t VALUES (1)");
ast.map((s) => s.kind); // → ["select", "insert"]
errors[0] instanceof ParseError; // → true

// Names keep their case; brackets stay only where a name needs them.
sqlserver.stringify(sqlserver.parse("select [Id], [order], [a b] from [dbo].[Order]")); // → "SELECT Id, [order], [a b] FROM dbo.[Order];"
sqlserver.stringify(sqlserver.parse("select 1 select 2"), { semicolons: "between" }); // → "SELECT 1;\nSELECT 2"
```

Schema import from an SSMS "Generate Scripts" script: walk the batches and keep the `createTable` statements.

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
batches.map((batch) => batch.statements.map((s) => s.kind)); // → [["setOnOff"], ["setOnOff"], ["createTable"], ["alterTable"]]
const tables = batches.flatMap((batch) => batch.statements).filter((s): s is CreateTable => s.kind === "createTable");
tables.map((t) => t.name.join(".")); // → ["dbo.Customer"]
tables[0]?.items.map((item) => (item.kind === "column" ? item.name : item.kind)); // → ["Id", "Name", "primaryKey"]
```

Scripts print back with their `GO` lines, and `format` keeps every comment. Procedure and trigger bodies are statement trees.

```ts
import { sqlserver } from "@parser-kit/sql/sqlserver";

const items = sqlserver.parseScript("select 1\ngo 2\nselect 2");
items.map((batch) => batch.go?.count ?? null); // → [2, null]
sqlserver.stringifyScript(items); // → "SELECT 1;\nGO 2\nSELECT 2;"

sqlserver.format("-- users\ncreate table dbo.t (a int /* key */, b nvarchar(max))\ngo\nselect a from dbo.t -- done\ngo 2\n"); // → "-- users\n/* key */\nCREATE TABLE dbo.t (a int, b nvarchar(MAX));\nGO\nSELECT a FROM dbo.t; -- done\nGO 2\n"

const [proc] = sqlserver.parse("CREATE OR ALTER PROCEDURE dbo.usp_Touch @id int AS BEGIN SET NOCOUNT ON; UPDATE dbo.t SET n = n + 1 WHERE id = @id END");
proc?.kind === "createProcedure" && proc.body.map((s) => s.kind); // → ["block"]
sqlserver.stringify(proc!, { width: 80 }); // → "CREATE OR ALTER PROCEDURE dbo.usp_Touch @id int\nAS\nBEGIN\n  SET NOCOUNT ON;\n  UPDATE dbo.t SET n = n + 1 WHERE id = @id;\nEND;"
```

`QUOTED_IDENTIFIER` is ON by default, so `"x"` is a name; `withMode` gives the OFF reading, where it is a string. A `SET QUOTED_IDENTIFIER` in a script switches what follows, as the server does.

```ts
import { sqlserver } from "@parser-kit/sql/sqlserver";

const off = sqlserver.withMode(["QUOTED_IDENTIFIER_OFF"]);
off.stringify(off.parse('select "hello" from t')); // → "SELECT 'hello' FROM t;"
sqlserver.stringify(sqlserver.parse('select "hello" from t')); // → "SELECT hello FROM t;"
const [, second] = sqlserver.parseScript('SET QUOTED_IDENTIFIER OFF\nGO\nSELECT "a"');
second?.statements.map((s) => s.kind); // → ["select"]
sqlserver.withMode([]) === sqlserver; // → true
```

Bundles that only parse import `@parser-kit/sql/sqlserver/parser`; tools that print use the full entry's types.

```ts
import type { Batch, FormatOptions, GoLine, ScriptItem, SqlServerDialect, StringifyInput, StringifyOptions, StringifyScriptInput, StringifyScriptOptions } from "@parser-kit/sql/sqlserver";
import { sqlserver as parser, type Diagnosis, type SqlServerMode, type SqlServerParser, type SqlServerTokenType, type Stmt } from "@parser-kit/sql/sqlserver/parser";
import { NotPrintableError, sqlserver } from "@parser-kit/sql/sqlserver";

const reader: SqlServerParser = parser;
"stringify" in reader; // → false
const mode: SqlServerMode = "QUOTED_IDENTIFIER_OFF";
"stringify" in reader.withMode([mode]); // → false
const result: Diagnosis<Stmt[]> = reader.diagnose("SELECT 1 SELECT FROM");
result.errors.length; // → 1
const token: SqlServerTokenType = "ident";
token; // → "ident"

const dialect: SqlServerDialect = sqlserver;
const input: StringifyInput = sqlserver.parse("select 1");
const options: StringifyOptions = { width: 80, semicolons: "between" };
dialect.stringify(input, options); // → "SELECT 1"
const batches: ScriptItem[] = sqlserver.parseScript("select 1\ngo");
const first: Batch<Stmt> | undefined = batches[0];
const go: GoLine | null | undefined = first?.go;
go === null; // → false
const items: StringifyScriptInput = batches;
const scriptOptions: StringifyScriptOptions & FormatOptions = { width: 80 };
sqlserver.stringifyScript(items, scriptOptions); // → "SELECT 1;\nGO"

// A procedure, function or trigger must be its batch's only statement.
try {
  sqlserver.stringify([...sqlserver.parse("CREATE PROCEDURE p AS SELECT 1"), ...sqlserver.parse("SELECT 2")]);
} catch (error) {
  error instanceof NotPrintableError; // → true
}
```
