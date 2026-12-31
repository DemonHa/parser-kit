import { ParseError } from "@parser-kit/core";
import { expect, it } from "vitest";
import { prismaSchema } from "../src/index";
import { schemaFiles } from "./corpus/corpus";
import { COVERED } from "./covered";
import { MALFORMED } from "./malformed";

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

const documents = COVERED.map((entry) => {
  const [[path, text]] = schemaFiles(entry) as [[string, string]];
  return { name: path, text };
});

it("names every document and malformed entry uniquely", () => {
  const names = [...documents, ...MALFORMED].map((sample) => sample.name);
  expect(names.filter((name, index) => names.indexOf(name) !== index)).toEqual([]);
});

it("parses the covered corpus to byte-identical ASTs", async () => {
  const entries = documents.map(({ name, text }) => ({ name, ast: capture(() => prismaSchema.parse(text)) }));
  expect(entries.filter((entry) => threw(entry.ast)).map((entry) => entry.name)).toEqual([]);
  await expect(serialise(entries)).toMatchFileSnapshot("./parity.ast.golden.json");
});

it("reports byte-identical diagnostics for the corpus and for malformed input", async () => {
  const astMismatches: string[] = [];
  const valid = documents.map(({ name, text }) => {
    const result = capture(() => prismaSchema.diagnose(text));
    if (threw(result)) return { name, ...result };
    if (JSON.stringify(result.ast) !== JSON.stringify(capture(() => prismaSchema.parse(text))))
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
  expect(valid.filter((entry) => !threw(entry) && entry.errors.length > 0).map((entry) => entry.name)).toEqual([]);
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
