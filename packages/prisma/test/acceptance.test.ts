// The acceptance differential (the plan's §3.3.1): on every document the grammar covers so far and on
// those documents' mutants, `prismaSchema.diagnose` reports a syntax error exactly when the Prisma
// engines do, and its first error is on the engines' first syntax-error line.
//
// - An engine's verdict is "syntax" when any of its errors classifies `syntax` (oracle/classes.ts).
// - When the two engines agree, so must we. When they disagree, it is a pinned version difference:
//   the parser accepts the union of what they accept. One disagreement isn't a version's: Prisma 7
//   never sees a datasource's `url`, `directUrl` or `shadowDatabaseUrl` line, which the harness blanks
//   for it (oracle/normalise.ts), so a syntax error that only 6 reports on such a line is 6's verdict
//   for both ("hidden from 7").
// - Intended differences (DIFFERENCES) are allowlisted with a reason, and listed in the README's
//   "Differences from Prisma".
//
// The covered documents are asked live; the mutants' engine answers come from verdicts.golden.json
// (only `pnpm oracle:prisma --update` rewrites it). `covered.ts` says which documents are covered.

import type { ParseError } from "@parser-kit/core";
import { describe, expect, it } from "vitest";
import { prismaSchema } from "../src/index";
import { COVERED } from "./covered";
import { classify } from "./oracle/classes";
import { ask, ENGINE_VERSIONS, type EngineVersion, loadEngines } from "./oracle/engines";
import { allMutants } from "./oracle/mutants";
import { normalise } from "./oracle/normalise";
import { type GoldenError, readGolden } from "./oracle/verdicts";

/**
 * An intended difference: we report `ours` first where the engines accept or, with `orLater`, where
 * they report their first syntax error on a later line (see the README's list).
 */
interface Difference {
  id: string;
  reason: string;
  ours: (error: ParseError) => boolean;
  orLater?: true;
}

export const DIFFERENCES: readonly Difference[] = [
  {
    id: "D-1",
    reason:
      "Text after a block's `{` on its line (other than one comment): the engine drops it silently, a field or property included; we report it (Q5).",
    ours: (error) => error.msg.startsWith(`Expected a new line after "{" but found`),
  },
  {
    id: "D-2",
    reason:
      "A block comment that starts on a `{` line and runs onto the next: the engine drops the `{` line only up to its first line break, inside the comment, and reads the comment's later lines as schema lines, so it accepts one whose rest happens to read as valid, and rejects one at the first line of its rest that isn't; we report the comment, at its first line break.",
    ours: (error) => error.msg === `Expected the comment after "{" to end on its line`,
    orLater: true,
  },
];

type EngineAnswer = Record<EngineVersion, GoldenError[]>;

/** The smallest line of an engine's syntax errors, or null when it has none. */
const syntaxLine = (errors: GoldenError[]): number | null => {
  const lines = errors.filter(([, message]) => classify(message).class === "syntax").map(([line]) => line);
  return lines.length === 0 ? null : Math.min(...lines);
};

/** The 1-based lines normalisation blanks for Prisma 7 (none for a mutant sent as it is). */
const hiddenFrom7 = (text: string, normalised: boolean): Set<number> => {
  const hidden = new Set<number>();
  if (!normalised) return hidden;
  const original = text.split(/\r?\n/);
  const blanked = normalise(text, "7").text.split(/\r?\n/);
  original.forEach((line, i) => {
    if (line !== blanked[i]) hidden.add(i + 1);
  });
  return hidden;
};

type Outcome =
  | { kind: "agreed" }
  | { kind: "hidden-from-7" }
  | { kind: "difference"; id: string }
  | { kind: "version-difference" }
  | { kind: "mismatch"; detail: string };

const compare = (text: string, answer: EngineAnswer, normalised = true): Outcome => {
  const { errors } = prismaSchema.diagnose(text);
  const first = errors[0];
  const lines = ENGINE_VERSIONS.map((version) => syntaxLine(answer[version]));

  // What we are held to: the line of the engines' first syntax error (null: they accept), and what an
  // agreement is counted as.
  let reference: { line: number | null; label: "agreed" | "hidden-from-7" | "version-difference" };
  const hidden = hiddenFrom7(text, normalised);
  if (
    lines[0] !== null &&
    lines[1] === null &&
    answer["6"].every(([line, message]) => classify(message).class !== "syntax" || hidden.has(line))
  ) {
    // Every syntax error 6 reports is on a line 7 never saw: 6's verdict stands for both.
    reference = { line: lines[0] ?? null, label: "hidden-from-7" };
  } else if ((lines[0] === null) !== (lines[1] === null)) {
    // The engines disagree: we accept the union.
    reference = { line: null, label: "version-difference" };
  } else {
    const rejecting = lines.filter((line): line is number => line !== null);
    reference = { line: rejecting.length === 0 ? null : Math.min(...rejecting), label: "agreed" };
  }

  const { line, label } = reference;
  if (line === null) {
    if (first === undefined) return { kind: label };
    const difference = DIFFERENCES.find((d) => d.ours(first));
    if (difference !== undefined) return { kind: "difference", id: difference.id };
    return { kind: "mismatch", detail: `the reference accepts (${label}); we report ${first.message}` };
  }
  if (first === undefined)
    return { kind: "mismatch", detail: `the engines reject at line ${line} (${label}); we accept` };
  if (first.start.row === line) return { kind: label };
  if (first.start.row < line) {
    const difference = DIFFERENCES.find((d) => d.orLater === true && d.ours(first));
    if (difference !== undefined) return { kind: "difference", id: difference.id };
  }
  return {
    kind: "mismatch",
    detail: `the engines' first syntax error is on line ${line} (${label}); ours: ${first.message}`,
  };
};

