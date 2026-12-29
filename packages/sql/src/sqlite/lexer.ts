import {
  createInputStream,
  defineLexer,
  type InputStream,
  type Lexer,
  type LexerDef,
  type Position,
  readers,
  type Token,
  type TokenStream,
} from "@parser-kit/core";
import { withoutComments } from "../shared/lexer/comments";
import { type ScriptScan, scanScript, statementEnds } from "./script";

// The SQLite 3.55 lexer (3.39 accepted too), public through `sqlite.lexer` and
// `sqlite.scriptLexer`; the grammar reads its parse lexers. It follows SQLite's own
// tokenizer (`tokenize.c`), checked against the engine: three quoted-name
// styles, `'…'` strings with `''` only, `x'…'` blobs, numbers with `_` digit
// separators, five parameter forms with TCL suffixes, `--` and non-nesting
// `/* */` comments (an unterminated one runs to the end), and a closed list of
// operators. It has no modes and no context: a token's reading never depends
// on the tokens before it, as in SQLite.
//
// Every lexing error is SQLite's `unrecognized token: "<text>"`, spanning the
// bad token, which starts where `sqlite3_error_offset` points. The quoted text
// is the engine's. A misplaced digit separator is no lexing error: SQLite
// reports it from the grammar, and so will ours (`separatorError`).
export type SqliteTokenType =
  // An unquoted name or keyword (the parse stream folds its ASCII letters).
  | "ident"
  // `"…"`, `` `…` `` or `[…]`: always a name to the tokenizer (a double-quoted
  // one falls back to a string only at name resolution, when DQS is on).
  | "qident"
  | "string"
  // `x'…'`; the value is the hex digits.
  | "blob"
  // As written, separators included: `1_000`, `0x1F`, `.5e3`.
  | "number"
  // As written: `?`, `?1`, `:a`, `@a`, `#a`, `$a::b(c)`.
  | "param"
  | "op"
  | "punc"
  | "comment"
  // A sqlite3 CLI dot-command line (`.mode csv`), from the script lexers only;
  // the value is the line from its `.`, without its line break.
  | "dotcommand"
  // A whitespace run led by a vertical tab (see `spaceReader`). Never handed
  // out: both lexers drop it.
  | "space";

// --- character classes (tokenize.c's, by UTF-16 unit: every non-ASCII unit is a name character) ---

/**
 * What starts a whitespace run (tokenize.c's CC_SPACE): space, \t, \n, \f,
 * \r. The run goes on over sqlite3Isspace, which adds \v (`spaceReader`).
 */
const WHITESPACE = /[ \t\n\f\r]/;
/** sqlite3Isspace: space, \t, \n, \v, \f, \r. */
const isSpace = (char: string) => char !== "" && /[ \t\n\v\f\r]/.test(char);
const isDigit = (char: string) => char >= "0" && char <= "9";
const isHexDigit = (char: string) => /^[0-9a-fA-F]$/.test(char);
/** IdChar: ASCII letters, digits, `_`, `$` and any non-ASCII character. */
const isIdChar = (char: string) => /^[0-9A-Za-z_$]$/.test(char) || (char !== "" && char.charCodeAt(0) >= 0x80);
/** Where an unquoted name may start: an ASCII letter, `_` or any non-ASCII character (not a digit or `$`). */
const isNameStart = (char: string) => /^[A-Za-z_]$/.test(char) || (char !== "" && char.charCodeAt(0) >= 0x80);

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

/** SQLite's one lexing error: `text`, from `start` to where the stream stands. */
const unrecognized = (stream: InputStream, text: string, start: Position): never =>
  stream.croak(`unrecognized token: "${text}"`, start, stream.position());

/**
 * The next character, refusing NUL. The C API ends a statement at a NUL
 * (what follows is the tail, and a quote holding one is unterminated); a JS
 * string has no terminator, so the lexer refuses NUL rather than drop the rest.
 */
