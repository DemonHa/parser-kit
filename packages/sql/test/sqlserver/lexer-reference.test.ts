// The SQL Server lexer definitions on the current core against the same
// definitions on the published @parser-kit/core 0.3.1: every case lexes to the
// same tokens, positions and errors, under both QUOTED_IDENTIFIER settings,
// with and without the GO reader. The definitions hold readers built by the
// current core, so this covers the lexer engine (reader dispatch, the
// `lastToken` the GO reader reads, punctuation and whitespace).

import { createInputStream, defineLexer, type LexerDef } from "@parser-kit/core";
import * as reference from "@parser-kit/core-0.3.1";
import { describe, expect, it } from "vitest";
import { type LexSide, lexDifference } from "../../../core/test-support/lexer-compare";
import { type SqlserverTokenType, sqlserverLexerDef } from "../../src/sqlserver/lexer";
import { LEXER_CASES } from "./lexer-cases";

const sides = (def: LexerDef<SqlserverTokenType>): [LexSide, LexSide] => [
  { lexer: defineLexer(def), createInputStream },
  {
    lexer: (reference.defineLexer as unknown as typeof defineLexer)(def),
    createInputStream: reference.createInputStream,
  },
];

describe("the SQL Server lexers lex as they did on @parser-kit/core 0.3.1", () => {
  for (const quotedIdentifier of [true, false]) {
    for (const script of [false, true]) {
      it(`with ${JSON.stringify({ quotedIdentifier, script })}: every case`, () => {
        const [ours, theirs] = sides(sqlserverLexerDef({ quotedIdentifier }, { script }));
        expect(LEXER_CASES.length).toBeGreaterThan(30);
        expect(LEXER_CASES.map((text) => lexDifference(text, ours, theirs)).filter(Boolean)).toEqual([]);
      });
    }
  }
});
