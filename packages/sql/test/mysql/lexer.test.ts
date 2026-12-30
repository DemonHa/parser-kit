// The MySQL lexer (src/mysql/lexer.ts), one describe per reader. A test marked
// `// oracle: <note>` is confirmed by the row with that note in oracle-corpus.ts,
// which MySQL 8.4 and 8.0 answer (see oracle.test.ts). A case stated from
// MySQL's manual or source (`sql_lex.cc`) rather than a server is marked
// `// server-check` until its row is added.

import { createInputStream, ParseError, type Token } from "@parser-kit/core";
import { describe, expect, it } from "vitest";
import { createMysqlGrammar } from "../../src/mysql/grammar";
import {
  createMysqlLexer,
  crossesMarker,
  type MysqlLexFlags,
  type MysqlTokenType,
  rawName,
} from "../../src/mysql/lexer";
import { collectComments } from "../../src/shared/lexer/comments";

const DEFAULT: MysqlLexFlags = { ansiQuotes: false, noBackslashEscapes: false };
const ANSI: MysqlLexFlags = { ansiQuotes: true, noBackslashEscapes: false };
const NO_BACKSLASH: MysqlLexFlags = { ansiQuotes: false, noBackslashEscapes: true };
const BOTH: MysqlLexFlags = { ansiQuotes: true, noBackslashEscapes: true };

const all = (stream: { next(): Token<MysqlTokenType> | null }): Token<MysqlTokenType>[] => {
  const out: Token<MysqlTokenType>[] = [];
  for (let token = stream.next(); token !== null; token = stream.next()) out.push(token);
  return out;
};
/** The tool lexer's tokens as `type value` pairs, comments and markers included. */
const lex = (sql: string, flags = DEFAULT): string[] =>
  all(createMysqlLexer(flags).lexer.tokenize(createInputStream(sql))).map((t) => `${t.type} ${t.value}`);
/** What the grammar reads: the parse lexer's tokens. */
const parse = (sql: string, flags = DEFAULT): Token<MysqlTokenType>[] =>
  all(createMysqlLexer(flags).parseLexer.tokenize(createInputStream(sql)));
const values = (sql: string, flags = DEFAULT) => parse(sql, flags).map((t) => t.value);
const croaks = (sql: string, message: RegExp | string, flags = DEFAULT) => {
  expect(() => lex(sql, flags)).toThrow(ParseError);
  expect(() => lex(sql, flags)).toThrow(message);
};

