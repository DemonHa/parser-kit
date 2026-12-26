// The dialect-neutral grammar helpers in src/shared/grammar/, tested on their
// own with a toy lexer. The PostgreSQL grammar's tests cover them as PostgreSQL
// uses them; these pin what a second dialect will rely on.

import {
  bindTokens,
  custom,
  defineGrammar,
  defineLexer,
  makeRule,
  ParseError,
  type Rule,
  type Token,
} from "@parser-kit/core";
import { describe, expect, it } from "vitest";
import {
  cutTable,
  type DispatchMap,
  dispatch,
  dispatchFirst,
  fixedFirst,
  joinExpected,
  keyList,
  lookup,
  many,
  type PrattTable,
} from "../src/shared/grammar/helpers";

type Toy = "ident" | "qident" | "punc";
const lexer = defineLexer<Toy>({
  punctuation: { type: "punc", tokens: ["(", ")", ",", ";"], display: "punctuation" },
  identifier: { type: "ident", start: /[a-z_]/, part: /[a-z0-9_]/, display: "a word" },
  readers: [],
});
const { word, token } = bindTokens<Toy>();
const grammar = defineGrammar({ lexer, root: token("ident") });
const parse = <T>(rule: Rule<T, Toy>, text: string): T => grammar.parseValue(rule, text);

describe("many", () => {
  it("reads the rule while its first set matches, and none is fine", () => {
    const rule = custom<[number, string], Toy>(
      (ctx) => [ctx.parse(many(word("ident", "a"))).length, ctx.next()?.value ?? ""],
      { expected: "a", first: [{ type: "ident" }] },
    );
    expect(parse(rule, "a a a b")).toEqual([3, "b"]);
    expect(parse(many(word("ident", "a")), "").length).toBe(0);
  });

  it("lets a failure inside an item propagate rather than stopping there", () => {
    // `a (` starts an item that then fails on the missing `)`.
    const item = custom<string, Toy>(
      (ctx) => {
        ctx.parse(word("ident", "a"));
        if (ctx.eat("punc", "(") !== null) ctx.parse(token("punc", { values: [")"] }));
        return "a";
      },
      { expected: '"a"', first: [{ type: "ident", value: "a" }] },
    );
    expect(parse(many(item), "a a").length).toBe(2);
    // The error is the item's own, not the end-of-input one a swallowed
    // failure would leave behind.
    expect(() => parse(many(item), "a a ( b")).toThrow(ParseError);
    expect(() => parse(many(item), "a a ( b")).toThrow(/Expected "\)" but found "b"/);
  });
});

describe("fixedFirst", () => {
  it("parses as the rule does and asks for its first set once", () => {
    let calls = 0;
    const inner = word("ident", "x");
    const counted = makeRule<unknown, Toy>({
      parse: (ctx) => inner.parse(ctx),
      first: () => {
        calls++;
        return inner.first();
      },
      expected: (labels) => inner.expected(labels),
    });
    const fixed = fixedFirst(counted);
    expect(calls).toBe(1);
    fixed.first();
    fixed.first();
    expect(calls).toBe(1);
    expect(fixed.first()).toEqual(inner.first());
    expect(fixed.expected()).toBe(inner.expected());
    expect(parse(fixed, "x")).toEqual(parse(inner, "x"));
  });
});

describe("cutTable", () => {
  it("keeps only the groups that bind at least as tightly as the cut, in every position", () => {
    const group = (bp: number) => ({ bp }) as never;
    const table = {
      prefix: [group(6), group(14)],
      infix: [group(3), group(12), group(13)],
      postfix: [group(12), group(5)],
    } as PrattTable<unknown, Toy>;
    const cut = cutTable(table, 12);
    expect(cut.prefix.map((g) => g.bp)).toEqual([14]);
    expect(cut.infix.map((g) => g.bp)).toEqual([12, 13]);
    expect(cut.postfix.map((g) => g.bp)).toEqual([12]);
  });
});

describe("dispatch maps", () => {
  const MAP: DispatchMap<string, [number], Toy> = {
    add: { parse: (ctx, n) => `add${n}${ctx.next()?.value}` },
    drop: { expected: '"drop column"', parse: (ctx) => `drop${ctx.next()?.value}` },
    remove: { expected: '"drop column"', parse: (ctx) => `remove${ctx.next()?.value}` },
  };

  it("joins the entries' labels as oneOf does, each once, the key quoted where no label is given", () => {
    expect(joinExpected(MAP)).toBe('"add" or "drop column"');
  });

  it("lists the keys for a hand-written croak, ignoring labels", () => {
    expect(keyList(MAP)).toBe('"add", "drop" or "remove"');
  });

  it("gives each key as an ident first-set entry", () => {
    expect(dispatchFirst<Toy>(MAP)).toEqual([
      { type: "ident", value: "add" },
      { type: "ident", value: "drop" },
      { type: "ident", value: "remove" },
    ]);
  });

  it("looks up a bare word only, and never an inherited property", () => {
    const tok = (type: Toy, value: string): Token<Toy> => ({ type, value, position: undefined as never });
    expect(lookup(MAP, tok("ident", "drop"))).toBe(MAP.drop);
    expect(lookup(MAP, tok("qident", "drop"))).toBeUndefined();
    expect(lookup(MAP, tok("ident", "constructor"))).toBeUndefined();
    expect(lookup(MAP, null)).toBeUndefined();
  });

  it("hands off to the lead word's entry with the arguments, or croaks naming what it expected", () => {
    const rule = custom<string, Toy>((ctx) => dispatch(MAP, joinExpected(MAP), ctx, 7), {
      expected: joinExpected(MAP),
      first: dispatchFirst<Toy>(MAP),
    });
    expect(parse(rule, "add")).toBe("add7add");
    expect(parse(rule, "remove")).toBe("removeremove");
    expect(() => parse(rule, "constructor")).toThrow('Expected "add" or "drop column" but found');
  });
});

describe("dispatch maps' token type", () => {
  it("must name bare words `ident`: a token type without one is a compile error", () => {
    type NoIdent = "word" | "punc";
    const map: DispatchMap<string, [], NoIdent> = {};
    // @ts-expect-error: no `ident` in the token type, so no lead word could ever match.
    dispatchFirst<NoIdent>(map);
    // @ts-expect-error: as above.
    lookup<string, [], NoIdent>(map, null);
    const ctx = undefined as never as Parameters<typeof dispatch<string, [], NoIdent>>[2];
    // @ts-expect-error: as above.
    expect(() => dispatch<string, [], NoIdent>(map, "x", ctx)).toThrow();
    expect(lookup(MAP_WITH_IDENT, null)).toBeUndefined();
  });
});
const MAP_WITH_IDENT: DispatchMap<string, [], Toy> = {};
