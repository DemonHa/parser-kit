import { readFileSync } from "node:fs";
import { describe, it } from "vitest";
import { checkEachReturns, type Recovering } from "./harness/bounded";

// Every statement of a dialect's parity corpus (the sources its
// `parity.<dialect>.*.golden.json` files pin), cut short, through `diagnose`
// and `diagnoseScript`: each call must return within a time bound (see
// `harness/bounded.ts`). Cutting a valid statement leaves every construct it
// holds open at some point: a string, a quoted name, a comment, a body.
//
// Every byte of every source is too slow for one test file, so each source is
// cut at every `stride`th byte, starting at an offset that moves with the
// source's index: over the corpus, every cut position modulo the stride is
// taken. A dialect whose sweep would run long is split across several
// `truncation.<dialect>*.test.ts` files by `part` (see `CONTRIBUTING.md`).
//
// Within a file the cuts are grouped into tests by their estimated cost, not by
// source count: a cut costs about its length plus a fixed overhead per call, so
// a test per 250 sources put three 5 KB SQL Server sources (about 1 s each)
// in one test, which ran past vitest's 5 s timeout on a loaded machine. A long
// source's cuts may span tests. The calls run under `checkEachReturns`, which
// bounds each call without a watchdog thread per call.

/** The sources a dialect's parity goldens pin, in file order, without repeats. */
export const paritySources = (...goldens: string[]): string[] => {
  const sources = goldens.flatMap((golden) =>
    (JSON.parse(readFileSync(new URL(golden, import.meta.url), "utf8")) as { source: string }[]).map(
      (row) => row.source,
    ),
  );
  return [...new Set(sources)];
};

/** One cut: the source's position among those swept (from 0), and the prefix's length. */
export interface Cut {
  readonly source: number;
  readonly end: number;
}

/** Each source's cuts: the prefixes of every `stride`th length, the offset moving with the source. */
export const cutsOf = (sources: readonly string[], stride: number): Cut[] =>
  sources.flatMap((text, source) => {
    const cuts: Cut[] = [];
    for (let end = 1 + (source % stride); end < text.length; end += stride) cuts.push({ source, end });
    return cuts;
  });

/**
 * A cut's estimated cost, in bytes: the prefix's length plus a fixed overhead for its two calls.
 * Measured (a least-squares fit over every dialect's cuts, warm, on a 4-CPU machine): the two calls
 * take 0.9 to 1.5 µs a byte plus 20 to 45 µs, about 20 to 35 bytes' worth.
 */
const costOf = ({ end }: Cut): number => end + CALL_COST;
const CALL_COST = 30;

/** The cuts in order, in runs of at most `budget` estimated cost each (a costlier cut alone). */
export const chunked = (cuts: readonly Cut[], budget: number): Cut[][] => {
  const chunks: Cut[][] = [];
  let chunk: Cut[] = [];
  let cost = 0;
  for (const cut of cuts) {
    if (chunk.length > 0 && cost + costOf(cut) > budget) {
      chunks.push(chunk);
      chunk = [];
      cost = 0;
    }
    chunk.push(cut);
    cost += costOf(cut);
  }
  if (chunk.length > 0) chunks.push(chunk);
  return chunks;
};

/**
 * Each test's budget, in estimated bytes: under 0.4 s warm at MySQL's 1.5 µs a byte, the costliest,
 * so a test keeps a wide margin under vitest's 5 s timeout on a loaded machine.
 */
const BUDGET = 250_000;

export const describeTruncation = (
  name: string,
  dialect: Recovering,
  sources: readonly string[],
  { stride, part = [0, 1] }: { stride: number; part?: readonly [number, number] },
): void => {
  const [index, parts] = part;
  const mine = sources.filter((_, i) => i % parts === index);
  const cuts = cutsOf(mine, stride);
  describe(`${name}: every parity source, truncated, returns from diagnose and diagnoseScript`, () => {
    let done = 0;
    for (const chunk of chunked(cuts, BUDGET)) {
      const first = chunk[0]!;
      const last = chunk[chunk.length - 1]!;
      const from =
        first.source === last.source
          ? `source ${first.source + 1}`
          : `sources ${first.source + 1} to ${last.source + 1}`;
      it(`cuts ${done + 1} to ${done + chunk.length} of ${cuts.length} (${from} of ${mine.length}), every ${stride}th byte`, () => {
        const cases = chunk.map(({ source, end }) => ({
          text: mine[source]!.slice(0, end),
          from: `parity source ${source * parts + index + 1} of ${sources.length}, cut at byte ${end}`,
        }));
        checkEachReturns(name, dialect, cases, ["diagnose", "diagnoseScript"]);
      });
      done += chunk.length;
    }
  });
};