describe("versioned comments", () => {
  it("lex their content as SQL, the version in the opening marker", () => {
    expect(lex("/*!40101 SET x=1 */")).toEqual([
      "vopen /*!40101",
      "ident SET",
      "ident x",
      "op =",
      "number 1",
      "vclose */",
    ]);
    // 8.4 reads a 6-digit version, and 8.0 five. // oracle: versioned: a 6-digit version
    expect(lex("/*!080034 SET x=1 */")[0]).toBe("vopen /*!080034");
    // A version followed directly by the content (8.0.34+ warns).
    // oracle: versioned: the version runs straight into the content
    expect(lex("/*!40101SET x=1*/")).toEqual([
      "vopen /*!40101",
      "ident SET",
      "ident x",
      "op =",
      "number 1",
      "vclose */",
    ]);
  });

  it("take fewer than 5 digits as content, and digits past the version too", () => {
    expect(lex("/*!123 x */")).toEqual(["vopen /*!", "number 123", "ident x", "vclose */"]);
    expect(lex("/*! x */")).toEqual(["vopen /*!", "ident x", "vclose */"]);
    // oracle: versioned: a 7th digit is content
    expect(lex("/*!1234567 x */")).toEqual(["vopen /*!123456", "number 7", "ident x", "vclose */"]);
  });

  it("read a nested `/*!` as a marker only, the first `*/` closing both", () => {
    // MySQL reads the nested marker's content too, and doesn't nest: its `*/`
    // ends the versioned comment.
    // oracle: versioned: a nested marker's content is read and its `*/` closes both
    expect(lex("/*!40101 a /*!50000 b */ c */")).toEqual([
      "vopen /*!40101",
      "ident a",
      "vnest /*!50000",
      "ident b",
      "vclose */",
      "ident c",
      "op *",
      "op /",
    ]);
    // oracle: versioned: a nested bare marker
    expect(lex("/*! a /*! b */")).toEqual(["vopen /*!", "ident a", "vnest /*!", "ident b", "vclose */"]);
    // Read as the opening marker is: fewer than 5 digits are content.
    expect(lex("/*!40101 a /*!123 4 */")).toEqual([
      "vopen /*!40101",
      "ident a",
      "vnest /*!",
      "number 123",
      "number 4",
      "vclose */",
    ]);
    // The parse lexer sets it aside and reports it as a comment.
    expect(values("/*!40101 a /*!50000 b */")).toEqual(["a", "b"]);
    const { comments } = collectComments(() => parse("/*!40101 a /*!50000 b */"));
    expect(comments.map((c) => [c.start.col, c.end.col])).toEqual([
      [0, 8],
      [11, 19],
      [22, 24],
    ]);
  });

  it("read a plain comment or a hint inside one as a comment", () => {
    expect(values("/*!40101 a /* c */ b */")).toEqual(["a", "b"]);
    // oracle: versioned: a hint inside is a comment
    expect(lex("/*!40101 /*+ h */ a */")).toEqual(["vopen /*!40101", "comment /*+ h */", "ident a", "vclose */"]);
  });

  it("let a line comment inside one run past its `*/`", () => {
    // The `--` comment swallows the `*/`, so the comment never closes.
    // oracle: versioned: a line comment inside swallows the `*/`
    croaks("/*!40101 a -- x */ b", /Unterminated versioned comment/);
    expect(lex("/*!40101 a -- x\n */ b")).toEqual([
      "vopen /*!40101",
      "ident a",
      "comment -- x",
      "vclose */",
      "ident b",
    ]);
  });

  it("are set aside by the parse lexer, and reported as comments", () => {
    expect(values("/*!40101 SET x=1 */")).toEqual(["set", "x", "=", "1"]);
    expect(rawName(parse("/*!40101 SET x=1 */")[0]!)).toBe("SET");
    const { comments } = collectComments(() => parse("/*!40101 SET x=1 */ ;"));
    expect(comments.map((c) => [c.start.col, c.end.col])).toEqual([
      [0, 8],
      [17, 19],
    ]);
  });

  it("croak when input ends inside one", () => {
    croaks("/*!40101 x", /Unterminated versioned comment/);
    // Through `eof()` as well as `next()`.
    const stream = createMysqlLexer(DEFAULT).lexer.tokenize(createInputStream("/*!40101 x"));
    expect(() => {
      while (!stream.eof()) stream.next();
    }).toThrow(/Unterminated versioned comment/);
    expect(() => values("select /*!40101 x")).toThrow(/Unterminated versioned comment/);
  });

  it("croak once, then end", () => {
    // diagnose's recovery records a lexer error and reads on: a stream that croaked
    // on every read at the end kept it recording forever.
    const stream = createMysqlLexer(DEFAULT).lexer.tokenize(createInputStream("/*!40101 x"));
    expect(stream.next()?.type).toBe("vopen");
    expect(stream.next()?.value).toBe("x");
    expect(() => stream.peek()).toThrow(/Unterminated versioned comment/);
    expect(stream.peek()).toBeNull();
    expect(stream.eof()).toBe(true);
    expect(stream.next()).toBeNull();
  });
});