const nextChar = (stream: InputStream): string => {
  if (stream.peek() === "\0") {
    const at = stream.position();
    stream.next();
    return unrecognized(stream, "\0", at);
  }
  return stream.next();
};

// --- whitespace ---

// A vertical tab is whitespace only inside a run another whitespace character
// started: tokenize.c reads a run over sqlite3Isspace (\v included), but \v
// starts no token itself. Core skips the runs \v isn't in; here a \v whose
// run had begun (anything but a token, comments included, ends right before
// it) reads the rest of the run as a `space` token, which the lexers drop.
const spaceReader = readers.custom<SqliteTokenType>("space", {
  startsWith: "\v",
  display: "whitespace",
  read: (stream, ctx) => {
    const start = stream.position();
    const before = ctx.lastToken?.position.end ?? { row: 1, col: 0 };
    if (before.row === start.row && before.col === start.col) return unrecognized(stream, stream.next(), start);
    return readWhile(stream, isSpace);
  },
});

// --- comments ---

// `--` to the end of the line: only LF ends it, as in tokenize.c.
const lineComment = readers.custom<SqliteTokenType>("comment", {
  startsWith: "-",
  display: "a comment",
  read: (stream) => {
    if (lookAhead(stream, () => true, 2) !== "--") return null;
    let value = "";
    while (!stream.eof() && stream.peek() !== "\n") value += nextChar(stream);
    return value;
  },
});

// `/* … */`, not nested. An unterminated one runs to the end of input, but `/*`
// as the input's last two characters is `/` and `*`: tokenize.c needs a third.
const blockComment = readers.custom<SqliteTokenType>("comment", {
  startsWith: "/",
  display: "a comment",
  read: (stream) => {
    const lead = lookAhead(stream, () => true, 3);
    if (!lead.startsWith("/*") || lead.length < 3) return null;
    let value = consume(stream, 2);
    while (!stream.eof()) {
      const char = nextChar(stream);
      value += char;
      if (char === "*" && stream.peek() === "/") return value + stream.next();
    }
    return value;
  },
});

// --- strings, quoted names and blobs ---

/**
 * A `'…'`, `"…"` or `` `…` `` body, the cursor on its opening quote: doubled
 * quotes and nothing else. Running off the end is an error spanning the rest.
 * (Not `src/shared/lexer/quoted.ts`'s reader: SQLite stops at a NUL.)
 */
const readQuoted = (stream: InputStream, quote: string): string => {
  const start = stream.position();
  let raw = stream.next();
  let value = "";
  for (;;) {
    if (stream.eof()) return unrecognized(stream, raw, start);
    const char = nextChar(stream);
    raw += char;
    if (char !== quote) {
      value += char;
    } else if (stream.peek() === quote) {
      raw += stream.next();
      value += quote;
    } else {
      return value;
    }
  }
};

const stringReader = readers.custom<SqliteTokenType>("string", {
  startsWith: "'",
  display: "a string",
  read: (stream) => readQuoted(stream, "'"),
});

// Which quote each quoted name was written with, by its start in its input:
// the token's value is unquoted, and the parse streams attach the quote to the
// token (`quoteOf`).
const quoteStarts = new WeakMap<InputStream, Map<string, NameQuote>>();
const positionKey = (position: Position) => `${position.row}:${position.col}`;

const quotedName = readers.custom<SqliteTokenType>("qident", {
  startsWith: '"`[',
  display: "a quoted name",
  read: (stream) => {
    let starts = quoteStarts.get(stream);
    if (starts === undefined) quoteStarts.set(stream, (starts = new Map()));
    starts.set(positionKey(stream.position()), stream.peek() as NameQuote);
    if (stream.peek() !== "[") return readQuoted(stream, stream.peek());
    // `[…]` ends at the first `]`, with no escape.
    const start = stream.position();
    let raw = stream.next();
    let value = "";
    for (;;) {
      if (stream.eof()) return unrecognized(stream, raw, start);
      const char = nextChar(stream);
      raw += char;
      if (char === "]") return value;
      value += char;
    }
  },
});

