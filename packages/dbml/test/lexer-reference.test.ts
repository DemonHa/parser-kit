// The DBML lexer on the current core against the same definition on the
// published @parser-kit/core 0.3.1: every corpus source, malformed ones and a
// generated schema included, lexes to the same tokens, positions and errors.
// The definition holds readers built by the current core, so this covers the
// lexer engine; core's own fuzz (packages/core/src/lexer.fastpath.test.ts)
// covers reader internals.

import { createInputStream, defineLexer } from "@parser-kit/core";
import * as reference from "@parser-kit/core-0.3.1";
import { describe, expect, it } from "vitest";
import { type LexSide, lexDifference } from "../../core/test-support/lexer-compare";
import { generateSchema } from "../bench/generate";
import { DBML_LEXER } from "../src/lexer";
import { CORPUS, MALFORMED } from "./corpus";

describe("the DBML lexer lexes as it did on @parser-kit/core 0.3.1", () => {
  it("every corpus source and a generated schema", () => {
    const ours: LexSide = { lexer: defineLexer(DBML_LEXER), createInputStream };
    const theirs: LexSide = {
      lexer: (reference.defineLexer as unknown as typeof defineLexer)(DBML_LEXER),
      createInputStream: reference.createInputStream,
    };
    const sources = [...CORPUS, ...MALFORMED].map((sample) => sample.dbml);
    sources.push(generateSchema(2000));
    expect(sources.length).toBeGreaterThan(200);
    expect(sources.map((text) => lexDifference(text, ours, theirs)).filter(Boolean)).toEqual([]);
  });
});
