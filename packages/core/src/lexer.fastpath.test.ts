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
import { asciiTable } from "./lexer";

type Kit = Pick<typeof ours, "defineLexer" | "readers">;

// A lexer that uses everything the fast paths touch: keywords (one word and
// several, case-insensitive), punctuation of one and several characters and an
// astral one, string, RegExp and function classes, built-in and custom readers
// (string, RegExp and function starts), and a mode with its own whitespace.
const makeLexer = ({ defineLexer, readers }: Kit) =>
  defineLexer({
    keywords: { type: "kw", words: ["select", "from", ["not", "null"], ["order", "by"]], caseInsensitive: true },
    identifier: { type: "id", start: /[\p{L}_]/u, part: /[\p{L}\p{M}_0-9]/u },
    punctuation: { type: "punc", tokens: ["(", ")", ",", ";", ".", "::", ":", "<", "<=", "\u{1F600}", "\n"] },
    whitespace: " \t\r",
    readers: [
      readers.number("num", { signs: ["-"], exponent: true }),
      readers.string("str", { quote: "'" }),
      readers.lineComment("comment", "--"),
      readers.blockComment("comment", "/*", "*/", { nested: true }),
      readers.custom("var", { startsWith: "$", read: (s) => s.next() + s.next() }),
      readers.custom("at", { startsWith: /@/, read: (s) => s.next() }),
      readers.custom("hash", { startsWith: (c) => c === "#", read: (s) => s.next() }),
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

// Characters the lexer above treats differently, plus ones that only a
// predicate or a case fold can tell apart (the Kelvin sign lowercases to `k`).
const ALPHABET = [
  ..."abcSELECTfromNOTnullOrderBy_09 \t\r\n()[],;.:<=+-*/!|&'$@#{}%^~\\\"`?",
  "é",
  "\u0301",
  "\u212A",
  "ß",
  "\u{1F600}",
  "\u{1D400}",
  "\u00A0",
];
const text = fc.array(fc.constantFrom(...ALPHABET), { maxLength: 60 }).map((cs) => cs.join(""));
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

  for (const method of ["next", "peek", "eof", "position", "snapshot", "reload"] as const) {
    it(`for a stream whose \`${method}\` was replaced in place`, () => {
      let calls = 0;
      const replaced = (t: string) => {
        const s = ours.createInputStream(t);
        const original = s[method] as (...args: unknown[]) => unknown;
        (s as unknown as Record<string, unknown>)[method] = (...args: unknown[]) => {
          calls++;
          return original(...args);
        };
        return s;
      };
      const side = { lexer: oursSide.lexer, createInputStream: replaced };
      expect(lexDifference(sample, side, referenceSide)).toBeUndefined();
      expect(calls).toBeGreaterThan(0);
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

describe("the primitives database.io imports, as 0.3.1 has them", () => {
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
