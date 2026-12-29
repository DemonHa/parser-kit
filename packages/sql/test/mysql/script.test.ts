import { createInputStream, stripSpans } from "@parser-kit/core";
import { describe, expect, it } from "vitest";
import { createMysqlScript, createMysqlScriptLexer, type ScriptItem } from "../../src/mysql/script";
import { splitScript } from "../../src/mysql/split";
import { capture, describeError, serialise } from "../harness/parity";

// MySQL scripts as the mysql client runs them: the splitter (`split.ts`), the
// items and errors `parseScript` and `diagnoseScript` give in script
// coordinates, and the script lexer. Each splitter rule points at the script
// row (`script-rows.ts`) that holds it to the 8.4 and 8.0 clients.

const script = createMysqlScript();
const sent = (text: string, noBackslashEscapes = false) =>
  splitScript(text, noBackslashEscapes)
    .pieces.flatMap((p) => (p.kind === "segment" && p.sent.trim() !== "" ? [p.sent.trimEnd()] : []))
    .filter((s) => !/^\s*(--|#)/.test(s));
const kinds = (items: ScriptItem[]) =>
  items.map((item) => (item.kind === "clientCommand" ? `${item.command} ${item.args}`.trim() : item.kind));

describe("the mysql client's splitting rules", () => {
  it("ends a statement at the delimiter outside strings, names and comments", () => {
    // oracle: script: ; inside strings and names
    expect(sent("DO 'a;b', \"c;d\";\nSELECT `x;y` FROM t;\n")).toEqual(["DO 'a;b', \"c;d\"", "SELECT `x;y` FROM t"]);
    // oracle: script: comments hide the delimiter
    expect(sent("DO /* ; */ 1;\nDO 2 # ;\n;\nDO 3 -- ;\n;\n")).toEqual(["DO /* ; */ 1", "DO 2 # ;", "DO 3 -- ;"]);
    // oracle: script: -- without whitespace after it is no comment
    expect(sent("DO 1 --x;\nDO 2 --\n;\n")).toEqual(["DO 1 --x", "DO 2 --"]);
  });

  it("splits inside a versioned comment, not inside a hint", () => {
    // oracle: script: ; inside a versioned comment splits it
    expect(sent("/*!40101 DO 1; */ DO 2;\n")).toEqual(["/*!40101 DO 1", "*/ DO 2"]);
    // oracle: script: ; inside a hint comment does not split it
    expect(sent("DO /*+ ; */ 1;\n")).toEqual(["DO /*+ ; */ 1"]);
  });

  it("reads DELIMITER only with an empty buffer, in any case, taking its first word", () => {
    // oracle: script: DELIMITER changes the delimiter
    expect(sent("DELIMITER //\nDO 1; DO 2//\nDELIMITER ;\nDO 3;\n")).toEqual(["DO 1; DO 2", "DO 3"]);
    // oracle: script: DELIMITER with a non-empty buffer is SQL text
    expect(sent("DO 1\ndelimiter ;\n")).toEqual(["DO 1\ndelimiter"]);
    // oracle: script: DELIMITER takes the first word
    expect(sent("DELIMITER $$ extra\nDO 1$$\nDELIMITER ;\n")).toEqual(["DO 1"]);
    // oracle: script: a delimiter matches case-sensitively
    expect(sent("DELIMITER end\nDO 1end\nDO 2 END;end\nDELIMITER ;\n")).toEqual(["DO 1", "DO 2 END;"]);
    // oracle: script: DELIMITER after comment lines
    expect(kinds(script.parseScript("-- header\n# another\nDELIMITER //\nDO 1//\nDELIMITER ;\n"))).toEqual([
      "delimiter //",
      "do",
      "delimiter ;",
    ]);
  });

  it("reports the client's own errors: DELIMITER with no argument or a backslash, an unknown command", () => {
    // oracle: script: DELIMITER with no argument is a client error
    expect(() => script.parseScript("DELIMITER\nDO 1;\n")).toThrow(
      "DELIMITER must be followed by a 'delimiter' character or string (1:0)",
    );
    // oracle: script: a quoted DELIMITER argument may not hold a backslash
    expect(() => script.parseScript("DELIMITER 'a\\b'\nDO 1;\n")).toThrow("DELIMITER cannot contain a backslash");
    // oracle: script: a backslash in the DELIMITER argument is removed
    expect(sent("DELIMITER a\\b\nDO 1ab\n")).toEqual(["DO 1"]);
    // oracle: script: an unknown backslash command stays in the text
    expect(() => script.parseScript("DO 1 \\y;\n")).toThrow("Unknown command '\\y'. (1:5)");
    expect(script.diagnoseScript("DO 1 \\y;\nDO 2;\n").errors.map((e) => e.message)).toEqual([
      "Unknown command '\\y'. (1:5)",
      'Unexpected character "\\" (1:5)',
    ]);
  });

  it("runs backslash commands anywhere outside strings and plain comments", () => {
    // oracle: script: \g and \G end a statement
    expect(kinds(script.parseScript("DO 1\\g DO 2\\G DO 3;\n"))).toEqual(["do", "go", "do", "ego", "do"]);
    // oracle: script: \d changes the delimiter mid-statement
    expect(kinds(script.parseScript("DO 1, \\d //\n2; DO 3//\n\\d ;\nDO 4;\n"))).toEqual([
      "delimiter //",
      "do",
      "do",
      "delimiter ;",
      "do",
    ]);
    // oracle: script: \c drops the buffer
    expect(sent("DO 1\\c DO 2;\n")).toEqual([" DO 2"]);
    // oracle: script: \N is NULL, no command
    expect(sent("SELECT \\N;\n")).toEqual(["SELECT \\N"]);
    // oracle: script: no command inside a plain comment
    expect(sent("DO 1 /* \\g */;\n")).toEqual(["DO 1 /* \\g */"]);
    // oracle: script: a command inside a versioned comment
    expect(sent("/*!40101 DO 1 \\g */;\n")).toEqual(["/*!40101 DO 1", " */"]);
  });

  it("escapes with a backslash in strings, but not under NO_BACKSLASH_ESCAPES, nor in backticks", () => {
    // oracle: script: a backslash escapes a quote in a string
    expect(sent("DO 'a\\';b';\n")).toEqual(["DO 'a\\';b'"]);
    // oracle: script: no backslash escapes under NO_BACKSLASH_ESCAPES
    expect(sent("DO 'a\\';b';\n", true)).toEqual(["DO 'a\\'", "b';"]);
    // oracle: script: the client ignores ANSI_QUOTES
    expect(sent('DO "a\\"; DO 3";\n')).toEqual(['DO "a\\"; DO 3"']);
    // oracle: script: no backslash escape in a backticked name
    expect(sent("SELECT `a\\`;\n")).toEqual(["SELECT `a\\`"]);
  });

  it("runs named commands, and a buffer that is one at its delimiter", () => {
    // oracle: script: a named command without the delimiter
    expect(kinds(script.parseScript("use oracle\nDO 1;\n"))).toEqual(["use oracle", "do"]);
    // oracle: script: a buffer that is a command at its delimiter runs as the command
    expect(kinds(script.parseScript("use oracle;\nDO 1;\n"))).toEqual(["use oracle", "do"]);
    // oracle: script: go; sends the text go
    expect(sent("go;\n")).toEqual(["go"]);
    // oracle: script: a named command with a non-empty buffer is SQL text
    expect(sent("DO 1\ngo\n;\n")).toEqual(["DO 1\ngo"]);
    // oracle: script: quit stops the client
    expect(kinds(script.parseScript("quit\nDO 1;\n"))).toEqual(["quit", "do"]);
    // oracle: script: \q sends the buffer before it stops the client
    expect(kinds(script.parseScript("DO 1\n\\q\nDO 2;\n"))).toEqual(["do", "exit", "do"]);
  });

  it("reads lines as the client does: CRLF, a byte order mark, a final statement without a delimiter", () => {
    // oracle: script: a CR before the LF is dropped
    expect(sent("DO 1;\r\nDO 2;\r\n")).toEqual(["DO 1", "DO 2"]);
    // oracle: script: a byte order mark at the start is skipped
    expect(sent("\ufeffDO 1;\n")).toEqual(["DO 1"]);
    // oracle: script: the last statement needs no delimiter
    expect(sent("DO 1;\nDO 2")).toEqual(["DO 1", "DO 2"]);
  });

  it("splits a trigger's BEGIN … END at its first ; under the default delimiter, unlike `parse`", () => {
    // oracle: script: a trigger body under ; splits at its first ;
    const text = "CREATE TRIGGER trg BEFORE INSERT ON t FOR EACH ROW BEGIN SET NEW.a = 1; END;\n";
    expect(() => script.parseScript(text)).toThrow();
    // oracle: script: a trigger body under DELIMITER
    const body = "BEGIN SET NEW.a = 1; SET NEW.b = 2; END";
    const [, trigger] = script.parseScript(
      `DELIMITER ;;\nCREATE TRIGGER trg BEFORE INSERT ON t FOR EACH ROW ${body};;\nDELIMITER ;\n`,
    );
    expect(trigger).toMatchObject({ kind: "createTrigger", body: { kind: "rawBody", text: body } });
  });
});

describe("parseScript and diagnoseScript", () => {
  it("gives items, spans and errors in the script's coordinates", () => {
    const text = "DO 1;\nDELIMITER //\n  DO 2; DO 3//\nDELIMITER ;\nSELECT\n  1;\n";
    const items = script.parseScript(text);
    expect(items.map((item) => [item.kind, item.span.start, item.span.end])).toEqual([
      ["do", { row: 1, col: 0 }, { row: 1, col: 4 }],
      ["clientCommand", { row: 2, col: 0 }, { row: 2, col: 12 }],
      ["do", { row: 3, col: 2 }, { row: 3, col: 6 }],
      ["do", { row: 3, col: 8 }, { row: 3, col: 12 }],
      ["clientCommand", { row: 4, col: 0 }, { row: 4, col: 11 }],
      ["query", { row: 5, col: 0 }, { row: 6, col: 3 }],
    ]);
    expect(() => script.parseScript(`${text}DO 'x\n`)).toThrow("Unterminated string (7:3)");
  });

  it("keeps a trigger body's text on a later row, and without a command cut out of it", () => {
    const body = "BEGIN\n  SET NEW.a = 1; -- one\n  SET NEW.b = 2;\nEND";
    const items = script.parseScript(
      `DO 1;\n\nDELIMITER ;;\nDO 2;;\nCREATE TRIGGER trg BEFORE INSERT ON t FOR EACH ROW ${body};;\n`,
    );
    expect(items.at(-1)).toMatchObject({ body: { text: body } });
    // A `\d` inside the body is cut out by the client: the body keeps spaces where it was.
    const [, , trigger] = script.parseScript(
      "DELIMITER ;;\nCREATE TRIGGER trg BEFORE INSERT ON t FOR EACH ROW BEGIN SET NEW.a = 1; \\d //\nEND//\n",
    );
    expect(trigger).toMatchObject({ body: { text: "BEGIN SET NEW.a = 1;      \nEND" } });
    expect(kinds(script.parseScript("DO 1, \\d //\n2//\n"))).toEqual(["delimiter //", "do"]);
  });

  it("ends a query at its first error, as the server stops a multi-statement query, and goes on", () => {
    const text = "DELIMITER ;;\nCREATE PROCEDURE p() BEGIN SET @x = 1; SELECT 2; END ;;\nDO 3;; DO 4;;\nDELIMITER ;\n";
    const { ast, errors } = script.diagnoseScript(text);
    expect(errors.map((e) => e.message)).toEqual([
      'Expected TABLE, INDEX, DATABASE, VIEW, TRIGGER, USER or ROLE but found "procedure" (2:7)',
    ]);
    expect(kinds(ast)).toEqual(["delimiter ;;", "do", "do", "delimiter ;"]);
    // Statements of the query before its first error are items.
    expect(kinds(script.diagnoseScript("DELIMITER //\nDO 1; DO 2; SELEC 3; DO 4//\n").ast)).toEqual([
      "delimiter //",
      "do",
      "do",
    ]);
  });

  it("drops the text \\c clears, as the client never sends it", () => {
    // oracle: script: \c drops the buffer across lines
    expect(kinds(script.parseScript("DO 1\nSELEC 2\\c\nDO 3;\n"))).toEqual(["clear", "do"]);
  });

  it("reads under its mode set: NO_BACKSLASH_ESCAPES moves the split", () => {
    const text = "DO 'a\\';DO 'b';\n";
    expect(kinds(createMysqlScript(["NO_BACKSLASH_ESCAPES"]).parseScript(text))).toEqual(["do", "do"]);
    expect(() => script.parseScript(text)).toThrow();
  });

  it("pins every item and error, spans included", async () => {
    const sources = [
      "-- header\n/*!40101 SET NAMES utf8mb4 */;\nDELIMITER ;;\n/*!50003 CREATE*/ /*!50017 DEFINER=`root`@`localhost`*/ /*!50003 TRIGGER `t1` BEFORE INSERT ON `t` FOR EACH ROW BEGIN\n  SET NEW.a = 1;\nEND */;;\nDELIMITER ;\n",
      "DO 1\\g\nSELECT 2\\G\n\\d //\nDO 3; DO 4//\n\\d ;\nuse db\nDO 5",
      "DO 1;\nSELEC 2;\nDELIMITER\nDO 'x\n",
    ];
    const items = sources.map((source) => ({ source, items: capture(() => script.parseScript(source)) }));
    const errors = sources.map((source) => ({
      source,
      errors: script.diagnoseScript(source).errors.map(describeError),
    }));
    await expect(serialise([...items, ...errors])).toMatchFileSnapshot("../parity.mysql.script.golden.json");
    expect(stripSpans(script.parseScript(sources[1]!)).length).toBe(10);
  });
});

describe("the script lexer", () => {
  it("gives each query's tokens, each command and each delimiter, in source order", () => {
    const lexer = createMysqlScriptLexer({ ansiQuotes: false, noBackslashEscapes: false });
    const stream = lexer.tokenize(createInputStream("-- c\nDELIMITER ;;\nSELECT 1;; /* x */\nDO 2\\G\n\\d ;\n"));
    const tokens: string[] = [];
    for (let token = stream.next(); token !== null; token = stream.next()) {
      tokens.push(`${token.type} ${token.value} ${token.position.start.row}:${token.position.start.col}`);
    }
    expect(tokens).toEqual([
      "comment -- c 1:0",
      "clientcmd DELIMITER ;; 2:0",
      "ident SELECT 3:0",
      "number 1 3:7",
      "delimiter ;; 3:8",
      "comment /* x */ 3:11",
      "ident DO 4:0",
      "number 2 4:3",
      "clientcmd \\G 4:4",
      "clientcmd \\d ; 5:0",
    ]);
  });

  it("throws a query's lexer error where it comes, after the tokens before it", () => {
    const lexer = createMysqlScriptLexer({ ansiQuotes: false, noBackslashEscapes: false });
    const stream = lexer.tokenize(createInputStream("DO 1;\nDO 'x\n"));
    expect([stream.next()?.value, stream.next()?.value, stream.next()?.type, stream.next()?.value]).toEqual([
      "DO",
      "1",
      "delimiter",
      "DO",
    ]);
    expect(() => stream.next()).toThrow("Unterminated string (2:3)");
  });
});
