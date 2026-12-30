// The SQL Server oracle's module rows (T6b): CREATE [OR ALTER] | ALTER
// PROCEDURE, FUNCTION and TRIGGER, `stmt` rows held to SQL Server 2022 and 2019
// by the union rule (acceptance.test.ts), each a batch of its own. A row with an
// `invalid` answer names the check in its note (`check: …`).
//
// The module check (oracle.test.ts) creates every accepted row, and its printed
// form, in the scratch database after a fixed preamble (tables t and u, the
// table type tt), plus the row's own `setup:`; a row that can't be created
// there says why in `snapshot:` (then both forms must fail alike). Temporary
// procedures (`#p`, `##p`) and ALL SERVER triggers are never created.
//
// T9 parses bodies: the body rows at the end hold each body form to both
// servers (T6b's `pending T9` `sql` rows among them, now `stmt` rows).

import type { StmtRow } from "./oracle-corpus";

type More = Partial<StmtRow>;
const ok = (stmt: string, note: string, more: More = {}): StmtRow => ({ stmt, expect: "accepted", note, ...more });
const no = (stmt: string, note: string, more: More = {}): StmtRow => ({ stmt, expect: "rejected", note, ...more });
/** Refused by a check the servers make while parsing: the parser leaves it to them. */
const check = (stmt: string, what: string, more: More = {}): StmtRow => ({
  stmt,
  expect: "accepted",
  note: `check: ${what}`,
  ...more,
});
/** Refused by a check the servers make, which the parser makes too (`parserCheck`). */
const refused = (stmt: string, what: string, errors: number[], more: More = {}): StmtRow => ({
  stmt,
  expect: "rejected",
  parserCheck: true,
  errors,
  note: `check: ${what}`,
  ...more,
});

