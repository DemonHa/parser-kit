// SQL Server scripts (T6): sqlcmd's GO splitting (script.ts's splitter),
// `parseScript` / `diagnoseScript` trees, spans and messages, the
// QUOTED_IDENTIFIER switch, the checks that reset at each GO, and the script
// printer. `// oracle: <note>` names the script row (script-rows.ts) that pins
// the same answer on both servers' sqlcmd.

import { ParseError, stripSpans } from "@parser-kit/core";
import { describe, expect, it } from "vitest";
import { collectComments } from "../../src/shared/lexer/comments";
import { createSqlserverGrammar, type Stmt } from "../../src/sqlserver/grammar";
import { rawName } from "../../src/sqlserver/lexer";
import { createSqlserverPrinter } from "../../src/sqlserver/print";
import { type Batch, LineTable, ScriptStream, splitter, switchQuotedIdentifier } from "../../src/sqlserver/script";

const grammar = createSqlserverGrammar();
const parse = (text: string) => grammar.script.parse(text);
const tree = (text: string) => stripSpans(parse(text)) as Batch<Stmt>[];
const shape = (text: string) =>
  tree(text).map((b) => [b.statements.map((s) => s.kind).join(" "), b.go === null ? null : (b.go.count ?? "GO")]);
const errorOf = (run: () => unknown): string => {
  try {
    run();
  } catch (error) {
    if (error instanceof ParseError) return error.message;
    throw error;
  }
  throw new Error("no error");
};
const diagnose = (text: string) => {
  const { ast, errors } = grammar.script.diagnose(text);
  return {
    batches: (stripSpans(ast) as Batch<Stmt>[]).map((b) => b.statements.length),
    errors: errors.map((e) => e.message),
  };
};
const slices = (text: string) => {
  const split = splitter(text, new LineTable(text));
  const out: string[] = [];
  for (let s = split.next(); s !== null; s = split.next()) out.push(JSON.stringify(text.slice(s.start, s.end)));
  return out;
};

