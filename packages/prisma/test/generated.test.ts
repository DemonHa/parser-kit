// The generated schema the large benches time (bench/generate.ts), held to what the benches assume:
// it parses and resolves cleanly here, both engines accept it, it is laid out as `prisma format` lays
// it out, and `withErrors` adds exactly the syntax errors it means to, on the lines both engines report.
// The plan's "one acceptance check" on the generated schema; the DMMF differential leaves it out
// (get_dmmf takes seconds on it).

import { describe, expect, it } from "vitest";
import { generateSchema, withErrors } from "../bench/generate";
import { prismaSchema } from "../src/index";
import { stringify } from "../src/print/index";
import { resolve } from "../src/resolve/index";
import { ask, ENGINE_VERSIONS, loadEngines } from "./oracle/engines";

const SCHEMA = generateSchema(1_000);
const BROKEN = withErrors(SCHEMA, 10);
/** The lines `withErrors` inserts: each right after every 10th `model ` line, 1-based in its output. */
const insertedLines = (broken: string): number[] => {
  const lines: number[] = [];
  let models = 0;
  broken.split("\n").forEach((line, i) => {
    if (line.startsWith("model ") && ++models % 10 === 0) lines.push(i + 2);
  });
  return lines;
};

describe("the generated bench schema", () => {
  it("parses and resolves with no error or warning", () => {
    const { errors, warnings } = resolve(prismaSchema.parse(SCHEMA));
    expect([...errors, ...warnings]).toEqual([]);
    // The largest size the benches time, on our side.
    const large = generateSchema(17_000);
    expect(prismaSchema.diagnose(large).errors).toEqual([]);
    const resolved = resolve(prismaSchema.parse(large));
    expect([...resolved.errors, ...resolved.warnings]).toEqual([]);
  });

  it("is laid out as the printer (and prisma format) lays it out", () => {
    expect(stringify(prismaSchema.parse(SCHEMA))).toBe(SCHEMA);
  });

  it("gets one syntax error per 10 models from withErrors, on the inserted lines", () => {
    const lines = insertedLines(BROKEN);
    expect(lines.length).toBeGreaterThan(0);
    expect(prismaSchema.diagnose(BROKEN).errors.map((e) => e.start.row)).toEqual(lines);
  });

  const loaded = loadEngines();
  const skipped = loaded.ok ? "" : ` (skipped: ${loaded.reason})`;
  it.skipIf(!loaded.ok)(`is accepted by both engines, and formatted as it is${skipped}`, () => {
    if (!loaded.ok) throw new Error(loaded.reason);
    for (const version of ENGINE_VERSIONS)
      expect(ask(loaded.engines[version], [["schema.prisma", SCHEMA]])).toEqual([]);
    expect(loaded.engines["7"].format([["schema.prisma", SCHEMA]])).toEqual([["schema.prisma", SCHEMA]]);
  });

  it.skipIf(!loaded.ok)(`gets from withErrors the errors both engines report, line for line${skipped}`, () => {
    if (!loaded.ok) throw new Error(loaded.reason);
    const lines = insertedLines(BROKEN);
    for (const version of ENGINE_VERSIONS)
      expect(ask(loaded.engines[version], [["schema.prisma", BROKEN]]).map((e) => e.line)).toEqual(lines);
  });
});
