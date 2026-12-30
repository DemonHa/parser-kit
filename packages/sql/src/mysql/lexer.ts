import {
  defineLexer,
  type Grammar,
  type InputStream,
  type LexContext,
  type Lexer,
  type LexerDef,
  ParseError,
  type Position,
  type Reader,
  readers,
  type Token,
  type TokenStream,
} from "@parser-kit/core";
import { withoutComments } from "../shared/lexer/comments";
import { readQuotedBody } from "../shared/lexer/quoted";
import { INTRODUCER_CHARSETS } from "./keywords";

// The MySQL 8.4 / 8.0 lexer, public only as `mysql.lexer` and (through
// `script.ts`) `mysql.scriptLexer`. It follows MySQL's own scanner
// (`sql_lex.cc`) and manual, not PostgreSQL's: backticked names, `'…'` and
// `"…"` strings with backslash escapes, `#` and `-- ` comments, versioned
// comments whose content is SQL, `@` and `@@` variables, and a closed list of
// operators (MySQL has no user-defined ones). Two sql_mode flags change how it
// reads: ANSI_QUOTES (`"…"` is a name) and NO_BACKSLASH_ESCAPES.
export type MysqlTokenType =
  | "ident"
  // A word that a `.` and a name character touch (`select.t`): MySQL's scanner never looks such a
  // word up as a keyword. The tool lexer hands it on as an `ident`; the parse stream as a `qident`
  // with its text as written (a name, never a keyword), unless it is a character-set introducer.
  | "dotname"
  | "qident"
  | "string"
  | "nstring"
  | "hexstring"
  | "bitstring"
  | "number"
  | "op"
  | "punc"
  | "param"
  | "uservar"
  | "sysvar"
  // `` @@`name` ``: a system variable whose name is backticked right after `@@`.
  | "qsysvar"
  | "comment"
  // A versioned comment's opening `/*!NNNNN`, a nested `/*!` inside one (a
  // marker only: it doesn't push a mode), and its closing `*/`. Trivia, and
  // re-typed as `comment` in the parse stream (see `createMysqlLexer`).
  | "vopen"
  | "vnest"
  | "vclose"
  // The script lexer's (`script.ts`): a mysql client command's whole text (`DELIMITER ;;`, `\G`), and the
  // delimiter that ends a statement (`;`, `;;`, `//`). The other lexers never emit them.
  | "clientcmd"
  | "delimiter";

/** The sql_mode flags that change lexing; the grammar's modes map onto these. */
export interface MysqlLexFlags {
  ansiQuotes: boolean;
  noBackslashEscapes: boolean;
}

// --- character classes ---

const WHITESPACE = /[ \t\n\r\f\v]/;
const isDigit = (char: string) => char >= "0" && char <= "9";
const isHexDigit = (char: string) => /^[0-9a-fA-F]$/.test(char);
// MySQL's unquoted name characters: ASCII letters, digits, `$` and `_`, and
// U+0080–U+FFFF. A JS string holds a supplementary character (an emoji) as a
// surrogate pair, which MySQL rejects in names, so surrogates are excluded.
const isNonAsciiNameChar = (char: string) => {
  const code = char.charCodeAt(0);
  return code >= 0x80 && (code < 0xd800 || code > 0xdfff);
};
const isNamePart = (char: string) => /^[0-9A-Za-z$_]$/.test(char) || (char !== "" && isNonAsciiNameChar(char));
const isNameStart = (char: string) => /^[A-Za-z$_]$/.test(char) || (char !== "" && isNonAsciiNameChar(char));
// A user variable's name (and a host after `@`) also takes dots.
const isVariablePart = (char: string) => char === "." || isNamePart(char);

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

/** Whether `token` ends exactly where the stream now stands. */
const touches = (token: Token<string> | null, stream: InputStream): boolean => {
  if (token === null) return false;
  const here = stream.position();
  return token.position.end.row === here.row && token.position.end.col === here.col;
};

