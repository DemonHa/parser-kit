// T6's sources, shared by the printer's round trips (P1–P4), the parity
// goldens, cross-mode.test.ts, format.test.ts and the oracle's PARSEONLY
// pairs: DROP statements (objects), SET and USE (procedural), and whole
// scripts. Each family list is its printer cases, then every accepted `stmt`
// row of objects-rows.ts / script-rows.ts that the parser reads under both
// QUOTED_IDENTIFIER settings (a row read under ON alone goes to the `_ON_ONLY`
// list). No source here changes the oracle's session (sessionChange).

import { createSqlserverGrammar } from "../../src/sqlserver/grammar";
import { OBJECT_ROWS } from "./objects-rows";
import type { StmtRow } from "./oracle-corpus";
import { PROCEDURAL_ROWS } from "./procedural-rows";
import { SESSION_ROWS } from "./script-rows";

const readsUnder = (modes: string[], text: string): boolean => {
  try {
    createSqlserverGrammar(modes).statements.parse(text);
    return true;
  } catch {
    return false;
  }
};
const accepted = (rows: readonly StmtRow[]) =>
  rows.flatMap((row) =>
    row.expect === "accepted" && (row.modes ?? ["DEFAULT"]).includes("DEFAULT") ? [row.stmt] : [],
  );
const both = (cases: readonly string[], rows: readonly StmtRow[]) => [
  ...new Set([...cases, ...accepted(rows)].filter((text) => readsUnder(["QUOTED_IDENTIFIER_OFF"], text))),
];
const onOnly = (cases: readonly string[], rows: readonly StmtRow[]) => [
  ...new Set([...cases, ...accepted(rows)].filter((text) => !readsUnder(["QUOTED_IDENTIFIER_OFF"], text))),
];

/** DROP statements for the printer's layout and spellings, one or more per node kind. */
export const OBJECT_PRINTER_CASES: readonly string[] = [
  "DROP TABLE t",
  "DROP TABLE IF EXISTS [dbo].[Orders], [dbo].[Order Details], db..t, .#t",
  "DROP VIEW IF EXISTS dbo.v",
  "DROP PROCEDURE ..p",
  "DROP PROC IF EXISTS p, dbo.q",
  "DROP FUNCTION dbo.f",
  "DROP TRIGGER IF EXISTS tr1, tr2 ON DATABASE",
  "DROP TRIGGER tr ON ALL SERVER",
  "DROP TRIGGER dbo.tr",
  "DROP INDEX IF EXISTS ix ON dbo.t WITH (ONLINE = ON, MAXDOP = 2, MOVE TO ps(a), FILESTREAM_ON [default])",
  "DROP INDEX dbo.t.ix, t.ix2, ix3 ON u",
  "DROP INDEX ix ON t WITH (WAIT_AT_LOW_PRIORITY (MAX_DURATION = 1 MINUTES, ABORT_AFTER_WAIT = SELF))",
  // Names a bare spelling would misread, sqlcmd's command words among them.
  "DROP TABLE [select], [go], [GO], [exit], [quit], [reset], [ed], [a b]",
  // Statements in a row, with no `;`.
  "DROP TABLE t DROP VIEW v DROP INDEX ix ON t SELECT 1",
  "DROP TABLE IF EXISTS dbo.a_table_with_a_long_name, dbo.another_table_with_a_long_name, dbo.and_a_third_one_too",
];

