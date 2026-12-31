import { createInputStream, ParseError } from "@parser-kit/core";
import { describe, expect, it } from "vitest";
import { type PrismaTokenType, prismaLexer } from "../src/index";

type Lexed = [PrismaTokenType, string];

/** Every token of `text` as `[type, value]`. */
const lex = (text: string): Lexed[] => {
  const stream = prismaLexer.tokenize(createInputStream(text));
  const out: Lexed[] = [];
  for (let token = stream.next(); token !== null; token = stream.next()) out.push([token.type, token.value]);
  return out;
};

/** The tokens of `text` with their spans as `[row, col, row, col]`. */
const spans = (text: string) => {
  const stream = prismaLexer.tokenize(createInputStream(text));
  const out: [string, number, number, number, number][] = [];
  for (let token = stream.next(); token !== null; token = stream.next()) {
    const { start, end } = token.position;
    out.push([token.value, start.row, start.col, end.row, end.col]);
  }
  return out;
};

/** The first lexer error for `text`: message, start and end. */
const lexError = (text: string) => {
  try {
    lex(text);
  } catch (error) {
    expect(error).toBeInstanceOf(ParseError);
    const { msg, start, end } = error as ParseError;
    return { msg, start: [start.row, start.col], end: [end.row, end.col] };
  }
  throw new Error(`expected ${JSON.stringify(text)} to fail`);
};

describe("words and numbers", () => {
  // The engine's identifier rule, not its naming rules: `resolve()` rejects the names the engine's
  // validator rejects.
  it.each([
    ["my-field", [["ident", "my-field"]]],
    ["1abc", [["ident", "1abc"]]],
    ["a-1", [["ident", "a-1"]]],
    ["-1", [["number", "-1"]]],
    ["1.5", [["number", "1.5"]]],
  ] as const)("reads %s as the engine does", (text, tokens) => {
    expect(lex(text)).toEqual(tokens);
  });

  it("reads digits alone as a number, with a fraction when a digit follows the dot", () => {
    expect(lex("123")).toEqual([["number", "123"]]);
    expect(lex("007")).toEqual([["number", "007"]]);
    expect(lex("-1.25")).toEqual([["number", "-1.25"]]);
    expect(lex("1.")).toEqual([
      ["number", "1"],
      ["punc", "."],
    ]);
    expect(lex("1.5.6")).toEqual([
      ["number", "1.5"],
      ["punc", "."],
      ["number", "6"],
    ]);
  });

  it("reads any other word as an identifier, a digit-led one included", () => {
    expect(lex("123abc 1e3 1-2 a_b-c")).toEqual([
      ["ident", "123abc"],
      ["ident", "1e3"],
      ["ident", "1-2"],
      ["ident", "a_b-c"],
    ]);
  });

  it("reads Unicode letters, astral ones included", () => {
    expect(lex("ключ naïve 𝒜b")).toEqual([
      ["ident", "ключ"],
      ["ident", "naïve"],
      ["ident", "𝒜b"],
    ]);
  });

  // The word reader answers ASCII from tables and the rest through the Unicode classes: a word that
  // switches between the two, mid-word or at its start, is still one token.
  it("reads a word that mixes ASCII and other letters as one token", () => {
    expect(lex("a𝒜b ünï-1 1ä éa_9")).toEqual([
      ["ident", "a𝒜b"],
      ["ident", "ünï-1"],
      ["ident", "1ä"],
      ["ident", "éa_9"],
    ]);
  });

  it("ends a word at a character outside its classes, ASCII or not, astral or not", () => {
    // The lexer names the one UTF-16 unit it stopped at: an astral character's high surrogate.
    expect(lexError("a😀").msg).toBe('Unexpected character "\ud83d"');
    expect(lexError("ab\u0301").msg).toBe('Unexpected character "\u0301"');
    expect(lexError("€a").msg).toBe('Unexpected character "€"');
    expect(lexError("a$").msg).toBe('Unexpected character "$"');
  });

  it("starts no word with `_`, a combining mark or a digit other than ASCII", () => {
    expect(lexError("_a").msg).toBe('Unexpected character "_"');
    expect(lexError("\u0301a").msg).toBe('Unexpected character "\u0301"');
    // An Arabic digit ends the word; it starts none.
    expect(lexError("a\u0661").msg).toBe('Unexpected character "\u0661"');
  });

  it("takes a sign only directly before a digit, and no plus", () => {
    expect(lexError("- 1")).toEqual({ msg: 'Unexpected character "-"', start: [1, 0], end: [1, 1] });
    expect(lexError("+1").msg).toBe('Unexpected character "+"');
    expect(lex("-1abc")).toEqual([
      ["number", "-1"],
      ["ident", "abc"],
    ]);
  });
});

