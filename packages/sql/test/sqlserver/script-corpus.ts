// T6's sources, shared by the printer's round trips (P1–P4), the parity
// goldens, cross-mode.test.ts, format.test.ts and the oracle's PARSEONLY
// pairs: object statements (DROP, and T8's), SET and USE (procedural), and whole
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

/** Object statements (DROP, T6a; T8's) for the printer's layout and spellings, one or more per node kind. */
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
  // T8: schemas, types, sequences, synonyms, databases, users, roles, logins and permissions.
  "CREATE SCHEMA t8_s1 AUTHORIZATION t8_u1\nCREATE TABLE t (a int PRIMARY KEY, b nvarchar(40) NOT NULL)\nCREATE VIEW v AS SELECT a FROM t\nGRANT SELECT ON t TO t8_u2\nDENY DELETE ON t TO t8_u2\nREVOKE INSERT ON t FROM t8_u2",
  "CREATE SCHEMA AUTHORIZATION [t8 u1]",
  "CREATE SCHEMA [select]",
  "ALTER SCHEMA t8_s1 TRANSFER OBJECT::dbo.t",
  "ALTER SCHEMA [from] TRANSFER XML SCHEMA COLLECTION::dbo.x",
  "ALTER SCHEMA t8_s1 TRANSFER [go]",
  "DROP SCHEMA IF EXISTS [where]",
  "CREATE TYPE dbo.[order id] FROM varchar(20) NOT NULL",
  "CREATE TYPE t8_t FROM decimal(10, 2) NULL",
  "CREATE TYPE t8_t FROM dbo.other",
  "CREATE TYPE dbo.t8_lines AS TABLE (id int IDENTITY(1, 1) PRIMARY KEY NONCLUSTERED, sku varchar(20) NOT NULL, qty int DEFAULT 1 CHECK (qty > 0), total AS qty * 2, INDEX ix_sku (sku) INCLUDE (qty), UNIQUE (sku, qty)) WITH (MEMORY_OPTIMIZED = ON)",
  "DROP TYPE IF EXISTS dbo.t8_t",
  "CREATE SEQUENCE dbo.q AS bigint START WITH -5 INCREMENT BY 2 MINVALUE -10 MAXVALUE +1000 CYCLE CACHE 50",
  "CREATE SEQUENCE q NO MINVALUE NO MAXVALUE NO CYCLE NO CACHE",
  "CREATE SEQUENCE [1a] CACHE START WITH 1.5",
  "ALTER SEQUENCE q RESTART WITH 7 INCREMENT BY 1 NO CACHE",
  "ALTER SEQUENCE q RESTART",
  "DROP SEQUENCE IF EXISTS q, dbo.[r s]",
  "CREATE SYNONYM dbo.sy FOR [linked srv].db..[t]",
  "CREATE SYNONYM [select] FOR #t",
  "DROP SYNONYM IF EXISTS sy, dbo.sz",
  "CREATE DATABASE [t8 d1] COLLATE Latin1_General_100_CI_AS_SC_UTF8",
  "CREATE DATABASE t8_d1",
  "DROP DATABASE IF EXISTS t8_d1, [t8 d2], audit",
  "CREATE USER t8_u1 FOR LOGIN [t8 l1] WITH DEFAULT_SCHEMA = [t8 s1], DEFAULT_LANGUAGE = 1033",
  "CREATE USER t8_u1 WITHOUT LOGIN WITH DEFAULT_SCHEMA = dbo, ALLOW_ENCRYPTED_VALUE_MODIFICATIONS = ON",
  "CREATE USER t8_u1 WITH PASSWORD = N'pw', SID = 0x0102, DEFAULT_LANGUAGE = NONE",
  "CREATE USER [d\\u] FROM CERTIFICATE c",
  "CREATE USER t8_u1 FOR ASYMMETRIC KEY [k k]",
  "CREATE USER t8_u1 FROM EXTERNAL PROVIDER",
  "CREATE USER [go]",
  "ALTER USER t8_u1 WITH NAME = [t8 u2], DEFAULT_SCHEMA = NULL, LOGIN = t8_l1, PASSWORD = 'pw' OLD_PASSWORD = 'pw'",
  "DROP USER IF EXISTS [user]",
  "CREATE ROLE t8_r1 AUTHORIZATION [t8 u1]",
  "ALTER ROLE t8_r1 ADD MEMBER [d\\u]",
  "ALTER ROLE t8_r1 DROP MEMBER t8_u1",
  "ALTER ROLE [select] WITH NAME = [x y]",
  "DROP ROLE IF EXISTS t8_r1",
  "CREATE LOGIN t8_l1 WITH PASSWORD = 'pw' MUST_CHANGE, CHECK_EXPIRATION = ON, CHECK_POLICY = ON, DEFAULT_DATABASE = [t8 d1], DEFAULT_LANGUAGE = us_english",
  "CREATE LOGIN t8_l1 WITH PASSWORD = 0x0200 HASHED, SID = 0x0A0B, CREDENTIAL = c",
  "CREATE LOGIN [d\\u] FROM WINDOWS WITH DEFAULT_DATABASE = t8_d1",
  "CREATE LOGIN t8_l1 FROM CERTIFICATE [c c] WITH CREDENTIAL = x",
  "CREATE LOGIN t8_l1 FROM ASYMMETRIC KEY k",
  "CREATE LOGIN t8_l1 FROM EXTERNAL PROVIDER",
  "ALTER LOGIN t8_l1 ENABLE",
  "ALTER LOGIN [d\\u] DISABLE",
  "ALTER LOGIN t8_l1 WITH PASSWORD = 'pw' UNLOCK MUST_CHANGE, NAME = [t8 l2], NO CREDENTIAL",
  "ALTER LOGIN t8_l1 ADD CREDENTIAL c",
  "ALTER LOGIN t8_l1 DROP CREDENTIAL [c c]",
  "DROP LOGIN [d\\u]",
  "GRANT SELECT, INSERT, UPDATE (a, [b c]), REFERENCES ON dbo.t TO t8_u1, public, [t8 u2] WITH GRANT OPTION AS t8_r1",
  "GRANT ALL PRIVILEGES ON t (a) TO t8_u1",
  "GRANT ALL, SELECT ON t TO t8_u1",
  "GRANT CREATE TABLE, VIEW DEFINITION, ALTER ANY USER TO t8_r1",
  "GRANT CONTROL ON XML SCHEMA COLLECTION::dbo.x TO t8_u1",
  "GRANT EXECUTE ON TYPE::dbo.t8_t TO [select]",
  "GRANT IMPERSONATE ON LOGIN::[d\\u] TO t8_l1",
  "DENY SELECT ON OBJECT::t (a) TO t8_u1 CASCADE AS t8_u2",
  "DENY ALL TO t8_u1",
  "REVOKE GRANT OPTION FOR SELECT ON SCHEMA::t8_s1 FROM t8_u1, t8_u2 CASCADE AS t8_r1",
  "REVOKE VIEW DEFINITION TO t8_u1",
  // Statements in a row, with no `;`.
  "GRANT SELECT ON t TO t8_u1 DENY INSERT ON t TO t8_u1 REVOKE UPDATE ON t FROM t8_u1 CREATE ROLE t8_r1 DROP ROLE t8_r1",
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
  // T9: control flow, errors and transactions.
  "WHILE @i < 10 BEGIN SET @i += 1; IF @i = 5 CONTINUE; IF @i = 8 BREAK; END",
  "WHILE EXISTS (SELECT * FROM dbo.queue WHERE processed = 0 AND attempts < 3 AND created_at > @since) DELETE TOP (100) FROM dbo.queue",
  "retry: SET @n += 1 IF @n < 3 GOTO retry",
  "GO: PRINT 1",
  "Done: RETURN",
  "RETURN @status",
  "RETURN (SELECT COUNT(*) FROM dbo.orders WHERE customer_id = @customer_id AND status = 'open' AND total > 100)",
  "RETURN SELECT 1",
  "WAITFOR DELAY '00:00:05'",
  "WAITFOR TIME @at",
  "BEGIN TRY INSERT t VALUES (1) END TRY BEGIN CATCH THROW; END CATCH",
  "BEGIN TRY SELECT 1 END TRY BEGIN CATCH END CATCH",
  "BEGIN TRY BEGIN TRAN; UPDATE t SET a = 1; COMMIT TRAN; END TRY BEGIN CATCH IF @@TRANCOUNT > 0 ROLLBACK TRAN; THROW 50001, N'update failed', 1; END CATCH",
  "THROW -1, @message, @state",
  "lbl: THROW 50000, 'x', 1",
  "RAISERROR ('x', 16, 1)",
  "RAISERROR (N'The value %d is out of range for the column %s, which takes at most %d', 16, 1, @value, @column, @max) WITH NOWAIT, LOG",
  "BEGIN TRAN",
  "BEGIN TRANSACTION [load 1] WITH MARK N'nightly load'",
  "BEGIN DISTRIBUTED TRAN @t WITH MARK",
  "COMMIT",
  "COMMIT TRANSACTION @t WITH (DELAYED_DURABILITY = ON)",
  "COMMIT WORK",
  "ROLLBACK TRAN sp1",
  "ROLLBACK WORK",
  "SAVE TRANSACTION sp1",
  // T9: cursors, EXEC's forms, EXECUTE AS, REVERT and SET on a member.
  "DECLARE c CURSOR FOR SELECT 1",
  "DECLARE orders_cursor CURSOR LOCAL FAST_FORWARD READ_ONLY FOR SELECT id, customer_id, total FROM dbo.orders WHERE status = 0 ORDER BY id",
  "DECLARE [c d] INSENSITIVE SCROLL CURSOR FOR SELECT a FROM t FOR READ ONLY",
  "DECLARE c CURSOR GLOBAL FOR SELECT a, b FROM t FOR UPDATE OF a, t.b",
  "DECLARE [symmetric] CURSOR FOR SELECT 1 FOR UPDATE",
  "DECLARE @c CURSOR, @n int",
  "SET @c = CURSOR LOCAL STATIC FOR SELECT a FROM t",
  "OPEN c",
  "OPEN GLOBAL [global]",
  "CLOSE [master]",
  "DEALLOCATE @c",
  "FETCH c",
  "FETCH FROM GLOBAL c INTO @a",
  "FETCH NEXT FROM c INTO @customer_id, @total, @status, @a_variable_with_a_long_name, @another_one",
  "FETCH ABSOLUTE -5 FROM @c",
  "FETCH RELATIVE @n FROM c",
  "FETCH next",
  "EXEC p WITH RECOMPILE",
  "EXEC dbo.report @from = '2026-01-01', @to = '2026-12-31' WITH RECOMPILE, RESULT SETS ((id int NOT NULL, name nvarchar(100) COLLATE Latin1_General_CI_AS NULL), AS OBJECT dbo.t, AS TYPE dbo.tt, AS FOR XML)",
  "EXEC p WITH RESULT SETS UNDEFINED",
  "EXEC ('SELECT ?, ?', 1, @x OUTPUT) AT [linked server]",
  "EXEC ('SELECT 1') AS LOGIN = N't8_l1' AT DATA_SOURCE ds WITH RESULT SETS NONE",
  "EXECUTE AS USER = 't8_u1' WITH NO REVERT",
  "EXEC AS LOGIN = @login WITH COOKIE INTO @cookie",
  "EXECUTE AS CALLER",
  "REVERT",
  "REVERT WITH COOKIE = @cookie",
  "SET @x.modify('delete /a')",
  "SET @g.STSrid += 1",
  "SET @p.[select].b = 1",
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
  "DROP AGGREGATE a",
  "CREATE SCHEMA t8_s1 SELECT 1",
  "SELECT 1 CREATE SCHEMA t8_s1",
  "CREATE SCHEMA t8_s1 CREATE INDEX ix ON t (a)",
  "CREATE TYPE t8_t AS TABLE (a int CONSTRAINT pk PRIMARY KEY)",
  "CREATE TYPE t8_t AS TABLE (a int REFERENCES x (a))",
  "CREATE TYPE t8_t EXTERNAL NAME a.b",
  "CREATE SEQUENCE q START WITH 1 START WITH 2",
  "ALTER SEQUENCE q AS int",
  "CREATE DATABASE t8_d1 CONTAINMENT = PARTIAL",
  "DROP DATABASE SCOPED CREDENTIAL c",
  "CREATE SERVER ROLE r",
  "ALTER TYPE t",
  "DROP LOGIN IF EXISTS t8_l1",
  "CREATE LOGIN t8_l1 WITH DEFAULT_DATABASE = master",
  "CREATE LOGIN t8_l1 WITH PASSWORD = 0x01",
  "GRANT FOO ON t TO t8_u1",
  "GRANT SELECT ON XML SCHEMA COLLECTION::x TO t8_u1",
  "GRANT CREATE SEQUENCE TO t8_u1",
  "GRANT INSERT (a) ON t TO t8_u1",
  "DENY SELECT ON t TO t8_u1 WITH GRANT OPTION",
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
  "SET @a.x() = 1",
  "SET @c += CURSOR FOR SELECT 1",
  "USE",
  "USE master.dbo",
  "SET NOCOUNT ON OFF SET XACT_ABORT ON",
  // T9: control flow, cursors and EXEC's forms.
  "WHILE 1=0",
  "BEGIN TRY END TRY BEGIN CATCH SELECT 1 END CATCH",
  "BEGIN TRY SELECT 1 END TRY; BEGIN CATCH SELECT 2 END CATCH",
  "SELECT 1 THROW 50000, 'x', 1",
  "THROW 50000, 'x'",
  "RAISERROR ('x', 16)",
  "BEGIN TRAN 't'",
  "GOTO [lbl] lbl: PRINT 1",
  "select: SELECT 1",
  "WAITFOR DELAY 1",
  "DECLARE c CURSOR FOO FOR SELECT 1",
  "FETCH NEXT c",
  "OPEN SYMMETRIC KEY k DECRYPTION BY PASSWORD = 'x'",
  "EXEC p WITH RECOMPILE, RECOMPILE",
  "EXEC ('SELECT ?', 1)",
  "EXECUTE AS SELF",
  "SELEC 1 WHILE 1=0 BREAK COMMIT SELEC 2 THROW",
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

/** Object statements every suite reads under both QUOTED_IDENTIFIER settings. */
export const OBJECT_STATEMENTS: readonly string[] = both(OBJECT_PRINTER_CASES, OBJECT_ROWS);
/** Object statements read under QUOTED_IDENTIFIER ON alone. */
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
