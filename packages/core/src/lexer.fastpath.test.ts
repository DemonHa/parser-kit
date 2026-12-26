// The lexer's fast paths (A1) against the lexer as published in 0.3.1: the
// string stream's scan, the ASCII class tables, single-character punctuation
// and readers' first-character tables must not change a token, a position or
// an error. The grammars run the same comparison over their corpora
// (packages/sql, packages/dbml and examples/js-lite, `lexer-reference.test.ts`).

import { createRequire } from "node:module";
import * as reference from "@parser-kit/core-0.3.1";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type LexSide, lexDifference } from "../test-support/lexer-compare";
import * as ours from "./index";
import { asciiTable, readerStart, singlePunctuation } from "./lexer";

type Kit = Pick<typeof ours, "defineLexer" | "readers">;

// A lexer that uses everything the fast paths touch: keywords (one word and
// several, case-insensitive), punctuation of one and several characters and an
// astral one, string, RegExp and function classes, built-in and custom readers
// (string, RegExp and function starts), and a mode with its own whitespace.
const makeLexer = ({ defineLexer, readers }: Kit) =>
  defineLexer({
    keywords: { type: "kw", words: ["select", "from", ["not", "null"], ["order", "by"]], caseInsensitive: true },
    identifier: { type: "id", start: /[\p{L}_]/u, part: /[\p{L}\p{M}_0-9]/u },
    punctuation: { type: "punc", tokens: ["(", ")", "{", ",", ";", ".", "::", ":", "<", "<=", "\u{1F600}", "\n"] },
    whitespace: " \t\r",
    readers: [
      readers.number("num", { signs: ["-"], exponent: true }),
      readers.string("str", { quote: "'" }),
      readers.lineComment("comment", "--"),
      readers.blockComment("comment", "/*", "*/", { nested: true }),
      readers.custom("var", { startsWith: "$", read: (s) => s.next() + s.next() }),
      readers.custom("at", { startsWith: /@/, read: (s) => s.next() }),
      readers.custom("hash", { startsWith: (c) => c === "#", read: (s) => s.next() }),
      // Starts that accept non-ASCII characters: the reader tables only answer for ASCII.
      readers.custom("kelvin", { startsWith: /[k]/iu, read: (s) => s.next() }),
      readers.custom("e-acute", { startsWith: "é", read: (s) => s.next() }),
      readers.operator("op", { chars: "+*/=!|&" }),
    ],
    modes: {
      inner: {
        identifier: { type: "id", start: (c) => /[a-z]/.test(c), part: "abcdefghijklmnopqrstuvwxyz" },
        punctuation: { type: "punc", tokens: ["}", ","] },
        whitespace: " \t\r\n",
      },
    },
    transitions: [
      { on: { type: "punc", value: "{" }, action: "push", mode: "inner" },
      { on: { type: "punc", value: "}" }, action: "pop" },
    ],
  });

const oursSide: LexSide = { lexer: makeLexer(ours), createInputStream: ours.createInputStream };
const referenceSide: LexSide = {
  lexer: makeLexer(reference as unknown as Kit),
  createInputStream: reference.createInputStream,
};

// Text built from what the lexer above reads: keywords in any case and split
// across whitespace, names with non-ASCII letters and marks (the Kelvin sign
// lowercases to `k`), numbers, strings, comments, every punctuation and
// operator, the readers' starts, `{ … }` for the inner mode, all the line
// ends, and now and then a character nothing starts with.
const PIECES = [
  ..."select SELECT Select from FROM not NULL order BY".split(" "),
  "not \t null",
  "NOT\r\nNULL",
  "order\tby",
  "a",
  "b_1",
  "café",
  // Names that start with a non-ASCII letter: the identifier-start table only answers for ASCII.
  "ñame",
  "用户",
  "e\u0301",
  "\u212Aelvin",
  "12",
  "-3.5e2",
  "'it''s'",
  "-- note",
  "/* a /* b */ */",
  "$v",
  "@",
  "#",
  "+=",
  "!|&",
  "{ab, cd}",
  "{x\n}",
  ..."(){,;.:<",
  "::",
  "<=",
];
const SPACE = [" ", "", "\t", "\n", "\r\n", "\r", "  "];
// An astral punctuation token or letter is read one UTF-16 unit at a time, so
// it never matches and stops the text, the same on both sides: kept rare.
const RARE = ["\u{1F600}", "x\u{1D400}", "%", "^", "~", "\\", '"', "`", "?", "[", "\u00A0", "\u0301"];
const text = fc
  .array(
    fc.tuple(
      fc.oneof(
        { weight: 100, arbitrary: fc.constantFrom(...PIECES) },
        { weight: 1, arbitrary: fc.constantFrom(...RARE) },
      ),
      fc.constantFrom(...SPACE),
    ),
    { maxLength: 25 },
  )
  .map((parts) => parts.map(([piece, space]) => piece + space).join(""));
