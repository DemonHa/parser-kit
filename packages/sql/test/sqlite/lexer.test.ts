// The SQLite lexer (src/sqlite/lexer.ts), one describe per reader. Each case
// marked `// probed` was prepared on SQLite 3.55.0 (the official WASM build)
// and on 3.39.3 (sql.js 1.8.0), and the comment gives the engines' answer when
// it isn't the obvious one. `lexer-engine.test.ts` holds `lexer-cases.ts` to
// the 3.55 engine (SQLITE_ENGINE=1); L2's oracle turns the cases into rows.

import { createInputStream, ParseError, type Token } from "@parser-kit/core";
import { describe, expect, it } from "vitest";
import { collectComments } from "../../src/shared/lexer/comments";
import { createSqliteLexer, rawName, type SqliteTokenType, separatorError } from "../../src/sqlite/lexer";

const all = (stream: { next(): Token<SqliteTokenType> | null }): Token<SqliteTokenType>[] => {
  const out: Token<SqliteTokenType>[] = [];
  for (let token = stream.next(); token !== null; token = stream.next()) out.push(token);
  return out;
};
/** The tool lexer's tokens as `type value` pairs, comments included. */
const lex = (sql: string): string[] =>
  all(createSqliteLexer().lexer.tokenize(createInputStream(sql))).map((t) => `${t.type} ${t.value}`);
/** What the grammar reads: the parse lexer's tokens. */
const parse = (sql: string): Token<SqliteTokenType>[] =>
  all(createSqliteLexer().parseLexer.tokenize(createInputStream(sql)));
const values = (sql: string) => parse(sql).map((t) => t.value);
/** The error lexing `sql` stops at: its message and the columns it spans (one-line inputs). */
const error = (sql: string): [string, number, number] => {
  try {
    lex(sql);
  } catch (e) {
    expect(e).toBeInstanceOf(ParseError);
    const { msg, start, end } = e as ParseError;
    expect(start.row).toBe(end.row);
    return [msg, start.col, end.col];
  }
  throw new Error(`expected ${JSON.stringify(sql)} to fail`);
};
/** An error token: `text` starting at column `at`, quoted as the engine quotes it. */
const bad = (text: string, at: number): [string, number, number] => [
  `unrecognized token: "${text}"`,
  at,
  at + text.length,
];

describe("whitespace", () => {
  it("is space, tab, newline, form feed and carriage return", () => {
    expect(lex("select\t1\n,\r2\f,\r\n3")).toEqual([
      "ident select",
      "number 1",
      "punc ,",
      "number 2",
      "punc ,",
      "number 3",
    ]);
  });

  it("takes a vertical tab only inside a run that another whitespace character starts", () => {
    // tokenize.c reads a run of sqlite3Isspace characters (\v included) after
    // a space-class character, but \v itself starts no token. probed: `select \v1`,
    // `select 1 \v` and `select 1\f\v` are accepted; `select\v1`, `select 1,\v2`,
    // `\vselect 1` and `select 1 /*x*/\v+2` are unrecognized token: "\v".
    expect(lex("select \v1 \v\v+\t\v2")).toEqual(["ident select", "number 1", "op +", "number 2"]);
    expect(lex("select 1\f\v")).toEqual(["ident select", "number 1"]);
    expect(error("select\v1")).toEqual(bad("\v", 6));
    expect(error("select 1,\v2")).toEqual(bad("\v", 9));
    expect(error("\vselect 1")).toEqual(bad("\v", 0));
    expect(error("select 1 /*x*/\v+2")).toEqual(bad("\v", 14));
    // A line comment stops before its LF, which starts a run.
    expect(lex("select 1 --x\n\v")).toEqual(["ident select", "number 1", "comment --x"]);
  });

  it("does not include other control characters, which are errors", () => {
    // probed: `select 1 \x01` is unrecognized token: "\x01"; so is DEL
    expect(error("select 1 \u0001")).toEqual(bad("\u0001", 9));
    expect(error("select 1 \u007f")).toEqual(bad("\u007f", 9));
    expect(error("select 1 \u001b")).toEqual(bad("\u001b", 9));
  });
});