// --- comments ---

// `/*!` and a version: 5 digits (`Mmmrr`), or 6 (8.4's `MMmmrr`; 8.0 reads
// 5). Fewer than 5 digits are no version, and are read as the comment's content.
const readVersionedMarker = (stream: InputStream): string | null => {
  if (lookAhead(stream, () => true, 3) !== "/*!") return null;
  let value = consume(stream, 3);
  const digits = lookAhead(stream, isDigit, 6);
  if (digits.length >= 5) value += consume(stream, digits.length);
  return value;
};

const versionedOpen = readers.custom<MysqlTokenType>("vopen", {
  startsWith: "/",
  display: "a versioned comment",
  read: readVersionedMarker,
});

// A `/*!` inside a versioned comment doesn't nest: MySQL reads its content as
// part of the outer comment's, and the next `*/` closes the outer comment.
const versionedNested = readers.custom<MysqlTokenType>("vnest", {
  startsWith: "/",
  display: "a versioned comment",
  read: readVersionedMarker,
});

const versionedClose = readers.custom<MysqlTokenType>("vclose", {
  startsWith: "*",
  display: "the end of a versioned comment",
  read: (stream) => (lookAhead(stream, () => true, 2) === "*/" ? consume(stream, 2) : null),
});

// `/* … */` and `/*+ … */` hints, not nested. Inside a versioned comment
// they are comments too (a `/*!` there is a nested marker, read first).
const blockComment = readers.custom<MysqlTokenType>("comment", {
  startsWith: "/",
  display: "a comment",
  read: (stream) => {
    if (lookAhead(stream, () => true, 2) !== "/*") return null;
    const start = stream.position();
    let value = consume(stream, 2);
    for (;;) {
      if (stream.eof()) stream.croak("Unterminated comment", start, stream.position());
      const char = stream.next();
      value += char;
      if (char === "*" && stream.peek() === "/") return value + stream.next();
    }
  },
});

// `#` to the end of the line, and `--` followed by whitespace, a control
// character or the end of input (otherwise `--` is two minuses: `1--2`). Only
// LF ends the line, as in MySQL's scanner.
const lineComment = readers.custom<MysqlTokenType>("comment", {
  startsWith: "#-",
  display: "a comment",
  read: (stream) => {
    if (stream.peek() === "-") {
      const lead = lookAhead(stream, () => true, 3);
      if (!lead.startsWith("--")) return null;
      const after = lead.slice(2);
      // Whitespace or a control character (DEL included) makes it a comment.
      const code = after === "" ? 0 : after.charCodeAt(0);
      if (code > 32 && code !== 127) return null;
    }
    return readWhile(stream, (char) => char !== "\n");
  },
});

// --- strings ---

const ESCAPES: Record<string, string> = {
  "0": "\0",
  b: "\b",
  n: "\n",
  r: "\r",
  t: "\t",
  Z: "\x1a",
  // LIKE wildcards keep their backslash.
  "%": "\\%",
  _: "\\_",
};

/** A quoted body, the cursor on its opening quote: doubled quotes, and backslash escapes unless turned off. */
const readStringBody = (stream: InputStream, quote: string, escapes: boolean, start: Position): string => {
  stream.next(); // opening quote
  let value = "";
  for (;;) {
    if (stream.eof()) stream.croak("Unterminated string", start, stream.position());
    const char = stream.next();
    if (char === quote) {
      if (stream.peek() !== quote) return value;
      value += stream.next();
    } else if (char === "\\" && escapes) {
      if (stream.eof()) stream.croak("Unterminated string", start, stream.position());
      const escaped = stream.next();
      value += ESCAPES[escaped] ?? escaped;
    } else {
      value += char;
    }
  }
};

const stringReader = (flags: MysqlLexFlags) =>
  readers.custom<MysqlTokenType>("string", {
    startsWith: flags.ansiQuotes ? "'" : `'"`,
    display: "a string",
    read: (stream) => {
      const start = stream.position();
      return readStringBody(stream, stream.peek(), !flags.noBackslashEscapes, start);
    },
  });