describe("the GO splitter", () => {
  it("ends a batch at a line holding only GO, any case, with blanks, a count or a `--` comment", () => {
    // oracle: go: any case
    expect(shape("SELECT 1 AS a\ngo\nSELECT 2 AS b")).toEqual([
      ["select", "GO"],
      ["select", null],
    ]);
    // oracle: go: blanks around it
    expect(shape("SELECT 1\n  GO  \nSELECT 2")).toEqual([
      ["select", "GO"],
      ["select", null],
    ]);
    // oracle: go: tabs, a count and a comment
    expect(shape("SELECT 1\n\tGO\t2\t-- x\nSELECT 2")).toEqual([
      ["select", 2],
      ["select", null],
    ]);
    // oracle: go: a count of 0
    expect(shape("SELECT 1\nGO 0")).toEqual([["select", 0]]);
    // oracle: go: a count with a leading zero
    expect(shape("SELECT 1\nGO 02")).toEqual([["select", 2]]);
    // oracle: go: a comment touching GO
    expect(shape("SELECT 1\nGO--c\nSELECT 2")).toEqual([
      ["select", "GO"],
      ["select", null],
    ]);
    // oracle: go: CRLF line ends
    expect(shape("SELECT 1\r\nGO\r\nSELECT 2\r\n")).toEqual([
      ["select", "GO"],
      ["select", null],
    ]);
  });

  it("leaves GO as SQL on a line with anything else, and where sqlcmd's scan is inside a quote or comment", () => {
    // oracle: go: a lone CR doesn't end a line
    expect(slices("SELECT 1 AS a\rGO\rSELECT 2 AS b")).toHaveLength(1);
    // oracle: go: GO; is SQL
    expect(slices("SELECT 1\nGO;\nSELECT 2")).toHaveLength(1);
    // oracle: go: GO2 is SQL
    expect(slices("SELECT 1\nGO2\nSELECT 2")).toHaveLength(1);
    // oracle: go: GO. is SQL
    expect(slices("SELECT 1\nGO.\nSELECT 2")).toHaveLength(1);
    // oracle: go: GO after a statement on its line is an alias
    expect(shape("SELECT 1 GO")).toEqual([["select", null]]);
    // oracle: go: not inside a block comment
    expect(slices("SELECT 1 AS a /* x\nGO\n*/")).toHaveLength(1);
    // oracle: go: not after a comment's end on its line
    expect(slices("SELECT 1 /* x\n*/ GO\nSELECT 2")).toHaveLength(1);
    // oracle: go: not inside a string
    expect(slices("SELECT '\nGO\n' AS a")).toHaveLength(1);
    // oracle: go: not inside a bracketed name
    expect(slices("SELECT [a\nGO\n] FROM t")).toHaveLength(1);
    // oracle: go: not inside a quoted name
    expect(slices('SELECT "a\nGO\n" FROM t')).toHaveLength(1);
    // oracle: go: sqlcmd's comment scan doesn't nest
    expect(slices("SELECT 1 /* /* */\nGO\nSELECT 2 */")).toEqual(['"SELECT 1 /* /* */\\n"', '"SELECT 2 */"']);
  });

  it("refuses what sqlcmd refuses, at the line, and reads nothing after it", () => {
    // oracle: go: GO(2) is refused
    expect(errorOf(() => parse("SELECT 1 AS a\nGO(2)\nSELECT 2 AS b"))).toBe("sqlcmd refuses this GO line (2:0)");
    // oracle: go: a block comment after GO is refused
    expect(errorOf(() => parse("SELECT 1\nGO /* x */"))).toBe("sqlcmd refuses this GO line (2:0)");
    // oracle: go: a word after GO is refused
    expect(errorOf(() => parse("SELECT 1\nGO x"))).toBe("sqlcmd refuses this GO line (2:0)");
    // oracle: go: a signed count is refused
    expect(errorOf(() => parse("SELECT 1\nGO -1"))).toBe("sqlcmd refuses this GO line (2:0)");
    // oracle: go: two counts are refused
    expect(errorOf(() => parse("SELECT 1\nGO 1 2"))).toBe("sqlcmd refuses this GO line (2:0)");
    // oracle: go: a count with letters is refused
    expect(errorOf(() => parse("SELECT 1\nGO 2x"))).toBe("sqlcmd refuses this GO line (2:0)");
    // oracle: go: a string after GO is refused
    expect(errorOf(() => parse("SELECT 1\nGO'x'"))).toBe("sqlcmd refuses this GO line (2:0)");
    // oracle: go: a `;` after a blank is refused
    expect(errorOf(() => parse("SELECT 1\nGO ;"))).toBe("sqlcmd refuses this GO line (2:0)");
    expect(errorOf(() => parse(`SELECT 1\nGO ${"9".repeat(20)}`))).toBe("This GO count is too large (2:0)");
    // oracle: go: the batches before a refused line are sent
    expect(diagnose("SELECT 1\nGO\nSELECT 2\nGO(1)\nSELECT 3")).toEqual({
      batches: [1],
      errors: ["sqlcmd refuses this GO line (4:0)"],
    });
  });

  it("refuses the lines sqlcmd reads as its own commands", () => {
    // sweep: exit, quit and :exit end a script; reset drops the batch; ed is an error (both servers' sqlcmd, -x -X)
    for (const line of [
      "exit",
      "QUIT",
      "  exit -- c",
      "exit(SELECT 1)",
      "exit x",
      "reset",
      "ed",
      ":setvar x 1",
      ":r f.sql",
      "!! ls",
    ]) {
      expect(
        errorOf(() => parse(`SELECT 1\n${line}\nSELECT 2`)),
        line,
      ).toBe("sqlcmd reads this line as one of its commands, which aren't supported (2:0)");
    }
    // `exit;`, `quit;` and an unknown `:x` are SQL (sweep).
    expect(slices("SELECT 1\nquit;\n:x\nSELECT 2")).toHaveLength(1);
    expect(slices("SELECT geography\n::Point(1, 1, 4326) AS g")).toHaveLength(1);
  });

  it("splits a long script in linear time", () => {
    const text = "SELECT 1\nGO\n".repeat(50_000);
    const start = performance.now();
    expect(parse(text)).toHaveLength(50_000);
    expect(performance.now() - start).toBeLessThan(8_000);
  });
});

