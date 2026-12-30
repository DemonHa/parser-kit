// The SQL Server lexer (src/sqlserver/lexer.ts), one describe per reader. A
// test marked `// oracle: <note>` is confirmed by the SQL Server oracle's row
// with that note (oracle-corpus.ts). `// T0b: <fact>` marks what SQL Server
// 2019 and 2022 answered in the dialect plan's spike where no row can confirm
// it yet: a string's value, which PARSEONLY can't show (T3's evaluation can).
// sqlcmd's GO rules are T6's `script` rows (script-rows.ts) now.
// `// server-check` marks a case still stated without a server answer.

import { createInputStream, ParseError, type Token } from "@parser-kit/core";
import { describe, expect, it } from "vitest";
import { collectComments } from "../../src/shared/lexer/comments";
import {
  createSqlserverLexer,
  labelName,
  parseTokens,
  rawName,
  type SqlserverLexFlags,
  type SqlserverTokenType,
} from "../../src/sqlserver/lexer";
import { lexFlags, MODE_NAMES, modeKey, parsingModes } from "../../src/sqlserver/modes";
import { RESERVED } from "../../src/sqlserver/server-lists";
import { CURRENCY_SYMBOLS, DOLLAR_WORDS } from "../../src/sqlserver/tokens";

const ON: SqlserverLexFlags = { quotedIdentifier: true };
const OFF: SqlserverLexFlags = { quotedIdentifier: false };

const all = (stream: { next(): Token<SqlserverTokenType> | null }): Token<SqlserverTokenType>[] => {
  const out: Token<SqlserverTokenType>[] = [];
  for (let token = stream.next(); token !== null; token = stream.next()) out.push(token);
  return out;
};
const tokens = (sql: string, flags = ON) => all(createSqlserverLexer(flags).lexer.tokenize(createInputStream(sql)));
/** The tool lexer's tokens as `type value` pairs, comments included. */
const lex = (sql: string, flags = ON): string[] => tokens(sql, flags).map((t) => `${t.type} ${t.value}`);
/** The script lexer's tokens as `type value` pairs. */
const script = (sql: string, flags = ON): string[] =>
  all(createSqlserverLexer(flags).scriptLexer.tokenize(createInputStream(sql))).map((t) => `${t.type} ${t.value}`);
/** What the grammar reads: the parse lexer's tokens. */
const parse = (sql: string, flags = ON): Token<SqlserverTokenType>[] =>
  all(createSqlserverLexer(flags).parseLexer.tokenize(createInputStream(sql)));
const croaks = (sql: string, message: RegExp | string, flags = ON) => {
  expect(() => lex(sql, flags)).toThrow(ParseError);
  expect(() => lex(sql, flags)).toThrow(message);
};
/** The error a lex throws, for its span. */
const errorOf = (sql: string, flags = ON): ParseError => {
  try {
    lex(sql, flags);
  } catch (error) {
    if (error instanceof ParseError) return error;
  }
  throw new Error(`no ParseError for ${sql}`);
};
const span = (t: Token<SqlserverTokenType>) =>
  `${t.position.start.row}:${t.position.start.col}-${t.position.end.row}:${t.position.end.col}`;

describe("whitespace", () => {
  it("is space, tab, LF, CR, FF and VT", () => {
    expect(lex("a b\tc\nd\re\ff\vg")).toEqual([
      "ident a",
      "ident b",
      "ident c",
      "ident d",
      "ident e",
      "ident f",
      "ident g",
    ]);
  });

  it("is also every C0 control, U+0085 and the Unicode spaces, U+200B included", () => {
    // oracle: whitespace: the C0 controls, U+0085 and the Unicode spaces are blanks
    const blanks = [
      ...Array.from({ length: 0x20 }, (_, i) => String.fromCharCode(i)),
      "\u0085",
      "\u00a0",
      "\u1680",
      ...Array.from({ length: 12 }, (_, i) => String.fromCharCode(0x2000 + i)),
      "\u2028",
      "\u2029",
      "\u202f",
      "\u205f",
      "\u3000",
    ];
    for (const blank of blanks) expect(lex(`a${blank}b`), JSON.stringify(blank)).toEqual(["ident a", "ident b"]);
  });

  it("isn't DEL, the other C1 controls or a format character", () => {
    // oracle: whitespace: U+007F, U+0080 and U+009F aren't blanks
    croaks("1\u007fb", "Unexpected character");
    croaks("1\u0080b", "Unexpected character");
    croaks("1\u009fb", "Unexpected character");
    // oracle: whitespace: U+FEFF isn't a blank
    croaks("1\ufeffb", "Unexpected character");
  });
});

