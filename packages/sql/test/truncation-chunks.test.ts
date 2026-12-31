import { describe, expect, it } from "vitest";
import { type Cut, chunked, cutsOf, paritySources } from "./truncation";

// The truncation sweeps (`truncation.<dialect>*.test.ts`) group their cuts into
// tests by estimated cost. Regrouping must not change what they cover: every
// source of each part, cut at the offsets the 250-source chunks took.

/** The cuts as the sweeps took them before: 250 sources a test, the offset moving with the source's index in its part. */
const before = (sources: readonly string[], stride: number): string[] => {
  const texts: string[] = [];
  for (let from = 0; from < sources.length; from += 250) {
    sources.slice(from, from + 250).forEach((source, index) => {
      for (let end = 1 + ((from + index) % stride); end < source.length; end += stride)
        texts.push(source.slice(0, end));
    });
  }
  return texts;
};

const SWEEPS = [
  { goldens: ["./parity.ast.golden.json", "./parity.diagnostics.golden.json"], stride: 4, parts: 1 },
  {
    goldens: [
      "./parity.mysql.ast.golden.json",
      "./parity.mysql.diagnostics.golden.json",
      "./parity.mysql.script.golden.json",
    ],
    stride: 10,
    parts: 2,
  },
  { goldens: ["./parity.sqlite.ast.golden.json", "./parity.sqlite.diagnostics.golden.json"], stride: 8, parts: 2 },
  {
    goldens: ["./parity.sqlserver.ast.golden.json", "./parity.sqlserver.diagnostics.golden.json"],
    stride: 12,
    parts: 3,
  },
];

describe("truncation chunks", () => {
  for (const { goldens, stride, parts } of SWEEPS) {
    const sources = paritySources(...goldens);
    for (let index = 0; index < parts; index++) {
      it(`${goldens[0]} part ${index + 1} of ${parts}: the same cuts as before, each once, in order`, () => {
        const mine = sources.filter((_, i) => i % parts === index);
        const cuts = cutsOf(mine, stride);
        const chunks = chunked(cuts, 250_000);
        expect(chunks.flat()).toEqual(cuts);
        expect(cuts.map(({ source, end }) => mine[source]!.slice(0, end))).toEqual(before(mine, stride));
      });
    }
  }

  it("keeps each chunk within its budget, a costlier cut alone", () => {
    const cuts: Cut[] = [10, 10, 10, 50, 10, 200, 10].map((end, source) => ({ source, end }));
    const costs = chunked(cuts, 100).map((chunk) => chunk.map(({ end }) => end));
    // Each cut costs its length plus 30.
    expect(costs).toEqual([[10, 10], [10], [50], [10], [200], [10]]);
  });
});
