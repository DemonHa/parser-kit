// Test support, not built or published (outside src/): runs one text through
// two lexers, each on a stream from its own core, and says where their token
// streams differ. The differential tests compare the current lexer with the
// published @parser-kit/core-0.3.1 this way, so a speed-up that changes a
// token, a position or an error shows as a difference.

import { isDeepStrictEqual } from "node:util";

/** A lexer and the `createInputStream` of the core it came from. */
export interface LexSide {
  lexer: { tokenize(input: any): { next(): unknown } };
  createInputStream(text: string): unknown;
}

/** Everything a lexer produces for `text`: its tokens, and the error it stopped at, if any. */
export interface LexOutcome {
  tokens: unknown[];
  error?: { message: string; start: unknown; end: unknown };
}

export const lexAll = (side: LexSide, text: string): LexOutcome => {
  const tokens: unknown[] = [];
  try {
    const stream = side.lexer.tokenize(side.createInputStream(text));
    for (let token = stream.next(); token !== null; token = stream.next()) tokens.push(token);
    return { tokens };
  } catch (error) {
    const e = error as { message: string; start?: unknown; end?: unknown };
    return { tokens, error: { message: e.message, start: e.start, end: e.end } };
  }
};

/** Where the two sides first differ on `text`, or undefined when they agree on everything. */
export const lexDifference = (text: string, ours: LexSide, reference: LexSide): string | undefined => {
  const a = lexAll(ours, text);
  const b = lexAll(reference, text);
  if (isDeepStrictEqual(a, b)) return undefined;
  const at = a.tokens.findIndex((token, i) => !isDeepStrictEqual(token, b.tokens[i]));
  const index = at === -1 ? Math.min(a.tokens.length, b.tokens.length) : at;
  return [
    `differ on ${JSON.stringify(text.slice(0, 200))} at token ${index}:`,
    `  ours:      ${JSON.stringify(a.tokens[index] ?? a.error ?? "end")}`,
    `  reference: ${JSON.stringify(b.tokens[index] ?? b.error ?? "end")}`,
  ].join("\n");
};