describe("names", () => {
  it("start with a letter, `_` or any non-ASCII character and go on with digits and `$`", () => {
    // probed: `a$b`, `_1`, `café`, `a😀b` and U+0085 are names
    expect(lex("select a$b, _1, x_1, café, a😀b, \u0085, \u00a0x")).toEqual([
      "ident select",
      "ident a$b",
      "punc ,",
      "ident _1",
      "punc ,",
      "ident x_1",
      "punc ,",
      "ident café",
      "punc ,",
      "ident a😀b",
      "punc ,",
      "ident \u0085",
      "punc ,",
      "ident \u00a0x",
    ]);
  });

  it("are folded to lower case (ASCII only) by the parse lexer, and given back by rawName", () => {
    const tokens = parse("SeLeCt MyCol FROM Café");
    expect(tokens.map((t) => t.value)).toEqual(["select", "mycol", "from", "café"]);
    expect(tokens.map(rawName)).toEqual(["SeLeCt", "MyCol", "FROM", "Café"]);
    // The tool lexer keeps the spelling.
    expect(lex("MyCol")).toEqual(["ident MyCol"]);
    // Non-ASCII letters aren't folded.
    expect(values("É")).toEqual(["É"]);
  });

  it("don't start with `$` or a digit", () => {
    expect(lex("$a")).toEqual(["param $a"]);
    // probed: unrecognized token: "1a"
    expect(error("select 1a")).toEqual(bad("1a", 7));
  });
});

describe("quoted names", () => {
  it('read `"…"` and `` `…` `` with doubled quotes, and `[…]` up to the first `]`', () => {
    // probed: no such column: a"b / a`b, so each is one name
    expect(lex('select "a""b", `a``b`, [a"b], [a`b], "[a]", ["a"]')).toEqual([
      "ident select",
      'qident a"b',
      "punc ,",
      "qident a`b",
      "punc ,",
      'qident a"b',
      "punc ,",
      "qident a`b",
      "punc ,",
      "qident [a]",
      "punc ,",
      'qident "a"',
    ]);
  });

  it("take newlines and empty bodies", () => {
    expect(lex('[a\nb] "" [] ``')).toEqual(["qident a\nb", "qident ", "qident ", "qident "]);
  });

  it("give `[…]` no escape: a doubled `]` ends it", () => {
    // probed: `select [a]]b] from t` is unrecognized token: "]" at 10
    expect(error("select [a]]b] from t")).toEqual(bad("]", 10));
    expect(() => lex("[a]b")).not.toThrow();
    expect(lex("[a]b")).toEqual(["qident a", "ident b"]);
  });

  it("are errors to the end of input when unterminated", () => {
    // probed: unrecognized token: "\"abc" / "[abc" / "`abc", each at 7
    expect(error('select "abc')).toEqual(bad('"abc', 7));
    expect(error("select [abc")).toEqual(bad("[abc", 7));
    expect(error("select `abc")).toEqual(bad("`abc", 7));
    expect(error('select "a"" b')).toEqual(bad('"a"" b', 7));
  });

  it("stay names when they hold digits or keywords", () => {
    expect(values('"1x" "order" [select] `left`')).toEqual(["1x", "order", "select", "left"]);
    // Quoted names aren't folded.
    expect(values('"MyCol"')).toEqual(["MyCol"]);
  });
});

