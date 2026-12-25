import { stripSpans } from "@parser-kit/core";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { postgres } from "../src/postgres/index";
import { expression, type Piece, script, statement } from "./arbitraries";
import { LAYOUTS, problem } from "./format-cases";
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

/** An integer environment variable, at least `min`, or undefined when unset. */
const envInt = (name: string, min: number): number | undefined => {
  const raw = process.env[name];
  if (raw === undefined) return undefined;
  const value = Number(raw);
  if (raw.trim() === "" || !Number.isInteger(value) || value < min)
    throw new Error(`${name} must be an integer ≥ ${min}, not ${JSON.stringify(raw)}`);
  return value;
};
const RUNS = envInt("PROPERTY_RUNS", 1);
const overridden = RUNS !== undefined;
const SEED = envInt("PROPERTY_SEED", Number.MIN_SAFE_INTEGER) ?? 20261225;
const run = (numRuns: number): fc.Parameters<[string]> => ({ seed: SEED, numRuns: RUNS ?? numRuns });
const TIMEOUT = overridden ? 0 : undefined;

/** The statements `sql` parses to; a generator or grammar problem if it doesn't parse. */
const parsed = (sql: string) => {
  try {
    return postgres.parse(sql);
  } catch (error) {
    throw new Error(`generated SQL doesn't parse (${String(error)}): ${sql}`);
  }
};

/** R1/R2: every option set prints SQL that parses back to the same tree, and prints the same again. */
const roundTrips = (sql: string): void => {
  const stmts = parsed(sql);
  const expected = stripSpans(stmts);
  for (const options of STRINGIFY_OPTIONS) {
    const label = `${JSON.stringify({ ...options, width: String(options.width) })} ${sql}`;
    const out = postgres.stringify(stmts, options);
    const again = postgres.parse(out);
    expect(stripSpans(again), `${label}\n  printed: ${out}`).toStrictEqual(expected);
    expect(postgres.stringify(again, options), `${label}\n  printed: ${out}`).toBe(out);
  }
};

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
            postgres.parseScript(text);
          } catch (error) {
            throw new Error(`generated script doesn't parse (${String(error)}): ${text}`);
          }
          for (const options of LAYOUTS) expect(problem(text, options)).toBeUndefined();
        }),
        run(25),
      );
    },
    TIMEOUT,
  );
});
