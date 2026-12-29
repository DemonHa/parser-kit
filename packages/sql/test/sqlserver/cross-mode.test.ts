// The SQL Server printer takes no mode: a tree printed once must read back as
// the same tree under QUOTED_IDENTIFIER ON and OFF (it brackets names, never
// writes `"…"`, and writes strings as `'…'` or `N'…'`). Every round-trip
// source and generated tree of each mode is printed and parsed under the other.

import { stripSpans } from "@parser-kit/core";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { createSqlserverGrammar } from "../../src/sqlserver/grammar";
import { createSqlserverPrinter } from "../../src/sqlserver/print";
import { run } from "../harness/property";
import { WIDTHS } from "../harness/round-trip";
import { condition, expression } from "./arbitraries";
import { DML_ON_ONLY, DML_STATEMENTS } from "./dml-corpus";
import { CONDITIONS, ON_ONLY, SCALARS, STATEMENTS } from "./expression-corpus";
import { MODULE_STATEMENTS } from "./module-corpus";
import {
  OBJECT_STATEMENTS,
  OBJECTS_ON_ONLY,
  PROCEDURAL_ON_ONLY,
  PROCEDURAL_STATEMENTS,
  SCRIPT_CASES,
} from "./script-corpus";
import { SELECT_ON_ONLY, SELECT_STATEMENTS } from "./select-corpus";
import { table } from "./table-arbitraries";
import { TABLE_STATEMENTS, TABLES_ON_ONLY } from "./tables-corpus";

const MODES = [[], ["QUOTED_IDENTIFIER_OFF"]] as const;
const printer = createSqlserverPrinter();
type Root = "expression" | "condition" | "statements" | "script";

/** Failures: a source read under `from`, printed, that another mode reads differently. */
const crossFailures = (root: Root, sources: readonly string[], from: readonly string[]): string[] => {
  const failures: string[] = [];
  for (const source of sources) {
    const tree = createSqlserverGrammar(from)[root].parse(source);
    for (const width of WIDTHS) {
      const printed =
        root === "statements"
          ? printer.statements(tree as never, { width })
          : root === "script"
            ? printer.script(tree as never, { width })
            : printer.expr(tree as never, { width });
      for (const to of MODES) {
        try {
          expect(stripSpans(createSqlserverGrammar(to)[root].parse(printed))).toStrictEqual(stripSpans(tree));
        } catch (error) {
          failures.push(`${source} → ${printed} under ${to.join(",") || "default"}: ${String(error).split("\n")[0]}`);
        }
      }
    }
  }
  return failures;
};

describe("SQL Server printing, read under the other QUOTED_IDENTIFIER setting", () => {
  // One test per corpus, so no single test runs long on a busy runner (vitest's 5 s default).
  for (const from of MODES) {
    const on = from.length === 0;
    const corpora: [string, Root, () => readonly string[]][] = [
      ["scalars", "expression", () => [...SCALARS, ...(on ? ON_ONLY.scalars : [])]],
      ["conditions", "condition", () => CONDITIONS],
      ["expression statements", "statements", () => [...STATEMENTS, ...(on ? ON_ONLY.statements : [])]],
      ["table statements", "statements", () => [...TABLE_STATEMENTS, ...(on ? TABLES_ON_ONLY : [])]],
      ["queries and views", "statements", () => [...SELECT_STATEMENTS, ...(on ? SELECT_ON_ONLY : [])]],
      ["object statements", "statements", () => [...OBJECT_STATEMENTS, ...(on ? OBJECTS_ON_ONLY : [])]],
      ["SET and USE", "statements", () => [...PROCEDURAL_STATEMENTS, ...(on ? PROCEDURAL_ON_ONLY : [])]],
      // Modules whose bodies hold no `"` (MODULE_ON_ONLY's do: a body means what its source's setting says).
      ["modules", "statements", () => MODULE_STATEMENTS],
      ["DML", "statements", () => [...DML_STATEMENTS, ...(on ? DML_ON_ONLY : [])]],
      [
        "scripts",
        "script",
        () =>
          SCRIPT_CASES.filter((text) => {
            try {
              createSqlserverGrammar(from).script.parse(text);
              return true;
            } catch {
              return false;
            }
          }),
      ],
    ];
    for (const [name, root, sources] of corpora) {
      it(`reads every round-trip source of ${on ? "the default mode" : "QUOTED_IDENTIFIER OFF"} the same in both: ${name}`, () => {
        expect(crossFailures(root, sources(), from)).toEqual([]);
      });
    }
  }

  it("reads generated trees the same in both", () => {
    for (const [root, arbitrary] of [
      ["expression", expression()],
      ["condition", condition()],
      ["statements", table()],
    ] as const) {
      fc.assert(
        fc.property(arbitrary, (text) => {
          const failures = crossFailures(root, [text], []);
          if (failures.length > 0) throw new Error(failures.join("\n"));
        }),
        run(100),
      );
    }
  });

  it('reads `"…"` as a string under OFF, so the printer never writes it', () => {
    expect(createSqlserverGrammar(["QUOTED_IDENTIFIER_OFF"]).expression.parse('"a"')).toMatchObject({ kind: "string" });
    expect(printer.expr(createSqlserverGrammar().expression.parse('"a b"'))).toBe("[a b]");
  });
});