describe("parseScript", () => {
  it("returns batches with their statements and GO lines, and no batch for a tail with no statement", () => {
    // oracle: go: an empty batch isn't sent
    expect(shape("GO\nGO\nSELECT 1")).toEqual([
      ["", "GO"],
      ["", "GO"],
      ["select", null],
    ]);
    // oracle: go: a comment after the last GO is sent
    expect(shape("SELECT 1\nGO\n-- the end")).toEqual([["select", "GO"]]);
    expect(shape("SELECT 1\nGO\n\n   \n")).toEqual([["select", "GO"]]);
    expect(shape("")).toEqual([]);
    // oracle: go: a batch of a comment is sent
    expect(shape("-- only a comment\nGO\nSELECT 1")).toEqual([
      ["", "GO"],
      ["select", null],
    ]);
  });

  it("gives spans in the script's coordinates", () => {
    const [first, second] = parse("SELECT 1\nGO 2 -- c\n  SELECT\n  2");
    expect(first!.span).toEqual({ start: { row: 1, col: 0 }, end: { row: 2, col: 4 } });
    expect(first!.go).toEqual({ count: 2, span: { start: { row: 2, col: 0 }, end: { row: 2, col: 4 } } });
    expect(second!.statements[0]!.span).toEqual({ start: { row: 3, col: 2 }, end: { row: 4, col: 3 } });
    expect(errorOf(() => parse("SELECT 1\nGO\nSELECT ("))).toBe("Expected an expression but found end of input (3:8)");
    expect(errorOf(() => parse("SELECT 1\nGO\nSELECT 'a"))).toMatch(/\(3:7\)$/);
    const empty = parse("GO\nGO")[1]!;
    expect(empty.span).toEqual({ start: { row: 2, col: 0 }, end: { row: 2, col: 2 } });
  });

  it("keeps a name's spelling and reports comments in later batches", () => {
    const [, batch] = parse("SELECT 1\nGO\nSELECT MyCol FROM T");
    expect(stripSpans(batch!.statements[0])).toMatchObject({ items: [{ expr: { parts: ["MyCol"] } }] });
    const { comments } = collectComments(() => parse("SELECT 1\nGO -- a\n/* b */ SELECT 2"));
    expect(comments).toEqual([
      { start: { row: 2, col: 3 }, end: { row: 2, col: 7 } },
      { start: { row: 3, col: 0 }, end: { row: 3, col: 7 } },
    ]);
    expect(rawName).toBeTypeOf("function");
  });

  it("resets the per-batch checks at each GO", () => {
    // oracle: batches: a view first in its batch, after GO
    expect(shape("SELECT 1\nGO\nCREATE VIEW v AS SELECT 1\nGO\nSELECT 2")).toEqual([
      ["select", "GO"],
      ["createView", "GO"],
      ["select", null],
    ]);
    // oracle: batches: GO ends a view's batch
    expect(shape("CREATE VIEW v AS SELECT 1\nGO 2\nSELECT 2")).toEqual([
      ["createView", 2],
      ["select", null],
    ]);
    // oracle: batches: a view after a statement in its batch
    expect(errorOf(() => parse("SELECT 1\nCREATE VIEW v AS SELECT 1"))).toBe(
      "CREATE VIEW and ALTER VIEW must be the first statement in their batch (2:0)",
    );
    // oracle: batches: WITH first in its batch needs no `;`
    expect(shape("SELECT 1\nGO\nWITH c AS (SELECT 1 a) SELECT a FROM c")).toEqual([
      ["select", "GO"],
      ["select", null],
    ]);
  });

  it("recovers per batch: an error ends at its GO line, and a GO count survives recovery", () => {
    // oracle: batches: an error ends at its batch
    expect(diagnose("SELECT (1\nSELECT 2\nGO\nSELECT 3")).toEqual({
      batches: [1, 1],
      errors: ['Expected ")" but found "select" (2:0)'],
    });
    const { ast } = grammar.script.diagnose("SELECT (\nGO 3\nCREATE VIEW v AS SELECT 1");
    expect((stripSpans(ast) as Batch<Stmt>[]).map((b) => [b.go, b.statements.map((s) => s.kind)])).toEqual([
      [{ count: 3 }, []],
      [null, ["createView"]],
    ]);
    // A one-character lexer error ends at its batch; an unclosed string runs to the end, GO lines
    // included, as sqlcmd's scan reads it (the batch, with no statement and no GO line, is dropped).
    expect(diagnose("SELECT 1 `\nGO\nSELECT 2")).toEqual({
      batches: [0, 1],
      errors: ['Unexpected character "`" (1:9)'],
    });
    // A lexer error where the statement loop checks for more keeps what was read (one batch too).
    const one = grammar.statements.diagnose("SELECT 1; `");
    expect([(one.ast as Stmt[]).length, one.errors.map((e) => e.message)]).toEqual([
      1,
      ['Unexpected character "`" (1:10)'],
    ]);
    // A lexer error where the batch's statement loop checks for more keeps the batch.
    expect(diagnose("SELECT 1; `\nGO\nSELECT 2")).toEqual({
      batches: [1, 1],
      errors: ['Unexpected character "`" (1:10)'],
    });
    expect(diagnose("SELECT 1\nGO\nSELECT 'a\nGO\nSELECT 1")).toEqual({
      batches: [1],
      errors: ["Unterminated string (3:7)"],
    });
  });
});

