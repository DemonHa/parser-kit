// The SQLite expression grammar (src/sqlite/grammar.ts): trees, spans and
// messages for each construct, the binding powers, the four checks SQLite
// makes as it reduces a term (with their timing), and depth. Tests marked
// `// oracle: <note>` are confirmed by the oracle row with that note
// (expression-rows.ts), against both engines.

import { readFileSync } from "node:fs";
import { createInputStream, ParseError, stripSpans } from "@parser-kit/core";
import { describe, expect, it } from "vitest";
import { createSqliteGrammar, type Expr } from "../../src/sqlite/grammar";
import { createSqliteLexer, quoteOf } from "../../src/sqlite/lexer";

const parse = (text: string): Expr => createSqliteGrammar().expression.parse(text);
const tree = (text: string) => stripSpans(parse(text));
const error = (text: string): { message: string; at: string } => {
  try {
    parse(text);
  } catch (e) {
    expect(e).toBeInstanceOf(ParseError);
    const { msg, start } = e as ParseError;
    return { message: msg, at: text.split("\n")[start.row - 1]!.slice(start.col) };
  }
  throw new Error(`${text} parsed`);
};

/** A tree as fully parenthesised text: its grouping at a glance. */
const shape = (e: Expr): string => {
  switch (e.kind) {
    case "name":
      return e.parts.join(".");
    case "number":
      return e.raw;
    case "null":
      return "null";
    case "unary":
      return `(${e.op}${e.op === "not" ? " " : ""}${shape(e.operand)})`;
    case "binary":
      return `(${shape(e.left)} ${e.op} ${shape(e.right)})`;
    case "like":
      return `(${shape(e.operand)} ${e.not ? "not " : ""}${e.op} ${shape(e.pattern)}${e.escape ? ` escape ${shape(e.escape)}` : ""})`;
    case "between":
      return `(${shape(e.operand)} ${e.not ? "not " : ""}between ${shape(e.low)} and ${shape(e.high)})`;
    case "in":
      return `(${shape(e.operand)} ${e.not ? "not " : ""}in (${e.list.map(shape).join(", ")}))`;
    case "nullTest":
      return `(${shape(e.operand)} ${e.form})`;
    case "collate":
      return `(${shape(e.operand)} collate ${e.collation})`;
    default:
      return e.kind;
  }
};
const grouping = (text: string) => shape(parse(text));

