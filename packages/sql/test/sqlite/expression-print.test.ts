// The SQLite expression printer through the shared runners (harness/): P1
// (parses back to the same tree) and P2 (idempotent) at every width, P3 (the
// width-80 family golden), P4 (every variant and field read), and the parity
// goldens (every AST, spans included, and every diagnostic). The oracle holds
// the printed text to the engines' bytecode (oracle.test.ts).

import { stripSpans } from "@parser-kit/core";
import { describe, expect, it } from "vitest";
import { createSqliteGrammar, type Expr, type ExprKind } from "../../src/sqlite/grammar";
import { NOT_COLUMN_NAMES, PRINTER_QUOTES } from "../../src/sqlite/keywords";
import { createSqlitePrinter } from "../../src/sqlite/print";
import { parityAst, parityDiagnostics, serialise } from "../harness/parity";
import { familyGolden, idempotent, parsesBack, printedCoverage, WIDTHS } from "../harness/round-trip";
import { sqliteExpressions, sqliteScripts, sqliteStatements } from "../sqlite-adapter";
import { DML_STATEMENTS, MALFORMED_DML } from "./dml-corpus";
import { EXPRESSIONS, MALFORMED, PRINTER_CASES } from "./expression-corpus";
import { MALFORMED_QUERIES, QUERY_STATEMENTS } from "./query-corpus";
import { MALFORMED_SCRIPTS, SCRIPTS } from "./script-corpus";
import { MALFORMED_SESSION, STATEMENTS as SESSION_STATEMENTS } from "./session-corpus";
import { MALFORMED_STATEMENTS, STATEMENTS } from "./tables-corpus";

/** Every expression variant; the type checker keeps the list complete. */
const KINDS: Record<ExprKind, true> = {
  name: true,
  number: true,
  string: true,
  blob: true,
  null: true,
  currentTime: true,
  param: true,
  unary: true,
  binary: true,
  like: true,
  between: true,
  in: true,
  inTable: true,
  nullTest: true,
  collate: true,
  cast: true,
  case: true,
  row: true,
  raise: true,
  call: true,
  subquery: true,
  exists: true,
  inSelect: true,
};

const d = sqliteExpressions();
const cases = EXPRESSIONS.map((source) => ({ source, stmt: d.parse(source)[0]! }));
const parse = (text: string): Expr => createSqliteGrammar().expression.parse(text);
const print = (e: Expr, width?: number): string => createSqlitePrinter().expr(e, { width });

/** Every node kind in a tree. */
const kindsIn = (value: unknown, out = new Set<string>()): Set<string> => {
  if (Array.isArray(value)) for (const item of value) kindsIn(item, out);
  else if (value !== null && typeof value === "object") {
    const kind = (value as { kind?: unknown }).kind;
    if (typeof kind === "string") out.add(kind);
    for (const [key, child] of Object.entries(value)) if (key !== "span") kindsIn(child, out);
  }
  return out;
};

