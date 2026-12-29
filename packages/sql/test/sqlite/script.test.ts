// SQLite scripts (src/sqlite/script.ts, the script lexers in lexer.ts and the
// `script` root in grammar.ts): `sqlite3_complete`'s machine, the sqlite3 CLI's
// own lines (dot-commands and `#` lines), statement items and their spans, and
// a diagnosis's recovery. Each case marked `// probed (3.55 CLI)` was run on the
// official sqlite3 3.55.0 CLI (sqlite-tools-linux-x64-3550000.zip) with
// `.print` lines, and `// probed (3.55)` cases were given to the WASM build's
// `sqlite3_complete`; script-rows.ts holds the engine's answers for the rest.

import { createInputStream, ParseError, stripSpans, type Token } from "@parser-kit/core";
import { describe, expect, it } from "vitest";
import { createSqliteGrammar, type ScriptItem } from "../../src/sqlite/grammar";
import { createSqliteLexer, type SqliteTokenType } from "../../src/sqlite/lexer";
import { complete, scanScript } from "../../src/sqlite/script";

const grammar = () => createSqliteGrammar();
const items = (text: string) => grammar().script.parse(text);
const kinds = (text: string) =>
  items(text).map((item) => (item.kind === "dotCommand" ? `.${item.text.slice(1)}` : item.kind));
const diagnose = (text: string) => {
  const { ast, errors } = grammar().script.diagnose(text);
  return {
    items: (ast as ScriptItem[]).map((item) => (item.kind === "dotCommand" ? item.text : item.kind)),
    errors: errors.map((e) => `${e.msg} (${e.start.row}:${e.start.col})`),
  };
};
const tokens = (lexer: "scriptLexer" | "scriptParseLexer", text: string): Token<SqliteTokenType>[] => {
  const stream = createSqliteLexer()[lexer].tokenize(createInputStream(text));
  const out: Token<SqliteTokenType>[] = [];
  for (let token = stream.next(); token !== null; token = stream.next()) out.push(token);
  return out;
};
const cliLines = (text: string) => scanScript(text).lines.map((line) => text.slice(line.start, line.end));

describe("complete (sqlite3_complete's machine)", () => {
  it("is complete at a `;` outside quotes and comments", () => {
    expect(complete("select 1;")).toBe(true); // probed (3.55)
    expect(complete("select 1")).toBe(false);
    expect(complete("select ';'")).toBe(false);
    expect(complete('select ";";')).toBe(true);
    expect(complete("select [;];")).toBe(true);
    expect(complete("select `;`;")).toBe(true);
    expect(complete("select 'it''s';")).toBe(true);
    expect(complete(";")).toBe(true);
    expect(complete(";;")).toBe(true);
  });

  it("is not complete when empty, blank or with anything open at the end", () => {
    expect(complete("")).toBe(false);
    expect(complete("  \n\t")).toBe(false);
    expect(complete("-- x\n")).toBe(false);
    expect(complete("select 1; -- x")).toBe(false); // probed (3.55): a `--` comment wants its line break
    expect(complete("select 1; -- x\n")).toBe(true);
    expect(complete("select 1; /* x")).toBe(false); // probed (3.55)
    expect(complete("select 1; /* x */")).toBe(true);
    expect(complete("select 1; 'x")).toBe(false);
    expect(complete("select 1; [x")).toBe(false);
  });

  it("wants `;` END `;` after CREATE [TEMP] TRIGGER, EXPLAIN [QUERY PLAN] before it included", () => {
    const head = "create trigger x after insert on t begin select 1;";
    expect(complete(head)).toBe(false); // probed (3.55)
    expect(complete(`${head} end;`)).toBe(true); // probed (3.55)
    expect(complete(`${head} end`)).toBe(false);
    expect(complete(`${head} select 2; END ;`)).toBe(true);
    expect(complete("create temp trigger x after insert on t begin select 1; end;")).toBe(true);
    expect(complete("create temporary temp trigger x begin select 1;")).toBe(false);
    expect(complete("explain query plan create trigger x begin select 1;")).toBe(false);
    expect(complete("explain create trigger x begin select 1; end;")).toBe(true);
    // A trigger's END is the first `end` right after a `;`: END inside a step is a name or CASE's.
    expect(complete("create trigger x begin select case when 1 then 2 end;")).toBe(false);
    expect(complete("create trigger x begin select 'end;';")).toBe(false);
    expect(complete('create trigger x begin select 1; "end";')).toBe(false);
    expect(complete("create trigger x begin select 1; end$;")).toBe(false);
    // Only a statement's first words count: CREATE TRIGGER later is no trigger.
    expect(complete("select 1, create trigger;")).toBe(true);
    expect(complete("create table trigger(a);")).toBe(true);
  });

  it("counts \\v and a `;` in a TCL parameter's parentheses as complete.c does, not as the lexer does", () => {
    expect(complete("select 1; \v")).toBe(false); // probed (3.55): \v is "other" to it
    expect(complete("select $a(;)")).toBe(false); // probed (3.55)
    expect(complete("select $a(;")).toBe(true);
  });

  it("stops at a NUL, as the C string does", () => {
    expect(complete("select 1;\0 select")).toBe(true);
  });
});