describe("the SQLite expression grammar", () => {
  describe("binding powers (parse.y, confirmed by the oracle's bytecode check)", () => {
    it("orders the binary levels: OR, AND, equality, comparison, bit, additive, multiplicative, concatenation", () => {
      expect(grouping("a OR b AND c")).toBe("(a or (b and c))");
      expect(grouping("a AND b = c")).toBe("(a and (b = c))");
      expect(grouping("a = b < c")).toBe("(a = (b < c))");
      expect(grouping("a < b & c")).toBe("(a < (b & c))");
      expect(grouping("a & b + c")).toBe("(a & (b + c))");
      expect(grouping("a + b * c")).toBe("(a + (b * c))");
      expect(grouping("a * b || c")).toBe("(a * (b || c))");
      expect(grouping("a || b COLLATE x")).toBe("(a || (b collate x))");
      expect(grouping("- a COLLATE x")).toBe("((-a) collate x)");
    });

    it("associates every binary level to the left", () => {
      for (const op of ["OR", "AND", "=", "<", "&", "+", "*", "||", "->", "IS"]) {
        expect(grouping(`a ${op} b ${op} c`), op).toBe(`((a ${op.toLowerCase()} b) ${op.toLowerCase()} c)`);
      }
    });

    it("reads prefix NOT's operand at its own level, wherever it stands", () => {
      // oracle: ops: prefix NOT as a right operand reads at its own level
      expect(grouping("a + NOT b = c")).toBe("(a + (not (b = c)))");
      expect(grouping("NOT a = b")).toBe("(not (a = b))");
      expect(grouping("NOT a AND b")).toBe("((not a) and b)");
      expect(grouping("a = NOT b AND c")).toBe("((a = (not b)) and c)");
    });

    it("binds the NOT-led infix forms on their left at NOT's level", () => {
      expect(grouping("a = b NOT LIKE c")).toBe("((a = b) not like c)");
      expect(grouping("a AND b NOT LIKE c")).toBe("(a and (b not like c))");
      expect(grouping("NOT a NOT LIKE b")).toBe("(not (a not like b))");
      expect(grouping("a NOT LIKE b = c")).toBe("((a not like b) = c)");
      expect(grouping("a = b NOT IN (1)")).toBe("((a = b) not in (1))");
      expect(grouping("a NOT NULL = b")).toBe("((a not null) = b)");
      expect(grouping("a = b NOT NULL")).toBe("((a = b) not null)");
      expect(grouping("a = b ISNULL")).toBe("((a = b) isnull)");
      expect(grouping("a AND b ISNULL")).toBe("(a and (b isnull))");
    });

    it("reads LIKE's pattern and ESCAPE at the comparison level", () => {
      // oracle: like: a comparison after ESCAPE is in the escape
      expect(grouping("a LIKE b ESCAPE c < d")).toBe("(a like b escape (c < d))");
      // oracle: like: an equality after ESCAPE takes the whole LIKE
      expect(grouping("a LIKE b ESCAPE c = d")).toBe("((a like b escape c) = d)");
      expect(grouping("a LIKE b < c ESCAPE d")).toBe("(a like (b < c) escape d)");
      expect(error("1 LIKE 2 = 3 ESCAPE 4")).toEqual({
        message: 'Expected the end of the expression but found "escape"',
        at: "ESCAPE 4",
      });
    });

    it("reads BETWEEN's low bound above AND and its high bound at the comparison level", () => {
      expect(grouping("a BETWEEN b = c AND d")).toBe("(a between (b = c) and d)");
      expect(grouping("a BETWEEN b AND c AND d")).toBe("((a between b and c) and d)");
      expect(grouping("a BETWEEN b AND c + d")).toBe("(a between b and (c + d))");
      expect(grouping("a BETWEEN b AND c = d")).toBe("((a between b and c) = d)");
      expect(grouping("a BETWEEN NOT b AND c")).toBe("(a between (not b) and c)");
    });

    it("refuses an OR in BETWEEN's low bound after the OR chain, where SQLite does", () => {
      // oracle: between: OR in the low bound, refused after the OR chain
      expect(error("1 BETWEEN 0 OR 1 AND 2")).toEqual({ message: "Expected AND but found end of input", at: "" });
      expect(error("1 BETWEEN 0 OR 1 AND 2 x")).toEqual({ message: 'Expected AND but found "x"', at: "x" });
    });

    it("reads IS's right operand at the comparison level", () => {
      // oracle: is: IS NOT reads its operand at 5
      expect(grouping("a IS NOT NULL + 1")).toBe("(a is not (null + 1))");
      expect(grouping("a IS b < c")).toBe("(a is (b < c))");
      expect(grouping("a IS NOT NOT b")).toBe("(a is not (not b))");
      expect(grouping("a IS NOT DISTINCT FROM b = c")).toBe("((a is not distinct from b) = c)");
    });
  });

  describe("atoms", () => {
    it("keeps numbers, parameters and blobs as written", () => {
      expect(tree("1_000")).toEqual({ kind: "number", raw: "1_000" });
      expect(tree("0XaB")).toEqual({ kind: "number", raw: "0XaB" });
      expect(tree("1.")).toEqual({ kind: "number", raw: "1." });
      expect(tree("$a::b(c)")).toEqual({ kind: "param", text: "$a::b(c)" });
      expect(tree("x'aB'")).toEqual({ kind: "blob", hex: "aB" });
      expect(tree("'it''s'")).toEqual({ kind: "string", value: "it's" });
    });

    it("reads NULL and CURRENT_* as literals, and TRUE and FALSE as names", () => {
      expect(tree("NULL")).toEqual({ kind: "null" });
      expect(tree("Current_Date")).toEqual({ kind: "currentTime", name: "current_date" });
      expect(tree("TRUE")).toEqual({ kind: "name", parts: ["TRUE"] });
      expect(error("current_time()")).toMatchObject({ at: "()" });
    });

    it("keeps each name part's quote", () => {
      expect(tree('"t".[c]')).toEqual({ kind: "name", parts: ["t", "c"], quotes: ['"', "["] });
      expect(tree("'t'.`c`")).toEqual({ kind: "name", parts: ["t", "c"], quotes: ["'", "`"] });
      expect(tree("main.t.c")).toEqual({ kind: "name", parts: ["main", "t", "c"] });
      expect(tree("Abc")).toEqual({ kind: "name", parts: ["Abc"] });
      // oracle: name: four parts
      expect(error("main.t.a.b")).toMatchObject({ at: ".b" });
    });

    it("gives the lexer's quote for each quoted name", () => {
      const tokens = createSqliteLexer().parseLexer.tokenize(createInputStream('"a" [b] `c` d'));
      const quotes = [];
      for (let token = tokens.next(); token !== null; token = tokens.next()) quotes.push(quoteOf(token));
      expect(quotes).toEqual(['"', "[", "`", undefined]);
    });

    it("reads CAST with any type, or none", () => {
      expect(tree("CAST(1 AS)")).toEqual({ kind: "cast", expr: { kind: "number", raw: "1" } });
      expect(tree("CAST(1 AS unsigned 'big' int(+ 1, -0x10))")).toMatchObject({
        type: { words: ["unsigned", "big", "int"], quotes: [null, "'", null], size: ["+1", "-0x10"] },
      });
      // oracle: separator: a type's size takes no separated number
      expect(error("cast(1 as int(1_000))")).toMatchObject({ message: 'Expected a number but found "1_000"' });
    });

    it("reads calls: a star, DISTINCT or ALL, ORDER BY, FILTER", () => {
      expect(tree("count(*) FILTER (WHERE a)")).toEqual({
        kind: "call",
        name: "count",
        args: [],
        star: true,
        filter: { kind: "name", parts: ["a"] },
      });
      expect(tree("max(DISTINCT a ORDER BY b DESC NULLS FIRST)")).toMatchObject({
        quantifier: "distinct",
        orderBy: [{ expr: { kind: "name" }, direction: "desc", nulls: "first" }],
      });
      expect(tree("max(ORDER BY b)")).toMatchObject({ args: [], orderBy: [{ expr: { parts: ["b"] } }] });
      expect(tree("[abs](1)")).toMatchObject({ name: "abs", quote: "[" });
      // oracle: call: a qualified name
      expect(error("main.abs(1)")).toMatchObject({ at: "(1)" });
    });

    it("reads IN's forms", () => {
      expect(tree("a IN ()")).toEqual({ kind: "in", operand: { kind: "name", parts: ["a"] }, list: [] });
      expect(tree("a NOT IN main.t")).toMatchObject({ kind: "inTable", not: true, table: { parts: ["main", "t"] } });
      expect(tree("a IN f()")).toMatchObject({ kind: "inTable", table: { parts: ["f"] }, args: [] });
      expect(tree("a IN 't'")).toMatchObject({ kind: "inTable", table: { parts: ["t"], quotes: ["'"] } });
    });

    it("reads RAISE, CASE and row values", () => {
      expect(tree("RAISE(IGNORE)")).toEqual({ kind: "raise", action: "ignore" });
      expect(tree("RAISE(Abort, 'm')")).toMatchObject({ action: "abort", message: { kind: "string" } });
      expect(tree("CASE WHEN 1 THEN 2 END")).toMatchObject({ kind: "case", whens: [{}] });
      expect(tree("((1, 2))")).toMatchObject({ kind: "row", items: [{}, {}] });
    });

    it("reads L5's subqueries, EXISTS, IN a query and OVER", () => {
      expect(tree("(SELECT 1)")).toMatchObject({
        kind: "subquery",
        query: { kind: "query", body: { kind: "select" } },
      });
      expect(tree("EXISTS (VALUES (1))")).toMatchObject({ kind: "exists", query: { body: { kind: "values" } } });
      expect(tree("NOT EXISTS (SELECT 1)")).toMatchObject({ kind: "unary", op: "not", operand: { kind: "exists" } });
      expect(tree("1 NOT IN (WITH c AS (SELECT 1) SELECT * FROM c)")).toMatchObject({
        kind: "inSelect",
        not: true,
        query: { with: { ctes: [{}] } },
      });
      expect(tree("count(*) OVER ()")).toMatchObject({ kind: "call", star: true, over: { kind: "windowSpec" } });
      expect(tree("sum(a) FILTER (WHERE a) OVER w")).toMatchObject({ filter: {}, over: { kind: "windowName" } });
      // A list of one subquery stays a list: 3.39 reads it so, and printing keeps both pairs of parentheses.
      expect(tree("(a, b) IN ((SELECT 1, 2))")).toMatchObject({ kind: "in", list: [{ kind: "subquery" }] });
    });

    it("spans a node from its left operand's text, a parenthesis included", () => {
      const e = parse("(a) + b") as Expr & { kind: "binary" };
      expect(e.span).toEqual({ start: { row: 1, col: 0 }, end: { row: 1, col: 7 } });
      expect(e.left.span).toEqual({ start: { row: 1, col: 1 }, end: { row: 1, col: 2 } });
    });
  });

  describe("the checks SQLite makes as it reduces a term", () => {
    it("reports a misplaced digit separator once a valid token follows the number", () => {
      const separator = 'unrecognized token: "1_"';
      // oracle: separator: reported when a valid token follows
      expect(error("1_ + 1").message).toBe(separator);
      // oracle: separator: a trailing separator, at the end
      expect(error("1_").message).toBe(separator);
      // oracle: separator: a syntax error at the next token wins
      expect(error("1_ )").message).toBe('Expected the end of the expression but found ")"');
      // oracle: separator: a bad next token wins
      expect(error("1_ !")).toEqual({ message: 'unrecognized token: "!"', at: "!" });
      // oracle: separator: an error two tokens on loses
      expect(error("1_ + 'a").message).toBe(separator);
      // oracle: separator: before a trailing word
      expect(error("1_ + 1 x").message).toBe(separator);
      expect(error("1_ x").message).toBe('Expected the end of the expression but found "x"');
      // oracle: separator: quoted half-dequoted
      expect(error("1_2_").message).toBe('unrecognized token: "122_"');
    });

    it("refuses ?0 the same way, at the parameter", () => {
      const variable = "variable number must be between ?1 and ?32766";
      // oracle: parse-check: variable number; param: ?0 before a valid token
      expect(error("?0 + 1")).toEqual({ message: variable, at: "?0 + 1" });
      // oracle: param: ?0 before a syntax error, which wins
      expect(error("?0 )").message).toMatch(/^Expected/);
      // oracle: lax: limit; param: one past the limit
      expect(() => parse("?32767")).not.toThrow();
    });

    it("refuses # and a digit the same way", () => {
      // oracle: param: # and a digit before a valid token
      expect(error("#1 + 1")).toEqual({ message: 'near "#1": syntax error', at: "#1 + 1" });
      // oracle: param: # and a digit before a syntax error, which wins
      expect(error("#1 )").message).toMatch(/^Expected/);
      // oracle: param: # and a digit before a bad token
      expect(error("#1 !").message).toBe('unrecognized token: "!"');
      // oracle: param: # and a digit, an error two tokens on
      expect(error("#1 + 'a").message).toBe('near "#1": syntax error');
      expect(() => parse("#a1")).not.toThrow();
    });

    it("checks an IN list against a row value's size, as it reduces the IN", () => {
      // oracle: parse-check: in terms; in: reported before a valid token
      expect(error("(1, 2) IN ((1, 2), 3) + 1").message).toBe("IN(...) element has 1 term - expected 2");
      // oracle: in: a syntax error at the next token wins over the terms check
      expect(error("(1, 2) IN ((1, 2, 3)) )").message).toMatch(/^Expected/);
      expect(error("(1, 2) IN ((1, 2), (3, 4, 5))").message).toBe("IN(...) element has 3 terms - expected 2");
      // oracle: in: a row item for a scalar (row value misused, after the parse)
      expect(() => parse("1 IN ((1, 2))")).not.toThrow();
    });

    it("fires the checks in the order their terms are reduced", () => {
      // oracle: parse-check: in terms; in: before a later separator
      expect(error("(1, 2) IN ((1, 2), 3) AND 1_ + 1").message).toMatch(/^IN\(\.\.\.\)/);
      // oracle: in: a separator before it wins
      expect(error("1_ + 1 AND (1, 2) IN ((1, 2), 3)").message).toBe('unrecognized token: "1_"');
    });

    it("puts a check inside every construct", () => {
      for (const text of [
        "abs(1_)",
        "abs(1, 1_ + 1)",
        "CASE 1_ WHEN 1 THEN 2 END",
        "CASE WHEN 1 THEN 1_ END",
        "CAST(1_ AS int)",
        "1 IN (1_, 2)",
        "1 IN f(1_)",
        "1 BETWEEN 1_ AND 2",
        "(1, 1_)",
        "count(*) FILTER (WHERE 1_)",
        "max(1 ORDER BY 1_)",
        "RAISE(ABORT, 1_)",
      ]) {
        expect(error(text).message, text).toBe('unrecognized token: "1_"');
        expect(error(`${text} x`).message, `${text} x`).toBe('unrecognized token: "1_"');
      }
    });

    it("never backtracks, so a check recorded is a check on the final tree", () => {
      for (const file of ["grammar.ts", "select.ts", "dml.ts"]) {
        const source = readFileSync(new URL(`../../src/sqlite/${file}`, import.meta.url), "utf8");
        expect(source, file).not.toMatch(/\b(attempt|tryParse|optional|oneOf)\(/);
      }
    });

    // SQLite's tokenizer makes WINDOW, OVER and FILTER keywords by the tokens around them, in any name slot, so
    // every reader that takes a bare word as a name asks `nameAt` (which asks `windowKeyword`), never `isNameIn`.
    it("reads every bare name through nameAt", () => {
      for (const file of ["grammar.ts", "tables.ts", "select.ts", "session.ts", "dml.ts"]) {
        const source = readFileSync(new URL(`../../src/sqlite/${file}`, import.meta.url), "utf8");
        expect(source, file).not.toMatch(/\bisNameIn\(/);
      }
    });
  });

  describe("depth", () => {
    it("parses 1,000 levels of parentheses, unary minus, NOT and calls, and long flat chains", () => {
      for (const text of [
        `${"(".repeat(1000)}1${")".repeat(1000)}`,
        `${"- ".repeat(1000)}1`,
        `${"NOT ".repeat(1000)}1`,
        `${"abs(".repeat(1000)}1${")".repeat(1000)}`,
        Array.from({ length: 3000 }, () => "1").join(" + "),
        Array.from({ length: 3000 }, () => "1").join(" OR "),
      ]) {
        expect(() => parse(text), text.slice(0, 12)).not.toThrow();
      }
    });
  });
});
