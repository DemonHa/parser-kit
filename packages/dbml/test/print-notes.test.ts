import { describe, expect, it } from "vitest";
import type { StringValue } from "../src/ast";
import { dbml } from "../src/index";
import { stringify } from "../src/print/index";
import { dedentNote } from "../src/text";
import { reasonOf, shape } from "./print-helpers";

// Note values are dedented on reading, so the printer writes a note value only
// when dedent gives it back unchanged, and throws `note-dedent` otherwise.
// An index's `note:` and a sticky note's custom `note:` property aren't
// dedented, so any value prints there. A seeded generator, so a failure
// reproduces.

const MARK = "NOTE";

// Every string spelled NOTE in a template is the value under test.
const DEDENTED = [
  "Table t {\n id int\n Note: 'NOTE'\n}",
  "Table t {\n id int\n Note {\n  'NOTE'\n }\n}",
  "Table t [note: 'NOTE'] {\n id int [note: 'NOTE']\n}",
  "Enum e {\n a [note: 'NOTE']\n}",
  "Ref: a.b > c.d [note: 'NOTE']",
  "TableGroup g [note: 'NOTE'] {\n Note: 'NOTE'\n}",
  "TablePartial p [note: 'NOTE'] {\n id int\n}",
  "Project {\n Note: 'NOTE'\n}",
  "Note n {\n 'NOTE'\n}",
  "Dep d [note: 'NOTE']: a -> b [note: 'NOTE']",
  "Dep d {\n a -> b [note: 'NOTE']\n Note: 'NOTE'\n Note {\n  'NOTE'\n }\n}",
];
const KEPT = [
  "Table t {\n id int\n indexes {\n  id [note: 'NOTE']\n }\n}",
  "Note n [note: 'NOTE'] {\n 'x'\n}",
  "Metadata Table t {\n note: 'NOTE'\n}",
];

const FIXED = ["  x", "\nx", "x\n", "  ", "\n  ", "", "a\n\n  b\n", "x", "  a\n b", "\ta\n\tb", "'''", "a'", "\\", "`"];

const generated = (): string[] => {
  const alphabet = ["a", " ", "\t", "\n", "\r", "'", "\\", "`"];
  let seed = 20261225;
  const random = (below: number) => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    return (seed >>> 16) % below;
  };
  const out: string[] = [];
  for (let n = 0; n < 150; n++) {
    let text = "";
    const length = random(15);
    for (let i = 0; i < length; i++) text += alphabet[random(alphabet.length)];
    out.push(text);
  }
  return out;
};

const VALUES = [...FIXED, ...generated()];
const FLAGS: Partial<StringValue>[] = [{}, { multiline: true }, { doubleQuoted: true }];
const OPTIONS = [{}, { indent: "\t" }, { indent: 0 }];

const fill = (node: any, make: () => StringValue): any => {
  if (Array.isArray(node)) return node.map((child) => fill(child, make));
  if (node === null || typeof node !== "object") return node;
  if (node.kind === "string" && node.value === MARK) return make();
  return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, fill(v, make)]));
};

const check = (template: string, dedented: boolean): string[] => {
  const parsed = dbml.parse(template);
  const problems: string[] = [];
  for (const value of VALUES) {
    for (const flags of FLAGS) {
      const tree = fill(parsed, () => ({ kind: "string", value, ...flags }) as StringValue);
      for (const options of OPTIONS) {
        const label = `${JSON.stringify(value)} ${JSON.stringify(flags)} ${JSON.stringify(options)}`;
        if (dedented && dedentNote(value) !== value) {
          const reason = reasonOf(() => stringify(tree, options));
          if (reason !== "note-dedent") problems.push(`${label}: expected note-dedent, got ${reason}`);
          continue;
        }
        const text = stringify(tree, options);
        try {
          if (shape(dbml.parse(text)) !== shape(tree)) problems.push(`${label}: reads back differently\n${text}`);
        } catch (error) {
          problems.push(`${label}: doesn't parse back: ${String(error)}\n${text}`);
        }
      }
    }
  }
  return problems;
};

describe("note values round-trip through dedent", () => {
  it.each(DEDENTED)("prints a value dedent gives back, and throws otherwise, in %j", (template) => {
    expect(check(template, true)).toEqual([]);
  });

  it.each(KEPT)("prints every value where notes aren't dedented, in %j", (template) => {
    expect(check(template, false)).toEqual([]);
  });

  it("covers both outcomes", () => {
    expect(VALUES.some((v) => dedentNote(v) === v)).toBe(true);
    expect(VALUES.some((v) => dedentNote(v) !== v)).toBe(true);
  });
});
