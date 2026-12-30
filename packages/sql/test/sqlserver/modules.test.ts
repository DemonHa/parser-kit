// SQL Server modules: procedure, function and trigger headers (T6b) and bodies
// (T9: statement trees, body mode, drain against recovery), and ENABLE /
// DISABLE TRIGGER: trees, spans and messages. What both
// servers answer is module-rows.ts's and procedural-rows.ts's (acceptance.test.ts
// holds the parser to them); the printer is modules-print.test.ts's; 111, the
// QUOTED_IDENTIFIER switch and recovery across batches are script.test.ts's.

import { ParseError, stripSpans } from "@parser-kit/core";
import { describe, expect, it } from "vitest";
import { createSqlserverGrammar, type Stmt } from "../../src/sqlserver/grammar";
import type { ProcedureStmt } from "../../src/sqlserver/modules";

const grammar = createSqlserverGrammar();
const tree = (text: string) => stripSpans(grammar.statement.parse(text));
const one = (text: string) => grammar.statements.parse(text)[0] as Stmt;
const errorOf = (text: string): string => {
  try {
    grammar.statements.parse(text);
  } catch (error) {
    if (error instanceof ParseError) return error.message;
    throw error;
  }
  throw new Error(`parsed: ${text}`);
};

describe("procedures", () => {
  it("reads the header, dropping spellings that change nothing", () => {
    // oracle: parameters: in parentheses
    expect(tree("CREATE PROC p (@a AS int = 1 OUT) WITH RECOMPILE FOR REPLICATION AS SELECT 1")).toEqual({
      kind: "createProcedure",
      name: ["p"],
      parameters: [
        { name: "@a", type: { kind: "dataType", name: ["int"] }, default: { kind: "number", raw: "1" }, output: true },
      ],
      options: [{ kind: "moduleOption", name: "recompile" }],
      forReplication: true,
      body: [{ kind: "select", items: [{ kind: "expr", expr: { kind: "number", raw: "1" } }] }],
    });
    expect(tree("CREATE PROCEDURE p @a int AS SELECT 1")).toEqual(tree("CREATE PROC p (@a AS int) AS SELECT 1"));
    // oracle: procedure: CREATE OR ALTER
    expect(tree("CREATE OR ALTER PROC dbo.p;2 AS")).toMatchObject({
      kind: "createProcedure",
      orAlter: true,
      name: ["dbo", "p"],
      number: "2",
    });
    // oracle: procedure: ALTER
    expect(tree("ALTER PROC p AS SELECT 1")).toMatchObject({ kind: "alterProcedure" });
  });

  it("reads parameters: cursors, nullability, every default kind, READONLY", () => {
    const params = (
      tree(
        "CREATE PROC p @c CURSOR VARYING OUTPUT, @n int NOT NULL, @d int = DEFAULT, @w varchar(9) = [go], @m money = - $5, @s nvarchar(9) = N'x', @t dbo.tt READONLY, @@g int = @@ROWCOUNT AS",
      ) as ProcedureStmt
    ).parameters;
    expect(params.map((p) => [p.name, p.default?.kind ?? null])).toEqual([
      ["@c", null],
      ["@n", null],
      ["@d", "default"],
      ["@w", "name"],
      ["@m", "unary"],
      ["@s", "string"],
      ["@t", null],
      ["@@g", "globalVariable"],
    ]);
    expect(params[0]).toMatchObject({ type: { kind: "cursor" }, varying: true, output: true });
    expect(params[1]).toMatchObject({ nullable: false });
    expect(params[6]).toMatchObject({ readonly: true });
  });

  it("refuses what the servers refuse, with their checks named", () => {
    // oracle: check: procedure: no database part (166)
    expect(errorOf("CREATE PROC a.b.c AS SELECT 1")).toBe("A module's name can't name a database (1:12)");
    // oracle: check: parameters: a name twice (134)
    expect(errorOf("CREATE PROC p @a int, @A int AS SELECT 1")).toBe("The parameter @A is declared twice (1:22)");
    // oracle: check: procedure options: SCHEMABINDING alone (10796)
    expect(errorOf("CREATE PROC p WITH SCHEMABINDING AS SELECT 1")).toBe(
      "SCHEMABINDING here needs NATIVE_COMPILATION (1:19)",
    );
    // oracle: check: procedure options: an option twice (1039)
    expect(errorOf("CREATE PROC p WITH RECOMPILE, RECOMPILE AS SELECT 1")).toBe("An option is written once (1:30)");
    // oracle: parameters: a minus before binary
    expect(errorOf("CREATE PROC p @a int = -0x1 AS SELECT 1")).toBe('Expected a number but found "1" (1:24)');
    expect(errorOf("CREATE PROC p AS EXTERNAL NAME a.b.c")).toBe("CLR modules are not supported yet (1:17)");
  });
});