const loaded = loadEngines();
const skipped = loaded.ok ? "" : ` (skipped: ${loaded.reason})`;

const covered = COVERED;
const mutants = allMutants();

const tally = (outcomes: Outcome[]) => {
  const counts: Record<string, number> = {};
  for (const outcome of outcomes) {
    const key = outcome.kind === "difference" ? outcome.id : outcome.kind;
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
};

describe("the allowlist", () => {
  it.each([
    ['generator g { provider = "x"\n}\n', "D-1"],
    ['generator g { /* a\n  provider = "x" // */\n}\n', "D-2"],
    ['generator g { /* c\n// */\n  provider = "x"\n}\n', "D-2"],
  ])("matches %j, which both engines accept, as %s", (text, id) => {
    expect(compare(text, { "6": [], "7": [] })).toEqual({ kind: "difference", id });
  });

  it.each([
    ['generator g { /* a\n  provider = "x"\n  */\n}\n', 3],
    ["generator g { /* a\n// x\n  bad bad\n*/\n}\n", 3],
    ['generator g { /* a\n\n\n  provider = "x" // */\n  bad bad\n}\n', 5],
  ])("matches %j as D-2 when the engines reject it later, on line %i", (text, line) => {
    const bad: GoldenError = [line, "Error validating: This line is not a valid definition within a generator."];
    expect(compare(text, { "6": [bad], "7": [bad] })).toEqual({ kind: "difference", id: "D-2" });
  });

  it("matches D-2 where only Prisma 6 rejects (an object, which 7 reads): the union accepts", () => {
    const text = 'generator g { /* a\n  provider = "x"\n  x = { a: 1 } // */\n}\n';
    const bad: GoldenError = [3, "Error validating: This line is not a valid definition within a generator."];
    expect(compare(text, { "6": [bad], "7": [] })).toEqual({ kind: "difference", id: "D-2" });
  });

  it("matches D-2 where only Prisma 6 rejects, on a line hidden from 7", () => {
    const text = 'datasource d { /* a\n  provider = "postgresql" // */\n  url = env("X") bad\n}\n';
    const bad: GoldenError = [3, "Error validating: This line is not a valid definition within a datasource."];
    expect(compare(text, { "6": [bad], "7": [] })).toEqual({ kind: "difference", id: "D-2" });
  });
});

describe("the acceptance differential: mutants (engine answers from verdicts.golden.json)", () => {
  const golden = readGolden();
  const outcomes = mutants.map((mutant) => [mutant, compare(mutant.text, golden[mutant.id]!, !mutant.exempt)] as const);

  it("covers every mutant, each of a covered document", () => {
    expect(mutants.filter((mutant) => !covered.some((document) => document.name === mutant.source))).toEqual([]);
    for (const mutant of mutants) expect(golden[mutant.id]?.hash, mutant.id).toBe(mutant.hash);
  });

  it("agrees with the engines on every mutant, apart from the allowlisted differences", () => {
    const mismatches = outcomes
      .filter(([, outcome]) => outcome.kind === "mismatch")
      .map(([mutant, outcome]) => `${mutant.id}: ${(outcome as { detail: string }).detail}`);
    expect(mismatches).toEqual([]);
  });

  it("pins the counts", () => {
    expect(tally(outcomes.map(([, outcome]) => outcome))).toEqual({ agreed: 2034, "hidden-from-7": 13, "D-1": 3 });
  });
});

describe.skipIf(!loaded.ok)(`the acceptance differential: the covered documents, asked live${skipped}`, () => {
  const outcomes = new Map<string, Outcome>();
  const live = (name: string, text: string): Outcome => {
    if (!loaded.ok) throw new Error(loaded.reason);
    const cached = outcomes.get(name);
    if (cached !== undefined) return cached;
    const answer = {} as EngineAnswer;
    for (const version of ENGINE_VERSIONS)
      answer[version] = ask(loaded.engines[version], [[name, text]]).map((e) => [e.line, e.message] as GoldenError);
    const outcome = compare(text, answer);
    outcomes.set(name, outcome);
    return outcome;
  };

  it.each(covered.map((document) => [document.name, document] as const))("%s", (name, document) => {
    expect(live(name, document.text).kind).not.toBe("mismatch");
  });

  it("pins the counts", () => {
    const all = covered.map((document) => live(document.name, document.text));
    expect(tally(all)).toEqual({ agreed: 96 });
  });
});