describe("names", () => {
  it("start with a letter, `_`, `#` or `@` and go on with letters, digits, `_`, `@`, `$` and `#`", () => {
    // oracle: names: letters, `_`, `@`, `#` and `$` in bare names
    expect(lex("a$b#c éß 名前 _x x1 a@b")).toEqual([
      "ident a$b#c",
      "ident éß",
      "ident 名前",
      "ident _x",
      "ident x1",
      "ident a@b",
    ]);
    // Combining marks continue a name. // oracle: names: a combining mark continues a name
    expect(lex("e\u0301x")).toEqual(["ident e\u0301x"]);
  });

  it("go on with format characters and connector punctuation, and start with a letter number", () => {
    // oracle: names: format characters, connector punctuation and letter numbers in names
    expect(lex("a\u200cb a\u200db a\u2060b a\u180eb a\ufeffb a\u203fb \u2160b \u02b0b a\u0903b \uff3fb")).toEqual([
      "ident a\u200cb",
      "ident a\u200db",
      "ident a\u2060b",
      "ident a\u180eb",
      "ident a\ufeffb",
      "ident a\u203fb",
      "ident \u2160b",
      "ident \u02b0b",
      "ident a\u0903b",
      "ident \uff3fb",
    ]);
    // oracle: names: connector punctuation other than `_` and U+FF3F doesn't start a name
    croaks("\u203fb", "Unexpected character");
    // oracle: names: a soft hyphen isn't a name character
    croaks("a\u00adb", "Unexpected character");
    // U+200B is a blank, not a format character in a name.
    expect(lex("a\u200bb")).toEqual(["ident a", "ident b"]);
  });

  it("read `#t` and `##t` as names, and `#` alone", () => {
    // oracle: names: `#` alone is a temp table name
    expect(lex("#t ##g # #1")).toEqual(["ident #t", "ident ##g", "ident #", "ident #1"]);
  });

  it("read `@x` as a variable, `@` alone too, and `@@x` as a system function", () => {
    // oracle: names: `@` alone is a variable
    expect(lex("@a @ @@ROWCOUNT @a#b")).toEqual(["variable @a", "variable @", "sysvar @@ROWCOUNT", "variable @a#b"]);
    // oracle: check: `@@` alone is an undeclared variable (error 137)
    expect(lex("@@")).toEqual(["sysvar @@"]);
  });

  it("stop at a dot, an operator or a quote", () => {
    expect(lex("@a.b #t.c dbo.#t a+b")).toEqual([
      "variable @a",
      "punc .",
      "ident b",
      "ident #t",
      "punc .",
      "ident c",
      "ident dbo",
      "punc .",
      "ident #t",
      "ident a",
      "op +",
      "ident b",
    ]);
    expect(lex("a'x' x[y]")).toEqual(["ident a", "string x", "ident x", "qident y"]);
  });

  it("don't take a currency symbol other than `$`", () => {
    // oracle: names: `£` after a name starts money
    expect(lex("a£1 a¢ a$")).toEqual(["ident a", "money £1", "ident a", "money ¢", "ident a$"]);
  });

  it("don't take a supplementary character", () => {
    // oracle: names: a supplementary letter isn't a name character
    croaks("a😀b", "Unexpected character");
  });

  it("croak past 128 characters (error 103), variables and `#` names included", () => {
    // oracle: names: 129 characters is error 103
    expect(lex("a".repeat(128))).toEqual([`ident ${"a".repeat(128)}`]);
    croaks("a".repeat(129), "Identifier is too long");
    // oracle: names: a variable of 129 characters is error 103
    expect(lex(`@${"a".repeat(127)}`)).toHaveLength(1);
    croaks(`@${"a".repeat(128)}`, "Identifier is too long");
    // oracle: names: a system function of 129 characters is error 103
    croaks(`@@${"a".repeat(127)}`, "Identifier is too long");
    // oracle: names: a ##temp name keeps the 128 limit
    expect(lex(`##${"t".repeat(126)}`)).toHaveLength(1);
    croaks(`##${"t".repeat(127)}`, "Identifier is too long");
  });

  it("leave the 116 limit of a #temp table's name to the grammar (error 193 is a table-name check)", () => {
    // oracle: names: a #name of 117 characters is fine outside a table name
    expect(lex(`#${"t".repeat(116)}`)).toHaveLength(1);
    expect(lex(`[#${"t".repeat(116)}]`)).toHaveLength(1);
  });

  it("croak where the name stands, not at the end of input", () => {
    const error = errorOf(`select ${"a".repeat(129)} from t`);
    expect([error.start?.col, error.end?.col]).toEqual([7, 136]);
  });
});

