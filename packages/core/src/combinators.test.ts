import { describe, expect, it } from "vitest";
import {
  attempt,
  bindTokens,
  custom,
  delimited,
  field,
  lazy,
  oneOf,
  optional,
  repeat,
  sepBy,
  seq,
  skip,
} from "./combinators";
import { ParseError } from "./error";
import { defineGrammar } from "./grammar";
import { defineLexer, readers } from "./lexer";
import type { Printer, Rule } from "./rule";
import { stripSpans } from "./strip-spans";

const toyLexer = defineLexer({
  keywords: {
    type: "kw",
    words: ["null", "true", "false", ["not", "null"]],
    caseInsensitive: true,
    display: "a keyword",
  },
  punctuation: {
    type: "punc",
    tokens: ["(", ")", "[", "]", "{", "}", ",", ":", ".", "\n"],
    display: "a symbol",
  },
  identifier: { type: "var", start: /[a-z_]/i, part: /[a-z0-9_]/i, display: "an identifier" },
  readers: [
    readers.number("num", { display: "a number" }),
    readers.string("str", { quote: "'", display: "a string" }),
    readers.lineComment("comment", "//", { display: "a comment" }),
  ],
});

type ToyTT = "kw" | "punc" | "var" | "num" | "str" | "comment";

const { token, match, word, phrase, identifierLike } = bindTokens<ToyTT>();
const punc = (value: string) => token("punc", { values: [value] });

// parseValue runs any rule standalone with the toy lexer, comments as trivia.
const grammar = defineGrammar({
  lexer: toyLexer,
  root: token("var"),
  trivia: { between: [{ type: "comment" }] },
});
const parseWith = <T>(rule: Rule<T, ToyTT>, text: string): T => grammar.parseValue(rule, text);

describe("token()", () => {
  it("matches by type and returns a span-carrying node", () => {
    expect(parseWith(token("var"), "foo")).toEqual({
      type: "var",
      value: "foo",
      span: { start: { row: 1, col: 0 }, end: { row: 1, col: 3 } },
    });
  });

  it("narrows to the allowed values", () => {
    const rule = token("kw", { values: ["true", "false"] });
    expect(parseWith(rule, "true").value).toBe("true");
    expect(() => parseWith(rule, "null")).toThrow('Expected "true" or "false" but found "null"');
  });

  it("uses the lexer display label for type-only mismatches", () => {
    expect(() => parseWith(token("num"), "foo")).toThrow('Expected a number but found "foo"');
  });

  it("reports end of input", () => {
    expect(() => parseWith(token("num"), "")).toThrow("Expected a number but found end of input");
  });

  it("honors a display override and describe()", () => {
    expect(() => parseWith(token("num", { display: "an amount" }), "foo")).toThrow(
      'Expected an amount but found "foo"',
    );
    expect(() => parseWith(token("num").describe("a count"), "foo")).toThrow('Expected a count but found "foo"');
  });
});

describe("map()", () => {
  it("transforms the value and receives the span", () => {
    const rule = token("num").map((node, span) => ({ parsed: Number(node.value), span }));
    const result = parseWith(rule, "42");
    expect(result.parsed).toBe(42);
    expect(result.span).toEqual({ start: { row: 1, col: 0 }, end: { row: 1, col: 2 } });
  });
});

// The print/inverse hooks are deprecated but still part of the 0.x API: they
// must keep type-checking and keep being stored, and parsing must ignore them.
describe("deprecated printing hooks", () => {
  it("map(fn, inverse) still stores inverse on the new rule", () => {
    const inverse = (_value: number): never => {
      throw new Error("parsing must never call inverse");
    };
    const rule = token("num").map((node) => Number(node.value), inverse);
    expect(rule.inverse).toBe(inverse);
    expect(parseWith(rule, "7")).toBe(7);
  });

  it("custom(…, { print }) still stores print on the rule", () => {
    const print = (value: string, out: Printer) => out.write(value);
    const rule = custom<string, ToyTT>((ctx) => ctx.next()?.value ?? "", { expected: "anything", first: [], print });
    expect(rule.print).toBe(print);
    expect(parseWith(rule, "x")).toBe("x");
  });
});