// `x'…'` / `X'…'`: an even number of hex digits. Otherwise the error runs to
// the next quote, inclusive, or the end. `x` with no quote is a name.
const blobReader = readers.custom<SqliteTokenType>("blob", {
  startsWith: "xX",
  display: "a blob",
  read: (stream) => {
    if (lookAhead(stream, () => true, 2).slice(1) !== "'") return null;
    const start = stream.position();
    let raw = consume(stream, 2);
    const digits = readWhile(stream, isHexDigit);
    raw += digits;
    if (stream.peek() === "'" && digits.length % 2 === 0) {
      stream.next();
      return digits;
    }
    while (!stream.eof() && stream.peek() !== "'") raw += nextChar(stream);
    if (!stream.eof()) raw += stream.next();
    return unrecognized(stream, raw, start);
  },
});

// --- numbers ---

/** The text sqlite3DequoteNumber quotes for `text`, or null when every `_` sits between two digits of its kind. */
const separatorReport = (text: string): string | null => {
  const isDigitOf = /^0[xX]/.test(text) ? isHexDigit : isDigit;
  // It drops each `_` in place, copying what follows down, and reports a bad
  // one with the buffer as it stands then, half copied; the last report wins.
  const buffer = [...text];
  let out = 0;
  let reported: string | null = null;
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== "_") buffer[out++] = text[i]!;
    else if (!isDigitOf(text[i - 1] ?? "") || !isDigitOf(text[i + 1] ?? "")) reported = buffer.join("");
  }
  return reported;
};

/**
 * SQLite's error for a number token whose `_` separators aren't each between
 * two digits (`1_`, `1__0`, `1._5`), or null. SQLite raises it from the
 * grammar, when it reduces the term (after reading the next token, so a bad
 * token after it is reported first), with no offset, quoting its half-dequoted
 * copy of the number (`1_2_` is quoted `122_`). So the lexer hands such a
 * number out, and the grammar (L3) reports this on it.
 */
export const separatorError = (text: string): string | null => {
  const report = separatorReport(text);
  return report === null ? null : `unrecognized token: "${report}"`;
};

const HEX = /^0[xX][0-9a-fA-F]+/;

// Decimals (`1`, `1.`, `.5`, `1e5`) and hex integers (`0x1F`), with `_` digit
// separators (3.46+) between two digits. A number running into name
// characters is one error token (`1a`, `0xg`), as in tokenize.c. A `.` not
// followed by a digit is punctuation.
const numberReader = readers.custom<SqliteTokenType>("number", {
  startsWith: "0123456789.",
  display: "a number",
  read: (stream) => {
    if (stream.peek() === "." && !isDigit(lookAhead(stream, () => true, 2)[1] ?? "")) return null;
    const start = stream.position();
    // Hex: 3.55 reads `0x`, hex digits and separators, then any name characters
    // into the same (then invalid) token. 3.39 reads `0x` and hex digits and
    // stops, so `0x1g` is a number and an alias there. Under the union rule
    // (accept what either engine accepts), the 3.39 split is taken when
    // 3.55's reading is an error and 3.39 reads the rest as a name.
    const run = lookAhead(stream, isIdChar);
    const hex = HEX.exec(run);
    if (hex) {
      if (/^0[xX][0-9a-fA-F_]+$/.test(run) && separatorReport(run) === null) return consume(stream, run.length);
      // 3.39's split, unless the rest starts with `$`: a parameter there, no
      // alias, so 3.39 refuses too, and the error is 3.55's.
      if (run[hex[0].length] !== "$") return consume(stream, hex[0].length);
      consume(stream, run.length);
      return unrecognized(stream, run, start);
    }
    const digits = () => readWhile(stream, (char) => isDigit(char) || char === "_");
    let text = digits();
    if (stream.peek() === ".") text += stream.next() + digits();
    const [e, sign, digit] = lookAhead(stream, () => true, 3);
    if ((e === "e" || e === "E") && (isDigit(sign ?? "") || ((sign === "+" || sign === "-") && isDigit(digit ?? "")))) {
      text += consume(stream, isDigit(sign ?? "") ? 1 : 2) + digits();
    }
    const tail = readWhile(stream, isIdChar);
    if (tail !== "") return unrecognized(stream, text + tail, start);
    // A misplaced separator is the grammar's to report (`separatorError`).
    return text;
  },
});

