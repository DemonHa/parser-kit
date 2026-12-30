// SQL Server SET and USE statements (T6): trees, spans and messages. What
// both servers answer is script-rows.ts's (acceptance.test.ts holds the parser
// to it); the printer is procedural-print.test.ts's. The QUOTED_IDENTIFIER
// switch is script.test.ts's.

import { ParseError, stripSpans } from "@parser-kit/core";
import { describe, expect, it } from "vitest";
import { createSqlserverGrammar, type Stmt } from "../../src/sqlserver/grammar";

const grammar = createSqlserverGrammar();
const tree = (text: string) => stripSpans(grammar.statement.parse(text));
const errorOf = (text: string): string => {
  try {
    grammar.statements.parse(text);
  } catch (error) {
    if (error instanceof ParseError) return error.message;
    throw error;
  }
  throw new Error(`parsed: ${text}`);
};

describe("SET options", () => {
  it("reads ON / OFF lists, STATISTICS and OFFSETS, keeping names as written", () => {
    expect(tree("set NoCount, xact_abort ON")).toEqual({
      kind: "setOnOff",
      options: ["NoCount", "xact_abort"],
      on: true,
    });
    expect(tree("SET STATISTICS IO, TIME OFF")).toEqual({
      kind: "setOnOff",
      group: "statistics",
      options: ["IO", "TIME"],
      on: false,
    });
    // sweep: OFFSETS takes keywords and changes the session, so it stands in no oracle row
    expect(tree("SET OFFSETS SELECT, FROM ON")).toMatchObject({ group: "offsets", options: ["SELECT", "FROM"] });
    // sweep: PARSEONLY, NOEXEC, FMTONLY and SHOWPLAN_* are ON / OFF options (both servers)
    expect(tree("SET PARSEONLY, NOEXEC, FMTONLY, SHOWPLAN_XML OFF")).toMatchObject({ kind: "setOnOff", on: false });
  });

  it("reads one option's value", () => {
    expect(tree("SET DATEFORMAT ymd")).toEqual({
      kind: "setValue",
      option: "DATEFORMAT",
      value: { kind: "name", parts: ["ymd"] },
    });
    expect(tree("SET DATEFIRST - 1")).toEqual({
      kind: "setValue",
      option: "DATEFIRST",
      value: { kind: "unary", op: "-", operand: { kind: "number", raw: "1" } },
    });
    // sweep: FIPS_FLAGGER takes OFF or one of three plain strings (both servers)
    expect(tree("SET FIPS_FLAGGER 'entry'")).toMatchObject({ value: { kind: "string", value: "entry" } });
    expect(tree("SET FIPS_FLAGGER OFF")).toMatchObject({ kind: "setOnOff", options: ["FIPS_FLAGGER"], on: false });
    expect(tree("SET IDENTITY_INSERT a.b..t ON")).toEqual({
      kind: "setIdentityInsert",
      table: ["a", "b", "", "t"],
      on: true,
    });
    expect(tree("SET TRAN ISOLATION LEVEL SNAPSHOT")).toEqual({ kind: "setIsolation", tran: true, level: "snapshot" });
  });

  it("refuses values an option doesn't take", () => {
    // oracle: set: TRUE is no setting
    expect(errorOf("SET NOCOUNT TRUE")).toBe('Expected ON or OFF but found "true" (1:12)');
    // oracle: set: a bracketed option name
    expect(errorOf("SET [ANSI_NULLS] ON")).toBe('Expected an option name or a variable but found "ANSI_NULLS" (1:4)');
    // oracle: set value: LOCK_TIMEOUT an int
    expect(errorOf("SET LOCK_TIMEOUT 99999999999")).toBe("LOCK_TIMEOUT takes an int (1:17)");
    // oracle: set value: TEXTSIZE takes a number
    expect(errorOf("SET TEXTSIZE OFF")).toBe('Expected a number but found "off" (1:13)');
    // sweep: N'…' is 102 after FIPS_FLAGGER
    expect(errorOf("SET FIPS_FLAGGER N'FULL'")).toBe(
      "Expected OFF or 'ENTRY', 'INTERMEDIATE' or 'FULL' but found \"FULL\" (1:17)",
    );
    // oracle: check: set identity_insert: at most four parts (117)
    expect(errorOf("SET IDENTITY_INSERT a.b.c.d.e ON")).toBe("A table name has at most 4 parts here (1:20)");
  });
});

