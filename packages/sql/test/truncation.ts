import { readFileSync } from "node:fs";
import { describe, it } from "vitest";
import { checkReturns, type Recovering } from "./harness/bounded";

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

/** The sources a dialect's parity goldens pin, in file order, without repeats. */
export const paritySources = (...goldens: string[]): string[] => {
  const sources = goldens.flatMap((golden) =>
    (JSON.parse(readFileSync(new URL(golden, import.meta.url), "utf8")) as { source: string }[]).map(
      (row) => row.source,
    ),
  );
  return [...new Set(sources)];
};

/** Each source's cuts: the prefixes of every `stride`th length, the offset moving with the source. */
export const truncations = (sources: readonly string[], stride: number, first = 0): string[] =>
  sources.flatMap((source, index) => {
    const cuts: string[] = [];
    for (let end = 1 + ((first + index) % stride); end < source.length; end += stride) cuts.push(source.slice(0, end));
    return cuts;
  });

export const describeTruncation = (
  name: string,
  dialect: Recovering,
  sources: readonly string[],
  { stride, part = [0, 1] }: { stride: number; part?: readonly [number, number] },
): void => {
  const [index, parts] = part;
  const mine = sources.filter((_, i) => i % parts === index);
  describe(`${name}: every parity source, truncated, returns from diagnose and diagnoseScript`, () => {
    // A test per few hundred sources, each well inside a default test timeout.
    for (let from = 0; from < mine.length; from += CHUNK) {
      const chunk = mine.slice(from, from + CHUNK);
      it(`sources ${from + 1} to ${from + chunk.length} of ${mine.length}, every ${stride}th byte`, () => {
        for (const text of truncations(chunk, stride, from)) {
          checkReturns(name, dialect, text, ["diagnose", "diagnoseScript"]);
        }
      });
    }
  });
};

const CHUNK = 250;