describe("quoted names", () => {
  it("read `[…]` with `]]` as one `]`", () => {
    expect(lex("[a]]b] [select] [1e3] [1a] [a.b c] [a'b\"c]")).toEqual([
      "qident a]b",
      "qident select",
      "qident 1e3",
      "qident 1a",
      "qident a.b c",
      "qident a'b\"c",
    ]);
  });

  it('read `"…"` as a name when QUOTED_IDENTIFIER is ON, and as a string when OFF', () => {
    expect(lex('"a""b"')).toEqual(['qident a"b']);
    expect(lex('"a""b"', OFF)).toEqual(['string a"b']);
    expect(lex("[x]", OFF)).toEqual(["qident x"]);
  });

  it("croak when empty (error 1038)", () => {
    // oracle: quoted names: `[]` is error 1038
    // oracle: quoted names: `""` is error 1038 under QUOTED_IDENTIFIER ON
    croaks("[]", "Empty quoted identifier");
    croaks('""', "Empty quoted identifier");
    // oracle: quoted names: `""` is an empty string under QUOTED_IDENTIFIER OFF
    expect(lex('""', OFF)).toEqual(["string "]);
  });

  it("croak when unterminated", () => {
    croaks("[ab", "Unterminated quoted identifier");
    croaks('"ab', "Unterminated quoted identifier");
    croaks('"ab', "Unterminated string", OFF);
  });

  it("span the whole name, brackets included", () => {
    expect(tokens("x [a]]b]").map(span)).toEqual(["1:0-1:1", "1:2-1:8"]);
  });
});

describe("strings", () => {
  it("read `'…'` with `''` as one quote", () => {
    expect(lex("'it''s' ''")).toEqual(["string it's", "string "]);
  });

  it("read `N'…'` with an uppercase N touching the quote", () => {
    expect(lex("N'a'")).toEqual(["nstring a"]);
    // oracle: strings: a lowercase n isn't the N prefix
    // oracle: strings: the N prefix takes no space
    expect(lex("n'a'")).toEqual(["ident n", "string a"]);
    expect(lex("N 'a'")).toEqual(["ident N", "string a"]);
    expect(lex("N'x'N Nx")).toEqual(["nstring x", "ident N", "ident Nx"]);
    // oracle: strings: no N"…" under QUOTED_IDENTIFIER OFF
    expect(lex('N"a"', OFF)).toEqual(["ident N", "string a"]);
  });

  it("croak when unterminated", () => {
    croaks("select 'abc", "Unterminated string");
    croaks("N'abc", "Unterminated string");
  });
});

