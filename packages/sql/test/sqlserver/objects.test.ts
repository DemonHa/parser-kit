// SQL Server DROP statements (T6): trees, spans and messages. What both
// servers answer is objects-rows.ts's (acceptance.test.ts holds the parser to
// it); the printer is objects-print.test.ts's.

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

describe("DROP TABLE, VIEW, PROCEDURE, FUNCTION and TRIGGER", () => {
  it("reads the kind, IF EXISTS, a list of names and a trigger's scope", () => {
    expect(tree("DROP TABLE IF EXISTS t, db..u")).toEqual({
      kind: "drop",
      object: "table",
      ifExists: true,
      names: [["t"], ["db", "", "u"]],
    });
    expect(tree("DROP PROC ..p")).toEqual({ kind: "drop", object: "procedure", proc: true, names: [["", "", "p"]] });
    expect(tree("DROP TRIGGER tr, tr2 ON ALL SERVER")).toEqual({
      kind: "drop",
      object: "trigger",
      names: [["tr"], ["tr2"]],
      on: "all server",
    });
  });

  it("makes the servers' name-part checks", () => {
    // oracle: check: drop table: a table name has at most three parts (117)
    expect(errorOf("DROP TABLE a.b.c.d")).toBe("A table name has at most 3 parts (1:11)");
    // oracle: check: drop view: no database part (166)
    expect(errorOf("DROP VIEW a.b.c")).toBe("A module's name can't name a database (1:10)");
    // oracle: drop table: a local temp table name of 117 characters
    expect(errorOf(`DROP TABLE #${"t".repeat(116)}`)).toBe("A local temp table name has at most 116 characters (1:11)");
  });

  it("names the kinds later slices add", () => {
    expect(errorOf("DROP SCHEMA s")).toBe("DROP SCHEMA is not supported yet (1:5)");
    expect(errorOf("DROP FOO x")).toBe(
      'Expected TABLE, INDEX, VIEW, PROCEDURE, FUNCTION or TRIGGER but found "foo" (1:5)',
    );
  });

  it("ends where the next statement starts", () => {
    // oracle: drop table: two statements with no `;`
    expect(grammar.statements.parse("DROP TABLE t DROP TABLE u")).toHaveLength(2);
    // oracle: check: drop table: takes no options; WITH starts a statement there (319)
    expect(errorOf("DROP TABLE t WITH (ONLINE = ON)")).toBe(
      'Expected ";" or the next statement but found "with" (1:13)',
    );
  });
});

describe("DROP INDEX", () => {
  it("reads `ix ON table` with options, and the legacy `table.ix`", () => {
    expect(tree("DROP INDEX IF EXISTS ix ON dbo.t WITH (FILESTREAM_ON 'default'), s.t.ix2")).toEqual({
      kind: "dropIndex",
      ifExists: true,
      indexes: [
        {
          kind: "dropIndexItem",
          name: "ix",
          table: ["dbo", "t"],
          options: [{ kind: "option", name: "FILESTREAM_ON", value: { filegroup: "default" } }],
        },
        { kind: "dropIndexItem", name: "ix2", table: ["s", "t"], dotted: true, options: [] },
      ],
    });
  });

  it("makes the servers' checks on the legacy form", () => {
    // oracle: check: drop index: a one-part name needs ON (159)
    expect(errorOf("DROP INDEX ix")).toBe("The legacy DROP INDEX form names the table: table.index (1:11)");
    // oracle: check: drop index: the legacy form names its table (159)
    expect(errorOf("DROP INDEX t..ix")).toBe("The legacy DROP INDEX form names the table: table.index (1:11)");
    // oracle: check: drop index: the legacy form has at most three parts (166)
    expect(errorOf("DROP INDEX db.dbo.t.ix")).toBe("An index name has at most three parts here (1:11)");
    // oracle: drop index: the legacy form takes no options
    expect(errorOf("DROP INDEX t.ix WITH (ONLINE = ON)")).toBe(
      'Expected ";" or the next statement but found "with" (1:16)',
    );
    // oracle: drop index: an unknown option
    expect(errorOf("DROP INDEX ix ON t WITH (FOO = 1)")).toBe("Unknown option FOO (1:25)");
  });
});
