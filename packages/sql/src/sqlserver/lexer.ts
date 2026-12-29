import {
  defineLexer,
  type InputStream,
  type Lexer,
  type LexerDef,
  type Position,
  type Reader,
  readers,
  type Token,
  type TokenStream,
} from "@parser-kit/core";
import { skipBlockComment, withoutComments } from "../shared/lexer/comments";
import { readQuotedBody } from "../shared/lexer/quoted";
import { CURRENCY_SYMBOLS, OPERATORS } from "./tokens";

// The SQL Server 2022 / 2019 lexer. Unexported until the dialect ships: the
// grammar (later slices) is its only user. It follows what the servers answered
// in the dialect plan's spike where that differs from Microsoft's docs or from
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
  // Script lexers only: a `GO [count]` line.
  | "go";

/** The SET option that changes lexing; the grammar's modes map onto it. */
export interface SqlserverLexFlags {
  /** QUOTED_IDENTIFIER ON (the default): `"x"` is a name; OFF: a string. */
  quotedIdentifier: boolean;
}

// --- character classes ---

const WHITESPACE = /[ \t\n\r\f\v]/;
const isDigit = (char: string) => char >= "0" && char <= "9";
const isHexDigit = (char: string) => /^[0-9a-fA-F]$/.test(char);
// SQL Server's regular identifiers: a Unicode letter, `_`, `@` or `#` first,
// then letters, combining marks, decimal digits, `_`, `@`, `$` and `#`. A JS
// string holds a supplementary character as a surrogate pair, which matches
// neither class, so it is an unexpected character.
const isLetter = (char: string) => /^[\p{L}_]$/u.test(char);
const isNameStart = (char: string) => char === "@" || char === "#" || isLetter(char);
const isNamePart = (char: string) => /^[\p{L}\p{M}\p{Nd}_@$#]$/u.test(char);
const isBlank = (char: string) => char === " " || char === "\t";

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

const MAX_NAME = 128;
// A local temp table's name (`#t`, not `##t`) is shorter: SQL Server appends a
// suffix to make it unique per session.
const MAX_TEMP_NAME = 116;

/** Croaks, over the token from `start`, when a name is longer than SQL Server allows. */
const checkLength = (stream: InputStream, name: string, start: Position, bare: boolean) => {
  if (name.length > MAX_NAME) {
    stream.croak(`Identifier is too long (more than ${MAX_NAME} characters)`, start, stream.position());
  }
  if (bare && name.length > MAX_TEMP_NAME && name.startsWith("#") && !name.startsWith("##")) {
    stream.croak(`Temporary table name is too long (more than ${MAX_TEMP_NAME} characters)`, start, stream.position());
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

/** `[…]` (closing `]`, `]]` for one) or `"…"`: not empty and at most 128 characters once decoded. */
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
      const name = decode(value);
      if (name === "") stream.croak("Empty quoted identifier", start, stream.position());
      checkLength(stream, name, start, false);
      return name;
    },
  });

// --- numbers ---

const readDigits = (stream: InputStream) => readWhile(stream, isDigit);

