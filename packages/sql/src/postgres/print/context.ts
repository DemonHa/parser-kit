// What every PostgreSQL printer module shares: the options of the call in
// progress and the lexical rules for writing keywords, names and strings. It
// also re-exports the dialect-neutral doc helpers and `NotPrintableError`
// from `src/shared/print/`, so the family modules import them from here.
//
// The options live in module state for the duration of one `stringify` call
// (set and restored by `withOptions`), so the printers stay plain functions of
// a node and need no options argument threaded through every handler.
import { quoting } from "@parser-kit/core/print";

export {
  clause,
  commaList,
  firstChar,
  firstText,
  lastText,
  mayOpenWithParen,
  parenList,
  parens,
  words,
} from "../../shared/print/docs";
export { NotPrintableError } from "../../shared/print/errors";

import { CONFIG_RESERVED_WORDS, KEYWORD_TYPE_NAMES, NON_TYPE_NAME_KEYWORDS, RESERVED } from "../grammar";

export interface StringifyOptions {
  /**
   * Target line width. Default `Infinity`: every statement on one line. A
   * number lays the output out to fit it where it can (`80` for readable SQL).
   */
  width?: number;
  /** One indentation level when the output breaks: a number of spaces or a string. Default 2. */
  indent?: number | string;
  /** How keywords are written. Default `"upper"`. Names are never re-cased. */
  keywordCase?: "upper" | "lower";
  /**
   * `"minimal"` (default) quotes a name only when it must be (not a lower-case
   * word, or a reserved one); `"always"` quotes every table, column and alias
   * name. Function and type names stay minimal either way: quoting one can
   * change what it means (`int` is `int4`, `"int"` is looked up as written).
   */
  identifierQuote?: "minimal" | "always";
  /**
   * The `;` after statements, when printing statements: after every one
   * (`"always"`, default), only between them (`"between"`), or none (`"never"`;
   * several statements printed so no longer parse back as one text).
   */
  semicolons?: "always" | "between" | "never";
  /**
   * `"standard"` (default) writes every string as `'…'`, the reading of a
   * server with `standard_conforming_strings = on`. `"escape"` writes one that
   * holds a backslash or a control character as `E'…'` instead, which every
   * server reads the same way.
   */
  strings?: "standard" | "escape";
}

const state = {
  lower: false,
  always: false,
  escape: false,
  routine: false,
};

/** Runs `print` with `options` in effect, restoring the previous ones after (calls may nest). */
export const withOptions = <T>(options: StringifyOptions | undefined, print: () => T): T => {
  const saved = { lower: state.lower, always: state.always, escape: state.escape };
  state.lower = options?.keywordCase === "lower";
  state.always = options?.identifierQuote === "always";
  state.escape = options?.strings === "escape";
  try {
    return print();
  } finally {
    state.lower = saved.lower;
    state.always = saved.always;
    state.escape = saved.escape;
  }
};

/**
 * Runs `print` for a CREATE [OR REPLACE] FUNCTION / PROCEDURE statement. psql
 * (and `parseScript`) counts every bare `begin` outside parentheses in one as
 * opening a `BEGIN ATOMIC` body, whose `;`s don't end the statement, so a name
 * `begin` is quoted there, or the statements after it would be split wrongly.
 */
export const inRoutineStatement = <T>(print: () => T): T => {
  const saved = state.routine;
  state.routine = true;
  try {
    return print();
  } finally {
    state.routine = saved;
  }
};

/** Whether a word may be written bare where it reads as a name: not `begin` in a routine statement. */
export const bareAllowed = (word: string): boolean => !(state.routine && word === "begin");

/** A keyword, or a run of keywords, written upper-case in the source. */
export const kw = (text: string): string => (state.lower ? text.toLowerCase() : text);
/** The keywords a camelCase tree value spells: `noKeyUpdate` is NO KEY UPDATE. */
export const kwWords = (value: string): string => kw(value.replace(/[A-Z]/g, " $&").toUpperCase());

// PG's type_func_name_keyword list: a function or type may be named one, but
// not a column, table or alias, so those are quoted. `exists` is a
// col_name_keyword, fine as a column name to PG, but the grammar here reads it
// as EXISTS wherever an expression starts.
const NOT_COLUMN_NAMES: ReadonlySet<string> = new Set([
  "authorization",
  "binary",
  "collation",
  "concurrently",
  "cross",
  "current_schema",
  "freeze",
  "full",
  "ilike",
  "inner",
  "is",
  "isnull",
  "join",
  "left",
  "like",
  "natural",
  "notnull",
  "outer",
  "overlaps",
  "right",
  "similar",
  "tablesample",
  "verbose",
  "exists",
]);
// PG's reserved words: RESERVED, and the two it reads as functions when bare
// (the grammar reads them as names, so it doesn't reserve them).
const reservedRoutine = (w: string): boolean => RESERVED.has(w) || CONFIG_RESERVED_WORDS.has(w);
const reservedName = (w: string): boolean => reservedRoutine(w) || NOT_COLUMN_NAMES.has(w);

