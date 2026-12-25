// The SQL lexers on the current core against the same definitions on the
// published @parser-kit/core 0.3.1: every corpus, parity, battery and pg_dump
// source lexes to the same tokens, positions and errors. The definitions hold
// readers built by the current core, so this covers the lexer engine; core's
// own fuzz (packages/core/src/lexer.fastpath.test.ts) covers reader internals.

import { createInputStream, defineLexer } from "@parser-kit/core";
import * as reference from "@parser-kit/core-0.3.1";
import { describe, expect, it } from "vitest";
import { type LexSide, lexDifference } from "../../core/test-support/lexer-compare";
import { SQL_LEXER, SQL_SCRIPT_LEXER } from "../src/postgres/lexer";
import { CORPUS } from "./corpus";
import { COMMENT_CASES, DUMPS } from "./format-cases";
import { LEXER_EDGE_CASES, MALFORMED, MULTI_LINE, SUPPLEMENTAL } from "./parity-corpus";
import { PG_BATTERY } from "./pg-coverage";

const SOURCES = [
  ...new Set([
    ...CORPUS.map((sample) => sample.sql),
    ...SUPPLEMENTAL,
    ...MULTI_LINE,
    ...LEXER_EDGE_CASES,
    ...MALFORMED,
    ...PG_BATTERY.map((row) => row.sql),
    ...COMMENT_CASES,
    ...DUMPS,
  ]),
];

const sides = (def: Parameters<typeof defineLexer>[0]): [LexSide, LexSide] => [
  { lexer: defineLexer(def), createInputStream },
  {
    lexer: (reference.defineLexer as unknown as typeof defineLexer)(def),
    createInputStream: reference.createInputStream,
  },
];

describe("the SQL lexers lex as they did on @parser-kit/core 0.3.1", () => {
  for (const [name, def] of [
    ["sqlLexer", SQL_LEXER],
    ["sqlScriptLexer", SQL_SCRIPT_LEXER],
  ] as const) {
    it(`${name}: every source`, () => {
      const [ours, theirs] = sides(def);
      expect(SOURCES.length).toBeGreaterThan(900);
      expect(SOURCES.map((text) => lexDifference(text, ours, theirs)).filter(Boolean)).toEqual([]);
    });
  }
});