describe("comments", () => {
  it("read hints and block comments as one comment each", () => {
    expect(lex("select /*+ BKA(t) */ 1")).toEqual(["ident select", "comment /*+ BKA(t) */", "number 1"]);
    expect(lex("1 /* x */ + 2")).toEqual(["number 1", "comment /* x */", "op +", "number 2"]);
  });

  it("read `#` and `-- ` to the end of the line", () => {
    expect(lex("1 # rest\n, 2")).toEqual(["number 1", "comment # rest", "punc ,", "number 2"]);
    expect(lex("1 -- rest\n, 2")).toEqual(["number 1", "comment -- rest", "punc ,", "number 2"]);
    expect(lex("1 --\ty")).toEqual(["number 1", "comment --\ty"]);
    expect(lex("1 --")).toEqual(["number 1", "comment --"]);
    // A control character after `--` counts, DEL included.
    expect(lex("1 --\x7fy")).toEqual(["number 1", "comment --\x7fy"]);
    // A bare CR doesn't end a line comment. // oracle: comments: a bare CR doesn't end a line comment
    expect(lex("1 -- a\rb")).toEqual(["number 1", "comment -- a\rb"]);
  });

  it("need whitespace after `--`; otherwise it is two minuses", () => {
    expect(lex("1--2")).toEqual(["number 1", "op -", "op -", "number 2"]);
    expect(lex("--x")).toEqual(["op -", "op -", "ident x"]);
  });

  it("croak when input ends inside a block comment or hint", () => {
    croaks("select 1 /* x", /Unterminated comment/);
    croaks("select /*+ x", /Unterminated comment/);
  });
});

describe("strings", () => {
  it("read doubled quotes and backslash escapes", () => {
    expect(lex(`'it''s', 'it\\'s', "dq""x"`)).toEqual([
      "string it's",
      "punc ,",
      "string it's",
      "punc ,",
      'string dq"x',
    ]);
    expect(lex(`'a\\nb\\t\\0\\Z\\\\\\"'`)).toEqual([`string a\nb\t\0\x1a\\"`]);
    expect(lex(`'\\%\\_\\q'`)).toEqual(["string \\%\\_q"]);
  });

  it("read backslashes as text under NO_BACKSLASH_ESCAPES", () => {
    expect(lex(`'a\\nb', 'x\\'`, NO_BACKSLASH)).toEqual(["string a\\nb", "punc ,", "string x\\"]);
  });

  it("read double quotes as a quoted name under ANSI_QUOTES", () => {
    expect(lex(`"a""b"`, ANSI)).toEqual(['qident a"b']);
    // Backslash escapes stay on in '…' strings.
    expect(lex(`'it\\'s'`, ANSI)).toEqual(["string it's"]);
    expect(lex(`"a\\n", 'b\\n'`, BOTH)).toEqual(["qident a\\n", "punc ,", "string b\\n"]);
    croaks(`"ab`, /Unterminated quoted identifier/, ANSI);
  });

  it("read adjacent strings as separate tokens: the grammar joins them, as MySQL's does", () => {
    // MySQL joins adjacent strings in its grammar (`text_literal`), not its
    // scanner, so contexts that take one string reject `'a' 'b'`.
    expect(lex("'a' 'b'")).toEqual(["string a", "string b"]);
    // oracle: strings: adjacent strings join across a newline
    expect(lex("'a'\n  \"c\"")).toEqual(["string a", "string c"]);
    const [first] = all(createMysqlLexer(DEFAULT).lexer.tokenize(createInputStream("'a'\n  'c' x")));
    expect(first!.position).toEqual({ start: { row: 1, col: 0 }, end: { row: 1, col: 3 } });
    expect(lex("N'a' 'b'")).toEqual(["nstring a", "string b"]);
  });

  it("join nothing else", () => {
    expect(lex("X'41' '42'")).toEqual(["hexstring 41", "string 42"]);
    expect(lex("b'1' '0'")).toEqual(["bitstring 1", "string 0"]);
    expect(lex("'a' N'b'")).toEqual(["string a", "nstring b"]);
    expect(lex("'a' _utf8mb4'b'")).toEqual(["string a", "ident _utf8mb4", "string b"]);
    // The server joins across a comment in its grammar, so the grammar joins these.
    // oracle: strings: adjacent strings join across a comment, in the grammar
    expect(lex("'a' /* c */ 'b'")).toEqual(["string a", "comment /* c */", "string b"]);
  });

  it("croak when input ends inside one", () => {
    croaks("select 'abc", /Unterminated string/);
    croaks("select N'a", /Unterminated string/);
    croaks("select 'a\\", /Unterminated string/);
  });
});

