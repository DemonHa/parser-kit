import { describe, expect, it } from "vitest";
import { mysql } from "../../src/mysql/index";
import { bounded, checkEachReturns } from "../harness/bounded";

// Input that ends inside a versioned comment (`/*!50100 …`, as a truncated
// mysqldump leaves one). `parse` threw "Unterminated versioned comment", but
// `diagnose` and `diagnoseScript` never returned: the lexer croaked again on
// every read at the end, and recovery, which records a lexer error and reads
// on, recorded it forever (memory grew until Node died). Each call here runs
// under a time bound (`harness/bounded.ts`), so a regression fails, not hangs.

type Diagnosis = { ast: readonly { kind: string }[]; errors: readonly { message: string; start: unknown }[] };
const diagnosed = (label: string, run: () => Diagnosis): Diagnosis => bounded(label, run).result as Diagnosis;
const at = (row: number, col: number) => ({ row, col });
const MODES = [
  [],
  ["ANSI_QUOTES"],
  ["NO_BACKSLASH_ESCAPES"],
  ["ANSI_QUOTES", "NO_BACKSLASH_ESCAPES", "PIPES_AS_CONCAT"],
  ["HIGH_NOT_PRECEDENCE", "IGNORE_SPACE"],
] as const;

describe("diagnose and diagnoseScript, at the end of input inside a versioned comment", () => {
  it("report it once, where parse does, recovering to the end", () => {
    const text = "SELECT 1 /*!50100 x";
    expect(() => mysql.parse(text)).toThrow("Unterminated versioned comment (1:9)");
    for (const entry of ["diagnose", "diagnoseScript"] as const) {
      const { ast, errors } = diagnosed(entry, () => mysql[entry](text));
      expect(ast).toEqual([]);
      expect(errors.map((e) => [e.message, e.start])).toEqual([["Unterminated versioned comment (1:9)", at(1, 9)]]);
    }
  });

  it("in a truncated mysqldump partition clause", () => {
    const text = "CREATE TABLE t (a int) /*!50100 PARTITION BY HASH (a)";
    expect(() => mysql.parseScript(text)).toThrow("Unterminated versioned comment (1:23)");
    for (const entry of ["diagnose", "diagnoseScript"] as const) {
      const { errors } = diagnosed(entry, () => mysql[entry](text));
      expect(errors.map((e) => e.message)).toEqual(["Unterminated versioned comment (1:23)"]);
    }
  });

  it("keep the statements before it", () => {
    const { ast, errors } = diagnosed("diagnoseScript", () => mysql.diagnoseScript("SELECT 1;\nSELECT 2 /*!50100 x"));
    expect(ast.map((item) => item.kind)).toEqual(["query"]);
    expect(errors.map((e) => e.message)).toEqual(["Unterminated versioned comment (2:9)"]);
    const statements = diagnosed("diagnose", () => mysql.diagnose("SELECT 1; SELECT 2 /*!50100 x"));
    expect(statements.ast.map((stmt) => stmt.kind)).toEqual(["query"]);
    expect(statements.errors.map((e) => e.message)).toEqual(["Unterminated versioned comment (1:19)"]);
  });

  it("in every lexing mode", () => {
    for (const modes of MODES) {
      const parser = mysql.withMode(modes);
      for (const entry of ["diagnose", "diagnoseScript"] as const) {
        const { errors } = diagnosed(`[${modes}] ${entry}`, () => parser[entry]("SELECT 1 /*!50100 x"));
        expect(errors.map((e) => e.message)).toEqual(["Unterminated versioned comment (1:9)"]);
      }
    }
  });

  it("right after `/*!`, `/*!5` and `/*!50100`", () => {
    // `/*!5` has no version (that takes five or six digits), so its `5` is SQL inside the comment.
    const cases = [
      ["/*!", ["Unterminated versioned comment (1:0)"]],
      ["/*!50100", ["Unterminated versioned comment (1:0)"]],
      ["SELECT 1 /*!", ["Unterminated versioned comment (1:9)"]],
      ["SELECT 1 /*!50100", ["Unterminated versioned comment (1:9)"]],
      ["SELECT 1 /*!5", ['Expected ";" but found "5" (1:12)', "Unterminated versioned comment (1:9)"]],
    ] as const;
    for (const [text, messages] of cases) {
      const { errors } = diagnosed(`diagnose(${text})`, () => mysql.diagnose(text));
      expect(errors.map((e) => e.message)).toEqual(messages);
      // A script keeps each statement's first error.
      const script = diagnosed(`diagnoseScript(${text})`, () => mysql.diagnoseScript(text));
      expect(script.errors.map((e) => e.message)).toEqual([messages[0]]);
      expect(() => mysql.parse(text)).toThrow(messages[0]);
    }
  });

  it("with a hint or a plain comment inside it, which stay comments", () => {
    for (const text of [
      "SELECT 1 /*!50100 /*+ BKA(t) */",
      "SELECT 1 /*!50100 /* x */",
      "SELECT /*+ BKA(t) */ 1 /*!50100",
    ]) {
      for (const entry of ["diagnose", "diagnoseScript"] as const) {
        const { errors } = diagnosed(`${entry}(${text})`, () => mysql[entry](text));
        expect(errors.map((e) => e.message.replace(/ \(.*/, ""))).toEqual(["Unterminated versioned comment"]);
      }
    }
    // An unterminated hint inside one runs to the end, which leaves the versioned comment open too.
    const text = "SELECT 1 /*!50100 /*+ BKA(t)";
    expect(() => mysql.parse(text)).toThrow("Unterminated comment (1:18)");
    const { errors } = diagnosed("diagnose", () => mysql.diagnose(text));
    expect(errors.map((e) => e.message)).toEqual([
      "Unterminated comment (1:18)",
      "Unterminated versioned comment (1:9)",
    ]);
  });

  it("with a nested `/*!`, which MySQL reads as a marker, not a second comment", () => {
    // Closed by the one `*/`: nothing is left open.
    expect(diagnosed("diagnose", () => mysql.diagnose("SELECT 1 /*!50100 /*!50200 x */")).errors).toEqual([]);
    for (const text of ["SELECT 1 /*!50100 /*!50200 x", "SELECT 1 /*!50100 /*!"]) {
      for (const entry of ["diagnose", "diagnoseScript"] as const) {
        const { errors } = diagnosed(`${entry}(${text})`, () => mysql[entry](text));
        expect(errors.map((e) => e.message)).toEqual(["Unterminated versioned comment (1:9)"]);
      }
    }
  });

  it("inside a DELIMITER section", () => {
    const text = "DELIMITER ;;\nCREATE TABLE t (a int) /*!50100 PARTITION BY HASH (a)";
    const { errors } = diagnosed("diagnoseScript", () => mysql.diagnoseScript(text));
    expect(errors.map((e) => e.message)).toEqual(["Unterminated versioned comment (2:23)"]);
  });

  it("and every other entry point, after each open versioned comment, in every mode", () => {
    const texts = [
      "/*!",
      "/*!5",
      "/*!50100",
      "/*!50100 x",
      "/*!50100 'a",
      "/*!50100 `a",
      "/*!50100 /* a",
      "/*!50100 -- a",
    ];
    for (const modes of MODES) {
      for (const prefix of ["", "SELECT 1 ", "CREATE TABLE t (a int ", "SELECT 1;\n", "DELIMITER $$\n"]) {
        const cases = texts.map((text) => ({ text: prefix + text, from: `prefix ${JSON.stringify(prefix)}` }));
        checkEachReturns(`mysql.withMode([${modes}])`, mysql.withMode(modes), cases);
      }
    }
  });
});