// `N'…'` (a national string), `X'…'` (hex digits, an even count) and `b'…'`
// (binary digits). Each falls through to a name when no quote follows, and
// right after a dot that touches it (`t.x'41'`), as MySQL's scanner reads it.
const prefixedLiteral = (flags: MysqlLexFlags) =>
  readers.custom<MysqlTokenType>("nstring", {
    startsWith: "NnXxBb",
    display: "a string",
    read: (stream, ctx: LexContext) => {
      // Right after a dot that touches it, the letter is a name (`t.x'41'`).
      const last = ctx.lastToken;
      if (last?.type === "punc" && last.value === "." && touches(last, stream)) return null;
      const lead = lookAhead(stream, () => true, 2);
      if (lead.length < 2 || lead[1] !== "'") return null;
      const start = stream.position();
      const letter = stream.next().toLowerCase();
      if (letter === "n") {
        return { value: readStringBody(stream, "'", !flags.noBackslashEscapes, start), type: "nstring" };
      }
      stream.next(); // opening quote
      const body = readWhile(stream, (char) => char !== "'");
      if (stream.eof()) stream.croak("Unterminated string", start, stream.position());
      stream.next(); // closing quote
      if (letter === "x") {
        if (body.length % 2 !== 0 || ![...body].every(isHexDigit))
          stream.croak("Invalid hexadecimal literal", start, stream.position());
        return { value: body, type: "hexstring" };
      }
      if (![...body].every((char) => char === "0" || char === "1"))
        stream.croak("Invalid bit literal", start, stream.position());
      return { value: body, type: "bitstring" };
    },
  });

// --- numbers ---

const readDigits = (stream: InputStream) => readWhile(stream, isDigit);

/**
 * After a fraction, its exponent if one follows (`e3`, `E-3`, `e+3`), else "".
 * An `e` with no valid exponent there is an error, as in MySQL's scanner:
 * `1.5e` is not `1.5 AS e`. Looks at most 3 characters ahead.
 */
const readExponent = (stream: InputStream): string => {
  const [e, sign, digit] = lookAhead(stream, () => true, 3);
  if (e !== "e" && e !== "E") return "";
  if (isDigit(sign ?? "")) return stream.next() + readDigits(stream);
  if ((sign === "+" || sign === "-") && isDigit(digit ?? "")) return consume(stream, 2) + readDigits(stream);
  const at = stream.position();
  stream.next();
  return stream.croak("Invalid number: an exponent needs digits", at, stream.position());
};

