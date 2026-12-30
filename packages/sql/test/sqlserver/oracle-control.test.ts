// The control-flow run check's allowlist (oracle-control.ts), without a server.

import { describe, expect, it } from "vitest";
import { createSqlserverGrammar } from "../../src/sqlserver/grammar";
import { CONTROL_ROWS } from "./control-rows";
import { MODULE_ROWS } from "./module-rows";
import { controlProblems, moduleCreatable } from "./oracle-control";

const grammar = createSqlserverGrammar();
const problems = (text: string) => controlProblems(grammar.statements.parse(text));

describe("the control-flow run check's allowlist", () => {
  it("admits control flow over variables, table variables, #temp tables, the fixture and LOCAL cursors", () => {
    for (const text of [
      "DECLARE @i int = 0; WHILE @i < 3 BEGIN SET @i += 1; IF @i = 2 CONTINUE; PRINT @i; END",
      "BEGIN TRY SELECT 1/0 END TRY BEGIN CATCH SELECT ERROR_NUMBER(), ERROR_MESSAGE() END CATCH",
      "DECLARE @n int = 0; again: SET @n += 1 IF @n < 3 GOTO again PRINT @n",
      "RAISERROR ('x %d', 10, 1, 5) WITH NOWAIT",
      "BEGIN TRY THROW 50001, 'boom', 2 END TRY BEGIN CATCH PRINT ERROR_STATE() END CATCH",
      "DECLARE @t TABLE (a int); INSERT @t SELECT a FROM dbo.t; UPDATE @t SET a += 1; DELETE @t WHERE a > 3; SELECT * FROM @t",
      "CREATE TABLE #x (a int); INSERT #x VALUES (1); SELECT a INTO #y FROM #x; SELECT * FROM #y",
      "DECLARE @a int; DECLARE c CURSOR LOCAL FOR SELECT a FROM t ORDER BY a; OPEN c; FETCH NEXT FROM c INTO @a; WHILE @@FETCH_STATUS = 0 FETCH NEXT FROM c INTO @a; CLOSE c; DEALLOCATE c",
      "DECLARE @c CURSOR; SET @c = CURSOR LOCAL FOR SELECT 1; OPEN @c; CLOSE @c; DEALLOCATE @c",
      "WITH c AS (SELECT a FROM u) SELECT x.a FROM c x JOIN t ON t.a = x.a",
      "SET NOCOUNT ON; SELECT @@ROWCOUNT",
    ]) {
      expect(problems(text), text).toEqual([]);
    }
  });

  it("refuses what reaches outside the session or differs by run", () => {
    for (const text of [
      "EXEC p",
      "EXEC ('SELECT 1')",
      "IF 1=1 EXEC sp_configure",
      "BEGIN TRAN",
      "COMMIT",
      "ROLLBACK",
      "SAVE TRAN s",
      "WAITFOR DELAY '00:00:01'",
      "EXECUTE AS USER = 't8_u1'",
      "REVERT",
      "DECLARE c CURSOR FOR SELECT 1",
      "DECLARE c CURSOR GLOBAL FOR SELECT 1",
      "OPEN GLOBAL c",
      "INSERT t VALUES (1)",
      "UPDATE u SET a = 1",
      "DELETE FROM dbo.t",
      "CREATE TABLE x (a int)",
      "SELECT a INTO x FROM t",
      "SELECT * FROM otherdb.dbo.t",
      "SELECT * FROM sys.objects",
      "SELECT * FROM f(1)",
      "SELECT GETDATE()",
      "SELECT NEWID()",
      "PRINT CURRENT_TIMESTAMP",
      "BEGIN TRY SELECT 1/0 END TRY BEGIN CATCH SELECT ERROR_LINE() END CATCH",
      "SELECT @@SPID",
      "RAISERROR ('x', 20, 1) WITH LOG",
      "RAISERROR ('x', @s, 1)",
      "SELECT * FROM OPENQUERY(srv, 'SELECT 1')",
      "SELECT * FROM OPENJSON((SELECT TOP 1 s FROM t))",
      "SET QUOTED_IDENTIFIER OFF",
      "DECLARE c CURSOR LOCAL FOR SELECT a FROM t; OPEN c; FETCH NEXT FROM c",
      "USE master",
      "DROP TABLE #x",
    ]) {
      expect(problems(text), text).not.toEqual([]);
    }
  });

  it("admits every row flagged run: true", () => {
    for (const row of CONTROL_ROWS.filter((r) => r.run === true)) {
      expect(problems(row.stmt), row.note).toEqual([]);
    }
    expect(CONTROL_ROWS.filter((r) => r.run === true).length).toBeGreaterThanOrEqual(40);
  });
});

describe("the module check", () => {
  it("creates no parse-only module row", () => {
    expect(moduleCreatable({})).toBe(true);
    expect(moduleCreatable({ parseOnly: "a body naming a principal" })).toBe(false);
    // Every module row whose body holds EXECUTE AS, or a DDL trigger's with T9's statements, is parse-only.
    for (const row of MODULE_ROWS) {
      if (row.expect !== "accepted") continue;
      const tree = grammar.statements.parse(row.stmt);
      const kinds = JSON.stringify(tree);
      const executeAs = kinds.includes('"kind":"executeAsStatement"');
      const ddlTrigger =
        /"target":"(database|allServer)"/.test(kinds) &&
        /"kind":"(rollback|commit|waitfor|throw|raiserror|executeAsStatement|beginTransaction|saveTransaction)"/.test(
          kinds,
        );
      if (executeAs || ddlTrigger) expect(moduleCreatable(row), row.note).toBe(false);
    }
  });
});
