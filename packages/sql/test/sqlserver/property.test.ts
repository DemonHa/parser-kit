// R1 for SQL Server expressions and conditions (arbitraries.ts) and for table
// statements (table-arbitraries.ts, whole statements, so R2 too): generated
// text parses, prints back to the same tree and prints the same again, at
// every width, under both QUOTED_IDENTIFIER settings. Seeded and capped as the
// PostgreSQL property tests are (harness/property.ts). R3 (`format` over
// scripts with comments) waits for `format`, which comes with scripts (T6).

import fc from "fast-check";
import { describe, it } from "vitest";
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
import { table } from "./table-arbitraries";

const OPTION_SETS = WIDTHS.map((width) => ({ width }));

for (const set of Object.keys(MODE_SETS) as ModeSetName[]) {
  describe(`SQL Server generated text, ${set}`, () => {
    const modes = MODE_SETS[set];
    for (const [what, d, arbitrary] of [
      ["scalars", sqlserverExpressions(modes), expression()],
      ["conditions", sqlserverConditions(modes), condition()],
      ["table statements", sqlserverStatements(modes), table()],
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
