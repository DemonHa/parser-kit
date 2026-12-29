// SQL Server SET and USE statements (T6): trees, spans and messages. What
// both servers answer is script-rows.ts's (acceptance.test.ts holds the parser
// to it); the printer is procedural-print.test.ts's. The QUOTED_IDENTIFIER
// switch is script.test.ts's.

import { ParseError, stripSpans } from "@parser-kit/core";
import { describe, expect, it } from "vitest";
import { createSqlserverGrammar } from "../../src/sqlserver/grammar";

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

  it("refuses what the servers refuse, and names what later slices add", () => {
    // oracle: set variable: no chained assignment
    expect(errorOf("SET @a = @b = 1")).toMatch(/^a condition can't be a value here/);
    expect(errorOf("SET @a.x = 1")).toBe("SET on a variable's property or method is not supported yet (1:6)");
    expect(errorOf("SET @c = CURSOR FOR SELECT 1")).toBe("SET @variable = CURSOR is not supported yet (1:9)");
    // oracle: use: one part
    expect(errorOf("USE master.dbo")).toBe('Expected ";" or the next statement but found "." (1:10)');
  });
});