describe("strings", () => {
  it("read `'…'` with `''` and nothing else escaped", () => {
    expect(lex("select 'it''s', '', '''', 'a\\nb', 'a\nb'")).toEqual([
      "ident select",
      "string it's",
      "punc ,",
      "string ",
      "punc ,",
      "string '",
      "punc ,",
      "string a\\nb",
      "punc ,",
      "string a\nb",
    ]);
  });

  it("stay separate tokens when adjacent", () => {
    // probed: `select 'a' 'b'` is accepted: a string and its alias
    expect(lex("'a' 'b''a'b")).toEqual(["string a", "string b'a", "ident b"]);
  });

  it("are errors to the end of input when unterminated", () => {
    // probed: unrecognized token: "'abc" at 7
    expect(error("select 'abc")).toEqual(bad("'abc", 7));
    expect(error("select 'a'' x")).toEqual(bad("'a'' x", 7));
  });

  it("have no prefixes: `N'x'` is a name and a string", () => {
    // probed: no such column: N
    expect(lex("N'x' E'y'")).toEqual(["ident N", "string x", "ident E", "string y"]);
  });
});

describe("blobs", () => {
  it("read `x'…'` and `X'…'`: an even number of hex digits", () => {
    expect(lex("x'aB' X'00ff' x''")).toEqual(["blob aB", "blob 00ff", "blob "]);
  });

  it("may be followed by a name", () => {
    // probed: `select x'AB'x` is accepted
    expect(lex("x'AB'x")).toEqual(["blob AB", "ident x"]);
  });

  it("are errors up to the next quote when odd or not hex", () => {
    // probed: unrecognized token: "x'a'" / "x'0g'" at 7
    expect(error("select x'a'")).toEqual(bad("x'a'", 7));
    expect(error("select x'0g' + 1")).toEqual(bad("x'0g'", 7));
    // probed: running off the end: "x'AB" and "x'"
    expect(error("select x'AB")).toEqual(bad("x'AB", 7));
    expect(error("select x'")).toEqual(bad("x'", 7));
  });

  it("leave `x` without a quote a name, and read the context-free form after a dot", () => {
    expect(lex("x xy x1")).toEqual(["ident x", "ident xy", "ident x1"]);
    // probed: `select t.x'41' from t` is near "x'41'": syntax error
    expect(lex("t.x'41'")).toEqual(["ident t", "punc .", "blob 41"]);
  });
});

