// The oracle's precedence check without an engine: the matrix covers every
// operator in the grammar's table, every text parses, and the span wrapper
// shows the parser's grouping.

import { describe, expect, it } from "vitest";
import { BINARY_BP, createSqliteGrammar } from "../../src/sqlite/grammar";
import { MATRIX_OPS, precedenceMatrix, wrapBySpans } from "./precedence-matrix";

const parse = (text: string) => createSqliteGrammar().expression.parse(text);

describe("the SQLite precedence matrix", () => {
  it("pairs every operator of the grammar's table with every other", () => {
    for (const op of Object.keys(BINARY_BP))
      expect(
        MATRIX_OPS.map((o) => o.name),
        op,
      ).toContain(op);
    const matrix = precedenceMatrix();
    expect(matrix).toHaveLength(MATRIX_OPS.length * MATRIX_OPS.filter((op) => !op.prefix).length);
    expect(new Set(matrix.map(({ text }) => text)).size).toBe(matrix.length);
  });

  it("parses every text", () => {
    const failures = precedenceMatrix().filter(({ text }) => {
      try {
        parse(text);
        return false;
      } catch {
        return true;
      }
    });
    expect(failures).toEqual([]);
  });

  it("wraps every operand the parser read by its span", () => {
    const wrap = (text: string) => wrapBySpans(text, parse(text));
    expect(wrap("a + b * c")).toBe("((a) + ((b) * (c)))");
    expect(wrap("NOT a = b")).toBe("(NOT ((a) = (b)))");
    expect(wrap("(a) + b")).toBe("(((a)) + (b))");
    expect(wrap("a LIKE b ESCAPE c = d")).toBe("(((a) LIKE (b) ESCAPE (c)) = (d))");
    expect(wrap("abs(a) COLLATE x IN t")).toBe("(((abs((a))) COLLATE x) IN t)");
    expect(wrap("CAST(a AS int) IN f(b)")).toBe("((CAST((a) AS int)) IN f((b)))");
    expect(wrap("RAISE(ABORT, m)")).toBe("(RAISE(ABORT, (m)))");
    expect(wrapBySpans("RAISE(ABORT, m)", parse("RAISE(ABORT, m)"), false)).toBe("(RAISE(ABORT, m))");
  });
});
