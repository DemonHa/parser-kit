// The resolve differential (the plan's §3.3.2 and §3.3.3), against both Prisma engines.
//
// 1. DMMF: every covered document both engines accept resolves with no errors, and its model, projected
//    onto DMMF's shape (resolve/projection.ts), equals each engine's `get_dmmf` datamodel. The files of
//    a schema folder (`multi`) are left out: read alone, they refer to other files' types.

import { describe, expect, it } from "vitest";
import { prismaSchema } from "../src/index";
import { resolve } from "../src/resolve/index";
import { COVERED } from "./covered";
import { classify } from "./oracle/classes";
import { ask, ENGINE_VERSIONS, type EngineVersion, loadEngines } from "./oracle/engines";
import { allMutants } from "./oracle/mutants";
import { normalise } from "./oracle/normalise";
import { type GoldenError, readGolden } from "./oracle/verdicts";
import { dmmfOf, project } from "./resolve/projection";
import { PREVIEW, SEMANTIC } from "./resolve/semantic";

const loaded = loadEngines();
const skipped = loaded.ok ? "" : ` (skipped: ${loaded.reason})`;

const accepted = COVERED.filter(
  (d) =>
    d.entry.group !== "multi" && d.syntaxValid && d.entry.verdict["6"] === "valid" && d.entry.verdict["7"] === "valid",
);

describe.skipIf(!loaded.ok)(`the DMMF differential${skipped}`, () => {
  it("compares every single-file document both engines accept", () => {
    expect(accepted.length).toBe(61);
  });

  it("compares no document that uses a preview construct resolve keeps out of its model", () => {
    for (const document of accepted)
      expect(
        resolve(prismaSchema.parse(document.text)).warnings.filter((w) => !w.msg.startsWith("Views")),
        document.name,
      ).toEqual([]);
  });

  it.each(accepted.map((d) => [d.name, d] as const))("%s", (_, document) => {
    if (!loaded.ok) throw new Error(loaded.reason);
    const { model, errors } = resolve(prismaSchema.parse(document.text));
    expect(errors.map((e) => `${e.start.row}: ${e.msg}`)).toEqual([]);
    for (const version of ENGINE_VERSIONS) {
      const dmmf = loaded.engines[version].dmmf([[document.name, normalise(document.text, version).text]]);
      expect(project(model), `engine ${version}`).toEqual(dmmfOf(dmmf.datamodel));
    }
  });
});

// 2. SEMANTIC and PREVIEW entries (resolve/semantic.ts), and the engine tests in the corpus that both
//    engines reject with semantic errors of this slice's categories only, asked live.

const live = (text: string, version: EngineVersion) => {
  if (!loaded.ok) throw new Error(loaded.reason);
  return ask(loaded.engines[version], [["schema.prisma", text]]).map((e) => ({
    line: e.line,
    ...classify(e.message),
    message: e.message,
  }));
};

describe.skipIf(!loaded.ok)(`the semantic differential: SEMANTIC entries${skipped}`, () => {
  it.each(SEMANTIC.map((e) => [e.id, e] as const))("%s", (_, entry) => {
    for (const version of ENGINE_VERSIONS) {
      if (entry.engines !== undefined && entry.engines.only !== version) continue;
      const errors = live(entry.text, version);
      expect(
        errors.some((e) => e.class === "semantic" && e.category === entry.category && e.line === entry.line),
        `engine ${version}: ${JSON.stringify(errors)}`,
      ).toBe(true);
    }
    const { ast, errors: syntax } = prismaSchema.diagnose(entry.text);
    expect(syntax).toEqual([]);
    const { errors } = resolve(ast);
    expect(
      errors.map((e) => `${e.start.row}: ${e.msg}`).filter((e) => e.startsWith(`${entry.line}: `)),
      "ours",
    ).not.toEqual([]);
  });
});

describe.skipIf(!loaded.ok)(`the semantic differential: PREVIEW entries${skipped}`, () => {
  it.each(PREVIEW.map((e) => [e.id, e] as const))("%s", (_, entry) => {
    for (const version of ENGINE_VERSIONS) {
      const errors = live(entry.text, version);
      const expected = entry.expect[version];
      if (expected === "none") expect(errors, `engine ${version}`).toEqual([]);
      else
        expect(
          errors.some((e) => e.class === expected),
          `engine ${version}: ${JSON.stringify(errors)}`,
        ).toBe(true);
    }
    const { errors, warnings } = resolve(prismaSchema.parse(entry.text));
    expect(errors.map((e) => `${e.start.row}: ${e.msg}`)).toEqual([]);
    expect(warnings.map((w) => w.start.row)).toContain(entry.line);
  });
});

const ENGINE_TESTS = COVERED.filter(
  (d) => d.entry.group === "engine-tests" && d.syntaxValid && d.entry.verdict["7"] === "invalid",
);