describe("prefixed literals", () => {
  it("read N'', X'' and b'', in either case", () => {
    expect(lex("n'nat' x'4142' B'101' X''")).toEqual(["nstring nat", "hexstring 4142", "bitstring 101", "hexstring "]);
  });

  it("leave the letters as names when no quote follows", () => {
    expect(lex("x b n xb")).toEqual(["ident x", "ident b", "ident n", "ident xb"]);
  });

  it("lex a charset introducer as a name followed by its string", () => {
    expect(lex("_utf8mb4'x' _binary X'41'")).toEqual(["ident _utf8mb4", "string x", "ident _binary", "hexstring 41"]);
  });

  it("croak on digits the base doesn't have, an odd hex count, or no closing quote", () => {
    croaks("x'1'", /Invalid hexadecimal literal/);
    croaks("x'zz'", /Invalid hexadecimal literal/);
    croaks("b'2'", /Invalid bit literal/);
    croaks("X'4", /Unterminated string/);
    croaks("b'1", /Unterminated string/);
  });
});

describe("numbers", () => {
  it("read integers, decimals and exponents, and 0x / 0b literals", () => {
    expect(lex("1 1.5 1. .5 1e3 1.5E-3 1e+3 1e-3 1.e3 1.e+3")).toEqual([
      "number 1",
      "number 1.5",
      "number 1.",
      "number .5",
      "number 1e3",
      "number 1.5E-3",
      "number 1e+3",
      "number 1e-3",
      "number 1.e3",
      "number 1.e+3",
    ]);
    expect(lex("0x1F 0b101")).toEqual(["hexstring 1F", "bitstring 101"]);
  });

  it("read a digit-led word as a name", () => {
    // oracle: numbers: a digit-led word is a name
    expect(lex("1e 1ea 0X01 0xg 1abc 123abc")).toEqual([
      "ident 1e",
      "ident 1ea",
      "ident 0X01",
      "ident 0xg",
      "ident 1abc",
      "ident 123abc",
    ]);
  });

  it("end a number with a fraction or an exponent before a name", () => {
    // MySQL's scanner returns the number once it has a fraction or an exponent.
    // oracle: numbers: a number with an exponent or a fraction ends before a name
    expect(lex("1e3abc 1.5abc")).toEqual(["number 1e3", "ident abc", "number 1.5", "ident abc"]);
    // oracle: numbers: an exponent ends the number before a fraction
    expect(lex("1e3.5 0x1.5")).toEqual(["number 1e3", "number .5", "hexstring 1", "number .5"]);
  });

  it("croak on a fraction followed by an `e` with no exponent", () => {
    // MySQL's scanner requires a digit after `e` there, so
    // `SELECT 1.5e` is an error rather than `1.5 AS e`.
    // oracle: numbers: a fraction and an `e` with no exponent is an error
    for (const sql of ["1.5e", "1.ea", "1.5e+x", ".5e", "1.5E-"]) croaks(sql, /Invalid number/);
  });

  it("read what follows a name and a dot as a name, when they touch", () => {
    expect(lex("t.1col t.123 t.1e3")).toEqual([
      "ident t",
      "punc .",
      "ident 1col",
      "ident t",
      "punc .",
      "ident 123",
      "ident t",
      "punc .",
      "ident 1e3",
    ]);
  });

  it("read a touching dot and digits after a quoted name as a number", () => {
    // Only an unquoted name takes the rule above.
    // oracle: dots: after a quoted name a touching dot starts a number
    expect(lex("`t`.5")).toEqual(["qident t", "number .5"]);
    // oracle: dots: after an ANSI-quoted name a touching dot starts a number
    expect(lex('"t".5', ANSI)).toEqual(["qident t", "number .5"]);
    // oracle: dots: after a quoted name a digit-led word splits into a number and a name
    const tokens = all(createMysqlLexer(DEFAULT).lexer.tokenize(createInputStream("`t`.1col")));
    expect(tokens.map((t) => `${t.type} ${t.value}`)).toEqual(["qident t", "number .1", "ident col"]);
    expect(tokens.map((t) => [t.position.start.col, t.position.end.col])).toEqual([
      [0, 3],
      [3, 5],
      [5, 8],
    ]);
    // A name after the dot still qualifies. // oracle: dots: a quoted name and a touching dot qualify a name
    expect(lex("`t`.x `t`.`x`")).toEqual(["qident t", "punc .", "ident x", "qident t", "punc .", "qident x"]);
  });

  it("read a literal prefix after a name and a dot as a name too", () => {
    // oracle: dots: a literal prefix after a touching dot is a name
    expect(lex("t.x'41'")).toEqual(["ident t", "punc .", "ident x", "string 41"]);
    expect(lex("t.n'a'")).toEqual(["ident t", "punc .", "ident n", "string a"]);
    // After any dot that touches it, not only one after a name.
    // oracle: dots: a literal prefix after any touching dot is a name
    expect(lex("1 .x'41'")).toEqual(["number 1", "punc .", "ident x", "string 41"]);
  });

  it("keep numbers where the dot doesn't touch a name", () => {
    expect(lex("select .5")).toEqual(["ident select", "number .5"]);
    expect(lex("a and .5")).toEqual(["ident a", "ident and", "number .5"]);
    expect(lex("t. 1e3")).toEqual(["ident t", "punc .", "number 1e3"]);
    // oracle: dots: a dot after a parenthesis (rejected either way)
    expect(lex("(a).5")).toEqual(["punc (", "ident a", "punc )", "number .5"]);
    // oracle: dots: a dot apart from the name starts a number
    expect(lex("t .5")).toEqual(["ident t", "number .5"]);
  });
});