export const MODULE_ROWS: readonly StmtRow[] = [
  // --- procedures: names and forms ---
  ok("CREATE PROCEDURE p AS SELECT 1", "procedure: the plain form"),
  ok("CREATE PROC p AS SELECT 1", "procedure: PROC"),
  ok("CREATE OR ALTER PROC p AS SELECT 1", "procedure: CREATE OR ALTER"),
  ok("ALTER PROC p AS SELECT 1", "procedure: ALTER"),
  ok("create proc dbo.p as select 1", "procedure: lower case, a schema"),
  ok("CREATE PROC .p AS SELECT 1", "procedure: an empty schema part"),
  ok("CREATE PROC #p AS SELECT 1", "procedure: a temporary procedure"),
  ok("CREATE PROC ##p AS SELECT 1", "procedure: a global temporary procedure"),
  ok("CREATE PROC [select] AS SELECT 1", "procedure: a bracketed reserved word"),
  ok("CREATE PROC status AS SELECT 1", "procedure: a non-reserved keyword, bare"),
  ok("CREATE PROC [1a] AS SELECT 1", "procedure: a name starting with a digit"),
  ok("CREATE PROC [a]]b] AS SELECT 1", "procedure: a name holding ]"),
  ok("CREATE PROC [a.b c] AS SELECT 1", "procedure: a name holding a dot and a space"),
  ok('CREATE PROC "p q" AS SELECT 1', "procedure: a double-quoted name"),
  ok("CREATE PROC go AS SELECT 1", "procedure: a procedure named go"),
  ok("CREATE PROC [as] AS SELECT 1", "procedure: a procedure named as"),
  ok("CREATE PROC p ;2 AS SELECT 1", "procedure: a group number", { setup: "CREATE PROC p AS SELECT 1" }),
  ok("CREATE PROC p; 2 @a int AS SELECT 1", "procedure: a group number then a parameter", {
    setup: "CREATE PROC p AS SELECT 1",
  }),
  ok("CREATE PROC p AS", "procedure: an empty body"),
  ok("CREATE PROC p AS BEGIN SELECT 1 END SELECT 2", "procedure: the body runs to the batch's end"),
  ok("CREATE PROC p AS SELECT 1 ;", "procedure: a `;` ends the body's last statement"),
  refused("CREATE PROC a.b.c AS SELECT 1", "procedure: no database part (166)", [166]),
  no("CREATE PROC select AS SELECT 1", "procedure: a bare reserved word", { errors: [156] }),
  no("CREATE PROC p", "procedure: no AS", { errors: [102] }),
  no("CREATE PROC AS SELECT 1", "procedure: no name", { errors: [156] }),
  no("CREATE OR PROC p AS SELECT 1", "procedure: OR without ALTER", { errors: [156] }),
  // --- procedure parameters ---
  ok("CREATE PROCEDURE p (@a int, @b int = 1 OUTPUT) AS SELECT 1", "parameters: in parentheses"),
  ok("CREATE PROC p @a int = 1 OUT, @b varchar(10) = 'x' READONLY AS SELECT 1", "parameters: OUT and READONLY", {
    snapshot: "346: READONLY takes a table-valued parameter",
  }),
  ok("CREATE PROC p @a AS int AS SELECT 1", "parameters: AS before the type"),
  ok("CREATE PROC p @a int NULL AS SELECT 1", "parameters: NULL"),
  ok("CREATE PROC p @a int NOT NULL AS SELECT 1", "parameters: NOT NULL", {
    snapshot: "11555: NOT NULL parameters are for natively compiled modules",
  }),
  ok("CREATE PROC p @a int NULL = 1 OUTPUT AS SELECT 1", "parameters: NULL, a default and OUTPUT"),
  ok("CREATE PROC p @t dbo.tt READONLY AS SELECT 1", "parameters: a table type READONLY"),
  ok("CREATE PROC p @c CURSOR VARYING OUTPUT AS SELECT 1", "parameters: a cursor"),
  ok("CREATE PROC p @a [int] AS SELECT 1", "parameters: a bracketed type"),
  ok("CREATE PROC p @select int, @status int, @1 int AS SELECT 1", "parameters: names spelled like keywords"),
  ok("CREATE PROC p @ int AS SELECT 1", "parameters: @ alone"),
  ok("CREATE PROC p @@a int AS SELECT 1", "parameters: a name starting @@"),
  ok(
    "CREATE PROC p @a int = -1, @b money = $5, @c varbinary(2) = 0x1, @d int = NULL, @e varchar(9) = abc AS SELECT 1",
    "parameters: defaults of every literal kind",
  ),
  ok("CREATE PROC p @a int = - 1, @b money = -$1 AS SELECT 1", "parameters: a minus before a number or money"),
  ok("CREATE PROC p @a int = 'x', @b nvarchar(9) = N'x' AS SELECT 1", "parameters: string defaults"),
  ok("CREATE PROC p @a int = DEFAULT AS SELECT 1", "parameters: DEFAULT"),
  ok("CREATE PROC p @a float = 1e3, @b money = $ AS SELECT 1", "parameters: a float and $ alone"),
  ok("CREATE PROC p @a varchar(9) = [x], @b varchar(9) = go AS SELECT 1", "parameters: bare-word defaults"),
  ok("CREATE PROC p @a int = @@ROWCOUNT AS SELECT 1", "parameters: a system function default"),
  check("CREATE PROC p @a int = @b AS SELECT 1", "parameters: an undeclared variable as a default (137)"),
  check("CREATE PROC p @c CURSOR OUTPUT AS SELECT 1", "parameters: a cursor needs VARYING OUTPUT (1051)"),
  refused("CREATE PROC p @a int, @a int AS SELECT 1", "parameters: a name twice (134)", [134]),
  no("CREATE PROC p @a int OUTPUT READONLY AS SELECT 1", "parameters: OUTPUT and READONLY", { errors: [102] }),
  no("CREATE PROC p @a int = 1 NULL AS SELECT 1", "parameters: NULL after the default", { errors: [156] }),
  no("CREATE PROC p @a int VARYING AS SELECT 1", "parameters: VARYING on a scalar", { errors: [102] }),
  no("CREATE PROC p @a int = 1+1 AS SELECT 1", "parameters: an expression default", { errors: [102] }),
  no("CREATE PROC p @a int = (1) AS SELECT 1", "parameters: a parenthesised default", { errors: [102] }),
  no("CREATE PROC p @a int = +1 AS SELECT 1", "parameters: a plus sign", { errors: [102] }),
  no("CREATE PROC p @a int = -abc AS SELECT 1", "parameters: a minus before a word", { errors: [102] }),
  no("CREATE PROC p @a int = -0x1 AS SELECT 1", "parameters: a minus before binary", { errors: [102] }),
  no("CREATE PROC p @a int = CURRENT_TIMESTAMP AS SELECT 1", "parameters: a niladic function", { errors: [156] }),
  no("CREATE PROC p @a int, AS SELECT 1", "parameters: a trailing comma", { errors: [156] }),
  no("CREATE PROC p () AS SELECT 1", "parameters: empty parentheses", { errors: [102] }),
  no("CREATE PROC [a.b] @[x] int AS SELECT 1", "parameters: a bracketed name", { errors: [102] }),
  // --- procedure options ---
  ok("CREATE PROC p WITH RECOMPILE, ENCRYPTION, EXECUTE AS OWNER AS SELECT 1", "procedure options: a list"),
  ok("CREATE PROC p WITH EXECUTE AS 'dbo' FOR REPLICATION AS SELECT 1", "procedure options: EXECUTE AS a string"),
  ok("CREATE PROC p WITH EXECUTE AS N'dbo' AS SELECT 1", "procedure options: EXECUTE AS N'…'"),
  ok("CREATE PROC p WITH EXECUTE AS SELF AS SELECT 1", "procedure options: EXECUTE AS SELF"),
  ok("CREATE PROC p WITH EXECUTE AS CALLER, RECOMPILE AS SELECT 1", "procedure options: EXECUTE AS first"),
  ok("CREATE PROC p WITH RECOMPILE FOR REPLICATION AS SELECT 1", "procedure options: WITH then FOR REPLICATION"),
  ok("CREATE PROC p FOR REPLICATION AS SELECT 1", "procedure options: FOR REPLICATION"),
  refused("CREATE PROC p WITH SCHEMABINDING AS SELECT 1", "procedure options: SCHEMABINDING alone (10796)", [10796]),
  refused("CREATE PROC p WITH FOO AS SELECT 1", "procedure options: an unknown option (195)", [195]),
  refused("CREATE PROC p WITH RECOMPILE, RECOMPILE AS SELECT 1", "procedure options: an option twice (1039)", [1039]),
  no("CREATE PROC p WITH EXECUTE AS dbo AS SELECT 1", "procedure options: EXECUTE AS a bare name", { errors: [102] }),
  no("CREATE PROC p FOR REPLICATION WITH RECOMPILE AS SELECT 1", "procedure options: FOR REPLICATION before WITH", {
    errors: [156, 319],
  }),
  // --- functions ---
  ok("CREATE FUNCTION f() RETURNS int AS BEGIN RETURN 1 END", "function: a scalar function"),
  ok("CREATE FUNCTION f() RETURNS int BEGIN RETURN 1 END", "function: no AS"),
  ok("CREATE OR ALTER FUNCTION dbo.f() RETURNS int AS BEGIN RETURN 1 END", "function: CREATE OR ALTER"),
  ok("ALTER FUNCTION f() RETURNS int AS BEGIN RETURN 1 END", "function: ALTER"),
  ok("CREATE FUNCTION f() RETURNS int AS BEGIN RETURN 1 END;", "function: a `;` after END"),
  ok("CREATE FUNCTION [select]() RETURNS int AS BEGIN RETURN 1 END", "function: a bracketed reserved word"),
  ok("CREATE FUNCTION returns() RETURNS int AS BEGIN RETURN 1 END", "function: a function named returns"),
  ok(
    "CREATE FUNCTION f(@a int = 1, @b AS varchar(10) NULL, @c dbo.tt READONLY) RETURNS int AS BEGIN RETURN 1 END",
    "function: parameters",
  ),
  ok("CREATE FUNCTION f(@returns int) RETURNS int AS BEGIN RETURN 1 END", "function: a parameter named @returns"),
  ok("CREATE FUNCTION f(@a int NOT NULL) RETURNS int AS BEGIN RETURN 1 END", "function: a NOT NULL parameter", {
    snapshot: "11555: NOT NULL parameters are for natively compiled modules",
  }),
  ok("CREATE FUNCTION f(@a int = $) RETURNS int AS BEGIN RETURN 1 END", "function: $ alone as a default"),
  ok("CREATE FUNCTION f() RETURNS varchar(max) AS BEGIN RETURN '' END", "function: varchar(max)"),
  ok("CREATE FUNCTION f() RETURNS dbo.mytype AS BEGIN RETURN 1 END", "function: a user type", {
    snapshot: "2715: the type dbo.mytype doesn't exist",
  }),
  ok(
    "CREATE FUNCTION f(@a int) RETURNS int WITH SCHEMABINDING, ENCRYPTION, RETURNS NULL ON NULL INPUT, EXECUTE AS CALLER, INLINE = OFF AS BEGIN RETURN 1 END",
    "function options: every scalar option",
  ),
  ok(
    "CREATE FUNCTION f(@a int) RETURNS int WITH CALLED ON NULL INPUT AS BEGIN RETURN 1 END",
    "function options: CALLED ON NULL INPUT",
  ),
  ok("CREATE FUNCTION f() RETURNS int WITH INLINE = ON AS BEGIN RETURN 1 END", "function options: INLINE = ON"),
  ok(
    "CREATE FUNCTION f() RETURNS int WITH INLINE = OFF, INLINE = ON AS BEGIN RETURN 1 END",
    "function options: INLINE twice",
  ),
  ok("CREATE FUNCTION f() RETURNS TABLE AS RETURN (SELECT 1 a)", "function: inline, parenthesised"),
  ok("CREATE FUNCTION f() RETURNS TABLE AS RETURN SELECT 1 a", "function: inline, bare"),
  ok("CREATE FUNCTION f() RETURNS TABLE RETURN SELECT 1 a", "function: inline, no AS"),
  ok(
    "CREATE FUNCTION f() RETURNS TABLE WITH SCHEMABINDING AS RETURN SELECT 1 a",
    "function: inline WITH SCHEMABINDING",
  ),
  ok("CREATE FUNCTION f() RETURNS TABLE WITH ENCRYPTION AS RETURN SELECT 1 a", "function: inline WITH ENCRYPTION"),
  ok(
    "CREATE FUNCTION f() RETURNS @t TABLE (a int PRIMARY KEY, b int DEFAULT 1, CHECK (a > 0), INDEX ix (b)) AS BEGIN RETURN END",
    "function: a multi-statement function",
  ),
  ok(
    "CREATE FUNCTION f() RETURNS @select TABLE (a int) AS BEGIN RETURN END",
    "function: a table variable named @select",
  ),
  ok(
    "CREATE FUNCTION f() RETURNS @t TABLE (a int) WITH SCHEMABINDING AS BEGIN RETURN END",
    "function: multi WITH SCHEMABINDING",
  ),
  ok(
    "CREATE FUNCTION f() RETURNS @t TABLE (a int IDENTITY(1,1), c AS a + 1) AS BEGIN RETURN END",
    "table type: IDENTITY and computed",
  ),
  ok(
    "CREATE FUNCTION f() RETURNS @t TABLE (a int, PERIOD FOR SYSTEM_TIME (a, a)) AS BEGIN RETURN END",
    "table type: PERIOD",
    { snapshot: "13504: a period's columns must be datetime2" },
  ),
  ok(
    "CREATE FUNCTION f() RETURNS @t TABLE (a int PRIMARY KEY WITH (FILLFACTOR = 80)) AS BEGIN RETURN END",
    "table type: key options",
  ),
  ok(
    "CREATE FUNCTION f() RETURNS @t TABLE (a int PRIMARY KEY ON [PRIMARY]) AS BEGIN RETURN END",
    "table type: a key ON a filegroup",
  ),
  ok(
    "CREATE FUNCTION f() RETURNS @t TABLE (a int COLLATE Latin1_General_CI_AS, b uniqueidentifier ROWGUIDCOL, c int MASKED WITH (FUNCTION = 'default()')) AS BEGIN RETURN END",
    "table type: COLLATE, ROWGUIDCOL and MASKED",
    { snapshot: "447: COLLATE on an int column" },
  ),
  ok(
    "CREATE FUNCTION f() RETURNS @t TABLE (a datetime2 GENERATED ALWAYS AS ROW START) AS BEGIN RETURN END",
    "table type: GENERATED ALWAYS",
    { snapshot: "13509: a generated column needs a period" },
  ),
  ok(
    "CREATE FUNCTION f() RETURNS @t TABLE (a int INDEX ix) AS BEGIN RETURN END",
    "table type: a column's inline index",
  ),
  ok(
    "CREATE FUNCTION f() RETURNS @t TABLE ([select] int, status int) AS BEGIN RETURN END",
    "table type: columns spelled like keywords",
  ),
  check(
    "CREATE FUNCTION f() RETURNS @t TABLE (a int, INDEX ix CLUSTERED (a) WHERE a > 0) AS BEGIN RETURN END",
    "table type: a filtered index (1900)",
  ),
  no(
    "CREATE FUNCTION f() RETURNS @t TABLE (a int, CONSTRAINT pk PRIMARY KEY (a)) AS BEGIN RETURN END",
    "table type: a named constraint",
    { errors: [156] },
  ),
  no(
    "CREATE FUNCTION f() RETURNS @t TABLE (a int CONSTRAINT d DEFAULT 1) AS BEGIN RETURN END",
    "table type: a named default",
    { errors: [156] },
  ),
  no("CREATE FUNCTION f() RETURNS @t TABLE (a int REFERENCES t(a)) AS BEGIN RETURN END", "table type: REFERENCES", {
    errors: [156],
  }),
  no(
    "CREATE FUNCTION f() RETURNS @t TABLE (a int) ON [PRIMARY] AS BEGIN RETURN END",
    "table type: the table ON a filegroup",
    { errors: [156] },
  ),
  no("CREATE FUNCTION f() RETURNS @t TABLE (a int SPARSE) AS BEGIN RETURN END", "table type: SPARSE", {
    errors: [102],
  }),
  no("CREATE FUNCTION f() RETURNS @t TABLE (a int FILESTREAM) AS BEGIN RETURN END", "table type: FILESTREAM", {
    errors: [102],
  }),
  no(
    "CREATE FUNCTION f() RETURNS @t TABLE (a int IDENTITY NOT FOR REPLICATION) AS BEGIN RETURN END",
    "table type: IDENTITY NOT FOR REPLICATION",
    { errors: [102] },
  ),
  no(
    "CREATE FUNCTION f() RETURNS @t TABLE (a int CHECK NOT FOR REPLICATION (a > 0)) AS BEGIN RETURN END",
    "table type: CHECK NOT FOR REPLICATION",
    { errors: [102] },
  ),
  no(
    "CREATE FUNCTION f() RETURNS @t TABLE (c AS 1 PERSISTED) AS BEGIN RETURN END",
    "table type: only computed columns, PERSISTED",
    { errors: [102] },
  ),
  no("CREATE FUNCTION f() RETURNS @t TABLE (c AS 1) AS BEGIN RETURN END", "table type: only a computed column", {
    errors: [102],
  }),
  ok("CREATE FUNCTION f() RETURNS @t TABLE (a int, c AS a PERSISTED) AS BEGIN RETURN END", "table type: PERSISTED", {
    snapshot: "4936: a table-valued function's computed column can't be persisted (non-deterministic) at creation",
  }),
  ok(
    "CREATE FUNCTION f() RETURNS @t TABLE (a int, c AS 1 PERSISTED NOT NULL) AS BEGIN RETURN END",
    "table type: PERSISTED NOT NULL over a constant",
    { snapshot: "4936: a table-valued function's computed column can't be persisted (non-deterministic) at creation" },
  ),
  no("CREATE FUNCTION f() RETURNS @t TABLE (a int,) AS BEGIN RETURN END", "table type: a trailing comma", {
    errors: [102],
  }),
  refused(
    "CREATE FUNCTION f(@a int OUTPUT) RETURNS int AS BEGIN RETURN 1 END",
    "function: no OUTPUT parameter (181)",
    [181, 178],
  ),
  refused(
    "CREATE FUNCTION f(@a int, @a int) RETURNS int AS BEGIN RETURN 1 END",
    "function: a parameter twice (134)",
    [134, 178],
  ),
  refused(
    "CREATE FUNCTION f(@a cursor) RETURNS int AS BEGIN RETURN 1 END",
    "function: no cursor parameter (5306)",
    [5306, 178],
  ),
  refused("CREATE FUNCTION a.b.c() RETURNS int AS BEGIN RETURN 1 END", "function: no database part (166)", [166, 178]),
  refused(
    "CREATE FUNCTION #f() RETURNS int AS BEGIN RETURN 1 END",
    "function: no temporary function (1074)",
    [1074, 178],
  ),
  refused(
    "CREATE FUNCTION f(@a int) RETURNS int WITH RECOMPILE AS BEGIN RETURN 1 END",
    "function options: no RECOMPILE (195)",
    [195],
  ),
  refused(
    "CREATE FUNCTION f() RETURNS int WITH ENCRYPTION, ENCRYPTION AS BEGIN RETURN 1 END",
    "function options: an option twice (1039)",
    [1039],
  ),
  refused(
    "CREATE FUNCTION f() RETURNS int WITH RETURNS NULL ON NULL INPUT, CALLED ON NULL INPUT AS BEGIN RETURN 1 END",
    "function options: both null-input options (1052)",
    [1052],
  ),
  refused(
    "CREATE FUNCTION f() RETURNS TABLE WITH EXECUTE AS CALLER AS RETURN SELECT 1 a",
    "function options: EXECUTE AS on an inline function (487)",
    [487],
  ),
  refused(
    "CREATE FUNCTION f() RETURNS TABLE WITH RETURNS NULL ON NULL INPUT AS RETURN SELECT 1 a",
    "function options: a null-input option on an inline function (487)",
    [487],
  ),
  refused(
    "CREATE FUNCTION f() RETURNS TABLE WITH INLINE = ON AS RETURN SELECT 1 a",
    "function options: INLINE on an inline function (487)",
    [487],
  ),
  refused(
    "CREATE FUNCTION f() RETURNS @t TABLE (a int) WITH RETURNS NULL ON NULL INPUT AS BEGIN RETURN END",
    "function options: a null-input option on a multi-statement function (487)",
    [487],
  ),
  refused(
    "CREATE FUNCTION f() RETURNS @t TABLE (a int) WITH INLINE = OFF AS BEGIN RETURN END",
    "function options: INLINE on a multi-statement function (487)",
    [487],
  ),
  no(
    "CREATE FUNCTION f() RETURNS int WITH EXECUTE AS SELF, EXECUTE AS OWNER AS BEGIN RETURN 1 END",
    "function options: EXECUTE AS twice",
    { errors: [102] },
  ),
  no("CREATE FUNCTION f RETURNS int AS BEGIN RETURN 1 END", "function: no parentheses", { errors: [102, 178] }),
  no("CREATE FUNCTION f(@a int,) RETURNS int AS BEGIN RETURN 1 END", "function: a trailing comma", {
    errors: [102, 178],
  }),
  no("CREATE FUNCTION f(@a int VARYING) RETURNS int AS BEGIN RETURN 1 END", "function: VARYING", {
    errors: [102, 178],
  }),
  no("CREATE FUNCTION f(@a int = DEFAULT) RETURNS int AS BEGIN RETURN 1 END", "function: DEFAULT as a default", {
    errors: [102, 178],
  }),
  no("CREATE FUNCTION f(a int) RETURNS int AS BEGIN RETURN 1 END", "function: a parameter without @", {
    errors: [102, 178],
  }),
  no("CREATE FUNCTION f() RETURNS cursor AS BEGIN RETURN 1 END", "function: RETURNS cursor", { errors: [156, 178] }),
  no("CREATE FUNCTION f() RETURNS int NULL AS BEGIN RETURN 1 END", "function: NULL after the type", { errors: [156] }),
  no("CREATE FUNCTION f() RETURNS int AS", "function: no body", { errors: [102] }),
  no("CREATE FUNCTION f() RETURNS int AS SELECT 1", "function: a scalar body not BEGIN", { errors: [156] }),
  no("CREATE FUNCTION f() RETURNS int AS RETURN 1", "function: a scalar body RETURN", { errors: [102] }),
  no("CREATE FUNCTION f() RETURNS TABLE AS BEGIN RETURN END", "function: an inline body not RETURN", { errors: [102] }),
  no("CREATE FUNCTION f() RETURNS @t TABLE (a int) AS RETURN", "function: a multi-statement body not BEGIN", {
    errors: [102],
  }),
  // --- triggers ---
  ok("CREATE TRIGGER tr ON t AFTER INSERT AS SELECT 1", "trigger: AFTER INSERT"),
  ok("CREATE TRIGGER tr ON t FOR INSERT, UPDATE, DELETE AS SELECT 1", "trigger: FOR, every DML event"),
  ok(
    "CREATE TRIGGER tr ON t AFTER insert,update AS IF UPDATE(a) SELECT 1",
    "trigger: lower case, IF UPDATE in the body",
  ),
  ok("CREATE TRIGGER tr ON t INSTEAD OF DELETE AS SELECT 1", "trigger: INSTEAD OF"),
  ok("CREATE OR ALTER TRIGGER tr ON t AFTER INSERT AS SELECT 1", "trigger: CREATE OR ALTER"),
  ok("ALTER TRIGGER tr ON t AFTER INSERT AS SELECT 1", "trigger: ALTER"),
  ok("CREATE TRIGGER dbo.tr ON dbo.t AFTER INSERT AS SELECT 1", "trigger: schema-qualified"),
  ok("CREATE TRIGGER tr ON a.b.t AFTER INSERT AS SELECT 1", "trigger: a three-part target"),
  ok("CREATE TRIGGER [on] ON [select] AFTER INSERT AS SELECT 1", "trigger: bracketed keywords", {
    setup: "CREATE TABLE [select] (a int)",
  }),
  ok("CREATE TRIGGER after ON t AFTER INSERT AS SELECT 1", "trigger: a trigger named after"),
  ok("CREATE TRIGGER tr ON [database] AFTER INSERT AS SELECT 1", "trigger: a table named database", {
    setup: "CREATE TABLE [database] (a int)",
  }),
  ok("CREATE TRIGGER tr ON [all] AFTER INSERT AS SELECT 1", "trigger: a table named all", {
    setup: "CREATE TABLE [all] (a int)",
  }),
  ok("CREATE TRIGGER #tr ON t AFTER INSERT AS SELECT 1", "trigger: a name starting with #"),
  ok("CREATE TRIGGER tr ON t AFTER INSERT AS SELECT 1 GO", "trigger: a body ending in a column alias go"),
  ok("CREATE TRIGGER tr ON t AFTER INSERT NOT FOR REPLICATION AS SELECT 1", "trigger: NOT FOR REPLICATION"),
  ok("CREATE TRIGGER tr ON t WITH ENCRYPTION, EXECUTE AS CALLER AFTER INSERT AS SELECT 1", "trigger: options"),
  ok("CREATE TRIGGER tr ON DATABASE FOR CREATE_TABLE, DROP_TABLE AS SELECT 1", "trigger: a database trigger"),
  ok("CREATE TRIGGER tr ON DATABASE AFTER DDL_TABLE_EVENTS AS SELECT 1", "trigger: an event group"),
  ok("CREATE TRIGGER tr ON DATABASE FOR create_table AS SELECT 1", "trigger: an event in lower case"),
  ok("CREATE TRIGGER tr ON ALL SERVER FOR LOGON AS SELECT 1", "trigger: a logon trigger"),
  ok(
    "CREATE TRIGGER tr ON ALL SERVER WITH EXECUTE AS 'sa' FOR CREATE_DATABASE AS SELECT 1",
    "trigger: a server trigger",
  ),
  ok("CREATE TRIGGER tr ON ALL SERVER FOR LOGON, CREATE_DATABASE AS SELECT 1", "trigger: a server trigger's events"),
  check("CREATE TRIGGER tr ON DATABASE FOR FOO_BAR AS SELECT 1", "trigger: an unknown event (1084)"),
  check(
    "CREATE TRIGGER tr ON DATABASE FOR create_table, DDL_DATABASE_LEVEL_EVENTS AS SELECT 1",
    "trigger: an event and its group (1095)",
  ),
  check("CREATE TRIGGER tr ON #t AFTER INSERT AS SELECT 1", "trigger: on a temporary table (167)"),
  refused("CREATE TRIGGER tr ON t AFTER INSERT, INSERT AS SELECT 1", "trigger: an event twice (1034)", [1034]),
  refused(
    "CREATE TRIGGER tr ON DATABASE FOR INSERT AS SELECT 1",
    "trigger: a DML event on a database trigger (1098)",
    [1098],
  ),
  refused(
    "CREATE TRIGGER tr ON database AFTER INSERT AS SELECT 1",
    "trigger: ON database is the keyword (1098)",
    [1098],
  ),
  refused(
    "CREATE TRIGGER dbo.tr ON DATABASE FOR CREATE_TABLE AS SELECT 1",
    "trigger: a database trigger's name has no schema (1094)",
    [1094],
  ),
  refused("CREATE TRIGGER a.b.tr ON t AFTER INSERT AS SELECT 1", "trigger: no database part (166)", [166]),
  refused("CREATE TRIGGER tr ON a.b.c.t AFTER INSERT AS SELECT 1", "trigger: a target of four parts (117)", [117]),
  refused(
    "CREATE TRIGGER tr ON t WITH SCHEMABINDING AFTER INSERT AS SELECT 1",
    "trigger: SCHEMABINDING alone (10796)",
    [10796],
  ),
  refused("CREATE TRIGGER tr ON t WITH RECOMPILE AFTER INSERT AS SELECT 1", "trigger: no RECOMPILE (487)", [487]),
  refused("CREATE TRIGGER tr ON t AFTER INSERT WITH APPEND AS SELECT 1", "trigger: WITH APPEND (195)", [195]),
  refused(
    "CREATE TRIGGER tr ON DATABASE FOR CREATE_TABLE WITH APPEND AS SELECT 1",
    "trigger: WITH APPEND on a database trigger (195)",
    [195],
  ),
  refused(
    "CREATE TRIGGER tr ON DATABASE FOR CREATE_TABLE NOT FOR REPLICATION AS SELECT 1",
    "trigger: NOT FOR REPLICATION on a database trigger (195)",
    [195],
  ),
  no("CREATE TRIGGER tr ON DATABASE INSTEAD OF CREATE_TABLE AS SELECT 1", "trigger: INSTEAD OF on a database trigger", {
    errors: [102],
  }),
  no("CREATE TRIGGER tr ON t AFTER UPDATE INSERT AS SELECT 1", "trigger: events with no comma", { errors: [156] }),
  no("CREATE TRIGGER tr ON t AFTER AS SELECT 1", "trigger: no event", { errors: [156] }),
  no("CREATE TRIGGER tr ON t AFTER [INSERT] AS SELECT 1", "trigger: a bracketed event", { errors: [102] }),
  no("CREATE TRIGGER tr ON DATABASE FOR [CREATE_TABLE] AS SELECT 1", "trigger: a bracketed DDL event", {
    errors: [102],
  }),
  no("CREATE TRIGGER tr ON ALL DATABASE FOR CREATE_TABLE AS SELECT 1", "trigger: ALL DATABASE", { errors: [156] }),
  no("CREATE TRIGGER tr ON all AFTER INSERT AS SELECT 1", "trigger: ON all, bare", { errors: [102] }),
  no("CREATE TRIGGER tr ON [all] server AFTER INSERT AS SELECT 1", "trigger: ON [all] server", { errors: [102] }),
  no(
    "CREATE TRIGGER tr ON t FOR INSERT NOT FOR REPLICATION WITH APPEND AS SELECT 1",
    "trigger: WITH APPEND after NOT FOR REPLICATION",
    {
      errors: [156, 319],
    },
  ),
  no("CREATE TRIGGER tr ON t AFTER INSERT AS", "trigger: an empty body", { errors: [102] }),
  no("CREATE TRIGGER tr ON t AFTER INSERT", "trigger: no AS", { errors: [102] }),
  // --- T9: bodies as statements ---
  no("CREATE FUNCTION f() RETURNS TABLE AS RETURN", "body: RETURN with no query in an inline function", {
    errors: [102],
  }),
  no("CREATE PROC p AS SELEC 1", "body: a misspelt statement in a procedure's body", { errors: [102] }),
  no("CREATE FUNCTION f() RETURNS int AS BEGIN RETURN 1 END SELECT 1", "body: a statement after a function's END", {
    errors: [156],
  }),
  no(
    "CREATE FUNCTION f() RETURNS TABLE AS RETURN SELECT 1 a; SELECT 2",
    "body: a statement after an inline function's query",
    { errors: [156] },
  ),
  no(
    "CREATE FUNCTION f() RETURNS int AS BEGIN RETURN 1 END; SELECT 1",
    "body: a statement after a function's END and `;`",
    { errors: [156] },
  ),
  no(
    "CREATE FUNCTION f() RETURNS TABLE AS RETURN SELECT 1 a SELECT 2",
    "body: a statement after an inline query with no `;`",
    { errors: [156] },
  ),
  no("CREATE PROC p AS SELECT 1 END", "body: a stray END in a procedure's body", { errors: [102] }),
  no("CREATE PROC p AS SELECT 1 ELSE PRINT 1", "body: a stray ELSE in a procedure's body", { errors: [156] }),
  no("CREATE TRIGGER tr ON t AFTER INSERT AS PRINT 1 END", "body: a stray END in a trigger's body", { errors: [102] }),
  no("CREATE PROC p AS CREATE VIEW v AS SELECT 1", "body: a view first in a procedure's body", { errors: [156] }),
  no("CREATE PROC p AS SELECT 1 CREATE VIEW v AS SELECT 1", "body: a view after a statement in a procedure's body", {
    errors: [156],
  }),
  no(
    "CREATE PROC p AS SELECT 1 CREATE PROC q AS SELECT 1",
    "body: a procedure after a statement in a procedure's body",
    { errors: [156] },
  ),
  no("CREATE PROC p AS SELECT 1 CREATE SCHEMA s", "body: a schema after a statement in a procedure's body", {
    errors: [156],
  }),
  no("BEGIN SELECT 1 CREATE VIEW v AS SELECT 1 END", "body: a view after a statement in BEGIN…END", { errors: [156] }),
  no("BEGIN SELECT 1 CREATE SCHEMA s END", "body: a schema after a statement in BEGIN…END", { errors: [156] }),
  check("CREATE PROC p AS USE master", "body: USE in a procedure (154)"),
  ok("CREATE PROC p AS CREATE TABLE t (a int)", "body: CREATE TABLE in a procedure"),
  refused(
    "CREATE PROC p AS SELECT 1 WITH c AS (SELECT 1 a) SELECT a FROM c",
    "body: WITH after a statement with no `;` (319)",
    [319],
  ),
  ok("CREATE PROC p AS SELECT 1; WITH c AS (SELECT 1 a) SELECT a FROM c", "body: WITH after `;`"),
  ok("CREATE PROC p AS lbl:", "body: a label alone"),
  ok("CREATE PROC p AS lbl: GOTO lbl", "body: a label and GOTO"),
  check("CREATE PROC p AS GOTO lbl", "body: GOTO a missing label (133)"),
  ok("CREATE PROC p AS ;", "body: a `;` alone"),
  no("CREATE TRIGGER tr ON t AFTER INSERT AS ;", "body: a trigger's `;` alone", { errors: [102] }),
  ok("CREATE PROC p AS RETURN 1", "body: RETURN a value in a procedure"),
  ok("CREATE PROC p AS RETURN\nSELECT 1", "body: RETURN then a statement on the next line"),
  ok("CREATE PROC p AS RETURN 'a'", "body: RETURN a string in a procedure"),
  check("CREATE TRIGGER tr ON t AFTER INSERT AS RETURN 1", "body: RETURN a value in a trigger (178)"),
  ok("CREATE TRIGGER tr ON t AFTER INSERT AS RETURN", "body: RETURN in a trigger"),
  check(
    "CREATE FUNCTION f() RETURNS int AS BEGIN RETURN END",
    "body: RETURN without a value in a scalar function (1075)",
  ),
  check(
    "CREATE FUNCTION f() RETURNS @t TABLE (a int) AS BEGIN RETURN 1 END",
    "body: RETURN a value in a table-variable function (178)",
  ),
  check(
    "CREATE FUNCTION f() RETURNS int AS BEGIN RETURN SELECT 1 END",
    "body: RETURN SELECT in a scalar function (1075)",
  ),
  ok("CREATE FUNCTION f() RETURNS int AS BEGIN RETURN (SELECT 1) END", "body: RETURN a subquery in a scalar function"),
  ok(
    "CREATE FUNCTION f() RETURNS int AS BEGIN IF 1=1 RETURN 1 RETURN 2 END",
    "body: IF and RETURN in a scalar function",
  ),
  ok(
    "CREATE FUNCTION f() RETURNS int AS BEGIN BEGIN TRY RETURN 1 END TRY BEGIN CATCH RETURN 2 END CATCH RETURN 1 END",
    "body: TRY in a scalar function",
    { snapshot: "443: TRY…CATCH is a side-effecting operator in a function, at creation" },
  ),
  ok(
    "CREATE FUNCTION f() RETURNS @t TABLE (a int) AS BEGIN INSERT @t VALUES (1) RETURN END",
    "body: INSERT into a table-variable function's result",
  ),
  ok(
    "CREATE FUNCTION f() RETURNS int AS BEGIN DECLARE @x int = 1 END",
    "body: DECLARE in a scalar function with no RETURN",
    { snapshot: "455: a function's last statement must be a RETURN, at creation" },
  ),
  ok(
    "CREATE FUNCTION f() RETURNS TABLE AS RETURN WITH c AS (SELECT 1 a) SELECT a FROM c",
    "function: an inline body with WITH",
  ),
  ok(
    "CREATE FUNCTION f() RETURNS TABLE AS RETURN (WITH c AS (SELECT 1 a) SELECT a FROM c)",
    "function: an inline body with WITH in parentheses",
  ),
  ok("CREATE FUNCTION f() RETURNS TABLE AS RETURN ((SELECT 1 a))", "function: an inline body in double parentheses"),
  ok(
    "CREATE FUNCTION f() RETURNS TABLE AS RETURN (SELECT 1 a) UNION SELECT 2",
    "function: an inline body a set operation after parentheses",
  ),
  ok("CREATE FUNCTION f() RETURNS TABLE AS RETURN SELECT 1 a;", "function: an inline body with a `;`"),
  ok(
    "CREATE FUNCTION f() RETURNS TABLE AS RETURN SELECT TOP (1) a FROM (SELECT 1 a) t ORDER BY a",
    "function: an inline body with ORDER BY and TOP",
  ),
  check(
    "CREATE FUNCTION f() RETURNS TABLE AS RETURN SELECT a FROM (SELECT 1 a) t ORDER BY a",
    "function: an inline body with ORDER BY and no TOP (1033)",
  ),
  no("CREATE FUNCTION f() RETURNS TABLE AS RETURN SELECT 1 a INTO #x", "function: an inline body with INTO", {
    errors: [156],
  }),
  no(
    "CREATE FUNCTION f() RETURNS int AS BEGIN TRY RETURN 1 END TRY BEGIN CATCH END CATCH",
    "function: BEGIN TRY as a body",
    { errors: [102] },
  ),
  no("CREATE FUNCTION f() RETURNS int AS BEGIN TRAN RETURN 1", "function: BEGIN TRAN as a body", { errors: [156] }),
  ok("CREATE FUNCTION f() RETURNS int AS BEGIN RETURN 1 END;;", "function: two `;`s after the body"),
  ok(
    "CREATE PROC p @n int AS BEGIN WHILE @n > 0 BEGIN SET @n -= 1; IF @n = 3 CONTINUE; IF @n = 1 BREAK; END; RETURN @n END",
    "body: control flow in a procedure",
  ),
  ok(
    "CREATE PROC p AS BEGIN TRY BEGIN TRAN; UPDATE t SET a = 1; COMMIT; END TRY BEGIN CATCH IF @@TRANCOUNT > 0 ROLLBACK; THROW; END CATCH",
    "body: TRY, THROW and a transaction in a procedure",
  ),
  ok(
    "CREATE PROC p AS RAISERROR ('x', 10, 1) WITH NOWAIT; WAITFOR DELAY '00:00:01'",
    "body: RAISERROR and WAITFOR in a procedure",
  ),
  ok("CREATE TRIGGER tr ON t AFTER INSERT AS SAVE TRAN s; ROLLBACK TRAN s", "body: SAVE TRAN in a trigger"),
  ok("CREATE TRIGGER tr ON t AFTER INSERT AS lbl: THROW 50000, 'x', 1", "body: a label after THROW in a trigger"),
  ok("CREATE PROC p AS MERGE t USING u ON 1 = 1 WHEN MATCHED THEN DELETE; PRINT 1", "body: MERGE in a procedure"),
  refused(
    "CREATE PROC p AS MERGE t USING u ON 1 = 1 WHEN MATCHED THEN DELETE PRINT 1",
    "body: MERGE without its `;` in a procedure (10713)",
    [10713],
  ),
  no("CREATE TRIGGER tr ON t AFTER INSERT AS ;;", "body: a trigger's `;`s alone", { errors: [102] }),
  ok("CREATE TRIGGER tr ON t AFTER INSERT AS ; SELECT 1", "body: a trigger's `;` then a statement"),
  // --- T9: UPDATE(column), a trigger's condition ---
  ok("CREATE TRIGGER tr ON t AFTER UPDATE AS IF UPDATE(a) PRINT 1", "updated: in a trigger"),
  ok("CREATE TRIGGER tr ON t AFTER UPDATE AS IF UPDATE([a b]) PRINT 1", "updated: a quoted column", {
    snapshot: "207: UPDATE([a b]) names no column of t, at creation",
  }),
  ok("CREATE TRIGGER tr ON t AFTER UPDATE AS IF UPDATE(a) AND NOT UPDATE(b) PRINT 1", "updated: AND NOT"),
  ok("CREATE TRIGGER tr ON t AFTER UPDATE AS SELECT 1 WHERE UPDATE(a)", "updated: in WHERE"),
  ok("CREATE TRIGGER tr ON t AFTER UPDATE AS SELECT CASE WHEN UPDATE(a) THEN 1 END", "updated: in CASE"),
  ok("CREATE TRIGGER tr ON t AFTER UPDATE AS SELECT IIF(UPDATE(a), 1, 0)", "updated: in IIF"),
  ok("CREATE TRIGGER tr ON t AFTER UPDATE AS IF (UPDATE(a)) PRINT 1", "updated: parenthesised"),
  no("CREATE TRIGGER tr ON t AFTER UPDATE AS IF UPDATE(a) = 1 PRINT 1", "updated: compared", { errors: [102] }),
  no("CREATE TRIGGER tr ON t AFTER UPDATE AS SELECT UPDATE(a)", "updated: as a value", { errors: [156] }),
  no("CREATE TRIGGER tr ON t AFTER UPDATE AS IF UPDATE(t.a) PRINT 1", "updated: a qualified column", { errors: [102] }),
  no("CREATE TRIGGER tr ON t AFTER UPDATE AS IF UPDATE(1) PRINT 1", "updated: a number", { errors: [102] }),
  no("CREATE TRIGGER tr ON t AFTER UPDATE AS IF UPDATE(@a) PRINT 1", "updated: a variable", { errors: [102] }),
  no("CREATE TRIGGER tr ON t AFTER UPDATE AS IF UPDATE(a, b) PRINT 1", "updated: two columns", { errors: [102] }),
  no("CREATE TRIGGER tr ON t AFTER UPDATE AS IF UPDATE() PRINT 1", "updated: no column", { errors: [102] }),
  no("CREATE TRIGGER tr ON t AFTER UPDATE AS IF UPDATE('a') PRINT 1", "updated: a string", { errors: [102] }),
  check("CREATE PROC p AS IF UPDATE(a) PRINT 1", "updated: in a procedure (140)"),
  ok("CREATE TRIGGER tr ON t AFTER UPDATE AS IF COLUMNS_UPDATED() & 1 = 1 PRINT 1", "updated: COLUMNS_UPDATED"),
  // --- T9: each body statement kind, created on both servers from its printed form (or parse-only, with the reason) ---
  ok(
    "CREATE PROC p @n int AS WHILE @n > 0 BEGIN SET @n -= 1; IF @n = 2 CONTINUE; IF @n = 1 BREAK; END",
    "body: WHILE, BREAK and CONTINUE in a procedure",
  ),
  ok(
    "CREATE PROC p AS DECLARE @n int = 0; again: SET @n += 1 IF @n < 3 GOTO again RETURN @n",
    "body: GOTO and a label in a procedure",
  ),
  ok("CREATE PROC p AS WAITFOR DELAY '00:00:01'", "body: WAITFOR in a procedure"),
  ok(
    "CREATE PROC p AS DECLARE @a int; DECLARE c CURSOR LOCAL FOR SELECT a FROM t; OPEN c; FETCH NEXT FROM c INTO @a; WHILE @@FETCH_STATUS = 0 FETCH NEXT FROM c INTO @a; CLOSE c; DEALLOCATE c",
    "body: a cursor loop in a procedure",
  ),
  ok(
    "CREATE PROC p @c CURSOR VARYING OUTPUT AS SET @c = CURSOR LOCAL STATIC FOR SELECT a FROM t; OPEN @c",
    "body: a cursor variable OUTPUT parameter",
  ),
  ok("CREATE PROC p AS EXEC q WITH RESULT SETS ((a int NOT NULL))", "body: EXEC WITH RESULT SETS in a procedure"),
  ok("CREATE PROC p AS EXEC ('SELECT 1') AT srv", "body: EXEC AT in a procedure"),
  ok(
    "CREATE PROC p AS EXECUTE AS USER = 't8_u1'; SELECT USER_NAME(); REVERT",
    "body: EXECUTE AS and REVERT in a procedure",
    { parseOnly: "EXECUTE AS names a principal; the module check's database has no scratch principals" },
  ),
  ok("CREATE PROC p AS EXEC ('SELECT 1') AS USER = 't8_u1'", "body: EXEC AS USER in a procedure", {
    parseOnly: "EXECUTE AS names a principal; the module check's database has no scratch principals",
  }),
  ok("CREATE PROC p @x xml AS SET @x.modify('delete /a')", "body: SET on a member in a procedure"),
  ok(
    "CREATE TRIGGER tr ON t AFTER UPDATE AS IF UPDATE(a) BEGIN ROLLBACK TRAN; THROW 50000, 'a is fixed', 1; END",
    "body: transactions in a DML trigger",
  ),
  ok(
    "CREATE TRIGGER tr ON t AFTER INSERT AS BEGIN TRY RAISERROR ('inserted', 10, 1) END TRY BEGIN CATCH THROW END CATCH",
    "body: RAISERROR and a TRY in a DML trigger",
  ),
  ok("CREATE TRIGGER tr ON DATABASE FOR CREATE_TABLE AS ROLLBACK", "body: ROLLBACK in a database trigger", {
    parseOnly: "a database trigger's body runs when the module check drops objects between rows (resetScratch)",
  }),
  ok(
    "CREATE TRIGGER tr ON DATABASE FOR DROP_TABLE AS THROW 50000, 'no drops', 1",
    "body: THROW in a database trigger",
    { parseOnly: "a database trigger's body runs when the module check drops objects between rows (resetScratch)" },
  ),
  ok(
    "CREATE FUNCTION f() RETURNS int AS BEGIN DECLARE @a int, @s int = 0; DECLARE c CURSOR LOCAL FOR SELECT a FROM t; OPEN c; FETCH NEXT FROM c INTO @a; WHILE @@FETCH_STATUS = 0 BEGIN SET @s += @a; FETCH NEXT FROM c INTO @a; END; CLOSE c; DEALLOCATE c; RETURN @s; END",
    "body: a cursor in a scalar function",
  ),
  ok(
    "CREATE FUNCTION f(@n int) RETURNS int AS BEGIN again: SET @n -= 1 IF @n > 0 GOTO again RETURN @n END",
    "body: a label and GOTO in a function",
  ),
  ok(
    "CREATE FUNCTION f(@n int) RETURNS @r TABLE (i int) AS BEGIN WHILE @n > 0 BEGIN INSERT @r VALUES (@n); SET @n -= 1; END RETURN END",
    "body: a WHILE filling a table-variable function",
  ),
];
