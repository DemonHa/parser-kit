// SQL Server's `format`: text to text, keeping comments (print/format.ts). Over
// every SQL Server print corpus (each source as a one-batch script) and the
// script cases, each as written and again with a comment before every token,
// at several layouts and under each QUOTED_IDENTIFIER setting, it must
//   1. parse back to the same script (`parseScript`, spans aside),
//   2. be idempotent, and
//   3. keep every comment, word for word (harness/format.ts).
// A source holding a bare name sqlcmd reads as a command on a line of its own
// (go, exit, quit, reset, ed) stays out of the commented corpus: a `-- c`
// before it would leave it first on its line, which splits the script.

import { describe, expect, it } from "vitest";
import { createSqlserverPrinter } from "../../src/sqlserver/print";
import { commentedPairs, formatInvariants, sameTrees } from "../harness/format";
import { MODE_SETS, type ModeSetName, sqlserverScripts } from "../sqlserver-adapter";
import { DML_ON_ONLY, DML_STATEMENTS } from "./dml-corpus";
import { ON_ONLY, STATEMENTS } from "./expression-corpus";
import { MODULE_ON_ONLY, MODULE_STATEMENTS } from "./module-corpus";
import {
  OBJECT_STATEMENTS,
  OBJECTS_ON_ONLY,
  PROCEDURAL_ON_ONLY,
  PROCEDURAL_STATEMENTS,
  SCRIPT_CASES,
} from "./script-corpus";
import { SELECT_ON_ONLY, SELECT_STATEMENTS } from "./select-corpus";
import { TABLE_STATEMENTS, TABLES_ON_ONLY } from "./tables-corpus";

const LAYOUTS = [{}, { width: 60 }, { width: 1, indent: "\t" }] as const;
/** Sources per test. */
const PART = 400;

/** A bare word sqlcmd reads as a command when it starts a line. */
const COMMAND_WORD = /(^|[^\w[@#$."'])(go|exit|quit|reset|ed)(?![\w@#$])/i;

const sourcesOf = (set: ModeSetName): string[] => {
  const d = sqlserverScripts(MODE_SETS[set]);
  const on = set === "default";
  const all = [
    ...STATEMENTS,
    ...TABLE_STATEMENTS,
    ...SELECT_STATEMENTS,
    ...OBJECT_STATEMENTS,
    ...PROCEDURAL_STATEMENTS,
    ...MODULE_STATEMENTS,
    ...DML_STATEMENTS,
    ...SCRIPT_CASES,
    ...(on
      ? [
          ...ON_ONLY.statements,
          ...TABLES_ON_ONLY,
          ...SELECT_ON_ONLY,
          ...OBJECTS_ON_ONLY,
          ...PROCEDURAL_ON_ONLY,
          ...MODULE_ON_ONLY,
          ...DML_ON_ONLY,
        ]
      : []),
  ];
  return [...new Set(all)].filter((text) => {
    try {
      d.parseScript(text);
      return true;
    } catch {
      return false;
    }
  });
};

for (const set of Object.keys(MODE_SETS) as ModeSetName[]) {
  describe(`SQL Server format, ${set}`, () => {
    const d = sqlserverScripts(MODE_SETS[set]);
    const sources = sourcesOf(set);
    const pairs = commentedPairs(
      d,
      sources.filter((text) => !COMMAND_WORD.test(text)),
    );

    it("has sources", () => {
      expect(sources.length).toBeGreaterThan(1000);
      expect(pairs.length).toBeGreaterThan(800);
    });

    it("reads the commented sources as their sources", () => {
      expect(sameTrees(d, pairs)).toEqual([]);
    });

    // In parts, so no single test runs long on a busy runner (vitest's 5 s default).
    const parts = (texts: readonly string[]): string[][] => {
      const out: string[][] = [];
      for (let i = 0; i < texts.length; i += PART) out.push(texts.slice(i, i + PART));
      return out;
    };
    for (const layout of LAYOUTS) {
      for (const [kind, texts] of [
        ["sources", sources],
        ["commented sources", pairs.map((p) => p.text)],
      ] as const) {
        for (const [i, part] of parts(texts).entries()) {
          it(`keeps the script, is idempotent and keeps every comment, at ${JSON.stringify(layout)}: ${kind}, part ${i + 1}`, () => {
            expect(formatInvariants(d, part, layout)).toEqual([]);
          });
        }
      }
    }
  });
}

describe("SQL Server format, placement", () => {
  const d = sqlserverScripts();
  const format = (text: string) => d.format(text);

  it("keeps comments in their batch, and a GO line's comment on it", () => {
    expect(format("-- head\nSELECT 1 -- trails\n/* before GO */\nGO -- on GO\n/* next */ SELECT 2")).toBe(
      "-- head\nSELECT 1; -- trails\n/* before GO */\nGO -- on GO\n/* next */\nSELECT 2;\n",
    );
  });

  it("moves a comment inside a statement before it, and keeps a comment-only batch", () => {
    expect(format("SELECT /* x */ 1\nGO\n-- only\nGO 2")).toBe("/* x */\nSELECT 1;\nGO\n-- only\nGO 2\n");
  });

  it("keeps one blank line between units, and a block comment holding a GO line whole", () => {
    expect(format("SELECT 1\n\n\nGO\n/*\nGO\n*/\nSELECT 2\n-- the end")).toBe(
      "SELECT 1;\n\nGO\n/*\nGO\n*/\nSELECT 2;\n-- the end\n",
    );
  });

  it("places comments in a procedure's or trigger's body as in a batch, the header's before CREATE (T9)", () => {
    expect(
      format(
        "CREATE PROC p /* header */ @a int AS -- on AS\n-- leads first\nSELECT 1 -- trails\n\n/* inside */ SELECT /* in stmt */ 2\nGO\n",
      ),
    ).toBe(
      "/* header */\nCREATE PROCEDURE p @a int\nAS -- on AS\n-- leads first\nSELECT 1; -- trails\n\n/* inside */\n/* in stmt */\nSELECT 2;\nGO\n",
    );
    expect(format("CREATE TRIGGER tr ON t AFTER INSERT AS\nPRINT 1\n-- after the last\nGO")).toBe(
      "CREATE TRIGGER tr ON t AFTER INSERT\nAS\nPRINT 1;\n-- after the last\nGO\n",
    );
  });

  it("moves a function's comments before CREATE, as any statement's", () => {
    expect(format("CREATE FUNCTION f() RETURNS int AS -- c\nBEGIN\n  -- inner\n  RETURN 1\nEND")).toBe(
      "-- c\n-- inner\nCREATE FUNCTION f() RETURNS int\nAS\nBEGIN\n  RETURN 1;\nEND\n",
    );
  });

  it("prints a module without comments as stringify does with every `;` (semicolons: always)", () => {
    const printer = createSqlserverPrinter();
    for (const text of [
      "CREATE PROC p AS SELECT 1 IF 1=1 BEGIN PRINT 2 END",
      "CREATE TRIGGER tr ON t AFTER INSERT AS lbl: RETURN",
      "CREATE FUNCTION f() RETURNS int AS BEGIN RETURN 1 END",
    ]) {
      expect(format(text)).toBe(`${printer.script(d.parse(text), { semicolons: "always" })}\n`);
    }
  });

  it("follows the QUOTED_IDENTIFIER switch", () => {
    expect(format('SET QUOTED_IDENTIFIER OFF\nGO\nSELECT "x" -- a string\nGO')).toBe(
      "SET QUOTED_IDENTIFIER OFF;\nGO\nSELECT 'x'; -- a string\nGO\n",
    );
  });
});
