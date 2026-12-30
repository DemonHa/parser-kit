// SQL Server's cursors, EXEC's WITH / AT / AS forms, EXECUTE AS, REVERT and SET
// on a variable's member (T9): trees, messages and boundaries. What both
// servers answer is control-rows.ts's (acceptance.test.ts holds the parser to
// it); the printer is procedural-print.test.ts's.

import { ParseError, stripSpans } from "@parser-kit/core";
import { describe, expect, it } from "vitest";
import { createSqlserverGrammar, type Stmt } from "../../src/sqlserver/grammar";

const grammar = createSqlserverGrammar();
const tree = (text: string) => stripSpans(grammar.statement.parse(text));
const list = (text: string) => stripSpans(grammar.statements.parse(text)) as Stmt[];
const errorOf = (text: string): string => {
  try {
    grammar.statements.parse(text);
  } catch (error) {
    if (error instanceof ParseError) return error.message;
    throw error;
  }
  throw new Error(`parsed: ${text}`);
};
const select1 = { kind: "select", items: [{ kind: "expr", expr: { kind: "number", raw: "1" } }] };

describe("DECLARE … CURSOR and SET @c = CURSOR", () => {
  it("read the ISO and T-SQL forms, options as written and FOR UPDATE / FOR READ ONLY", () => {
    // oracle: cursor: the plain form
    expect(tree("DECLARE c CURSOR FOR SELECT 1")).toEqual({
      kind: "declareCursor",
      name: "c",
      iso: [],
      options: [],
      query: select1,
    });
    // oracle: cursor: options
    expect(tree("DECLARE c CURSOR LOCAL FAST_FORWARD READ_ONLY FOR SELECT name FROM sys.objects")).toMatchObject({
      options: ["local", "fast_forward", "read_only"],
    });
    // oracle: cursor: the ISO form
    expect(tree("DECLARE c INSENSITIVE SCROLL CURSOR FOR SELECT 1 FOR READ ONLY")).toMatchObject({
      iso: ["insensitive", "scroll"],
      forUpdate: "readOnly",
    });
    // oracle: cursor: FOR UPDATE OF qualified
    expect(tree("DECLARE c CURSOR FOR SELECT 1 FOR UPDATE OF t.a")).toMatchObject({
      forUpdate: { columns: [["t", "a"]] },
    });
    // oracle: cursor: FOR UPDATE
    expect(tree("DECLARE c CURSOR FOR SELECT name FROM sys.objects FOR UPDATE")).toMatchObject({
      forUpdate: { columns: [] },
    });
    // oracle: cursor: a WITH query
    expect(tree("DECLARE c CURSOR FOR WITH x AS (SELECT 1 a) SELECT a FROM x")).toMatchObject({
      query: { with: [{ name: "x" }] },
    });
    // oracle: cursor: a bracketed name
    expect(tree("DECLARE [c d] CURSOR FOR SELECT 1")).toMatchObject({ name: "c d" });
    // oracle: cursor: FOR UPDATE then a statement
    expect(list("DECLARE c CURSOR FOR SELECT 1 FOR UPDATE PRINT 1").map((s) => s.kind)).toEqual([
      "declareCursor",
      "print",
    ]);
    // oracle: cursor variable: in a list
    expect(tree("DECLARE @c CURSOR, @x int")).toMatchObject({
      kind: "declare",
      variables: [{ type: { kind: "cursor" } }, { type: { name: ["int"] } }],
    });
    // oracle: set cursor: options and FOR READ ONLY
    expect(list("DECLARE @c CURSOR; SET @c = CURSOR LOCAL STATIC FOR SELECT 1 FOR READ ONLY")[1]).toEqual({
      kind: "setCursor",
      variable: "@c",
      options: ["local", "static"],
      query: select1,
      forUpdate: "readOnly",
    });
  });

  it("leave conflicting options, FOR XML, INTO and FOR BROWSE in the query to the servers", () => {
    // oracle: check: cursor: conflicting options (1048)
    expect(tree("DECLARE c CURSOR FAST_FORWARD SCROLL FOR SELECT 1")).toMatchObject({
      options: ["fast_forward", "scroll"],
    });
    // oracle: check: cursor: ISO and T-SQL options (1049)
    expect(tree("DECLARE c SCROLL CURSOR LOCAL FOR SELECT 1")).toMatchObject({ iso: ["scroll"], options: ["local"] });
    // oracle: check: cursor: INTO (154)
    expect(tree("DECLARE c CURSOR FOR SELECT 1 a INTO #x")).toMatchObject({ kind: "declareCursor" });
  });

  it("refuse what the servers refuse", () => {
    // oracle: check: cursor: an unknown option (155)
    expect(errorOf("DECLARE c CURSOR FOO FOR SELECT 1")).toBe('Expected a cursor option or FOR but found "foo" (1:17)');
    // oracle: cursor: no FOR
    expect(errorOf("DECLARE c CURSOR SELECT 1")).toBe('Expected a cursor option or FOR but found "select" (1:17)');
    // oracle: cursor: then a variable
    expect(errorOf("DECLARE c CURSOR, @x int")).toBe('Expected a cursor option or FOR but found "," (1:16)');
    // oracle: cursor: after a variable
    expect(errorOf("DECLARE @x int, c CURSOR FOR SELECT 1")).toBe('Expected a variable but found "c" (1:16)');
    // oracle: cursor: FOR UPDATE OF nothing
    expect(errorOf("DECLARE c CURSOR FOR SELECT 1 FOR UPDATE OF")).toBe(
      "Expected a column name but found end of input (1:43)",
    );
    // oracle: cursor variable: a value
    expect(errorOf("DECLARE @c CURSOR = NULL")).toBe('Expected ";" or the next statement but found "=" (1:18)');
    // oracle: cursor variable: FOR
    expect(errorOf("DECLARE @c CURSOR FOR SELECT 1")).toBe('Expected ";" or the next statement but found "for" (1:18)');
    // oracle: set cursor: a compound assignment
    expect(errorOf("DECLARE @c CURSOR; SET @c += CURSOR FOR SELECT 1")).toBe(
      'Expected an expression but found "cursor" (1:29)',
    );
  });
});

