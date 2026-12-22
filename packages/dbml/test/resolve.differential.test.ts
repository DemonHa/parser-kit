import { describe, expect, it } from "vitest";
import { dbml } from "../src/index";
import { resolve } from "../src/resolve/index";
import { CORPUS, type Sample, SEMANTIC } from "./corpus";
import {
  accepts,
  coreCodes,
  coreDiagnostics,
  coreMergesPartials,
  injectsPartial,
  KNOWN_DIFFERENCES,
  mutants,
  named,
} from "./differential-shared";

// --- resolve() against @dbml/core's validator ---
//
// `dbml.parse` + `resolve()` accepts a document exactly when `@dbml/core`'s
// `Parser.parse` (parser, validator and model) does:
//
//   - every `CORPUS` document, and the differential's `PROJECTION_CASES`, is
//     valid for `@dbml/core`, and `resolve()` reports nothing on it (its
//     model is compared with `@dbml/core`'s in `differential.test.ts`, through
//     `projection.ts`, which throws on an error);
//   - every `SEMANTIC` document parses but is invalid for `@dbml/core`, which
//     reports the code the entry is tagged with; `resolve()` reports an error
//     on it too;
//   - every corpus mutant gets the same verdict from both, except the known
//     differences in the parsers' verdicts (`KNOWN_DIFFERENCES`) and the
//     checks `resolve()` doesn't make yet (`DEFERRED`).

/**
 * What `resolve()` doesn't check yet: a records row's field count (3085), and
 * an enum value in a records row (a 4000 core words as "Enum field …").
 */
const DEFERRED_CODES = new Set([3085]);
const isDeferred = (diag: { code: number; message: string }) =>
  DEFERRED_CODES.has(diag.code) || (diag.code === 4000 && /^Enum (field|'[^']*' does not exist)/.test(diag.message));

const resolved = (sample: Pick<Sample, "dbml">) => resolve(dbml.parse(sample.dbml));

describe("resolve differential: CORPUS resolves with no errors", () => {
  it.for(named(CORPUS))("%s", ([, sample]) => {
    expect(resolved(sample).errors.map((error) => error.message)).toEqual([]);
  });
});

describe("resolve differential: SEMANTIC is rejected by @dbml/core and by resolve()", () => {
  it("names every entry uniquely, apart from CORPUS", () => {
    const names = [...CORPUS, ...SEMANTIC].map((sample) => sample.name);
    expect(names.filter((name, index) => names.indexOf(name) !== index)).toEqual([]);
  });

  it("tags no entry with a code resolve() doesn't check yet", () => {
    expect(SEMANTIC.filter((sample) => DEFERRED_CODES.has(sample.code))).toEqual([]);
  });

  it.for(named(SEMANTIC))("%s", ([, sample], { skip }) => {
    // Each entry parses: its error is semantic.
    const { errors } = resolved(sample);
    expect(errors.length).toBeGreaterThan(0);
    if (!coreMergesPartials && injectsPartial(sample.dbml)) skip("@dbml/core 13.1.1 needs Node 20+ to merge partials");
    expect(coreCodes(sample.dbml)).toContain(sample.code);
  });
});

describe("resolve differential: corpus mutants get the same verdict from parse + resolve() and @dbml/core", () => {
  const all = mutants({ withPartials: coreMergesPartials });
  /** Mutants whose parse verdict is a known difference: the equivalence doesn't apply to them. */
  const parseDifferences = new Set(KNOWN_DIFFERENCES.flatMap((difference) => difference.mutants ?? []));

  it("agrees on every mutant this package parses, outside the checks resolve() doesn't make yet", () => {
    const disagreements = all.flatMap(({ id, source }) => {
      if (parseDifferences.has(id) || !accepts(source)) return [];
      let ours: string[];
      let core: { code: number; message: string }[];
      try {
        ours = resolve(dbml.parse(source)).errors.map((error) => error.message);
        core = coreDiagnostics(source);
      } catch (error) {
        throw new Error(`mutant ${JSON.stringify(id)} crashed: ${JSON.stringify(source)}`, { cause: error });
      }
      // Only deferred checks object: resolve() may accept it, and needn't.
      if (core.length > 0 && core.every(isDeferred)) return [];
      return (ours.length === 0) === (core.length === 0) ? [] : [{ id, ours, core, source }];
    });
    expect(disagreements).toEqual([]);
  });
});
