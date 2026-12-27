// The MySQL lexer (src/mysql/lexer.ts), one describe per reader. Cases marked
// `// server-check` state MySQL's behaviour from its manual or its source
// (`sql_lex.cc`, `sql_yacc.yy`) rather than from a server run; a MySQL server
// oracle is to confirm each, or turn it into a bug with a failing test.

import { createInputStream, ParseError, type Token } from "@parser-kit/core";
import { describe, expect, it } from "vitest";
import { createMysqlLexer, type MysqlLexFlags, type MysqlTokenType, rawName } from "../../src/mysql/lexer";
import { collectComments } from "../../src/shared/lexer/comments";

const DEFAULT: MysqlLexFlags = { ansiQuotes: false, noBackslashEscapes: false };
const ANSI: MysqlLexFlags = { ansiQuotes: true, noBackslashEscapes: false };
const NO_BACKSLASH: MysqlLexFlags = { ansiQuotes: false, noBackslashEscapes: true };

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
    // 8.4 reads a 6-digit version. // server-check
    expect(lex("/*!080034 SET x=1 */")[0]).toBe("vopen /*!080034");
  });

  it("take fewer than 5 digits as content, and digits past the version too", () => {
    expect(lex("/*!123 x */")).toEqual(["vopen /*!", "number 123", "ident x", "vclose */"]);
    expect(lex("/*! x */")).toEqual(["vopen /*!", "ident x", "vclose */"]);
    // server-check (8.0 reads the version differently)
    expect(lex("/*!1234567 x */")).toEqual(["vopen /*!123456", "number 7", "ident x", "vclose */"]);
  });

  it("read a comment nested inside one as an ordinary comment", () => {
    // server-check
    expect(lex("/*!40101 a /*!50000 b */ c */")).toEqual([
      "vopen /*!40101",
      "ident a",
      "comment /*!50000 b */",
      "ident c",
      "vclose */",
    ]);
    expect(values("/*!40101 a /* c */ b */")).toEqual(["a", "b"]);
  });

  it("are set aside by the parse lexer, and reported as comments", () => {
    expect(values("/*!40101 SET x=1 */")).toEqual(["set", "x", "=", "1"]);
    const { comments } = collectComments(() => parse("/*!40101 SET x=1 */ ;"));
    expect(comments.map((c) => [c.start.col, c.end.col])).toEqual([
      [0, 8],
      [17, 19],
    ]);
  });

  it("croak when input ends inside one", () => {
    croaks("/*!40101 x", /Unterminated versioned comment/);
    expect(() => values("select /*!40101 x")).toThrow(/Unterminated versioned comment/);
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
    // server-check: a bare CR doesn't end a line comment.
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
    croaks(`"ab`, /Unterminated quoted identifier/, ANSI);
  });

  it("join adjacent plain strings, across any whitespace", () => {
    expect(lex("'a' 'b'")).toEqual(["string ab"]);
    // server-check
    expect(lex("'a'\n  \"c\"")).toEqual(["string ac"]);
    expect(lex("N'a' 'b'")).toEqual(["nstring ab"]);
  });

  it("join nothing else", () => {
    expect(lex("X'41' '42'")).toEqual(["hexstring 41", "string 42"]);
    expect(lex("b'1' '0'")).toEqual(["bitstring 1", "string 0"]);
    expect(lex("'a' N'b'")).toEqual(["string a", "nstring b"]);
    expect(lex("'a' _utf8mb4'b'")).toEqual(["string a", "ident _utf8mb4", "string b"]);
    // server-check: the server joins across a comment in the grammar.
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
    expect(lex("1 1.5 1. .5 1e3 1.5E-3 1e+3")).toEqual([
      "number 1",
      "number 1.5",
      "number 1.",
      "number .5",
      "number 1e3",
      "number 1.5E-3",
      "number 1e+3",
    ]);
    expect(lex("0x1F 0b101")).toEqual(["hexstring 1F", "bitstring 101"]);
  });

  it("read a digit-led word as a name", () => {
    // server-check
    expect(lex("1e 1ea 0X01 0xg 1abc 123abc 1e3abc")).toEqual([
      "ident 1e",
      "ident 1ea",
      "ident 0X01",
      "ident 0xg",
      "ident 1abc",
      "ident 123abc",
      "ident 1e3abc",
    ]);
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
    expect(lex("`t`.5")).toEqual(["qident t", "punc .", "ident 5"]);
  });

  it("keep numbers where the dot doesn't touch a name", () => {
    expect(lex("select .5")).toEqual(["ident select", "number .5"]);
    expect(lex("a and .5")).toEqual(["ident a", "ident and", "number .5"]);
    expect(lex("t. 1e3")).toEqual(["ident t", "punc .", "number 1e3"]);
    expect(lex("(a).5")).toEqual(["punc (", "ident a", "punc )", "number .5"]);
    // server-check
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
    // server-check
    expect(lex("@ x")).toEqual(["uservar ", "ident x"]);
  });

  it("read system variables, scoped, dotted or backticked", () => {
    expect(lex("@@x @@global.validate_password.policy @@session.sql_mode @@`sql_mode`")).toEqual([
      "sysvar x",
      "sysvar global.validate_password.policy",
      "sysvar session.sql_mode",
      "sysvar sql_mode",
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
    // The grammar decides where an empty name is allowed. // server-check
    expect(lex("``")).toEqual(["qident "]);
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

describe("lexer pairs", () => {
  it("are built once per pair of lexing flags", () => {
    expect(createMysqlLexer({ ansiQuotes: true, noBackslashEscapes: false })).toBe(createMysqlLexer(ANSI));
    expect(createMysqlLexer(ANSI)).not.toBe(createMysqlLexer(DEFAULT));
  });
});