describe("numbers", () => {
  it("read integers, fractions and exponents", () => {
    // probed: each accepted
    expect(lex("1 1. .5 1.5 1e5 1.e5 1E+5 1e-5 1.5E5 9223372036854775808 1e999")).toEqual(
      ["1", "1.", ".5", "1.5", "1e5", "1.e5", "1E+5", "1e-5", "1.5E5", "9223372036854775808", "1e999"].map(
        (v) => `number ${v}`,
      ),
    );
  });

  it("read hex integers with no fraction or exponent", () => {
    // probed: `0x1e5` is hex; `0x1.` is `0x1` then `.`; `0xFFFFFFFFFFFFFFFFF` lexes (too big is a later error)
    expect(lex("0x1F 0X1f 0x1e5 0x0 0xFFFFFFFFFFFFFFFFF")).toEqual(
      ["0x1F", "0X1f", "0x1e5", "0x0", "0xFFFFFFFFFFFFFFFFF"].map((v) => `number ${v}`),
    );
    expect(lex("0x1.")).toEqual(["number 0x1", "punc ."]);
  });

  it("read `_` separators between digits (3.46+), kept in the value", () => {
    // probed: each accepted on 3.55 and refused on 3.39 (which predates them)
    expect(lex("1_000 1_000_000 12_3.4 1_000.5_5e1_0 .5_5 1.5e+5_0 1_0e5 0x1_0")).toEqual(
      ["1_000", "1_000_000", "12_3.4", "1_000.5_5e1_0", ".5_5", "1.5e+5_0", "1_0e5", "0x1_0"].map((v) => `number ${v}`),
    );
  });

  it("leave a separator that isn't between two digits to the grammar, with SQLite's message", () => {
    // SQLite refuses these from the grammar (sqlite3DequoteNumber, when it
    // reduces the term; offset -1), after reading the next token: so the lexer
    // hands out the number, and `separatorError` gives the grammar the message.
    // It quotes the engine's half-dequoted copy, the last report winning. probed:
    const cases: [string, string][] = [
      ["1_", "1_"],
      ["1__0", "1__0"],
      ["1._5", "1._5"],
      ["1_.5", "1_.5"],
      ["1.5_", "1.5_"],
      ["1e5_", "1e5_"],
      ["1._", "1._"],
      ["1_2_", "122_"],
      ["1_0__0", "100__0"],
      ["1_2._5", "12.._5"],
      ["1_2e5_", "12e55_"],
      ["1_2_3_", "123_3_"],
      ["1__2_", "12_2_"],
    ];
    for (const [text, quoted] of cases) {
      expect(lex(`select ${text}`), text).toEqual(["ident select", `number ${text}`]);
      expect(separatorError(text), text).toBe(`unrecognized token: "${quoted}"`);
    }
    for (const text of ["1_000", "12_3.4", "1_000.5_5e1_0", ".5_5", "1.5e+5_0", "0x1_0", "0xA_B", "1", "0x1"]) {
      expect(separatorError(text), text).toBeNull();
    }
  });

  it("report a bad token after a bad separator first, as SQLite does", () => {
    // probed: `select 1_ !` is unrecognized token: "!" at 10; `select 1_2_ x'0'`
    // is "x'0'" at 12; `select 9_@]` is "@" at 9
    expect(error("select 1_ !")).toEqual(bad("!", 10));
    expect(error("select 1_2_ x'0'")).toEqual(bad("x'0'", 12));
    expect(error("select 9_@]")).toEqual(bad("@", 9));
  });

  it("make a number followed by name characters one error token", () => {
    // probed: unrecognized token: "<the run>" at 7
    for (const text of ["1a", "1abc", "1.5abc", "1e5a", "1e", "1e_5", "0x", "0xg", "0X_1", "0x_1", "00x1", "1_x"]) {
      expect(error(`select ${text}`), text).toEqual(bad(text, 7));
    }
    // An exponent sign without digits: the error is `1e`.
    expect(error("select 1e+")).toEqual(bad("1e", 7));
    expect(error("select 1e-x")).toEqual(bad("1e", 7));
  });

  it("end at a second dot, and leave a dot before a non-digit punctuation", () => {
    // probed: `1.5.5` is near ".5"; `1..` near "."; `._5` near "."
    expect(lex("1.5.5")).toEqual(["number 1.5", "number .5"]);
    expect(lex("1..")).toEqual(["number 1.", "punc ."]);
    expect(lex("._5")).toEqual(["punc .", "ident _5"]);
    expect(lex("1e5.5")).toEqual(["number 1e5", "number .5"]);
    expect(lex(".e5")).toEqual(["punc .", "ident e5"]);
  });

  it("take a dot before a digit as a number's, even after a name (no context)", () => {
    // probed: `select t.1 from t` is near ".1"; `t.1a` is unrecognized token: ".1a" at 8
    expect(lex("t.1")).toEqual(["ident t", "number .1"]);
    expect(error("select t.1a")).toEqual(bad(".1a", 8));
    expect(error("select t.1_x")).toEqual(bad(".1_x", 8));
  });

  it("split a hex number where only 3.39 reads it (the union rule)", () => {
    // probed: only 3.39. 3.55 refuses each as one unrecognized token; 3.39
    // reads `0x` and hex digits, and the rest as the next token (an alias).
    expect(lex("0x1g")).toEqual(["number 0x1", "ident g"]);
    expect(lex("0x1_")).toEqual(["number 0x1", "ident _"]);
    expect(lex("0x1__2")).toEqual(["number 0x1", "ident __2"]);
    expect(lex("0x1_0g")).toEqual(["number 0x1", "ident _0g"]);
    expect(lex("0xAg_")).toEqual(["number 0xA", "ident g_"]);
    // probed: `0x1g$` too (`g$` is a name on 3.39)
    expect(lex("0x1g$")).toEqual(["number 0x1", "ident g$"]);
    // Not when 3.39 refuses it too: there `$` starts a parameter, which is no
    // alias. probed: 3.55 says unrecognized token: "0x1$" / "0x1$a" at 7.
    expect(error("select 0x1$")).toEqual(bad("0x1$", 7));
    expect(error("select 0x1$a")).toEqual(bad("0x1$a", 7));
    expect(error("select 0x1$(")).toEqual(bad("0x1$", 7));
    // Both engines accept `0x1_0`, as 16 (3.55) and as `0x1 AS _0` (3.39): 3.55's reading wins.
    expect(lex("0x1_0")).toEqual(["number 0x1_0"]);
  });
});