const RUNS = { seed: 20261225, numRuns: 1500 };

describe("the lexer as 0.3.1 lexes", () => {
  it("is compared with the published 0.3.1, not with itself", () => {
    expect(reference.defineLexer).not.toBe(ours.defineLexer);
    expect(reference.createInputStream).not.toBe(ours.createInputStream);
    const resolved = createRequire(import.meta.url).resolve("@parser-kit/core-0.3.1");
    expect(resolved).toContain("/.pnpm/@parser-kit+core@0.3.1/");
  });

  it("produces the same tokens, positions and errors on random text", () => {
    fc.assert(
      fc.property(text, (t) => {
        expect(lexDifference(t, oursSide, referenceSide)).toBeUndefined();
      }),
      RUNS,
    );
  });

  it("does the same through a stream that only has the interface (the general path)", () => {
    const plain = (t: string) => ({ ...ours.createInputStream(t) });
    const general: LexSide = { lexer: oursSide.lexer, createInputStream: plain };
    fc.assert(
      fc.property(text, (t) => {
        expect(lexDifference(t, general, referenceSide)).toBeUndefined();
      }),
      { ...RUNS, numRuns: 300 },
    );
  });
});

describe("the fast paths step aside", () => {
  const sample = "select a, -- c\n b::int FROM t {x, y} ";

  it("for a copy of a stream with its own methods", () => {
    let calls = 0;
    const copy = (t: string) => {
      const s = ours.createInputStream(t);
      return {
        ...s,
        next: () => {
          calls++;
          return s.next();
        },
      };
    };
    expect(lexDifference(sample, { lexer: oursSide.lexer, createInputStream: copy }, referenceSide)).toBeUndefined();
    expect(calls).toBeGreaterThan(sample.length / 2);
  });

  // The scan stands in for a loop of eof()/peek()/next(). Each replacement
  // changes what the stream says, and both lexers read the same replaced
  // stream, so a fast path that skipped the replacement would lex differently.
  const REPLACEMENTS = {
    // `,` read as `;`: the punctuation must come from next(), as the trie walk takes it.
    next: (f: () => string) => () => {
      const c = f();
      return c === "a" ? "b" : c === "," ? ";" : c;
    },
    // `,` can't continue a name, so the general path stops where a scan that
    // bypassed peek() wouldn't; and where peek() says `,` but next() reads `a`,
    // the trie walk (which reads next()) finds no token, so the punctuation
    // shortcut must not trust peek() on such a stream.
    peek: (f: () => string) => () => {
      const c = f();
      return c === "a" ? "," : c;
    },
    // Ends the input in the middle of a name.
    eof: (f: () => boolean, s: { peek(): string }) => () => f() || s.peek() === "b",
    // Not bypassed by the scan, but still the stream's to answer.
    position: (f: () => { row: number; col: number }) => () => ({ ...f(), col: f().col + 100 }),
  } as const;
  for (const [method, replace] of Object.entries(REPLACEMENTS)) {
    it(`for a stream whose \`${method}\` was replaced in place`, () => {
      const replaced =
        (create: (t: string) => unknown) =>
        (t: string): unknown => {
          const s = create(t) as Record<string, (...args: unknown[]) => unknown> & { peek(): string };
          s[method] = (replace as (f: unknown, s: unknown) => (...args: unknown[]) => unknown)(s[method]!, s);
          return s;
        };
      for (const t of ["a ab, cab", "select a -- c\n b", "a{aa}, b", "not null a"]) {
        const ourSide = { lexer: oursSide.lexer, createInputStream: replaced(ours.createInputStream) };
        const theirSide = { lexer: referenceSide.lexer, createInputStream: replaced(reference.createInputStream) };
        expect(lexDifference(t, ourSide, theirSide), `${method}: ${t}`).toBeUndefined();
      }
    });
  }

  it("for a reader whose startsWith was replaced after the lexer was defined", () => {
    const dollar = ours.readers.custom("var", { startsWith: "$", read: (s) => s.next() });
    const lexer = ours.defineLexer({ readers: [dollar], punctuation: { type: "p", tokens: ["%"] } });
    dollar.startsWith = (c) => c === "%" || c === "$";
    const tokens = [
      ...(function* () {
        const s = lexer.tokenize(ours.createInputStream("%$"));
        for (let t = s.next(); t; t = s.next()) yield t.type;
      })(),
    ];
    expect(tokens).toEqual(["var", "var"]);
  });
});

