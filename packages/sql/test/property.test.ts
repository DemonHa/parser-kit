import fc from "fast-check";
import { describe, it } from "vitest";
import { expression, type Piece, script, statement } from "./arbitraries";
import { LAYOUTS } from "./format-cases";
import { formatInvariants } from "./harness/format";
import { roundTrips as roundTripsOf, run, TIMEOUT } from "./harness/property";
import { pg } from "./postgres-adapter";
import { STRINGIFY_OPTIONS } from "./stringify-options";

// Property-based round trips for the printer and the formatter, over random SQL
// from `arbitraries.ts` (which builds text that parses; see its header):
//
//   R1  for `SELECT <expression>`, at every option set `stringify.test.ts` uses,
//       `parse(stringify(tree))` is the same tree, and printing what was printed
//       gives the same text;
//   R2  the same for whole statements (queries, INSERT, UPDATE, DELETE);
//   R3  for scripts with comments, `format`'s guarantees at its layouts: the
//       same script back, idempotent, every comment kept word for word.
//
// Runs are seeded and capped so each test stays well under vitest's 5 s on
// CI's slowest runner. To explore further, set PROPERTY_RUNS (and optionally
// PROPERTY_SEED); a run with PROPERTY_RUNS set has no timeout:
//
//   PROPERTY_RUNS=20000 pnpm test -- packages/sql/test/property.test.ts
//
// A failure prints the shrunk SQL and fast-check's seed and path to replay it.
// Text the parser rejects fails first, with "doesn't parse": triage it against
// the grammar before changing the generator (see `arbitraries.ts`).

// The run settings and the R1/R2 check are `harness/property.ts`'s, the R3
// check `harness/format.ts`'s; each returns failure lines, thrown here so
// fast-check shrinks on them.
const fail = (failures: string[]): void => {
  if (failures.length > 0) throw new Error(failures.join("\n"));
};
const roundTrips = (sql: string): void => fail(roundTripsOf(pg, sql, STRINGIFY_OPTIONS));

describe("property round trips", () => {
  it(
    "R1: expressions print back to the same tree at every option set",
    () => {
      fc.assert(
        fc.property(
          expression.map((e: Piece) => `select ${e.t}`),
          roundTrips,
        ),
        run(400),
      );
    },
    TIMEOUT,
  );

  it(
    "R2: statements print back to the same tree at every option set",
    () => {
      fc.assert(fc.property(statement, roundTrips), run(100));
    },
    TIMEOUT,
  );

  it(
    "R3: format keeps the script and every comment, and is idempotent, at every layout",
    () => {
      fc.assert(
        fc.property(script, (text) => {
          try {
            pg.parseScript(text);
          } catch (error) {
            throw new Error(`generated script doesn't parse (${String(error)}): ${text}`);
          }
          for (const options of LAYOUTS) fail(formatInvariants(pg, [text], options));
        }),
        run(25),
      );
    },
    TIMEOUT,
  );
});