describe("seq() / field() / skip()", () => {
  const pair = seq(field("name", token("var")), skip(punc(":")), field("value", token("num")));

  it("collects fields, drops skips, and spans the whole match", () => {
    expect(parseWith(pair, "x: 1")).toEqual({
      name: { type: "var", value: "x", span: { start: { row: 1, col: 0 }, end: { row: 1, col: 1 } } },
      value: { type: "num", value: "1", span: { start: { row: 1, col: 3 }, end: { row: 1, col: 4 } } },
      span: { start: { row: 1, col: 0 }, end: { row: 1, col: 4 } },
    });
  });

  it("croaks with the failing item's expectation", () => {
    expect(() => parseWith(pair, "x 1")).toThrow('Expected ":" but found "1"');
  });

  it("extends its first set across a nullable prefix", () => {
    const rule = seq(field("qty", optional(token("num"))), field("name", token("var")));
    expect(rule.first()).toEqual([{ type: "num" }, { type: "var" }]);
    expect(stripSpans(parseWith(rule, "foo"))).toEqual({
      qty: null,
      name: { type: "var", value: "foo" },
    });
  });
});

describe("oneOf()", () => {
  it("dispatches on the first set", () => {
    const rule = oneOf(token("var"), token("num"));
    expect(parseWith(rule, "foo").value).toBe("foo");
    expect(parseWith(rule, "12").value).toBe("12");
  });

  it("lists every branch in the failure message", () => {
    const rule = oneOf(token("var"), token("num"));
    expect(() => parseWith(rule, "'s'")).toThrow('Expected an identifier or a number but found "s"');
  });

  it("prefers value-specific branches over type-only branches regardless of order", () => {
    const rule = oneOf(
      token("kw").map(() => "any keyword"),
      token("kw", { values: ["null"] }).map(() => "the null literal"),
    );
    expect(parseWith(rule, "null")).toBe("the null literal");
    expect(parseWith(rule, "true")).toBe("any keyword");
  });

  it("rejects overlapping first sets on the first parse", () => {
    const rule = oneOf(token("var"), token("var"));
    expect(() => parseWith(rule, "x")).toThrow(/overlapping first sets/);
    // Every parse reports it, not only the first.
    expect(() => parseWith(rule, "x")).toThrow(/overlapping first sets/);
    expect(() =>
      parseWith(oneOf(token("kw", { values: ["null"] }), token("kw", { values: ["null"] })), "null"),
    ).toThrow(/overlapping first sets/);
  });

  it("validates on the first parse even when that parse would fail anyway", () => {
    expect(() => parseWith(oneOf(token("var"), token("var")), "1")).toThrow(/overlapping first sets/);
  });

  it("loads when a lazy() branch's rule is still undefined at definition time", () => {
    // A bundler that rewrites top-level `const` to `var` (esbuild, Vite's dev
    // server) turns a forward reference into `undefined` rather than a TDZ
    // ReferenceError; `let` without an initializer behaves the same way.
    let later: Rule<{ type: "num"; value: string }, ToyTT> | undefined;
    const rule = oneOf(
      token("var"),
      lazy(() => later!),
    );
    later = token("num");
    expect(parseWith(rule, "1")).toMatchObject({ type: "num", value: "1" });
    expect(parseWith(rule, "x")).toMatchObject({ type: "var", value: "x" });
  });

  it("still reports an overlap behind a lazy() branch once it resolves", () => {
    let later: Rule<{ type: "var"; value: string }, ToyTT> | undefined;
    const rule = oneOf(
      token("var"),
      lazy(() => later!),
    );
    later = token("var");
    expect(() => parseWith(rule, "x")).toThrow(/overlapping first sets/);
  });

  it("allows overlap when a branch is wrapped in attempt(), backtracking into later branches", () => {
    const pairInParens = seq(
      skip(punc("(")),
      field("a", token("var")),
      skip(punc(",")),
      field("b", token("var")),
      skip(punc(")")),
    );
    const single = seq(skip(punc("(")), field("only", token("var")), skip(punc(")")));
    const rule = oneOf(attempt(pairInParens), single);

    expect(stripSpans(parseWith(rule, "(x, y)"))).toEqual({
      a: { type: "var", value: "x" },
      b: { type: "var", value: "y" },
    });
    expect(stripSpans(parseWith(rule, "(x)"))).toEqual({ only: { type: "var", value: "x" } });
  });
});