describe("variables", () => {
  it("read user variables, dotted or quoted", () => {
    expect(lex("@a @a.b @'q x' @\"d\" @`b` @127.0.0.1")).toEqual([
      "uservar a",
      "uservar a.b",
      "uservar q x",
      "uservar d",
      "uservar b",
      "uservar 127.0.0.1",
    ]);
    // oracle: variables: a bare `@` is a user variable
    expect(lex("@ x")).toEqual(["uservar ", "ident x"]);
  });

  it("read a quoted user variable or host as a string, backslash escapes and all", () => {
    expect(lex("@'a\\'b' 'u'@'h\\'x' @\"d\\\"q\"")).toEqual(["uservar a'b", "string u", "uservar h'x", 'uservar d"q']);
    expect(lex("@'a\\'", NO_BACKSLASH)).toEqual(["uservar a\\"]);
    croaks("@'x", /Unterminated string/);
  });

  it("read system variables, scoped, dotted or backticked", () => {
    expect(lex("@@x @@global.validate_password.policy @@session.sql_mode @@`sql_mode`")).toEqual([
      "sysvar x",
      "sysvar global.validate_password.policy",
      "sysvar session.sql_mode",
      "qsysvar sql_mode",
    ]);
    // A backticked part ends the token at its dot and is a name token of its own, so the parts stay
    // apart (`` @@global.`a.b` `` is one part after the scope, `` @@global.a.`b` `` two); a name
    // backticked right after `@@` is a token of its own type, never a scope (`` @@`global.x` ``).
    expect(lex("@@global.`sql_mode` @@SESSION.`x``y`")).toEqual([
      "sysvar global.",
      "qident sql_mode",
      "sysvar SESSION.",
      "qident x`y",
    ]);
    expect(lex("@@global.`a.b` @@global.a.`b` @@`global.x`")).toEqual([
      "sysvar global.",
      "qident a.b",
      "sysvar global.a.",
      "qident b",
      "qsysvar global.x",
    ]);
  });

  it("lex an account as a name or string followed by a user variable", () => {
    expect(lex("root@localhost 'u'@'h' 'u'@127.0.0.1")).toEqual([
      "ident root",
      "uservar localhost",
      "string u",
      "uservar h",
      "string u",
      "uservar 127.0.0.1",
    ]);
  });
});

