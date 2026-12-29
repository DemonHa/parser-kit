// Token helpers for the SQLite grammar's rule files, as src/mysql/tokens.ts
// gives MySQL's. The parse-context helpers (`expected`, `expectWord`,
// `eatWord`, …) are copied from src/mysql/tokens.ts while src/shared/ is
// locked; moving both into src/shared/grammar/ is a follow-up (S5).

import { describeFound, type ParseContext, type Token } from "@parser-kit/core";
import { type NamePosition, PARSER_REFUSES } from "./keywords";
import { previousToken, rawName, type SqliteTokenType } from "./lexer";

export type Ctx = ParseContext<SqliteTokenType>;
export type Tok = Token<SqliteTokenType>;

export const isWord = (tok: Tok | null, ...words: string[]): tok is Tok =>
  tok !== null && tok.type === "ident" && words.includes(tok.value);
export const isPunc = (tok: Tok | null, value: string): tok is Tok =>
  tok !== null && tok.type === "punc" && tok.value === value;
export const isOp = (tok: Tok | null, ...ops: string[]): tok is Tok =>
  tok !== null && tok.type === "op" && ops.includes(tok.value);

/** The text a name token stands for, as written: an unquoted name through `rawName`, a quoted one unquoted. */
export const nameText = (tok: Tok): string => (tok.type === "ident" ? rawName(tok) : tok.value);

export const expected = (ctx: Ctx, what: string): never =>
  ctx.croak(`Expected ${what} but found ${describeFound(ctx.peek())}`);
export const expectWord = (ctx: Ctx, word: string): Tok => {
  if (!isWord(ctx.peek(), word)) return expected(ctx, word.toUpperCase());
  return ctx.next()!;
};
export const expectPunc = (ctx: Ctx, value: string): Tok => {
  if (!isPunc(ctx.peek(), value)) return expected(ctx, `"${value}"`);
  return ctx.next()!;
};
export const eatWord = (ctx: Ctx, word: string): boolean => {
  if (!isWord(ctx.peek(), word)) return false;
  ctx.next();
  return true;
};
export const eatPunc = (ctx: Ctx, value: string): boolean => {
  if (!isPunc(ctx.peek(), value)) return false;
  ctx.next();
  return true;
};

/** Whether a token is a name in `position`: a quoted name, or a word the grammar doesn't refuse there. */
export const isNameIn = (tok: Tok | null, position: NamePosition): tok is Tok =>
  tok !== null &&
  (tok.type === "qident" || (tok.type === "ident" && !PARSER_REFUSES[position].has(tok.value.toUpperCase())));

/**
 * Whether SQLite's tokenizer counts a token as a name when it decides the
 * window keywords (`tokenize.c`'s `getToken`): a quoted name, a string, or a
 * word that isn't a reserved keyword, FILTER or INDEXED. The oracle's
 * `window` position records exactly the words it doesn't count.
 */
export const nameLike = (tok: Tok | null): boolean =>
  tok !== null &&
  (tok.type === "string" ||
    tok.type === "qident" ||
    (tok.type === "ident" && !PARSER_REFUSES.window.has(tok.value.toUpperCase())));

/**
 * Whether the word at the cursor is one of the window keywords, as SQLite's
 * tokenizer decides them (`analyzeWindowKeyword` and friends): OVER right
 * after `)` and before `(` or a name-like token, FILTER right after `)` and
 * before `(`, WINDOW before a name-like token and AS. Anywhere else each is a
 * plain name. Comments don't count (the parse stream has none).
 */
export const windowKeyword = (ctx: Ctx): boolean => {
  const tok = ctx.peek();
  if (tok === null || tok.type !== "ident") return false;
  switch (tok.value) {
    case "over": {
      const next = ctx.peekAhead(1);
      return isPunc(previousToken(tok) ?? null, ")") && (isPunc(next, "(") || nameLike(next));
    }
    case "filter":
      return isPunc(previousToken(tok) ?? null, ")") && isPunc(ctx.peekAhead(1), "(");
    case "window":
      return nameLike(ctx.peekAhead(1)) && isWord(ctx.peekAhead(2), "as");
    default:
      return false;
  }
};

/**
 * Whether the token at the cursor is a name in `position` (a quoted name, or
 * a word the grammar doesn't refuse there) and not a window keyword there.
 * Every reader that takes a bare word as a name asks this, not `isNameIn`
 * (a test holds grammar.ts, tables.ts, select.ts and session.ts to it).
 */
export const nameAt = (ctx: Ctx, position: NamePosition): boolean =>
  isNameIn(ctx.peek(), position) && !windowKeyword(ctx);