describe("scanScript: the CLI's lines and the statement ends", () => {
  it("finds the statement ends, a trigger's after its END", () => {
    const text = "select 1; create trigger x after insert on t begin select 1; end; select 2;";
    expect(scanScript(text).ends.map((end) => text.slice(end - 6, end))).toEqual([
      "ect 1;",
      "1; end;".slice(1),
      "ect 2;",
    ]);
  });

  it("takes a `.` or `#` line at column 0 where the CLI's buffer is empty", () => {
    expect(cliLines("select 1;\n.print DOT\n")).toEqual([".print DOT"]); // probed (3.55 CLI)
    expect(cliLines(".print A\n.print B")).toEqual([".print A", ".print B"]); // probed (3.55 CLI)
    expect(cliLines("select 1;\n#x\nselect 2;\n")).toEqual(["#x"]); // probed (3.55 CLI): the line is skipped
    expect(cliLines("#comment\nselect 2;\n")).toEqual(["#comment"]); // probed (3.55 CLI)
    expect(cliLines("select 1; -- c\n.print DOT\n")).toEqual([".print DOT"]); // probed (3.55 CLI)
    expect(cliLines("/* a\n*/\n.print DOT\n")).toEqual([".print DOT"]); // probed (3.55 CLI)
    expect(cliLines("select 1;\n  \n.print DOT\n")).toEqual([".print DOT"]); // probed (3.55 CLI)
    expect(cliLines("select 1;\n.5\n")).toEqual([".5"]);
  });

  it("drops a `\\r` before the line's `\\n`, as the CLI does", () => {
    expect(cliLines("select 1;\r\n.print DOT\r\nselect 2;\r\n")).toEqual([".print DOT"]); // probed (3.55 CLI)
    expect(cliLines(".print A\r\n#c\r\n.print B")).toEqual([".print A", "#c", ".print B"]); // probed (3.55 CLI)
    expect(cliLines(".a\rb\n")).toEqual([".a\rb"]);
  });

  it("leaves a line SQL where the CLI's buffer isn't empty", () => {
    expect(cliLines("select 1\n.print DOT\n")).toEqual([]); // probed (3.55 CLI): near ".": syntax error
    expect(cliLines("  .print DOT\n")).toEqual([]); // probed (3.55 CLI): indented
    expect(cliLines("select 'a\n.print NOTDOT';\n.print DOT")).toEqual([".print DOT"]); // probed (3.55 CLI)
    // Inside an unfinished trigger, a `.` line is SQL. probed (3.55 CLI)
    expect(cliLines("create trigger tr after insert on t begin select 1;\n.print X\nend;\n")).toEqual([]);
    expect(
      cliLines("explain query plan create trigger x after insert on t begin select 1;\n.print NOTDOT\nend;\n"),
    ).toEqual([]); // probed (3.55 CLI)
    expect(cliLines("create trigger x after insert on t begin select 1; end; -- c\n.print DOT\n")).toEqual([
      ".print DOT",
    ]); // probed (3.55 CLI)
    expect(cliLines("select 1; /* open\n.print X */\n.print Y")).toEqual([".print Y"]);
  });

  it("counts \\v as complete.c does, and as the CLI's blank-line test does", () => {
    expect(cliLines("select 1; \v\n.print DOT\n")).toEqual([]); // probed (3.55 CLI): .print read as SQL
    expect(cliLines("select 1;\n\v\n.print DOT\n")).toEqual([".print DOT"]); // probed (3.55 CLI)
    expect(cliLines("\v\n.print DOT\n")).toEqual([".print DOT"]); // probed (3.55 CLI)
    expect(cliLines("select 1;\n/* a\n*/ \v\n.print DOT\n")).toEqual([".print DOT"]); // probed (3.55 CLI)
  });

  it("strips a line's leading whitespace, \\v included, where the buffer is empty, as the CLI does", () => {
    // probed (3.55 CLI): the trigger is seen, so `.print X` inside its body is SQL (near ".": syntax error).
    expect(
      cliLines(
        "create table x(a);\n \vcreate trigger t after insert on x begin select 1;\n.print X\nselect 2; end;\n.print DOT\n",
      ),
    ).toEqual([".print DOT"]);
    expect(cliLines(" \vcreate trigger t after insert on x begin select 1;\n# note\nselect 2; end;")).toEqual([]);
    // Not where the buffer holds a statement: there `\v` is "other". probed (3.55 CLI): `.print X` runs.
    expect(
      cliLines(
        "create table x(a);\nselect 0; \vcreate trigger t after insert on x begin select 1;\n.print X\nselect 2; end;\n",
      ),
    ).toEqual([".print X"]);
  });

  it("keeps the buffer after a line of `;` and \\v: a `;` is no blank, and \\v is other to the machine", () => {
    expect(cliLines(";\v\n.print X\n")).toEqual([]); // probed (3.55 CLI): unrecognized token
    expect(cliLines("select 1;\n; \v\n.print X\n")).toEqual([]); // probed (3.55 CLI): near ".": syntax error
  });

  it("reads `go` and `/` lines as SQL: the stock CLI has no legacy terminators", () => {
    expect(cliLines("select 1\ngo\n.print X\n")).toEqual([]); // probed (3.55 CLI): near ".": syntax error
    expect(scanScript("select 1\n/\n").ends).toEqual([]); // probed (3.55 CLI): incomplete input
  });

  it("is linear: 10,000 statements and 10,000 dot lines", () => {
    const text = "select 1;\n.print x\n".repeat(10_000);
    const started = performance.now();
    const scan = scanScript(text);
    expect(scan.lines).toHaveLength(10_000);
    expect(scan.ends).toHaveLength(10_000);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

describe("the script lexers", () => {
  it("hand a dot-command line out whole, and a `#` line as a comment", () => {
    const text = ".print it's\n.shell echo \"x\n# don't\nselect 1;";
    expect(tokens("scriptLexer", text).map((t) => [t.type, t.value])).toEqual([
      ["dotcommand", ".print it's"],
      ["dotcommand", '.shell echo "x'],
      ["comment", "# don't"],
      ["ident", "select"],
      ["number", "1"],
      ["punc", ";"],
    ]);
    expect(tokens("scriptParseLexer", text).map((t) => t.type)).toEqual([
      "dotcommand",
      "dotcommand",
      "ident",
      "number",
      "punc",
    ]);
  });

  it("find the CLI's lines after tokens the lexer rewinds over", () => {
    for (const before of ["select 1.5;", "select a.b;", "select 1 <= 2;", "select .5e3;", "select x'ab';"]) {
      const text = `${before}\n.print x\n`;
      expect(tokens("scriptParseLexer", text).at(-1), before).toMatchObject({ type: "dotcommand", value: ".print x" });
      expect(tokens("scriptLexer", text).at(-1), before).toMatchObject({ type: "dotcommand", value: ".print x" });
    }
  });

  it("end a dot-command before a `\\r\\n`", () => {
    const [dot] = tokens("scriptParseLexer", ".print x\r\nselect 1;");
    expect(dot).toMatchObject({ value: ".print x", position: { start: { row: 1, col: 0 }, end: { row: 1, col: 8 } } });
  });

  it("leave the plain lexers alone", () => {
    expect(() => createSqliteGrammar().statements.parse("select 1;\n.print x")).toThrow(ParseError);
  });

  it("refuse a TCL parameter whose parentheses span a line, before any CLI line in it", () => {
    // complete.c sees a `;` and a fresh line inside `$a(…)`; tokenize.c refuses the whitespace first.
    expect(scanScript("select $a(;\n.x\n)").lines).toHaveLength(1);
    expect(() => tokens("scriptParseLexer", "select $a(;\n.x\n)")).toThrow(/unrecognized token/);
  });
});

describe("parseScript (the script root)", () => {
  it("reads statements and dot-commands in source order, empty statements skipped", () => {
    expect(kinds(";;select 1;\n.mode csv\n;\ninsert into t values (1);;\n.print done")).toEqual([
      "select",
      ".mode csv",
      "insert",
      ".print done",
    ]);
    expect(items("")).toEqual([]);
    expect(items("-- only a comment\n#and a CLI comment\n")).toEqual([]);
  });

  it("keeps each item's span", () => {
    const text = "select 1;\n.mode csv\ncreate trigger z after insert on t begin\n  select 1;\nend;";
    expect(items(text).map(({ span }) => [span.start.row, span.start.col, span.end.row, span.end.col])).toEqual([
      [1, 0, 1, 8],
      [2, 0, 2, 9],
      [3, 0, 5, 3],
    ]);
    expect(stripSpans(items(".x")[0])).toEqual({ kind: "dotCommand", text: ".x" });
  });

  it("reads a dot line inside an unfinished statement as SQL, as the CLI does", () => {
    expect(() => items("select 1\n.print x")).toThrow('Expected the end of the statement but found "." (2:0)');
  });

  it("reads a \\v at the very start, which the CLI strips from a line into an empty buffer", () => {
    expect(kinds("\v\n.print x\n")).toEqual([".print x"]); // probed (3.55 CLI): prints x
    expect(kinds("\vselect 1;\n")).toEqual(["select"]); // probed (3.55 CLI): prints 1
    expect(kinds("\v \vselect 1;")).toEqual(["select"]);
  });

  it("refuses a statement the CLI splits at a line end where its buffer is complete", () => {
    // complete.c reads `\v` as "other", so it sees no trigger: the CLI runs line 1 alone (incomplete input).
    expect(() => items("create \vtrigger t after insert on x begin select 1;\nend;\n")).toThrow(
      "a statement can't run over a sqlite3 CLI line (2:0)",
    );
    // On one line it reaches SQLite whole: the CLI checks completeness at line ends only.
    expect(kinds("create \vtrigger t after insert on x begin select 1; end;\n")).toEqual(["createTrigger"]);
    expect(scanScript("select 1;\nselect\n2;\n").breaks).toEqual([{ offset: 10, row: 2 }]);
  });

  it("refuses a statement that runs over a `#` line the CLI drops, since the CLI splits the text there", () => {
    // complete.c reads `\v` as "other", so it sees no trigger and ends the statement at `select 1;`.
    const text = "create \vtrigger t after insert on x begin select 1;\n# c\nend;\n";
    expect(() => items(text)).toThrow("a statement can't run over a sqlite3 CLI line (2:0)");
    expect(diagnose(`${text}select 2;`)).toEqual({
      items: ["select"],
      errors: ["a statement can't run over a sqlite3 CLI line (2:0)"],
    });
  });

  it("reads a trigger's body to its END", () => {
    expect(kinds("create trigger z after insert on t begin select 1; select 2; end; select 3;")).toEqual([
      "createTrigger",
      "select",
    ]);
  });

  it("is linear: 5,000 statements and dot lines, and a 1,000-step trigger", () => {
    const started = performance.now();
    expect(items("select 1;\n.print x\n".repeat(5_000))).toHaveLength(10_000);
    expect(items(`create trigger z after insert on t begin ${"select 1; ".repeat(1000)}end;`)).toHaveLength(1);
    expect(performance.now() - started).toBeLessThan(4000);
  });
});

describe("diagnoseScript (the script root's recovery)", () => {
  it("resumes after the failed statement's `;`, even when the error is on it", () => {
    expect(diagnose("select 1 from; select 2;")).toEqual({
      items: ["select"],
      errors: ['Expected a table name but found ";" (1:13)'],
    });
    expect(diagnose("select 1 x y; select 2; select 3")).toMatchObject({ items: ["select", "select"] });
  });

  it("resumes after a trigger's END, never at a `;` inside its body", () => {
    expect(diagnose("create trigger tr after insert on t begin select 1 from; select 9; end; select 2;")).toEqual({
      items: ["select"],
      errors: ['Expected a table name but found ";" (1:55)'],
    });
    // The machine's reading, as the CLI's: CREATE TEMP TEMP TRIGGER still waits for `;` END `;`.
    expect(diagnose("create temp temp trigger x; select 1; end; select 2;")).toMatchObject({
      items: ["select"],
      errors: [expect.stringContaining("(1:12)")],
    });
  });

  it("reports one error per failed statement, dropping lexer errors met while skipping", () => {
    expect(diagnose("select , ?0x; select 2;")).toEqual({
      items: ["select"],
      errors: ['Expected an expression but found "," (1:7)'],
    });
  });

  it("resumes after a tokenizer error, keeping the statements around it", () => {
    expect(diagnose("select 1;\nselect ^;\nselect 2;")).toEqual({
      items: ["select", "select"],
      errors: ['unrecognized token: "^" (2:7)'],
    });
    expect(diagnose("^; select 2;")).toEqual({ items: ["select"], errors: ['unrecognized token: "^" (1:0)'] });
  });

  it("resumes after a trigger's END after a line's leading \\v", () => {
    expect(
      diagnose("select 0;\n \vcreate trigger t after insert on x begin select 1 from;\nselect 2; end;\nselect 3;")
        .items,
    ).toEqual(["select", "select"]);
  });

  it("stops skipping at a dot-command", () => {
    expect(diagnose("select (;\n.print x\nselect 2;")).toEqual({
      items: [".print x", "select"],
      errors: [expect.stringContaining("(1:8)")],
    });
  });

  it("resumes only after a `;` token, never at an end complete.c finds inside a token", () => {
    // complete.c ends a statement at the `;` inside `$a(;)`, which the lexer reads as one token.
    expect(diagnose("select from $a(;) x; select 2;")).toEqual({
      items: ["select"],
      errors: ['Expected an expression but found "from" (1:7)'],
    });
  });

  it("ends the script at an error with no statement end after it", () => {
    expect(diagnose("select 1; select 2 from")).toEqual({
      items: ["select"],
      errors: ["Expected a table name but found end of input (1:23)"],
    });
  });

  it("leaves `statements` stopping at the first error", () => {
    expect(() => createSqliteGrammar().statements.diagnose("select 1 from; select 2;")).toThrow(
      'Expected a table name but found ";" (1:13)',
    );
  });
});

// `statementsDiagnosis` is what `sqlite.diagnose` runs: `statements`, recovering
// as the script root does (after the `;` that ends the failed statement as
// `sqlite3_complete` ends one), with no CLI lines.
const diagnoseStatements = (text: string) => {
  const { ast, errors } = createSqliteGrammar().statementsDiagnosis.diagnose(text);
  return { kinds: ast.map((stmt) => stmt.kind), errors: errors.map((error) => error.message) };
};

describe("statementsDiagnosis (sqlite.diagnose's recovery)", () => {
  it("reports one error per failed statement and keeps the others", () => {
    expect(diagnoseStatements("select 1; selec 2; select 3;")).toEqual({
      kinds: ["select", "select"],
      errors: ['Expected a statement but found "selec" (1:10)'],
    });
    expect(diagnoseStatements("select 1 from; select 2;")).toEqual({
      kinds: ["select"],
      errors: ['Expected a table name but found ";" (1:13)'],
    });
    expect(diagnoseStatements("selec 1; select 2; drop; select 3").errors).toHaveLength(2);
  });

  it("resumes after a trigger's END, not at a `;` in its body", () => {
    expect(
      diagnoseStatements("create trigger t after insert on x begin select 1 from; select 2; end; select 3;"),
    ).toEqual({ kinds: ["select"], errors: ['Expected a table name but found ";" (1:54)'] });
  });

  it("resumes after a tokenizer error", () => {
    expect(diagnoseStatements("select 1a; select 2")).toEqual({
      kinds: ["select"],
      errors: ['unrecognized token: "1a" (1:7)'],
    });
  });

  it("ends the list at a failed last statement with no `;`", () => {
    expect(diagnoseStatements("select 1; select 2 from")).toEqual({
      kinds: ["select"],
      errors: ["Expected a table name but found end of input (1:23)"],
    });
  });

  it("reads a dot-command line as SQL, as SQLite would", () => {
    expect(diagnoseStatements(".print x\nselect 1;").errors).toHaveLength(1);
  });

  it("gives `statements`' trees for valid input", () => {
    const text = "create table t(a); insert into t values (1); select a from t;";
    expect(stripSpans(createSqliteGrammar().statementsDiagnosis.diagnose(text))).toEqual(
      stripSpans({ ast: createSqliteGrammar().statements.parse(text), errors: [] }),
    );
  });
});