// Decimals (`12`, `1.5`, `1.`, `.5`, `1e3`), `0x…` and `0b…` literals (lowercase
// prefixes only), and the digit-led names MySQL allows (`1abc`, `0X1`, `1e`).
// Right after a dot that touches it (`t.1col`, `t.123`), a digit-led word is a
// name; and a `.` that touches an unquoted name is the qualifier's dot, not the
// start of `.5`. After a quoted name it is: `` `t`.5 `` is the name and `.5`,
// and `` `t`.1col `` the name, `.1` and `col`, as MySQL reads them. (A dot
// before a digit is punctuation only after an unquoted name, so in practice the
// first rule applies after such a name and a dot.)
//
// Every look-ahead stops at the run of name characters starting here (or a few
// characters), and the tokens that follow read the rest of that run, so lexing
// stays linear on long unspaced runs such as `1+1+1…`.
const numberReader = readers.custom<MysqlTokenType>("number", {
  startsWith: "0123456789.",
  display: "a number",
  read: (stream, ctx: LexContext) => {
    const last = ctx.lastToken;
    if (stream.peek() === ".") {
      if ((last?.type === "ident" || last?.type === "dotname") && touches(last, stream)) return null;
      const lead = lookAhead(stream, () => true, 2);
      if (!isDigit(lead[1] ?? "")) return null;
      return stream.next() + readDigits(stream) + readExponent(stream);
    }
    if (last?.type === "punc" && last.value === "." && touches(last, stream)) {
      return { value: readWhile(stream, isNamePart), type: "ident" };
    }
    // The run of name characters starting here. A name or a prefixed literal
    // reads all of it; a number ends at its digits, or at its exponent, and the
    // next token reads the rest (`1e3abc`).
    const run = lookAhead(stream, isNamePart);
    const prefixed = /^0(x[0-9a-fA-F]+|b[01]+)$/.exec(run);
    if (prefixed) {
      consume(stream, 2);
      return { value: consume(stream, run.length - 2), type: prefixed[1]![0] === "x" ? "hexstring" : "bitstring" };
    }
    const exponent = /^(\d+)([eE])(\d*)/.exec(run);
    if (exponent && exponent[3] !== "") {
      // `1e3`, and `1e3abc` (the number ends at its exponent).
      return consume(stream, exponent[0].length);
    }
    if (exponent && exponent[0] === run) {
      // `1e`, a name, unless a signed exponent follows: `1e+3`.
      const [sign, digit] = lookAhead(stream, () => true, run.length + 2).slice(run.length);
      if ((sign === "+" || sign === "-") && isDigit(digit ?? ""))
        return consume(stream, run.length + 1) + readDigits(stream);
    }
    if (!/^\d+$/.test(run)) return { value: consume(stream, run.length), type: "ident" };
    // Digits, then a fraction and an exponent if they follow: `1.5`, `1.`, `1.e3`.
    let value = consume(stream, run.length);
    if (stream.peek() === ".") value += stream.next() + readDigits(stream);
    return value + readExponent(stream);
  },
});

// --- names and variables ---

// NUL, or a surrogate (half of a supplementary character such as an emoji).
const BAD_NAME_CHAR = /[\0\uD800-\uDFFF]/;

/** A quoted name: doubled quotes, no continuation; no NUL and no supplementary character. */
const quotedName = (quote: string) =>
  readers.custom<MysqlTokenType>("qident", {
    startsWith: quote,
    display: "a quoted name",
    read: (stream) => {
      const start = stream.position();
      const { value } = readQuotedBody(
        stream,
        { quote, doubling: true, unterminated: "Unterminated quoted identifier" },
        start,
      );
      if (BAD_NAME_CHAR.test(value)) stream.croak("Invalid character in a quoted identifier", start, stream.position());
      return value;
    },
  });

// A word, or a `dotname` when a dot and a name character touch it (sql_lex.cc's MY_LEX_IDENT reads
// `select.t`'s `select` as an identifier; `select .t` and ``select.`t` `` keep the keyword).
const nameReader = readers.custom<MysqlTokenType>("ident", {
  startsWith: isNameStart,
  display: "a name",
  read: (stream) => {
    const value = readWhile(stream, isNamePart);
    if (stream.peek() !== ".") return value;
    const after = lookAhead(stream, () => true, 2);
    return isNamePart(after[1] ?? "") ? { value, type: "dotname" } : value;
  },
});