describe("OPEN, FETCH, CLOSE and DEALLOCATE", () => {
  it("read a cursor's name, GLOBAL before a name, or a variable", () => {
    // oracle: open: GLOBAL
    expect(tree("OPEN GLOBAL c")).toEqual({ kind: "openCursor", cursor: { global: true, name: "c" } });
    // oracle: open: a cursor named global
    expect(tree("OPEN global")).toEqual({ kind: "openCursor", cursor: { name: "global" } });
    // oracle: close: a variable
    expect(list("DECLARE @c CURSOR; CLOSE @c")[1]).toEqual({ kind: "closeCursor", cursor: { variable: "@c" } });
    // oracle: deallocate: GLOBAL
    expect(tree("DEALLOCATE GLOBAL c")).toEqual({ kind: "deallocateCursor", cursor: { global: true, name: "c" } });
  });

  it("read FETCH's orientation, FROM as written, and INTO", () => {
    // oracle: fetch: NEXT FROM INTO
    expect(list("DECLARE @a int, @b int; FETCH NEXT FROM c INTO @a, @b")[1]).toEqual({
      kind: "fetch",
      orientation: "next",
      from: true,
      cursor: { name: "c" },
      into: ["@a", "@b"],
    });
    // oracle: fetch: a cursor alone
    expect(tree("FETCH c")).toEqual({ kind: "fetch", cursor: { name: "c" }, into: [] });
    // oracle: fetch: FROM alone
    expect(tree("FETCH FROM c")).toEqual({ kind: "fetch", from: true, cursor: { name: "c" }, into: [] });
    // oracle: fetch: ABSOLUTE a minus
    expect(tree("FETCH ABSOLUTE -5 FROM c")).toMatchObject({ orientation: "absolute", offset: { kind: "unary" } });
    // oracle: fetch: ABSOLUTE a variable
    expect(list("DECLARE @n int = 1; FETCH ABSOLUTE @n FROM GLOBAL c")[1]).toMatchObject({
      offset: { kind: "variable" },
      cursor: { global: true, name: "c" },
    });
    // A word that could be an orientation names the cursor when no FROM follows it.
    expect(tree("FETCH next")).toEqual({ kind: "fetch", cursor: { name: "next" }, into: [] });
    // oracle: fetch: after a query's FETCH
    expect(
      list("SELECT 1 a ORDER BY a OFFSET 1 ROWS FETCH NEXT 1 ROWS ONLY\nFETCH NEXT FROM c").map((s) => s.kind),
    ).toEqual(["select", "fetch"]);
  });

  it("refuse what the servers refuse", () => {
    // oracle: open: GLOBAL and a variable
    expect(errorOf("OPEN GLOBAL @c")).toBe('Expected ";" or the next statement but found "@c" (1:12)');
    // oracle: open: two cursors
    expect(errorOf("OPEN c, d")).toBe('Expected ";" or the next statement but found "," (1:6)');
    // oracle: fetch: NEXT without FROM
    expect(errorOf("FETCH NEXT c")).toBe('Expected ";" or the next statement but found "c" (1:11)');
    // oracle: check: fetch: ABSOLUTE no number (153)
    expect(errorOf("FETCH ABSOLUTE FROM c")).toBe('Expected a row number but found "from" (1:15)');
    // oracle: fetch: ABSOLUTE a plus
    expect(errorOf("FETCH ABSOLUTE +1 FROM c")).toBe('Expected ";" or the next statement but found "+" (1:15)');
    // oracle: fetch: INTO a column
    expect(errorOf("FETCH c INTO a")).toBe('Expected a variable but found "a" (1:13)');
    // oracle: fetch: after a query's OFFSET
    expect(errorOf("SELECT 1 a ORDER BY a OFFSET 1 ROWS\nFETCH NEXT FROM c")).toMatch(/^Expected/);
  });

  it("refuse OPEN and CLOSE of keys, which are post-ship", () => {
    // oracle: open: a SYMMETRIC KEY
    expect(errorOf("OPEN SYMMETRIC KEY k DECRYPTION BY PASSWORD = 'x'")).toBe(
      "OPEN SYMMETRIC KEY is not supported yet (1:5)",
    );
    // oracle: close: ALL SYMMETRIC KEYS
    expect(errorOf("CLOSE ALL SYMMETRIC KEYS")).toBe("CLOSE ALL SYMMETRIC KEYS is not supported yet (1:6)");
    // oracle: close: a cursor named master
    expect(errorOf("CLOSE master")).toBe("CLOSE MASTER KEY is not supported yet (1:6)");
  });
});

