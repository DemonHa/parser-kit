// The SQLite script printer (the printer's `script`, which `stringifyScript`
// will be) through the shared runners (harness/): P1 (each item parses back to
// the same tree) and P2 (idempotent) at every width, P3 (the width-80 family
// golden `stringify.sqlite.script.golden.sql`, one script per entry) and P4
// (every field of a dot-command read), over script-corpus.ts and the dump
// fixtures, plus the dot-command guards. The parity goldens take these scripts
// in expression-print.test.ts (one writer per golden file).

import { describe, expect, it } from "vitest";
import { NotPrintableError } from "../../src/shared/print/errors";
import type { ScriptItem } from "../../src/sqlite/grammar";
import { createSqlitePrinter } from "../../src/sqlite/print";
import type { DotCommand } from "../../src/sqlite/script";
import { idempotent, parsesBack, printedCoverage, WIDTHS } from "../harness/round-trip";
import { sqliteScripts } from "../sqlite-adapter";
import { DUMPS, PRINTER_CASES, SCRIPTS } from "./script-corpus";

const d = sqliteScripts();
const cases = [...SCRIPTS, ...DUMPS].flatMap((source) => d.parse(source).map((stmt) => ({ source, stmt })));
const script = (items: readonly ScriptItem[], width?: number) => createSqlitePrinter().script(items, { width });
const dot = (text: string): DotCommand => ({
  kind: "dotCommand",
  text,
  span: { start: { row: 1, col: 0 }, end: { row: 1, col: text.length } },
});

describe("the SQLite script printer", () => {
  it("has cases, dot-commands among them", () => {
    expect(cases.length).toBeGreaterThan(250);
    expect(cases.filter(({ stmt }) => stmt.kind === "dotCommand").length).toBeGreaterThan(10);
  });

  for (const width of WIDTHS) {
    it(`P1: parses back to the same tree at width ${width}`, () => {
      expect(parsesBack(d, cases, { width })).toEqual([]);
    });
  }

  it("P2: printing what it printed gives the same text", () => {
    expect(idempotent(d, cases, WIDTHS)).toEqual([]);
  });

  it("P3: pins the width-80 output of the printer cases, a script per entry", async () => {
    const golden = PRINTER_CASES.map(
      (source) => `-- ${source.replace(/\n/g, "\n-- ")}\n${script(d.parse(source), 80)}\n`,
    ).join("\n");
    await expect(golden).toMatchFileSnapshot("../stringify.sqlite.script.golden.sql");
  });

  it("P4: reads every field of the dot-commands it prints", () => {
    const dots = cases.filter(({ stmt }) => stmt.kind === "dotCommand");
    expect(printedCoverage(d, dots, ["dotCommand"])).toEqual({ kinds: [], fields: [] });
  });

  it("puts each item on its own line, every statement ended by `;`, a dot-command as written", () => {
    expect(script(d.parse("select 1\n;\n.mode csv\nselect 2"))).toBe("SELECT 1;\n.mode csv\nSELECT 2;");
    expect(script(d.parse(".print x\r\n.print y"))).toBe(".print x\n.print y");
    expect(script([])).toBe("");
  });

  it("prints a script whose dot-commands the CLI reads back as dot-commands", () => {
    // After a statement ended by `;`, a line from `.` is the CLI's, whatever the statement.
    const items = d.parse("create trigger z after insert on t begin select 1; end;\n.print x\nselect 'a\n.b';\n.c");
    for (const width of WIDTHS) {
      expect(d.parse(script(items, width)).filter((item) => item.kind === "dotCommand").length).toBe(2);
    }
  });

  it("prints a last dot-command that ends in a bare `\\r` (no line break after it), which the CLI keeps", () => {
    // probed (3.55 CLI): `.print x\r` at the end runs; the CLI drops a `\r` only before a `\n`.
    const items = d.parse("select 1;\n.print x\r");
    expect(items).toMatchObject([{ kind: "select" }, { kind: "dotCommand", text: ".print x\r" }]);
    expect(script(items)).toBe("SELECT 1;\n.print x\r");
    expect(d.parse(script(items))).toMatchObject([{ kind: "select" }, { kind: "dotCommand", text: ".print x\r" }]);
    // Anywhere else the CLI drops one `\r` before the line break, so one more is printed.
    expect(script([dot(".a\r"), dot(".b")])).toBe(".a\r\r\n.b");
    const parsed = d.parse(".print x\r\r\nselect 1;");
    expect(parsed).toMatchObject([{ kind: "dotCommand", text: ".print x\r" }, { kind: "select" }]);
    expect(d.parse(script(parsed))).toMatchObject([{ kind: "dotCommand", text: ".print x\r" }, { kind: "select" }]);
  });

  it("refuses a dot-command that wouldn't read back as that one line", () => {
    for (const text of ["mode csv", "", ".a\nb", ".a\0", " .a"]) {
      expect(() => script([dot(text)]), JSON.stringify(text)).toThrow(NotPrintableError);
    }
    expect(script([dot(".a\rb")])).toBe(".a\rb");
    expect(d.parse(script([dot(".a\rb")]))).toMatchObject([{ kind: "dotCommand", text: ".a\rb" }]);
  });
});
