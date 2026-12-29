// The SQLite lexer definition on the current core against the same definition
// on the published @parser-kit/core 0.3.1: every case lexes to the same tokens,
// positions and errors. The definition holds readers built by the current
// core, so this covers the lexer engine (reader dispatch, punctuation, trivia).

import { createInputStream, defineLexer, type LexerDef } from "@parser-kit/core";
import * as reference from "@parser-kit/core-0.3.1";
import { describe, expect, it } from "vitest";
import { type LexSide, lexDifference } from "../../../core/test-support/lexer-compare";
import { type SqliteTokenType, sqliteLexerDef } from "../../src/sqlite/lexer";
import { LEXER_CASES, LEXER_ONLY } from "./lexer-cases";

const sides = (def: LexerDef<SqliteTokenType>): [LexSide, LexSide] => [
  { lexer: defineLexer(def), createInputStream },
  {
    lexer: (reference.defineLexer as unknown as typeof defineLexer)(def),
    createInputStream: reference.createInputStream,
  },
];

describe("the SQLite lexer lexes as it did on @parser-kit/core 0.3.1", () => {
  it("every case", () => {
    const [ours, theirs] = sides(sqliteLexerDef());
    const cases = [...LEXER_CASES, ...LEXER_ONLY];
    expect(cases.length).toBeGreaterThan(25);
    expect(cases.map((text) => lexDifference(text, ours, theirs)).filter(Boolean)).toEqual([]);
  });
});