// `@name` (dots allowed: `@a.b`, and the host in `'u'@127.0.0.1`), `@'name'`,
// `@"name"` and `` @`name` ``; `@@name`, `@@global.name` and `` @@`name` ``.
//
// A quoted user variable or host is read as MySQL reads it there: `'…'` (and
// `"…"` without ANSI_QUOTES) as a string, backslash escapes included, and a
// backticked or ANSI-quoted one as a quoted name. A system variable's name may
// be backticked: right after `@@` it is a `qsysvar` token (one name, never a
// scope: `` @@`global.x` `` names the variable `global.x`), and after a dot the
// token ends at the dot and the backticked part is the next token, a `qident`, so
// the grammar sees where each part starts (`` @@global.`a.b` `` against
// `` @@global.a.`b` ``).
const variableReader = (flags: MysqlLexFlags) =>
  readers.custom<MysqlTokenType>("uservar", {
    startsWith: "@",
    display: "a variable",
    read: (stream) => {
      const start = stream.position();
      stream.next(); // @
      const system = stream.peek() === "@";
      if (system) stream.next();
      const type = system ? "sysvar" : "uservar";
      const quotedName = (quote: string) =>
        readQuotedBody(stream, { quote, doubling: true, unterminated: "Unterminated quoted identifier" }, start).value;
      const quote = stream.peek();
      if (!system && (quote === "'" || (quote === '"' && !flags.ansiQuotes))) {
        return { value: readStringBody(stream, quote, !flags.noBackslashEscapes, start), type };
      }
      if (system && quote === "`") return { value: quotedName(quote), type: "qsysvar" };
      if (!system && (quote === "`" || quote === '"')) return { value: quotedName(quote), type };
      return { value: readWhile(stream, isVariablePart), type };
    },
  });

// --- operators ---

const OPERATORS = [
  "<=>",
  ":=",
  "->>",
  "->",
  "&&",
  "||",
  // A touching `!!` is one `!` on the server (`!!1` is 0), so it is one token,
  // which the grammar reads as one `!`. Listed before `!=`: `1 !!= 2` is `!!`
  // and `=`, a syntax error there too.
  "!!",
  "!=",
  "<>",
  "<=",
  ">=",
  "<<",
  ">>",
  "=",
  "<",
  ">",
  "!",
  "~",
  "^",
  "&",
  "|",
  "+",
  "-",
  "*",
  "/",
  "%",
];
const operatorReader = readers.custom<MysqlTokenType>("op", {
  startsWith: "<:->&|!=^~+*/%",
  display: "an operator",
  read: (stream) => {
    const ahead = lookAhead(stream, () => true, 3);
    const op = OPERATORS.find((candidate) => ahead.startsWith(candidate));
    return op === undefined ? null : consume(stream, op.length);
  },
});

const paramReader = readers.custom<MysqlTokenType>("param", {
  startsWith: "?",
  display: "a parameter",
  read: (stream) => stream.next(),
});

// --- the lexer ---

/**
 * The lexer definition for one pair of lexing flags, as `defineLexer` takes it.
 * Exported for the lexer differential test.
 */
export const mysqlLexerDef = (flags: MysqlLexFlags): LexerDef<MysqlTokenType> => {
  const tail: Reader<MysqlTokenType>[] = [
    lineComment,
    numberReader,
    stringReader(flags),
    prefixedLiteral(flags),
    variableReader(flags),
    quotedName("`"),
    ...(flags.ansiQuotes ? [quotedName('"')] : []),
    nameReader,
    operatorReader,
    paramReader,
  ];
  const punctuation = {
    type: "punc" as const,
    tokens: ["(", ")", ",", ";", ".", ":", "{", "}"],
    display: "punctuation",
  };
  return {
    punctuation,
    readers: [versionedOpen, blockComment, ...tail],
    whitespace: WHITESPACE,
    // Inside a versioned comment: `*/` closes it, and a nested `/*!` is a marker
    // only (before blockComment, which would read it as a comment).
    modes: {
      versioned: {
        punctuation,
        readers: [versionedClose, versionedNested, blockComment, ...tail],
        whitespace: WHITESPACE,
      },
    },
    transitions: [
      { on: { type: "vopen" }, inMode: "default", action: "push", mode: "versioned" },
      { on: { type: "vclose" }, inMode: "versioned", action: "pop" },
    ],
    trivia: ["comment", "vopen", "vnest", "vclose"],
  };
};

// --- token streams ---

