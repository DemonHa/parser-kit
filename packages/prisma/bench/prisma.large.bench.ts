import { bench, describe } from "vitest";
import { prismaSchema } from "../src/index";
import { resolve } from "../src/resolve/index";
import { generateSchema, withErrors } from "./generate";
import { engine, engineDmmf, engineValidate, prismaAst } from "./incumbent";

// Large-file throughput: one big schema file, handed to each contender in one call, the way a real
// project's schema.prisma is. The schemas come from the deterministic generator in `generate.ts`, at
// about 1k, 5k and 17k lines (the last about 1,150 models and 429 KB, near the 1,000 models and
// 460 KB the plan's spike timed the engine on), so the cost per KB is visible and a cliff would show as a ratio that grows with
// size. See `incumbent.ts` for what each incumbent measures.
//
// The plan's targets (§6), on the largest schema: `prismaSchema.parse` at least twice as fast as the
// engine's `validate`; `parse` + `resolve` faster than `validate`, and far faster than `get_dmmf`; and
// `parse` no slower than `@mrleebo/prisma-ast`.

const SIZES = [1_000, 5_000, 17_000];
const SCHEMAS = SIZES.map((lines) => generateSchema(lines));
const kb = (text: string) => Buffer.byteLength(text, "utf8") / 1024;
const file = (text: string) => [["schema.prisma", text] as const];

// Sanity checks at collection time, so no bench silently times an error path.
for (const schema of SCHEMAS) {
  if (prismaSchema.diagnose(schema).errors.length > 0) throw new Error("a generated schema fails to parse");
  const { errors, warnings } = resolve(prismaSchema.parse(schema));
  if (errors.length + warnings.length > 0) throw new Error("resolve reports on a generated schema");
  if (engineValidate(file(schema)) > 0) throw new Error("the engine rejects a generated schema");
  prismaAst(schema);
}
{
  const lines = SCHEMAS.map((s) => {
    const { models } = resolve(prismaSchema.parse(s)).model;
    return `  ${s.split("\n").length} lines, ${kb(s).toFixed(1)} KB, ${models.length} models`;
  });
  // eslint-disable-next-line no-console
  console.log(`\n[generated schemas, against Prisma ${engine.packageVersion}]\n${lines.join("\n")}\n`);
}

// `get_dmmf` takes seconds on the largest schema: a few runs are enough to compare.
const DMMF_OPTIONS = { iterations: 3, time: 0, warmupIterations: 1, warmupTime: 0 };

// Group names come from the generator's targets, not the text it makes, so a change to the generator
// keeps them (and their bench-baseline.json rows).
SCHEMAS.forEach((schema, i) => {
  describe(`generated schema: ~${SIZES[i]} lines`, () => {
    bench("@parser-kit/prisma parse", () => {
      prismaSchema.parse(schema);
    });
    bench("@parser-kit/prisma parse + resolve", () => {
      resolve(prismaSchema.parse(schema));
    });
    bench("@mrleebo/prisma-ast getSchema", () => {
      prismaAst(schema);
    });
    bench("Prisma engine validate", () => {
      engineValidate(file(schema));
    });
    bench(
      "Prisma engine get_dmmf",
      () => {
        engineDmmf(file(schema));
      },
      DMMF_OPTIONS,
    );
  });
});

// --- resolve on its own, and diagnose at scale: valid, and with an error in every 10th model ---
// Recovery resumes on the next line, so diagnose should cost about what parse costs. The engine
// reports the same number of errors (checked below), so its validate is the like-for-like rejection.
{
  const schema = SCHEMAS[SCHEMAS.length - 1]!;
  const largest = SIZES[SIZES.length - 1];
  const parsed = prismaSchema.parse(schema);
  const broken = withErrors(schema, 10);
  const errors = prismaSchema.diagnose(broken).errors.length;
  if (errors === 0) throw new Error("withErrors produced a valid schema");
  if (engineValidate(file(broken)) !== errors) throw new Error("the engine finds a different number of errors");
  describe(`resolve: ~${largest}-line schema`, () => {
    bench("@parser-kit/prisma resolve (a parsed tree)", () => {
      resolve(parsed);
    });
  });
  describe(`diagnose: ~${largest}-line schema, valid`, () => {
    bench("@parser-kit/prisma diagnose", () => {
      prismaSchema.diagnose(schema);
    });
    bench("@parser-kit/prisma parse", () => {
      prismaSchema.parse(schema);
    });
  });
  describe(`diagnose: ~${largest}-line schema with syntax errors`, () => {
    bench("@parser-kit/prisma diagnose", () => {
      prismaSchema.diagnose(broken);
    });
    bench("Prisma engine validate", () => {
      engineValidate(file(broken));
    });
  });
}

// --- long tokens: lexing them must stay linear ---
// One very long string and one very long `/* … */` comment, which the lexer reads character by
// character outside the word reader's ASCII tables.
const LONG_STRING = `model A {\n  id String @id @default("${"a long default, ".repeat(40_000)}")\n}\n`;
const LONG_COMMENT = `/* ${"a long comment line\n".repeat(30_000)}*/\nmodel A {\n  id Int @id\n}\n`;
for (const schema of [LONG_STRING, LONG_COMMENT]) {
  if (prismaSchema.diagnose(schema).errors.length > 0) throw new Error("a long-token schema fails to parse");
  if (engineValidate(file(schema)) > 0) throw new Error("the engine rejects a long-token schema");
}
prismaAst(LONG_STRING);
describe("one long string", () => {
  bench("@parser-kit/prisma parse", () => {
    prismaSchema.parse(LONG_STRING);
  });
  bench("@mrleebo/prisma-ast getSchema", () => {
    prismaAst(LONG_STRING);
  });
  bench("Prisma engine validate", () => {
    engineValidate(file(LONG_STRING));
  });
});
// prisma-ast reads no `/* … */` comment, so it has no row here.
describe("one long block comment", () => {
  bench("@parser-kit/prisma parse", () => {
    prismaSchema.parse(LONG_COMMENT);
  });
  bench("Prisma engine validate", () => {
    engineValidate(file(LONG_COMMENT));
  });
});