describe("line continuations", () => {
  it("drop a backslash and LF or CRLF inside '…', N'…' and […]", () => {
    // oracle: literals: a line continuation inside a string is removed
    // oracle: literals: a CRLF line continuation inside a string is removed
    // oracle: literals: a line continuation inside an N string is removed
    // oracle: literals: a line continuation inside a bracketed name is removed
    expect(lex("'ab\\\ncd' N'ab\\\r\ncd' [ab\\\ncd]")).toEqual(["string abcd", "nstring abcd", "qident abcd"]);
    // A backslash elsewhere stays, and so does one before another backslash.
    expect(lex("'a\\b' 'a\\\\\nb' 'a\\\rb'")).toEqual(["string a\\b", "string a\\b", "string a\\\rb"]);
  });

  it('drop them inside "…" too, in both modes', () => {
    // oracle: literals: a line continuation inside a double-quoted name (ON) is removed
    // oracle: literals: a line continuation inside a double-quoted string (QUOTED_IDENTIFIER OFF) is removed
    expect(lex('"ab\\\ncd"')).toEqual(["qident abcd"]);
    expect(lex('"ab\\\ncd"', OFF)).toEqual(["string abcd"]);
  });

  it("check emptiness and length before dropping them, with `]]` as one character", () => {
    // oracle: line continuations: a name's emptiness is checked before they are removed
    expect(lex("[\\\n]")).toEqual(["qident "]);
    expect(lex('"\\\n"')).toEqual(["qident "]);
    // oracle: line continuations: a name's length counts them
    croaks(`[${"a".repeat(64)}\\\n${"a".repeat(64)}]`, "Identifier is too long");
    expect(lex(`[${"a".repeat(126)}\\\n]`)).toEqual([`qident ${"a".repeat(126)}`]);
    // oracle: quoted names: the length counts `]]` as one character
    expect(lex(`[${"a".repeat(127)}]]]`)).toHaveLength(1);
    croaks(`[${"a".repeat(128)}]]]`, "Identifier is too long");
  });

  it("keep the token's span over the source text", () => {
    expect(tokens("'a\\\nb' x").map(span)).toEqual(["1:0-2:2", "2:3-2:4"]);
  });
});

describe("numbers", () => {
  it("read integers, decimals and floats", () => {
    expect(lex("1 1.5 5. .5 1e3 1E-3 1e+3 1.5e3")).toEqual([
      "number 1",
      "number 1.5",
      "number 5.",
      "number .5",
      "number 1e3",
      "number 1E-3",
      "number 1e+3",
      "number 1.5e3",
    ]);
  });

  it("read `1e` as a float with no exponent digits", () => {
    // oracle: numbers: `1e` is a float
    expect(lex("1e")).toEqual(["number 1e"]);
    // oracle: numbers: `1e+` and `1e-` are floats
    expect(lex("1e+ 1E-")).toEqual(["number 1e+", "number 1E-"]);
    // oracle: numbers: a sign after `e` belongs to the float, even before a letter
    expect(lex("1e+x 1e-a")).toEqual(["number 1e+", "ident x", "number 1e-", "ident a"]);
    // oracle: numbers: a sign after `e` belongs to the float, even before `--`
    expect(lex("1e--)")).toEqual(["number 1e-", "op -", "punc )"]);
    // oracle: numbers: a `--` after the sign is a comment
    expect(lex("1e+--)")).toEqual(["number 1e+", "comment )"]);
    // oracle: numbers: a letter after `e` doesn't end the float early
    // oracle: literals: 1ex is the float 1e and the alias x
    expect(lex("1else 1ex")).toEqual(["number 1e", "ident lse", "number 1e", "ident x"]);
  });

  it("end where the number does", () => {
    // oracle: numbers: `1a` is 1 with the alias a
    // oracle: numbers: `1.2.3` is a syntax error (two numbers here)
    expect(lex("1a 1.2.3 1e3x")).toEqual(["number 1", "ident a", "number 1.2", "number .3", "number 1e3", "ident x"]);
  });

  it("leave a dot with no digit after it as punctuation", () => {
    expect(lex("t.c a .b")).toEqual(["ident t", "punc .", "ident c", "ident a", "punc .", "ident b"]);
  });
});

