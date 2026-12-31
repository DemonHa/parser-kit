import { ParseError, type Token } from "@parser-kit/core";
import type { Ctx, TT } from "./common";

// Error recovery for `diagnose`. PSL is line-oriented, and so is the engine's recovery: a line it
// can't read is one error, and the next line is read afresh. Two layers resynchronise:
//
//   - a `{ … }` body skips a bad line to its line break, and goes on (`readBody` in `common.ts`);
//   - the top level skips to the next line whose first token starts a block (`root.ts`), so the lines
//     after a bad one that start with something else (a failed header's body, stray `}` lines) are
//     part of that one error.
//
// Each layer records the error with `report`, which returns false under `parse`, so the error is
// rethrown there and `parse` still stops at the first one. A line has at most one error: lexer
// errors met while skipping the rest of a line are dropped.

/** Record `error` for `diagnose`; false under `parse` (or for anything but a `ParseError`), where the caller rethrows it. */
export const report = (ctx: Ctx, error: unknown): boolean => error instanceof ParseError && ctx.report(error);

/** The next token, or null at the end of the input; a lexer error on the way is dropped (the lexer has consumed what it croaked on). */
const peekQuietly = (ctx: Ctx): Token<TT> | null => {
  for (;;) {
    try {
      return ctx.peek();
    } catch (error) {
      if (!(error instanceof ParseError)) throw error;
    }
  }
};

/** Skip to the end of the line: past its line break, or to the end of the input. */
export const skipLine = (ctx: Ctx): void => {
  for (let token = peekQuietly(ctx); token !== null; token = peekQuietly(ctx)) {
    ctx.next();
    if (token.type === "punc" && token.value === "\n") return;
  }
};

/**
 * Skip the rest of the line, then every line until one whose first token passes `startsBlock`, or the
 * end of the input. Lexer errors on the way are dropped.
 */
export const skipToBlock = (ctx: Ctx, startsBlock: (token: Token<TT>) => boolean): void => {
  skipLine(ctx);
  for (let token = peekQuietly(ctx); token !== null; token = peekQuietly(ctx)) {
    if (startsBlock(token)) return;
    if (!(token.type === "punc" && token.value === "\n")) skipLine(ctx);
    else ctx.next();
  }
};