/** `tokens` with each token replaced by `map(token)`, the same replacement on every peek. */
const mapped = (tokens: TokenStream<MysqlTokenType>, map: (token: Token<MysqlTokenType>) => Token<MysqlTokenType>) => {
  const seen = new WeakMap<Token<MysqlTokenType>, Token<MysqlTokenType>>();
  const convert = (token: Token<MysqlTokenType> | null) => {
    if (token === null) return null;
    let out = seen.get(token);
    if (out === undefined) seen.set(token, (out = map(token)));
    return out;
  };
  return { ...tokens, next: () => convert(tokens.next()), peek: () => convert(tokens.peek()), eof: () => tokens.eof() };
};

/**
 * `tokens`, croaking at the end of input while a versioned comment is open (core ends any mode silently).
 * It croaks once: the croak closes the comment, so the stream then ends. `diagnose`'s recovery records a
 * lexer error and reads on, trusting the lexer to have moved past it; croaking again on every read at the
 * end looped forever.
 */
const checkingVersioned = (tokens: TokenStream<MysqlTokenType>): TokenStream<MysqlTokenType> => {
  let open: Token<MysqlTokenType> | null = null;
  const fail = (): never => {
    const { start, end } = open!.position;
    open = null;
    return tokens.croak("Unterminated versioned comment", start, end);
  };
  return {
    ...tokens,
    next: () => {
      const token = tokens.next();
      if (token === null && open !== null) fail();
      if (token?.type === "vopen") open = token;
      else if (token?.type === "vclose") open = null;
      return token;
    },
    peek: () => {
      const token = tokens.peek();
      if (token === null && open !== null) fail();
      return token;
    },
    eof: () => {
      const token = tokens.peek();
      if (token === null && open !== null) fail();
      return token === null;
    },
  };
};

// The raw text of every case-folded name token, keyed by the folded copy.
const rawNames = new WeakMap<Token<MysqlTokenType>, string>();

/**
 * The name a token spells, as written. The parse stream folds a name's ASCII
 * letters to lowercase so keywords match exactly everywhere (core's Pratt
 * operators and first sets included); this gives the original back, so
 * `MyTable` keeps its case. ASCII-only, unlike dbml's full `toLowerCase`:
 * keywords are ASCII, and a non-ASCII name stays as written.
 */
export const rawName = (token: Token<MysqlTokenType>): string => rawNames.get(token) ?? token.value;

/** A `dotname` as the tool lexer gives it: an `ident`. */
const asIdent = (token: Token<MysqlTokenType>): Token<MysqlTokenType> =>
  token.type === "dotname" ? { ...token, type: "ident" } : token;
/** A `dotname` as the grammar reads it: a name as written (a `qident`), or an introducer (`_utf8mb4.x`). */
const asName = (token: Token<MysqlTokenType>): Token<MysqlTokenType> => {
  if (token.type !== "dotname") return token;
  const introducer = token.value.startsWith("_") && INTRODUCER_CHARSETS.has(token.value.slice(1).toLowerCase());
  return { ...token, type: introducer ? "ident" : "qident" };
};

const ASCII_UPPER = /[A-Z]/g;
const fold = (token: Token<MysqlTokenType>): Token<MysqlTokenType> => {
  if (token.type !== "ident") return token;
  const folded = token.value.replace(ASCII_UPPER, (letter) => letter.toLowerCase());
  if (folded === token.value) return token;
  const copy = { ...token, value: folded };
  rawNames.set(copy, token.value);
  return copy;
};

const afterComment = new WeakSet<Token<MysqlTokenType>>();
/**
 * Whether a comment came right before this token of the parse stream. The
 * grammar can't see comments, and MySQL reads NOW with a comment between it
 * and `(` as a stored function, even under IGNORE_SPACE, which skips only
 * whitespace.
 */
export const followsComment = (token: Token<MysqlTokenType>): boolean => afterComment.has(token);

/** Marks each token that follows a comment, before the comments are set aside. */
const markingComments = (tokens: TokenStream<MysqlTokenType>): TokenStream<MysqlTokenType> => {
  let previousWasComment = false;
  const mark = (token: Token<MysqlTokenType> | null) => {
    if (token !== null && token.type !== "comment" && previousWasComment) afterComment.add(token);
    return token;
  };
  return {
    ...tokens,
    peek: () => mark(tokens.peek()),
    next: () => {
      const token = mark(tokens.next());
      if (token !== null) previousWasComment = token.type === "comment";
      return token;
    },
  };
};