describe("strings", () => {
  // The reader builds a long value in chunks of 4,096 units: an escape decoded into a chunk's last
  // unit, and a surrogate pair split across the next edge, still come out in place.
  it("decodes a long string whole, escapes and astral letters at its chunks' edges", () => {
    const body = `${"a".repeat(4_095)}\\n${"b".repeat(4_095)}𝒜${"c".repeat(5_000)}`;
    const value = `${"a".repeat(4_095)}\n${"b".repeat(4_095)}𝒜${"c".repeat(5_000)}`;
    // The pair's high surrogate is unit 8,191, the second chunk's last; its low one starts the third.
    expect(value.charCodeAt(8_191)).toBe(0xd835);
    expect(lex(`"${body}"`)).toEqual([["string", value]]);
  });

  it("decodes JSON's escapes", () => {
    expect(lex(String.raw`"a\"b\\c\/d\b\f\n\r\t"`)).toEqual([["string", 'a"b\\c/d\b\f\n\r\t']]);
  });

  it("decodes \\u escapes, a surrogate pair included", () => {
    expect(lex(String.raw`"\u00e9\ud83d\ude00"`)).toEqual([["string", "é😀"]]);
  });

  it("spans its quotes", () => {
    expect(spans('x = "ab"')).toEqual([
      ["x", 1, 0, 1, 1],
      ["=", 1, 2, 1, 3],
      ["ab", 1, 4, 1, 8],
    ]);
  });

  it("rejects an escape the engine doesn't decode, at the backslash", () => {
    expect(lexError(String.raw`"a\qb"`)).toEqual({
      msg: 'Unknown escape sequence "\\q": write a backslash as "\\\\"',
      start: [1, 2],
      end: [1, 4],
    });
    expect(lexError(String.raw`"\'"`).msg).toBe('Unknown escape sequence "\\\'": write a backslash as "\\\\"');
    expect(lexError(String.raw`"\0"`).msg).toBe('Unknown escape sequence "\\0": write a backslash as "\\\\"');
  });

  it("rejects a backslash before a line break, which the engine reads as an escape", () => {
    expect(lexError('"a\\\nb"').msg).toBe("Unknown escape sequence: a backslash before a line break");
  });

  it("rejects a bad \\u escape and an unpaired surrogate", () => {
    expect(lexError(String.raw`"\u00e"`).msg).toBe(
      'Invalid unicode escape sequence "\\u00e": expected four hexadecimal digits',
    );
    expect(lexError(String.raw`"\ud83d"`).msg).toBe(
      "Invalid unicode escape sequence: a UTF-16 surrogate escape must be followed by its pair",
    );
    expect(lexError(String.raw`"\ude00\ud83d"`).msg).toBe(
      "Invalid unicode escape sequence: a UTF-16 surrogate escape must be followed by its pair",
    );
  });

  it("reads the rest of its line after a bad escape", () => {
    const stream = prismaLexer.tokenize(createInputStream(String.raw`"\q" x`));
    expect(() => stream.next()).toThrow(ParseError);
    expect(stream.next()).toMatchObject({ type: "ident", value: "x" });
  });

  it("rejects a raw control character, a tab included", () => {
    expect(lexError('"a\tb"')).toEqual({
      msg: "Unescaped control character U+0009 in a string",
      start: [1, 2],
      end: [1, 3],
    });
    expect(lexError('"a\u0000b"').msg).toBe("Unescaped control character U+0000 in a string");
    // DEL isn't a control character to the engine.
    expect(lex('"a\u007fb"')).toEqual([["string", "a\u007fb"]]);
  });

  it("ends at the end of its line", () => {
    expect(lexError('"abc\nx')).toEqual({ msg: "Unterminated string", start: [1, 0], end: [1, 4] });
    expect(lexError('"abc\r\nx').msg).toBe("Unterminated string");
    expect(lexError('"abc').msg).toBe("Unterminated string");
  });
});

