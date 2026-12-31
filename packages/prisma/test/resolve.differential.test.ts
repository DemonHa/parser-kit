// The resolve differential (the plan's §3.3.2 and §3.3.3), against both Prisma engines.
//
// 1. DMMF: every covered document both engines accept resolves with no errors, and its model, projected
//    onto DMMF's shape (resolve/projection.ts), equals each engine's `get_dmmf` datamodel; so does every
//    schema folder (`multi`), resolved and asked whole (its files, read alone, refer to each other).

import { describe, expect, it } from "vitest";
import { prismaSchema } from "../src/index";
import { resolve } from "../src/resolve/index";
import { COVERED, COVERED_SETS, SINGLE_DOCUMENTS } from "./covered";
import { classify } from "./oracle/classes";
import { ask, ENGINE_VERSIONS, type EngineVersion, loadEngines, type SchemaFile } from "./oracle/engines";
import { allMutants } from "./oracle/mutants";
import { normalise } from "./oracle/normalise";
import { type GoldenError, readGolden } from "./oracle/verdicts";
import { dmmfOf, project } from "./resolve/projection";
import { PREVIEW, SEMANTIC } from "./resolve/semantic";

const loaded = loadEngines();
const skipped = loaded.ok ? "" : ` (skipped: ${loaded.reason})`;

const accepted = SINGLE_DOCUMENTS.filter(
  (d) => d.syntaxValid && d.entry.verdict["6"] === "valid" && d.entry.verdict["7"] === "valid",
);