const asComment = (token: Token<MysqlTokenType>): Token<MysqlTokenType> =>
  token.type === "vopen" || token.type === "vnest" || token.type === "vclose" ? { ...token, type: "comment" } : token;

// --- source text ---
// A trigger's body is kept as written until M10 reads it (`body.ts`). The
// grammar's entry points (`withSource`) keep the text they parse while they
// parse it, so the grammar can give a run of tokens back as written: spacing
// and comments between them kept, and a versioned comment's markers dropped
// where the run crosses one (in a script, the script's text: see "script
// positions" below). Nothing is recorded per token, and the input stream is
// never wrapped, so the lexer keeps its speed (and core its fast path).

/** The texts being parsed, innermost last: a parse is synchronous, and a nested one pushes its own. */
const parsing: string[] = [];

/**
 * `grammar` with every entry point keeping the text it parses while it parses it, which `sourceOfTokens`
 * slices. Every MySQL grammar the dialect exposes goes through it.
 */
export const withSource = <Out>(grammar: Grammar<Out, MysqlTokenType>): Grammar<Out, MysqlTokenType> => {
  const over =
    <A extends unknown[], R>(run: (text: string, ...rest: A) => R) =>
    (text: string, ...rest: A): R => {
      parsing.push(shift?.text ?? text);
      try {
        return run(text, ...rest);
      } finally {
        parsing.pop();
      }
    };
  return {
    ...grammar,
    parse: over((text) => grammar.parse(text)),
    diagnose: over((text) => grammar.diagnose(text)),
    parseValue: (rule, text) => over((t: string) => grammar.parseValue(rule, t))(text),
  };
};

/**
 * Whether the trivia between two tokens holds a versioned comment's marker: an opening marker (with its
 * version), a nested one, or the end of a versioned comment (a comment end that closes no plain comment).
 * Between two tokens there is only whitespace, comments and markers, so a short scan tells them apart.
 */
export const crossesMarker = (gap: string): boolean => {
  for (let i = 0; i < gap.length; ) {
    if (gap.startsWith("/*!", i)) return true;
    if (gap.startsWith("*/", i)) return true;
    if (gap.startsWith("/*", i)) {
      const end = gap.indexOf("*/", i + 2);
      if (end < 0) return false;
      i = end + 2;
    } else if (gap[i] === "#" || gap.startsWith("--", i)) {
      const end = gap.indexOf("\n", i);
      if (end < 0) return false;
      i = end + 1;
    } else i++;
  }
  return false;
};

/** Where each row of the text being parsed starts, for the last text asked about. */
let rowsOf: { text: string; rows: number[] } | undefined;

/**
 * The source text of a run of tokens of the parse under way, first to last, as written: each token and
 * the gap after it (spacing and comments) as in the source, except a gap that crosses a versioned
 * comment's marker (entering or leaving one, or a nested marker), which becomes one space (the markers
 * are trivia). Undefined outside `withSource`'s entry points.
 */
export const sourceOfTokens = (tokens: readonly Token<MysqlTokenType>[]): string | undefined => {
  const text = parsing.at(-1);
  if (text === undefined || tokens.length === 0) return undefined;
  if (rowsOf?.text !== text) {
    const rows = [0];
    for (let i = 0; i < text.length; i++) if (text[i] === "\n") rows.push(i + 1);
    rowsOf = { text, rows };
  }
  const rows = rowsOf.rows;
  const at = ({ row, col }: { row: number; col: number }) => rows[row - 1]! + col;
  let out = "";
  for (const [i, token] of tokens.entries()) {
    out += text.slice(at(token.position.start), at(token.position.end));
    const next = tokens[i + 1];
    if (next === undefined) break;
    const gap = text.slice(at(token.position.end), at(next.position.start));
    out += crossesMarker(gap) ? " " : gap;
  }
  return out;
};

