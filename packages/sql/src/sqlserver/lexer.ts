import {
  defineLexer,
  type InputStream,
  type Lexer,
  type LexerDef,
  ParseError,
  type Position,
  type Reader,
  readers,
  type Token,
  type TokenStream,
} from "@parser-kit/core";
import { skipBlockComment, withoutComments } from "../shared/lexer/comments";
import { readQuotedBody } from "../shared/lexer/quoted";
import { CURRENCY_SYMBOLS, OPERATORS } from "./tokens";

// The SQL Server 2022 / 2019 lexer: the grammar reads it, and the dialect's
// `lexer` / `scriptLexer` (dialect.ts) are its public face. It follows what the servers answer
// (the SQL Server oracle, test/sqlserver/oracle-corpus.ts, and the dialect
// plan's spike) where that differs from Microsoft's docs or from
// ScriptDom: `[…]` names (and `"…"` under QUOTED_IDENTIFIER ON), `'…'` and
// `N'…'` strings with `''`, line continuations inside them, money literals
// after any of 34 currency symbols, `0x…` binary literals, nested block
// comments, `@` variables, `@@` system functions, `#temp` names and `$` words.
// The script lexers also read `GO` batch-separator lines, which sqlcmd and
// SSMS split on and the server never sees.
export type SqlserverTokenType =
  | "ident"
  | "qident"
  | "string"
  | "nstring"
  | "number"
  | "money"
  | "binary"
  | "variable"
  | "sysvar"
  | "dollar"
  | "op"
  | "punc"
  | "comment"
  // `word:`, a bare name touching a `:` that isn't `::` (T9): a GOTO label, as
  // both servers lex it, wherever it stands. The value keeps its `:`, so a
  // message shows `"lbl:"`; `labelName` gives the name.
  | "label"
  // Script lexers only: a `GO [count]` line.
  | "go";

/** The SET option that changes lexing; the grammar's modes map onto it. */
export interface SqlserverLexFlags {
  /** QUOTED_IDENTIFIER ON (the default): `"x"` is a name; OFF: a string. */
  quotedIdentifier: boolean;
}

// --- character classes ---