describe("the QUOTED_IDENTIFIER switch", () => {
  const strings = (text: string) =>
    JSON.stringify(stripSpans(parse(text)))
      .match(/"kind":"(string|name)","(value|parts)":(\[?"[^"]*"\]?)/g)
      ?.map((m) => (m.includes("string") ? "string" : "name"));

  it("switches where the SET ends, for the rest of the batch and the batches after it", () => {
    // oracle: quoted_identifier: OFF switches the rest of its batch
    expect(strings('SET QUOTED_IDENTIFIER OFF\nSELECT "x"')).toEqual(["string"]);
    // oracle: quoted_identifier: OFF carries into the next batch
    expect(strings('SET QUOTED_IDENTIFIER OFF\nGO\nSELECT "x"')).toEqual(["string"]);
    // oracle: quoted_identifier: OFF switches after a `;` on its line
    expect(strings('SET QUOTED_IDENTIFIER OFF; SELECT "x"')).toEqual(["string"]);
    // oracle: quoted_identifier: any case, a comment between
    expect(strings('SET quoted_identifier /* c */ off SELECT "x"')).toEqual(["string"]);
    // oracle: quoted_identifier: ON switches back
    expect(strings('SET QUOTED_IDENTIFIER OFF\nGO\nSET QUOTED_IDENTIFIER ON\nGO\nSELECT "x"')).toEqual(["name"]);
    // oracle: quoted_identifier: OFF then ON in one batch
    expect(strings('SET QUOTED_IDENTIFIER OFF SET QUOTED_IDENTIFIER ON SELECT "x"')).toEqual(["name"]);
    // oracle: quoted_identifier: first in a list
    expect(strings('SET QUOTED_IDENTIFIER, ANSI_NULLS OFF SELECT "x"')).toEqual(["string"]);
    // oracle: quoted_identifier: last in a list
    expect(strings('SET ANSI_NULLS, QUOTED_IDENTIFIER OFF SELECT "x"')).toEqual(["string"]);
    // oracle: quoted_identifier: ANSI_DEFAULTS OFF
    expect(strings('SET ANSI_DEFAULTS OFF SELECT "x"')).toEqual(["string"]);
    // oracle: quoted_identifier: ANSI_DEFAULTS ON
    expect(strings('SET QUOTED_IDENTIFIER OFF SET ANSI_DEFAULTS ON SELECT "x"')).toEqual(["name"]);
    // oracle: quoted_identifier: sqlcmd tracks a "…" string across a GO line
    expect(shape('SET QUOTED_IDENTIFIER OFF\nSELECT "a\nGO\n" AS a')).toEqual([["setOnOff select", null]]);
    expect(createSqlserverGrammar(["QUOTED_IDENTIFIER_OFF"]).script.parse('SELECT "x"')).toHaveLength(1);
  });

  it("switches inside one batch through the statements root too", () => {
    const read = (modes: string[]) =>
      stripSpans(createSqlserverGrammar(modes).statements.parse('SET QUOTED_IDENTIFIER OFF; SELECT "x"'));
    expect(JSON.stringify(read([]))).toContain('"kind":"string","value":"x"');
    expect(JSON.stringify(read(["QUOTED_IDENTIFIER_OFF"]))).toContain('"kind":"string","value":"x"');
    const on = stripSpans(
      createSqlserverGrammar(["QUOTED_IDENTIFIER_OFF"]).statement.parse("SET QUOTED_IDENTIFIER ON"),
    );
    expect(on).toMatchObject({ kind: "setOnOff", on: true });
  });

  it("still switches after an error, where recovery reaches the SET", () => {
    // oracle: quoted_identifier: a SET after an error in its batch still switches
    expect(diagnose('SELECT (1\nSET QUOTED_IDENTIFIER OFF\nGO\nCREATE TABLE "t" (a int)').errors).toEqual([
      'Expected ")" but found "set" (2:0)',
      'Expected a table name but found "t" (4:13)',
    ]);
    // oracle: quoted_identifier: a SET after a one-character lexer error still switches
    expect(diagnose('SELECT 1 `\nSET QUOTED_IDENTIFIER OFF\nGO\nCREATE TABLE "t" (a int)').errors).toHaveLength(2);
    // oracle: quoted_identifier: an unclosed string runs to the end
    expect(diagnose('SET QUOTED_IDENTIFIER OFF\nSELECT \'a\nGO\nCREATE TABLE "t" (a int)\nGO\n').batches).toEqual([1]);
  });

  it("refuses a SET whose following text was already read, and switches from the next batch", () => {
    const { errors, ast } = grammar.script.diagnose(
      'SELECT TOP ((1\nSET QUOTED_IDENTIFIER OFF\nSELECT "x"\nGO\nSELECT "y"',
    );
    expect(errors.map((e) => e.message)).toEqual([
      'Expected ")" but found "set" (2:0)',
      "The text after this SET was read before its QUOTED_IDENTIFIER setting took effect (2:22)",
    ]);
    expect(JSON.stringify(stripSpans(ast))).toContain('"kind":"string","value":"y"');
  });

  it("does nothing for a token no script stream made", () => {
    const stream = new ScriptStream("SELECT 1", true, true);
    const token = stream.next()!;
    // A token no stream made carries no `origin` (a spread copy of the stream's own would).
    const foreign = { type: token.type, value: token.value, position: token.position };
    expect(() => switchQuotedIdentifier(foreign, false)).not.toThrow();
    expect(stream.next()).toMatchObject({ value: "1" });
  });

  it("keeps the match table per batch", () => {
    // `afterMatch`'s scan of an unclosed `(` ends at its batch, and the next batch scans afresh.
    expect(diagnose("SELECT (1\nGO\nSELECT * FROM ((SELECT 1 a) UNION SELECT 2) x").errors).toEqual([
      'Expected ")" but found end of input (2:0)',
    ]);
    expect(diagnose("SELECT (1\nGO\n((SELECT 1 a) UNION SELECT 2)").errors).toHaveLength(1);
    // An unclosed `((` scans to its batch's end; the next batch's `((` is decided afresh.
    expect(diagnose("SELECT TOP ((1\nGO\nSELECT * FROM ((SELECT 1 a) UNION SELECT 2) x").errors).toHaveLength(1);
    expect(diagnose("SELECT TOP ((1\nGO\n((SELECT 1 a) UNION SELECT 2)").errors).toHaveLength(1);
    expect(() => grammar.statements.parse("SELECT (1")).toThrow();
    expect(stripSpans(grammar.expression.parse("((SELECT 1) UNION SELECT 2)"))).toMatchObject({ kind: "subquery" });
  });
});

describe("modules in scripts (T6b)", () => {
  it("refuses a procedure, function or trigger after a statement in its batch (111), resetting at GO", () => {
    // oracle: modules: a procedure after a statement in its batch
    expect(errorOf(() => parse("SELECT 1\nCREATE PROCEDURE p AS SELECT 1"))).toBe(
      "CREATE PROCEDURE must be the first statement in its batch (2:0)",
    );
    // oracle: modules: a function after a statement in its batch
    expect(errorOf(() => parse("SELECT 1\nCREATE FUNCTION f() RETURNS int AS BEGIN RETURN 1 END"))).toBe(
      "CREATE FUNCTION must be the first statement in its batch (2:0)",
    );
    // oracle: modules: each module first in its batch
    expect(
      shape("SELECT 1\nGO\nCREATE PROC p AS SELECT 1\nGO\nCREATE TRIGGER tr ON t AFTER INSERT AS SELECT 1"),
    ).toEqual([
      ["select", "GO"],
      ["createProcedure", "GO"],
      ["createTrigger", null],
    ]);
  });

  it("ends a body at its GO line", () => {
    // oracle: modules: a body ends at its GO line
    const [first] = parse("CREATE PROC p AS\nSELECT 1\nSELECT 2\nGO\nSELECT 3");
    expect((first!.statements[0] as { body: Stmt[] }).body.map((s) => s.kind)).toEqual(["select", "select"]);
  });

  it("switches nothing after a syntax error inside a body, as the servers do (S1, T9)", () => {
    const inBody = 'Expected a table name but found "set" (2:0)';
    // oracle: modules: a SET after a syntax error in a procedure's body switches nothing
    expect(
      diagnose('CREATE PROC p AS SELECT 1 FROM\nSET QUOTED_IDENTIFIER OFF\nSELECT * FROM "t"\nGO\nSELECT * FROM "t"'),
    ).toEqual({
      batches: [1, 1],
      errors: [inBody],
    });
    // oracle: modules: a SET after a syntax error in a trigger's body switches nothing
    expect(
      diagnose(
        'CREATE TRIGGER tr ON t AFTER INSERT AS SELECT 1 FROM\nSET QUOTED_IDENTIFIER OFF\nGO\nSELECT * FROM "t"',
      ),
    ).toEqual({
      batches: [1, 1],
      errors: [inBody],
    });
    // oracle: modules: a SET after a syntax error in a function's body switches nothing
    // (a function's BEGIN…END drains its batch after an error)
    expect(
      diagnose(
        'CREATE FUNCTION f() RETURNS int AS BEGIN SELECT 1 FROM\nSET QUOTED_IDENTIFIER OFF\nRETURN 1 END\nGO\nSELECT * FROM "t"',
      ),
    ).toEqual({ batches: [0, 1], errors: [inBody] });
    // oracle: modules: the same SET after a syntax error at the top level switches
    expect(
      diagnose('SELECT 1 FROM\nSET QUOTED_IDENTIFIER OFF\nSELECT * FROM "t"\nGO\nSELECT * FROM "t"').errors,
    ).toHaveLength(3);
  });

  it("switches QUOTED_IDENTIFIER through IF's SET, never inside a body", () => {
    // oracle: modules: IF reaches the switch through SET
    expect(errorOf(() => parse('IF 1=0 SET QUOTED_IDENTIFIER OFF\nGO\nCREATE TABLE "t" (a int)'))).toMatch(/^Expected/);
    // oracle: modules: a SET in a body switches nothing, there or after
    expect(
      shape('CREATE PROC p AS\nSET QUOTED_IDENTIFIER OFF\nCREATE TABLE "t" (a int)\nGO\nCREATE TABLE "t" (a int)'),
    ).toEqual([
      ["createProcedure", "GO"],
      ["createTable", null],
    ]);
  });

  it("gives a refused module one error, its body unread, as the servers do", () => {
    // oracle: modules: a module refused for 111 switches nothing
    expect(
      diagnose('SELECT 1 CREATE PROC p AS SET QUOTED_IDENTIFIER OFF SELECT 1\nGO\nCREATE TABLE "t" (a int)'),
    ).toEqual({
      batches: [1, 1],
      errors: ["CREATE PROCEDURE must be the first statement in its batch (1:9)"],
    });
    // oracle: modules: after a header's syntax error, a SET in the body switches nothing
    expect(diagnose('CREATE PROC p @a AS SET QUOTED_IDENTIFIER OFF\nGO\nCREATE TABLE "t" (a int)').errors).toHaveLength(
      1,
    );
    // oracle: modules: after a function body not starting with BEGIN, a SET switches nothing
    expect(
      diagnose('CREATE FUNCTION f() RETURNS int AS SELECT 1 SET QUOTED_IDENTIFIER OFF\nGO\nCREATE TABLE "t" (a int)')
        .errors,
    ).toHaveLength(1);
  });

  it("reads on after a module refused inside IF, or a name with a database part, as the servers do (a SET there switches)", () => {
    // oracle: modules: after a module refused inside IF, a SET in its would-be body switches
    expect(diagnose('IF 1=1 CREATE PROC p AS SET QUOTED_IDENTIFIER OFF\nGO\nCREATE TABLE "t" (a int)').errors).toEqual([
      "CREATE PROCEDURE can't stand inside IF or BEGIN…END (1:7)",
      'Expected a table name but found "t" (3:13)',
    ]);
    // oracle: modules: after a database part in the name, a SET in the body switches
    expect(diagnose('CREATE PROC a.b.c AS SET QUOTED_IDENTIFIER OFF\nGO\nCREATE TABLE "t" (a int)').errors).toEqual([
      "A module's name can't name a database (1:12)",
      'Expected a table name but found "t" (3:13)',
    ]);
  });

  it("recovers around blocks, IF's ELSE and ENABLE with one error for one mistake", () => {
    expect(diagnose("BEGIN SELECT (1 SELECT 2 END SELECT 3").errors).toEqual([
      'Expected ")" but found "select" (1:16)',
    ]);
    expect(diagnose("IF 1=1 SELECT (1 ELSE SELECT 2\nSELECT 3").errors).toHaveLength(1);
    // ENABLE isn't a recovery word: recovery skips it and resyncs at the next statement word.
    expect(diagnose("SELECT (1\nENABLE TRIGGER tr ON t\nSELECT 2")).toEqual({
      batches: [1],
      errors: ['Expected ")" but found "enable" (2:0)'],
    });
    // A stray END with no earlier error is still an error.
    expect(diagnose("SELECT 1 END").errors).toEqual(['Expected ";" or the next statement but found "end" (1:9)']);
  });

  it("stops recovery at the IF of IF EXISTS after an earlier error, the new sync point's cost", () => {
    expect(diagnose("ALTER TABLE t ADD ( DROP COLUMN IF EXISTS a").errors).toHaveLength(3);
  });
});

describe("the script printer", () => {
  const printer = createSqlserverPrinter();
  const print = (text: string) => printer.script(parse(text));

  it("prints each batch's statements, then its GO line", () => {
    expect(print("select 1\ngo 3\nselect 2")).toBe("SELECT 1;\nGO 3\nSELECT 2;");
    expect(print("SELECT 1\nGO\n")).toBe("SELECT 1;\nGO");
    expect(print("GO\nGO\nSELECT 1")).toBe("GO\nGO\nSELECT 1;");
    expect(printer.script(parse("SELECT 1\nSELECT 2\nGO"), { semicolons: "between" })).toBe("SELECT 1;\nSELECT 2\nGO");
  });

  it("brackets the names sqlcmd reads as commands, so no line starts with one bare", () => {
    expect(print("SELECT 1 AS [go], [Exit], [quit] FROM [reset] WHERE [ed] = 1")).toBe(
      "SELECT 1 AS [go], [Exit], [quit] FROM [reset] WHERE [ed] = 1;",
    );
    const wide = printer.script(parse(`SELECT ${"[go], ".repeat(30)}[go] FROM t`), { width: 20 });
    expect(wide.split("\n").some((line) => /^\s*go\b/i.test(line))).toBe(false);
  });
});
