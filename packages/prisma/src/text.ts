// Lexical rules shared by the lexer (`lexer.ts`) and, from the printer slice on, the printer: the
// word-character classes, the whitespace class, the string escapes and whether a name can be written
// bare. A module of its own so the printer's entry doesn't load the lexer. Internal: not part of any
// package entry.

// The engine's `identifier` rule (prisma-engines' `datamodel.pest`): a word starts with a Unicode
// letter or an ASCII digit and goes on with those, `_` and `-`. Other Unicode digits, combining marks
// and a leading `_` are not word characters there. The classes test one code point: the lexer reads a
// letter outside the BMP (a surrogate pair) as one character.
const LETTER = /^\p{L}$/u;

/** True for a character that may start a word: a Unicode letter or an ASCII digit. */
export const isIdStart = (char: string): boolean => isDigit(char) || (char !== "" && LETTER.test(char));

/** True for a character that may continue a word: a start character, `_` or `-`. */
export const isIdPart = (char: string): boolean => char === "_" || char === "-" || isIdStart(char);

export const isDigit = (char: string): boolean => char.length === 1 && char >= "0" && char <= "9";

/** True for a word of ASCII digits alone, which the lexer reads as a number. */
export const isDigits = (text: string): boolean => /^[0-9]+$/.test(text);

/**
 * Whitespace between tokens: tab and the Unicode space separators (space, NBSP, U+3000, …), the
 * engine's `WHITESPACE`. A line break (`\n`, `\r\n` or a lone `\r`) is a token.
 */
export const WHITESPACE = /[\t\p{Zs}]/u;

/** The escapes a string decodes (JSON's), by the character after the backslash; `\u` is read apart. */
export const ESCAPES: Readonly<Record<string, string>> = {
  '"': '"',
  "\\": "\\",
  "/": "/",
  b: "\b",
  f: "\f",
  n: "\n",
  r: "\r",
  t: "\t",
};

/** The first code point of `text` from `at`, as a string of one or two UTF-16 units. */
export const codePointAt = (text: string, at: number): string => {
  const code = text.codePointAt(at);
  return code === undefined ? "" : String.fromCodePoint(code);
};

/**
 * True when the lexer reads `text` as exactly one name token: a word (see `isIdStart`), which is an
 * identifier, or digits alone, which lex as a number the grammar takes as a name.
 */
export const isBareName = (text: string): boolean => {
  const first = codePointAt(text, 0);
  if (!isIdStart(first)) return false;
  for (let at = first.length; at < text.length; ) {
    const char = codePointAt(text, at);
    if (!isIdPart(char)) return false;
    at += char.length;
  }
  return true;
};
