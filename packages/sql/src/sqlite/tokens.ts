// Token helpers for the SQLite grammar's rule files (from L3 on), as
// src/mysql/tokens.ts gives MySQL's. The parse-context helpers (`expected`,
// `expectWord`, `eatWord`, …) come with their first user, the grammar, and so
// do the name rules (which keywords a position takes, from `keywords.ts`).

import type { Token } from "@parser-kit/core";
import { rawName, type SqliteTokenType } from "./lexer";

export type Tok = Token<SqliteTokenType>;

export const isWord = (tok: Tok | null, ...words: string[]): tok is Tok =>
  tok !== null && tok.type === "ident" && words.includes(tok.value);
export const isPunc = (tok: Tok | null, value: string): tok is Tok =>
  tok !== null && tok.type === "punc" && tok.value === value;
export const isOp = (tok: Tok | null, ...ops: string[]): tok is Tok =>
  tok !== null && tok.type === "op" && ops.includes(tok.value);

/** The text a name token stands for, as written: an unquoted name through `rawName`, a quoted one unquoted. */
export const nameText = (tok: Tok): string => (tok.type === "ident" ? rawName(tok) : tok.value);
