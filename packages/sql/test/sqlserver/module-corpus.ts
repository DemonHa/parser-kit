// T6b's module sources, shared by the module printer's round trips (P1–P4),
// the parity goldens, cross-mode.test.ts, format.test.ts and the oracle's
// PARSEONLY pairs: procedures, functions and triggers (each alone in its
// batch), and ENABLE / DISABLE TRIGGER, whose rows live in procedural-rows.ts
// but whose sources live here alone (`holdsEnableTrigger`). The family list is
// the printer cases, then every accepted row the parser reads under both
// QUOTED_IDENTIFIER settings whose bodies hold no `"`; the rest, read under ON
// alone, go to the `_ON_ONLY` list (an opaque body holding `"` means what the
// source's setting says, which a printed statement alone doesn't carry).

import { createSqlserverGrammar } from "../../src/sqlserver/grammar";
import { MODULE_ROWS } from "./module-rows";
import type { StmtRow } from "./oracle-corpus";
import { PROCEDURAL_ROWS } from "./procedural-rows";
import { holdsEnableTrigger } from "./script-corpus";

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
const SOURCE_ROWS = [...MODULE_ROWS, ...PROCEDURAL_ROWS.filter((row) => holdsEnableTrigger(row.stmt))];

/** Modules and ENABLE / DISABLE TRIGGER for the printer's layout and spellings, one or more per node kind. */
export const MODULE_PRINTER_CASES: readonly string[] = [
  "CREATE PROCEDURE p AS SELECT 1",
  "create proc dbo.p as select 1",
  "CREATE OR ALTER PROC p;2 @a int = 1 OUT, @b varchar(10) = 'x', @c dbo.tt READONLY WITH RECOMPILE, EXECUTE AS OWNER FOR REPLICATION AS SELECT 1",
  "ALTER PROCEDURE [select] (@a AS int NULL = -1, @b money = - $5, @c varbinary(2) = 0x1, @d int = NULL, @e varchar(9) = abc) AS",
  "CREATE PROC p @c CURSOR VARYING OUTPUT, @d int NOT NULL, @e int = DEFAULT, @f int = @@ROWCOUNT, @g varchar(9) = [go] AS SELECT 1",
  "CREATE PROC p WITH EXECUTE AS N'dbo', ENCRYPTION AS\nBEGIN\n  -- a comment kept in the body\n  SET NOCOUNT ON;\n  SELECT 1; /* another */\nEND",
  "CREATE PROC p AS SELECT 1 GO",
  "CREATE PROC p AS go_label: SELECT 1",
  "CREATE FUNCTION dbo.f() RETURNS int AS BEGIN RETURN 1 END",
  "CREATE OR ALTER FUNCTION f(@a int = 1, @b AS varchar(10) NULL, @c dbo.tt READONLY, @d int NOT NULL) RETURNS varchar(max) WITH SCHEMABINDING, ENCRYPTION, RETURNS NULL ON NULL INPUT, EXECUTE AS CALLER, INLINE = OFF BEGIN RETURN '' END",
  "ALTER FUNCTION f(@a int) RETURNS int WITH CALLED ON NULL INPUT, NATIVE_COMPILATION, INLINE = ON AS BEGIN RETURN 1 END",
  "CREATE FUNCTION f() RETURNS TABLE AS RETURN (SELECT 1 a)",
  "CREATE FUNCTION f() RETURNS TABLE WITH SCHEMABINDING RETURN SELECT 1 a",
  "CREATE FUNCTION f() RETURNS @t TABLE (a int PRIMARY KEY, b int DEFAULT 1, c AS a + 1, CHECK (a > 0), INDEX ix (b)) WITH EXECUTE AS SELF AS BEGIN RETURN END",
  "CREATE TRIGGER tr ON t AFTER INSERT AS SELECT 1",
  "CREATE OR ALTER TRIGGER dbo.tr ON dbo.t WITH ENCRYPTION, EXECUTE AS CALLER FOR insert, update, delete NOT FOR REPLICATION AS IF UPDATE(a) PRINT 'x'",
  "ALTER TRIGGER tr ON t INSTEAD OF DELETE AS SELECT 1",
  "CREATE TRIGGER tr ON DATABASE FOR CREATE_TABLE, drop_table AS PRINT 'ddl'",
  "CREATE TRIGGER tr ON ALL SERVER WITH EXECUTE AS 'sa' AFTER LOGON AS SELECT 1",
  "CREATE TRIGGER [on] ON [select] AFTER INSERT AS SELECT 1",
  "ENABLE TRIGGER tr ON t",
  "DISABLE TRIGGER tr, dbo.tr2, [go] ON dbo.t",
  "ENABLE TRIGGER ALL ON DATABASE",
  "DISABLE TRIGGER ALL ON ALL SERVER",
  "ENABLE TRIGGER [all] ON [database]",
  "ENABLE TRIGGER a_trigger_with_a_long_name, another_trigger_with_a_long_name ON dbo.a_table_with_a_long_name",
  "IF 1=1 ENABLE TRIGGER tr ON t ELSE DISABLE TRIGGER tr ON t",
  // T9: bodies as statements.
  "CREATE PROC dbo.add_order @customer_id int, @total decimal(12, 2), @id int = NULL OUTPUT AS BEGIN SET NOCOUNT ON; INSERT INTO dbo.orders (customer_id, total) VALUES (@customer_id, @total); SET @id = SCOPE_IDENTITY(); END",
  "CREATE PROC p AS SET NOCOUNT ON BEGIN TRY BEGIN TRAN UPDATE t SET a = 1 COMMIT END TRY BEGIN CATCH IF @@TRANCOUNT > 0 ROLLBACK; THROW; END CATCH",
  "CREATE PROC p AS MERGE t USING u ON 1 = 1 WHEN MATCHED THEN DELETE; RETURN",
  "CREATE PROC p AS done: RETURN",
  "CREATE TRIGGER tr ON t AFTER UPDATE AS IF UPDATE(a) AND NOT UPDATE([select]) RAISERROR ('a changed', 10, 1)",
  "CREATE FUNCTION f(@n int) RETURNS int AS BEGIN DECLARE @r int = 1; WHILE @n > 1 BEGIN SET @r *= @n; SET @n -= 1; END; RETURN @r; END;",
  "CREATE FUNCTION f() RETURNS TABLE AS RETURN WITH c AS (SELECT 1 a) SELECT a FROM c",
  "CREATE FUNCTION f() RETURNS TABLE AS RETURN (WITH c AS (SELECT 1 a) SELECT a FROM c)",
  "CREATE FUNCTION f() RETURNS TABLE AS RETURN SELECT a_column_with_a_long_name, another_column_with_a_long_name FROM dbo.a_table_with_a_long_name",
];