describe("EXEC's WITH, AT and AS forms", () => {
  it("read RECOMPILE and RESULT SETS", () => {
    // oracle: exec: WITH RECOMPILE and RESULT SETS
    expect(tree("EXEC p WITH RECOMPILE, RESULT SETS NONE")).toMatchObject({
      options: [{ kind: "recompile" }, { kind: "resultSets", sets: "none" }],
    });
    // oracle: exec: WITH RESULT SETS of every kind
    expect(tree("EXEC p WITH RESULT SETS (AS OBJECT dbo.t, AS TYPE dbo.tt, AS FOR XML, (a int))")).toMatchObject({
      options: [
        {
          sets: [
            { kind: "asObject", name: ["dbo", "t"] },
            { kind: "asType", name: ["dbo", "tt"] },
            { kind: "asForXml" },
            { kind: "columns", columns: [{ name: "a" }] },
          ],
        },
      ],
    });
    // oracle: exec: RESULT SETS with COLLATE and NULL
    expect(
      tree("EXEC p WITH RESULT SETS ((a varchar(10) COLLATE Latin1_General_CI_AS NULL, [b c] int))"),
    ).toMatchObject({
      options: [{ sets: [{ columns: [{ collate: "Latin1_General_CI_AS", nullable: true }, { name: "b c" }] }] }],
    });
  });

  it("read EXEC (string)'s values, AS, AT and RESULT SETS", () => {
    // oracle: exec string: arguments and AT
    expect(tree("EXEC ('SELECT ?', 1, 'a') AT srv")).toMatchObject({
      kind: "execString",
      arguments: [{ value: { kind: "number" } }, { value: { kind: "string" } }],
      at: { name: "srv" },
    });
    // oracle: exec string: AT DATA_SOURCE
    expect(tree("EXEC ('SELECT 1') AT DATA_SOURCE ds")).toMatchObject({ at: { dataSource: true, name: "ds" } });
    // oracle: exec string: AS and AT
    expect(tree("EXEC ('SELECT 1') AS USER = 't8_u1' AT srv")).toMatchObject({
      as: { principal: "user", name: { kind: "string", value: "t8_u1" } },
      at: { name: "srv" },
    });
    // oracle: exec string: AT then WITH RESULT SETS
    expect(tree("EXEC ('SELECT 1 a') AT srv WITH RESULT SETS ((a int))")).toMatchObject({
      options: [{ kind: "resultSets" }],
    });
  });

  it("reach INSERT … EXEC, without RESULT SETS there", () => {
    // oracle: insert exec: WITH RECOMPILE
    expect(tree("INSERT t EXEC p WITH RECOMPILE")).toMatchObject({
      source: { kind: "exec", exec: { options: [{ kind: "recompile" }] } },
    });
    // oracle: insert exec: AT
    expect(tree("INSERT t EXEC ('SELECT 1') AT srv")).toMatchObject({ source: { exec: { at: { name: "srv" } } } });
    // oracle: insert exec: WITH RESULT SETS
    expect(errorOf("INSERT t EXEC p WITH RESULT SETS ((a int))")).toBe('Expected RECOMPILE but found "result" (1:21)');
    // oracle: execute as: in INSERT
    expect(errorOf("INSERT t EXECUTE AS USER = 'x'")).toBe('Expected a procedure name but found "as" (1:17)');
  });

  it("refuse what the servers refuse", () => {
    // oracle: exec: RECOMPILE twice
    expect(errorOf("EXEC p WITH RECOMPILE, RECOMPILE")).toBe('Expected RESULT SETS but found "recompile" (1:23)');
    // oracle: exec: RESULT SETS empty
    expect(errorOf("EXEC p WITH RESULT SETS (())")).toBe('Expected a column name but found ")" (1:26)');
    // oracle: check: exec: RESULT SETS AS TYPE three parts (117)
    expect(errorOf("EXEC p WITH RESULT SETS (AS TYPE db.dbo.tt)")).toBe("A type name has at most 2 parts here (1:33)");
    // oracle: exec: AT a server
    expect(errorOf("EXEC p AT srv")).toBe('Expected ";" or the next statement but found "srv" (1:10)');
    // oracle: exec string: arguments without AT
    expect(errorOf("EXEC ('SELECT ?', 1)")).toBe("EXECUTE (…) takes values only with AT (1:16)");
    // oracle: exec string: AT and AS
    expect(errorOf("EXEC ('SELECT 1') AT srv AS USER = 't8_u1'")).toMatch(/^Expected ";" or the next statement/);
    // oracle: exec string: WITH RECOMPILE
    expect(errorOf("EXEC ('SELECT 1') WITH RECOMPILE")).toBe('Expected RESULT SETS but found "recompile" (1:23)');
  });
});