describe("asciiTable", () => {
  const classes: [string, ours.CharClass][] = [
    ["a string", "abc \t"],
    ["a RegExp", /[\p{L}_]/u],
    ["a case-insensitive RegExp", /[k]/i],
  ];
  for (const [name, charClass] of classes) {
    it(`answers every ASCII code as ${name}'s predicate does`, () => {
      const table = asciiTable(charClass)!;
      const test = ours.charClassToPredicate(charClass);
      for (let code = 0; code < 128; code++) expect(table[code], `${code}`).toBe(+test(String.fromCharCode(code)));
    });
  }

  it("makes no table for a function, a stateful RegExp or nothing", () => {
    expect(asciiTable((c) => c === "a")).toBeNull();
    expect(asciiTable(/a/g)).toBeNull();
    expect(asciiTable(/a/y)).toBeNull();
    expect(asciiTable(undefined)).toBeNull();
  });
});

describe("the define-time tables", () => {
  it("registers start classes that accept every character the reader's startsWith accepts", () => {
    const made = [
      ours.readers.lineComment("c", "--"),
      ours.readers.lineComment("c", "#"),
      ours.readers.blockComment("c", "/*", "*/"),
      ours.readers.blockComment("c", "(*", "*)"),
      ours.readers.operator("op"),
      ours.readers.operator("op", { chars: "+-" }),
      ours.readers.custom("v", { startsWith: "$:", read: () => null }),
      ours.readers.custom("v", { startsWith: /[@\u212A]/i, read: () => null }),
    ];
    const chars = [...Array.from({ length: 128 }, (_, i) => String.fromCharCode(i)), "é", "\u212A", "\u{1F600}", ""];
    const stream = ours.createInputStream("");
    const ctx = { lastToken: null, lastMode: "default", mode: "default" };
    for (const reader of made) {
      const [startsWith, start] = readerStart(reader)!;
      expect(startsWith).toBe(reader.startsWith);
      const inClass = ours.charClassToPredicate(start);
      for (const c of chars) if (reader.startsWith(c, stream, ctx)) expect(inClass(c), JSON.stringify(c)).toBe(true);
    }
  });

  it("registers nothing for readers whose start depends on more than the character", () => {
    expect(readerStart(ours.readers.number("n", { leadingDot: true }))).toBeUndefined();
    expect(readerStart(ours.readers.string("s", { quote: "'" }))).toBeUndefined();
  });

  it("emits a punctuation token without the trie only when it is one UTF-16 unit and starts no longer one", () => {
    expect([...singlePunctuation(["(", "<", "<=", ":", "::", "\u{1F600}", "a", "ab", "\n"])].sort()).toEqual(
      ["(", "\n"].sort(),
    );
  });
});

describe("createInputStream and the trie helpers, as 0.3.1 has them", () => {
  const op = fc.constantFrom("next", "peek", "eof", "position", "snapshot", "reload");
  it("createInputStream answers any sequence of calls the same", () => {
    fc.assert(
      fc.property(text, fc.array(op, { maxLength: 80 }), (t, ops) => {
        const a = ours.createInputStream(t);
        const b = reference.createInputStream(t);
        for (const name of ops) expect(a[name](), name).toEqual(b[name]());
      }),
      RUNS,
    );
  });

  it("the trie helpers find the same tokens", () => {
    const word = fc.array(fc.constantFrom(..."ab<=:"), { minLength: 1, maxLength: 3 }).map((c) => c.join(""));
    fc.assert(
      fc.property(fc.array(word, { maxLength: 6 }), text, (words, t) => {
        const run = (kit: typeof ours | typeof reference) => {
          const s = kit.createInputStream(t);
          const tree = kit.createTree(words);
          return [kit.extractTokenByTree(tree, s.snapshot, s.reload, s.next, () => {}), s.position()];
        };
        expect(run(ours)).toEqual(run(reference));
      }),
      RUNS,
    );
  });
});
