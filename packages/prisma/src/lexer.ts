import {
  defineLexer,
  type InputStream,
  type Lexer,
  type LexerDef,
  type Position,
  type Reader,
  readers,
} from "@parser-kit/core";
import { ESCAPES, isDigit, isIdPart, isIdStart, WHITESPACE } from "./text";

// The Prisma Schema Language lexer. Its rules follow the engine's grammar (prisma-engines'
// `datamodel.pest`) and its string decoder, which are the spec: where Prisma's docs and the engine
// disagree, this file follows the engine.
//
// PSL is line-oriented, and nothing in it may span lines but a `/* … */` comment, which is one token:
// a line break (`\n`, `\r\n` or a lone `\r`) is always a `punc` token ("\n"), so there is one mode and
// no transitions.
//
// Every keyword is an ordinary `ident`: keywords are contextual and case-sensitive, which the grammar
// handles. Comments are tokens the grammar reads (they stay in the AST), not trivia.
export type PrismaTokenType = "ident" | "number" | "string" | "punc" | "comment" | "docComment" | "blockComment";

// --- Words and numbers ---

const isHighSurrogate = (char: string): boolean => char >= "\ud800" && char <= "\udbff";

// The next character as a code point (one or two UTF-16 units), consumed only if `test` passes.
// Uses the stream's single snapshot slot for a surrogate pair.
const takeIf = (stream: InputStream, test: (char: string) => boolean): string | null => {
  const unit = stream.peek();
  if (!isHighSurrogate(unit)) {
    if (!test(unit)) return null;
    return stream.next();
  }
  stream.snapshot();
  const char = stream.next() + stream.peek();
  if (!test(char)) {
    stream.reload();
    return null;
  }
  stream.next();
  return char;
};

// A word, as the engine's `identifier` rule reads it: a letter or an ASCII digit, then letters,
// digits, `_` and `-`. A word of ASCII digits alone is a number, which takes a fraction when a `.` and
// a digit follow (`1.5`); any other word is an identifier (`my-field`, `1abc`, `a-1`). A number's
// value is its source text; the grammar decodes it. `1e3` is one identifier, which the grammar
// rejects as a value, as the engine (which reads the number `1`, then junk) rejects it.
//
// The start class is a regular expression, so the lexer skips this reader for ASCII characters that
// can't start a word without calling it; it takes every non-ASCII unit, and `read` declines one that
// isn't a letter (or a surrogate pair that is one) without consuming it. ASCII characters, nearly all
// of a schema, are answered from tables; the rest go through `isIdStart` and `isIdPart`.
const WORD_START = /[0-9A-Za-z\u0080-\uffff]/;
const asciiTable = (test: (char: string) => boolean): Uint8Array => {
  const table = new Uint8Array(128);
  for (let code = 0; code < 128; code++) table[code] = +test(String.fromCharCode(code));
  return table;
};
let startAscii: Uint8Array | undefined;
let partAscii: Uint8Array | undefined;

const wordReader: Reader<PrismaTokenType> = /* @__PURE__ */ readers.custom("ident", {
  startsWith: WORD_START,
  display: "a name",
  read: (stream) => {
    startAscii ??= asciiTable(isIdStart);
    partAscii ??= asciiTable(isIdPart);
    let text = "";
    let digits = true;
    for (;;) {
      const unit = stream.peek();
      const code = unit.charCodeAt(0);
      if (code < 128) {
        if (!(text === "" ? startAscii : partAscii)[code]) break;
        if (code < 48 || code > 57) digits = false;
        text += stream.next();
        continue;
      }
      if (unit === "") break;
      const char = takeIf(stream, text === "" ? isIdStart : isIdPart);
      if (char === null) break;
      digits = false;
      text += char;
    }
    if (text === "") return null;
    if (!digits) return text;
    return { type: "number", value: text + fraction(stream) };
  },
});

// `.` and digits, consumed when a digit follows the `.`; else nothing.
const fraction = (stream: InputStream): string => {
  if (stream.peek() !== ".") return "";
  stream.snapshot();
  stream.next();
  if (!isDigit(stream.peek())) {
    stream.reload();
    return "";
  }
  let text = ".";
  while (isDigit(stream.peek())) text += stream.next();
  return text;
};

// `-` directly before a digit: a negative number, its digits and any fraction (`-1`, `-1.5`). The
// engine's number rule takes no space after the sign and no exponent. A `-` before anything else is
// declined, and is an unexpected character.
const negativeReader: Reader<PrismaTokenType> = /* @__PURE__ */ readers.custom("number", {
  startsWith: "-",
  display: "a number",
  read: (stream) => {
    stream.snapshot();
    stream.next();
    if (!isDigit(stream.peek())) {
      stream.reload();
      return null;
    }
    let text = "-";
    while (isDigit(stream.peek())) text += stream.next();
    return text + fraction(stream);
  },
});