describe("optional()", () => {
  it("parses when the first set matches and defaults otherwise", () => {
    const rule = seq(field("num", optional(token("num"))), field("name", token("var")));
    expect(stripSpans(parseWith(rule, "1 x")).num).toEqual({ type: "num", value: "1" });
    expect(parseWith(rule, "x").num).toBeNull();
  });

  it("supports an explicit default", () => {
    const rule = seq(field("props", optional(token("num"), { default: [] as never[] })), field("name", token("var")));
    expect(parseWith(rule, "x").props).toEqual([]);
  });

  it("backtracks attempt() rules instead of failing", () => {
    const dotted = attempt(seq(field("head", token("var")), skip(punc(".")), field("tail", token("var"))));
    const rule = seq(field("path", optional(dotted)), field("rest", token("var")));
    expect(stripSpans(parseWith(rule, "a.b c")).path).toEqual({
      head: { type: "var", value: "a" },
      tail: { type: "var", value: "b" },
    });
    // "a c" matches dotted's first set but not its body: rolled back to null.
    const fallback = parseWith(rule, "a");
    expect(fallback.path).toBeNull();
    expect(fallback.rest.value).toBe("a");
  });
});

describe("delimited()", () => {
  const item = token("var");

  it("parses interleaved comma lists", () => {
    const rule = delimited(match("punc", "["), match("punc", "]"), match("punc", ","), item, { interleaved: true });
    expect(stripSpans(parseWith(rule, "[a, b, c]")).map((node) => node.value)).toEqual(["a", "b", "c"]);
    expect(parseWith(rule, "[]")).toEqual([]);
    expect(() => parseWith(rule, "[a b]")).toThrow('Expected "," but found "b"');
  });

  it("parses separator-terminated bodies, collapsing separator and trivia runs", () => {
    const rule = delimited(match("punc", "{"), match("punc", "}"), match("punc", "\n"), item);
    const body = "{\n\na // trailing comment\n// a whole comment line\n\nb\n}";
    expect(parseWith(rule, body).map((node) => node.value)).toEqual(["a", "b"]);
  });

  it("requires the separator between items", () => {
    const rule = delimited(match("punc", "{"), match("punc", "}"), match("punc", "\n"), item);
    expect(() => parseWith(rule, "{\na b\n}")).toThrow("Expected a new line but found");
  });
});

describe("delimited() — recover", () => {
  const num = token("num").map((node) => Number(node.value));
  const list = delimited(match("punc", "("), match("punc", ")"), match("punc", ","), num, {
    interleaved: true,
    recover: true,
  });
  const listGrammar = defineGrammar({ lexer: toyLexer, root: list });

  it("skips a bad item to the next separator and keeps the siblings", () => {
    const { ast, errors } = listGrammar.diagnose("(1, oops, 3)");
    expect(ast).toEqual([1, 3]);
    expect(errors).toHaveLength(1);
    expect(errors[0]!.msg).toBe('Expected a number but found "oops"');
  });

  it("counts nested open/close pairs while skipping", () => {
    const { ast, errors } = listGrammar.diagnose("(1, oops (2, 3), 4)");
    expect(ast).toEqual([1, 4]);
    expect(errors).toHaveLength(1);
  });

  it("stops on the closing delimiter without consuming it", () => {
    const wrapped = defineGrammar({ lexer: toyLexer, root: seq(field("list", list), field("tail", num)) });
    const { ast, errors } = wrapped.diagnose("(1, oops) 9");
    expect(ast.list).toEqual([1]);
    expect(ast.tail).toBe(9);
    expect(errors.map((error) => error.msg)).toEqual(['Expected a number but found "oops"']);
  });

  it("rethrows in strict mode", () => {
    expect(() => listGrammar.parse("(1, oops, 3)")).toThrow('Expected a number but found "oops"');
  });

  it("recovers in separator-terminated bodies too", () => {
    const body = delimited(match("punc", "{"), match("punc", "}"), match("punc", "\n"), num, { recover: true });
    const bodyGrammar = defineGrammar({ lexer: toyLexer, root: body });
    const { ast, errors } = bodyGrammar.diagnose("{\n1\noops stuff\n2\n}");
    expect(ast).toEqual([1, 2]);
    expect(errors).toHaveLength(1);
    expect(errors[0]!.msg).toBe('Expected a number but found "oops"');
  });
});

