// Token helpers shared by the MySQL grammar's rule files (`grammar.ts` for
// expressions, `select.ts` for queries, `tables.ts` for CREATE TABLE and
// CREATE INDEX).

import { describeFound, type ParseContext, type Token } from "@parser-kit/core";
import { INTRODUCER_CHARSETS, KEYWORDS_BOTH, NEVER_NAMES } from "./keywords";
import { type MysqlTokenType, rawName } from "./lexer";

export type Ctx = ParseContext<MysqlTokenType>;
export type Tok = Token<MysqlTokenType>;

export const isWord = (tok: Tok | null, ...words: string[]): tok is Tok =>
  tok !== null && tok.type === "ident" && words.includes(tok.value);
export const isPunc = (tok: Tok | null, value: string): tok is Tok =>
  tok !== null && tok.type === "punc" && tok.value === value;
export const isOp = (tok: Tok | null, ...ops: string[]): tok is Tok =>
  tok !== null && tok.type === "op" && ops.includes(tok.value);

export const expected = (ctx: Ctx, what: string): never =>
  ctx.croak(`Expected ${what} but found ${describeFound(ctx.peek())}`);
export const expectWord = (ctx: Ctx, word: string): Tok => {
  const tok = ctx.peek();
  if (!isWord(tok, word)) return expected(ctx, word.toUpperCase());
  return ctx.next()!;
};
export const expectPunc = (ctx: Ctx, value: string): Tok => {
  const tok = ctx.peek();
  if (!isPunc(tok, value)) return expected(ctx, `"${value}"`);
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

/** A name: a backticked name, or a word no version of MySQL refuses as one (no character-set introducer). */
export const isNameToken = (tok: Tok | null): tok is Tok =>
  tok !== null &&
  (tok.type === "qident" || (tok.type === "ident" && !NEVER_NAMES.has(tok.value.toUpperCase()) && !isIntroducer(tok)));
/** The text a name token stands for, as written. */
export const nameText = (tok: Tok): string => (tok.type === "ident" ? rawName(tok) : tok.value);
export const readName = (ctx: Ctx, what = "a name"): string => {
  const tok = ctx.peek();
  if (!isNameToken(tok)) return expected(ctx, what);
  return nameText(ctx.next()!);
};
/** MySQL's IDENT_sys: a backticked name or a plain word that is no keyword (`ngram`, `4M`, not `comment`). */
export const readIdentSys = (ctx: Ctx, what: string): string => {
  const tok = ctx.peek();
  if (
    tok === null ||
    !(
      tok.type === "qident" ||
      (tok.type === "ident" && !KEYWORDS_BOTH.has(tok.value.toUpperCase()) && !isIntroducer(tok))
    )
  ) {
    return expected(ctx, what);
  }
  return nameText(ctx.next()!);
};
/** After a dot every word is a name, reserved or not (`t.select`). */
export const readPartAfterDot = (ctx: Ctx): string => {
  const tok = ctx.peek();
  if (tok === null || (tok.type !== "ident" && tok.type !== "qident")) return expected(ctx, "a name");
  return nameText(ctx.next()!);
};
/** Whether a token can be a charset or collation name (MySQL's `ident_or_text | BINARY`): not a reserved word. */
export const isCharsetNameToken = (tok: Tok | null): tok is Tok =>
  tok !== null &&
  (tok.type === "string" || (tok.type === "ident" && tok.value === "binary") || isNameToken(tok as Tok | null));
/** A charset or collation name: a name or a string (`utf8mb4`, `'utf8mb4'`), or BINARY; no reserved word. */
export const readCharsetName = (ctx: Ctx): string => {
  const tok = ctx.peek();
  if (isCharsetNameToken(tok)) {
    ctx.next();
    return tok.type === "ident" ? rawName(tok) : tok.value;
  }
  return expected(ctx, "a character set or collation name");
};
export const readNumber = (ctx: Ctx): string => {
  const tok = ctx.peek();
  if (tok === null || tok.type !== "number") return expected(ctx, "a number");
  return ctx.next()!.value;
};

/** Whether an ident token is a character-set introducer (`_utf8mb4`), which is never a name. */
export const isIntroducer = (tok: Tok | null): boolean =>
  tok !== null && tok.type === "ident" && tok.value.startsWith("_") && INTRODUCER_CHARSETS.has(tok.value.slice(1));

/** `X'41'` against `0x41` (and `b'1'` against `0b1`): the token's width tells them apart. */
export const literalForm = (tok: Tok): "quoted" | "prefixed" =>
  tok.position.end.col - tok.position.start.col === tok.value.length + 3 ? "quoted" : "prefixed";