describe("comments", () => {
  it("reads long comments whole", () => {
    const text = "x".repeat(10_000);
    expect(lex(`// ${text}\n/// ${text}\n/* ${text}\n${text} */`)).toEqual([
      ["comment", ` ${text}`],
      ["punc", "\n"],
      ["docComment", ` ${text}`],
      ["punc", "\n"],
      ["blockComment", ` ${text}\n${text} `],
    ]);
  });

  it("reads `///` before `//`, and `////` as a doc comment", () => {
    expect(lex("/// doc\n// plain\n//// four")).toEqual([
      ["docComment", " doc"],
      ["punc", "\n"],
      ["comment", " plain"],
      ["punc", "\n"],
      ["docComment", "/ four"],
    ]);
  });

  it("reads a block comment across lines", () => {
    expect(spans("/* a\n b */ x")).toEqual([
      [" a\n b ", 1, 0, 2, 5],
      ["x", 2, 6, 2, 7],
    ]);
    expect(lex("/**/")).toEqual([["blockComment", ""]]);
  });

  it("rejects an unterminated block comment, taking only the rest of its line, as the engine does", () => {
    expect(lexError("/* a\nb")).toEqual({ msg: "Unterminated comment", start: [1, 0], end: [1, 4] });
    const stream = prismaLexer.tokenize(createInputStream("x /* a\nb"));
    expect(stream.next()).toMatchObject({ value: "x" });
    expect(() => stream.next()).toThrow("Unterminated comment");
    expect(stream.next()).toMatchObject({ type: "punc", value: "\n" });
    expect(stream.next()).toMatchObject({ type: "ident", value: "b" });
  });

  it("leaves a line end out of a line comment", () => {
    expect(spans("// a\r\nx")).toEqual([
      [" a", 1, 0, 1, 4],
      ["\n", 1, 4, 2, 0],
      ["x", 2, 0, 2, 1],
    ]);
  });

  it("rejects a lone `/`", () => {
    expect(lexError("a / b").msg).toBe('Unexpected character "/"');
  });
});

describe("punctuation, whitespace and line ends", () => {
  it("reads PSL's punctuation, `@@` as one token", () => {
    expect(lex("{}()[],:=?.@@@").map(([, value]) => value)).toEqual([
      "{",
      "}",
      "(",
      ")",
      "[",
      "]",
      ",",
      ":",
      "=",
      "?",
      ".",
      "@@",
      "@",
    ]);
  });

  it("reads `\\n`, `\\r\\n` and a lone `\\r` as line breaks, as the engine does", () => {
    expect(lex("a\nb\r\nc\rd")).toEqual([
      ["ident", "a"],
      ["punc", "\n"],
      ["ident", "b"],
      ["punc", "\n"],
      ["ident", "c"],
      ["punc", "\n"],
      ["ident", "d"],
    ]);
  });

  it("skips tabs and Unicode space separators", () => {
    expect(lex("a\tb\u00a0c\u3000d")).toEqual([
      ["ident", "a"],
      ["ident", "b"],
      ["ident", "c"],
      ["ident", "d"],
    ]);
  });

  it("rejects a form feed and a byte order mark, as the engine does", () => {
    expect(lexError("a\fb").msg).toBe('Unexpected character "\f"');
    expect(lexError("\ufeffa").msg).toBe('Unexpected character "\ufeff"');
  });

  it("rejects characters PSL has no use for", () => {
    for (const char of ["!", "#", "'", "`", ";", "*", "<", "$"])
      expect(lexError(`a ${char}`).msg).toBe(`Unexpected character "${char}"`);
  });
});

describe("prismaLexer", () => {
  it("labels its token types for error messages", () => {
    expect(prismaLexer.labels).toMatchObject({ string: "a string", number: "a number" });
  });
});