describe("EXECUTE AS and REVERT", () => {
  it("read CALLER, LOGIN or USER, and NO REVERT or COOKIE INTO", () => {
    // oracle: execute as: LOGIN with NO REVERT
    expect(tree("EXECUTE AS LOGIN = 't8_l1' WITH NO REVERT")).toEqual({
      kind: "executeAsStatement",
      as: { principal: "login", name: { kind: "string", value: "t8_l1" } },
      noRevert: true,
    });
    // oracle: execute as: EXEC AS USER
    expect(tree("EXEC AS USER = 't8_u1'")).toMatchObject({ kind: "executeAsStatement", exec: true });
    // oracle: execute as: CALLER
    expect(tree("EXECUTE AS CALLER")).toEqual({ kind: "executeAsStatement", as: "caller" });
    // oracle: execute as: WITH COOKIE INTO
    expect(list("DECLARE @c varbinary(8000); EXECUTE AS USER = 't8_u1' WITH COOKIE INTO @c")[1]).toMatchObject({
      cookie: "@c",
    });
    // oracle: revert: WITH COOKIE
    expect(list("DECLARE @c varbinary(8000); REVERT WITH COOKIE = @c")[1]).toEqual({
      kind: "revert",
      cookie: { kind: "variable", name: "@c" },
    });
    // oracle: revert: alone
    expect(tree("REVERT")).toEqual({ kind: "revert" });
  });

  it("refuse what the servers refuse", () => {
    // oracle: execute as: SELF
    expect(errorOf("EXECUTE AS SELF")).toBe('Expected CALLER, LOGIN or USER but found "self" (1:11)');
    // oracle: check: execute as: a bare name (128)
    expect(errorOf("EXECUTE AS USER = t8_u1")).toBe(
      'Expected a principal\'s name as a string or a variable but found "t8_u1" (1:18)',
    );
    // oracle: execute as: NO REVERT and COOKIE
    expect(errorOf("DECLARE @c varbinary(8000); EXECUTE AS USER = 't8_u1' WITH NO REVERT, COOKIE INTO @c")).toMatch(
      /^Expected ";" or the next statement but found ","/,
    );
  });
});

describe("SET on a variable's member", () => {
  it("reads a method call or a property's assignment", () => {
    // oracle: set member: a method
    expect(list("DECLARE @x xml; SET @x.modify('delete /a')")[1]).toEqual({
      kind: "setMember",
      variable: "@x",
      member: ["modify"],
      arguments: [{ kind: "string", value: "delete /a" }],
    });
    // oracle: set member: a compound assignment
    expect(list("DECLARE @g geometry; SET @g.STSrid += 1")[1]).toMatchObject({ member: ["STSrid"], op: "+=" });
    // oracle: set member: two parts
    expect(list("DECLARE @g geometry; SET @g.a.b = 1")[1]).toMatchObject({ member: ["a", "b"], op: "=" });
  });

  it("refuses an assignment after a method, as the servers do", () => {
    // oracle: set member: a method and an assignment
    expect(errorOf("DECLARE @g geometry; SET @g.STBuffer(1) = 2")).toBe(
      'Expected ";" or the next statement but found "=" (1:40)',
    );
  });
});