describe.skipIf(!loaded.ok)(`the DMMF differential${skipped}`, () => {
  it("compares every single-file document both engines accept", () => {
    expect(accepted.length).toBe(64);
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

describe.skipIf(!loaded.ok)(`the DMMF differential: schema folders${skipped}`, () => {
  it.each(COVERED_SETS.map((set) => [set.name, set] as const))("%s", (_, set) => {
    if (!loaded.ok) throw new Error(loaded.reason);
    const { model, errors } = resolve(prismaSchema.parseFiles(set.files.map(([path, text]) => ({ path, text }))));
    expect(errors.map((e) => `${e.path}:${e.error.start.row}: ${e.error.msg}`)).toEqual([]);
    for (const version of ENGINE_VERSIONS) {
      const dmmf = loaded.engines[version].dmmf(set.files.map(([path, text]) => [path, normalise(text, version).text]));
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

// 2b. The default referential actions. DMMF shows only the actions written on a field, and no verdict
//     depends on the defaults, but one engine error names them: a cascade cycle (SQL Server, or
//     `relationMode = "prisma"`) ends with "(Implicit default `onDelete`: `X`, and `onUpdate`: `Y`)", naming
//     only a default that modifies. On self-relations, each probe's named actions must be the relation's in
//     resolve()'s model, and an unnamed one NoAction or Restrict there (which `relations.test.ts` tells apart).

const SELF = (optional: boolean, idType = "Int", id = "@id") =>
  `model Node {\n  id       ${idType} ${id}\n  parentId ${idType}${optional ? "?" : ""}\n  parent   Node${optional ? "?" : ""} @relation("Tree", fields: [parentId], references: [id])\n  children Node[] @relation("Tree")\n}\n`;
const probeSource = (provider: string, extra = "") => `datasource db {\n  provider = "${provider}"\n${extra}}\n\n`;
const MONGO_ID = '@id @map("_id") @db.ObjectId';

const DEFAULT_PROBES: readonly (readonly [string, string])[] = [
  ["sqlserver, required", probeSource("sqlserver") + SELF(false)],
  ["sqlserver, optional", probeSource("sqlserver") + SELF(true)],
  [
    "sqlserver with relationMode prisma, required",
    probeSource("sqlserver", '  relationMode = "prisma"\n') + SELF(false),
  ],
  [
    "sqlserver with referentialIntegrity prisma, required",
    probeSource("sqlserver", '  referentialIntegrity = "prisma"\n') + SELF(false),
  ],
  [
    "postgresql with relationMode prisma, optional",
    probeSource("postgresql", '  relationMode = "prisma"\n') + SELF(true),
  ],
  [
    "postgresql with relationMode prisma, required",
    probeSource("postgresql", '  relationMode = "prisma"\n') + SELF(false),
  ],
  [
    "mongodb, optional",
    probeSource("mongodb") +
      SELF(true, "String", MONGO_ID).replace("parentId String?", "parentId String? @db.ObjectId"),
  ],
];

describe.skipIf(!loaded.ok)(`the default referential actions, from the engines' cycle errors${skipped}`, () => {
  it.each(DEFAULT_PROBES)("%s", (_, text) => {
    const { model, errors } = resolve(prismaSchema.parse(text));
    expect(errors).toEqual([]);
    const relation = model.relations[0]!;
    for (const version of ENGINE_VERSIONS) {
      const messages = live(text, version)
        .map((e) => e.message)
        .filter((m) => m.includes("Implicit default"));
      expect(messages, `engine ${version}`).toHaveLength(1);
      for (const action of ["onDelete", "onUpdate"] as const) {
        const named = new RegExp(`\`${action}\`: \`(\\w+)\``).exec(messages[0]!)?.[1];
        if (named !== undefined) expect(relation[action], `engine ${version}: ${action}`).toBe(named);
        else expect(["NoAction", "Restrict"], `engine ${version}: ${action}`).toContain(relation[action]);
      }
    }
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
    if (!all.every((e) => e.class === "semantic")) {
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
    expect(counts).toEqual({ "agreed-invalid": 16, excluded: 8 });
  });
});

// 3. Mutants (engine answers from verdicts.golden.json): on every mutant that parses and that neither
//    engine rejects as syntax, `resolve` reports an error exactly when an engine has a semantic error of
//    any category, on one of those errors' lines; a preview error needs our warning on its
//    line. Excluded and counted: a `config`, `connector` or `not-checked` error (the engine may stop
//    early, and those checks are left out). Engines that disagree are a version difference: either verdict passes. A schema folder's
//    mutants are resolved with their whole folder, and compared by file and line.

type Outcome =
  | "agreed-valid"
  | "agreed-invalid"
  | "version-difference"
  | "excluded-syntax"
  | "excluded-config"
  | { mismatch: string };

/**
 * An engine's answer, with each error's place as `path:line` (a path-less golden error is in `home`). An
 * `attributes` error on a datasource or generator line (`configLines`) counts as `config`: a value of the
 * wrong kind there (`schemas = [1]`) reads like an attribute's, but it is configuration, which resolve()
 * doesn't check. Other semantic errors there (duplicate or scalar names) are compared.
 */
const answerOf = (errors: GoldenError[], home: string, configLines: ReadonlySet<string> = new Set()) => {
  const classes = errors.map(([line, message, path]) => {
    const at = `${path ?? home}:${line}`;
    const classified = classify(message);
    return configLines.has(at) && classified.category === "attributes"
      ? { at, class: "config" as const }
      : { at, ...classified };
  });
  return {
    syntax: classes.some((c) => c.class === "syntax"),
    excluded: classes.some((c) => c.class === "config" || c.class === "connector" || c.class === "not-checked"),
    semantic: classes.filter((c) => c.class === "semantic").map((c) => c.at),
    preview: classes.filter((c) => c.class === "preview").map((c) => c.at),
  };
};

/**
 * Compares `resolve` with the engines on a schema: one file, or a folder's files (`home` is the file a
 * path-less golden error is in).
 */
export const compareResolve = (
  files: readonly SchemaFile[],
  answer: Record<EngineVersion, GoldenError[]>,
  home: string = files[0]![0],
): Outcome => {
  const diagnosed = prismaSchema.diagnoseFiles(files.map(([path, text]) => ({ path, text })));
  const configLines = new Set<string>();
  for (const file of diagnosed.schema.files)
    for (const block of file.ast.members)
      if (block.type === "datasource" || block.type === "generator")
        for (let row = block.span.start.row; row <= block.span.end.row; row++) configLines.add(`${file.path}:${row}`);
  const answers = ENGINE_VERSIONS.map((v) => answerOf(answer[v], home, configLines));
  if (diagnosed.errors.length > 0 || answers.some((a) => a.syntax)) return "excluded-syntax";
  if (answers.some((a) => a.excluded)) return "excluded-config";
  const resolved = resolve(diagnosed.schema);
  const at = ({ path, error }: { path: string; error: { start: { row: number } } }) => `${path}:${error.start.row}`;
  const warnings = resolved.warnings.map(at);
  for (const place of answers.flatMap((a) => a.preview))
    if (!warnings.includes(place)) return { mismatch: `no preview warning at ${place}` };
  const verdicts = answers.map((a) => a.semantic.length > 0);
  const places = answers.flatMap((a) => a.semantic);
  const first = resolved.errors[0];
  if (verdicts.includes(true) && verdicts.includes(false)) return "version-difference";
  if (verdicts.includes(true)) {
    if (first === undefined)
      return { mismatch: `the engines report a semantic error at ${places.join(", ")}; we report none` };
    if (!places.includes(at(first)))
      return {
        mismatch: `the engines' semantic errors are at ${places.join(", ")}; ours: ${at(first)}: ${first.error.msg}`,
      };
    return "agreed-invalid";
  }
  if (first !== undefined) return { mismatch: `the engines accept; we report ${at(first)}: ${first.error.msg}` };
  return "agreed-valid";
};

describe("compareResolve", () => {
  it("counts an engine error on a datasource or generator line as config, whatever its text", () => {
    const text = 'datasource db {\n  provider = "postgresql"\n  schemas = [1]\n}\n';
    const error: GoldenError = [3, "Expected a string value, but received numeric value `1`."];
    expect(compareResolve([["a.prisma", text]], { "6": [error], "7": [error] })).toBe("excluded-config");
  });

  it("still compares a names error on a datasource or generator line", () => {
    const text = 'generator String {\n  provider = "x"\n}\n';
    const error: GoldenError = [1, '"String" is a reserved scalar type name and cannot be used.'];
    expect(compareResolve([["a.prisma", text]], { "6": [error], "7": [error] })).toBe("agreed-invalid");
  });
});

describe("the semantic differential: mutants (engine answers from verdicts.golden.json)", () => {
  const golden = readGolden();
  const outcomes = allMutants().map(
    (mutant) =>
      [
        mutant,
        compareResolve(mutant.files ?? [[mutant.source, mutant.text]], golden[mutant.id]!, mutant.source),
      ] as const,
  );

  it("agrees with the engines on every mutant", () => {
    const mismatches = outcomes
      .filter(([, o]) => typeof o === "object")
      .map(([mutant, o]) => `${mutant.id}: ${(o as { mismatch: string }).mismatch}`);
    expect(mismatches).toEqual([]);
  });

  it("pins the counts", () => {
    const tally = (single: boolean) => {
      const counts: Record<string, number> = {};
      for (const [mutant, o] of outcomes) {
        if ((mutant.files === undefined) !== single) continue;
        const key = typeof o === "object" ? "mismatch" : o;
        counts[key] = (counts[key] ?? 0) + 1;
      }
      return counts;
    };
    expect(tally(true)).toEqual({
      "agreed-invalid": 382,
      "agreed-valid": 398,
      "excluded-config": 163,
      "excluded-syntax": 1257,
    });
    expect(tally(false)).toEqual({
      "agreed-invalid": 107,
      "agreed-valid": 59,
      "excluded-config": 22,
      "excluded-syntax": 312,
    });
  });
});