// --- names and parameters ---

const nameReader = readers.custom<SqliteTokenType>("ident", {
  startsWith: isNameStart,
  display: "a name",
  read: (stream) => readWhile(stream, isIdChar),
});

// `?` and `?NNN` (digits only; the range is the grammar's check). `:`, `@`,
// `#` and `$` followed by name characters, with tokenize.c's TCL suffixes on
// all four: `::` between parts, and one `(…)` that ends the token, running to
// `)` with no whitespace. A sigil with no name character is an error.
const paramReader = readers.custom<SqliteTokenType>("param", {
  startsWith: "?:@#$",
  display: "a parameter",
  read: (stream) => {
    const start = stream.position();
    const sigil = stream.next();
    if (sigil === "?") return sigil + readWhile(stream, isDigit);
    let text = sigil;
    let named = false;
    for (;;) {
      const char = stream.peek();
      if (isIdChar(char)) {
        text += stream.next();
        named = true;
      } else if (char === "(" && named) {
        text += stream.next();
        while (!stream.eof() && !isSpace(stream.peek()) && stream.peek() !== ")") text += nextChar(stream);
        if (stream.peek() !== ")") return unrecognized(stream, text, start);
        return text + stream.next();
      } else if (char === ":" && lookAhead(stream, () => true, 2) === "::") {
        text += consume(stream, 2);
      } else {
        break;
      }
    }
    return named ? text : unrecognized(stream, text, start);
  },
});

// --- operators and stray characters ---

const OPERATORS = [
  "->>",
  "||",
  "->",
  "==",
  "!=",
  "<>",
  "<=",
  ">=",
  "<<",
  ">>",
  "=",
  "<",
  ">",
  "+",
  "-",
  "*",
  "/",
  "%",
  "&",
  "|",
  "~",
];
const operatorReader = readers.custom<SqliteTokenType>("op", {
  startsWith: "|-=!<>+*/%&~",
  display: "an operator",
  read: (stream) => {
    const start = stream.position();
    const ahead = lookAhead(stream, () => true, 3);
    const op = OPERATORS.find((candidate) => ahead.startsWith(candidate));
    // `!` not before `=`.
    if (op === undefined) return unrecognized(stream, stream.next(), start);
    return consume(stream, op.length);
  },
});

// Characters no token starts with: control characters (whitespace aside),
// DEL, NUL, `^`, `{`, `}`, `\` and a stray `]`.
const isStray = (char: string) => {
  const code = char === "" ? -1 : char.charCodeAt(0);
  return (
    (code >= 0 && code < 0x20 && !isSpace(char)) || code === 0x7f || (char.length === 1 && "^{}\\]".includes(char))
  );
};
const strayReader = readers.custom<SqliteTokenType>("op", {
  startsWith: isStray,
  display: "a character",
  read: (stream) => {
    const start = stream.position();
    return unrecognized(stream, stream.next(), start);
  },
});

// --- the lexer ---

/** The lexer definition, as `defineLexer` takes it. Exported for the lexer differential test. */
export const sqliteLexerDef = (): LexerDef<SqliteTokenType> => ({
  punctuation: { type: "punc", tokens: ["(", ")", ",", ";", "."], display: "punctuation" },
  readers: [
    spaceReader,
    lineComment,
    blockComment,
    numberReader,
    stringReader,
    quotedName,
    blobReader,
    nameReader,
    paramReader,
    operatorReader,
    strayReader,
  ],
  whitespace: WHITESPACE,
  // Comments are not trivia: `spaceReader` needs to see that one ends right
  // before a \v. Nothing else reads the lexer context.
  trivia: ["space"],
});

