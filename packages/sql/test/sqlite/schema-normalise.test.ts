// Pins the schema check's declared normalisation (schema-normalise.ts) with
// no engine: which differences between a declared type or default and its
// printed form count, and which don't.

import { describe, expect, it } from "vitest";
import { defaultForm, normaliseType } from "./schema-normalise";

describe("normaliseType", () => {
  it("compares a type by its words and sizes, not its spelling", () => {
    expect(normaliseType("int(+1,-2)")).toBe(normaliseType("INT(+1, -2)"));
    expect(normaliseType("varchar ( 10 )")).toBe(normaliseType("VARCHAR(10)"));
    expect(normaliseType('"weird type" (1, 2)')).toBe(normaliseType('"weird type"(1, 2)'));
    expect(normaliseType("int(0x10)")).toBe(normaliseType("int(16)"));
    expect(normaliseType(null)).toBe("");
    // A dequoted type that no longer lexes is compared as text.
    expect(normaliseType('a"b')).toBe(JSON.stringify({ text: 'a"b' }));
  });

  it("still tells different types apart", () => {
    expect(normaliseType("int(1)")).not.toBe(normaliseType("int(-1)"));
    expect(normaliseType("int")).not.toBe(normaliseType("integer"));
    expect(normaliseType("big int")).not.toBe(normaliseType("bigint"));
    expect(normaliseType("int(1, 2)")).not.toBe(normaliseType("int(1)"));
  });
});

describe("defaultForm", () => {
  it("evaluates a default with one fixed value", () => {
    expect(defaultForm("(1+2)")).toEqual({ evaluate: "(1+2)" });
    expect(defaultForm("1 + 2")).toEqual({ evaluate: "1 + 2" });
    expect(defaultForm("-'x'")).toEqual({ evaluate: "-'x'" });
    expect(defaultForm(null)).toBeNull();
  });

  it("compares any other default by its tree, spacing aside", () => {
    expect(defaultForm("CURRENT_TIMESTAMP")).toEqual(defaultForm("current_timestamp"));
    expect(defaultForm("abs( - 1)")).toEqual(defaultForm("abs(-1)"));
    expect(defaultForm("abc")).not.toEqual(defaultForm('"abc"'));
    expect(defaultForm("random()")).toHaveProperty("tree");
  });
});
