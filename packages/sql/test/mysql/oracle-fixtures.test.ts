// The oracle's server-free decisions (oracle-fixtures.ts), held to cases without a server.

import { describe, expect, it } from "vitest";
import { createMysqlGrammar } from "../../src/mysql/grammar";
import type { Query } from "../../src/mysql/select";
import { classOfRefusal, fixturesOf, holdsPlaceholder, orderFixed, unrunnable } from "./oracle-fixtures";

const of = (text: string) => fixturesOf(createMysqlGrammar().statement.parse(text));
const U = "CREATE TABLE u (b INT PRIMARY KEY)";

describe("the execution check's fixtures", () => {
  it("make u for a statement that names it anywhere", () => {
    expect(of("CREATE TABLE t (a INT REFERENCES u (b))")).toEqual({ fixtures: [U], table: "t" });
    expect(of("CREATE TABLE t (a INT, FOREIGN KEY (a) REFERENCES u (b))")).toEqual({ fixtures: [U], table: "t" });
    expect(of("CREATE TABLE t LIKE u")).toEqual({ fixtures: [U], table: "t" });
    expect(of("CREATE TABLE t AS SELECT b FROM u")).toEqual({ fixtures: [U], table: "t" });
    expect(of("CREATE TABLE t AS TABLE u")).toEqual({ fixtures: [U], table: "t" });
    expect(of("CREATE TABLE t AS SELECT 1 AS a FROM DUAL WHERE EXISTS (SELECT b FROM u)")).toEqual({
      fixtures: [U],
      table: "t",
    });
    expect(of("CREATE TABLE t (a INT)")).toEqual({ fixtures: [], table: "t" });
  });

  it("have no target for a query, which the execution check doesn't run", () => {
    expect(of("SELECT a FROM t")).toBeNull();
    expect(of("SELECT b FROM u")).toBeNull();
  });
});

const q = (text: string) => createMysqlGrammar().statement.parse(text) as Query;
const why = (text: string) => unrunnable(q(text), new Set(["rand"]));

describe("the result check's choices", () => {
  it("sends a text to PREPARE alone only when the lexer reads a placeholder in it", () => {
    expect(holdsPlaceholder("SELECT a FROM t LIMIT ?", "DEFAULT")).toBe(true);
    expect(holdsPlaceholder("SELECT /*!50000 ? */", "DEFAULT")).toBe(true);
    // A `?` in a string, a quoted name or a comment is no placeholder: the row keeps its digest check.
    expect(holdsPlaceholder("SELECT '?'", "DEFAULT")).toBe(false);
    expect(holdsPlaceholder('SELECT "?"', "ANSI_QUOTES")).toBe(false);
    expect(holdsPlaceholder("SELECT `?`", "DEFAULT")).toBe(false);
    expect(holdsPlaceholder("SELECT 1 -- ?", "DEFAULT")).toBe(false);
    expect(holdsPlaceholder("SELECT 1 /* ? */", "DEFAULT")).toBe(false);
    // A text the lexer refuses goes to the digest, which classes it.
    expect(holdsPlaceholder("SELECT 'unterminated ?", "DEFAULT")).toBe(false);
  });

  it("classes a PREPARE refusal, and refuses to class one that can't be prepared", () => {
    expect(classOfRefusal(1064, "x")).toEqual({ status: "rejected" });
    expect(classOfRefusal(1248, "x")).toEqual({ status: "invalid", errno: 1248 });
    expect(() => classOfRefusal(1295, "x")).toThrow(/can't be prepared/);
  });

  it("compares a window only where each row's value is fixed", () => {
    expect(why("SELECT a, ROW_NUMBER() OVER (ORDER BY a) FROM t")).toBeNull();
    expect(why("SELECT a, SUM(a) OVER () FROM t")).toBeNull();
    expect(why("SELECT a, RANK() OVER () FROM t")).toBeNull();
    // A named window resolves through WINDOW, and through a window built on it.
    expect(why("SELECT a, LAG(a) OVER w FROM t WINDOW w AS (ORDER BY a)")).toBeNull();
    expect(why("SELECT a, LAG(a) OVER (w ROWS UNBOUNDED PRECEDING) FROM t WINDOW w AS (ORDER BY a)")).toBeNull();
    const unfixed = "a window over an unfixed order";
    expect(why("SELECT a, ROW_NUMBER() OVER () FROM t")).toBe(unfixed);
    expect(why("SELECT a, LAG(a) OVER w FROM t WINDOW w AS (ORDER BY b)")).toBe(unfixed);
    expect(why("SELECT a, LAG(a) OVER w FROM t WINDOW w AS ()")).toBe(unfixed);
    // Over a join, `a` repeats: ties.
    expect(why("SELECT t.a, ROW_NUMBER() OVER (ORDER BY t.a) FROM t JOIN u ON 1")).toBe(unfixed);
    expect(why("SELECT a, SUM(a) OVER (ROWS 1 PRECEDING) FROM t")).toBe(unfixed);
  });

  it("skips what can't be compared, and orders only by every output position", () => {
    expect(why("SELECT RAND() FROM t")).toBe("a volatile call");
    expect(why("SELECT a INTO @x FROM t")).toBe("INTO");
    expect(why("SELECT a FROM t LIMIT 1")).toBe("LIMIT without a fixed order");
    expect(why("SELECT a FROM t ORDER BY 1 LIMIT 1")).toBeNull();
    expect(orderFixed(q("SELECT a, b FROM t ORDER BY 1, 2"))).toBe(true);
    expect(orderFixed(q("SELECT a, b FROM t ORDER BY 1"))).toBe(false);
    expect(orderFixed(q("SELECT a FROM t UNION SELECT a FROM u ORDER BY 1"))).toBe(true);
    expect(orderFixed(q("SELECT a FROM t ORDER BY a"))).toBe(false);
  });
});
