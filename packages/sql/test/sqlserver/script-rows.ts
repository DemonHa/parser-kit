// The SQL Server oracle's rows for scripts (T6).
//
// SESSION_ROWS: SET and USE statements, `stmt` rows held to both servers by
// the union rule (acceptance.test.ts). The SET options that change how later
// rows parse or run on the shared session (QUOTED_IDENTIFIER, ANSI_DEFAULTS,
// PARSEONLY, NOEXEC, FMTONLY, SHOWPLAN_*, FIPS_FLAGGER, OFFSETS) and a USE of
// a database other than master never stand in a `stmt` row: the first two are
// script rows below, the rest parser tests marked `// sweep:` (what both
// servers answered when probed by hand).
//
// SCRIPT_ROWS: whole scripts, sent through each image's sqlcmd (`-C -I -x -X
// -e`) after a `SET PARSEONLY ON` batch, so sqlcmd's own GO handling splits
// them; `batches` is what the parser does with each batch sqlcmd sends (held to
// that batch's answers by the union rule), `clientError` the line sqlcmd
// refuses. A script row's lines are never sqlcmd commands (`:setvar`, `exit`,
// `!!`, …) and its GO counts are 0 to 2: sqlcmd sends a batch `n` times.

import { readdirSync, readFileSync } from "node:fs";
import { LineTable, splitter } from "../../src/sqlserver/script";
import type { BatchExpect, ScriptRow, StmtRow } from "./oracle-corpus";

type More = Partial<StmtRow>;
const ok = (stmt: string, note: string, more: More = {}): StmtRow => ({ stmt, expect: "accepted", note, ...more });
const no = (stmt: string, note: string, more: More = {}): StmtRow => ({ stmt, expect: "rejected", note, ...more });
const check = (stmt: string, what: string, more: More = {}): StmtRow => ({
  stmt,
  expect: "accepted",
  note: `check: ${what}`,
  ...more,
});
const refused = (stmt: string, what: string, errors: number[], more: More = {}): StmtRow => ({
  stmt,
  expect: "rejected",
  parserCheck: true,
  errors,
  note: `check: ${what}`,
  ...more,
});