/** Malformed modules for the diagnostics golden. */
export const MALFORMED_MODULES: readonly string[] = [
  "CREATE PROC p",
  "CREATE PROC p @a int, AS SELECT 1",
  "CREATE PROC p WITH FOO AS SELECT 1",
  "CREATE FUNCTION f() RETURNS int AS SELECT 1",
  "CREATE FUNCTION f() RETURNS TABLE AS BEGIN RETURN END",
  "CREATE TRIGGER tr ON t AFTER INSERT, INSERT AS SELECT 1",
  "CREATE TRIGGER tr ON t AFTER INSERT AS",
  "CREATE PROC p AS EXTERNAL NAME a.b.c",
  "CREATE OR ALTER TABLE t (a int)",
  "ENABLE TRIGGER tr",
  "ENABLE TRIGGER dbo.tr ON DATABASE",
  "CREATE PROC p AS SELECT 'a",
  // T9: bodies. A procedure's or trigger's body recovers inside itself; a function's drains its batch.
  "CREATE PROC p AS SELECT 1 END",
  "CREATE PROC p AS SELEC 1 SELECT 2 SELEC 3",
  "CREATE PROC p AS SELECT 1 CREATE VIEW v AS SELECT 1",
  "CREATE TRIGGER tr ON t AFTER INSERT AS PRINT 1 END",
  "CREATE FUNCTION f() RETURNS int AS BEGIN SELEC 1 RETURN 1 END",
  "CREATE FUNCTION f() RETURNS int AS BEGIN RETURN 1 END SELECT 1",
  "CREATE FUNCTION f() RETURNS int AS BEGIN TRY RETURN 1 END TRY BEGIN CATCH END CATCH",
];

const both = (cases: readonly string[], rows: readonly StmtRow[]) => [
  ...new Set([...cases, ...accepted(rows)].filter((text) => readsUnder(["QUOTED_IDENTIFIER_OFF"], text))),
];
const onOnly = (cases: readonly string[], rows: readonly StmtRow[]) => [
  ...new Set(
    [...cases, ...accepted(rows)].filter(
      (text) => readsUnder([], text) && !readsUnder(["QUOTED_IDENTIFIER_OFF"], text),
    ),
  ),
];

/** Modules and ENABLE / DISABLE TRIGGER every suite reads under both QUOTED_IDENTIFIER settings. */
export const MODULE_STATEMENTS: readonly string[] = both(MODULE_PRINTER_CASES, SOURCE_ROWS);
/** The same, read under QUOTED_IDENTIFIER ON alone (or whose bodies hold `"`). */
export const MODULE_ON_ONLY: readonly string[] = onOnly(MODULE_PRINTER_CASES, SOURCE_ROWS);