describe("parameters", () => {
  it("read `?` and `?NNN`, digits only", () => {
    // probed: `?1a` is `?1` and an alias; `?1.5` is `?1` and `.5`; `?00001` is accepted
    expect(lex("? ?1 ?00001 ?1a ?1.5 ?1_0")).toEqual([
      "param ?",
      "param ?1",
      "param ?00001",
      "param ?1",
      "ident a",
      "param ?1",
      "number .5",
      "param ?1",
      "ident _0",
    ]);
    // The range (?1 to ?32766) is checked by the grammar: `?0` lexes.
    expect(lex("?0 ?32767")).toEqual(["param ?0", "param ?32767"]);
  });

  it("read `:`, `@`, `#` and `$` followed by name characters, digits included", () => {
    // probed: each accepted; `#a` is a parameter (only a lone `#` is an error)
    expect(lex(":a @b #c $d :1 @1 $1 :é $a$b :a$b #a")).toEqual(
      [":a", "@b", "#c", "$d", ":1", "@1", "$1", ":é", "$a$b", ":a$b", "#a"].map((v) => `param ${v}`),
    );
    // `#1` lexes too: the grammar refuses it (`near "#1": syntax error` outside nested parses).
    expect(lex("#1")).toEqual(["param #1"]);
    // probed: `#a#b` is near "#b": two parameters
    expect(lex("#a#b")).toEqual(["param #a", "param #b"]);
  });

  it("take the TCL suffixes on every sigil: `::` parts and one `(…)`", () => {
    // probed: each accepted
    expect(lex("$a::b $a::b::c $::a $a:: :a::b @a::b(c) #a(b) $a(b) $a() $a(() $a::(x) $a::$b")).toEqual(
      [
        "$a::b",
        "$a::b::c",
        "$::a",
        "$a::",
        ":a::b",
        "@a::b(c)",
        "#a(b)",
        "$a(b)",
        "$a()",
        "$a(()",
        "$a::(x)",
        "$a::$b",
      ].map((v) => `param ${v}`),
    );
  });

  it("end at the `(…)` suffix, and at a single `:`", () => {
    // probed: `$a(b)c` is accepted; `$a(b)(c)` is near "("; `$a:b` near ":b"
    expect(lex("$a(b)c")).toEqual(["param $a(b)", "ident c"]);
    expect(lex("$a(b)(c)")).toEqual(["param $a(b)", "punc (", "ident c", "punc )"]);
    expect(lex("$a:b")).toEqual(["param $a", "param :b"]);
    expect(lex("$a((x))")).toEqual(["param $a((x)", "punc )"]);
    expect(lex(":a.b")).toEqual(["param :a", "punc .", "ident b"]);
  });

  it("refuse a `(` suffix that meets whitespace or the end before `)`", () => {
    // probed: unrecognized token: "$a(b" / "$a(" / "$a(x" at 7
    expect(error("select $a(b c)")).toEqual(bad("$a(b", 7));
    expect(error("select $a(\n)")).toEqual(bad("$a(", 7));
    expect(error("select $a(\t)")).toEqual(bad("$a(", 7));
    expect(error("select $a(x")).toEqual(bad("$a(x", 7));
    // probed: `$a(')')` is `$a(')` then an unterminated string
    expect(error("select $a(')')")).toEqual(bad("')", 12));
  });

  it("refuse a sigil with no name character", () => {
    // probed: unrecognized token: "$" / ":" / "@" / "#" / "$::"
    for (const text of ["$", ":", "@", "#"]) expect(error(`select ${text}`), text).toEqual(bad(text, 7));
    expect(error("select # x")).toEqual(bad("#", 7));
    expect(error("select $::")).toEqual(bad("$::", 7));
    expect(error("select $:: ")).toEqual(bad("$::", 7));
    expect(error("select $(x)")).toEqual(bad("$", 7));
    // probed: `:a(b)::c` is `:a(b)` then a lone `:`
    expect(error("select :a(b)::c")).toEqual(bad(":", 12));
  });
});

