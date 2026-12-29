// R1 for SQL Server expressions and conditions (arbitraries.ts) and for table
// statements (table-arbitraries.ts) and queries and views (query-arbitraries.ts),
// whole statements, so R2 too: generated
// text parses, prints back to the same tree and prints the same again, at
// every width, under both QUOTED_IDENTIFIER settings. Seeded and capped as the
// PostgreSQL property tests are (harness/property.ts). R3 (`format` over
// scripts with comments) waits for `format`, which comes with scripts (T6).

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { roundTrips, run, TIMEOUT } from "../harness/property";
import { WIDTHS } from "../harness/round-trip";
import {
  MODE_SETS,
  type ModeSetName,
  sqlserverConditions,
  sqlserverExpressions,
  sqlserverStatements,
} from "../sqlserver-adapter";
import { condition, expression } from "./arbitraries";
import { query } from "./query-arbitraries";
import { table } from "./table-arbitraries";

const OPTION_SETS = WIDTHS.map((width) => ({ width }));

for (const set of Object.keys(MODE_SETS) as ModeSetName[]) {
  describe(`SQL Server generated text, ${set}`, () => {
    const modes = MODE_SETS[set];
    for (const [what, d, arbitrary] of [
      ["scalars", sqlserverExpressions(modes), expression()],
      ["conditions", sqlserverConditions(modes), condition()],
      ["table statements", sqlserverStatements(modes), table()],
      ["queries and views", sqlserverStatements(modes), query()],
      ["runnable queries", sqlserverStatements(modes), query({ runnable: true })],
    ] as const) {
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