describe("delimited() — strictDelimited", () => {
  const num = token("num").map((node) => Number(node.value));
  const list = delimited(match("punc", "("), match("punc", ")"), match("punc", ","), num, { interleaved: true });
  const body = delimited(match("punc", "{"), match("punc", "}"), match("punc", "\n"), num);
  const lenient = defineGrammar({ lexer: toyLexer, root: list });
  const strict = defineGrammar({ lexer: toyLexer, root: list, strictDelimited: true });

  it("off (default): end of input closes an open list", () => {
    expect(lenient.parse("(1, 2")).toEqual([1, 2]);
    expect(lenient.parse("(")).toEqual([]);
    expect(defineGrammar({ lexer: toyLexer, root: body }).parse("{\n1\n")).toEqual([1]);
  });

  it("is visible to custom() rules as ctx.strictDelimited", () => {
    const flag = custom<boolean, ToyTT>((ctx) => ctx.strictDelimited === true, { expected: "anything", first: [] });
    expect(defineGrammar({ lexer: toyLexer, root: flag }).parse("")).toBe(false);
    expect(defineGrammar({ lexer: toyLexer, root: flag, strictDelimited: true }).parse("")).toBe(true);
  });

  it("on: an open list at end of input fails on the missing close", () => {
    expect(() => strict.parse("(1, 2")).toThrow('Expected ")" but found end of input');
    expect(() => strict.parse("(")).toThrow('Expected ")" but found end of input');
    expect(() => strict.parseValue(list, "(1")).toThrow('Expected ")" but found end of input');
    expect(() => defineGrammar({ lexer: toyLexer, root: body, strictDelimited: true }).parse("{\n1\n")).toThrow(
      'Expected "}" but found end of input',
    );
  });

  it("on: closed lists parse as before", () => {
    expect(strict.parse("(1, 2)")).toEqual([1, 2]);
    expect(strict.parse("()")).toEqual([]);
    expect(() => strict.parse("(1 2)")).toThrow('Expected "," but found "2"');
  });

  it("on: diagnose() records the missing close and drops the open list", () => {
    const lists = defineGrammar({ lexer: toyLexer, root: repeat(list), strictDelimited: true });
    const { ast, errors } = lists.diagnose("(1) (2, 3");
    expect(ast).toEqual([[1]]);
    expect(errors.map((error) => error.msg)).toEqual(['Expected ")" but found end of input']);
  });

  it("on: a recovering list reports the bad item, then the close it never reached", () => {
    const recovering = delimited(match("punc", "("), match("punc", ")"), match("punc", ","), num, {
      interleaved: true,
      recover: true,
    });
    const lists = defineGrammar({ lexer: toyLexer, root: repeat(recovering), strictDelimited: true });
    // Off, the same input keeps the open list and reports only the bad item.
    const off = defineGrammar({ lexer: toyLexer, root: repeat(recovering) }).diagnose("(1) (2, oops");
    expect(off.ast).toEqual([[1], [2]]);
    expect(off.errors.map((error) => error.msg)).toEqual(['Expected a number but found "oops"']);
    const { ast, errors } = lists.diagnose("(1) (2, oops");
    expect(ast).toEqual([[1]]);
    expect(errors.map((error) => error.msg)).toEqual([
      'Expected a number but found "oops"',
      'Expected ")" but found end of input',
    ]);
    // Closed, the same list recovers as before.
    expect(lists.diagnose("(1) (2, oops)").ast).toEqual([[1], [2]]);
  });
});