describe("comments", () => {
  it("read `--` to the end of the line; only LF ends it", () => {
    // probed: `select 1 -- x\r garbage garbage` is accepted
    expect(lex("select 1 -- x\r garbage\n+ 2")).toEqual([
      "ident select",
      "number 1",
      "comment -- x\r garbage",
      "op +",
      "number 2",
    ]);
    // probed: `1--2` is 1 and a comment
    expect(lex("1--2")).toEqual(["number 1", "comment --2"]);
    expect(lex("1 --")).toEqual(["number 1", "comment --"]);
  });

  it("read `/* … */` without nesting", () => {
    // probed: `select 1 /* /* */ */` is near "/"
    expect(lex("1 /* /* */ */")).toEqual(["number 1", "comment /* /* */", "op *", "op /"]);
    expect(lex("1 /**/ + 2")).toEqual(["number 1", "comment /**/", "op +", "number 2"]);
  });

  it("let an unterminated `/*` run to the end of input", () => {
    // probed: `select 1 /* x` and `select 1 /*/` are accepted
    expect(lex("select 1 /* x")).toEqual(["ident select", "number 1", "comment /* x"]);
    expect(lex("1 /*/")).toEqual(["number 1", "comment /*/"]);
  });

  it("read `/*` as the input's last two characters as `/` and `*`", () => {
    // probed: `select 1 /*` is near "*": syntax error
    expect(lex("select 1 /*")).toEqual(["ident select", "number 1", "op /", "op *"]);
  });

  it("are set aside by the parse lexer and reported, with each `;`", () => {
    expect(values("select /* a */ 1 -- b\n; 2")).toEqual(["select", "1", ";", "2"]);
    const { comments, semicolons } = collectComments(() => parse("select /* a */ 1 -- b\n; 2"));
    expect(comments.map((c) => [c.start.col, c.end.col])).toEqual([
      [7, 14],
      [17, 21],
    ]);
    expect(semicolons.map((s) => [s.start.row, s.start.col])).toEqual([[2, 0]]);
  });

  it("don't treat `#` as a comment", () => {
    expect(error("select 1 # x")).toEqual(bad("#", 9));
  });
});

describe("operators and punctuation", () => {
  it("read SQLite's operators, longest first", () => {
    // probed: each accepted
    expect(lex("|| ->> -> == != <> <= >= << >> = < > + - * / % & | ~")).toEqual(
      [
        "||",
        "->>",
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
      ].map((v) => `op ${v}`),
    );
    // probed: `<<=` is near "="; `<=>` near ">"; `->>>` near ">"; `===` near "="
    expect(lex("<<= <=> ->>> ===")).toEqual(["op <<", "op =", "op <=", "op >", "op ->>", "op >", "op ==", "op ="]);
    expect(lex("1-2 1--2")).toEqual(["number 1", "op -", "number 2", "number 1", "comment --2"]);
  });

  it("read `( ) , ; .` as punctuation", () => {
    expect(lex("(a.b, c);")).toEqual([
      "punc (",
      "ident a",
      "punc .",
      "ident b",
      "punc ,",
      "ident c",
      "punc )",
      "punc ;",
    ]);
  });

  it("refuse `!` alone, `^`, braces, a backslash and a stray `]`", () => {
    // probed: unrecognized token: "!" / "^" / "{" / "}" / "\\" / "]"
    expect(error("select !1")).toEqual(bad("!", 7));
    expect(error("select 1 ! = 2")).toEqual(bad("!", 9));
    expect(error("select 1 !< 2")).toEqual(bad("!", 9));
    for (const text of ["^", "{", "}", "\\", "]"]) expect(error(`select 1 ${text}`), text).toEqual(bad(text, 9));
  });
});

