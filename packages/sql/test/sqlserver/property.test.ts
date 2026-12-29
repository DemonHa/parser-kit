// R1 for SQL Server expressions and conditions (arbitraries.ts) and for table
// statements (table-arbitraries.ts) and queries and views (query-arbitraries.ts),
// whole statements, so R2 too: generated
// text parses, prints back to the same tree and prints the same again, at
// every width, under both QUOTED_IDENTIFIER settings. Seeded and capped as the
// PostgreSQL property tests are (harness/property.ts). R3: `format` over
// generated scripts (each arbitrary's text as a batch, expressions and
// conditions in a SELECT, GO lines with and without counts, comments on lines
// of their own and after statements, and a SET QUOTED_IDENTIFIER of the
// mode's own setting) keeps the script and every comment and is idempotent, at
// every layout; R1 and R2 hold for the generated scripts too.

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { formatInvariants } from "../harness/format";
import { roundTrips, run, TIMEOUT } from "../harness/property";
import { WIDTHS } from "../harness/round-trip";
import {
  MODE_SETS,
  type ModeSetName,
  sqlserverConditions,
  sqlserverExpressions,
  sqlserverScripts,
  sqlserverStatements,
} from "../sqlserver-adapter";
import { condition, expression } from "./arbitraries";
import { dml } from "./dml-arbitraries";
import { moduleStatement, proceduralStatement } from "./module-arbitraries";
import { query } from "./query-arbitraries";
import { table } from "./table-arbitraries";

const OPTION_SETS = WIDTHS.map((width) => ({ width }));
const LAYOUTS = [{}, { width: 60 }, { width: 1, indent: "\t" }] as const;

/**
 * A script of generated batches for one mode set: a batch holds one generated
 * table statement, query or view (a view stands alone in its batch), or a few
 * SELECTs of generated expressions and conditions, procedural statements (T6b)
 * and a SET QUOTED_IDENTIFIER of the mode's own setting, each ended by `;` (a
 * WITH needs the one before), or a module (T6b) alone.
 */
const script = (set: ModeSetName) => {
  const comment = fc.option(fc.constantFrom("-- c", "/* c */", "/* a\nb */"), { nil: undefined });
  const commented = (text: fc.Arbitrary<string>) =>
    fc
      .tuple(comment, text, comment)
      .map(([before, body, after]) =>
        [before, `${body}${after !== undefined ? ` ${after}` : ""}`].filter((p) => p !== undefined).join("\n"),
      );
  const small = fc.oneof(
    expression().map((e) => `SELECT ${e} AS v;`),
    condition().map((c) => `SELECT CASE WHEN ${c} THEN 1 ELSE 0 END AS v;`),
    fc.constant(`SET QUOTED_IDENTIFIER ${set === "default" ? "ON" : "OFF"};`),
    proceduralStatement().map((p) => `${p};`),
  );
  const batch = fc.oneof(
    commented(fc.oneof(table(), query(), moduleStatement())),
    commented(fc.oneof(table(), query(), dml())),
    fc.array(commented(small), { minLength: 0, maxLength: 3 }).map((pieces) => pieces.join("\n")),
  );
  const go = fc.constantFrom("GO", "GO 2", "go -- end of batch");
  return fc
    .tuple(fc.array(fc.tuple(batch, go), { minLength: 1, maxLength: 4 }), fc.boolean())
    .map(([batches, last]) => batches.map(([b, g]) => `${b}\n${g}`).join("\n") + (last ? "\nSELECT 1" : ""));
};

for (const set of Object.keys(MODE_SETS) as ModeSetName[]) {
  describe(`SQL Server generated text, ${set}`, () => {
    const modes = MODE_SETS[set];
    for (const [what, d, arbitrary] of [
      ["scalars", sqlserverExpressions(modes), expression()],
      ["conditions", sqlserverConditions(modes), condition()],
      ["table statements", sqlserverStatements(modes), table()],
      ["queries and views", sqlserverStatements(modes), query()],
      ["runnable queries", sqlserverStatements(modes), query({ runnable: true })],
      ["modules", sqlserverStatements(modes), moduleStatement()],
      ["procedural statements", sqlserverStatements(modes), proceduralStatement()],
      ["DML statements", sqlserverStatements(modes), dml()],
      ["runnable DML statements", sqlserverStatements(modes), dml({ runnable: true })],
    ] as const) {
      it(
        `R3: ${what} keep their trees and comments through format, at every layout`,
        () => {
          const scripts = sqlserverScripts(modes);
          const wrap = (text: string) =>
            what === "scalars"
              ? `SELECT ${text} AS v -- c`
              : what === "conditions"
                ? `/* c */ SELECT CASE WHEN ${text} THEN 1 ELSE 0 END AS v`
                : `-- c\n${text} /* c */\nGO`;
          fc.assert(
            fc.property(arbitrary, (text) => {
              const failures = LAYOUTS.flatMap((layout) => formatInvariants(scripts, [wrap(text)], layout));
              if (failures.length > 0) throw new Error(failures.join("\n"));
            }),
            run(50),
          );
        },
        TIMEOUT,
      );
      it(
        `R1: ${what} print back to the same tree`,
        () => {
          fc.assert(
            fc.property(arbitrary, (text) => {
              const failures = roundTrips(d, text, OPTION_SETS);
              if (failures.length > 0) throw new Error(failures.join("\n"));
            }),
            run(150),
          );
        },
        TIMEOUT,
      );
    }

    it(
      "R1, R2 and R3: generated scripts print back to the same batches, and keep their comments through format",
      () => {
        const scripts = sqlserverScripts(modes);
        fc.assert(
          fc.property(script(set), (text) => {
            const failures = [
              ...roundTrips(scripts, text, OPTION_SETS),
              ...LAYOUTS.flatMap((layout) => formatInvariants(scripts, [text], layout)),
            ];
            if (failures.length > 0) throw new Error(failures.join("\n"));
          }),
          run(60),
        );
      },
      TIMEOUT,
    );
  });
}

describe("the evaluable generator's windows", () => {
  it("are ones the servers can run: ordered by a column, a frame only where the function takes one", () => {
    const bad: string[] = [];
    for (const text of fc.sample(expression({ evaluable: true }), { numRuns: 400, seed: 1 })) {
      // A constant ORDER BY item is error 5308/5309 at run time; ROW_NUMBER with a frame is 10752.
      for (const m of text.matchAll(/ORDER BY ([^ )]+)/g)) if (!/^[abc]$/.test(m[1]!)) bad.push(text);
      if (/ROW_NUMBER\(\) OVER \([^)]*ROWS/.test(text)) bad.push(text);
    }
    expect(bad).toEqual([]);
  });
});