describe("sepBy()", () => {
  it("parses a bare separated list", () => {
    const rule = sepBy(token("var"), match("punc", "."));
    expect(stripSpans(parseWith(rule, "a.b.c")).map((node) => node.value)).toEqual(["a", "b", "c"]);
    expect(parseWith(rule, "a")).toHaveLength(1);
  });
});

describe("repeat()", () => {
  it("parses zero or more items until end of input", () => {
    const rule = repeat(token("var"));
    expect(parseWith(rule, "a b c").map((node) => node.value)).toEqual(["a", "b", "c"]);
    expect(parseWith(rule, "")).toEqual([]);
  });

  it("stops at an `until` match", () => {
    const rule = seq(
      skip(punc("{")),
      field("items", repeat(token("var"), { until: [match("punc", "}")] })),
      skip(punc("}")),
    );
    expect(parseWith(rule, "{ a b }").items.map((node) => node.value)).toEqual(["a", "b"]);
  });

  it("croaks on an item outside the rule's first set", () => {
    expect(() => parseWith(repeat(token("var")), "a 1")).toThrow('Expected an identifier but found "1"');
  });
});

describe("lazy()", () => {
  it("supports recursive rules", () => {
    interface Tree {
      value?: string;
      children?: Tree[];
    }
    const tree: Rule<Tree, ToyTT> = lazy(() =>
      oneOf(
        token("var").map((node): Tree => ({ value: node.value })),
        delimited(match("punc", "("), match("punc", ")"), match("punc", ","), tree, { interleaved: true }).map(
          (children): Tree => ({ children }),
        ),
      ),
    );
    expect(parseWith(tree, "(a, (b, c))")).toEqual({
      children: [{ value: "a" }, { children: [{ value: "b" }, { value: "c" }] }],
    });
  });
});

describe("custom()", () => {
  it("composes with other rules and can call ctx.parse", () => {
    // A dotted pair `a.b` promoted to a single string, like dbml's enum_ref.
    const dotted = custom<string, ToyTT>(
      (ctx) => {
        const head = ctx.parse(token("var"));
        if (ctx.eat("punc", ".")) {
          const tail = ctx.parse(token("var"));
          return `${head.value}.${tail.value}`;
        }
        return head.value;
      },
      { expected: "an identifier", first: [{ type: "var" }] },
    );

    const rule = oneOf(
      dotted,
      token("num").map((node) => node.value),
    );
    expect(parseWith(rule, "status.active")).toBe("status.active");
    expect(parseWith(rule, "plain")).toBe("plain");
    expect(parseWith(rule, "12")).toBe("12");
    expect(() => parseWith(rule, "'s'")).toThrow('Expected an identifier or a number but found "s"');
  });
});

describe("stripSpans()", () => {
  it("removes span keys at every depth", () => {
    const value = {
      span: 1,
      list: [{ span: 2, keep: true }],
      nested: { deep: { span: 3, value: "x" } },
    };
    expect(stripSpans(value)).toEqual({ list: [{ keep: true }], nested: { deep: { value: "x" } } });
  });
});

describe("ParseError", () => {
  it("carries msg, start and end with a positioned message", () => {
    const error = new ParseError("boom", { row: 2, col: 3 }, { row: 2, col: 5 });
    expect(error.message).toBe("boom (2:3)");
    expect(error.msg).toBe("boom");
    expect(error.start).toEqual({ row: 2, col: 3 });
    expect(error.end).toEqual({ row: 2, col: 5 });
  });
});

