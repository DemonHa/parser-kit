import { ParseError, type Token } from "@parser-kit/core";
import type { Ctx, TT } from "./common";

// Error recovery for `diagnose`. PSL is line-oriented, and so is the engine's recovery: a line it
// can't read is one error, and the next line is read afresh. Two layers resynchronise:
//
//   - a `{ … }` body skips a bad line to its line break, and goes on (`readBody` in `common.ts`);
//   - the top level skips to the next line whose first token starts a block (`root.ts`), so the lines
//     after a bad one that start with something else (a failed header's body, stray `}` lines) are
//     part of that one error. After a bad line that leaves a `{` open (`model A B {`, `foo {`), its
//     body is part of the error too: up to the line that starts with `}`, a block keyword resumes only
//     at the very start of its line, so an indented field named `type` or `model` starts nothing
//     (`skipToBlock`). The engine reads an unknown `foo { … }` block as one error, but a failed
//     header's body line by line (an error per line, and an indented `type T {` block as a block);
//     skipping that body keeps one error instead of a cascade, and the first error is the engine's.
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

/**
 * Skip to the end of the line: past its line break, or to the end of the input. `brace` says whether
 * the line left a `{` open (`model A B {`, but not `model A B { }`).
 */
const skipRest = (ctx: Ctx): { brace: boolean; lineBreak: Token<TT> | null } => {
  let depth = 0;
  for (let token = peekQuietly(ctx); token !== null; token = peekQuietly(ctx)) {
    ctx.next();
    if (token.type === "punc" && token.value === "\n") return { brace: depth > 0, lineBreak: token };
    if (token.type === "punc" && token.value === "{") depth++;
    else if (token.type === "punc" && token.value === "}" && depth > 0) depth--;
  }
  return { brace: depth > 0, lineBreak: null };
};

/** Skip to the end of the line: past its line break, or to the end of the input. */
export const skipLine = (ctx: Ctx): void => {
  skipRest(ctx);
};

/**
 * Whether `token` starts its line with no space before it: right after a line-break token. Read from
 * the line break, not from rows: a lone `\r` ends a line without starting a row (see AGENTS.md).
 */
const startsLine = (token: Token<TT>, lineBreak: Token<TT> | null): boolean =>
  lineBreak !== null &&
  (token.position.start.col === 0 ||
    (token.position.start.row === lineBreak.position.end.row &&
      token.position.start.col === lineBreak.position.end.col));

/**
 * Skip the rest of the line, then every line until one whose first token passes `startsBlock`, or the
 * end of the input. Lexer errors on the way are dropped.
 *
 * When the bad line left a `{` open (a failed header, `model A B {`, or an unknown block, `foo {`), its body
 * is part of the error: up to the line that starts with `}`, a block keyword resumes only where it
 * starts its line with no space before it, so an indented field named `type`, `model` or `view` in that
 * body doesn't start a block. The engine reads an unknown `foo { … }` block as one error, as this does,
 * but a failed header's body line by line; skipping it keeps one error instead of a cascade, and the
 * first error stays the engine's.
 */
export const skipToBlock = (ctx: Ctx, startsBlock: (token: Token<TT>) => boolean): void => {
  const first = skipRest(ctx);
  let inBody = first.brace;
  let lineBreak = first.lineBreak;
  for (let token = peekQuietly(ctx); token !== null; token = peekQuietly(ctx)) {
    if (startsBlock(token) && (!inBody || startsLine(token, lineBreak))) return;
    if (token.type === "punc" && token.value === "\n") {
      lineBreak = ctx.next()!;
      continue;
    }
    if (inBody && token.type === "punc" && token.value === "}") {
      // The body's end: what follows on its line is read afresh (`} model B {`).
      ctx.next();
      inBody = false;
      continue;
    }
    lineBreak = skipRest(ctx).lineBreak;
  }
};