/** SET and USE statements for the printer's layout and spellings, one or more per node kind. */
export const PROCEDURAL_PRINTER_CASES: readonly string[] = [
  "SET NOCOUNT ON",
  "set ansi_nulls, ansi_padding off",
  "SET STATISTICS IO, TIME ON",
  "SET OFFSETS SELECT, FROM ON",
  "SET DATEFORMAT ymd",
  "SET DATEFIRST -1",
  "SET LANGUAGE N'us_english'",
  "SET DEADLOCK_PRIORITY [select]",
  "SET CONTEXT_INFO 0x01",
  "SET DATEFORMAT $1",
  "SET LOCK_TIMEOUT - 1",
  "SET ROWCOUNT @n",
  "SET FIPS_FLAGGER 'ENTRY'",
  "SET TEXTSIZE 2048",
  "SET QUERY_GOVERNOR_COST_LIMIT 1.5",
  "SET IDENTITY_INSERT [dbo].[t] ON",
  "SET IDENTITY_INSERT srv.db..t OFF",
  "SET TRAN ISOLATION LEVEL REPEATABLE READ",
  "SET TRANSACTION ISOLATION LEVEL READ UNCOMMITTED",
  "SET @a = 1",
  "SET @a += (SELECT MAX(x) FROM t)",
  "SET @a ^= 0x0F",
  "SET @greeting = N'hello, ' + @name + N', and a long tail that makes the line too long for its width'",
  "USE master",
  "USE [select]",
  "USE [go]",
  // Statements in a row, with no `;`.
  "USE master SET NOCOUNT ON SET @a = 1 SELECT @a",
  // IF, BEGIN…END, DECLARE, EXEC and PRINT (T6b).
  "IF 1 = 1 SELECT 1",
  "IF EXISTS (SELECT * FROM sys.objects WHERE name = N'a long name to break the line') DROP TABLE dbo.t ELSE PRINT 'no'",
  "IF 1=1 SELECT 1; ELSE IF 2=2 SELECT 2 ELSE BEGIN SELECT 3; SELECT 4 END",
  "IF 1=1 IF 2=2 SELECT 1 ELSE SELECT 2",
  "IF NOT EXISTS (SELECT 1) BEGIN CREATE TABLE t (a int) END",
  "BEGIN SELECT 1 END",
  "BEGIN BEGIN SET NOCOUNT ON; PRINT 'x' END END",
  "BEGIN SELECT 1 END; WITH c AS (SELECT 1 a) SELECT a FROM c",
  "DECLARE @a int",
  "DECLARE @a int = 1, @b AS varchar(10) = 'x', @@c money, @ int",
  "DECLARE @total decimal(12, 2) = (SELECT SUM(amount) FROM dbo.orders WHERE customer_id = 42)",
  "DECLARE @t TABLE (a int PRIMARY KEY, b int DEFAULT 1, INDEX ix (b))",
  "EXEC p",
  "EXECUTE dbo.p 1, 'a', N'b', $1, 0x1, NULL, -1, - $5, DEFAULT, abc, [a b], [go], [select]",
  "EXEC @r = p;2 @a = 1, @b = @x OUTPUT, @c = DEFAULT",
  "EXEC @n",
  "EXEC ..p",
  "EXEC sys.sp_addextendedproperty @name = N'MS_Description', @value = N'The customers', @level0type = N'SCHEMA', @level0name = N'dbo', @level1type = N'TABLE', @level1name = N'customer'",
  "EXEC ('SELECT 1' + @s + N'x')",
  "PRINT 'a'",
  "PRINT N'a long message, ' + CAST(@n AS nvarchar(10)) + N', and a tail long enough to break the line'",
  "DECLARE @a int SET @a = 1 PRINT @a EXEC p @a",
];

/** Scripts for the script printer and `format`: GO lines with and without counts, empty batches, SSMS's shape. */
export const SCRIPT_CASES: readonly string[] = [
  "SELECT 1\nGO\nSELECT 2",
  "SELECT 1\nGO 3\nSELECT 2\nGO\n",
  "GO\nGO\nSELECT 1",
  "USE [master]\nGO\nSET ANSI_NULLS ON\nGO\nSET QUOTED_IDENTIFIER ON\nGO\nCREATE TABLE [dbo].[t]([a] [int] NULL) ON [PRIMARY]\nGO\nALTER TABLE [dbo].[t] ADD DEFAULT ((0)) FOR [a]\nGO\n",
  "DROP VIEW IF EXISTS v\nGO\nCREATE VIEW v AS SELECT 1 AS a\nGO\nSELECT a FROM v",
  'SET QUOTED_IDENTIFIER OFF\nGO\nSELECT "x"\nGO\nSET QUOTED_IDENTIFIER ON\nGO\nSELECT "x" FROM t',
  'SET QUOTED_IDENTIFIER OFF; SELECT "a"; SET QUOTED_IDENTIFIER ON; SELECT "b" FROM t',
  "SELECT 1 AS [go]\nGO\nSELECT [exit], [quit] FROM [reset]",
  // Modules, each alone in its batch (T6b).
  "SET ANSI_NULLS ON\nGO\nCREATE PROCEDURE dbo.p @a int = 1 AS\nBEGIN\n  SET NOCOUNT ON;\n  SELECT @a;\nEND\nGO\nEXEC dbo.p 2\nGO",
  "CREATE FUNCTION f() RETURNS int AS BEGIN RETURN 1 END\nGO\nCREATE TRIGGER tr ON t AFTER INSERT AS SELECT 1\nGO\nENABLE TRIGGER tr ON t",
  "CREATE PROC p AS\n/*\nGO\n*/\nSELECT 'a\nGO\nb'\nGO",
  'SET QUOTED_IDENTIFIER OFF\nGO\nCREATE PROC p AS SELECT "x"\nGO\nSET QUOTED_IDENTIFIER ON\nGO\nSELECT "x" FROM t',
];