describe("names", () => {
  it("read backticked names, doubled backticks and keywords included", () => {
    expect(lex("`a``b` `select`")).toEqual(["qident a`b", "qident select"]);
    // The grammar decides where an empty name is allowed. // oracle: names: an empty backticked name
    expect(lex("``")).toEqual(["qident "]);
    const [name] = all(createMysqlLexer(DEFAULT).lexer.tokenize(createInputStream("`a``b`")));
    expect(name!.position).toEqual({ start: { row: 1, col: 0 }, end: { row: 1, col: 6 } });
  });

  it("take non-ASCII letters, but no supplementary character", () => {
    expect(lex("café")).toEqual(["ident café"]);
    expect(() => lex("a😀b")).toThrow(/Unexpected character/);
    croaks("`a😀`", /Invalid character in a quoted identifier/);
    croaks("`a\0`", /Invalid character in a quoted identifier/);
  });

  it("croak when input ends inside a backticked name", () => {
    croaks("select `ab", /Unterminated quoted identifier/);
  });

  it("keep their case for the tool lexer, and fold it in the parse stream with the raw text aside", () => {
    expect(lex("SELECT MyCol")).toEqual(["ident SELECT", "ident MyCol"]);
    const tokens = parse("SELECT MyCol FROM `MyTable`, Café");
    expect(tokens.map((t) => t.value)).toEqual(["select", "mycol", "from", "MyTable", ",", "café"]);
    expect(tokens.map(rawName)).toEqual(["SELECT", "MyCol", "FROM", "MyTable", ",", "Café"]);
  });

  it("read a word as a name when a dot and a name character touch it, as MySQL's scanner does", () => {
    // sql_lex.cc (MY_LEX_IDENT) looks a word up as a keyword only when no `.` followed by an identifier
    // character touches it: `select.t` is the name `select`. The parse stream hands such a word on as a
    // quoted name (never a keyword), as written; the tool lexer keeps it an `ident`.
    const types = (sql: string) => parse(sql).map((t) => `${t.type} ${t.value}`);
    // oracle: dots: a reserved word before a touching dot is a table's database
    expect(types("SELECT * FROM select.t")).toEqual([
      "ident select",
      "op *",
      "ident from",
      "qident select",
      "punc .",
      "ident t",
    ]);
    expect(types("Select.T")).toEqual(["qident Select", "punc .", "ident t"]);
    expect(types("t.a")).toEqual(["qident t", "punc .", "ident a"]);
    // A digit-led name after the dot is still a name, not a number.
    expect(types("select.1t t.1a")).toEqual(["qident select", "punc .", "ident 1t", "qident t", "punc .", "ident 1a"]);
    // A space on either side of the dot, or a backtick after it, leaves the keyword.
    // oracle: dots: a reserved word, a space and a dot is the keyword
    expect(types("select .t")).toEqual(["ident select", "punc .", "ident t"]);
    expect(types("select. t")).toEqual(["ident select", "punc .", "ident t"]);
    // oracle: dots: a reserved word before a dot and a backticked name is the keyword
    expect(types("select.`t`")).toEqual(["ident select", "punc .", "qident t"]);
    expect(types("select.*")).toEqual(["ident select", "punc .", "op *"]);
    // A character-set introducer stays one. // oracle: dots: an introducer before a touching dot
    expect(types("_utf8mb4.x")).toEqual(["ident _utf8mb4", "punc .", "ident x"]);
    // The tool lexer: names as written, types unchanged.
    expect(lex("select.t t.1a")).toEqual(["ident select", "punc .", "ident t", "ident t", "punc .", "ident 1a"]);
  });

  it("hand back the same folded token on every peek", () => {
    const stream = createMysqlLexer(DEFAULT).parseLexer.tokenize(createInputStream("SELECT"));
    const first = stream.peek();
    expect(stream.peek()).toBe(first);
    expect(stream.next()).toBe(first);
    expect(rawName(first!)).toBe("SELECT");
  });
});