// --- Long token text ---

// A token's text built from its UTF-16 units: a string grown a character at a time makes a heap object
// per character, which a long string or comment pays for in garbage collection. Plain numbers in an
// array don't, and the text is made once, in chunks small enough for `String.fromCharCode`'s arguments.
class TextBuffer {
  private readonly codes: number[] = [];
  add(text: string): void {
    for (let i = 0; i < text.length; i++) this.codes.push(text.charCodeAt(i));
  }
  toString(): string {
    const { codes } = this;
    if (codes.length <= 4096) return String.fromCharCode(...codes);
    let text = "";
    for (let i = 0; i < codes.length; i += 4096) text += String.fromCharCode(...codes.slice(i, i + 4096));
    return text;
  }
}

// --- Strings ---

// `"…"`, decoded as the engine decodes it (JSON's rules): no raw control characters (U+0000–U+001F, a
// tab included), the escapes in `ESCAPES`, and `\uXXXX`, where a UTF-16 surrogate must come as a pair
// of escapes. The token spans its quotes. A line end or the end of input before the closing quote is
// "Unterminated string" (a line ends at `\n` or `\r`). Any other problem is
// reported once the literal is read to its closing quote, so the tokens after it on its line are
// still read; the first problem wins.
const HEX = /^[0-9a-fA-F]{4}$/;

const stringReader: Reader<PrismaTokenType> = /* @__PURE__ */ readers.custom("string", {
  startsWith: '"',
  display: "a string",
  read: (stream) => {
    const start = stream.position();
    stream.next();
    const value = new TextBuffer();
    let problem: { msg: string; start: Position; end: Position } | null = null;
    const flag = (msg: string, at: Position) => {
      problem ??= { msg, start: at, end: stream.position() };
    };
    // Reads `\uXXXX` after the `\u`: the four hex digits, or null (and flags it) when they aren't.
    const hex = (at: Position): number | null => {
      let digits = "";
      while (digits.length < 4 && /[0-9a-fA-F]/.test(stream.peek())) digits += stream.next();
      if (!HEX.test(digits)) {
        flag(`Invalid unicode escape sequence "\\u${digits}": expected four hexadecimal digits`, at);
        return null;
      }
      return Number.parseInt(digits, 16);
    };
    for (;;) {
      const char = stream.peek();
      if (stream.eof() || char === "\n" || char === "\r") {
        return stream.croak("Unterminated string", start, stream.position());
      }
      if (char === '"') {
        stream.next();
        break;
      }
      if (char !== "\\") {
        // A position only where a problem needs one: most characters are plain.
        if (char < " ") {
          const at = stream.position();
          stream.next();
          flag(`Unescaped control character U+${hex4(char)} in a string`, at);
        } else stream.next();
        value.add(char);
        continue;
      }
      const at = stream.position();
      stream.next();
      // Any character may follow the backslash, a line break included (the engine's string goes on
      // to the next line then); only the escapes it decodes are valid.
      const escaped = stream.next();
      if (escaped !== "u") {
        const decoded = ESCAPES[escaped];
        if (decoded === undefined) {
          flag(
            escaped === "\n" || escaped === "\r"
              ? "Unknown escape sequence: a backslash before a line break"
              : `Unknown escape sequence "\\${escaped}": write a backslash as "\\\\"`,
            at,
          );
        } else value.add(decoded);
        continue;
      }
      const first = hex(at);
      if (first === null) continue;
      if (first < 0xd800 || first > 0xdfff) {
        value.add(String.fromCharCode(first));
        continue;
      }
      // A surrogate: a high one must be followed by a `\u` escape of a low one.
      const second = first <= 0xdbff && takeSeq(stream, "\\u") ? hex(at) : null;
      if (second !== null && second >= 0xdc00 && second <= 0xdfff) {
        value.add(String.fromCharCode(first, second));
        continue;
      }
      flag(`Invalid unicode escape sequence: a UTF-16 surrogate escape must be followed by its pair`, at);
    }
    if (problem !== null) {
      const { msg, start: from, end } = problem;
      return stream.croak(msg, from, end);
    }
    return value.toString();
  },
});

// Consumes `seq` if it comes next, else leaves the stream where it was (the snapshot slot).
const takeSeq = (stream: InputStream, seq: string): boolean => {
  stream.snapshot();
  for (const char of seq) {
    if (stream.peek() !== char) {
      stream.reload();
      return false;
    }
    stream.next();
  }
  return true;
};

const hex4 = (char: string): string => char.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0");

// --- Comments ---

