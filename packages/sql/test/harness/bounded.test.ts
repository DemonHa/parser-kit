import { describe, expect, it } from "vitest";
import { type Case, checkEachReturns, type Recovering } from "./bounded";

// `checkEachReturns` runs the hang tests' calls under one watchdog per batch.
// These stubs check that it still holds each call to its bound as a watchdog of
// its own would: a call that hangs fails fast, naming its input and where it
// came from; a slow call fails; many quick calls pass, however long the batch
// runs.

const MS = 300;
const SLICE = 150;

/** Spins for `ms`: a synchronous loop no vitest timeout can stop. */
const spin = (ms: number): void => {
  const until = performance.now() + ms;
  while (performance.now() < until) {
    // busy
  }
};

/** A dialect whose `diagnose` runs `cost(text)` ms on each text, then returns no errors. */
const stub = (cost: (text: string) => number): Recovering => {
  const diagnose = (text: string) => {
    spin(cost(text));
    return { errors: [] };
  };
  return { parse: diagnose, parseScript: diagnose, diagnose, diagnoseScript: diagnose };
};

const cases = (count: number): Case[] =>
  Array.from({ length: count }, (_, i) => ({ text: `select ${i}`, from: `source ${i + 1}, cut at byte ${i + 7}` }));

/** Runs `checkEachReturns` on `diagnose`, giving back how long it took and what it threw. */
const run = (
  dialect: Recovering,
  inputs: readonly Case[],
  entries: readonly ("diagnose" | "diagnoseScript")[] = ["diagnose"],
): { ms: number; error?: Error } => {
  const started = performance.now();
  try {
    checkEachReturns("stub", dialect, inputs, entries, MS, SLICE);
    return { ms: performance.now() - started };
  } catch (error) {
    return { ms: performance.now() - started, error: error as Error };
  }
};

describe("checkEachReturns", () => {
  it("fails a call that hangs within the bound plus a slice, naming its input and source", () => {
    // "Hangs" for 10 bounds: long past the watchdog, short enough that a broken watchdog fails the test, not the run.
    const { ms, error } = run(
      stub((text) => (text === "select 40" ? 10 * MS : 1)),
      cases(60),
    );
    expect(error?.message).toBe(
      `stub.diagnose("select 40") (source 41, cut at byte 47) did not return within ${MS} ms`,
    );
    expect(ms).toBeLessThan(5 * MS);
  });

  it("fails a call that returns past the bound", () => {
    const { error } = run(
      stub((text) => (text === "select 3" ? MS + SLICE / 2 : 0)),
      cases(5),
    );
    expect(error?.message).toMatch(
      /^stub\.diagnose\("select 3"\) \(source 4, cut at byte 10\) returned after \d+ ms, past its 300 ms bound$/,
    );
  });

  it("passes a call that takes almost the whole bound, wherever it falls in a batch", () => {
    // Each batch starts calls for SLICE ms, so the slow call can start late in one (here at about
    // 140 ms): it still gets its MS.
    const { error } = run(
      stub((text) => (text === "select 4" ? MS - 60 : 35)),
      cases(8),
    );
    expect(error).toBeUndefined();
  });

  it("gives each entry point its own bound, not one per input", () => {
    // Both calls on one input take most of MS each: together past MS + SLICE, each within MS.
    const { error } = run(
      stub(() => MS - 60),
      cases(1),
      ["diagnose", "diagnoseScript"],
    );
    expect(error).toBeUndefined();
  });

  it("passes quick calls that together run far past the bound", () => {
    const { ms, error } = run(
      stub(() => 5),
      cases(220),
    );
    expect(error).toBeUndefined();
    expect(ms).toBeGreaterThan(2 * (MS + SLICE));
  });

  it("fails a diagnosis with more errors than characters", () => {
    const flooding: Recovering = { ...stub(() => 0), diagnose: (text) => ({ errors: [...text, "", ""] }) };
    expect(run(flooding, cases(1)).error?.message).toBe(
      'stub.diagnose("select 0") (source 1, cut at byte 7) reported 10 errors',
    );
  });

  it("fails a diagnosis that throws instead of recovering", () => {
    const throwing: Recovering = {
      ...stub(() => 0),
      diagnose: (text) => {
        if (text === "select 1") throw new TypeError("boom");
        return { errors: [] };
      },
    };
    expect(run(throwing, cases(3)).error?.message).toBe(
      'stub.diagnose("select 1") (source 2, cut at byte 8) threw TypeError: boom',
    );
  });
});