describe("binary literals", () => {
  it("read `0x` and any hex digits, none included", () => {
    // oracle: binary: `0x` alone and odd digit counts
    // oracle: literals: an odd hex digit count pads a leading 0
    expect(lex("0x 0x1 0x1F 0xabc")).toEqual(["binary ", "binary 1", "binary 1F", "binary abc"]);
    // oracle: binary: an uppercase X
    expect(lex("0X1F")).toEqual(["binary 1F"]);
  });

  it("end at the first non-hex character", () => {
    // oracle: binary: `0xZZ` is `0x` with the alias ZZ
    // oracle: binary: `0x1g` is `0x1` with the alias g
    expect(lex("0xZZ 0x1g 0x1N'a'")).toEqual(["binary ", "ident ZZ", "binary 1", "ident g", "binary 1", "nstring a"]);
  });
});

describe("money", () => {
  it("reads a currency symbol, spaces, a sign and digits", () => {
    // oracle: money: a space between the symbol and the digits
    // oracle: literals: money with a sign after the symbol
    // oracle: literals: money with a blank before its sign
    // oracle: literals: money with a plus sign
    expect(lex("$1.50 $ 5 $-5 $ -5 $+5 $.5 $5.")).toEqual([
      "money $1.50",
      "money $5",
      "money $-5",
      "money $-5",
      "money $+5",
      "money $.5",
      "money $5.",
    ]);
    // oracle: money: only spaces between the symbol and the digits
    expect(lex("$  5 $\t5 $\u00a05")).toEqual(["money $5", "money $", "number 5", "money $", "number 5"]);
  });

  it("reads a symbol alone as money 0", () => {
    // oracle: money: `$` alone is money 0
    expect(lex("$ £ $ x $-x")).toEqual(["money $", "money £", "money $", "ident x", "money $", "op -", "ident x"]);
  });

  it("doesn't read a line break or an exponent", () => {
    // oracle: money: a line break ends it
    // oracle: money: no exponent (`$1e3` is `$1` with the alias e3)
    expect(lex("$\n5 $1e3")).toEqual(["money $", "number 5", "money $1", "ident e3"]);
  });

  it("takes the 34 currency code points SQL Server accepts", () => {
    // oracle: money: the 34 currency symbols
    expect(CURRENCY_SYMBOLS.size).toBe(34);
    for (const symbol of CURRENCY_SYMBOLS) expect(lex(`${symbol}1`)).toEqual([`money ${symbol}1`]);
    expect(lex("¢2 ₱3")).toEqual(["money ¢2", "money ₱3"]);
    // oracle: money: U+20B9 isn't a currency symbol
    // oracle: money: U+20BD isn't a currency symbol
    // oracle: money: U+20BF isn't a currency symbol
    // oracle: money: U+20B2 isn't a currency symbol
    croaks("₹1", "Unexpected character");
    croaks("₽1", "Unexpected character");
    croaks("₿1", "Unexpected character");
    croaks("\u20b2", "Unexpected character");
  });
});

describe("$ words", () => {
  it("read `$` and a letter as a `$word`", () => {
    // oracle: $ words: $IDENTITY and $ROWGUID
    // oracle: $ words: $action
    // oracle: $ words: $PARTITION
    // oracle: check: an unknown $ word is error 126
    expect(lex("$action $IDENTITY $ROWGUID $PARTITION.pf(1) $foo $a$b $_x")).toEqual([
      "dollar $action",
      "dollar $IDENTITY",
      "dollar $ROWGUID",
      "dollar $PARTITION",
      "punc .",
      "ident pf",
      "punc (",
      "number 1",
      "punc )",
      "dollar $foo",
      "dollar $a$b",
      "dollar $_x",
    ]);
    // oracle: check: `$` then a letter number or U+FF3F starts a $ word (error 126 when unknown)
    expect(lex("$\u2160x $\uff3fx $ \u2160")).toEqual([
      "dollar $\u2160x",
      "dollar $\uff3fx",
      "money $",
      "ident \u2160",
    ]);
    expect([...DOLLAR_WORDS]).toEqual(["$action", "$identity", "$rowguid", "$partition"]);
  });

  it("leave other currency symbols to money", () => {
    expect(lex("£abc")).toEqual(["money £", "ident abc"]);
  });
});