// After a mantissa: `e` or `E`, then a sign if a digit follows it, then digits,
// which may be missing (`1e` is float 1). Always takes a bare `e`.
const readExponent = (stream: InputStream): string => {
  const [e, sign, digit] = lookAhead(stream, () => true, 3);
  if (e !== "e" && e !== "E") return "";
  if ((sign === "+" || sign === "-") && isDigit(digit ?? "")) return consume(stream, 2) + readDigits(stream);
  return stream.next() + readDigits(stream);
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

// A currency symbol, then blanks (no line break), a sign and digits with an
// optional fraction, no exponent; the blanks and sign only when digits follow.
// A symbol alone is money 0. The value drops the blanks: `$ -5` is `$-5`.
// `$` directly followed by a letter or `_` is a `$word` instead.
const moneyReader = readers.custom<SqlserverTokenType>("money", {
  startsWith: (char) => CURRENCY_SYMBOLS.has(char),
  display: "a money literal",
  read: (stream) => {
    const symbol = stream.next();
    if (symbol === "$" && isLetter(stream.peek())) {
      return { value: symbol + readWhile(stream, isNamePart), type: "dollar" };
    }
    stream.snapshot();
    readWhile(stream, isBlank);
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
      return { value, type: value.startsWith("@@") ? "sysvar" : "variable" };
    }
    const value = readWhile(stream, isNamePart);
    checkLength(stream, value, start, true);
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
// row before it), then an optional count after blanks, then only blanks and
// an optional `--` comment to the end of the line. The token covers `GO` and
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

/** `tokens` with each token replaced by `map(token)`, the same replacement on every peek. */
const mapped = (
  tokens: TokenStream<SqlserverTokenType>,
  map: (token: Token<SqlserverTokenType>) => Token<SqlserverTokenType>,
) => {
  const seen = new WeakMap<Token<SqlserverTokenType>, Token<SqlserverTokenType>>();
  const convert = (token: Token<SqlserverTokenType> | null) => {
    if (token === null) return null;
    let out = seen.get(token);
    if (out === undefined) seen.set(token, (out = map(token)));
    return out;
  };
  return { ...tokens, next: () => convert(tokens.next()), peek: () => convert(tokens.peek()), eof: () => tokens.eof() };
};

// The raw text of every case-folded token, keyed by the folded copy.
const rawNames = new WeakMap<Token<SqlserverTokenType>, string>();

/**
 * The name a token spells, as written. The parse streams fold bare names' and
 * `$word`s' ASCII letters to lower case so keywords match exactly; this gives
 * the original back (SQL Server keeps a name's case; comparing is the
 * collation's business).
 */
export const rawName = (token: Token<SqlserverTokenType>): string => rawNames.get(token) ?? token.value;

const ASCII_UPPER = /[A-Z]/g;
const fold = (token: Token<SqlserverTokenType>): Token<SqlserverTokenType> => {
  if (token.type !== "ident" && token.type !== "dollar") return token;
  const folded = token.value.replace(ASCII_UPPER, (letter) => letter.toLowerCase());
  if (folded === token.value) return token;
  const copy = { ...token, value: folded };
  rawNames.set(copy, token.value);
  return copy;
};

export interface SqlserverLexers {
  /** Every token of one batch, comments included, names as written: for tools. */
  lexer: Lexer<SqlserverTokenType>;
  /** What the grammar reads from one batch: no comments (reported to `collectComments`), bare names folded. */
  parseLexer: Lexer<SqlserverTokenType>;
  /** `lexer` over a whole script, with `GO` lines as `go` tokens. */
  scriptLexer: Lexer<SqlserverTokenType>;
  /** `parseLexer` over a whole script, with `GO` lines as `go` tokens. */
  scriptParseLexer: Lexer<SqlserverTokenType>;
}

const parsing = (base: Lexer<SqlserverTokenType>): Lexer<SqlserverTokenType> => ({
  labels: base.labels,
  tokenize: (input) => mapped(withoutComments(base.tokenize(input)), fold),
});

const built = new Map<boolean, SqlserverLexers>();

/** The lexers for one QUOTED_IDENTIFIER setting, built on first use and kept (two at most). */
export const createSqlserverLexer = (flags: SqlserverLexFlags): SqlserverLexers => {
  let lexers = built.get(flags.quotedIdentifier);
  if (lexers === undefined) {
    const lexer = defineLexer<SqlserverTokenType>(sqlserverLexerDef(flags));
    const scriptLexer = defineLexer<SqlserverTokenType>(sqlserverLexerDef(flags, { script: true }));
    lexers = { lexer, parseLexer: parsing(lexer), scriptLexer, scriptParseLexer: parsing(scriptLexer) };
    built.set(flags.quotedIdentifier, lexers);
  }
  return lexers;
};