describe.skipIf(!loaded.ok)(`the semantic differential: engine tests${skipped}`, () => {
  const outcomes = new Map<string, string>();
  it.each(ENGINE_TESTS.map((d) => [d.name, d] as const))("%s", (name, document) => {
    const answers = ENGINE_VERSIONS.map((v) => live(document.text, v));
    const all = answers.flat();
    if (!all.every((e) => e.class === "semantic" && e.category !== "relations")) {
      outcomes.set(name, "excluded");
      return;
    }
    const { errors } = resolve(prismaSchema.parse(document.text));
    expect(
      errors.map((e) => e.start.row).some((row) => all.some((e) => e.line === row)),
      JSON.stringify(all),
    ).toBe(true);
    outcomes.set(name, "agreed-invalid");
  });
  it("pins the counts", () => {
    const counts: Record<string, number> = {};
    for (const o of outcomes.values()) counts[o] = (counts[o] ?? 0) + 1;
    expect(counts).toEqual({ "agreed-invalid": 14, excluded: 10 });
  });
});

// 3. Mutants (engine answers from verdicts.golden.json): on every mutant that parses and that neither
//    engine rejects as syntax, `resolve` reports an error exactly when an engine has a semantic error of
//    this slice's categories, on one of those errors' lines; a preview error needs our warning on its
//    line. Excluded and counted: a `config`, `connector` or `not-checked` error (the engine may stop
//    early, and those checks are left out), and semantic errors that are all `relations` (the relations
//    slice). Engines that disagree are a version difference: either verdict passes.

type Outcome =
  | "agreed-valid"
  | "agreed-invalid"
  | "version-difference"
  | "excluded-syntax"
  | "excluded-config"
  | "excluded-relations"
  | { mismatch: string };

const answerOf = (errors: GoldenError[]) => {
  const classes = errors.map(([line, message]) => ({ line, ...classify(message) }));
  return {
    syntax: classes.some((c) => c.class === "syntax"),
    excluded: classes.some((c) => c.class === "config" || c.class === "connector" || c.class === "not-checked"),
    semantic: classes.filter((c) => c.class === "semantic" && c.category !== "relations").map((c) => c.line),
    relations: classes.some((c) => c.class === "semantic" && c.category === "relations"),
    preview: classes.filter((c) => c.class === "preview").map((c) => c.line),
  };
};

export const compareResolve = (text: string, answer: Record<EngineVersion, GoldenError[]>): Outcome => {
  const { ast, errors: syntax } = prismaSchema.diagnose(text);
  const answers = ENGINE_VERSIONS.map((v) => answerOf(answer[v]));
  if (syntax.length > 0 || answers.some((a) => a.syntax)) return "excluded-syntax";
  if (answers.some((a) => a.excluded)) return "excluded-config";
  if (answers.every((a) => a.semantic.length === 0 && a.relations)) return "excluded-relations";
  const { errors, warnings } = resolve(ast);
  for (const line of answers.flatMap((a) => a.preview))
    if (!warnings.some((w) => w.start.row === line)) return { mismatch: `no preview warning on line ${line}` };
  const verdicts = answers.map((a) => (a.semantic.length > 0 ? true : a.relations ? null : false));
  const lines = answers.flatMap((a) => a.semantic);
  const ours = errors.length > 0;
  const first = errors[0];
  if (verdicts.includes(true) && verdicts.includes(false)) return "version-difference";
  if (verdicts.includes(true)) {
    if (!ours) return { mismatch: `the engines report a semantic error on line ${lines.join(", ")}; we report none` };
    if (!lines.includes(first!.start.row))
      return {
        mismatch: `the engines' semantic errors are on lines ${lines.join(", ")}; ours: ${first!.start.row}: ${first!.msg}`,
      };
    return "agreed-invalid";
  }
  if (verdicts.includes(null)) return "excluded-relations";
  if (ours) return { mismatch: `the engines accept; we report ${first!.start.row}: ${first!.msg}` };
  return "agreed-valid";
};

describe("the semantic differential: mutants (engine answers from verdicts.golden.json)", () => {
  const golden = readGolden();
  const outcomes = allMutants().map((mutant) => [mutant, compareResolve(mutant.text, golden[mutant.id]!)] as const);

  it("agrees with the engines on every mutant", () => {
    const mismatches = outcomes
      .filter(([, o]) => typeof o === "object")
      .map(([mutant, o]) => `${mutant.id}: ${(o as { mismatch: string }).mismatch}`);
    expect(mismatches).toEqual([]);
  });

  it("pins the counts", () => {
    const counts: Record<string, number> = {};
    for (const [, o] of outcomes) {
      const key = typeof o === "object" ? "mismatch" : o;
      counts[key] = (counts[key] ?? 0) + 1;
    }
    expect(counts).toEqual({
      "agreed-invalid": 283,
      "agreed-valid": 373,
      "excluded-config": 158,
      "excluded-relations": 55,
      "excluded-syntax": 1181,
    });
  });
});
