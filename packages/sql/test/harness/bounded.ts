import { createContext, Script } from "node:vm";
import { ParseError } from "@parser-kit/core";

// Calls that must return (or throw) within a time bound, for the hang tests.
// A vitest timeout can't stop a synchronous loop: the test never yields, so the
// timer never fires and the run hangs (or the worker runs out of memory). A
// `vm` script's `timeout` is enforced by a watchdog thread that interrupts
// whatever JavaScript is running, host functions included, so a call that
// loops fails here as an ordinary error, in about the bound, with the input
// that caused it.

const context = createContext({ call: (): unknown => undefined });
const script = new Script("call()");

export interface Bounded {
  /** How the call ended: it returned, or threw this error (a `ParseError`, say). */
  readonly threw?: unknown;
  readonly result?: unknown;
  readonly ms: number;
}

/** Runs `fn`, failing with a clear message if it runs past `ms` milliseconds. */
export const bounded = (label: string, fn: () => unknown, ms = 2000): Bounded => {
  context.call = () => {
    try {
      return { result: fn() };
    } catch (threw) {
      return { threw };
    }
  };
  const started = performance.now();
  try {
    const outcome = script.runInContext(context, { timeout: ms }) as { result?: unknown; threw?: unknown };
    return { ...outcome, ms: performance.now() - started };
  } catch (error) {
    if ((error as { code?: string }).code === "ERR_SCRIPT_EXECUTION_TIMEOUT") {
      throw new Error(`${label} did not return within ${ms} ms`);
    }
    throw error;
  }
};

/** The four parsing entry points every dialect has. */
export interface Recovering {
  parse(text: string): unknown;
  parseScript(text: string): unknown;
  diagnose(text: string): { errors: readonly unknown[] };
  diagnoseScript(text: string): { errors: readonly unknown[] };
}

export const ENTRY_POINTS = ["parse", "parseScript", "diagnose", "diagnoseScript"] as const;

/** One input for `checkEachReturns`: its text, and where it came from, for the failure message. */
export interface Case {
  readonly text: string;
  readonly from: string;
}

/**
 * Runs each case's text through `entries` of `dialect`. Each call must return, or throw a
 * `ParseError`, within `ms`, and a diagnosis may hold at most one error per character (plus one at
 * the end): recovery that records errors without reading input grows that list without bound.
 *
 * The calls run under one `vm` watchdog per batch, not one per call: starting a watchdog thread
 * costs more than most calls (about two thirds of the truncation sweeps' time), and far more on a
 * loaded machine. A batch starts calls only during its first `slice` ms, and its watchdog fires
 * `ms + slice` ms after the batch began, so every call has at least `ms` to run. A call that loops
 * is interrupted within `ms + slice` ms and fails, naming its input and `from`; a call that returns
 * after more than `ms` fails too, so each call is held to `ms` as a watchdog of its own would hold it.
 */
export const checkEachReturns = (
  name: string,
  dialect: Recovering,
  cases: readonly Case[],
  entries: readonly (typeof ENTRY_POINTS)[number][] = ENTRY_POINTS,
  ms = 2000,
  slice = 250,
): void => {
  const labelOf = (entry: string, { text, from }: Case) => `${name}.${entry}(${JSON.stringify(text)}) (${from})`;
  // The calls in order, each case's entries in turn; `next` is the first one not yet run.
  const calls = cases.length * entries.length;
  let next = 0;
  let running = "";
  while (next < calls) {
    context.call = () => {
      const began = performance.now();
      do {
        const input = cases[Math.floor(next / entries.length)]!;
        const entry = entries[next % entries.length]!;
        running = labelOf(entry, input);
        const started = performance.now();
        let outcome: Outcome;
        try {
          outcome = { result: dialect[entry](input.text) };
        } catch (threw) {
          outcome = { threw };
        }
        const took = performance.now() - started;
        if (took > ms) throw new Error(`${running} returned after ${Math.round(took)} ms, past its ${ms} ms bound`);
        verify(running, entry, input.text, outcome);
        next++;
      } while (next < calls && performance.now() - began < slice);
    };
    try {
      script.runInContext(context, { timeout: ms + slice });
    } catch (error) {
      if ((error as { code?: string }).code === "ERR_SCRIPT_EXECUTION_TIMEOUT") {
        throw new Error(`${running} did not return within ${ms} ms`);
      }
      throw error;
    }
  }
};

type Outcome = Pick<Bounded, "threw" | "result">;

/** What `checkEachReturns` asks of one call's outcome. */
const verify = (label: string, entry: (typeof ENTRY_POINTS)[number], text: string, { threw, result }: Outcome) => {
  if (threw !== undefined) {
    if (!(threw instanceof ParseError)) throw new Error(`${label} threw ${String(threw)}`);
    if (entry.startsWith("diagnose")) throw new Error(`${label} threw ${String(threw)} instead of recovering`);
    return;
  }
  if (entry.startsWith("diagnose")) {
    const { errors } = result as { errors: readonly unknown[] };
    if (errors.length > text.length + 1) throw new Error(`${label} reported ${errors.length} errors`);
  }
};
