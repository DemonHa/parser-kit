// R1 for SQL Server expressions and conditions: generated text
// (arbitraries.ts) parses, prints back to the same tree and prints the same
// again, at every width, under both QUOTED_IDENTIFIER settings. Seeded and
// capped as the PostgreSQL property tests are (harness/property.ts).

import fc from "fast-check";
import { describe, it } from "vitest";
import { roundTrips, run, TIMEOUT } from "../harness/property";
import { WIDTHS } from "../harness/round-trip";
import { MODE_SETS, type ModeSetName, sqlserverConditions, sqlserverExpressions } from "../sqlserver-adapter";
import { condition, expression } from "./arbitraries";

const OPTION_SETS = WIDTHS.map((width) => ({ width }));

for (const set of Object.keys(MODE_SETS) as ModeSetName[]) {
  describe(`SQL Server expressions and conditions, generated, ${set}`, () => {
    const modes = MODE_SETS[set];
    for (const [what, d, arbitrary] of [
      ["scalars", sqlserverExpressions(modes), expression()],
      ["conditions", sqlserverConditions(modes), condition()],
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