describe("SET @v and USE", () => {
  it("reads an assignment and its scalar", () => {
    expect(tree("SET @a += 1")).toEqual({
      kind: "setVariable",
      name: "@a",
      op: "+=",
      value: { kind: "number", raw: "1" },
    });
    expect(tree("USE [master]")).toEqual({ kind: "use", database: "master" });
  });

  it("refuses what the servers refuse", () => {
    // oracle: set variable: no chained assignment
    expect(errorOf("SET @a = @b = 1")).toMatch(/^a condition can't be a value here/);
    // T9 reads SET @v.member and SET @c = CURSOR (cursors.test.ts).
    // oracle: use: one part
    expect(errorOf("USE master.dbo")).toBe('Expected ";" or the next statement but found "." (1:10)');
  });
});

// --- T6b: IF, BEGIN…END, DECLARE, EXEC, PRINT ---

describe("IF and BEGIN…END", () => {
  it("reads IF, ELSE, `;`s before ELSE and ELSE IF; ELSE binds the nearer IF", () => {
    // oracle: if: two `;`s before ELSE
    const branches = (text: string) => {
      const s = grammar.statement.parse(text) as Extract<Stmt, { kind: "if" }>;
      return [s.then.kind, s.else?.kind, s.then.kind === "if" ? s.then.else?.kind : undefined];
    };
    expect(branches("IF 1=1 SELECT 1;; ELSE SELECT 2")).toEqual(["select", "select", undefined]);
    // oracle: if: ELSE binds the nearer IF
    expect(branches("IF 1=1 IF 2=2 SELECT 1 ELSE SELECT 2 ELSE SELECT 3")).toEqual(["if", "select", "select"]);
    // oracle: if: a `;` then WITH
    expect(
      grammar.statements.parse("IF 1=1 SELECT 1; WITH c AS (SELECT 1 a) SELECT a FROM c").map((s) => s.kind),
    ).toEqual(["if", "select"]);
  });

  it("reads blocks of one or more statements, with 319 inside them", () => {
    // oracle: block: nested
    expect(tree("BEGIN BEGIN SELECT 1 END END")).toMatchObject({ kind: "block", statements: [{ kind: "block" }] });
    // oracle: block: empty
    expect(errorOf("BEGIN END")).toBe('Expected a statement but found "end" (1:6)');
    // oracle: check: block: WITH inside needs `;` (319)
    expect(errorOf("BEGIN SELECT 1 WITH c AS (SELECT 1 a) SELECT a FROM c END")).toBe(
      "The statement before WITH needs a `;` (1:15)",
    );
    // T9 reads BEGIN TRAN (control.test.ts); Service Broker's BEGIN DIALOG still croaks.
    expect(errorOf("BEGIN DIALOG CONVERSATION @h")).toBe("BEGIN DIALOG is not supported yet (1:6)");
  });

  it("refuses a view or module inside, as the servers do (156)", () => {
    // oracle: if: no procedure inside
    expect(errorOf("IF 1=1 CREATE PROC p AS SELECT 1")).toBe(
      "CREATE PROCEDURE can't stand inside IF or BEGIN…END (1:7)",
    );
    // oracle: block: no procedure inside
    expect(errorOf("BEGIN CREATE VIEW v AS SELECT 1 END")).toBe("CREATE VIEW can't stand inside IF or BEGIN…END (1:6)");
  });

  it("refuses a value for a condition (4145)", () => {
    // oracle: check: if: a value, not a condition (4145)
    expect(errorOf("IF 1 SELECT 1")).toMatch(/condition/);
  });
});

describe("DECLARE, EXEC and PRINT", () => {
  it("reads DECLARE lists and table variables, dropping AS", () => {
    // oracle: declare: a list, AS and values
    expect(tree("DECLARE @a int = 1, @b AS varchar(10)")).toMatchObject({
      kind: "declare",
      variables: [{ name: "@a", value: { kind: "number" } }, { name: "@b" }],
    });
    expect(tree("DECLARE @t AS TABLE (a int)")).toMatchObject({ kind: "declareTable", name: "@t" });
    // oracle: declare: PERSISTED in a table variable
    expect(tree("DECLARE @t TABLE (a int, c AS 1 PERSISTED NOT NULL)")).toMatchObject({
      items: [
        { kind: "column" },
        { kind: "computedColumn", persisted: true, attributes: [{ kind: "nullability", notNull: true }] },
      ],
    });
    // oracle: declare: a table variable of only computed columns
    expect(errorOf("DECLARE @t TABLE (c AS 1 PERSISTED)")).toBe("A table type needs a column with a data type (1:17)");
    // oracle: declare: a table variable in a list
    expect(errorOf("DECLARE @t TABLE (a int) , @b int")).toBe(
      'Expected ";" or the next statement but found "," (1:25)',
    );
    // oracle: cursor variable: alone
    expect(tree("DECLARE @c CURSOR")).toMatchObject({ variables: [{ name: "@c", type: { kind: "cursor" } }] });
  });

  it("reads EXEC's forms: a return status, a group number, named, OUTPUT and bare-word arguments", () => {
    expect(tree("EXEC @r = dbo.p;2 1, @a = abc, @b = @x OUT, @c = DEFAULT")).toEqual({
      kind: "exec",
      result: "@r",
      procedure: ["dbo", "p"],
      number: "2",
      arguments: [
        { value: { kind: "number", raw: "1" } },
        { name: "@a", value: { kind: "name", parts: ["abc"] } },
        { name: "@b", value: { kind: "variable", name: "@x" }, output: true },
        { name: "@c", value: { kind: "default" } },
      ],
    });
    // oracle: exec: a statement word on the next line is an argument
    expect(tree("EXEC p\nthrow")).toMatchObject({ arguments: [{ value: { kind: "name", parts: ["throw"] } }] });
    // oracle: exec string: a variable
    expect(tree("EXEC (@s + 'a')")).toMatchObject({
      kind: "execString",
      parts: [{ kind: "variable" }, { kind: "string" }],
    });
  });

  it("refuses what the servers refuse in EXEC, with their checks named", () => {
    // oracle: check: exec: positional after named (119)
    expect(errorOf("EXEC p @a = 1, 2")).toBe("A positional argument can't follow a named one (1:15)");
    // oracle: check: exec: OUTPUT after a constant (179)
    expect(errorOf("EXEC p 1 OUTPUT")).toBe("OUTPUT takes a variable (1:9)");
    // oracle: check: exec: five parts (117)
    expect(errorOf("EXEC a.b.c.d.p")).toBe("A procedure's name has at most 4 parts (1:5)");
    // T9 reads EXEC's WITH, AT and AS forms and EXECUTE AS (cursors.test.ts).
  });

  it("reads PRINT's expression", () => {
    expect(tree("PRINT N'a' + 'b'")).toMatchObject({ kind: "print", value: { kind: "binary", op: "+" } });
    // oracle: print: a comparison
    expect(errorOf("PRINT 1 < 2")).toBe("a condition can't be a value here (SQL Server has no boolean values) (1:8)");
  });
});
