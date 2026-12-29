// What the SQLite parse streams (src/sqlite/lexer.ts) hand the grammar besides
// a token's type and value: the name as written (`rawName`), the quote a
// quoted name had (`quoteOf`), the token read before it (`previousToken`), and
// its place in the text read (`offsetOf`, `sourceBetween`, `scriptScanOf`).
// The grammar relies on each; a refactor of how the stream keeps them must
// keep these answers.

import { createInputStream, type Lexer, type Token } from "@parser-kit/core";
import { describe, expect, it } from "vitest";
import {
  createSqliteLexer,
  offsetOf,
  previousToken,
  quoteOf,
  rawName,
  type SqliteTokenType,
  scriptScanOf,
  sourceBetween,
} from "../../src/sqlite/lexer";

type Tok = Token<SqliteTokenType>;

const all = (lexer: Lexer<SqliteTokenType>, text: string): Tok[] => {
  const stream = lexer.tokenize(createInputStream(text));
  const out: Tok[] = [];
  for (let token = stream.next(); token !== null; token = stream.next()) out.push(token);
  return out;
};

const lexers = createSqliteLexer();
const parseStreams = {
  parseLexer: lexers.parseLexer,
  recoveringParseLexer: lexers.recoveringParseLexer,
  scriptParseLexer: lexers.scriptParseLexer,
};

describe.each(Object.entries(parseStreams))("the %s stream", (_, lexer) => {
  it("folds names and gives them back as written", () => {
    const tokens = all(lexer, "SeLeCt MyCol FROM Café");
    expect(tokens.map((t) => t.value)).toEqual(["select", "mycol", "from", "café"]);
    expect(tokens.map(rawName)).toEqual(["SeLeCt", "MyCol", "FROM", "Café"]);
  });

  it("keeps each quoted name's quote, and none for other tokens", () => {
    const tokens = all(lexer, "select \"A\", `B`, [C], d, 'e'");
    expect(tokens.map((t) => [t.value, quoteOf(t) ?? null])).toEqual([
      ["select", null],
      ["A", '"'],
      [",", null],
      ["B", "`"],
      [",", null],
      ["C", "["],
      [",", null],
      ["d", null],
      [",", null],
      ["e", null],
    ]);
    // A quoted name is never folded.
    expect(rawName(tokens[1]!)).toBe("A");
  });

  it("links each token to the one read before it, comments skipped", () => {
    const tokens = all(lexer, "select /* c */ a -- d\n, b");
    expect(tokens.map((t) => previousToken(t))).toEqual([null, tokens[0], tokens[1], tokens[2]]);
  });

  it("hands out one object per token, whether peeked or read, and links it as read", () => {
    const stream = lexer.tokenize(createInputStream("select a, b from t"));
    const read: Tok[] = [];
    for (let peeked = stream.peek(); peeked !== null; peeked = stream.peek()) {
      expect(stream.peek()).toBe(peeked);
      const token = stream.next()!;
      expect(token).toBe(peeked);
      expect(previousToken(token)).toBe(read.length === 0 ? null : read[read.length - 1]);
      read.push(token);
    }
    expect(read.map((t) => t.value)).toEqual(["select", "a", ",", "b", "from", "t"]);
  });

  it("places tokens in the text read, across comments and line breaks", () => {
    const text = "select a, /* c */\n  [b c] -- d\n  from t";
    const tokens = all(lexer, text);
    const b = tokens.find((t) => t.value === "b c")!;
    const t = tokens[tokens.length - 1]!;
    expect(offsetOf(b, b.position.start)).toBe(text.indexOf("[b c]"));
    expect(offsetOf(t, t.position.end)).toBe(text.length);
    expect(sourceBetween(b, b)).toBe("[b c]");
    expect(sourceBetween(tokens[2]!, t)).toBe(", /* c */\n  [b c] -- d\n  from t");
  });
});

describe("scriptScanOf", () => {
  it("is the scan of the text for the recovering and script streams only", () => {
    const text = "select 1; select 2;";
    expect(scriptScanOf(all(lexers.parseLexer, text)[0]!)).toBeUndefined();
    for (const lexer of [lexers.recoveringParseLexer, lexers.scriptParseLexer]) {
      const tokens = all(lexer, text);
      const scan = scriptScanOf(tokens[0]!);
      expect(scan).toBeDefined();
      // One scan per stream, the same for every token it hands out.
      expect(scriptScanOf(tokens[tokens.length - 1]!)).toBe(scan);
    }
  });
});

describe("tokens the parse streams didn't make", () => {
  it("still answer quoteOf from the tool lexers, and nothing positional", () => {
    for (const lexer of [lexers.lexer, lexers.scriptLexer]) {
      const tokens = all(lexer, 'select "A", B');
      const quoted = tokens.find((t) => t.value === "A")!;
      expect(quoteOf(quoted)).toBe('"');
      // The tool lexers keep names as written.
      expect(rawName(tokens.find((t) => t.value === "B")!)).toBe("B");
      expect(previousToken(quoted)).toBeUndefined();
      expect(offsetOf(quoted, quoted.position.start)).toBeUndefined();
      expect(sourceBetween(quoted, quoted)).toBeUndefined();
      expect(scriptScanOf(quoted)).toBeUndefined();
    }
  });
});