describe("bodies (T9)", () => {
  it("read a procedure's or trigger's statements to the batch's end", () => {
    const proc = one("CREATE PROC p AS\r\nSELECT 1; -- one\r\n/* two */ SELECT 2;") as ProcedureStmt;
    expect(proc.body.map((s) => s.kind)).toEqual(["select", "select"]);
    expect(proc.body[0]!.span).toEqual({ start: { row: 2, col: 0 }, end: { row: 2, col: 8 } });
    // oracle: procedure: the body runs to the batch's end
    expect(grammar.statements.parse("CREATE PROC p AS BEGIN SELECT 1 END SELECT 2")).toHaveLength(1);
    expect(tree("CREATE TRIGGER tr ON t AFTER INSERT AS IF UPDATE(a) PRINT 'x' RETURN")).toMatchObject({
      body: [{ kind: "if" }, { kind: "return" }],
    });
  });

  it("refuse what the servers refuse in a body's statements", () => {
    // oracle: body: a misspelt statement in a procedure's body
    expect(errorOf("CREATE PROC p AS SELEC 1")).toBe('Expected a statement but found "selec" (1:17)');
    expect(errorOf("CREATE PROC p AS SELECT 'a")).toBe("Unterminated string (1:24)");
    // oracle: body: a stray END in a procedure's body
    expect(errorOf("CREATE PROC p AS SELECT 1 END")).toBe('Expected ";" or the next statement but found "end" (1:26)');
    // oracle: body: a stray ELSE in a procedure's body
    expect(errorOf("CREATE PROC p AS SELECT 1 ELSE PRINT 1")).toBe(
      'Expected ";" or the next statement but found "else" (1:26)',
    );
    // oracle: body: a stray END in a trigger's body
    expect(errorOf("CREATE TRIGGER tr ON t AFTER INSERT AS PRINT 1 END")).toMatch(/but found "end"/);
  });

  it("refuse a view, module or schema in a body as the servers do (156), never 111", () => {
    // oracle: body: a view first in a procedure's body
    expect(errorOf("CREATE PROC p AS CREATE VIEW v AS SELECT 1")).toBe(
      "CREATE VIEW can't stand inside a module's body (1:17)",
    );
    // oracle: body: a view after a statement in a procedure's body
    expect(errorOf("CREATE PROC p AS SELECT 1 CREATE VIEW v AS SELECT 1")).toBe(
      "CREATE VIEW can't stand inside a module's body (1:26)",
    );
    // oracle: body: a procedure after a statement in a procedure's body
    expect(errorOf("CREATE PROC p AS SELECT 1 CREATE PROC q AS SELECT 1")).toBe(
      "CREATE PROCEDURE can't stand inside a module's body (1:26)",
    );
    // oracle: body: a schema after a statement in a procedure's body
    expect(errorOf("CREATE PROC p AS SELECT 1 CREATE SCHEMA s")).toBe(
      "CREATE SCHEMA can't stand inside a module's body (1:26)",
    );
    // oracle: body: a view after a statement in BEGIN…END
    expect(errorOf("BEGIN SELECT 1 CREATE VIEW v AS SELECT 1 END")).toBe(
      "CREATE VIEW can't stand inside IF or BEGIN…END (1:15)",
    );
    // oracle: body: a schema after a statement in BEGIN…END
    expect(errorOf("BEGIN SELECT 1 CREATE SCHEMA s END")).toBe(
      "CREATE SCHEMA can't stand inside IF or BEGIN…END (1:15)",
    );
    // oracle: check: body: USE in a procedure (154)
    expect(tree("CREATE PROC p AS USE master")).toMatchObject({ body: [{ kind: "use" }] });
  });

  it("can be empty only for a procedure", () => {
    // oracle: procedure: an empty body
    expect(one("CREATE PROC p AS")).toMatchObject({ body: [] });
    expect(one("CREATE PROC p AS ;")).toMatchObject({ body: [] });
    // oracle: body: a trigger's `;`s alone
    expect(errorOf("CREATE TRIGGER tr ON t AFTER INSERT AS ;;")).toMatch(/^Expected a statement/);
    // oracle: body: a trigger's `;` then a statement
    expect(one("CREATE TRIGGER tr ON t AFTER INSERT AS ; SELECT 1")).toMatchObject({ body: [{ kind: "select" }] });
    // oracle: trigger: an empty body
    expect(errorOf("CREATE TRIGGER tr ON t AFTER INSERT AS")).toBe(
      "Expected a statement but found end of input (1:38)",
    );
  });

  it("read a function's one BEGIN…END or RETURN query, an optional `;`, then nothing", () => {
    // oracle: function: no AS
    expect(tree("CREATE FUNCTION f() RETURNS int BEGIN RETURN 1 END")).toMatchObject({
      body: { kind: "block", statements: [{ kind: "return", value: { kind: "number", raw: "1" } }] },
    });
    // oracle: function: inline, parenthesised
    expect(tree("CREATE FUNCTION f() RETURNS TABLE AS RETURN (SELECT 1 a)")).toMatchObject({
      body: { kind: "returnQuery", query: { kind: "parenQuery" } },
    });
    // oracle: function: an inline body with WITH
    expect(tree("CREATE FUNCTION f() RETURNS TABLE AS RETURN WITH c AS (SELECT 1 a) SELECT a FROM c")).toMatchObject({
      body: { kind: "returnQuery", query: { with: [{ name: "c" }] } },
    });
    // oracle: function: an inline body with WITH in parentheses
    expect(tree("CREATE FUNCTION f() RETURNS TABLE AS RETURN (WITH c AS (SELECT 1 a) SELECT a FROM c)")).toMatchObject({
      body: { kind: "returnQuery", parenthesized: true, query: { with: [{ name: "c" }] } },
    });
    // oracle: function: two `;`s after the body
    expect(tree("CREATE FUNCTION f() RETURNS int AS BEGIN RETURN 1 END;;")).toMatchObject({ body: { kind: "block" } });
    // oracle: function: a `;` after END
    expect(tree("CREATE FUNCTION f() RETURNS int AS BEGIN RETURN 1 END;")).toMatchObject({ body: { kind: "block" } });
    // oracle: function: a scalar body not BEGIN
    expect(errorOf("CREATE FUNCTION f() RETURNS int AS SELECT 1")).toBe('Expected BEGIN but found "select" (1:35)');
    // oracle: function: an inline body not RETURN
    expect(errorOf("CREATE FUNCTION f() RETURNS TABLE AS BEGIN RETURN END")).toBe(
      'Expected RETURN but found "begin" (1:37)',
    );
    // oracle: function: BEGIN TRY as a body
    expect(errorOf("CREATE FUNCTION f() RETURNS int AS BEGIN TRY RETURN 1 END TRY BEGIN CATCH END CATCH")).toBe(
      "A function's body is one plain BEGIN…END (1:35)",
    );
    // oracle: body: a statement after a function's END
    expect(errorOf("CREATE FUNCTION f() RETURNS int AS BEGIN RETURN 1 END; SELECT 1")).toBe(
      'Expected the end of the batch after the function\'s body but found "select" (1:55)',
    );
    // oracle: body: a statement after an inline function's query
    expect(errorOf("CREATE FUNCTION f() RETURNS TABLE AS RETURN SELECT 1 a SELECT 2")).toMatch(
      /^Expected the end of the batch after the function's body/,
    );
  });

  it("can't be reached from the expression roots", () => {
    expect(() => grammar.expression.parse("CREATE PROC p AS SELECT 1")).toThrow(ParseError);
  });
});

