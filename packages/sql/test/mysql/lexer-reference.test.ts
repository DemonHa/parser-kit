// The MySQL lexer definitions on the current core against the same definitions
// on the published @parser-kit/core 0.3.1: every case lexes to the same tokens,
// positions and errors, for each pair of lexing flags. The definitions hold
// readers built by the current core, so this covers the lexer engine (modes,
// transitions, trivia, reader dispatch). The end-of-input check for an open
// versioned comment wraps the lexer and is not part of a definition;
// `lexer.test.ts` covers it.

import { createInputStream, defineLexer, type LexerDef } from "@parser-kit/core";
import * as reference from "@parser-kit/core-0.3.1";
import { describe, expect, it } from "vitest";
import { type LexSide, lexDifference } from "../../../core/test-support/lexer-compare";
import { type MysqlTokenType, mysqlLexerDef } from "../../src/mysql/lexer";
import { LEXER_CASES } from "./lexer-cases";

const sides = (def: LexerDef<MysqlTokenType>): [LexSide, LexSide] => [
  { lexer: defineLexer(def), createInputStream },
  {
    lexer: (reference.defineLexer as unknown as typeof defineLexer)(def),
    createInputStream: reference.createInputStream,
  },
];

describe("the MySQL lexers lex as they did on @parser-kit/core 0.3.1", () => {
  for (const ansiQuotes of [false, true]) {
    for (const noBackslashEscapes of [false, true]) {
      it(`with ${JSON.stringify({ ansiQuotes, noBackslashEscapes })}: every case`, () => {
        const [ours, theirs] = sides(mysqlLexerDef({ ansiQuotes, noBackslashEscapes }));
        expect(LEXER_CASES.length).toBeGreaterThan(25);
        expect(LEXER_CASES.map((text) => lexDifference(text, ours, theirs)).filter(Boolean)).toEqual([]);
      });
    }
  }
});
