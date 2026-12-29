// Token helpers for the SQLite grammar's rule files (from L3 on), as
// src/mysql/tokens.ts gives MySQL's. Name rules (which keywords a position
// takes) come with the grammar, from `keywords.ts`.

import { describeFound, type ParseContext, type Token } from "@parser-kit/core";
import { rawName, type SqliteTokenType } from "./lexer";

export type Ctx = ParseContext<SqliteTokenType>;
export type Tok = Token<SqliteTokenType>;

export const isWord = (tok: Tok | null, ...words: string[]): tok is Tok =>
  tok !== null && tok.type === "ident" && words.includes(tok.value);
export const isPunc = (tok: Tok | null, value: string): tok is Tok =>
  tok !== null && tok.type === "punc" && tok.value === value;
export const isOp = (tok: Tok | null, ...ops: string[]): tok is Tok =>
  tok !== null && tok.type === "op" && ops.includes(tok.value);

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

/** The text a name token stands for, as written: an unquoted name through `rawName`, a quoted one unquoted. */
export const nameText = (tok: Tok): string => (tok.type === "ident" ? rawName(tok) : tok.value);