// --- the parse stream ---
// The parse streams hand out tokens of their own (`ParseToken`), each carrying
// what the grammar asks of it beyond its type and value: the name as written,
// its quote, the token before it and the text it was read from. They are
// fields, not entries in module-level WeakMaps: one entry per token ever
// parsed made V8's garbage collector most of `parse`'s cost.

/**
 * `tokens` with each token replaced by `map(token)`, the same replacement on
 * every peek. One slot is enough: these streams are read strictly in order
 * (core's `tryParse` buffers in the parse context, never rewinding the
 * stream), so a peeked token is the next one `next` returns.
 */
const mapped = (
  tokens: TokenStream<SqliteTokenType>,
  map: (token: Token<SqliteTokenType>) => Token<SqliteTokenType>,
) => {
  let lastIn: Token<SqliteTokenType> | null = null;
  let lastOut: Token<SqliteTokenType> | null = null;
  const convert = (token: Token<SqliteTokenType> | null) => {
    if (token === null) return null;
    if (token !== lastIn) {
      lastIn = token;
      lastOut = map(token);
    }
    return lastOut;
  };
  return { ...tokens, next: () => convert(tokens.next()), peek: () => convert(tokens.peek()), eof: () => tokens.eof() };
};

/**
 * The name a token spells, as written. The parse stream folds a name's ASCII
 * letters to lower case so keywords match exactly everywhere; this gives the
 * original back. SQLite compares names case-insensitively for ASCII only, and
 * the AST keeps them as written.
 */
export const rawName = (token: Token<SqliteTokenType>): string => (token as ParseToken).raw ?? token.value;

/** A parse stream's token. Internal: the grammar copies values and spans out of it, never the token. */
interface ParseToken extends Token<SqliteTokenType> {
  /** The name as written, when folding changed it. */
  raw: string | undefined;
  /** A quoted name's quote. */
  quote: NameQuote | undefined;
  /** The token the stream handed out before this one (null for the first). */
  prev: Token<SqliteTokenType> | null;
  /** The text the stream read. */
  source: Recorded;
}

const ASCII_UPPER = /[A-Z]/g;
const lower = (letter: string) => letter.toLowerCase();

/** The quote a quoted name (`qident`) was written with. */
export type NameQuote = '"' | "`" | "[";

const tokenQuotes = new WeakMap<Token<SqliteTokenType>, NameQuote>();

/**
 * The quote a `qident` token was written with (`"x"`, `` `x` ``, `[x]`),
 * from either lexer's stream; undefined for any other token. The quote
 * matters to SQLite: an unknown `"x"` falls back to a string where DQS is on.
 */
export const quoteOf = (token: Token<SqliteTokenType>): NameQuote | undefined =>
  (token as ParseToken).quote ?? tokenQuotes.get(token);

export interface SqliteLexers {
  /** Every token, comments included, names as written: for tools. */
  lexer: Lexer<SqliteTokenType>;
  /** What the grammar reads: no comments (reported to `collectComments`), unquoted names folded. */
  parseLexer: Lexer<SqliteTokenType>;
  /** `lexer` for a sqlite3 CLI script: each dot-command line one `dotcommand` token, each `#` line the CLI drops a `comment`. */
  scriptLexer: Lexer<SqliteTokenType>;
  /** `parseLexer` for a sqlite3 CLI script, with the same CLI lines (the `#` lines reported as comments). */
  scriptParseLexer: Lexer<SqliteTokenType>;
  /**
   * `parseLexer` that reads its whole input first and records where
   * `sqlite3_complete` ends each statement (`statementEnds`), so a diagnosis
   * can resume after a failed statement (`scriptScanOf`). Only `sqlite.diagnose`
   * uses it; `parse` keeps `parseLexer`, which skips the scan.
   */
  recoveringParseLexer: Lexer<SqliteTokenType>;
}

