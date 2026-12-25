import { describe, expect, it } from "vitest";
import type { DbmlDocument } from "../src/ast";
import { dbml } from "../src/index";
import { stringify } from "../src/print/index";
import { CORPUS, MALFORMED } from "./corpus";
import { mutants } from "./differential-shared";
import {
  elementRoundTrip,
  itemRoundTrip,
  OPTIONS,
  PRINT_PENDING,
  reasonOf,
  roundTrip,
  usesStub,
} from "./print-helpers";
import { WORKSPACE_CORPUS } from "./workspace-corpus";

// The printer's guarantee: every tree the parser gives (parsed, or recovered
// by `diagnose`) prints to text that parses back to the same tree, spans
// aside, and prints to the same text again, under every option. Elements and
// table items printed alone are checked by reading them back inside a
// document or the body they came from.

interface Case {
  name: string;
  tree: () => DbmlDocument;
}

const parsed = (samples: readonly { name: string; dbml: string }[]): Case[] =>
  samples.map(({ name, dbml: source }) => ({ name, tree: () => dbml.parse(source) }));

const recovered: Case[] = MALFORMED.map(({ name, dbml: source }) => ({
  name,
  tree: () => dbml.diagnose(source).ast,
}));

// Each mutant this package parses is checked as a parsed tree, the rest as
// the tree `diagnose` recovers.
const mutated: Case[] = mutants({ withPartials: true }).map(({ id, source }) => ({
  name: id,
  tree: () => {
    try {
      return dbml.parse(source);
    } catch {
      return dbml.diagnose(source).ast;
    }
  },
}));

const SETS: [string, Case[]][] = [
  ["CORPUS", parsed(CORPUS)],
  ["WORKSPACE_CORPUS", parsed(WORKSPACE_CORPUS)],
  ["recovered MALFORMED trees", recovered],
  ["corpus mutants", mutated],
];

/**
 * Recovered trees the printer can't write, by input name, with the reason.
 * Recovery drops a bad item whole, so none is expected; a new recovery shape
 * that can't print shows up here.
 */
const UNPRINTABLE_RECOVERED: ReadonlyMap<string, string> = new Map();

describe.each(SETS)("%s", (_set, cases) => {
  it("throws not-yet-printable exactly for trees that use a pending kind", () => {
    const wrong: string[] = [];
    for (const { name, tree } of cases) {
      const t = tree();
      const pending = reasonOf(() => stringify(t)) === "not-yet-printable";
      if (pending !== usesStub(t)) wrong.push(name);
    }
    expect(wrong).toEqual([]);
  });

  it.each(OPTIONS.map((options) => [JSON.stringify(options), options] as const))(
    "round-trips under %s",
    (_label, options) => {
      const problems: string[] = [];
      for (const { name, tree } of cases) {
        const t = tree();
        if (usesStub(t)) continue;
        const reason = reasonOf(() => stringify(t, options));
        if (reason !== null) {
          if (!UNPRINTABLE_RECOVERED.has(name)) problems.push(`${name}: throws ${reason}`);
          continue;
        }
        const problem = roundTrip(t, options);
        if (problem !== null) problems.push(`${name}: ${problem}`);
      }
      expect(problems).toEqual([]);
    },
  );

  it.each(OPTIONS.map((options) => [JSON.stringify(options), options] as const))(
    "round-trips each element and table item alone under %s",
    (_label, options) => {
      const problems: string[] = [];
      for (const { name, tree } of cases) {
        const t = tree();
        if (usesStub(t) || UNPRINTABLE_RECOVERED.has(name)) continue;
        for (const element of t.elements) {
          const problem = elementRoundTrip(element, options);
          if (problem !== null) problems.push(`${name} (${element.type}): ${problem}`);
          if (element.type === "table" || element.type === "tablePartial") {
            const body = element.type === "table" ? "Table t" : "TablePartial p";
            for (const item of element.items) {
              const itemProblem = itemRoundTrip(item, body, options);
              if (itemProblem !== null) problems.push(`${name} (${item.type} in ${body}): ${itemProblem}`);
            }
          }
        }
      }
      expect(problems).toEqual([]);
    },
  );
});

it("lists exactly the corpus documents that use a pending kind", () => {
  const pending = [...CORPUS, ...WORKSPACE_CORPUS, ...MALFORMED]
    .filter(({ dbml: source }) => usesStub(dbml.diagnose(source).ast))
    .map(({ name }) => name);
  expect(pending.sort()).toEqual([...PRINT_PENDING].sort());
});

it("names only malformed inputs in UNPRINTABLE_RECOVERED", () => {
  const names = new Set(MALFORMED.map(({ name }) => name));
  expect([...UNPRINTABLE_RECOVERED.keys()].filter((name) => !names.has(name))).toEqual([]);
});