describe("functions", () => {
  it("read their parameters, RETURNS and options", () => {
    expect(
      tree(
        "CREATE FUNCTION f(@a int = 1) RETURNS int WITH SCHEMABINDING, INLINE = OFF, EXECUTE AS 'dbo' BEGIN RETURN 1 END",
      ),
    ).toMatchObject({
      kind: "createFunction",
      returns: { kind: "scalar", type: { name: ["int"] } },
      options: [
        { kind: "moduleOption", name: "schemabinding" },
        { kind: "inline", on: false },
        { kind: "executeAs", as: { string: "dbo" } },
      ],
    });
    expect(tree("CREATE FUNCTION f() RETURNS TABLE RETURN SELECT 1 a")).toMatchObject({ returns: { kind: "table" } });
    // oracle: function: a multi-statement function
    expect(tree("CREATE FUNCTION f() RETURNS @t TABLE (a int PRIMARY KEY) AS BEGIN RETURN END")).toMatchObject({
      returns: { kind: "tableVariable", variable: "@t", items: [{ kind: "column", name: "a" }] },
    });
  });

  it("refuse what the servers refuse, with their checks named", () => {
    // oracle: check: function: no OUTPUT parameter (181)
    expect(errorOf("CREATE FUNCTION f(@a int OUTPUT) RETURNS int AS BEGIN RETURN 1 END")).toBe(
      "A function's parameter can't be OUTPUT (1:25)",
    );
    // oracle: check: function: no cursor parameter (5306)
    expect(errorOf("CREATE FUNCTION f(@a cursor) RETURNS int AS BEGIN RETURN 1 END")).toBe(
      "A function's parameter can't be a cursor (1:21)",
    );
    // oracle: check: function: no temporary function (1074)
    expect(errorOf("CREATE FUNCTION #f() RETURNS int AS BEGIN RETURN 1 END")).toBe(
      "A function can't be temporary (1:16)",
    );
    // oracle: check: function options: both null-input options (1052)
    expect(
      errorOf(
        "CREATE FUNCTION f() RETURNS int WITH RETURNS NULL ON NULL INPUT, CALLED ON NULL INPUT AS BEGIN RETURN 1 END",
      ),
    ).toBe("RETURNS NULL ON NULL INPUT and CALLED ON NULL INPUT conflict (1:65)");
    // oracle: check: function options: EXECUTE AS on an inline function (487)
    expect(errorOf("CREATE FUNCTION f() RETURNS TABLE WITH EXECUTE AS CALLER AS RETURN SELECT 1 a")).toBe(
      "An inline function takes no EXECUTE AS (1:39)",
    );
    // oracle: function options: INLINE twice
    expect(one("CREATE FUNCTION f() RETURNS int WITH INLINE = OFF, INLINE = ON AS BEGIN RETURN 1 END")).toMatchObject({
      kind: "createFunction",
    });
  });

  it("refuse, in a table type, what a table type refuses", () => {
    // oracle: table type: a named constraint
    expect(
      errorOf("CREATE FUNCTION f() RETURNS @t TABLE (a int, CONSTRAINT pk PRIMARY KEY (a)) AS BEGIN RETURN END"),
    ).toBe("A table type takes no named constraint (1:45)");
    // oracle: table type: SPARSE
    expect(errorOf("CREATE FUNCTION f() RETURNS @t TABLE (a int SPARSE) AS BEGIN RETURN END")).toBe(
      "A table type takes no SPARSE (1:44)",
    );
    // oracle: table type: only computed columns, PERSISTED
    expect(errorOf("CREATE FUNCTION f() RETURNS @t TABLE (c AS 1 PERSISTED) AS BEGIN RETURN END")).toBe(
      "A table type needs a column with a data type (1:37)",
    );
    // oracle: table type: only a computed column
    expect(errorOf("CREATE FUNCTION f() RETURNS @t TABLE (c AS 1) AS BEGIN RETURN END")).toBe(
      "A table type needs a column with a data type (1:37)",
    );
    // oracle: table type: PERSISTED
    expect(one("CREATE FUNCTION f() RETURNS @t TABLE (a int, c AS a PERSISTED) AS BEGIN RETURN END")).toMatchObject({
      returns: { items: [{ kind: "column" }, { kind: "computedColumn", persisted: true }] },
    });
    // oracle: table type: a trailing comma
    expect(errorOf("CREATE FUNCTION f() RETURNS @t TABLE (a int,) AS BEGIN RETURN END")).toBe(
      'Expected a column name but found ")" (1:44)',
    );
  });
});