// `//` and `///` run to the end of the line (a `\n` or a `\r`); the value is the text after the marker. `////` is a doc comment whose text starts with
// `/`, as in the engine. The doc reader comes first, so `///` wins over `//`.
const lineCommentReader = (type: "comment" | "docComment", marker: string, display: string) =>
  readers.custom<PrismaTokenType>(type, {
    startsWith: "/",
    display,
    read: (stream) => {
      stream.snapshot();
      for (const char of marker) {
        if (stream.peek() !== char) {
          stream.reload();
          return null;
        }
        stream.next();
      }
      const value = new TextBuffer();
      while (!stream.eof() && stream.peek() !== "\n" && stream.peek() !== "\r") value.add(stream.next());
      return value.toString();
    },
  });

// `/* … */`, which may span lines; the value is the text between the delimiters. Unterminated, it
// croaks having consumed only the rest of its first line: the engine reads that line as one that
// isn't valid, and the lines after it as they are.
const blockCommentReader: Reader<PrismaTokenType> = /* @__PURE__ */ readers.custom("blockComment", {
  startsWith: "/",
  display: "a comment",
  read: (stream) => {
    const start = stream.position();
    stream.snapshot();
    stream.next();
    if (stream.peek() !== "*") {
      stream.reload();
      return null;
    }
    stream.next();
    const value = new TextBuffer();
    let lineEnd = false;
    for (;;) {
      if (stream.eof()) {
        // Back to the end of the comment's first line: the engine reads only that line as bad.
        if (lineEnd) stream.reload();
        return stream.croak("Unterminated comment", start, stream.position());
      }
      if (!lineEnd && (stream.peek() === "\n" || stream.peek() === "\r")) {
        lineEnd = true;
        stream.snapshot();
      }
      const char = stream.next();
      if (char === "*" && stream.peek() === "/") {
        stream.next();
        return value.toString();
      }
      value.add(char);
    }
  },
});

// --- Line ends ---

// The engine's `NEWLINE` is `\n`, `\r\n` or a lone `\r`. A `\n` is punctuation; this reader makes `\r\n`
// and a lone `\r` the same line-break token (value "\n"), so a `\r` is never part of another token.
// Rows count `\n` only, as the engines' line numbers do, so positions agree with theirs either way.
const carriageReturnReader: Reader<PrismaTokenType> = /* @__PURE__ */ readers.custom("punc", {
  startsWith: "\r",
  display: "a new line",
  read: (stream) => {
    stream.next();
    if (stream.peek() === "\n") stream.next();
    return "\n";
  },
});

// --- Punctuation ---

const PUNCTUATION = ["{", "}", "(", ")", "[", "]", ",", ":", "=", "?", ".", "@", "@@", "\n"];

// The punctuation, read as the lexer's punctuation table would read it (the longest token: `@@`
// before `@`), but by a reader: the lexer tries readers before the table, so the tokens that make up
// half of a schema are read without walking the table's trie. The table stays in the definition, for
// its label.
const punctuationReader: Reader<PrismaTokenType> = /* @__PURE__ */ readers.custom("punc", {
  startsWith: "{}()[],:=?.@\n",
  display: "punctuation",
  read: (stream) => {
    const char = stream.next();
    if (char === "@" && stream.peek() === "@") {
      stream.next();
      return "@@";
    }
    return char;
  },
});

// --- The lexer ---

let definition: LexerDef<PrismaTokenType> | undefined;

/**
 * The lexer's definition, built on first use so that importing the package builds nothing. Exported
 * for the lexer differential test only; not re-exported by an entry.
 */
export const prismaLexerDef = (): LexerDef<PrismaTokenType> => {
  definition ??= {
    // No two readers start with the same character but the comments' `/`, so the most frequent
    // tokens' readers come first.
    readers: [
      wordReader,
      punctuationReader,
      carriageReturnReader,
      lineCommentReader("docComment", "///", "a doc comment"),
      lineCommentReader("comment", "//", "a comment"),
      blockCommentReader,
      stringReader,
      negativeReader,
    ],
    punctuation: { type: "punc", tokens: PUNCTUATION, display: "punctuation" },
    whitespace: WHITESPACE,
  };
  return definition;
};

let lexer: Lexer<PrismaTokenType> | undefined;
const built = (): Lexer<PrismaTokenType> => {
  lexer ??= defineLexer<PrismaTokenType>(prismaLexerDef());
  return lexer;
};

/**
 * The Prisma schema lexer. It emits every token, comments included (`comment`, `docComment` and
 * `blockComment`), for highlighters and other tools that tokenize PSL directly; the parser reads the
 * same tokens. Built on first use.
 */
export const prismaLexer: Lexer<PrismaTokenType> = /* @__PURE__ */ Object.freeze({
  tokenize: (input: InputStream) => built().tokenize(input),
  get labels() {
    return built().labels;
  },
});
