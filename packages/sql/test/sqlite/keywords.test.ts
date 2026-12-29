// Pins the hand-checked keyword data in src/sqlite/keywords.ts (replaced by
// generated lists in L2) and the parse lexer's folding of every keyword.

import { createInputStream } from "@parser-kit/core";
import { describe, expect, it } from "vitest";
import { JOIN_KW, KEYWORDS, NOT_COLUMN_NAMES } from "../../src/sqlite/keywords";
import { createSqliteLexer } from "../../src/sqlite/lexer";

describe("the SQLite keyword data", () => {
  it("lists 147 unique upper-case keywords", () => {
    expect(KEYWORDS).toHaveLength(147);
    expect(new Set(KEYWORDS).size).toBe(147);
    for (const word of KEYWORDS) expect(word).toMatch(/^[A-Z_]+$/);
  });

  it("refuses 58 of them as column names, and lists the seven JOIN_KW words apart", () => {
    expect(NOT_COLUMN_NAMES.size).toBe(58);
    expect(JOIN_KW.size).toBe(7);
    for (const word of [...NOT_COLUMN_NAMES, ...JOIN_KW]) expect(KEYWORDS).toContain(word);
    for (const word of JOIN_KW) expect(NOT_COLUMN_NAMES.has(word)).toBe(false);
  });

  it("are folded to lower case by the parse lexer however they are written", () => {
    const { parseLexer } = createSqliteLexer();
    for (const word of KEYWORDS) {
      const mixed = [...word].map((c, i) => (i % 2 ? c.toLowerCase() : c)).join("");
      const token = parseLexer.tokenize(createInputStream(mixed)).next();
      expect(token, word).toMatchObject({ type: "ident", value: word.toLowerCase() });
    }
  });
});