describe("comments", () => {
  it("read `--` to the end of the line, without the line break", () => {
    expect(lex("a -- x\nb")).toEqual(["ident a", "comment  x", "ident b"]);
    expect(tokens("a -- x\r\nb").map(span)).toEqual(["1:0-1:1", "1:2-1:6", "2:0-2:1"]);
    // oracle: comments: a lone CR ends a `--` comment
    // oracle: comments: only LF and CR end a `--` comment
    expect(lex("a -- x\rb")).toEqual(["ident a", "comment  x", "ident b"]);
  });

  it("nest `/* … */`", () => {
    // oracle: comments: block comments nest
    expect(lex("a /* x /* y */ z */ b")).toEqual(["ident a", "comment  x /* y */ z ", "ident b"]);
    expect(lex("a/b")).toEqual(["ident a", "op /", "ident b"]);
  });

  it("croak on an unterminated block comment, from its opener to the end", () => {
    croaks("a /* x /* y */", "Missing end comment mark '*/'");
    const error = errorOf("a /* x");
    expect([error.start?.col, error.end?.col]).toEqual([2, 6]);
  });
});

describe("operators and punctuation", () => {
  it("read SQL Server's operators", () => {
    // oracle: operators: `<<` and `>>`
    expect(lex("a!<b !> != <> <= >= << >> += -= *= /= %= &= ^= |= :: = < > + - * / % & | ^ ~").slice(1)).toEqual(
      [
        "!<",
        "ident b",
        "!>",
        "!=",
        "<>",
        "<=",
        ">=",
        "<<",
        ">>",
        "+=",
        "-=",
        "*=",
        "/=",
        "%=",
        "&=",
        "^=",
        "|=",
        "::",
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
        "^",
        "~",
      ].map((op) => (op.startsWith("ident") ? op : `op ${op}`)),
    );
  });

  it("read `||` as two `|` and `geography::Point` with `::`", () => {
    // oracle: operators: no `||`
    // The grammar reports it.
    expect(lex("a || b")).toEqual(["ident a", "op |", "op |", "ident b"]);
    expect(lex("geography::Point")).toEqual(["ident geography", "op ::", "ident Point"]);
  });

  it("don't read `?`", () => {
    croaks("?", 'Unexpected character "?"');
  });

  it("read a lone `!`, which the grammar joins to a following `=`, `<` or `>`", () => {
    // oracle: operators: `! =` with a blank between is a comparison
    expect(lex("1 ! = 2")).toEqual(["number 1", "op !", "op =", "number 2"]);
    expect(lex("!/**/<")).toEqual(["op !", "comment ", "op <"]);
    expect(lex("!a")).toEqual(["op !", "ident a"]);
  });

  it("read punctuation", () => {
    expect(lex("( ) , ; . : { }")).toEqual(["(", ")", ",", ";", ".", ":", "{", "}"].map((p) => `punc ${p}`));
  });
});

describe("the parse lexer", () => {
  it("folds bare names and `$word`s, keeping them as written through rawName", () => {
    const [table, dollar, variable, quoted] = parse("MyTable $IDENTITY @Var [Quoted]");
    expect([table!.value, dollar!.value, variable!.value, quoted!.value]).toEqual([
      "mytable",
      "$identity",
      "@Var",
      "Quoted",
    ]);
    expect([rawName(table!), rawName(dollar!), rawName(variable!)]).toEqual(["MyTable", "$IDENTITY", "@Var"]);
  });

  it("folds ASCII letters only", () => {
    expect(parse("ÉCOLE")[0]!.value).toBe("École");
  });

  it("drops comments and reports them to collectComments", () => {
    const { result, comments, semicolons } = collectComments(() => parse("a /* c */ b -- d\n;").map((t) => t.value));
    expect(result).toEqual(["a", "b", ";"]);
    expect(comments).toHaveLength(2);
    expect(semicolons).toHaveLength(1);
  });

  it("reads GO as a name", () => {
    expect(parse("select 1\nGO\n").map((t) => `${t.type} ${t.value}`)).toEqual([
      "ident select",
      "number 1",
      "ident go",
    ]);
  });
});

