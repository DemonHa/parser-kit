// SQLite's `format` (src/sqlite/print/format.ts): text to text, keeping
// comments. Over the statement corpora, the accepted coverage battery rows, the
// script cases and the dump fixtures (script-corpus.ts), each as written and
// again with a comment before every token, and at several layouts, it must
//   1. parse back to the same script (the `script` root, spans aside),
//   2. be idempotent, and
//   3. keep every comment, word for word.
// Then each placement rule, by exact output. The oracle runs the formatted
// dumps on the engine (oracle.test.ts).

import { describe, expect, it } from "vitest";
import { format, type SqliteFormatOptions } from "../../src/sqlite/print/format";
import { commentedPairs, formatInvariants, parsesScript, sameTrees } from "../harness/format";
import { sqliteScripts } from "../sqlite-adapter";
import { SQLITE_BATTERY } from "../sqlite-coverage";
import { DML_STATEMENTS } from "./dml-corpus";
import { QUERY_STATEMENTS } from "./query-corpus";
import { COMMENT_CASES, DUMPS, PRINTER_CASES } from "./script-corpus";
import { STATEMENTS as SESSION_STATEMENTS } from "./session-corpus";
import { STATEMENTS as TABLE_STATEMENTS } from "./tables-corpus";

const d = sqliteScripts();
const LAYOUTS: SqliteFormatOptions[] = [{}, { width: 80 }, { width: 40, indent: 4 }, { width: 1 }];

const SOURCES = [
  ...new Set([
    ...TABLE_STATEMENTS,
    ...QUERY_STATEMENTS,
    ...DML_STATEMENTS,
    ...SESSION_STATEMENTS,
    ...SQLITE_BATTERY.filter((row) => row.expect === "both" || row.expect === "sql-lite").map((row) => row.sql),
  ]),
].filter((text) => parsesScript(d, text));