/** Malformed statements and scripts for the diagnostics golden. */
export const MALFORMED_SCRIPT_STATEMENTS: readonly string[] = [
  "DROP TABLE",
  "DROP TABLE t,",
  "DROP TABLE a.b.c.d",
  "DROP VIEW a.b.c",
  "DROP INDEX ix",
  "DROP INDEX t..ix",
  "DROP INDEX ix ON t WITH (FOO = 1)",
  "DROP INDEX t.ix WITH (ONLINE = ON)",
  "DROP SCHEMA s",
  "DROP TRIGGER tr ON t",
  "SET NOCOUNT",
  "SET NOCOUNT TRUE",
  "SET [ANSI_NULLS] ON",
  "SET STATISTICS IO",
  "SET LOCK_TIMEOUT 99999999999",
  "SET TEXTSIZE OFF",
  "SET FIPS_FLAGGER N'FULL'",
  "SET IDENTITY_INSERT a.b.c.d.e ON",
  "SET TRANSACTION ISOLATION LEVEL READ",
  "SET @a = 1 = 2",
  "SET @a.x = 1",
  "SET @c = CURSOR FOR SELECT 1",
  "USE",
  "USE master.dbo",
  "SET NOCOUNT ON OFF SET XACT_ABORT ON",
];

/** Malformed scripts for the diagnostics golden: errors per batch, refused GO lines. */
export const MALFORMED_SCRIPTS: readonly string[] = [
  // T6b: one error for a module refused, and recovery around blocks and ENABLE.
  'SELECT 1 CREATE PROC p AS SET QUOTED_IDENTIFIER OFF SELECT 1\nGO\nCREATE TABLE "t" (a int)',
  'CREATE PROC p @a AS SET QUOTED_IDENTIFIER OFF\nGO\nCREATE TABLE "t" (a int)',
  'IF 1=1 CREATE PROC p AS SET QUOTED_IDENTIFIER OFF\nGO\nCREATE TABLE "t" (a int)',
  "BEGIN SELECT (1 SELECT 2 END SELECT 3",
  "IF 1=1 SELECT (1 ELSE SELECT 2\nSELECT 3",
  "SELECT (1\nENABLE TRIGGER tr ON t\nSELECT 2",
  "ALTER TABLE t ADD ( DROP COLUMN IF EXISTS a",
  "SELECT (1\nGO\nSELECT 2",
  "SELECT 1\nCREATE VIEW v AS SELECT 1\nGO\nCREATE VIEW v AS SELECT 1\nGO\nSELECT 2",
  "SELECT 1\nGO(2)\nSELECT 2",
  "SELECT (1\nGO\nSELECT 2\nGO x\nSELECT 3",
  "SELECT 'a\nGO\nSELECT 1\nGO\nSELECT 2",
  "SELECT 1 /* /* */\nGO\nSELECT 2 */",
  'SELECT (1\nSET QUOTED_IDENTIFIER OFF\nGO\nCREATE TABLE "t" (a int)',
  'SELECT TOP ((1\nSET QUOTED_IDENTIFIER OFF\nSELECT "x"',
  "SELECT 1\nexit\nSELECT 2",
];

/** DROP statements every suite reads under both QUOTED_IDENTIFIER settings. */
export const OBJECT_STATEMENTS: readonly string[] = both(OBJECT_PRINTER_CASES, OBJECT_ROWS);
/** DROP statements read under QUOTED_IDENTIFIER ON alone. */
export const OBJECTS_ON_ONLY: readonly string[] = onOnly(OBJECT_PRINTER_CASES, OBJECT_ROWS);
/**
 * Whether a source holds ENABLE or DISABLE TRIGGER at any depth: those sources
 * are module-corpus.ts's, and no other corpus's.
 */
export const holdsEnableTrigger = (text: string): boolean => {
  try {
    return JSON.stringify(createSqlserverGrammar().statements.parse(text)).includes('"kind":"enableTrigger"');
  } catch {
    return /\b(enable|disable)\s+trigger\b/i.test(text);
  }
};
const PROCEDURAL_SOURCE_ROWS = [...SESSION_ROWS, ...PROCEDURAL_ROWS].filter((row) => !holdsEnableTrigger(row.stmt));

/** SET, USE, IF, BEGIN…END, DECLARE, EXEC and PRINT statements every suite reads under both QUOTED_IDENTIFIER settings. */
export const PROCEDURAL_STATEMENTS: readonly string[] = both(PROCEDURAL_PRINTER_CASES, PROCEDURAL_SOURCE_ROWS);
/** The same, read under QUOTED_IDENTIFIER ON alone. */
export const PROCEDURAL_ON_ONLY: readonly string[] = onOnly(PROCEDURAL_PRINTER_CASES, PROCEDURAL_SOURCE_ROWS);