// --- script positions ---
// A script is parsed one segment (what the mysql client sends as one query) at
// a time, each with the grammar's own entry points (`script.ts`). While a
// segment is parsed, `shift` holds where it starts in the script and the
// script's text (its blanked copy, `split.ts`): the lexers move every token's
// position, the stream's position and a lexer error's by it, so spans, errors
// and reported comments are the script's, and `withSource` keeps the script's
// text, so `sourceOfTokens` slices it. Outside a script it is unset, and the
// lexers return the stream they always did: the token stream is wrapped only
// while a segment is parsed (core's input stream never is, so its fast path
// stays).

interface Shift {
  /** The script's 1-based row and 0-based column where the segment starts. */
  row: number;
  col: number;
  /** The script's (blanked) text. */
  text: string;
}

let shift: Shift | undefined;

/** Runs `run` (a segment's parse) with positions moved to `at` in `text`. Synchronous; nests. */
export const atScriptPosition = <T>(at: Shift, run: () => T): T => {
  const outer = shift;
  shift = at;
  try {
    return run();
  } finally {
    shift = outer;
  }
};

const moved = (by: Shift, p: Position): Position =>
  p.row === 1 ? { row: by.row, col: by.col + p.col } : { row: by.row + p.row - 1, col: p.col };

/** `tokens` with every position moved by `by`, a lexer error's included. */
const shifted = (tokens: TokenStream<MysqlTokenType>, by: Shift): TokenStream<MysqlTokenType> => {
  const seen = new WeakMap<Token<MysqlTokenType>, Token<MysqlTokenType>>();
  const move = (token: Token<MysqlTokenType> | null) => {
    if (token === null) return null;
    let out = seen.get(token);
    if (out === undefined) {
      const { start, end } = token.position;
      out = { ...token, position: { start: moved(by, start), end: moved(by, end) } };
      seen.set(token, out);
    }
    return out;
  };
  const guard = <R>(read: () => R): R => {
    try {
      return read();
    } catch (error) {
      if (!(error instanceof ParseError)) throw error;
      throw new ParseError(error.msg, moved(by, error.start), moved(by, error.end));
    }
  };
  return {
    next: () => guard(() => move(tokens.next())),
    peek: () => guard(() => move(tokens.peek())),
    eof: () => guard(() => tokens.eof()),
    croak: tokens.croak,
    position: () => moved(by, tokens.position()),
  };
};

export interface MysqlLexers {
  /** Every token, comments and versioned markers included, names as written: for tools. */
  lexer: Lexer<MysqlTokenType>;
  /** What the grammar reads: no comments or markers (reported to `collectComments`), unquoted names folded. */
  parseLexer: Lexer<MysqlTokenType>;
}

const built = new Map<string, MysqlLexers>();

/** The lexers for one pair of lexing flags, built on first use and kept (at most four pairs). */
export const createMysqlLexer = (flags: MysqlLexFlags): MysqlLexers => {
  const key = `${flags.ansiQuotes ? 1 : 0}${flags.noBackslashEscapes ? 1 : 0}`;
  let lexers = built.get(key);
  if (lexers === undefined) {
    const base = defineLexer<MysqlTokenType>(mysqlLexerDef(flags));
    const tokenize = (input: InputStream) => {
      const raw = checkingVersioned(base.tokenize(input));
      return shift === undefined ? raw : shifted(raw, shift);
    };
    lexers = {
      lexer: { labels: base.labels, tokenize: (input) => mapped(tokenize(input), asIdent) },
      parseLexer: {
        labels: base.labels,
        tokenize: (input) =>
          mapped(withoutComments(markingComments(mapped(tokenize(input), (token) => asName(asComment(token))))), fold),
      },
    };
    built.set(key, lexers);
  }
  return lexers;
};
