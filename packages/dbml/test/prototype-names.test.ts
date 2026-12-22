import { ParseError } from "@parser-kit/core";
import { describe, expect, it } from "vitest";
import { dbml } from "../src/index";

// Words that name `Object.prototype` members (`constructor`, `__proto__`) are
// ordinary words in DBML: a setting, a key or a keyword table must never find
// those members. Each settings context reads them exactly as it reads an
// unknown word of the same length (a run of `o`s): the same verdict, the same error message
// (with the word swapped in), and no crash in `parse` or `diagnose`.
// (`@dbml/core` 13.1.1 itself crashes on `constructor` and `__proto__` here,
// so the differential test can't compare them; see `differential.test.ts`.)

// Identifiers are lowercased before a lookup, so mixed-case spellings reach the
// same members; `toString` and `hasOwnProperty` fold to words no member has.
const WORDS = ["constructor", "__proto__", "Constructor", "__PROTO__", "toString", "hasOwnProperty"];

const CONTEXTS: Record<string, (setting: string) => string> = {
  table: (s) => `Table t [${s}] {\n  id int\n}`,
  column: (s) => `Table t {\n  id int [${s}]\n}`,
  index: (s) => `Table t {\n  id int\n  indexes {\n    id [${s}]\n  }\n}`,
  check: (s) => `Table t {\n  id int\n  checks {\n    \`id > 0\` [${s}]\n  }\n}`,
  ref: (s) => `Ref: a.id > b.id [${s}]`,
  "inline ref": (s) => `Table t {\n  id int [ref: > b.id, ${s}]\n}`,
  "enum value": (s) => `enum e {\n  x [${s}]\n}`,
  "table group": (s) => `TableGroup g [${s}] {\n  a\n}`,
  "sticky note": (s) => `Note n [${s}] {\n  'x'\n}`,
  "table partial": (s) => `TablePartial p [${s}] {\n  id int\n}`,
  "partial column": (s) => `TablePartial p {\n  id int [${s}]\n}`,
  records: (s) => `records t(id) [${s}] {\n  1\n}`,
  dep: (s) => `Dep: a -> b [${s}]`,
  "dep header": (s) => `Dep d [${s}] {\n  a -> b\n}`,
};

/** Every `kind`-discriminated node in a tree, so a setting without a `kind` stands out. */
const settingsOf = (node: unknown, out: unknown[] = []): unknown[] => {
  if (Array.isArray(node)) for (const item of node) settingsOf(item, out);
  else if (node !== null && typeof node === "object") {
    for (const [key, value] of Object.entries(node)) {
      if (key === "settings" && Array.isArray(value)) out.push(...value);
      settingsOf(value, out);
    }
  }
  return out;
};

const outcome = (text: string) => {
  let parsed: string;
  try {
    dbml.parse(text);
    parsed = "ok";
  } catch (error) {
    expect(error).toBeInstanceOf(ParseError);
    const { msg, start } = error as ParseError;
    parsed = `${msg} @${start.row}:${start.col}`;
  }
  const { ast, errors } = dbml.diagnose(text);
  for (const setting of settingsOf(ast)) expect(typeof (setting as { kind?: unknown }).kind).toBe("string");
  return { parsed, errors: errors.map(({ msg, start }) => `${msg} @${start.row}:${start.col}`) };
};

describe("Object.prototype names in settings lists", () => {
  for (const [context, make] of Object.entries(CONTEXTS)) {
    for (const form of ["flag", "key: value"] as const) {
      it(`reads them in a ${context} as an unknown word, as a ${form}`, () => {
        const write = (word: string) => make(form === "flag" ? word : `${word}: 1`);
        // A run of `o`s as long as the word, so positions line up after the swap.
        for (const word of WORDS) {
          const plain = "o".repeat(word.length);
          const expected = outcome(write(plain));
          const swap = (line: string) => line.replaceAll(`"${plain}"`, `"${word}"`);
          const actual = outcome(write(word));
          expect({ word, ...actual }).toEqual({
            word,
            parsed: swap(expected.parsed),
            errors: expected.errors.map(swap),
          });
        }
      });
    }
  }
});
