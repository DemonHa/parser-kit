// Token helpers for the SQLite grammar's rule files, as src/mysql/tokens.ts
// gives MySQL's. The parse-context helpers (`expected`, `expectWord`,
// `eatWord`, …) are copied from src/mysql/tokens.ts while src/shared/ is
// locked; moving both into src/shared/grammar/ is a follow-up (S5).

import { describeFound, type ParseContext, type Token } from "@parser-kit/core";
import { type NamePosition, PARSER_REFUSES } from "./keywords";
import { rawName, type SqliteTokenType } from "./lexer";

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