describe("triggers", () => {
  it("read their target, timing and events, folding FOR into AFTER", () => {
    expect(tree("CREATE TRIGGER tr ON dbo.t FOR insert, UPDATE NOT FOR REPLICATION AS SELECT 1")).toMatchObject({
      kind: "createTrigger",
      target: { kind: "object", name: ["dbo", "t"] },
      timing: "after",
      events: ["insert", "update"],
      notForReplication: true,
    });
    expect(tree("CREATE TRIGGER tr ON t FOR INSERT AS SELECT 1")).toEqual(
      tree("CREATE TRIGGER tr ON t AFTER INSERT AS SELECT 1"),
    );
    // oracle: trigger: a table named database
    expect(tree("CREATE TRIGGER tr ON [database] AFTER INSERT AS SELECT 1")).toMatchObject({
      target: { kind: "object", name: ["database"] },
    });
    expect(tree("CREATE TRIGGER tr ON DATABASE FOR CREATE_TABLE AS SELECT 1")).toMatchObject({
      target: "database",
      events: ["create_table"],
    });
    expect(tree("CREATE TRIGGER tr ON ALL SERVER FOR LOGON AS SELECT 1")).toMatchObject({ target: "allServer" });
  });

  it("refuse what the servers refuse, with their checks named", () => {
    // oracle: check: trigger: an event twice (1034)
    expect(errorOf("CREATE TRIGGER tr ON t AFTER INSERT, INSERT AS SELECT 1")).toBe("INSERT is written once (1:37)");
    // oracle: check: trigger: a DML event on a database trigger (1098)
    expect(errorOf("CREATE TRIGGER tr ON DATABASE FOR INSERT AS SELECT 1")).toBe(
      "A database or server trigger fires on DDL events (1:34)",
    );
    // oracle: check: trigger: a database trigger's name has no schema (1094)
    expect(errorOf("CREATE TRIGGER dbo.tr ON DATABASE FOR CREATE_TABLE AS SELECT 1")).toBe(
      "A database or server trigger's name has no schema (1:15)",
    );
    // oracle: check: trigger: WITH APPEND (195)
    expect(errorOf("CREATE TRIGGER tr ON t AFTER INSERT WITH APPEND AS SELECT 1")).toBe(
      "WITH APPEND isn't supported by SQL Server (1:36)",
    );
  });
});