describe("the SQLite expression printer", () => {
  it("has cases", () => {
    expect(cases.length).toBeGreaterThan(300);
  });

  for (const width of WIDTHS) {
    it(`P1: parses back to the same tree at width ${width}`, () => {
      expect(parsesBack(d, cases, { width })).toEqual([]);
    });
  }

  it("P2: printing what it printed gives the same text", () => {
    expect(idempotent(d, cases, WIDTHS)).toEqual([]);
  });

  it("P3: pins the width-80 output of the printer cases", async () => {
    const pinned = cases.filter(({ source }) => PRINTER_CASES.includes(source));
    await expect(familyGolden(d, pinned)).toMatchFileSnapshot("../stringify.sqlite.expr.golden.sql");
  });

  it("P4: reads every variant and field of the trees it prints", () => {
    expect(printedCoverage(d, cases, [...Object.keys(KINDS), "typeName"])).toEqual({ kinds: [], fields: [] });
  });

  it("pins every kind in both goldens: the corpus feeding them has each", () => {
    const seen = kindsIn(cases.map(({ stmt }) => stmt));
    const pinned = kindsIn(cases.filter(({ source }) => PRINTER_CASES.includes(source)).map(({ stmt }) => stmt));
    for (const kind of [...Object.keys(KINDS), "typeName"]) {
      expect(seen.has(kind), `parity: ${kind}`).toBe(true);
      expect(pinned.has(kind), `family golden: ${kind}`).toBe(true);
    }
  });

  // The expressions' entries, then the DDL's (tables-corpus.ts), then the session statements' (session-corpus.ts),
  // then the queries' (query-corpus.ts), then the DML and triggers' (dml-corpus.ts, L6), then the scripts' (script-corpus.ts, L8): one test per golden
  // file.
  it("pins every AST, spans included", async () => {
    const expressions = parityAst(d, EXPRESSIONS);
    const statements = parityAst(sqliteStatements(), STATEMENTS);
    const session = parityAst(sqliteStatements(), SESSION_STATEMENTS);
    const queries = parityAst(sqliteStatements(), QUERY_STATEMENTS);
    const dml = parityAst(sqliteStatements(), DML_STATEMENTS);
    const scripts = parityAst(sqliteScripts(), SCRIPTS);
    expect([
      ...expressions.failures,
      ...statements.failures,
      ...session.failures,
      ...queries.failures,
      ...dml.failures,
      ...scripts.failures,
    ]).toEqual([]);
    const text = serialise([
      ...JSON.parse(expressions.text),
      ...JSON.parse(statements.text),
      ...JSON.parse(session.text),
      ...JSON.parse(queries.text),
      ...JSON.parse(dml.text),
      ...JSON.parse(scripts.text),
    ]);
    await expect(text).toMatchFileSnapshot("../parity.sqlite.ast.golden.json");
  });

  it("pins every diagnostic", async () => {
    const expressions = parityDiagnostics(d, MALFORMED);
    const statements = parityDiagnostics(sqliteStatements(), MALFORMED_STATEMENTS);
    const session = parityDiagnostics(sqliteStatements(), MALFORMED_SESSION);
    const queries = parityDiagnostics(sqliteStatements(), MALFORMED_QUERIES);
    const dml = parityDiagnostics(sqliteStatements(), MALFORMED_DML);
    const scripts = parityDiagnostics(sqliteScripts(), MALFORMED_SCRIPTS);
    expect([
      ...expressions.failures,
      ...statements.failures,
      ...session.failures,
      ...queries.failures,
      ...dml.failures,
      ...scripts.failures,
    ]).toEqual([]);
    const text = serialise([
      ...JSON.parse(expressions.text),
      ...JSON.parse(statements.text),
      ...JSON.parse(session.text),
      ...JSON.parse(queries.text),
      ...JSON.parse(dml.text),
      ...JSON.parse(scripts.text),
    ]);
    await expect(text).toMatchFileSnapshot("../parity.sqlite.diagnostics.golden.json");
  });

  it("refuses every malformed case", () => {
    const parsed = MALFORMED.filter((source) => {
      try {
        parse(source);
        return true;
      } catch {
        return false;
      }
    });
    expect(parsed).toEqual([]);
    // L6's malformed DML and triggers, through the statement root.
    const statementParsed = MALFORMED_DML.filter((source) => {
      try {
        sqliteStatements().parse(source);
        return true;
      } catch {
        return false;
      }
    });
    expect(statementParsed).toEqual([]);
  });

  it("quotes a JOIN_KW function name, which 3.39 refuses bare", () => {
    // oracle: name probe: function, left
    expect(print(parse("left(1)"))).toBe('"left"(1)');
    expect(print(parse('"left"(1)'))).toBe('"left"(1)');
  });

  it("keeps each name's quote: the DQS fallback gives a double-quoted name meaning", () => {
    for (const text of ['"x"', "[x]", "`x`", "x", '"t".[c]', "'t'.c"]) expect(print(parse(text))).toBe(text);
    expect(stripSpans(parse('"x"'))).not.toEqual(stripSpans(parse("[x]")));
  });

  it("prints a built name bare where both engines take it, else double-quoted", () => {
    const name = (parts: string[]): Expr => ({ kind: "name", parts, span: parse("x").span });
    expect(print(name(["a"]))).toBe("a");
    expect(print(name(["order"]))).toBe('"order"');
    expect(print(name(["cast"]))).toBe('"cast"');
    expect(print(name(["1x"]))).toBe('"1x"');
    expect(print(name(["a b"]))).toBe('"a b"');
    expect(print(name(['a"b']))).toBe('"a""b"');
    expect(print(name(["t", "left"]))).toBe("t.left");
    expect(print(name(["cast", "a"]))).toBe('"cast".a');
    // Every keyword an expression position refuses prints quoted and reads back as the same name.
    for (const word of [...PRINTER_QUOTES.expr, ...NOT_COLUMN_NAMES]) {
      const tree = name([word.toLowerCase()]);
      expect(stripSpans(parse(print(tree))), word).toMatchObject({ kind: "name", parts: [word.toLowerCase()] });
    }
  });

  it("prints a built call, collation, type and IN table bare where both engines take the word, else quoted", () => {
    const span = parse("x").span;
    const at = (words: string[]) =>
      words.map((word) => ({
        call: print({ kind: "call", name: word, args: [], span }),
        collate: print({ kind: "collate", operand: { kind: "null", span }, collation: word, span }),
        cast: print({
          kind: "cast",
          expr: { kind: "null", span },
          type: { kind: "typeName", words: [word], span },
          span,
        }),
        in: print({ kind: "inTable", operand: { kind: "null", span }, table: { parts: [word] }, span }),
      }));
    expect(at(["abs"])).toEqual([
      { call: "abs()", collate: "NULL COLLATE abs", cast: "CAST(NULL AS abs)", in: "NULL IN abs" },
    ]);
    expect(at(["left"])).toEqual([
      { call: '"left"()', collate: 'NULL COLLATE "left"', cast: 'CAST(NULL AS "left")', in: "NULL IN left" },
    ]);
    for (const word of ["order", "select", "where"]) {
      for (const text of Object.values(at([word])[0]!)) expect(() => parse(text), text).not.toThrow();
    }
  });

  it("prints a tree changed after a first print as the tree it is now", () => {
    const tree = parse("(a + b) = c") as Expr & { kind: "binary"; left: Expr & { kind: "binary" } };
    expect(print(tree)).toBe("a + b = c");
    tree.left.right = parse("NOT b");
    expect(print(tree)).toBe("(a + NOT b) = c");
  });

  it("refuses what it can't print", () => {
    const span = parse("x").span;
    expect(() => print({ kind: "row", items: [{ kind: "null", span }], span })).toThrow(/row value/);
    expect(() => print({ kind: "name", parts: [], span })).toThrow(/0 parts/);
    expect(() => print({ kind: "raise", action: "abort", span })).toThrow(/without a message/);
    // A bracketed name with `]` takes backticks, which share its meaning (no DQS fallback).
    expect(print({ kind: "name", parts: ["a]b"], quotes: ["["], span })).toBe("`a]b`");
  });

  // One test per tree, so they don't share a timeout. Trees compare as JSON text: vitest's `toEqual` recurses a
  // few frames per level and can overflow the stack on the 3000-deep chains.
  it.each([
    { name: "1000 parentheses", text: `${"(".repeat(1000)}1${")".repeat(1000)}` },
    { name: "1000 minus signs", text: `${"- ".repeat(1000)}1` },
    { name: "1000 NOTs", text: `${"NOT ".repeat(1000)}1` },
    { name: "1000 nested calls", text: `${"abs(".repeat(1000)}1${")".repeat(1000)}` },
    { name: "3000 terms of +", text: Array.from({ length: 3000 }, (_, i) => `${i}`).join(" + ") },
    { name: "3000 terms of AND", text: Array.from({ length: 3000 }, (_, i) => `${i}`).join(" AND ") },
  ])("prints and reads back trees as deep as the parser takes ($name)", ({ text }) => {
    const tree = parse(text);
    for (const width of [Number.POSITIVE_INFINITY, 80]) {
      expect(JSON.stringify(stripSpans(parse(print(tree, width)))), text.slice(0, 20)).toBe(
        JSON.stringify(stripSpans(tree)),
      );
    }
  });
});
