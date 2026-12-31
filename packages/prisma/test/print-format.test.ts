// The printer against `prisma format` (the plan's §3.3.4). For every syntax-valid covered document, the
// engine's `format` is asked first whether it only re-lays the document out: its output parses to the
// same tree (spans aside). Where it doesn't (it sorted attributes, moved block attributes, dropped the
// comment after a `{`, rewrote a block comment, added a relation field, …), the document is left out,
// pinned in LEFT_OUT with what `format` changed. On the rest, `stringify` must print what `format`
// prints, byte for byte, apart from the documents an intended difference (FORMAT_DIFFERENCES, listed in
// the README's "Differences from `prisma format`") covers.
//
// `format` is Prisma 6's for a document with a datasource `url` and Prisma 7's otherwise, so each
// document goes to the engine that accepts its datasource (oracle/normalise.ts). The edge-case fixture
// in test/print/ (not a corpus document, so it has no mutants) pins `format`'s output on the layout
// rules the corpus might miss; its pure check runs without the engines. The pinned output is a plain
// file, compared by reading it (no snapshot, so `pnpm test -- -u` never rewrites it from the printer):
// regenerate it from the engines' `format` with `PRISMA_PRINT_FIXTURE_WRITE=1 pnpm exec vitest run
// packages/prisma/test/print-format.test.ts`, which writes it only when both engines agree (that run
// still compares with the old file: run the test again).

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { prismaSchema } from "../src/index";
import { stringify } from "../src/print/index";
import { COVERED } from "./covered";
import { ENGINE_VERSIONS, type EngineVersion, loadEngines } from "./oracle/engines";
import { shape } from "./print-helpers";

/** An intended difference from `format`, on the documents it covers. */
interface FormatDifference {
  id: string;
  reason: string;
  documents: readonly string[];
}

export const FORMAT_DIFFERENCES: readonly FormatDifference[] = [
  {
    id: "F-1",
    reason:
      "A string escape the printer doesn't write (`\\u00e9`, `\\/`): the tree keeps a string's decoded value, not its escapes, so the printer re-encodes it, and `format` writes the string as it was written.",
    documents: ["hand/config-values.prisma"],
  },
  {
    id: "F-2",
    reason:
      "An item on the line of a block's `}` (`} // c`, `} generator g {`): the printer keeps it on that line, and `format` moves it down, which a second `format` then separates with a blank line.",
    documents: [],
  },
  {
    id: "F-3",
    reason:
      "Lone `\\r` line ends: spans count `\\n` only, so the printer sees no blank lines and joins a top-level item onto the `}` before it.",
    documents: [],
  },
];

/** The documents `format` doesn't only re-lay out, with what it changes in them. */
export const LEFT_OUT: ReadonlyMap<string, string> = new Map([
  ["engine-tests/attributes/map/map_must_error_for_relation_fields.prisma", "sorts a field's attributes"],
  ["engine-tests/comments/mixed_line_docs_field_block.prisma", "rewrites a block comment"],
  ["engine-tests/composite_types/index_attributes_on_composite_types.prisma", "sorts block attributes"],
  ["engine-tests/generator/missing_property_value.prisma", "drops the `=` of a property with no value"],
  ["hand/config-comments.prisma", "drops the comment after a `{`, rewrites block comments"],
  ["hand/models-attributes-mysql.prisma", "sorts block attributes"],
  ["hand/models-attributes-postgresql.prisma", "sorts block attributes"],
  ["hand/models-comments.prisma", "drops the comment after a `{`, rewrites block comments"],
  ["hand/resolve-postgresql.prisma", "rewrites a block comment"],
]);

const FIXTURE = join(import.meta.dirname, "print");
const EDGE = readFileSync(join(FIXTURE, "edge-cases.prisma"), "utf8");
const EDGE_FORMATTED = readFileSync(join(FIXTURE, "edge-cases.formatted.prisma"), "utf8");

/** The engine whose `format` a document is compared with. */
const engineFor = (text: string): EngineVersion => (/^\s*url\s*=/m.test(text) ? "6" : "7");

/** True when `formatted` parses to the same tree as `text`, spans aside. */
const relaidOut = (text: string, formatted: string): boolean => {
  try {
    return shape(prismaSchema.parse(formatted)) === shape(prismaSchema.parse(text));
  } catch {
    return false;
  }
};

it("prints the edge-case fixture as format does (pinned)", () => {
  expect(stringify(prismaSchema.parse(EDGE))).toBe(EDGE_FORMATTED);
});

const loaded = loadEngines();

describe.skipIf(!loaded.ok)(
  loaded.ok ? "the engines' format" : `the engines' format (skipped: ${loaded.reason})`,
  () => {
    const engines = loaded.ok ? loaded.engines : (undefined as never);
    const format = (version: EngineVersion, name: string, text: string): string =>
      engines[version].format([[name, text]])[0]![1];

    if (process.env.PRISMA_PRINT_FIXTURE_WRITE === "1") {
      const [six, seven] = ENGINE_VERSIONS.map((version) => format(version, "edge-cases.prisma", EDGE));
      if (six !== seven) throw new Error("The engines' format disagree on the edge-case fixture: not written");
      writeFileSync(join(FIXTURE, "edge-cases.formatted.prisma"), seven!);
    }

    it.each(ENGINE_VERSIONS)(
      "gives the pinned output on the edge-case fixture, which it only re-lays out (%s)",
      (version) => {
        const formatted = format(version, "edge-cases.prisma", EDGE);
        expect(formatted).toBe(EDGE_FORMATTED);
        expect(relaidOut(EDGE, formatted)).toBe(true);
      },
    );

    const documents = COVERED.filter((d) => d.syntaxValid);
    const outcomes = new Map<string, "identical" | "left-out" | string>();
    const mismatches: string[] = [];
    const leftOut: string[] = [];
    for (const { name, text } of documents) {
      const formatted = format(engineFor(text), name, text);
      if (!relaidOut(text, formatted)) {
        leftOut.push(name);
        outcomes.set(name, "left-out");
        continue;
      }
      const printed = stringify(prismaSchema.parse(text));
      const difference = FORMAT_DIFFERENCES.find((d) => d.documents.includes(name));
      if (printed === formatted) outcomes.set(name, difference === undefined ? "identical" : `stale ${difference.id}`);
      else if (difference !== undefined) outcomes.set(name, difference.id);
      else mismatches.push(`${name}:\n--- format\n${formatted}\n--- stringify\n${printed}`);
    }

    it("prints what format prints on every document it only re-lays out", () => {
      expect(mismatches).toEqual([]);
    });

    it("leaves out exactly the documents in LEFT_OUT", () => {
      expect(leftOut).toEqual([...LEFT_OUT.keys()]);
    });

    it("uses every allowlisted document, and each still differs", () => {
      const named = FORMAT_DIFFERENCES.flatMap((d) => d.documents.map((name) => [name, d.id] as const));
      expect(named.map(([name]) => outcomes.get(name))).toEqual(named.map(([, id]) => id));
    });

    it("pins its counts", () => {
      const counts: Record<string, number> = {};
      for (const outcome of outcomes.values()) counts[outcome] = (counts[outcome] ?? 0) + 1;
      expect({ documents: documents.length, ...counts }).toEqual({
        documents: 95,
        identical: 85,
        "F-1": 1,
        "left-out": 9,
      });
    });
  },
);
