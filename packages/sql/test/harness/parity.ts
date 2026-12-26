import type { ParseError } from "@parser-kit/core";
import type { AnyDialect } from "./dialect";

// The byte-exact parity runners: the full AST of every valid source, spans
// included, and the errors `diagnose` collects for every malformed one,
// serialised for a golden. The test file asserts `failures` is empty BEFORE it
// snapshots `text`, so under `-u` an error string never gets written into a
// golden as if it were the expected output.

// Record a throw rather than propagating it, so one bad case doesn't abort the
// run and hide every case after it.
export const capture = <T>(run: () => T): T | { thrown: string } => {
  try {
    return run();
  } catch (error) {
    return { thrown: String(error) };
  }
};

export const threw = (value: unknown): value is { thrown: string } =>
  typeof value === "object" && value !== null && "thrown" in value;

export const serialise = (entries: unknown[]) => `${JSON.stringify(entries, null, 2)}\n`;

// `message` already carries the start position; `end` is not in it and would
// otherwise be unpinned.
export const describeError = (error: ParseError) => ({ message: error.message, end: error.end });

/**
 * Every valid source's AST, spans included. `failures` lists the sources that
 * threw: without that check a source with a typo would degrade to a pinned
 * error string, and the constructs it was added to cover go unpinned.
 */
export const parityAst = (d: AnyDialect, sources: readonly string[]): { failures: string[]; text: string } => {
  const entries = sources.map((source) => ({ source, ast: capture(() => d.parse(source)) }));
  return {
    failures: entries.filter((entry) => threw(entry.ast)).map((entry) => entry.source),
    text: serialise(entries),
  };
};

/**
 * Every malformed source's recovered AST and collected errors. `failures`
 * lists the sources `diagnose` threw on instead of collecting: recovery is the
 * point of these inputs, and a golden diff alone would not say so loudly.
 */
export const parityDiagnostics = (d: AnyDialect, sources: readonly string[]): { failures: string[]; text: string } => {
  const entries = sources.map((source) => ({
    source,
    ...capture(() => {
      const { ast, errors } = d.diagnose(source);
      return { errors: errors.map(describeError), ast };
    }),
  }));
  return { failures: entries.filter(threw).map((entry) => entry.source), text: serialise(entries) };
};
