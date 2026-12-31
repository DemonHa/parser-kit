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
const wordReader: Reader<PrismaTokenType> = /* @__PURE__ */ readers.custom("ident", {
  startsWith: (char) => isIdStart(char) || isHighSurrogate(char),
  display: "a name",
  read: (stream) => {
    let text = takeIf(stream, isIdStart);
    if (text === null) return null;
    for (let char = takeIf(stream, isIdPart); char !== null; char = takeIf(stream, isIdPart)) text += char;
    if (!/^[0-9]+$/.test(text)) return text;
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
    let value = "";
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
      const at = stream.position();
      if (char !== "\\") {
        stream.next();
        if (char < " ") flag(`Unescaped control character U+${hex4(char)} in a string`, at);
        value += char;
        continue;
      }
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
        } else value += decoded;
        continue;
      }
      const first = hex(at);
      if (first === null) continue;
      if (first < 0xd800 || first > 0xdfff) {
        value += String.fromCharCode(first);
        continue;
      }
      // A surrogate: a high one must be followed by a `\u` escape of a low one.
      const second = first <= 0xdbff && takeSeq(stream, "\\u") ? hex(at) : null;
      if (second !== null && second >= 0xdc00 && second <= 0xdfff) {
        value += String.fromCharCode(first, second);
        continue;
      }
      flag(`Invalid unicode escape sequence: a UTF-16 surrogate escape must be followed by its pair`, at);
    }
    if (problem !== null) {
      const { msg, start: from, end } = problem;
      return stream.croak(msg, from, end);
    }
    return value;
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
      let value = "";
      while (!stream.eof() && stream.peek() !== "\n" && stream.peek() !== "\r") value += stream.next();
      return value;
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
    let value = "";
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
        return value;
      }
      value += char;
    }
  },
});

// --- Line ends ---

// The engine's `NEWLINE` is `\n`, `\r\n` or a lone `\r`. A `\n` is punctuation; this reader makes `\r\n`
// and a lone `\r` the same line-break token (value "\n"), so a `\r` is never part of another token.
// The input stream counts rows by `\n` only, so after a lone `\r` the rows differ from the engine's
// line numbers (README difference D-2).
const carriageReturnReader: Reader<PrismaTokenType> = /* @__PURE__ */ readers.custom("punc", {
  startsWith: "\r",
  display: "a new line",
  read: (stream) => {
    stream.next();
    if (stream.peek() === "\n") stream.next();
    return "\n";
  },
});

// --- The lexer ---

const PUNCTUATION = ["{", "}", "(", ")", "[", "]", ",", ":", "=", "?", ".", "@", "@@", "\n"];

let definition: LexerDef<PrismaTokenType> | undefined;

/**
 * The lexer's definition, built on first use so that importing the package builds nothing. Exported
 * for the lexer differential test only; not re-exported by an entry.
 */
export const prismaLexerDef = (): LexerDef<PrismaTokenType> => {
  definition ??= {
    readers: [
      carriageReturnReader,
      lineCommentReader("docComment", "///", "a doc comment"),
      lineCommentReader("comment", "//", "a comment"),
      blockCommentReader,
      stringReader,
      negativeReader,
      wordReader,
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
