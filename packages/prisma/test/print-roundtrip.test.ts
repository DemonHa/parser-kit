import { describe, expect, it } from "vitest";
import type { PrismaDocument } from "../src/index";
import { prismaSchema } from "../src/index";
import { stringify } from "../src/print/index";
import { COVERED } from "./covered";
import { MALFORMED } from "./malformed";
import { allMutants } from "./oracle/mutants";
import { OPTIONS, reasonOf, roundTrip } from "./print-helpers";

// The printer's guarantee: every tree the parser gives (parsed, or recovered by `diagnose`) prints to
// text that parses back to the same tree, spans aside, and prints to the same text again, under every
// option.

interface Case {
  name: string;
  tree: () => PrismaDocument;
}

/** A parsed tree, or the one `diagnose` recovers when the text doesn't parse. */
const treeOf = (text: string): PrismaDocument => {
  try {
    return prismaSchema.parse(text);
  } catch {
    return prismaSchema.diagnose(text).ast;
  }
};

const SETS: [string, Case[]][] = [
  ["covered documents", COVERED.map(({ name, text }) => ({ name, tree: () => treeOf(text) }))],
  [
    "recovered malformed trees",
    MALFORMED.map(({ name, text }) => ({ name, tree: () => prismaSchema.diagnose(text).ast })),
  ],
];

// The mutants come in sets of 10 from one source document, so no test nears vitest's 5 s limit on a
// busy runner: ~2,400 mutants in one test ran past it on CI, and a large document's 50 take ~0.3 s locally.
const CHUNK = 10;
const bySource = new Map<string, Case[]>();
for (const { id, source, text } of allMutants()) {
  const cases = bySource.get(source) ?? [];
  cases.push({ name: id, tree: () => treeOf(text) });
  bySource.set(source, cases);
}
for (const [source, cases] of bySource)
  for (let at = 0; at < cases.length; at += CHUNK)
    SETS.push([`mutants ${at}-${at + CHUNK - 1} of ${source}`, cases.slice(at, at + CHUNK)]);

describe.each(SETS)("%s", (_set, cases) => {
  it.each(OPTIONS.map((options) => [JSON.stringify(options), options] as const))(
    "round-trip under %s",
    (_label, options) => {
      const problems: string[] = [];
      for (const { name, tree } of cases) {
        const t = tree();
        const reason = reasonOf(() => stringify(t, options));
        if (reason !== null) {
          problems.push(`${name}: throws ${reason}`);
          continue;
        }
        const problem = roundTrip(t, options);
        if (problem !== null) problems.push(`${name}: ${problem}`);
      }
      expect(problems).toEqual([]);
    },
  );
});
