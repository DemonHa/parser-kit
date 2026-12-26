import { stripSpans } from "@parser-kit/core";
import type fc from "fast-check";
import { expect } from "vitest";
import type { AnyDialect, PrintsWith } from "./dialect";

// The property tests' run settings and the R1/R2 round-trip check, for any
// dialect. Runs are seeded and capped so each test stays well under vitest's
// 5 s on CI's slowest runner. To explore further, set PROPERTY_RUNS (and
// optionally PROPERTY_SEED); a run with PROPERTY_RUNS set has no timeout.

/** An integer environment variable, at least `min`, or undefined when unset. */
export const envInt = (name: string, min: number): number | undefined => {
  const raw = process.env[name];
  if (raw === undefined) return undefined;
  const value = Number(raw);
  if (raw.trim() === "" || !Number.isInteger(value) || value < min)
    throw new Error(`${name} must be an integer ≥ ${min}, not ${JSON.stringify(raw)}`);
  return value;
};
export const RUNS = envInt("PROPERTY_RUNS", 1);
export const SEED = envInt("PROPERTY_SEED", Number.MIN_SAFE_INTEGER) ?? 20261225;
/** fast-check's parameters: the seed, and `numRuns` unless PROPERTY_RUNS overrides it. */
export const run = (numRuns: number): fc.Parameters<[string]> => ({ seed: SEED, numRuns: RUNS ?? numRuns });
/** No timeout when PROPERTY_RUNS is set. */
export const TIMEOUT = RUNS !== undefined ? 0 : undefined;

/** The statements `sql` parses to; a generator or grammar problem if it doesn't parse. */
export const parsedOrThrow = (d: AnyDialect, sql: string): unknown[] => {
  try {
    return d.parse(sql);
  } catch (error) {
    throw new Error(`generated SQL doesn't parse (${String(error)}): ${sql}`);
  }
};

/** R1/R2: at every option set, `sql`'s statements print back to the same tree and print the same again. */
export const roundTrips = <O>(d: PrintsWith<O>, sql: string, optionSets: readonly O[]): string[] => {
  const stmts = parsedOrThrow(d, sql);
  const expected = stripSpans(stmts);
  const failures: string[] = [];
  for (const options of optionSets) {
    const label = `${JSON.stringify({ ...(options as object), width: String((options as { width?: number }).width) })} ${sql}`;
    const out = d.stringify(stmts, options);
    try {
      const again = d.parse(out);
      expect(stripSpans(again)).toStrictEqual(expected);
      const twice = d.stringify(again, options);
      if (twice !== out) failures.push(`${label}\n  printed: ${out}\n  printed again: ${twice}`);
    } catch (error) {
      failures.push(`${label}\n  printed: ${out}\n  ${String(error).split("\n")[0]}`);
    }
  }
  return failures;
};
