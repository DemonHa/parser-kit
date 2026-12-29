// The naming rule the SQLite oracle compares result columns by (column-names.ts,
// plan §3.3 check 1), pinned without an engine: SQLite names an unaliased
// column by its source text unless it is a bare column reference, so only
// aliased items, bare references and stars over tables are compared. The
// named case is `(a) + (b)`, which printing renames `a + b`.

import { describe, expect, it } from "vitest";
import { createSqliteGrammar, type Statement } from "../../src/sqlite/grammar";
import { createSqlitePrinter } from "../../src/sqlite/print";
import { allStable, comparableNames, comparableReturning } from "./column-names";

const query = (text: string) =>
  (createSqliteGrammar().statement.parse(text) as Extract<Statement, { kind: "select" }>).query;

describe("the result-column naming rule", () => {
  it("compares no name of an unaliased expression: `(a) + (b)` prints as `a + b`", () => {
    const q = query("select (a) + (b) from t");
    expect(createSqlitePrinter().stmt({ kind: "select", query: q, span: q.span })).toBe("SELECT a + b FROM t");
    expect(comparableNames(q, ["(a) + (b)"])).toEqual([null]);
    expect(allStable(q)).toBe(false);
  });

  it("compares aliased items and bare column references, quoted or not", () => {
    const q = query('select a, t.b, main.t.c, "a", [b], (a) + (b) as s, 1 x from t');
    expect(comparableNames(q, ["a", "b", "c", "a", "b", "s", "x"])).toEqual(["a", "b", "c", "a", "b", "s", "x"]);
    expect(allStable(q)).toBe(true);
  });

  it("compares no name of a COLLATE, a literal, a call or a subquery without an alias", () => {
    const q = query("select a collate nocase, 1, abs(a), (select 1), a from t");
    expect(comparableNames(q, ["a collate nocase", "1", "abs(a)", "(select 1)", "a"])).toEqual([
      null,
      null,
      null,
      null,
      "a",
    ]);
  });

  it("compares a star's names over tables only: a subquery or CTE names its own columns by their text", () => {
    expect(comparableNames(query("select * from t, u"), ["a", "b"])).toEqual(["a", "b"]);
    expect(comparableNames(query("select t.* from t join (u) on 1"), ["a"])).toEqual(["a"]);
    expect(comparableNames(query("select * from (select a + 1 from t)"), ["a + 1"])).toEqual([null]);
    expect(comparableNames(query("select * from ((select 1))"), ["1"])).toEqual([null]);
    expect(comparableNames(query("with c as (select 1) select * from c"), ["1"])).toEqual([null]);
  });

  it("compares no name when a star stands among unstable items: the star's width isn't known", () => {
    expect(comparableNames(query("select *, a + 1 from t"), ["a", "b", "c", "a + 1"])).toEqual([
      null,
      null,
      null,
      null,
    ]);
  });

  it("takes a compound's names from its first SELECT, and a VALUES query's as they are", () => {
    expect(comparableNames(query("select a from t union select b + 1 from u"), ["a"])).toEqual(["a"]);
    expect(comparableNames(query("select a + 1 from t union select b from u"), ["a + 1"])).toEqual([null]);
    expect(comparableNames(query("values (1, 2)"), ["column1", "column2"])).toEqual(["column1", "column2"]);
  });

  it("holds RETURNING (L6) to the same rule: a star over the target is stable, `(a) + (b)` isn't", () => {
    const returning = (text: string) => {
      const stmt = createSqliteGrammar().statement.parse(text) as Extract<Statement, { kind: "delete" }>;
      return stmt.returning!;
    };
    expect(comparableReturning(returning("delete from t returning *, a, b as x"), ["a", "b", "c", "a", "x"])).toEqual([
      "a",
      "b",
      "c",
      "a",
      "x",
    ]);
    expect(comparableReturning(returning("delete from t returning (a) + (b), a"), ["(a) + (b)", "a"])).toEqual([
      null,
      "a",
    ]);
    // A star among unstable items: its width isn't known, so no name is compared.
    expect(comparableReturning(returning("delete from t returning *, a + 1"), ["a", "b", "c", "a + 1"])).toEqual([
      null,
      null,
      null,
      null,
    ]);
  });
});