export const SESSION_ROWS: readonly StmtRow[] = [
  // --- SET option, … ON | OFF ---
  ok("SET NOCOUNT ON", "set: one option ON"),
  ok("SET NOCOUNT OFF", "set: one option OFF"),
  ok("SET nocount on", "set: any case"),
  ok("SET NOCOUNT, XACT_ABORT ON", "set: a list of options"),
  ok("SET NOCOUNT,XACT_ABORT,ANSI_NULLS OFF", "set: a list with no blanks"),
  ok("SET NOCOUNT, NOCOUNT ON", "set: an option written twice"),
  ok(
    "SET ANSI_WARNINGS, ARITHABORT, CONCAT_NULL_YIELDS_NULL, ANSI_PADDING, ANSI_NULL_DFLT_ON ON",
    "set: the session options in one list",
  ),
  ok(
    "SET CURSOR_CLOSE_ON_COMMIT, IMPLICIT_TRANSACTIONS, NUMERIC_ROUNDABORT, ANSI_NULL_DFLT_OFF, ARITHIGNORE, FORCEPLAN ON",
    "set: more session options in one list",
  ),
  ok("SET NO_BROWSETABLE ON", "set: NO_BROWSETABLE"),
  ok("SET REMOTE_PROC_TRANSACTIONS ON", "set: REMOTE_PROC_TRANSACTIONS"),
  ok("SET ANSI_NULLS ON;", "set: a `;` after it"),
  ok("SET NOCOUNT ON SET XACT_ABORT ON", "set: two with no `;`"),
  ok("SET NOCOUNT ON SELECT 1", "set: a SELECT after it"),
  ok("SELECT 1 SET NOCOUNT ON", "set: after a SELECT"),
  check("SET FOO ON", "set: an unknown option (195)"),
  check("SET DATEFORMAT ON", "set: a valued option with ON (195)"),
  check("SET NOCOUNT, DATEFORMAT ON", "set: a valued option in a list (195)"),
  no("SET NOCOUNT XACT_ABORT ON", "set: a list needs commas", { errors: [102] }),
  no("SET NOCOUNT", "set: no value", { errors: [102] }),
  no("SET NOCOUNT TRUE", "set: TRUE is no setting", { errors: [102] }),
  no("SET NOCOUNT ON,", "set: a comma after the setting", { errors: [102] }),
  no("SET ,NOCOUNT ON", "set: a comma first", { errors: [102] }),
  no("SET XACT_ABORT ON, NOCOUNT ON", "set: one setting per statement", { errors: [102] }),
  no("SET NOCOUNT ON OFF", "set: two settings", { errors: [156] }),
  no("SET [ANSI_NULLS] ON", "set: a bracketed option name", { errors: [102] }),
  no("SET NOCOUNT [ON]", "set: a bracketed setting", { errors: [102] }),
  no("SET NOCOUNT 'ON'", "set: a string setting", { errors: [102] }),
  no("SET ANSI_NULLS ON GO", "set: GO on the statement's line is SQL", { errors: [102] }),
  // --- SET STATISTICS ---
  ok("SET STATISTICS IO ON", "set statistics: one"),
  ok("SET STATISTICS IO, TIME, XML, PROFILE ON", "set statistics: a list"),
  ok("SET STATISTICS PROFILE OFF", "set statistics: OFF"),
  check("SET STATISTICS FOO ON", "set statistics: an unknown one (195)"),
  check("SET STATISTICS IO, NOCOUNT ON", "set statistics: a session option in the list (195)"),
  no("SET NOCOUNT, STATISTICS IO ON", "set statistics: not inside another list", { errors: [156] }),
  no("SET STATISTICS IO", "set statistics: no setting", { errors: [102] }),
  no("SET STATISTICS IO TIME ON", "set statistics: a list needs commas", { errors: [102] }),
  // --- SET option value ---
  ok("SET DATEFORMAT ymd", "set value: a word"),
  ok("SET DATEFORMAT 'ymd'", "set value: a string"),
  ok("SET DATEFORMAT N'ymd'", "set value: a national string"),
  ok("SET DATEFORMAT [ymd]", "set value: a bracketed name"),
  ok("SET DATEFORMAT [select]", "set value: a bracketed reserved word"),
  check("SET DATEFORMAT xyz", "set value: the servers check the format when it runs"),
  ok("SET DATEFORMAT 1", "set value: a number"),
  ok("SET DATEFORMAT dmy;SELECT 1", "set value: a `;` and a statement"),
  ok("SET DATEFORMAT ymd SELECT 1", "set value: a statement after it"),
  ok("SET DATEFORMAT @v", "set value: a variable", { declare: "@v varchar(3)" }),
  no("SET DATEFORMAT ymd dmy", "set value: one value", { errors: [102] }),
  no("SET DATEFORMAT select", "set value: a bare reserved word", { errors: [156] }),
  no("SET DATEFORMAT +1", "set value: no plus sign", { errors: [102] }),
  no("SET DATEFORMAT (1)", "set value: no parentheses", { errors: [102] }),
  no("SET DATEFORMAT @@spid", "set value: no system function", { errors: [102] }),
  ok("SET DATEFIRST 7", "set value: DATEFIRST"),
  ok("SET DATEFIRST -1", "set value: a minus sign"),
  ok("SET DATEFIRST - 1", "set value: a minus sign and a blank"),
  ok("SET DATEFIRST 1.5", "set value: a decimal"),
  ok("SET DATEFIRST 1e1", "set value: a float"),
  ok("SET DATEFIRST $1", "set value: money"),
  ok("SET DATEFIRST 0x01", "set value: binary"),
  ok("SET DATEFIRST '7'", "set value: DATEFIRST takes a string"),
  ok("SET LANGUAGE us_english", "set value: LANGUAGE"),
  ok("SET LANGUAGE N'us_english'", "set value: LANGUAGE as a national string"),
  ok("SET LANGUAGE [us_english]", "set value: LANGUAGE bracketed"),
  ok("SET DEADLOCK_PRIORITY LOW", "set value: DEADLOCK_PRIORITY LOW"),
  ok("SET DEADLOCK_PRIORITY HIGH", "set value: DEADLOCK_PRIORITY HIGH"),
  ok("SET DEADLOCK_PRIORITY -5", "set value: DEADLOCK_PRIORITY a number"),
  ok("SET DEADLOCK_PRIORITY @v", "set value: DEADLOCK_PRIORITY a variable", { declare: "@v int" }),
  ok("SET CONTEXT_INFO 0x01", "set value: CONTEXT_INFO"),
  ok("SET CONTEXT_INFO 'a'", "set value: CONTEXT_INFO a string"),
  ok("SET CONTEXT_INFO @v", "set value: CONTEXT_INFO a variable", { declare: "@v varbinary(8)" }),
  ok("SET QUERY_GOVERNOR_COST_LIMIT 10", "set value: QUERY_GOVERNOR_COST_LIMIT"),
  ok("SET QUERY_GOVERNOR_COST_LIMIT -1", "set value: QUERY_GOVERNOR_COST_LIMIT negative"),
  ok("SET QUERY_GOVERNOR_COST_LIMIT 1.5", "set value: QUERY_GOVERNOR_COST_LIMIT a decimal"),
  no("SET QUERY_GOVERNOR_COST_LIMIT 1e1", "set value: QUERY_GOVERNOR_COST_LIMIT no float", { errors: [102] }),
  no("SET QUERY_GOVERNOR_COST_LIMIT 'x'", "set value: QUERY_GOVERNOR_COST_LIMIT no string", { errors: [102] }),
  no("SET QUERY_GOVERNOR_COST_LIMIT @v", "set value: QUERY_GOVERNOR_COST_LIMIT no variable", {
    errors: [102],
    declare: "@v int",
  }),
  ok("SET LOCK_TIMEOUT 100", "set value: LOCK_TIMEOUT"),
  ok("SET LOCK_TIMEOUT -1", "set value: LOCK_TIMEOUT -1"),
  no("SET LOCK_TIMEOUT 1.5", "set value: LOCK_TIMEOUT a whole number", { errors: [102] }),
  no("SET LOCK_TIMEOUT 99999999999", "set value: LOCK_TIMEOUT an int", { errors: [102] }),
  no("SET LOCK_TIMEOUT +1", "set value: LOCK_TIMEOUT no plus sign", { errors: [102] }),
  no("SET LOCK_TIMEOUT ymd", "set value: LOCK_TIMEOUT no word", { errors: [102] }),
  no("SET LOCK_TIMEOUT @v", "set value: LOCK_TIMEOUT no variable", { errors: [102], declare: "@v int" }),
  check("SET LOCK_TIMEOUT OFF", "set value: LOCK_TIMEOUT with OFF reads as an option list (195)"),
  ok("SET TEXTSIZE 100", "set value: TEXTSIZE"),
  ok("SET TEXTSIZE -1", "set value: TEXTSIZE -1"),
  check("SET TEXTSIZE 1.5", "set value: TEXTSIZE out of range (1080)"),
  no("SET TEXTSIZE @v", "set value: TEXTSIZE no variable", { errors: [102], declare: "@v int" }),
  no("SET TEXTSIZE OFF", "set value: TEXTSIZE takes a number", { errors: [156] }),
  no("SET TEXTSIZE 'x'", "set value: TEXTSIZE no string", { errors: [102] }),
  ok("SET ROWCOUNT 10", "set value: ROWCOUNT"),
  ok("SET ROWCOUNT @v", "set value: ROWCOUNT a variable", { declare: "@v int" }),
  check("SET ROWCOUNT 99999999999", "set value: ROWCOUNT out of range (1080)"),
  no("SET ROWCOUNT -1", "set value: ROWCOUNT no sign", { errors: [102] }),
  no("SET ROWCOUNT ON", "set value: ROWCOUNT takes a number", { errors: [156] }),
  // --- SET IDENTITY_INSERT ---
  ok("SET IDENTITY_INSERT dbo.t ON", "set identity_insert: ON"),
  ok("SET IDENTITY_INSERT db.dbo.t OFF", "set identity_insert: three parts"),
  ok("SET IDENTITY_INSERT #t ON", "set identity_insert: a temp table"),
  ok("SET IDENTITY_INSERT ##t ON", "set identity_insert: a global temp table"),
  ok("SET IDENTITY_INSERT a..c ON", "set identity_insert: an empty part"),
  ok("SET IDENTITY_INSERT [select] ON", "set identity_insert: a bracketed reserved word"),
  ok("SET IDENTITY_INSERT t on", "set identity_insert: any case"),
  ok("SET IDENTITY_INSERT a.b.c.d ON", "set identity_insert: four parts"),
  refused("SET IDENTITY_INSERT a.b.c.d.e ON", "set identity_insert: at most four parts (117)", [117]),
  no("SET IDENTITY_INSERT @t ON", "set identity_insert: no table variable", { errors: [102] }),
  no("SET IDENTITY_INSERT t", "set identity_insert: needs ON or OFF", { errors: [102] }),
  no("SET IDENTITY_INSERT select ON", "set identity_insert: a bare reserved word", { errors: [156] }),
  no("SET IDENTITY_INSERT t ON, NOCOUNT ON", "set identity_insert: no list", { errors: [102] }),
  // --- SET TRANSACTION ISOLATION LEVEL ---
  ok("SET TRANSACTION ISOLATION LEVEL READ UNCOMMITTED", "set isolation: READ UNCOMMITTED"),
  ok("SET TRANSACTION ISOLATION LEVEL READ COMMITTED", "set isolation: READ COMMITTED"),
  ok("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ", "set isolation: REPEATABLE READ"),
  ok("SET TRANSACTION ISOLATION LEVEL SNAPSHOT", "set isolation: SNAPSHOT"),
  ok("SET TRANSACTION ISOLATION LEVEL SERIALIZABLE", "set isolation: SERIALIZABLE"),
  ok("SET TRAN ISOLATION LEVEL READ COMMITTED", "set isolation: TRAN"),
  ok("SET TRANSACTION ISOLATION LEVEL read  /* c */ committed", "set isolation: any case, a comment between"),
  no("SET TRANSACTION ISOLATION LEVEL READ", "set isolation: READ alone", { errors: [102] }),
  no("SET TRANSACTION ISOLATION LEVEL FOO", "set isolation: an unknown level", { errors: [102] }),
  no("SET TRANSACTION ISOLATION LEVEL [READ] COMMITTED", "set isolation: no brackets", { errors: [102] }),
  // --- SET @v ---
  ok("SET @a = 1", "set variable: =", { declare: "@a int" }),
  ok("SET @a += 1", "set variable: +=", { declare: "@a int" }),
  ok("SET @a -= 1 SET @a *= 2 SET @a /= 2 SET @a %= 2", "set variable: -= *= /= %=", { declare: "@a int" }),
  ok("SET @a &= 1 SET @a |= 1 SET @a ^= 1", "set variable: &= |= ^=", { declare: "@a int" }),
  ok("SET @a = (SELECT 1)", "set variable: a scalar subquery", { declare: "@a int" }),
  ok("SET @a = NULL", "set variable: NULL", { declare: "@a int" }),
  ok("SET @a = - 1", "set variable: a negative number", { declare: "@a int" }),
  ok("SET @a = CASE WHEN 1 = 1 THEN 1 END", "set variable: CASE", { declare: "@a int" }),
  ok("SET @a = a", "set variable: a column, unbound under PARSEONLY", { declare: "@a int" }),
  ok("SET @a = 1 SELECT 2", "set variable: a statement after it", { declare: "@a int" }),
  ok("SET @a = 1 SET @a = 2", "set variable: two with no `;`", { declare: "@a int" }),
  check("SET @a = 1", "set variable: an undeclared variable (137)"),
  refused("SET @a = 1 WITH c AS (SELECT 1 a) SELECT a FROM c", "set variable: a `;` before WITH (319)", [319], {
    declare: "@a int",
  }),
  no("SET @a = 1 = 2", "set variable: no comparison", { errors: [102], declare: "@a int" }),
  no("SET @a = @b = 1", "set variable: no chained assignment", { errors: [102], declare: "@a int, @b int" }),
  no("SET @a 1", "set variable: needs `=`", { errors: [102], declare: "@a int" }),
  no("SET @a", "set variable: needs a value", { errors: [102], declare: "@a int" }),
  no("SET @a = 1, @a = 2", "set variable: one per statement", { errors: [102], declare: "@a int" }),
  no("SET (@a) = 1", "set variable: no parentheses", { errors: [156], declare: "@a int" }),
  no("SET @@rowcount = 1", "set variable: not a system function", { errors: [102] }),
  no("SET @a = DEFAULT", "set variable: no DEFAULT", { errors: [156], declare: "@a int" }),
  no("SET @a = 1 < 2", "set variable: a scalar, not a condition", { errors: [102], declare: "@a int" }),
  no("SET @a = EXISTS (SELECT 1)", "set variable: no EXISTS", { errors: [156], declare: "@a int" }),
  no("SET @a = a FROM t", "set variable: no FROM", { errors: [156], declare: "@a int" }),
  // --- USE ---
  ok("USE master", "use: a database"),
  ok("USE master;", "use: a `;` after it"),
  ok("USE [master]", "use: bracketed"),
  ok("USE [master] SELECT 1", "use: a statement after it"),
  ok("SELECT 1 USE master", "use: after a statement"),
  ok("USE master USE master", "use: twice"),
  no("USE", "use: needs a name", { errors: [102] }),
  no("USE master.dbo", "use: one part", { errors: [102] }),
  no("USE @db", "use: no variable", { errors: [102] }),
  no("USE 'master'", "use: no string", { errors: [102] }),
  no("USE N'master'", "use: no national string", { errors: [102] }),
];