// --- the CLI's lines ---
// The script lexers read their whole input first and run `scanScript` over it
// (script.ts), which finds the lines the sqlite3 CLI reads itself. Two readers,
// tried before every other, take such a line whole at its column-0 `.` or `#`,
// so no SQL rule runs inside it (`.print it's`). They look the row up in the
// scan made for the stream they read, so core's rewinds (snapshot / reload)
// can't confuse them; on any other stream they decline.

/** Per stream a script lexer reads: each CLI line's row, with its kind and length. */
const cliRows = new WeakMap<InputStream, Map<number, { kind: "dot" | "hash"; length: number }>>();

const cliLineReader = (first: "." | "#") =>
  readers.custom<SqliteTokenType>(first === "." ? "dotcommand" : "comment", {
    startsWith: first,
    display: first === "." ? "a dot-command" : "a comment",
    read: (stream) => {
      const { row, col } = stream.position();
      const line = col === 0 ? cliRows.get(stream)?.get(row) : undefined;
      if (line === undefined || line.kind !== (first === "." ? "dot" : "hash")) return null;
      return consume(stream, line.length);
    },
  });

// A script's first line goes into the CLI's empty buffer without its leading
// whitespace (isspace, \v too), so SQLite never sees a \v that starts the text,
// which `spaceReader` would refuse (no whitespace run began before it). After
// a line break, a \v is inside the run the \n began.
const leadingSpaceReader = readers.custom<SqliteTokenType>("space", {
  startsWith: "\v",
  display: "whitespace",
  read: (stream) => {
    const { row, col } = stream.position();
    if (row !== 1 || col !== 0 || !cliRows.has(stream)) return null;
    return readWhile(stream, isSpace);
  },
});

const scriptLexerDef = (): LexerDef<SqliteTokenType> => {
  const def = sqliteLexerDef();
  return {
    ...def,
    readers: [leadingSpaceReader, cliLineReader("."), cliLineReader("#"), ...(def.readers ?? [])],
  };
};

/** The whole of `input`, read to its end. */
const drain = (input: InputStream): string => {
  let text = "";
  while (!input.eof()) text += input.next();
  return text;
};

/** `stream` with `scan`'s CLI lines registered for it, so the CLI-line readers take them. */
const withCliLines = (stream: InputStream, scan: ScriptScan): InputStream => {
  const rows = new Map<number, { kind: "dot" | "hash"; length: number }>();
  for (const line of scan.lines) rows.set(line.row, { kind: line.kind, length: line.end - line.start });
  cliRows.set(stream, rows);
  return stream;
};

/** `tokens` without its `space` tokens. */
const withoutSpace = (tokens: TokenStream<SqliteTokenType>): TokenStream<SqliteTokenType> => {
  const peek = () => {
    let token = tokens.peek();
    while (token !== null && token.type === "space") {
      tokens.next();
      token = tokens.peek();
    }
    return token;
  };
  return {
    ...tokens,
    peek,
    next: () => {
      peek();
      return tokens.next();
    },
    eof: () => peek() === null,
  };
};

// --- source text ---
// SQLite quotes some source text verbatim in its messages (a STRICT column's
// declared type, as written from its first token to its last). The parse
// stream reads its text whole first and keeps it, so the grammar can slice it.

interface Recorded {
  text: string;
  /** Where each row starts in `text` (row 1 at 0). */
  rows: number[];
  /** For a script or a recovering parse, the text's scan (where statements end, by `sqlite3_complete`). */
  scan?: ScriptScan;
}

/** `text`'s record: the text and where each of its rows starts. */
const recorded = (text: string, scan?: ScriptScan): Recorded => {
  const rows = [0];
  for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n", at + 1)) rows.push(at + 1);
  return scan === undefined ? { text, rows } : { text, rows, scan };
};

/**
 * The source text from the start of `first` to the end of `last`, as written
 * (comments and spacing included), from the parse stream that read them;
 * undefined for tokens it didn't read.
 */