describe("the script lexers: GO lines", () => {
  it("read GO alone on its line, in any case, indented, with a count", () => {
    // oracle: go: any case
    // oracle: go: blanks around it
    expect(script("select 1\nGO\nselect 2\n  go  \n\tGo 3\ngO")).toEqual([
      "ident select",
      "number 1",
      "go GO",
      "ident select",
      "number 2",
      "go go",
      "go Go 3",
      "go gO",
    ]);
  });

  it("read a trailing `--` comment as a comment token", () => {
    expect(script("GO -- c\nGO 2 -- d")).toEqual(["go GO", "comment  c", "go GO 2", "comment  d"]);
    // oracle: go: a comment touching GO
    expect(script("GO--c")).toEqual(["go GO", "comment c"]);
  });

  it("read GO after a comment line, after a GO line and across CRLF", () => {
    expect(script("-- c\nGO\nGO\r\nGO 2\r\nGO")).toEqual(["comment  c", "go GO", "go GO", "go GO 2", "go GO"]);
  });

  it("leave GO as SQL when something precedes it on its line or follows it", () => {
    // oracle: go: GO after a statement on its line is an alias
    // oracle: go: not after a comment's end on its line
    // oracle: go: GO; is SQL
    expect(script("SELECT 1 GO")).toEqual(["ident SELECT", "number 1", "ident GO"]);
    expect(script("/* a\n*/ GO")).toEqual(["comment  a\n", "ident GO"]);
    expect(script("/* a */ GO")).toEqual(["comment  a ", "ident GO"]);
    // T9: `GO:` is a label token (it was `ident GO`, `punc :`).
    expect(script("GO;\nGO:")).toEqual(["ident GO", "punc ;", "label GO:"]);
    // oracle: go: a block comment after GO is refused
    // oracle: go: GO(2) is refused
    // The script splitter reports both (script.test.ts).
    expect(script("GO /* x */")).toEqual(["ident GO", "comment  x "]);
    expect(script("GO(2)")).toEqual(["ident GO", "punc (", "number 2", "punc )"]);
  });

  it("leave GO as SQL when it runs into a name or its count does", () => {
    // oracle: go: GO2 is SQL
    expect(script("GOTO x\nGOx\nGO2\nGO 2x")).toEqual([
      "ident GOTO",
      "ident x",
      "ident GOx",
      "ident GO2",
      "ident GO",
      "number 2",
      "ident x",
    ]);
  });

  it("leave GO inside a string, a quoted name or a comment", () => {
    // oracle: go: not inside a string
    // oracle: go: not inside a bracketed name
    // oracle: go: not inside a quoted name
    // oracle: go: not inside a block comment
    expect(script("select 'a\nGO\nb'")).toEqual(["ident select", "string a\nGO\nb"]);
    expect(script("select [a\nGO\nb]")).toEqual(["ident select", "qident a\nGO\nb"]);
    expect(script('select "a\nGO\nb"')).toEqual(["ident select", "qident a\nGO\nb"]);
    expect(script("/*\nGO\n*/")).toEqual(["comment \nGO\n"]);
    // The lexer nests; sqlcmd's non-nesting GO scan is the script splitter's (script.ts,
    // script.test.ts).
    expect(script("/* /* */\nGO\n*/")).toEqual(["comment  /* */\nGO\n"]);
  });

  it("span the GO and its count, not the blanks or comment after", () => {
    const [go] = all(createSqlserverLexer(ON).scriptLexer.tokenize(createInputStream("  GO 3  -- c")));
    expect(span(go!)).toBe("1:2-1:6");
  });

  it("drop comments and keep GO lines through the parse pipeline", () => {
    const parsed = all(
      parseTokens(createSqlserverLexer(OFF).scriptLexer.tokenize(createInputStream("A -- x\nGO 2\nb"))),
    );
    expect(parsed.map((t) => `${t.type} ${t.value}`)).toEqual(["ident a", "go GO 2", "ident b"]);
  });
});