describe("word() / phrase()", () => {
  it("matches an identifier token by exact value", () => {
    expect(parseWith(word("var", "select"), "select")).toEqual({
      type: "var",
      value: "select",
      span: { start: { row: 1, col: 0 }, end: { row: 1, col: 6 } },
    });
  });

  it("croaks with the quoted word", () => {
    expect(() => parseWith(word("var", "select"), "foo")).toThrow('Expected "select" but found "foo"');
  });

  it("takes a display override", () => {
    expect(() => parseWith(word("var", "select", { display: "a query" }), "foo")).toThrow(
      'Expected a query but found "foo"',
    );
  });

  it("joins a keyword run into one node spanning the whole run", () => {
    expect(parseWith(phrase("var", "primary", "key"), "primary   key")).toEqual({
      type: "var",
      value: "primary key",
      span: { start: { row: 1, col: 0 }, end: { row: 1, col: 13 } },
    });
  });

  it("dispatches on the first word only", () => {
    expect(phrase("var", "primary", "key").first()).toEqual([{ type: "var", value: "primary" }]);
    expect(phrase("var", "primary", "key").expected()).toBe('"primary key"');
  });

  it("reports the whole phrase when the leading word is missing", () => {
    expect(() => parseWith(phrase("var", "primary", "key"), "foo")).toThrow('Expected "primary key" but found "foo"');
  });

  it("reports the specific word on a mid-phrase miss", () => {
    expect(() => parseWith(phrase("var", "primary", "key"), "primary foo")).toThrow('Expected "key" but found "foo"');
  });
});

describe("identifierLike()", () => {
  const RESERVED = ["select", "from"];

  it("consumes any non-excluded token of the type", () => {
    expect(stripSpans(parseWith(identifierLike("var", { exclude: RESERVED }), "foo"))).toEqual({
      type: "var",
      value: "foo",
    });
  });

  it("rejects excluded values using the lexer's label", () => {
    expect(() => parseWith(identifierLike("var", { exclude: RESERVED }), "select")).toThrow(
      'Expected an identifier but found "select"',
    );
  });

  it("accepts a Set and a display override", () => {
    const rule = identifierLike("var", { exclude: new Set(RESERVED), display: "a column name" });
    expect(parseWith(rule, "foo").value).toBe("foo");
    expect(() => parseWith(rule, "from")).toThrow('Expected a column name but found "from"');
  });

  it("loses to word()/phrase() branches under oneOf dispatch without colliding", () => {
    const rule = oneOf(
      word("var", "select").map(() => "keyword"),
      phrase("var", "primary", "key").map(() => "constraint"),
      identifierLike("var", { exclude: RESERVED }).map((node) => `name:${node.value}`),
    );
    expect(parseWith(rule, "select")).toBe("keyword");
    expect(parseWith(rule, "primary key")).toBe("constraint");
    expect(parseWith(rule, "foo")).toBe("name:foo");
  });

  it("collides with another identifierLike in the same oneOf", () => {
    const rule = oneOf(identifierLike("var", { exclude: ["a"] }), identifierLike("var", { exclude: ["b"] }));
    expect(() => parseWith(rule, "c")).toThrow(/overlapping first sets/);
  });
});

describe("keyword strategy end-to-end (folding lexer)", () => {
  // The PG shape: everything lexes as a folded identifier, keywords are matched
  // by value in the grammar, quoted identifiers keep their case.
  const pgLexer = defineLexer({
    identifier: { type: "ident", start: /[A-Za-z_]/, part: /[A-Za-z0-9_]/, fold: "lower", display: "an identifier" },
    punctuation: { type: "punc", tokens: ["(", ")", ",", ";"] },
    readers: [readers.string("qident", { quote: '"', escape: { doubling: true } })],
  });
  type PgTT = "ident" | "punc" | "qident";
  const pgT = bindTokens<PgTT>();
  const pg = defineGrammar({ lexer: pgLexer, root: pgT.token("ident") });
  const parsePg = <T>(rule: Rule<T, PgTT>, text: string): T => pg.parseValue(rule, text);

  const name = oneOf(pgT.identifierLike("ident", { exclude: ["select", "table"] }), pgT.token("qident"));
  const createTable = seq(skip(pgT.phrase("ident", "create", "table")), field("name", name));

  it("matches folded keywords case-insensitively by value", () => {
    expect(stripSpans(parsePg(createTable, "CREATE TABLE users"))).toEqual({
      name: { type: "ident", value: "users" },
    });
  });

  it("lets reserved words in as quoted identifiers only", () => {
    expect(stripSpans(parsePg(createTable, 'create table "Select"'))).toEqual({
      name: { type: "qident", value: "Select" },
    });
    // oneOf commits to the identifierLike branch on the type match, so the
    // branch's own exclusion message propagates.
    expect(() => parsePg(createTable, "create table select")).toThrow('Expected an identifier but found "select"');
  });
});