// PG's bare identifier, as the grammar reads one: a lower-case word that is
// not reserved. Anything else is written quoted, `"` doubled.
const rules = { quote: '"', start: /[a-z_]/, part: /[a-z0-9_$]/, fold: "lower" } as const;
const quoteName = quoting({ ...rules, reserved: reservedName });
const quoteRoutine = quoting({ ...rules, reserved: reservedRoutine });

// The common case, a bare word, without the general rules' per-character scan.
const BARE_WORD = /^[a-z_][a-z0-9_$]*$/;
const minimal = (name: string): string =>
  !bareAllowed(name)
    ? quoteName(name, "always")
    : BARE_WORD.test(name) && !reservedRoutine(name)
      ? name
      : quoteRoutine(name, "minimal");
const minimalName = (name: string): string =>
  !bareAllowed(name)
    ? quoteName(name, "always")
    : BARE_WORD.test(name) && !reservedName(name)
      ? name
      : quoteName(name, "minimal");

/** A table, column, alias or other object name. */
export const ident = (name: string): string => (state.always ? quoteName(name, "always") : minimalName(name));
/** A dotted name, each part through `ident`. */
export const qualified = (parts: readonly string[]): string => parts.map(ident).join(".");
/** A name always written quoted. */
export const quoted = (name: string): string => quoteName(name, "always");
/**
 * A type name part, or a word PG reads as a name (an EXTRACT field, an
 * encoding): quoted only when it must be, whatever `identifierQuote` says.
 */
export const minimalIdent = minimal;

/**
 * A dotted function name, PG's `ColId indirection`: the first part is a column
 * name (no reserved or type_func_name keyword), the rest any word.
 */
export const functionQualified = (parts: readonly string[]): string =>
  parts.map((p, i) => (i === 0 ? minimalName(p) : minimal(p))).join(".");
/**
 * A dotted type name, PG's `type_function_name attrs`: the first part is no
 * reserved or col_name keyword, the rest any word.
 */
export const typeQualified = (parts: readonly string[]): string =>
  parts.map((p, i) => (i === 0 && parts.length > 1 && isColNameKeyword(p) ? quoted(p) : minimal(p))).join(".");

/**
 * Whether a one-part function name is one of PG's col_name keywords: words a
 * column may be named, but not a one-part function, a named argument or a
 * TABLESAMPLE method, so those are quoted. The grammar holds them as the type
 * keywords and the rest.
 */
export const isColNameKeyword = (name: string): boolean =>
  NON_TYPE_NAME_KEYWORDS.has(name) || KEYWORD_TYPE_NAMES.has(name);

/** A named argument's name or a TABLESAMPLE method: PG's type_function_name. */
export const functionWord = (name: string): string => (isColNameKeyword(name) ? quoted(name) : minimal(name));

// What `E'…'` writes with a backslash: control characters and the backslash
// itself (the quote is doubled, as in `'…'`).
const ESCAPES: Record<string, string> = {
  "\b": "\\b",
  "\f": "\\f",
  "\n": "\\n",
  "\r": "\\r",
  "\t": "\\t",
  "\\": "\\\\",
};
const needsEscape = (code: number): boolean => code < 0x20 || code === 0x7f || code === 0x5c;
const escapeAll = (text: string): string => {
  let out = "";
  for (const ch of text) {
    out += needsEscape(ch.charCodeAt(0)) ? (ESCAPES[ch] ?? `\\x${ch.charCodeAt(0).toString(16).padStart(2, "0")}`) : ch;
  }
  return out;
};

/**
 * A string constant. Re-encoded from the value (the source spelling is gone):
 * `'…'` with `''` doubling, or `E'…'` under `strings: "escape"` when the value
 * holds a backslash or a control character.
 */
export const str = (value: string): string => {
  const quoted = value.replace(/'/g, "''");
  if (state.escape) {
    for (let i = 0; i < value.length; i++) {
      if (needsEscape(value.charCodeAt(i))) return `${kw("E")}'${escapeAll(quoted)}'`;
    }
  }
  return `'${quoted}'`;
};

/** PG's operator characters: two of them side by side lex as one operator, `--` as a comment. */
export const OPERATOR_CHARS = new Set("+-*/<>=~!@#%^&|`?");
