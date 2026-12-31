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
  ["corpus mutants", allMutants().map(({ id, text }) => ({ name: id, tree: () => treeOf(text) }))],
];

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
