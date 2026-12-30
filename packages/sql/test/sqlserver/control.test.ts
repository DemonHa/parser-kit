// SQL Server's control-flow statements (T9): WHILE, BREAK, CONTINUE, GOTO and
// labels, RETURN, WAITFOR, TRY…CATCH, THROW, RAISERROR and the transaction
// statements: trees, spans, messages, boundaries and nesting. What both
// servers answer is control-rows.ts's (acceptance.test.ts holds the parser to
// it); the printer is procedural-print.test.ts's.

import { ParseError, stripSpans } from "@parser-kit/core";
import { describe, expect, it } from "vitest";
import { createSqlserverGrammar, type Stmt } from "../../src/sqlserver/grammar";
import { createSqlserverPrinter } from "../../src/sqlserver/print/index";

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
const num = (raw: string) => ({ kind: "number", raw });
/** An IF's branches, for toMatchObject: built from entries (an object literal with `then` reads as a thenable). */
const THEN = "then";
const branches = (then: object, otherwise?: object): Record<string, object> => {
  const out: Record<string, object> = { [THEN]: then };
  if (otherwise !== undefined) out.else = otherwise;
  return out;
};
const str = (value: string) => ({ kind: "string", value });

describe("WHILE, BREAK and CONTINUE", () => {
  it("read a condition and one statement", () => {
    // oracle: while: BREAK and CONTINUE inside
    expect(tree("WHILE 1=1 BEGIN BREAK; CONTINUE; END")).toEqual({
      kind: "while",
      condition: { kind: "binary", op: "=", left: num("1"), right: num("1") },
      body: { kind: "block", statements: [{ kind: "break" }, { kind: "continue" }] },
    });
    // oracle: while: nested
    expect(tree("WHILE 1=0 WHILE 2=0 BREAK")).toMatchObject({ body: { kind: "while", body: { kind: "break" } } });
    // oracle: while: then a statement with no `;`
    expect(list("WHILE 1=0 BREAK SELECT 1").map((s) => s.kind)).toEqual(["while", "select"]);
    // oracle: while: after SELECT with no `;`
    expect(list("SELECT 1 WHILE 1=0 BREAK").map((s) => s.kind)).toEqual(["select", "while"]);
    // oracle: while: an IF inside with ELSE
    expect(tree("WHILE 1=0 IF 1=1 BREAK ELSE CONTINUE")).toMatchObject({
      body: { kind: "if", ...branches({ kind: "break" }, { kind: "continue" }) },
    });
  });

  it("refuse what the servers refuse", () => {
    // oracle: while: no statement
    expect(errorOf("WHILE 1=0")).toBe("Expected a statement but found end of input (1:9)");
    // oracle: check: while: a scalar is no condition (4145)
    expect(errorOf("WHILE 1 SELECT 1")).toBe("a value isn't a condition here (SQL Server has no boolean values) (1:6)");
    // oracle: break: an argument
    expect(errorOf("WHILE 1=1 BREAK 1")).toBe('Expected ";" or the next statement but found "1" (1:16)');
    // oracle: while: a view inside
    expect(errorOf("WHILE 1=0 CREATE VIEW v AS SELECT 1")).toMatch(/^CREATE VIEW can't stand inside/);
  });

  it("leave BREAK and CONTINUE outside a WHILE to the servers (135, 136)", () => {
    // oracle: check: break: outside WHILE (135)
    expect(tree("BREAK")).toEqual({ kind: "break" });
    // oracle: check: continue: outside WHILE (136)
    expect(tree("CONTINUE")).toEqual({ kind: "continue" });
  });
});

describe("GOTO and labels", () => {
  it("read a label as a statement of its own, wherever a statement may start", () => {
    // oracle: goto: to a label after
    expect(list("GOTO lbl lbl: PRINT 1")).toEqual([
      { kind: "goto", label: "lbl" },
      { kind: "label", name: "lbl" },
      { kind: "print", value: num("1") },
    ]);
    // oracle: label: alone
    expect(tree("lbl:")).toEqual({ kind: "label", name: "lbl" });
    // oracle: label: after SELECT with no `;`
    expect(list("SELECT 1 lbl: SELECT 2").map((s) => s.kind)).toEqual(["select", "label", "select"]);
    // oracle: label: after an alias
    expect(list("SELECT 1 a lbl: SELECT 2").map((s) => s.kind)).toEqual(["select", "label", "select"]);
    // oracle: label: after EXEC
    expect(list("EXEC p lbl: PRINT 1")).toMatchObject([{ kind: "exec", arguments: [] }, { kind: "label" }, {}]);
    // oracle: label: after DECLARE
    expect(list("DECLARE @x int lbl: PRINT 1").map((s) => s.kind)).toEqual(["declare", "label", "print"]);
    // oracle: label: GO
    expect(list("GO: PRINT 1")[0]).toEqual({ kind: "label", name: "GO" });
    // oracle: label: a non-reserved statement word
    expect(list("throw: SELECT 1")[0]).toEqual({ kind: "label", name: "throw" });
    // oracle: label: before END CATCH
    expect(tree("BEGIN TRY PRINT 1 END TRY BEGIN CATCH lbl: END CATCH")).toMatchObject({
      catch: [{ kind: "label", name: "lbl" }],
    });
    // oracle: goto: case-insensitive
    expect(list("LBL: GOTO lbl")).toEqual([
      { kind: "label", name: "LBL" },
      { kind: "goto", label: "lbl" },
    ]);
    // oracle: label: then THROW
    expect(list("lbl: THROW 50000, 'x', 1").map((s) => s.kind)).toEqual(["label", "throw"]);
    // oracle: label: then ENABLE TRIGGER
    expect(list("lbl: ENABLE TRIGGER tr ON t").map((s) => s.kind)).toEqual(["label", "enableTrigger"]);
  });

  it("keep a label's span to its colon", () => {
    const [label] = grammar.statements.parse("  lbl: PRINT 1");
    expect(label!.span).toEqual({ start: { row: 1, col: 2 }, end: { row: 1, col: 6 } });
  });

  it("refuse what the servers refuse", () => {
    // oracle: label: a reserved word
    expect(errorOf("select: SELECT 1")).toBe('Expected a statement but found "select:" (1:0)');
    // oracle: label: after AS
    expect(errorOf("SELECT 1 AS a: SELECT 2")).toBe('Expected an alias but found "a:" (1:12)');
    // oracle: label: in place of a derived table's alias
    expect(errorOf("SELECT a FROM (SELECT 1 a) lbl: PRINT 1")).toBe('Expected an alias but found "lbl:" (1:27)');
    // oracle: goto: a bracketed label
    expect(errorOf("GOTO [lbl] lbl: PRINT 1")).toBe('Expected a label but found "lbl" (1:5)');
    // oracle: goto: a reserved word
    expect(errorOf("GOTO select")).toBe('Expected a label but found "select" (1:5)');
    // oracle: goto: a label token as target
    expect(errorOf("GOTO lbl: lbl: PRINT 1")).toBe('Expected a label but found "lbl:" (1:5)');
  });

  it("leave a missing or repeated label to the servers (133, 132)", () => {
    // oracle: check: goto: a missing label (133)
    expect(tree("GOTO nowhere")).toEqual({ kind: "goto", label: "nowhere" });
    // oracle: check: label: twice (132)
    expect(list("lbl: lbl: PRINT 1")).toHaveLength(3);
  });
});

describe("RETURN", () => {
  it("takes a value when a scalar starts after it, and no statement word", () => {
    // oracle: return: alone
    expect(tree("RETURN")).toEqual({ kind: "return" });
    // oracle: check: return: a value at the top level (178)
    expect(tree("RETURN 1")).toEqual({ kind: "return", value: num("1") });
    // oracle: return: then a SELECT
    expect(list("RETURN SELECT 1").map((s) => s.kind)).toEqual(["return", "select"]);
    // oracle: check: return: a parenthesised subquery (178)
    expect(tree("RETURN (SELECT 1)")).toMatchObject({ kind: "return", value: { kind: "subquery" } });
    // oracle: return: then a label
    expect(list("RETURN\nlbl: PRINT 1").map((s) => s.kind)).toEqual(["return", "label", "print"]);
    // oracle: return: then END
    expect(tree("BEGIN RETURN END")).toEqual({ kind: "block", statements: [{ kind: "return" }] });
    // oracle: return: then ELSE
    expect(tree("IF 1=1 RETURN ELSE PRINT 1")).toMatchObject(branches({ kind: "return" }, { kind: "print" }));
    // A bare word after RETURN is its value, as on the servers.
    expect(tree("RETURN foo")).toEqual({ kind: "return", value: { kind: "name", parts: ["foo"] } });
  });

  it("reads THROW on the next line as its value, as the servers do", () => {
    // oracle: return: then THROW on the next line
    expect(errorOf("RETURN\nTHROW 50000, 'x', 1")).toBe('Expected ";" or the next statement but found "50000" (2:6)');
  });
});

describe("WAITFOR", () => {
  it("reads DELAY or TIME and a string or a variable", () => {
    // oracle: waitfor: a delay
    expect(tree("WAITFOR DELAY '00:00:01'")).toEqual({ kind: "waitfor", mode: "delay", value: str("00:00:01") });
    // oracle: waitfor: a time
    expect(tree("WAITFOR TIME '23:59'")).toMatchObject({ mode: "time" });
    expect(tree("WAITFOR DELAY @d")).toMatchObject({ value: { kind: "variable", name: "@d" } });
  });

  it("refuses what the servers refuse", () => {
    // oracle: waitfor: a number
    expect(errorOf("WAITFOR DELAY 1")).toBe('Expected a string or a variable but found "1" (1:14)');
    // oracle: waitfor: no mode
    expect(errorOf("WAITFOR '0'")).toBe('Expected DELAY or TIME but found "0" (1:8)');
    // oracle: waitfor: an expression
    expect(errorOf("WAITFOR DELAY '00:00' + ':01'")).toBe('Expected ";" or the next statement but found "+" (1:22)');
    expect(errorOf("WAITFOR (RECEIVE * FROM q)")).toBe(
      "WAITFOR (RECEIVE | GET CONVERSATION GROUP …) is not supported yet (1:8)",
    );
  });
});

describe("TRY…CATCH and THROW", () => {
  it("read a TRY of at least one statement and a CATCH of any", () => {
    // oracle: try: a TRY and a CATCH
    expect(tree("BEGIN TRY SELECT 1 END TRY BEGIN CATCH THROW END CATCH")).toMatchObject({
      kind: "tryCatch",
      try: [{ kind: "select" }],
      catch: [{ kind: "throw" }],
    });
    // oracle: try: an empty CATCH
    expect(tree("BEGIN TRY SELECT 1 END TRY BEGIN CATCH END CATCH")).toMatchObject({ catch: [] });
    // oracle: try: nested
    expect(
      tree(
        "BEGIN TRY BEGIN TRY SELECT 1 END TRY BEGIN CATCH SELECT 2 END CATCH END TRY BEGIN CATCH SELECT 3 END CATCH",
      ),
    ).toMatchObject({ try: [{ kind: "tryCatch" }] });
    // oracle: try: inside IF with ELSE
    expect(tree("IF 1=1 BEGIN TRY SELECT 1 END TRY BEGIN CATCH SELECT 2 END CATCH ELSE PRINT 1")).toMatchObject(
      branches({ kind: "tryCatch" }, { kind: "print" }),
    );
    // oracle: try: then a statement with no `;`
    expect(list("BEGIN TRY SELECT 1 END TRY BEGIN CATCH SELECT 2 END CATCH SELECT 3")).toHaveLength(2);
  });

  it("refuse what the servers refuse", () => {
    // oracle: try: an empty TRY
    expect(errorOf("BEGIN TRY END TRY BEGIN CATCH SELECT 1 END CATCH")).toBe(
      'Expected a statement but found "end" (1:10)',
    );
    // oracle: try: `;` between END TRY and BEGIN CATCH
    expect(errorOf("BEGIN TRY SELECT 1 END TRY; BEGIN CATCH SELECT 2 END CATCH")).toBe(
      'Expected BEGIN but found ";" (1:26)',
    );
    // oracle: try: END for END TRY
    expect(errorOf("BEGIN TRY SELECT 1 END BEGIN CATCH SELECT 1 END CATCH")).toBe(
      'Expected TRY but found "begin" (1:23)',
    );
    // oracle: try: END for END CATCH
    expect(errorOf("BEGIN TRY SELECT 1 END TRY BEGIN CATCH SELECT 1 END")).toBe(
      "Expected CATCH but found end of input (1:51)",
    );
    // oracle: try: no CATCH
    expect(errorOf("BEGIN TRY SELECT 1 END TRY")).toBe("Expected BEGIN but found end of input (1:26)");
    // oracle: try: a CATCH alone
    expect(errorOf("BEGIN CATCH SELECT 1 END CATCH")).toBe('Expected a statement but found "catch" (1:6)');
  });

  it("read THROW's three arguments or none", () => {
    // oracle: throw: three arguments
    expect(tree("THROW 50000, 'x', 1")).toEqual({
      kind: "throw",
      arguments: { error: num("50000"), message: str("x"), state: num("1") },
    });
    // oracle: throw: a minus
    expect(tree("THROW -1, 'x', 1")).toMatchObject({ arguments: { error: { kind: "unary", op: "-" } } });
    // oracle: check: throw: alone outside CATCH (10704)
    expect(tree("THROW")).toEqual({ kind: "throw" });
    // oracle: throw: after SELECT in CATCH is an alias
    expect(tree("BEGIN TRY SELECT 1 END TRY BEGIN CATCH SELECT 1 THROW END CATCH")).toMatchObject({
      catch: [{ kind: "select", items: [{ alias: "THROW" }] }],
    });
  });

  it("start THROW only where a statement starts: after `;`, a label or a list's start", () => {
    // oracle: throw: after SELECT with no `;`
    expect(errorOf("SELECT 1 THROW 50000, 'x', 1")).toBe('Expected ";" or the next statement but found "50000" (1:15)');
    // oracle: throw: after END
    expect(errorOf("BEGIN SELECT 1 END THROW 50000, 'x', 1")).toBe(
      'Expected ";" or the next statement but found "throw" (1:19)',
    );
    // oracle: throw: after END CATCH
    expect(errorOf("BEGIN TRY SELECT 1 END TRY BEGIN CATCH SELECT 2 END CATCH THROW 50000, 'x', 1")).toMatch(
      /^Expected ";" or the next statement but found "throw"/,
    );
    // oracle: throw: after PRINT with no `;`
    expect(errorOf("PRINT 1\nTHROW 50000, 'x', 1")).toBe('Expected ";" or the next statement but found "throw" (2:0)');
    // oracle: throw: after SELECT and `;`
    expect(list("SELECT 1; THROW 50000, 'x', 1").map((s) => s.kind)).toEqual(["select", "throw"]);
    // oracle: throw: as an IF branch
    expect(tree("IF 1=1 THROW 50000, 'x', 1")).toMatchObject(branches({ kind: "throw" }));
  });

  it("refuse THROW's arguments the servers refuse", () => {
    // oracle: throw: an expression
    expect(errorOf("THROW 50000, N'x' + 'y', 1")).toBe('Expected "," but found "+" (1:18)');
    // oracle: throw: two arguments
    expect(errorOf("THROW 50000, 'x'")).toBe('Expected "," but found end of input (1:16)');
    // oracle: throw: a string number
    expect(errorOf("THROW '50000', 'x', 1")).toBe('Expected an error number but found "50000" (1:6)');
    // oracle: throw: a number message
    expect(errorOf("THROW 50000, 5, 1")).toBe('Expected a message but found "5" (1:13)');
    // oracle: throw: money
    expect(errorOf("THROW $5, 'x', 1")).toMatch(/^Expected/);
    // oracle: throw: a binary
    expect(errorOf("THROW 0x1, 'x', 1")).toMatch(/^Expected/);
    // oracle: throw: NULL
    expect(errorOf("THROW NULL, 'x', 1")).toBe('Expected ";" or the next statement but found "null" (1:6)');
  });
});

describe("RAISERROR", () => {
  it("reads a message, a severity, a state, arguments and options", () => {
    // oracle: raiserror: arguments and options
    expect(tree("RAISERROR ('x %d', 16, 1, 5) WITH NOWAIT, LOG")).toEqual({
      kind: "raiserror",
      message: str("x %d"),
      severity: num("16"),
      state: num("1"),
      arguments: [num("5")],
      options: ["nowait", "log"],
    });
    // oracle: raiserror: an option twice
    expect(tree("RAISERROR ('x', 16, 1) WITH NOWAIT, NOWAIT")).toMatchObject({ options: ["nowait", "nowait"] });
    // oracle: raiserror: minus ones
    expect(tree("RAISERROR ('x', -1, -1)")).toMatchObject({ severity: { kind: "unary" }, state: { kind: "unary" } });
  });

  it("refuses what the servers refuse", () => {
    // oracle: raiserror: two arguments
    expect(errorOf("RAISERROR ('x', 16)")).toBe('Expected "," but found ")" (1:18)');
    // oracle: raiserror: an expression argument
    expect(errorOf("RAISERROR ('x', 16, 1, 1+1)")).toBe('Expected ")" but found "+" (1:24)');
    // oracle: raiserror: options then a parenthesised query
    expect(list("RAISERROR ('x', 10, 1) WITH NOWAIT (SELECT 1)").map((s) => s.kind)).toEqual([
      "raiserror",
      "parenQuery",
    ]);
    // oracle: check: raiserror: WITH is always its options (195)
    expect(errorOf("RAISERROR ('x', 16, 1) WITH c AS (SELECT 1 a) SELECT a FROM c")).toBe(
      'Expected LOG, NOWAIT or SETERROR but found "c" (1:28)',
    );
    // oracle: check: raiserror: an unknown option (195)
    expect(errorOf("RAISERROR ('x', 16, 1) WITH FOO")).toBe('Expected LOG, NOWAIT or SETERROR but found "foo" (1:28)');
    // oracle: raiserror: the legacy form
    expect(errorOf("RAISERROR 50001 'x'")).toMatch(/^Expected "\("/);
    // oracle: raiserror: NULL
    expect(errorOf("RAISERROR (NULL, 16, 1)")).toMatch(/^Expected a message/);
  });
});

describe("transactions", () => {
  it("read BEGIN, COMMIT, ROLLBACK and SAVE, keeping TRAN, TRANSACTION and WORK as written", () => {
    // oracle: transactions: WITH MARK
    expect(tree("BEGIN TRAN t1 WITH MARK 'm'")).toEqual({
      kind: "beginTransaction",
      word: "tran",
      name: { name: "t1" },
      mark: { description: str("m") },
    });
    // oracle: transactions: DISTRIBUTED with MARK
    expect(tree("BEGIN DISTRIBUTED TRAN t1 WITH MARK 'm'")).toMatchObject({ distributed: true, mark: {} });
    // oracle: transactions: WITH MARK, no description
    expect(tree("BEGIN TRAN t1 WITH MARK")).toMatchObject({ mark: {} });
    // oracle: transactions: a bracketed name
    expect(tree("BEGIN TRAN [t 1]")).toMatchObject({ name: { name: "t 1" } });
    expect(tree("BEGIN TRANSACTION @t")).toMatchObject({ word: "transaction", name: { variable: "@t" } });
    // oracle: transactions: COMMIT TRAN with DELAYED_DURABILITY
    expect(tree("COMMIT TRAN t1 WITH (DELAYED_DURABILITY = OFF)")).toEqual({
      kind: "commit",
      word: "tran",
      name: { name: "t1" },
      delayedDurability: false,
    });
    // oracle: transactions: COMMIT WORK
    expect(tree("COMMIT WORK")).toEqual({ kind: "commit", word: "work" });
    // oracle: transactions: ROLLBACK
    expect(tree("ROLLBACK")).toEqual({ kind: "rollback" });
    // oracle: transactions: SAVE TRAN
    expect(tree("SAVE TRAN sp1")).toEqual({ kind: "saveTransaction", word: "tran", name: { name: "sp1" } });
    // oracle: transactions: COMMIT TRAN then a SELECT
    expect(list("COMMIT TRAN SELECT 1").map((s) => s.kind)).toEqual(["commit", "select"]);
    // oracle: transactions: SELECT then COMMIT
    expect(list("SELECT 1 COMMIT").map((s) => s.kind)).toEqual(["select", "commit"]);
  });

  it("refuse what the servers refuse", () => {
    // oracle: transactions: a string name
    expect(errorOf("BEGIN TRAN 't'")).toBe('Expected ";" or the next statement but found "t" (1:11)');
    // oracle: transactions: a non-reserved statement word is a name
    expect(errorOf("BEGIN TRAN\nthrow 5, 'x', 1")).toBe('Expected ";" or the next statement but found "5" (2:6)');
    // oracle: transactions: COMMIT a name
    expect(errorOf("COMMIT t1")).toBe('Expected ";" or the next statement but found "t1" (1:7)');
    // oracle: transactions: another option
    expect(errorOf("COMMIT WITH (FOO = ON)")).toBe('Expected DELAYED_DURABILITY but found "foo" (1:13)');
    // oracle: check: transactions: ROLLBACK with DELAYED_DURABILITY (319)
    expect(errorOf("ROLLBACK TRAN WITH (DELAYED_DURABILITY = ON)")).toBe(
      'Expected ";" or the next statement but found "with" (1:14)',
    );
    // oracle: transactions: SAVE a name
    expect(errorOf("SAVE sp1")).toBe('Expected TRAN or TRANSACTION but found "sp1" (1:5)');
    // oracle: transactions: BEGIN WORK
    expect(errorOf("BEGIN WORK")).toBe('Expected a statement but found "work" (1:6)');
    expect(errorOf("BEGIN DIALOG @d")).toBe("BEGIN DIALOG is not supported yet (1:6)");
  });
});

describe("nesting", () => {
  // No depth guard (SECURITY.md: deep nesting throws RangeError); 500 levels, as select.test.ts's nesting test.
  const printer = createSqlserverPrinter();
  it("reads, prints and reads back 500 nested WHILEs and 500 nested TRY blocks", () => {
    const whiles = `${"WHILE 1=0 ".repeat(500)}BREAK`;
    const tries = `${"BEGIN TRY ".repeat(500)}SELECT 1${" END TRY BEGIN CATCH END CATCH".repeat(500)}`;
    for (const text of [whiles, tries]) {
      const parsed = grammar.statements.parse(text);
      expect(stripSpans(grammar.statements.parse(printer.statements(parsed)))).toEqual(stripSpans(parsed));
    }
  });
});
