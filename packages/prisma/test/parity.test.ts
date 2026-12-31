import { ParseError } from "@parser-kit/core";
import { expect, it } from "vitest";
import { prismaSchema } from "../src/index";
import { COVERED, COVERED_SETS, SYNTAX_INVALID } from "./covered";
import { MALFORMED, MALFORMED_SETS } from "./malformed";

// --- byte-exact parity harness ---
//
// The unit tests assert on shapes, with spans on a few documents. This harness serialises the full
// AST, spans included, for every covered corpus document, plus what `diagnose()` reports for each of
// them and for every malformed input, and compares the result byte for byte with committed goldens. A
// refactor that is meant to preserve behaviour leaves those files untouched. Regenerate them with
// `pnpm test -- -u` (the `--` is required) only when a behaviour change is intended and reviewed.
// `ParseError.stack` is not pinned.

const capture = <T>(run: () => T): T | { thrown: string } => {
  try {
    return run();
  } catch (error) {
    return { thrown: String(error) };
  }
};

const threw = (value: unknown): value is { thrown: string } =>
  typeof value === "object" && value !== null && "thrown" in value;

const serialise = (entries: unknown[]) => `${JSON.stringify(entries, null, 2)}\n`;

// `message` already carries the start position; `end` is not in it.
const describeError = (error: ParseError) => ({ message: error.message, end: error.end });

const documents = COVERED.map(({ name, text, syntaxValid }) => ({ name, text, syntaxValid }));

it("names every document and malformed entry uniquely", () => {
  const names = [...documents, ...MALFORMED, ...COVERED_SETS, ...MALFORMED_SETS].map((sample) => sample.name);
  expect(names.filter((name, index) => names.indexOf(name) !== index)).toEqual([]);
});

it("parses the covered corpus to byte-identical ASTs", async () => {
  const entries = documents
    .filter((document) => document.syntaxValid)
    .map(({ name, text }) => ({ name, ast: capture(() => prismaSchema.parse(text)) }));
  expect(entries.filter((entry) => threw(entry.ast)).map((entry) => entry.name)).toEqual([]);
  await expect(serialise(entries)).toMatchFileSnapshot("./parity.ast.golden.json");
});

it("reports byte-identical diagnostics for the corpus and for malformed input", async () => {
  const astMismatches: string[] = [];
  const valid = documents.map(({ name, text }) => {
    const result = capture(() => prismaSchema.diagnose(text));
    if (threw(result)) return { name, ...result };
    if (
      result.errors.length === 0 &&
      JSON.stringify(result.ast) !== JSON.stringify(capture(() => prismaSchema.parse(text)))
    )
      astMismatches.push(name);
    return { name, errors: result.errors.map(describeError) };
  });
  expect(astMismatches).toEqual([]);

  const malformed = MALFORMED.map(({ name, text }) => ({
    name,
    source: text,
    ...capture(() => {
      const { ast, errors } = prismaSchema.diagnose(text);
      return { errors: errors.map(describeError), ast };
    }),
  }));

  expect([...valid, ...malformed].filter(threw).map((entry) => entry.name)).toEqual([]);
  // Only the documents covered.ts lists as syntax-invalid have errors.
  expect(valid.filter((entry) => !threw(entry) && entry.errors.length > 0).map((entry) => entry.name)).toEqual([
    ...SYNTAX_INVALID,
  ]);
  expect(malformed.filter((entry) => !threw(entry) && entry.errors.length === 0).map((entry) => entry.name)).toEqual(
    [],
  );
  // `parse` rejects each with the error `diagnose` reports first.
  const parseError = (text: string) => {
    try {
      prismaSchema.parse(text);
    } catch (error) {
      return error;
    }
    return undefined;
  };
  expect(
    MALFORMED.filter(({ text }) => {
      const error = parseError(text);
      const first = capture(() => prismaSchema.diagnose(text).errors[0]);
      return !(error instanceof ParseError) || threw(first) || error.message !== first?.message;
    }).map((sample) => sample.name),
  ).toEqual([]);

  await expect(serialise([...valid, ...malformed])).toMatchFileSnapshot("./parity.diagnostics.golden.json");
});

// Schema folders: what `diagnoseFiles` reports for each corpus folder (no error; each file's tree is
// already in parity.ast.golden.json, since a file parses on its own) and, for each malformed folder,
// every file's recovered tree and the errors with their paths. `parseFiles` throws the first of them,
// with the message `parse` throws for that file alone.
it("reads schema folders to byte-identical trees and diagnostics", async () => {
  const sets = COVERED_SETS.map(({ name, files }) => {
    const { schema, errors } = prismaSchema.diagnoseFiles(files.map(([path, text]) => ({ path, text })));
    return {
      name,
      files: schema.files.map((file) => file.path),
      errors: errors.map(({ path, error }) => ({ path, ...describeError(error) })),
    };
  });
  expect(sets.filter((set) => set.errors.length > 0).map((set) => set.name)).toEqual([]);

  const malformed = MALFORMED_SETS.map(({ name, files }) => {
    const { schema, errors } = prismaSchema.diagnoseFiles(files);
    return {
      name,
      sources: files,
      errors: errors.map(({ path, error }) => ({ path, ...describeError(error) })),
      files: schema.files,
    };
  });
  expect(malformed.filter((set) => set.errors.length === 0).map((set) => set.name)).toEqual([]);
  for (const { name, files } of MALFORMED_SETS) {
    const [first] = prismaSchema.diagnoseFiles(files).errors;
    const alone = files.find((file) => file.path === first!.path)!;
    let fromParse: unknown;
    try {
      prismaSchema.parse(alone.text);
    } catch (error) {
      fromParse = error;
    }
    expect(() => prismaSchema.parseFiles(files), name).toThrow(first!.error.message);
    expect((fromParse as ParseError).message, name).toBe(first!.error.message);
  }

  await expect(serialise([...sets, ...malformed])).toMatchFileSnapshot("./parity.files.golden.json");
});