describe("operators and punctuation", () => {
  it("read each operator as one token, longest first", () => {
    expect(lex("<=> := ->> -> && || != <> <= >= << >> = < > ! ~ ^ & | + - * / %").map((t) => t.slice(3))).toEqual(
      "<=> := ->> -> && || != <> <= >= << >> = < > ! ~ ^ & | + - * / %".split(" "),
    );
  });

  it("read a touching `!!` as one operator, which MySQL reads as one `!`", () => {
    // oracle: operators: a touching `!!` is one `!`
    expect(lex("!!1")).toEqual(["op !!", "number 1"]);
    expect(lex("! !1")).toEqual(["op !", "op !", "number 1"]);
    expect(lex("!!!1")).toEqual(["op !!", "op !", "number 1"]);
    // oracle: operators: `!!=` is `!!` and `=`
    expect(lex("1 !!= 2")).toEqual(["number 1", "op !!", "op =", "number 2"]);
    expect(lex("1 != 2")).toEqual(["number 1", "op !=", "number 2"]);
  });

  it("read ? as a parameter, and the punctuation", () => {
    expect(lex("lbl: begin ( a , b ) ; { oj t } ?")).toEqual([
      "ident lbl",
      "punc :",
      "ident begin",
      "punc (",
      "ident a",
      "punc ,",
      "ident b",
      "punc )",
      "punc ;",
      "punc {",
      "ident oj",
      "ident t",
      "punc }",
      "param ?",
    ]);
  });
});

describe("lexing time", () => {
  // SECURITY.md: time superlinear in input length is a bug. A number's
  // look-ahead must stop at the number, not run on through `1+1+1…`.
  it("stays linear on long unspaced runs of numbers and operators", () => {
    for (const unit of ["1+", "1e+", "+.", "1.", "0x1+", "1e3a+"]) {
      const text = unit.repeat(40_000);
      const started = performance.now();
      lex(text);
      expect(performance.now() - started, unit).toBeLessThan(2000);
    }
  });

  it("keeps the parse stream linear in a long script", () => {
    // A trigger body keeps its source text: keeping it must cost the parse nothing per character read.
    const script = Array.from(
      { length: 4000 },
      (_, i) => `SELECT a${i}, b, c + 1 FROM t WHERE x = ${i} AND y IN (1, 2, 3) ORDER BY a`,
    ).join(";\n");
    const started = performance.now();
    expect(createMysqlGrammar().statements.parse(script)).toHaveLength(4000);
    expect(performance.now() - started).toBeLessThan(2000);
  });
});

describe("lexer pairs", () => {
  it("are built once per pair of lexing flags", () => {
    expect(createMysqlLexer({ ansiQuotes: true, noBackslashEscapes: false })).toBe(createMysqlLexer(ANSI));
    expect(createMysqlLexer(ANSI)).not.toBe(createMysqlLexer(DEFAULT));
  });
});

describe("a trigger body's source text", () => {
  it("tells a gap holding a versioned comment's marker from plain trivia", () => {
    expect(crossesMarker("  ")).toBe(false);
    expect(crossesMarker(" /* a comment */ -- another\n # and one more\n")).toBe(false);
    expect(crossesMarker(" /* a */ */ ")).toBe(true);
    expect(crossesMarker(" /*!50000 ")).toBe(true);
    expect(crossesMarker(" /*! ")).toBe(true);
    expect(crossesMarker(" */ /*!50000 ")).toBe(true);
    // A comment that mentions a marker is still a plain comment.
    expect(crossesMarker(" -- not /*! here\n")).toBe(false);
  });
});