describe("NUL", () => {
  // The C API ends a statement at a NUL (probed: what follows is the tail, and
  // a quote holding one is unterminated). A JS string has no terminator, so the
  // lexer refuses NUL wherever it is, rather than drop the rest of the input.
  it("is refused anywhere, quotes and comments included", () => {
    expect(error("select 1\u0000x")).toEqual(bad("\u0000", 8));
    expect(error("select 'a\u0000b'")).toEqual(bad("\u0000", 9));
    expect(error("select [a\u0000b]")).toEqual(bad("\u0000", 9));
    expect(error("select 1 /* \u0000 */")).toEqual(bad("\u0000", 12));
    expect(error("select 1 -- \u0000")).toEqual(bad("\u0000", 12));
  });
});

describe("errors", () => {
  it("span their token across lines", () => {
    try {
      lex("select\n  'a\nb");
      expect.unreachable();
    } catch (e) {
      const { msg, start, end } = e as ParseError;
      expect(msg).toBe(`unrecognized token: "'a\nb"`);
      expect([start, end]).toEqual([
        { row: 2, col: 2 },
        { row: 3, col: 1 },
      ]);
    }
  });
});

describe("names in unusual positions", () => {
  // Spellings a name may take, after `AS` and before `(` (the same token in
  // both), after `t.` and after the `:` sigil (where some spellings change the
  // token). The tokenizer has no context: only the characters a token takes
  // differ. Each spelling was also prepared on both engines as a column name
  // (`create table z(<name> int)`) and qualified (`select t.<name> from t`):
  // the reserved words and `SeLeCt` are syntax errors in both positions, the
  // two unquoted digit-led spellings are unrecognized tokens, the rest are names.
  const SPELLINGS: [spelling: string, token: string][] = [
    ["abort", "ident abort"],
    ["key", "ident key"],
    ["replace", "ident replace"],
    ["temp", "ident temp"],
    ["order", "ident order"],
    ["returning", "ident returning"],
    ["left", "ident left"],
    ["SeLeCt", "ident SeLeCt"],
    ['"a""b"', 'qident a"b'],
    ["`a``b`", "qident a`b"],
    ['[a"b]', 'qident a"b'],
    ["[a`b]", "qident a`b"],
    ['"1x"', "qident 1x"],
    ['"order"', "qident order"],
    ["[order]", "qident order"],
    ["`left`", "qident left"],
    ["_1", "ident _1"],
    ["x_1", "ident x_1"],
  ];

  it("lex alike after AS and before `(`", () => {
    for (const [spelling, token] of SPELLINGS) {
      expect(lex(`a as ${spelling}`), spelling).toEqual(["ident a", "ident as", token]);
      expect(lex(`${spelling}(1)`), spelling).toEqual([token, "punc (", "number 1", "punc )"]);
    }
  });

  it("lex alike after a dot", () => {
    for (const [spelling, token] of SPELLINGS) {
      expect(lex(`t.${spelling}`), spelling).toEqual(["ident t", "punc .", token]);
    }
  });

  it("join a sigil when unquoted, and leave it alone when quoted", () => {
    for (const [spelling, token] of SPELLINGS) {
      if (token.startsWith("ident")) expect(lex(`:${spelling}`), spelling).toEqual([`param :${spelling}`]);
      else expect(error(`select :${spelling}`), spelling).toEqual(bad(":", 7));
    }
  });

  it("are errors when digit-led and unquoted, joining a dot before them", () => {
    // probed: unrecognized token: "1x" / "1_x"; after `t.`, ".1x" / ".1_x"
    expect(error("select 1x")).toEqual(bad("1x", 7));
    expect(error("select a as 1_x")).toEqual(bad("1_x", 12));
    expect(error("select t.1x")).toEqual(bad(".1x", 8));
    // A sigil takes digits: `:1x` is a parameter.
    expect(lex(":1x")).toEqual(["param :1x"]);
  });
});