// What SQL Server 2019 and 2022 take as a blank, per the oracle: every C0
// control (NUL included), U+0085, and the Unicode spaces of its tables, which
// still count U+200B (a format character in today's Unicode) and not U+180E.
// U+007F and the other C1 controls are unexpected characters.
// biome-ignore lint/suspicious/noControlCharactersInRegex: SQL Server takes every C0 control as a blank.
const WHITESPACE = /[\u0000-\u0020\u0085\u00a0\u1680\u2000-\u200b\u2028\u2029\u202f\u205f\u3000]/;
const isDigit = (char: string) => char >= "0" && char <= "9";
const isHexDigit = (char: string) => /^[0-9a-fA-F]$/.test(char);
// SQL Server's regular identifiers, per the oracle: a letter, a letter number,
// `_` (or its fullwidth U+FF3F), `@` or `#` first; then those, combining
// marks, decimal digits, connector punctuation, format characters (not the
// soft hyphen, which its tables don't class as one, nor U+200B, a blank), and
// `$`. The server's Unicode tables are older than JS's: a character added
// since (U+0600, U+2064) is a name character here and an error there. A JS
// string holds a supplementary character as a surrogate pair, which matches
// none of these, so it is an unexpected character, as on the server.
// ASCII characters answer from a table built from the same patterns.
const LETTER = /^[\p{L}\p{Nl}_\uff3f]$/u;
const NAME_PART = /^[\p{L}\p{Nl}\p{M}\p{Nd}\p{Pc}\p{Cf}\uff3f@$#]$/u;
const ASCII_LETTER = Array.from({ length: 128 }, (_, code) => LETTER.test(String.fromCharCode(code)));
const ASCII_NAME_PART = Array.from({ length: 128 }, (_, code) => NAME_PART.test(String.fromCharCode(code)));
export const isLetter = (char: string) => {
  const code = char.charCodeAt(0);
  return char.length === 1 && code < 128 ? ASCII_LETTER[code]! : LETTER.test(char);
};
const isNameStart = (char: string) => char === "@" || char === "#" || isLetter(char);
export const isNamePart = (char: string) => {
  const code = char.charCodeAt(0);
  if (char.length === 1 && code < 128) return ASCII_NAME_PART[code]!;
  return char !== "\u00ad" && char !== "\u200b" && NAME_PART.test(char);
};
const isSpace = (char: string) => char === " ";

const readWhile = (stream: InputStream, test: (char: string) => boolean): string => {
  let out = "";
  while (!stream.eof() && test(stream.peek())) out += stream.next();
  return out;
};

/** Up to `limit` characters ahead while `test` holds, without consuming them. Takes the stream's snapshot slot. */
const lookAhead = (stream: InputStream, test: (char: string) => boolean, limit = Number.POSITIVE_INFINITY): string => {
  stream.snapshot();
  let out = "";
  while (out.length < limit && !stream.eof() && test(stream.peek())) out += stream.next();
  stream.reload();
  return out;
};

const consume = (stream: InputStream, count: number): string => {
  let out = "";
  for (let i = 0; i < count; i++) out += stream.next();
  return out;
};

// --- name checks ---

// Every name, variables and `@@` functions included, is at most 128
// characters (error 103). A local temp table's name (`#t`) is limited to 116
// (error 193), but only where it names a table: `SELECT 1 AS #<117 characters>`
// is fine, so that check is the grammar's.
const MAX_NAME = 128;

/** Croaks, over the token from `start`, when a name is longer than SQL Server allows. */
const checkLength = (stream: InputStream, name: string, start: Position) => {
  if (name.length > MAX_NAME) {
    stream.croak(`Identifier is too long (more than ${MAX_NAME} characters)`, start, stream.position());
  }
};

// --- comments ---

// `--` to the end of the line, without the line break (LF or CR), so the next
// line's first token starts a row: the script lexers' `GO` check needs that.
const lineComment = readers.custom<SqlserverTokenType>("comment", {
  startsWith: "-",
  display: "a comment",
  read: (stream) => {
    if (lookAhead(stream, () => true, 2) !== "--") return null;
    stream.next();
    stream.next();
    return readWhile(stream, (char) => char !== "\n" && char !== "\r");
  },
});

// `/* … */`, nested, as SQL Server reads it: the shared body skipper, with
// SQL Server's own message (error 113's text) when the input ends inside it.
const blockComment = readers.custom<SqlserverTokenType>("comment", {
  startsWith: "/",
  display: "a comment",
  read: (stream) => {
    const start = stream.position();
    stream.snapshot();
    stream.next();
    if (stream.peek() !== "*") {
      stream.reload(); // a `/` operator
      return null;
    }
    stream.next();
    let value = "";
    if (!skipBlockComment(stream, (text) => (value += text))) {
      stream.croak("Missing end comment mark '*/'", start, stream.position());
    }
    return value;
  },
});

// --- quoted forms ---

// A backslash before a line break (LF or CRLF) is a line continuation: SQL
// Server removes both inside `'…'`, `N'…'` and `[…]` (and, read the same way
// here, `"…"`). Removed from the value; the span keeps the source text.
const CONTINUATION = /\\\r?\n/g;
const decode = (value: string) => value.replace(CONTINUATION, "");

const readString = (stream: InputStream, quote: string, start: Position) =>
  decode(readQuotedBody(stream, { quote, doubling: true, unterminated: "Unterminated string" }, start).value);

const stringReader = (flags: SqlserverLexFlags) =>
  readers.custom<SqlserverTokenType>("string", {
    startsWith: flags.quotedIdentifier ? "'" : `'"`,
    display: "a string",
    read: (stream) => readString(stream, stream.peek(), stream.position()),
  });

// `N'…'`: an uppercase N touching the quote. `n'…'` and `N '…'` are a name and
// a string, as SQL Server reads them.
const nationalString = readers.custom<SqlserverTokenType>("nstring", {
  startsWith: "N",
  display: "a string",
  read: (stream) => {
    if (lookAhead(stream, () => true, 2) !== "N'") return null;
    const start = stream.position();
    stream.next();
    return readString(stream, "'", start);
  },
});

/**
 * `[…]` (closing `]`, `]]` for one) or `"…"`: not empty and at most 128
 * characters, both counted before line continuations are removed (the server
 * takes `[\<LF>]` and refuses 64 + 64 characters around one), with `]]` as one.
 */
const quotedName = (open: string, close: string) =>
  readers.custom<SqlserverTokenType>("qident", {
    startsWith: open,
    display: "a quoted name",
    read: (stream) => {
      const start = stream.position();
      const { value } = readQuotedBody(
        stream,
        { quote: close, doubling: true, unterminated: "Unterminated quoted identifier" },
        start,
      );
      if (value === "") stream.croak("Empty quoted identifier", start, stream.position());
      checkLength(stream, value, start);
      return decode(value);
    },
  });

// --- numbers ---

const readDigits = (stream: InputStream) => readWhile(stream, isDigit);

// After a mantissa: `e` or `E`, then an optional sign, then digits; the sign
// and digits may be missing (`1e` and `1e+` are float 1, as the server reads them).
const readExponent = (stream: InputStream): string => {
  const [e, sign] = lookAhead(stream, () => true, 2);
  if (e !== "e" && e !== "E") return "";
  return consume(stream, sign === "+" || sign === "-" ? 2 : 1) + readDigits(stream);
};

// Integers, decimals (`5.`, `.5`), floats (`1e3`) and `0x…` binary literals,
// each ending where its form does: `1a` is `1` and `a`, `0x1g` is `0x1` and `g`.
const numberReader = readers.custom<SqlserverTokenType>("number", {
  startsWith: "0123456789.",
  display: "a number",
  read: (stream) => {
    if (stream.peek() === ".") {
      if (!isDigit(lookAhead(stream, () => true, 2)[1] ?? "")) return null;
      return stream.next() + readDigits(stream) + readExponent(stream);
    }
    const lead = lookAhead(stream, () => true, 2);
    if (lead === "0x" || lead === "0X") {
      consume(stream, 2);
      return { value: readWhile(stream, isHexDigit), type: "binary" };
    }
    let value = readDigits(stream);
    if (stream.peek() === ".") value += stream.next() + readDigits(stream);
    return value + readExponent(stream);
  },
});

// A currency symbol, then spaces (U+0020 only: a tab ends it), a sign and digits with an
// optional fraction, no exponent; the spaces and sign only when digits follow.
// A symbol alone is money 0. The value drops the spaces: `$ -5` is `$-5`.
// `$` directly followed by a name start other than `@` or `#` (a letter, a
// letter number, `_` or U+FF3F) is a `$word` instead, as the servers read it.
const moneyReader = readers.custom<SqlserverTokenType>("money", {
  startsWith: (char) => CURRENCY_SYMBOLS.has(char),
  display: "a money literal",
  read: (stream) => {
    const symbol = stream.next();
    if (symbol === "$" && isLetter(stream.peek())) {
      return { value: symbol + readWhile(stream, isNamePart), type: "dollar" };
    }
    stream.snapshot();
    readWhile(stream, isSpace);
    let sign = "";
    if (stream.peek() === "+" || stream.peek() === "-") sign = stream.next();
    const digits = readDigits(stream);
    let fraction = "";
    if (stream.peek() === ".") {
      stream.next();
      fraction = `.${readDigits(stream)}`;
    }
    if (digits === "" && fraction.length < 2) {
      stream.reload();
      return symbol;
    }
    return symbol + sign + digits + fraction;
  },
});

// --- names and variables ---

const nameReader = readers.custom<SqlserverTokenType>("ident", {
  startsWith: isNameStart,
  display: "a name",
  read: (stream) => {
    const start = stream.position();
    const first = stream.peek();
    if (first === "@") {
      const value = stream.next() + readWhile(stream, isNamePart);
      checkLength(stream, value, start);
      return { value, type: value.startsWith("@@") ? "sysvar" : "variable" };
    }
    const value = readWhile(stream, isNamePart);
    checkLength(stream, value, start);
    // A name touching a single `:` is a label (`lbl:`; `a::b` is a static call).
    if (stream.peek() === ":" && lookAhead(stream, () => true, 2) !== "::") {
      return { value: value + stream.next(), type: "label" };
    }
    return value;
  },
});

// --- operators ---

const operatorReader = readers.custom<SqlserverTokenType>("op", {
  startsWith: "!<>=+-*/%&|^~:",
  display: "an operator",
  read: (stream) => {
    const ahead = lookAhead(stream, () => true, 2);
    const op = OPERATORS.find((candidate) => ahead.startsWith(candidate));
    return op === undefined ? null : consume(stream, op.length);
  },
});

// --- GO lines (script lexers) ---

// `GO`, any case, first on its line (no token, comment included, ends on its
// row before it), then an optional count after spaces or tabs, then only
// spaces or tabs and an optional `--` comment to the end of the line. The token covers `GO` and
// its count; the comment lexes as a comment. Anything else on the line keeps
// `GO` a name (`GO;`, `GOTO`, `GO2`, `GO /* x */`). sqlcmd also refuses some
// near misses (`GO /* x */`, `GO(2)`) and doesn't nest comments when it looks
// for `GO`; the script splitter reports and follows those, not the lexer.
const GO_LINE = /^(go(?:[ \t]+\d+)?)[ \t]*(?:--[^\r\n]*)?\r?$/i;

const goReader: Reader<SqlserverTokenType> = {
  type: "go",
  display: "a GO line",
  startsWith: (char, stream, ctx) =>
    (char === "g" || char === "G") &&
    (ctx.lastToken === null || ctx.lastToken.position.end.row < stream.position().row),
  read: (stream) => {
    const match = GO_LINE.exec(lookAhead(stream, (char) => char !== "\n"));
    return match ? { value: consume(stream, match[1]!.length) } : null;
  },
};

// --- the lexer ---

const PUNCTUATION = { type: "punc" as const, tokens: ["(", ")", ",", ";", ".", ":", "{", "}"], display: "punctuation" };

/**
 * The lexer definition for one QUOTED_IDENTIFIER setting, with the `GO` reader
 * when `script` is set, as `defineLexer` takes it. Exported for the lexer
 * differential test.
 *
 * `comment` is not trivia here, so `ctx.lastToken` sees comments: the `GO`
 * reader needs to know whether one ends on its row. Core uses trivia for
 * nothing else, and the parse lexers drop comments anyway.
 */
export const sqlserverLexerDef = (
  flags: SqlserverLexFlags,
  { script = false }: { script?: boolean } = {},
): LexerDef<SqlserverTokenType> => ({
  punctuation: PUNCTUATION,
  readers: [
    ...(script ? [goReader] : []),
    lineComment,
    blockComment,
    numberReader,
    stringReader(flags),
    nationalString,
    quotedName("[", "]"),
    ...(flags.quotedIdentifier ? [quotedName('"', '"')] : []),
    moneyReader,
    nameReader,
    operatorReader,
  ],
  whitespace: WHITESPACE,
});

// --- token streams ---

/**
 * A token as the grammar reads it: bare names' and `$word`s' ASCII letters
 * folded to lower case in `value`, the spelling as written in `raw`, and in
 * `origin` the batch it came from (script.ts's batch object, whose `stream` is
 * the stream that made it until the parse ends; null for the parse lexers).
 * Side data lives on the token, not in WeakMaps: a WeakMap entry per
 * token made garbage collection most of a small parse's time.
 */
export interface ParseToken extends Token<SqlserverTokenType> {
  raw: string;
  origin: object | null;
}

/**
 * The name a token spells, as written. The parse streams fold bare names' and
 * `$word`s' ASCII letters to lower case so keywords match exactly; this gives
 * the original back (SQL Server keeps a name's case; comparing is the
 * collation's business).
 */
export const rawName = (token: Token<SqlserverTokenType>): string => (token as Partial<ParseToken>).raw ?? token.value;

/** A label token's name, without its `:`; `raw` for the spelling as written. */
export const labelName = (token: Token<SqlserverTokenType>, raw = false): string =>
  (raw ? rawName(token) : token.value).slice(0, -1);

const ASCII_UPPER = /[A-Z]/g;
const lowerAscii = (letter: string) => letter.toLowerCase();
/** `value` with its ASCII letters in lower case, and nothing else changed. */
const foldAscii = (value: string): string => {
  for (let i = 0; i < value.length; i++) {
    // Outside ASCII, `toLowerCase` would fold more than ASCII letters.
    if (value.charCodeAt(i) > 127) return value.replace(ASCII_UPPER, lowerAscii);
  }
  return value.toLowerCase();
};

/** The grammar's copy of `token`: names folded, the spelling kept in `raw`, tagged with `origin`. */
const toParseToken = (token: Token<SqlserverTokenType>, origin: object | null): ParseToken => {
  const { type, value } = token;
  return {
    type,
    value: type === "ident" || type === "dollar" || type === "label" ? foldAscii(value) : value,
    position: token.position,
    raw: value,
    origin,
  };
};

/**
 * `convert` applied to each token of `tokens`, once: a one-slot cache hands
 * the same result to every peek and the next(). That is exact because these
 * streams are read in order (core's parse context buffers tokens itself and
 * never rewinds the stream), and the core lexer hands the same object to a
 * token's peeks and its next().
 */
const mapped = <T extends Token<SqlserverTokenType>>(
  tokens: TokenStream<SqlserverTokenType>,
  convert: (token: Token<SqlserverTokenType>) => T,
): TokenStream<SqlserverTokenType> => {
  let seen: Token<SqlserverTokenType> | null = null;
  let out: T | null = null;
  const map = (token: Token<SqlserverTokenType> | null): T | null => {
    if (token === null) return null;
    if (token !== seen) {
      seen = token;
      out = convert(token);
    }
    return out;
  };
  return { ...tokens, next: () => map(tokens.next()), peek: () => map(tokens.peek()) };
};

const shiftPosition = (p: Position, row: number, col: number): Position =>
  p.row === 1 ? { row: p.row + row, col: p.col + col } : { row: p.row + row, col: p.col };

/** `tokens` with every position moved by `row` rows (and `col` columns on its first row), lexer errors included. */
const shifted = (
  tokens: TokenStream<SqlserverTokenType>,
  row: number,
  col: number,
): TokenStream<SqlserverTokenType> => {
  const moved = mapped(tokens, ({ type, value, position }) => ({
    type,
    value,
    position: { start: shiftPosition(position.start, row, col), end: shiftPosition(position.end, row, col) },
  }));
  const guard = <T>(read: () => T): T => {
    try {
      return read();
    } catch (error) {
      if (!(error instanceof ParseError)) throw error;
      throw new ParseError(error.msg, shiftPosition(error.start, row, col), shiftPosition(error.end, row, col));
    }
  };
  return {
    next: () => guard(moved.next),
    peek: () => guard(moved.peek),
    eof: () => guard(tokens.eof),
    croak: (message, start, end) => {
      throw new ParseError(message, start, end);
    },
    position: () => shiftPosition(tokens.position(), row, col),
  };
};

/**
 * What the grammar reads from one lexer's tokens: positions moved by `row`
 * rows (and `col` columns on the first row; none when both are 0), comments
 * dropped (and reported to `collectComments`), bare names folded, each token
 * tagged with `origin`. The script stream (script.ts) runs it on each batch.
 */
export const parseTokens = (
  tokens: TokenStream<SqlserverTokenType>,
  row = 0,
  col = 0,
  origin: object | null = null,
): TokenStream<SqlserverTokenType> =>
  mapped(withoutComments(row === 0 && col === 0 ? tokens : shifted(tokens, row, col)), (token) =>
    toParseToken(token, origin),
  );

export interface SqlserverLexers {
  /** Every token of one batch, comments included, names as written: for tools. */
  lexer: Lexer<SqlserverTokenType>;
  /** What the grammar reads from one batch: no comments (reported to `collectComments`), bare names folded. */
  parseLexer: Lexer<SqlserverTokenType>;
  /** `lexer` over a whole script, with `GO` lines as `go` tokens. */
  scriptLexer: Lexer<SqlserverTokenType>;
}

const parsing = (base: Lexer<SqlserverTokenType>): Lexer<SqlserverTokenType> => ({
  labels: base.labels,
  tokenize: (input) => parseTokens(base.tokenize(input)),
});

const built = new Map<boolean, SqlserverLexers>();

/** The lexers for one QUOTED_IDENTIFIER setting, built on first use and kept (two at most). */
export const createSqlserverLexer = (flags: SqlserverLexFlags): SqlserverLexers => {
  let lexers = built.get(flags.quotedIdentifier);
  if (lexers === undefined) {
    const lexer = defineLexer<SqlserverTokenType>(sqlserverLexerDef(flags));
    const scriptLexer = defineLexer<SqlserverTokenType>(sqlserverLexerDef(flags, { script: true }));
    lexers = { lexer, parseLexer: parsing(lexer), scriptLexer };
    built.set(flags.quotedIdentifier, lexers);
  }
  return lexers;
};