const accepted: BatchExpect = { expect: "accepted" };
const syntax = (...errors: number[]): BatchExpect => ({ expect: "rejected", errors });
const script = (text: string, batches: BatchExpect[], note: string, clientError?: number): ScriptRow => ({
  script: text,
  batches,
  ...(clientError !== undefined && { clientError }),
  note,
});

export const SCRIPT_ROWS: readonly ScriptRow[] = [
  // --- sentinels: the sqlcmd path ---
  script("SELECT 1\nGO\nSELECT 2", [accepted, accepted], "sentinel: sqlcmd: two batches are found and accepted"),
  script(
    "SELECT (1\nGO\nSELECT 2",
    [syntax(102), accepted],
    "sentinel: sqlcmd: a syntax error is rejected in its own batch",
  ),
  script("SELECT * FROM no_such_table", [accepted], "sentinel: sqlcmd: PARSEONLY is on (otherwise 208)"),
  script('CREATE TABLE "t" (a int)', [accepted], "sentinel: sqlcmd: -I sets QUOTED_IDENTIFIER ON"),
  // --- GO lines ---
  script("SELECT 1 AS a\ngo\nSELECT 2 AS b", [accepted, accepted], "go: any case"),
  script("SELECT 1 AS a\n  GO  \nSELECT 2 AS b", [accepted, accepted], "go: blanks around it"),
  script("SELECT 1 AS a\n\tGO\t2\t-- x\nSELECT 2 AS b", [accepted, accepted], "go: tabs, a count and a comment"),
  script("SELECT 1 AS a\nGO 0\nSELECT 2 AS b", [accepted, accepted], "go: a count of 0"),
  script("SELECT 1 AS a\nGO 02\nSELECT 2 AS b", [accepted, accepted], "go: a count with a leading zero"),
  script("SELECT 1 AS a\nGO--c\nSELECT 2 AS b", [accepted, accepted], "go: a comment touching GO"),
  script("SELECT 1 AS a\nGO -- c\nSELECT 2 AS b -- x\nGO", [accepted, accepted], "go: a last GO line"),
  script("SELECT 1 AS a\r\nGO\r\nSELECT 2 AS b\r\n", [accepted, accepted], "go: CRLF line ends"),
  script("SELECT 1 AS a\rGO\rSELECT 2 AS b", [syntax(102)], "go: a lone CR doesn't end a line"),
  script("SELECT 1 AS a\nGO;\nSELECT 2 AS b", [syntax(102)], "go: GO; is SQL"),
  script("SELECT 1 AS a\nGO:\nSELECT 2 AS b", [accepted], "go: GO: is SQL (a label)"),
  script("SELECT 1 AS a\nGO2\nSELECT 2 AS b", [syntax(102)], "go: GO2 is SQL"),
  script("SELECT 1 AS a\nGO.\nSELECT 2 AS b", [syntax(102)], "go: GO. is SQL"),
  script("SELECT 1 GO", [accepted], "go: GO after a statement on its line is an alias"),
  script("SELECT 1 AS a /* x\nGO\n*/", [accepted], "go: not inside a block comment"),
  script("SELECT 1 /* x\n*/ GO\nSELECT 2", [accepted], "go: not after a comment's end on its line"),
  script("SELECT '\nGO\n' AS a", [accepted], "go: not inside a string"),
  script("SELECT [a\nGO\n] FROM t", [accepted], "go: not inside a bracketed name"),
  script('SELECT "a\nGO\n" FROM t', [accepted], "go: not inside a quoted name"),
  script("SELECT 1 /* /* */\nGO\nSELECT 2 */", [syntax(113), syntax(102)], "go: sqlcmd's comment scan doesn't nest"),
  script("GO\nGO\nSELECT 1 AS a", [accepted], "go: an empty batch isn't sent"),
  script("-- only a comment\nGO\nSELECT 1 AS a", [accepted, accepted], "go: a batch of a comment is sent"),
  script("SELECT 1 AS a\nGO\n-- the end", [accepted, accepted], "go: a comment after the last GO is sent"),
  script("SELECT 1 AS a\nGO(2)\nSELECT 2 AS b", [], "go: GO(2) is refused", 2),
  script("SELECT 1 AS a\nGO /* x */\nSELECT 2 AS b", [], "go: a block comment after GO is refused", 2),
  script("SELECT 1 AS a\nGO x\nSELECT 2 AS b", [], "go: a word after GO is refused", 2),
  script("SELECT 1 AS a\nGO -1\nSELECT 2 AS b", [], "go: a signed count is refused", 2),
  script("SELECT 1 AS a\nGO 1 2\nSELECT 2 AS b", [], "go: two counts are refused", 2),
  script("SELECT 1 AS a\nGO 2x\nSELECT 2 AS b", [], "go: a count with letters is refused", 2),
  script("SELECT 1 AS a\nGO'x'\nSELECT 2 AS b", [], "go: a string after GO is refused", 2),
  script("SELECT 1 AS a\nGO ;\nSELECT 2 AS b", [], "go: a `;` after a blank is refused", 2),
  script("SELECT 1 AS a\nGO\nSELECT 2 AS b\nGO(1)", [accepted], "go: the batches before a refused line are sent", 4),
  // --- QUOTED_IDENTIFIER, switched by SET at parse time ---
  script(
    'SET QUOTED_IDENTIFIER OFF\nGO\nCREATE TABLE "t" (a int)',
    [accepted, syntax(102)],
    "quoted_identifier: OFF carries into the next batch",
  ),
  script(
    'SET QUOTED_IDENTIFIER OFF\nCREATE TABLE "t" (a int)',
    [syntax(102)],
    "quoted_identifier: OFF switches the rest of its batch",
  ),
  script(
    'SET QUOTED_IDENTIFIER OFF; CREATE TABLE "t" (a int)',
    [syntax(102)],
    "quoted_identifier: OFF switches after a `;` on its line",
  ),
  script(
    'SET quoted_identifier /* c */ off CREATE TABLE "t" (a int)',
    [syntax(102)],
    "quoted_identifier: any case, a comment between",
  ),
  script(
    'SET QUOTED_IDENTIFIER OFF\nGO\nSET QUOTED_IDENTIFIER ON\nGO\nCREATE TABLE "t" (a int)',
    [accepted, accepted, accepted],
    "quoted_identifier: ON switches back",
  ),
  script(
    'SET QUOTED_IDENTIFIER OFF SET QUOTED_IDENTIFIER ON CREATE TABLE "t" (a int)',
    [accepted],
    "quoted_identifier: OFF then ON in one batch",
  ),
  script(
    'SET QUOTED_IDENTIFIER, ANSI_NULLS OFF CREATE TABLE "t" (a int)',
    [syntax(102)],
    "quoted_identifier: first in a list",
  ),
  script(
    'SET ANSI_NULLS, QUOTED_IDENTIFIER OFF CREATE TABLE "t" (a int)',
    [syntax(102)],
    "quoted_identifier: last in a list",
  ),
  script('SET ANSI_DEFAULTS OFF CREATE TABLE "t" (a int)', [syntax(102)], "quoted_identifier: ANSI_DEFAULTS OFF"),
  script(
    'SET QUOTED_IDENTIFIER OFF SET ANSI_DEFAULTS ON CREATE TABLE "t" (a int)',
    [accepted],
    "quoted_identifier: ANSI_DEFAULTS ON",
  ),
  script(
    'SET QUOTED_IDENTIFIER OFF\nCREATE TABLE t (a varchar(9) DEFAULT "x")',
    [accepted],
    'quoted_identifier: OFF reads "…" as a string',
  ),
  script(
    'SET QUOTED_IDENTIFIER OFF\nSELECT "a\nGO\n" AS a',
    [accepted],
    'quoted_identifier: sqlcmd tracks a "…" string across a GO line',
  ),
  script(
    'SELECT (1\nSET QUOTED_IDENTIFIER OFF\nGO\nCREATE TABLE "t" (a int)',
    [syntax(156), syntax(102)],
    "quoted_identifier: a SET after an error in its batch still switches",
  ),
  script(
    'SELECT 1 `\nSET QUOTED_IDENTIFIER OFF\nGO\nCREATE TABLE "t" (a int)',
    [syntax(102), syntax(102)],
    "quoted_identifier: a SET after a one-character lexer error still switches",
  ),
  script(
    'SET QUOTED_IDENTIFIER OFF\nSELECT \'a\nGO\nCREATE TABLE "t" (a int)\nGO\n',
    [syntax(105, 102)],
    "quoted_identifier: an unclosed string runs to the end",
  ),
  // --- checks per batch ---
  script(
    "SELECT 1\nCREATE VIEW v AS SELECT 1",
    [{ expect: "rejected", parserCheck: true, errors: [111], check: "a view is first in its batch (111)" }],
    "batches: a view after a statement in its batch",
  ),
  script(
    "SELECT 1\nGO\nCREATE VIEW v AS SELECT 1\nGO\nSELECT 2",
    [accepted, accepted, accepted],
    "batches: a view first in its batch, after GO",
  ),
  script("CREATE VIEW v AS SELECT 1\nGO 2\nSELECT 2", [accepted, accepted], "batches: GO ends a view's batch"),
  script(
    "SELECT 1\nGO\nWITH c AS (SELECT 1 a) SELECT a FROM c",
    [accepted, accepted],
    "batches: WITH first in its batch needs no `;`",
  ),
  script("SELECT (1\nSELECT 2\nGO\nSELECT 3", [syntax(156), accepted], "batches: an error ends at its batch"),
  // --- SSMS's shape ---
  script(
    "USE [master]\nGO\nSET ANSI_NULLS ON\nGO\nSET QUOTED_IDENTIFIER ON\nGO\nCREATE TABLE [dbo].[t]([a] [int] NULL) ON [PRIMARY]\nGO\nDROP TABLE IF EXISTS [dbo].[t]\nGO\n",
    [accepted, accepted, accepted, accepted, accepted],
    "ssms: the Generate Scripts preamble, a table and its drop",
  ),
  // --- modules (T6b) ---
  script(
    "SELECT 1\nCREATE PROCEDURE p AS SELECT 1",
    [{ expect: "rejected", parserCheck: true, errors: [111], check: "a procedure is first in its batch (111)" }],
    "modules: a procedure after a statement in its batch",
  ),
  script(
    "SELECT 1\nCREATE OR ALTER PROC p AS SELECT 1",
    [{ expect: "rejected", parserCheck: true, errors: [111], check: "a procedure is first in its batch (111)" }],
    "modules: CREATE OR ALTER PROC after a statement",
  ),
  script(
    "SELECT 1\nALTER PROC p AS SELECT 1",
    [{ expect: "rejected", parserCheck: true, errors: [111], check: "a procedure is first in its batch (111)" }],
    "modules: ALTER PROC after a statement",
  ),
  script(
    "SELECT 1\nCREATE FUNCTION f() RETURNS int AS BEGIN RETURN 1 END",
    [{ expect: "rejected", parserCheck: true, errors: [111, 178], check: "a function is first in its batch (111)" }],
    "modules: a function after a statement in its batch",
  ),
  script(
    "SELECT 1;\nCREATE TRIGGER tr ON t AFTER INSERT AS SELECT 1",
    [{ expect: "rejected", parserCheck: true, errors: [111], check: "a trigger is first in its batch (111)" }],
    "modules: a trigger after a statement and a `;`",
  ),
  script(
    "SELECT 1\nGO\nCREATE PROC p AS SELECT 1\nGO\nCREATE FUNCTION f() RETURNS int AS BEGIN RETURN 1 END\nGO\nCREATE TRIGGER tr ON t AFTER INSERT AS SELECT 1\nGO\nSELECT 2",
    [accepted, accepted, accepted, accepted, accepted],
    "modules: each module first in its batch",
  ),
  script(
    "CREATE PROC p AS\nSELECT 1\nSELECT 2\nGO\nSELECT 3",
    [accepted, accepted],
    "modules: a body ends at its GO line",
  ),
  script(
    'CREATE PROC p AS\nSET QUOTED_IDENTIFIER OFF\nCREATE TABLE "t" (a int)\nGO\nCREATE TABLE "t" (a int)',
    [accepted, accepted],
    "modules: a SET in a body switches nothing, there or after",
  ),
  script(
    'IF 1=0 SET QUOTED_IDENTIFIER OFF\nGO\nCREATE TABLE "t" (a int)',
    [accepted, syntax(102)],
    "modules: IF reaches the switch through SET",
  ),
  script(
    'SELECT 1\nCREATE PROC p AS SET QUOTED_IDENTIFIER OFF\nGO\nCREATE TABLE "t" (a int)',
    [
      { expect: "rejected", parserCheck: true, errors: [111], check: "a procedure is first in its batch (111)" },
      accepted,
    ],
    "modules: a module refused for 111 switches nothing",
  ),
  script(
    'IF 1=1 CREATE PROC p AS SET QUOTED_IDENTIFIER OFF\nGO\nCREATE TABLE "t" (a int)',
    [syntax(156), syntax(102)],
    "modules: after a module refused inside IF, a SET in its would-be body switches",
  ),
  script(
    'CREATE PROC p @a AS SET QUOTED_IDENTIFIER OFF\nGO\nCREATE TABLE "t" (a int)',
    [syntax(156), accepted],
    "modules: after a header's syntax error, a SET in the body switches nothing",
  ),
  script(
    'CREATE PROC p WITH FOO AS SET QUOTED_IDENTIFIER OFF\nGO\nCREATE TABLE "t" (a int)',
    [{ expect: "rejected", parserCheck: true, errors: [195], check: "an unknown procedure option (195)" }, accepted],
    "modules: after an option check, a SET in the body switches nothing",
  ),
  script(
    'CREATE PROC a.b.c AS SET QUOTED_IDENTIFIER OFF\nGO\nCREATE TABLE "t" (a int)',
    [
      { expect: "rejected", parserCheck: true, errors: [166], check: "a procedure's name has no database part (166)" },
      syntax(102),
    ],
    "modules: after a database part in the name, a SET in the body switches",
  ),
  script(
    'CREATE FUNCTION f() RETURNS int AS SELECT 1 SET QUOTED_IDENTIFIER OFF\nGO\nCREATE TABLE "t" (a int)',
    [syntax(156), accepted],
    "modules: after a function body not starting with BEGIN, a SET switches nothing",
  ),
  // --- the SSMS-style fixtures (T6b): sqlcmd sends every batch, and each is accepted ---
  ...fixtureRows(),
  script("CREATE PROC p AS\n/*\nGO\n*/\nSELECT 1\nGO", [accepted], "modules: a GO inside a comment in a body"),
  script("CREATE PROC p AS\nSELECT 'a\nGO\nb'\nGO", [accepted], "modules: a GO inside a string in a body"),
  // T9 (S1, S2): a SET QUOTED_IDENTIFIER in a body switches nothing, after a syntax error in the body too,
  // and through IF or TRY inside it; the same text at the top level switches.
  script(
    'CREATE PROC p AS SELECT 1 FROM\nSET QUOTED_IDENTIFIER OFF\nSELECT * FROM "t"\nGO\nSELECT * FROM "t"',
    [syntax(156), accepted],
    "modules: a SET after a syntax error in a procedure's body switches nothing",
  ),
  script(
    'CREATE TRIGGER tr ON t AFTER INSERT AS SELECT 1 FROM\nSET QUOTED_IDENTIFIER OFF\nGO\nSELECT * FROM "t"',
    [syntax(156), accepted],
    "modules: a SET after a syntax error in a trigger's body switches nothing",
  ),
  script(
    'CREATE FUNCTION f() RETURNS int AS BEGIN SELECT 1 FROM\nSET QUOTED_IDENTIFIER OFF\nRETURN 1 END\nGO\nSELECT * FROM "t"',
    [syntax(156), accepted],
    "modules: a SET after a syntax error in a function's body switches nothing",
  ),
  script(
    'SELECT 1 FROM\nSET QUOTED_IDENTIFIER OFF\nSELECT * FROM "t"\nGO\nSELECT * FROM "t"',
    [syntax(156, 102), syntax(102)],
    "modules: the same SET after a syntax error at the top level switches",
  ),
  script(
    'CREATE PROC p AS IF 1=0 SET QUOTED_IDENTIFIER OFF\nSELECT * FROM "t"\nGO\nSELECT * FROM "t"',
    [accepted, accepted],
    "modules: a SET under IF in a body switches nothing",
  ),
  script(
    'CREATE PROC p AS BEGIN TRY SET QUOTED_IDENTIFIER OFF END TRY BEGIN CATCH END CATCH\nSELECT * FROM "t"\nGO\nSELECT * FROM "t"',
    [accepted, accepted],
    "modules: a SET in a TRY in a body switches nothing",
  ),
];

/** The batches sqlcmd sends of a script: the splitter's, but empty ones. */
function sentBatches(text: string): number {
  const lines = new LineTable(text);
  const split = splitter(text, lines);
  let count = 0;
  for (let slice = split.next(); slice !== null; slice = split.next()) if (slice.end > slice.start) count++;
  return count;
}

/** A script row per fixture in test/fixtures/sqlserver/: every batch accepted. */
function fixtureRows(): ScriptRow[] {
  const dir = new URL("../fixtures/sqlserver/", import.meta.url);
  return readdirSync(dir)
    .filter((f) => f.endsWith(".sql"))
    .sort()
    .map((f) => {
      const text = readFileSync(new URL(f, dir), "utf8");
      return script(text, Array<BatchExpect>(sentBatches(text)).fill(accepted), `fixtures: ${f}`);
    });
}