describe("modes", () => {
  it("map QUOTED_IDENTIFIER_OFF to the lexer flag, ON by default", () => {
    expect(lexFlags([])).toEqual({ quotedIdentifier: true });
    expect(lexFlags(["QUOTED_IDENTIFIER_OFF"])).toEqual({ quotedIdentifier: false });
    expect([...MODE_NAMES]).toEqual(["QUOTED_IDENTIFIER_OFF"]);
  });

  it("throw on an unknown name", () => {
    expect(() => parsingModes(["ANSI_QUOTES"])).toThrow("Unknown SQL Server mode: ANSI_QUOTES");
  });

  it("give a canonical key", () => {
    expect(modeKey([])).toBe("");
    expect(modeKey(["QUOTED_IDENTIFIER_OFF", "QUOTED_IDENTIFIER_OFF"])).toBe("QUOTED_IDENTIFIER_OFF");
  });

  it("build each lexer set once", () => {
    expect(createSqlserverLexer({ quotedIdentifier: true })).toBe(createSqlserverLexer(ON));
    expect(createSqlserverLexer(OFF)).not.toBe(createSqlserverLexer(ON));
  });
});

describe("reserved words", () => {
  it("are the docs' 185 minus the six the servers take as names", () => {
    // The probe's answer, identical on 2019 and 2022 (acceptance.test.ts holds the list to server-lists.golden.json).
    expect(RESERVED.size).toBe(179);
    for (const word of ["DISK", "DUMP", "LOAD", "PRECISION", "SECURITYAUDIT", "WITHIN"]) {
      expect(RESERVED.has(word)).toBe(false);
    }
    for (const word of ["SELECT", "OFFSETS", "TRY_CONVERT", "SEMANTICSIMILARITYDETAILSTABLE", "WRITETEXT"]) {
      expect(RESERVED.has(word)).toBe(true);
    }
    expect([...RESERVED].every((word) => /^[A-Z_]+$/.test(word))).toBe(true);
  });
});

describe("labels (T9)", () => {
  it("read a bare name touching a single colon as one label token, in both settings and the script lexers", () => {
    // oracle: labels: a bare name touching its colon
    for (const flags of [ON, OFF])
      expect(lex("lbl: PRINT 1", flags)).toEqual(["label lbl:", "ident PRINT", "number 1"]);
    expect(script("lbl:\nGO")).toEqual(["label lbl:", "go GO"]);
    // oracle: labels: a temp-table-shaped name
    expect(lex("#t:")).toEqual(["label #t:"]);
    expect(lex("a1$#@:")).toEqual(["label a1$#@:"]);
  });

  it("leave a colon alone after `::`, a quoted name, a blank or a variable", () => {
    // oracle: labels: `::` is no label
    expect(lex("lbl::x")).toEqual(["ident lbl", "op ::", "ident x"]);
    // oracle: labels: a bracketed name is no label
    expect(lex("[lbl]:")).toEqual(["qident lbl", "punc :"]);
    // oracle: labels: a blank before the colon
    expect(lex("lbl :")).toEqual(["ident lbl", "punc :"]);
    // oracle: labels: a variable is no label
    expect(lex("@v:")).toEqual(["variable @v", "punc :"]);
    // oracle: labels: a dotted name's last part touching a colon
    expect(lex("a.b:1")).toEqual(["ident a", "punc .", "label b:", "number 1"]);
  });

  it("fold a label's letters for the grammar, keeping the spelling for rawName", () => {
    const [token] = parse("LBL:");
    expect(token!.type).toBe("label");
    expect(token!.value).toBe("lbl:");
    expect(labelName(token!)).toBe("lbl");
    expect(labelName(token!, true)).toBe("LBL");
  });
});