describe("SQLite format", () => {
  it("covers every source in the lists", () => {
    expect(SOURCES.length).toBeGreaterThan(1000);
    for (const text of [...PRINTER_CASES, ...COMMENT_CASES, ...DUMPS]) expect(parsesScript(d, text), text).toBe(true);
  });

  // In halves, so each test stays well inside vitest's 5 s on CI's slowest runner (a whole layout took 3.3 s
  // on Node 18).
  const ALL = [...SOURCES, ...PRINTER_CASES, ...COMMENT_CASES, ...DUMPS];
  const middle = Math.ceil(ALL.length / 2);
  for (const options of LAYOUTS) {
    for (const [part, texts] of [ALL.slice(0, middle), ALL.slice(middle)].entries()) {
      it(`keeps the script and every comment, and is idempotent, with ${JSON.stringify(options)}, part ${part + 1}`, () => {
        expect(formatInvariants(d, texts, options)).toEqual([]);
      });
    }
  }

  const COMMENTED = commentedPairs(d, [...SOURCES, ...PRINTER_CASES, ...COMMENT_CASES, ...DUMPS]);

  it("parses a source with a comment before every token to the same script", () => {
    expect(COMMENTED.length).toBeGreaterThan(1000);
    expect(sameTrees(d, COMMENTED)).toEqual([]);
  });

  // The same in halves.
  const half = Math.ceil(COMMENTED.length / 2);
  for (const options of [LAYOUTS[0]!, LAYOUTS[3]!]) {
    for (const [part, texts] of [COMMENTED.slice(0, half), COMMENTED.slice(half)].entries()) {
      it(`does the same with a comment before every token with ${JSON.stringify(options)}, part ${part + 1}`, () => {
        expect(
          formatInvariants(
            d,
            texts.map(({ text }) => text),
            options,
          ),
        ).toEqual([]);
      });
    }
  }

  it("puts a comment on a statement's last row after its `;`, any other between items on its own line", () => {
    expect(format("-- head\nselect 1; -- trailing\n/* lead */ select 2; /* a */ /* b */\n-- end")).toBe(
      "-- head\nSELECT 1; -- trailing\n/* lead */\nSELECT 2; /* a */ /* b */\n-- end\n",
    );
  });

  it("moves a comment inside a statement to just before it, in order", () => {
    expect(format("select /* a */ 1, -- b\n 2 from t /* c */;")).toBe("/* a */\n-- b\nSELECT 1, 2 FROM t; /* c */\n");
    expect(format("create trigger z after insert on t begin -- open\n select 1; /* step */\nend;")).toBe(
      "-- open\n/* step */\nCREATE TRIGGER z AFTER INSERT ON t BEGIN SELECT 1; END;\n",
    );
  });

  it("keeps dot-commands as written and `#` lines at column 0, nothing trailing either", () => {
    expect(format("select 1;\n.mode   csv  -- part of it\n#cli comment\r\n/* c */\n.print x\nselect 2")).toBe(
      "SELECT 1;\n.mode   csv  -- part of it\n#cli comment\n/* c */\n.print x\nSELECT 2;\n",
    );
    expect(format(".a\n#b\n.c")).toBe(".a\n#b\n.c\n");
  });

  it("keeps one blank line where the source had at least one", () => {
    expect(format("select 1;\n\n\n\n.print x\nselect 2;\n\n-- end")).toBe(
      "SELECT 1;\n\n.print x\nSELECT 2;\n\n-- end\n",
    );
  });

  it("copies comments verbatim, block comments' line breaks as LFs and line comments' trailing CRs dropped", () => {
    expect(format("-- a\r\nselect 1; /* b\r\nc\rd */\r\n#e\r\n")).toBe("-- a\nSELECT 1; /* b\nc\nd */\n#e\n");
  });

  it("keeps a comment inside a virtual table's module argument in place, and moves the rest", () => {
    expect(format("create virtual table z using m(a /* in */ b, /* between */ c -- after\n)")).toBe(
      "/* between */\n-- after\nCREATE VIRTUAL TABLE z USING m(a /* in */ b, c);\n",
    );
    expect(format("explain create virtual table z using m(a /* ) */ b)")).toBe(
      "EXPLAIN CREATE VIRTUAL TABLE z USING m(a /* ) */ b);\n",
    );
  });

  it("ends without a line break after an unterminated block comment, which would take it", () => {
    expect(format("select 1; /* open to the end")).toBe("SELECT 1; /* open to the end");
  });

  it("ends without a line break after a last dot-command ending in a bare `\\r`, which it would drop", () => {
    expect(format("select 1;\n.print x\r")).toBe("SELECT 1;\n.print x\r");
  });

  it("keeps a dot-command's own trailing `\\r` before a line break, writing the one the CLI drops", () => {
    const once = format(".print x\r\r\nselect 1;");
    expect(once).toBe(".print x\r\r\nSELECT 1;\n");
    expect(format(once)).toBe(once);
    expect(sqliteScripts().parseScript(once)).toMatchObject([
      { kind: "dotCommand", text: ".print x\r" },
      { kind: "select" },
    ]);
    // A last dot-command a comment follows in the output gets its `\r` too.
    const commented = format(".print x\r\r\n-- after");
    expect(commented).toBe(".print x\r\r\n-- after\n");
    expect(sqliteScripts().parseScript(commented)).toMatchObject([{ kind: "dotCommand", text: ".print x\r" }]);
  });

  it("formats an empty or comment-only script", () => {
    expect(format("")).toBe("");
    expect(format("  \n")).toBe("");
    expect(format("-- only\n")).toBe("-- only\n");
  });

  it("lays statements out at the width asked for", () => {
    expect(format("select a, b from t where c;", { width: 20 })).toBe("SELECT a, b\nFROM t\nWHERE c;\n");
  });

  it("throws the first error", () => {
    expect(() => format("select 1 from; select 2;")).toThrow('Expected a table name but found ";" (1:13)');
  });
});