describe("ENABLE and DISABLE TRIGGER", () => {
  it("read names or ALL, and a target", () => {
    // oracle: enable trigger: DISABLE a list
    expect(tree("DISABLE TRIGGER tr, dbo.tr2 ON dbo.t")).toEqual({
      kind: "enableTrigger",
      enable: false,
      triggers: [["tr"], ["dbo", "tr2"]],
      target: { kind: "object", name: ["dbo", "t"] },
    });
    // oracle: enable trigger: ALL ON DATABASE
    expect(tree("DISABLE TRIGGER ALL ON DATABASE")).toMatchObject({ triggers: "all", target: "database" });
  });

  it("start a statement only where a statement starts: elsewhere enable is a name", () => {
    // oracle: enable trigger: enable is an alias
    expect(one("SELECT 1 enable")).toMatchObject({ kind: "select" });
    // oracle: enable trigger: after a SELECT, ENABLE is an alias
    expect(errorOf("SELECT 1 ENABLE TRIGGER tr ON t")).toBe(
      'Expected ";" or the next statement but found "trigger" (1:16)',
    );
    // oracle: enable trigger: after SET with no `;`
    expect(errorOf("SET NOCOUNT ON\nENABLE TRIGGER tr ON t")).toBe(
      'Expected ";" or the next statement but found "enable" (2:0)',
    );
    // oracle: enable trigger: after a `;`
    expect(grammar.statements.parse("SELECT 1; ENABLE TRIGGER tr ON t").map((s) => s.kind)).toEqual([
      "select",
      "enableTrigger",
    ]);
  });

  it("refuses a schema-qualified name ON DATABASE or ALL SERVER (1094)", () => {
    // oracle: check: enable trigger: a server trigger has no schema (1094)
    expect(errorOf("DISABLE TRIGGER dbo.tr ON ALL SERVER")).toBe(
      "A database or server trigger's name has no schema (1:16)",
    );
  });
});
