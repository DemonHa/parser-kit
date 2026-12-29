// The execution check's fixtures (oracle-fixtures.ts), held to cases without a server.

import { describe, expect, it } from "vitest";
import { createMysqlGrammar } from "../../src/mysql/grammar";
import { fixturesOf } from "./oracle-fixtures";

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