export const sourceBetween = (first: Token<SqliteTokenType>, last: Token<SqliteTokenType>): string | undefined => {
  const source = (first as Partial<ParseToken>).source;
  if (source === undefined) return undefined;
  const at = ({ row, col }: { row: number; col: number }) => source.rows[row - 1]! + col;
  return source.text.slice(at(first.position.start), at(last.position.end));
};

/** The UTF-16 offset of `position` in the text the parse stream that read `token` reads; undefined for other tokens. */
export const offsetOf = (token: Token<SqliteTokenType>, position: Position): number | undefined => {
  const source = (token as Partial<ParseToken>).source;
  return source === undefined ? undefined : source.rows[position.row - 1]! + position.col;
};

/** The scan of the text the script or recovering parse stream that read `token` reads; undefined for other tokens. */
export const scriptScanOf = (token: Token<SqliteTokenType>): ScriptScan | undefined =>
  (token as Partial<ParseToken>).source?.scan;

// --- the token before ---
// SQLite's tokenizer decides OVER and FILTER by the token before them (`)`),
// which the grammar can't peek back at. The parse stream records, for each
// token it hands out, the one it handed out before it (comments are gone by
// then, as they are to SQLite's `lastTokenParsed`).

/** The token the parse stream read just before `token` (null for the first), or undefined for one it didn't read. */
export const previousToken = (token: Token<SqliteTokenType>): Token<SqliteTokenType> | null | undefined =>
  (token as Partial<ParseToken>).prev;

let built: SqliteLexers | undefined;

/** The lexers, built on first use and kept. */
export const createSqliteLexer = (): SqliteLexers => {
  if (built === undefined) {
    const lexers = (def: LexerDef<SqliteTokenType>) => {
      const base = defineLexer<SqliteTokenType>(def);
      const tokenize = (input: InputStream) =>
        mapped(withoutSpace(base.tokenize(input)), (token) => {
          if (token.type === "qident") {
            const quote = quoteStarts.get(input)?.get(positionKey(token.position.start));
            if (quote !== undefined) tokenQuotes.set(token, quote);
          }
          return token;
        });
      // The text is read whole first, so the stream core's lexer reads is
      // createInputStream's own (its scan fast path stays on) and every token
      // can point at the text it came from.
      const parseTokenize = (text: string, scan?: ScriptScan, wrap = (stream: InputStream) => stream) => {
        const source = recorded(text, scan);
        let last: Token<SqliteTokenType> | null = null;
        return mapped(withoutComments(tokenize(wrap(createInputStream(text)))), (token) => {
          const value = token.type === "ident" ? token.value.replace(ASCII_UPPER, lower) : token.value;
          const out: ParseToken = {
            type: token.type,
            value,
            position: token.position,
            raw: value === token.value ? undefined : token.value,
            quote: token.type === "qident" ? tokenQuotes.get(token) : undefined,
            prev: last,
            source,
          };
          last = out;
          return out;
        });
      };
      return { labels: base.labels, tokenize, parseTokenize };
    };
    const plain = lexers(sqliteLexerDef());
    const script = lexers(scriptLexerDef());
    built = {
      lexer: { labels: plain.labels, tokenize: plain.tokenize },
      parseLexer: {
        labels: plain.labels,
        tokenize: (input) => plain.parseTokenize(drain(input)),
      },
      scriptLexer: {
        labels: script.labels,
        tokenize: (input) => {
          const text = drain(input);
          return script.tokenize(withCliLines(createInputStream(text), scanScript(text)));
        },
      },
      recoveringParseLexer: {
        labels: plain.labels,
        tokenize: (input) => {
          const text = drain(input);
          return plain.parseTokenize(text, statementEnds(text));
        },
      },
      scriptParseLexer: {
        labels: script.labels,
        tokenize: (input) => {
          const text = drain(input);
          const scan = scanScript(text);
          return script.parseTokenize(text, scan, (stream) => withCliLines(stream, scan));
        },
      },
    };
  }
  return built;
};
