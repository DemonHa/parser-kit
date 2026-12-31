// The Prisma lexer on the current core against the same definition on the published
// @parser-kit/core 0.3.1: every corpus file (models included: the lexer covers the whole language),
// the malformed inputs and a few lexical edge cases lex to the same tokens, positions and errors. The
// definition holds readers built by the current core, so this covers the lexer engine; core's own
// fuzz (packages/core/src/lexer.fastpath.test.ts) covers reader internals.

import { createInputStream, defineLexer } from "@parser-kit/core";
import * as reference from "@parser-kit/core-0.3.1";
import { describe, expect, it } from "vitest";
import { type LexSide, lexDifference } from "../../core/test-support/lexer-compare";
import { prismaLexerDef } from "../src/lexer";
import { CORPUS, schemaFiles } from "./corpus/corpus";
import { MALFORMED } from "./malformed";

const EDGES = [
  "a\r\nb\rc\n",
  "𝒜b ключ my-field 1abc -1.5 1.5.6 a.1.5",
  '"\\u00e9\\ud83d\\ude00" "a\\qb" "\\u00e"',
  "/// doc\n//// four\n/* a\n b */ // c\r\n",
  "\u00a0\u3000\t{}()[],:=?.@@@",
];

describe("the Prisma lexer lexes as it does on @parser-kit/core 0.3.1", () => {
  it("every corpus file, the malformed inputs and the edge cases", () => {
    const ours: LexSide = { lexer: defineLexer(prismaLexerDef()), createInputStream };
    const theirs: LexSide = {
      lexer: (reference.defineLexer as unknown as typeof defineLexer)(prismaLexerDef()),
      createInputStream: reference.createInputStream,
    };
    const sources = [
      ...CORPUS.flatMap((entry) => schemaFiles(entry).map(([, text]) => text)),
      ...MALFORMED.map((sample) => sample.text),
      ...EDGES,
    ];
    expect(sources.length).toBeGreaterThan(100);
    expect(sources.map((text) => lexDifference(text, ours, theirs)).filter(Boolean)).toEqual([]);
  });
});
