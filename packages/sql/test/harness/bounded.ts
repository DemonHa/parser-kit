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

/**
 * Runs `text` through `entries` of `dialect`, each within `ms`. Each must return, or throw a
 * `ParseError`, and a diagnosis may hold at most one error per character (plus one at the end):
 * recovery that records errors without reading input grows that list without bound.
 */
export const checkReturns = (
  name: string,
  dialect: Recovering,
  text: string,
  entries: readonly (typeof ENTRY_POINTS)[number][] = ENTRY_POINTS,
  ms = 2000,
): void => {
  for (const entry of entries) {
    const label = `${name}.${entry}(${JSON.stringify(text)})`;
    const { threw, result } = bounded(label, () => dialect[entry](text), ms);
    if (threw !== undefined) {
      if (!(threw instanceof ParseError)) throw new Error(`${label} threw ${String(threw)}`);
      if (entry.startsWith("diagnose")) throw new Error(`${label} threw ${String(threw)} instead of recovering`);
      continue;
    }
    if (entry.startsWith("diagnose")) {
      const { errors } = result as { errors: readonly unknown[] };
      if (errors.length > text.length + 1) throw new Error(`${label} reported ${errors.length} errors`);
    }
  }
};
