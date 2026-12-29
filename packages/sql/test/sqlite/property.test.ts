// R1 for SQLite expressions, DDL and session statements, queries, and DML and
// triggers: generated text (arbitraries.ts, table-arbitraries.ts,
// session-arbitraries.ts, query-arbitraries.ts, dml-arbitraries.ts) parses, prints
// back to the same tree and prints the same again, at every width. Seeded and
// capped as the PostgreSQL property tests are (harness/property.ts).

import fc from "fast-check";
import { describe, it } from "vitest";
import { scanScript } from "../../src/sqlite/script";
import { problem } from "../harness/format";
import { roundTrips, run, TIMEOUT } from "../harness/property";
import { WIDTHS } from "../harness/round-trip";
import { sqliteExpressions, sqliteScripts, sqliteStatements } from "../sqlite-adapter";
import { expression } from "./arbitraries";
import { dmlStatement, triggerStatement } from "./dml-arbitraries";
import { query } from "./query-arbitraries";
import { script } from "./script-arbitraries";
import { sessionStatement } from "./session-arbitraries";
import { ddlStatement } from "./table-arbitraries";

const OPTION_SETS = WIDTHS.map((width) => ({ width }));

describe("SQLite expressions, generated", () => {
  const d = sqliteExpressions();
  for (const constants of [false, true]) {
    it(
      `R1: print back to the same tree${constants ? " (the oracle's constants)" : ""}`,
      () => {
        fc.assert(
          fc.property(expression({ constants }), (text) => {
            const failures = roundTrips(d, text, OPTION_SETS);
            if (failures.length > 0) throw new Error(failures.join("\n"));
          }),
          run(200),
        );
      },
      TIMEOUT,
    );
  }
});

describe("SQLite DDL statements, generated", () => {
  const d = sqliteStatements();
  it(
    "R1: print back to the same tree",
    () => {
      fc.assert(
        fc.property(ddlStatement(), (text) => {
          const failures = roundTrips(d, text, OPTION_SETS);
          if (failures.length > 0) throw new Error(failures.join("\n"));
        }),
        run(200),
      );
    },
    TIMEOUT,
  );
});

describe("SQLite session statements, generated", () => {
  const d = sqliteStatements();
  it(
    "R1: print back to the same tree",
    () => {
      fc.assert(
        fc.property(sessionStatement(), (text) => {
          const failures = roundTrips(d, text, OPTION_SETS);
          if (failures.length > 0) throw new Error(failures.join("\n"));
        }),
        run(200),
      );
    },
    TIMEOUT,
  );
});

describe("SQLite queries, generated", () => {
  const d = sqliteStatements();
  // 20,000 local runs found it: a row value in parentheses (`((0, a))`) lost its row flag in arbitraries.ts, so an
  // IN list of one-term items followed it, which the IN-terms check refuses. Replayed by its seed and path.
  it(
    "R1: replays the row-in-parentheses counterexample",
    () => {
      fc.assert(
        fc.property(query(), (text) => {
          const failures = roundTrips(d, text, OPTION_SETS);
          if (failures.length > 0) throw new Error(failures.join("\n"));
        }),
        {
          seed: 20261225,
          path: "14341:0:0:0:0:0:0:0:0:0:0:0:0:0:0:0:0:1:2:2:1:1:2:3:1:2:1:2:2:2:2",
          endOnFailure: true,
        },
      );
    },
    TIMEOUT,
  );
  // Capped at 100: 200 runs took 4.7 s of vitest's 5 s on CI's Node 18 runner (harness/property.ts's rule).
  it(
    "R1: print back to the same tree",
    () => {
      fc.assert(
        fc.property(query(), (text) => {
          const failures = roundTrips(d, text, OPTION_SETS);
          if (failures.length > 0) throw new Error(failures.join("\n"));
        }),
        run(100),
      );
    },
    TIMEOUT,
  );
});

describe("SQLite DML and triggers, generated", () => {
  const d = sqliteStatements();
  // Capped at 100 for DML, whose statements carry generated queries: 200 runs took 4.6 s on CI's Node 18 runner.
  for (const [what, arb, runs] of [
    ["DML", dmlStatement, 100],
    ["triggers", triggerStatement, 200],
  ] as const) {
    it(
      `R1: ${what} print back to the same tree`,
      () => {
        fc.assert(
          fc.property(arb(), (text) => {
            const failures = roundTrips(d, text, OPTION_SETS);
            if (failures.length > 0) throw new Error(failures.join("\n"));
          }),
          run(runs),
        );
      },
      TIMEOUT,
    );
  }
});

describe("SQLite scripts, generated", () => {
  const d = sqliteScripts();
  // Each case parses a script of up to four statements and formats it twice: capped at 50 runs, well under
  // vitest's 5 s on CI's slowest runner (harness/property.ts's rule): 0.7 s on Node 22 locally.
  it(
    "R1: reads every generated item, formats it idempotently keeping every comment, and ends each statement where SQLite does",
    () => {
      fc.assert(
        fc.property(script(), ({ text, items, statements }) => {
          const read = d.parseScript(text);
          if (read.length !== items) throw new Error(`read ${read.length} items, generated ${items}: ${text}`);
          const ends = scanScript(text).ends.length;
          if (ends !== statements) throw new Error(`${ends} statement ends, generated ${statements}: ${text}`);
          for (const options of [{}, { width: 1 }]) {
            const found = problem(d, text, options);
            if (found !== undefined) throw new Error(found);
          }
        }),
        // harness/property.ts's `run` is typed for string arbitraries; its fields (seed, numRuns) fit any.
        run(50) as unknown as fc.Parameters<[{ text: string; items: number; statements: number }]>,
      );
    },
    TIMEOUT,
  );
});
