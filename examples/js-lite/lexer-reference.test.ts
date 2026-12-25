// The js-lite lexer on the current core against the same definition on the
// published @parser-kit/core 0.3.1, over the parity corpus and malformed list
// (read from the goldens, which record each source).

import { readFileSync } from "node:fs";
import { createInputStream, defineLexer } from "@parser-kit/core";
import * as reference from "@parser-kit/core-0.3.1";
import { describe, expect, it } from "vitest";
import { type LexSide, lexDifference } from "../../packages/core/test-support/lexer-compare";
import { JS_LEXER } from "./lexer";

const sourcesOf = (file: string): string[] =>
  (JSON.parse(readFileSync(new URL(file, import.meta.url), "utf8")) as { source: string }[]).map((e) => e.source);

describe("the js-lite lexer lexes as it did on @parser-kit/core 0.3.1", () => {
  it("every parity source", () => {
    const ours: LexSide = { lexer: defineLexer(JS_LEXER), createInputStream };
    const theirs: LexSide = {
      lexer: (reference.defineLexer as unknown as typeof defineLexer)(JS_LEXER),
      createInputStream: reference.createInputStream,
    };
    const sources = [...sourcesOf("./parity.ast.golden.json"), ...sourcesOf("./parity.diagnostics.golden.json")];
    expect(sources.length).toBeGreaterThan(30);
    expect(sources.map((text) => lexDifference(text, ours, theirs)).filter(Boolean)).toEqual([]);
  });
});
