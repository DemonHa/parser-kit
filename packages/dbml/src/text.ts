// Lexical rules shared by the lexer (`lexer.ts`) and the printer (`print/`):
// the word-character classes, the note dedent, and whether a name can be
// written bare. A module of its own so the printer's entry doesn't load the
// lexer. Internal: not part of any package entry.

// `@dbml/parse`'s: a word starts with a Unicode letter, a combining mark or `_`
// and continues with those or an ASCII digit. A word that starts with a digit
// goes through the number reader, which hands back an identifier when the word
// isn't a number (`2fa_code`). Other Unicode digits are not word characters.
// Both lexers read one UTF-16 unit at a time, so a letter outside the BMP (a
// surrogate pair) is not a word character either.
// Exported as RegExps for the lexer, so core's lexer answers ASCII characters from a table.
export const ID_START = /[\p{L}\p{M}_]/u;
export const ID_PART = /[\p{L}\p{M}_0-9]/u;

export const isIdStart = (char: string): boolean => char !== "" && ID_START.test(char);
export const isIdPart = (char: string): boolean => char !== "" && ID_PART.test(char);
export const isDigit = (char: string): boolean => char >= "0" && char <= "9";

/**
 * True when the lexer reads `text` as exactly one identifier token: a word of
 * word characters that doesn't start with a digit, or a digit-led word the
 * number reader hands back as an identifier (`2fa`, `1e5x`, `1e-5x`), read the
 * way `numberReader` in `lexer.ts` reads it. `@dbml/core` reads the same words
 * bare. Steps through UTF-16 units, as both lexers do.
 */
export const isBareWord = (text: string): boolean => {
  if (text === "") return false;
  let i = 0;
  const at = (n: number): string => text.charAt(n);
  if (isIdStart(at(0))) {
    for (i = 1; i < text.length; i++) if (!isIdPart(at(i))) return false;
    return true;
  }
  if (!isDigit(at(0))) return false;
  while (isDigit(at(i))) i++;
  // A `.` after the digits makes a number or an invalid number, never a name.
  if (at(i) === ".") return false;
  // An optional exponent: `e` or `E`, an optional sign, at least one digit.
  if (at(i) === "e" || at(i) === "E") {
    let j = i + 1;
    if (at(j) === "+" || at(j) === "-") j++;
    if (isDigit(at(j))) {
      while (isDigit(at(j))) j++;
      i = j;
    }
  }
  // Nothing after the number: it is a number.
  if (!isIdPart(at(i))) return false;
  while (isIdPart(at(i))) i++;
  return i === text.length;
};

/**
 * Dedent a note's text the way `@dbml/core` does. It applies this to note
 * values, `'…'` and `'''…'''` alike, except an index's `note:` setting, and to
 * nothing else: a `'''` default or project property keeps its text as written,
 * so the lexer leaves string values undedented and the grammar calls this
 * where it reads such a note. It drops the lines before the first one with
 * non-whitespace content, then strips the smallest indentation of the
 * remaining non-blank lines from every remaining line. Trailing lines are kept, so a closing `'''` on its own indented line
 * leaves the value ending in `"\n"`. A text with no content keeps only its
 * last line. Line breaks are not normalised (a CRLF file keeps its `\r`s).
 * The printer prints a note value only when this gives it back unchanged.
 */
export const dedentNote = (text: string): string => {
  const lines = text.split("\n");
  const rest = lines.slice(lines.findIndex((line) => line.trimStart() !== ""));
  let indent = Number.POSITIVE_INFINITY;
  for (const line of rest) {
    const trimmed = line.trimStart();
    if (trimmed !== "") indent = Math.min(indent, line.length - trimmed.length);
  }
  if (indent === Number.POSITIVE_INFINITY) return rest.join("\n");
  return rest.map((line) => line.slice(indent)).join("\n");
};
