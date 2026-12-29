// The SQL Server query and view printer (T5a, T5b) through the shared runners
// (harness/): P1 (parses back to the same tree) and P2 (idempotent) at every
// width under each QUOTED_IDENTIFIER setting, P3 (the width-80 family golden,
// which pins every node kind, the subquery expressions included) and P4
// (every variant and field read), plus the cases the printer must get right
// on hand-built trees. The parity goldens are parity.test.ts's.

import { describe, expect, it } from "vitest";
import { NotPrintableError } from "../../src/shared/print/errors";
import { createSqlserverGrammar, type Expr, type Stmt } from "../../src/sqlserver/grammar";
import { createSqlserverPrinter } from "../../src/sqlserver/print";
import type { GroupItem, Query, SubqueryExpr, TableRef, ViewStmt } from "../../src/sqlserver/select";
import { type Case, familyGolden, idempotent, parsesBack, printedCoverage, WIDTHS } from "../harness/round-trip";
import { MODE_SETS, type ModeSetName, sqlserverStatements } from "../sqlserver-adapter";
import { SELECT_ON_ONLY, SELECT_PRINTER_CASES, SELECT_STATEMENTS } from "./select-corpus";

/** Every node kind the queries add; the type checker keeps the list complete. */
const KINDS: Record<
  Query["kind"] | TableRef["kind"] | GroupItem["kind"] | ViewStmt["kind"] | SubqueryExpr["kind"] | "assign" | "default",
  true
> = {
  select: true,
  setOperation: true,
  parenQuery: true,
  table: true,
  variable: true,
  derived: true,
  values: true,
  function: true,
  join: true,
  apply: true,
  parenJoin: true,
  pivot: true,
  unpivot: true,
  openjson: true,
  openxml: true,
  openquery: true,
  openrowset: true,
  fulltextTable: true,
  odbcJoin: true,
  expr: true,
  list: true,
  rollup: true,
  cube: true,
  groupingSets: true,
  createView: true,
  alterView: true,
  subquery: true,
  exists: true,
  inSubquery: true,
  quantified: true,
  assign: true,
  default: true,
};

const casesOf = (set: ModeSetName): Case<Stmt>[] => {
  const d = sqlserverStatements(MODE_SETS[set]);
  const sources = [...SELECT_STATEMENTS, ...(set === "default" ? SELECT_ON_ONLY : [])];
  return sources.flatMap((source) => d.parse(source).map((stmt) => ({ source, stmt })));
};

for (const set of Object.keys(MODE_SETS) as ModeSetName[]) {
  describe(`the SQL Server query printer, ${set}`, () => {
    const d = sqlserverStatements(MODE_SETS[set]);
    const cases = casesOf(set);

    it("has cases", () => {
      expect(cases.length).toBeGreaterThan(200);
    });

    for (const width of WIDTHS) {
      it(`P1: parses back to the same tree at width ${width}`, () => {
        expect(parsesBack(d, cases, { width })).toEqual([]);
      });
    }

    it("P2: printing what it printed gives the same text", () => {
      expect(idempotent(d, cases, WIDTHS)).toEqual([]);
    });

    it("P4: reads every variant and field of the trees it prints", () => {
      const report = printedCoverage(d, cases as Case<object>[], Object.keys(KINDS));
      expect({ kinds: report.kinds, fields: report.fields }).toEqual({ kinds: [], fields: [] });
    });
  });
}

/** The node kinds a tree holds, by walking it. */
const kindsIn = (value: unknown, into = new Set<string>()): Set<string> => {
  if (Array.isArray(value)) for (const v of value) kindsIn(v, into);
  else if (value !== null && typeof value === "object") {
    const kind = (value as { kind?: unknown }).kind;
    if (typeof kind === "string") into.add(kind);
    for (const v of Object.values(value)) kindsIn(v, into);
  }
  return into;
};

describe("the SQL Server query printer, default mode", () => {
  const d = sqlserverStatements();
  const pinned = SELECT_PRINTER_CASES.flatMap((source) => d.parse(source).map((stmt) => ({ source, stmt })));

  it("P3: pins the width-80 output of the printer cases", async () => {
    await expect(familyGolden(d, pinned)).toMatchFileSnapshot("../stringify.sqlserver.query.golden.sql");
  });

  it("P3 pins every node kind", () => {
    const seen = kindsIn(pinned.map(({ stmt }) => stmt));
    expect(Object.keys(KINDS).filter((kind) => !seen.has(kind))).toEqual([]);
  });

  const printer = createSqlserverPrinter();
  const grammar = createSqlserverGrammar();
  const print = (text: string) => printer.statements(grammar.statements.parse(text));
  const one = (text: string) => grammar.statements.parse(text)[0] as Query;

  it("keeps spellings as written", () => {
    expect(
      print(
        "select a from t inner join u on 1=1 left outer join v on 1=1 order by a offset 1 row fetch first 2 rows only",
      ),
    ).toBe(
      "SELECT a FROM t INNER JOIN u ON 1 = 1 LEFT OUTER JOIN v ON 1 = 1 ORDER BY a OFFSET 1 ROW FETCH FIRST 2 ROWS ONLY;",
    );
    expect(print("SELECT * FROM t (nolock) x, u WITH (INDEX = 1 nolock)")).toBe(
      "SELECT * FROM t (NOLOCK) x, u WITH (INDEX = 1 NOLOCK);",
    );
  });

  it("keeps an index number apart from an index named like one", () => {
    // oracle: hints: FORCESEEK with an index number
    expect(print("SELECT * FROM t WITH (FORCESEEK (1 (a)), INDEX(2, [3]), INDEX = [4], INDEX = 5)")).toBe(
      "SELECT * FROM t WITH (FORCESEEK(1 (a)), INDEX(2, [3]), INDEX = [4], INDEX = 5);",
    );
    expect(one("SELECT * FROM t WITH (INDEX(1)) JOIN u WITH (INDEX([1])) ON 1 = 1")).not.toEqual(
      one("SELECT * FROM t WITH (INDEX([1])) JOIN u WITH (INDEX(1)) ON 1 = 1"),
    );
  });

  it("brackets names a bare spelling would misread, and only those", () => {
    // oracle: names: a reserved table alias, bracketed
    expect(print("SELECT * FROM t AS [select]")).toBe("SELECT * FROM t AS [select];");
    // oracle: names: a non-reserved alias (status)
    expect(print("SELECT * FROM t status")).toBe("SELECT * FROM t status;");
    // oracle: join: a bare loop is an alias
    expect(print("SELECT * FROM t loop JOIN u ON 1 = 1")).toBe("SELECT * FROM t loop JOIN u ON 1 = 1;");
    // oracle: names: number-shaped names
    expect(print("SELECT * FROM [1a] AS [1e3]")).toBe("SELECT * FROM [1a] AS [1e3];");
  });

  it("parenthesises set operations by precedence on both sides", () => {
    const leaf = (n: string): Query => ({
      kind: "select",
      items: [{ kind: "expr", expr: { kind: "number", raw: n, span: SPAN }, span: SPAN }],
      span: SPAN,
    });
    const op = (o: "union" | "except" | "intersect", left: Query, right: Query): Query => ({
      kind: "setOperation",
      op: o,
      left,
      right,
      span: SPAN,
    });
    // A UNION under an INTERSECT on the left, and an EXCEPT under an EXCEPT on the right.
    expect(printer.stmt(op("intersect", op("union", leaf("1"), leaf("2")), leaf("3")))).toBe(
      "(SELECT 1 UNION SELECT 2) INTERSECT SELECT 3",
    );
    expect(printer.stmt(op("except", leaf("1"), op("union", leaf("2"), leaf("3"))))).toBe(
      "SELECT 1 EXCEPT (SELECT 2 UNION SELECT 3)",
    );
    // A tighter operand needs none.
    expect(printer.stmt(op("union", leaf("1"), op("intersect", leaf("2"), leaf("3"))))).toBe(
      "SELECT 1 UNION SELECT 2 INTERSECT SELECT 3",
    );
    expect(grammar.statements.parse("SELECT 1 UNION SELECT 2 INTERSECT SELECT 3")[0]).toMatchObject({
      op: "union",
      right: { op: "intersect" },
    });
    expect(one("(SELECT 1) UNION SELECT 2")).toMatchObject({ left: { kind: "parenQuery" } });
  });

  it("parenthesises a join on the right of CROSS JOIN or APPLY", () => {
    const table = (n: string): TableRef => ({ kind: "table", name: [n], span: SPAN });
    const inner: TableRef = {
      kind: "join",
      type: "inner",
      left: table("b"),
      right: table("c"),
      on: {
        kind: "binary",
        op: "=",
        left: { kind: "number", raw: "1", span: SPAN },
        right: { kind: "number", raw: "1", span: SPAN },
        span: SPAN,
      },
      span: SPAN,
    };
    const from = (ref: TableRef): Query => ({
      kind: "select",
      items: [{ kind: "star", qualifier: [], span: SPAN }],
      from: [ref],
      span: SPAN,
    });
    expect(printer.stmt(from({ kind: "join", type: "cross", left: table("a"), right: inner, span: SPAN }))).toBe(
      "SELECT * FROM a CROSS JOIN (b JOIN c ON 1 = 1)",
    );
    expect(printer.stmt(from({ kind: "apply", type: "outer", left: table("a"), right: inner, span: SPAN }))).toBe(
      "SELECT * FROM a OUTER APPLY (b JOIN c ON 1 = 1)",
    );
    // A qualified join's right side reads back as written: its own ON comes first.
    expect(printer.stmt(from({ ...inner, left: table("a"), right: { ...inner } }))).toBe(
      "SELECT * FROM a JOIN b JOIN c ON 1 = 1 ON 1 = 1",
    );
  });

  it("refuses T5b trees no spelling reads back", () => {
    const table = (n: string): TableRef => ({ kind: "table", name: [n], span: SPAN });
    const one: Expr = { kind: "number", raw: "1", span: SPAN };
    const on: Expr = { kind: "binary", op: "=", left: one, right: one, span: SPAN };
    const pivot = (source: TableRef): TableRef => ({
      kind: "pivot",
      source,
      aggregate: ["SUM"],
      args: [["a"]],
      column: ["b"],
      values: [["1"]],
      alias: { name: "p" },
      span: SPAN,
    });
    const join: TableRef = { kind: "join", type: "left", left: table("t"), right: table("u"), on, span: SPAN };
    const from = (ref: TableRef): Query => ({
      kind: "select",
      items: [{ kind: "star", qualifier: [], span: SPAN }],
      from: [ref],
      span: SPAN,
    });
    const refused = (ref: TableRef) => expect(() => printer.stmt(from(ref))).toThrow(NotPrintableError);
    // oracle: pivot: parenthesised APPLY right side
    refused({ kind: "apply", type: "cross", left: table("t"), right: pivot(table("u")), span: SPAN });
    // oracle: pivot: parenthesised CROSS JOIN right
    refused({ kind: "join", type: "cross", left: table("t"), right: pivot(table("u")), span: SPAN });
    // oracle: pivot: alone in parentheses
    refused({ kind: "parenJoin", join: pivot(table("t")), span: SPAN });
    // oracle: pivot: last in parentheses
    refused({ kind: "parenJoin", join: pivot(join), span: SPAN });
    // oracle: oj: a table
    refused({ kind: "odbcJoin", join: table("t"), span: SPAN });
    // oracle: oj: CROSS JOIN
    refused({
      kind: "odbcJoin",
      join: { kind: "join", type: "cross", left: table("t"), right: table("u"), span: SPAN },
      span: SPAN,
    });
    // oracle: oj: an APPLY
    refused({
      kind: "odbcJoin",
      join: { kind: "apply", type: "cross", left: table("t"), right: table("u"), span: SPAN },
      span: SPAN,
    });
    // oracle: oj: a PIVOT last
    refused({ kind: "odbcJoin", join: pivot(join), span: SPAN });
    // oracle: oj: a parenthesised join outermost
    refused({ kind: "odbcJoin", join: { kind: "parenJoin", join, span: SPAN }, span: SPAN });
    // oracle: system_time: a legacy hint after it
    refused({
      ...table("t"),
      systemTime: { form: "all" },
      hints: { hints: [{ name: "nolock" }], legacy: true },
    } as TableRef);
    // oracle: check: tablesample: a legacy hint after it (480)
    refused({
      ...table("t"),
      alias: { name: "x" },
      sample: { size: one },
      hints: { hints: [{ name: "nolock" }], legacy: true },
    } as TableRef);
    // A qualified join's right side may be a PIVOT: printed bare before its ON.
    // oracle: pivot: a join's right side, before ON
    expect(printer.stmt(from({ ...join, type: "inner", right: pivot(table("u")) }))).toBe(
      "SELECT * FROM t JOIN u PIVOT (SUM(a) FOR b IN ([1])) p ON 1 = 1",
    );
  });

  it("brackets a function named like a row source, and a CTE named xmlnamespaces", () => {
    // oracle: openjson: bracketed is a function call
    expect(print("SELECT * FROM [OPENJSON](N'[1]')")).toBe("SELECT * FROM [OPENJSON](N'[1]');");
    // oracle: openjson: a bracketed table name and a legacy hint
    expect(print("SELECT * FROM [openjson] (nolock) x")).toBe("SELECT * FROM [openjson] (NOLOCK) x;");
    // oracle: openjson: a qualified bracketed table name and a legacy hint
    expect(print("SELECT * FROM dbo.[openjson] (nolock)")).toBe("SELECT * FROM dbo.[openjson] (NOLOCK);");
    // oracle: openjson: qualified and bracketed is a function call
    expect(print("SELECT * FROM dbo.[OPENJSON](N'[1]')")).toBe("SELECT * FROM dbo.[OPENJSON](N'[1]');");
    // oracle: xmlnamespaces: a bracketed CTE, bare use
    expect(print("WITH [xmlnamespaces] AS (SELECT 1 a) SELECT * FROM xmlnamespaces")).toBe(
      "WITH [xmlnamespaces] AS (SELECT 1 a) SELECT * FROM xmlnamespaces;",
    );
  });

  it("keeps OPTION before or after FOR as written", () => {
    // oracle: option: before FOR XML
    expect(print("SELECT a FROM t OPTION (RECOMPILE) FOR XML RAW, TYPE")).toBe(
      "SELECT a FROM t OPTION (RECOMPILE) FOR XML RAW, TYPE;",
    );
    // oracle: option: after FOR XML
    expect(print("SELECT a FROM t FOR XML RAW OPTION (RECOMPILE)")).toBe(
      "SELECT a FROM t FOR XML RAW OPTION (RECOMPILE);",
    );
  });

  it("brackets a lone function argument spelled like a table hint", () => {
    // oracle: hints: a bracketed word is an argument
    expect(print("SELECT * FROM t ([NOLOCK])")).toBe("SELECT * FROM t([NOLOCK]);");
    // oracle: hints: a hint with arguments in parentheses is a function's argument
    expect(print("SELECT * FROM f(spatial_window_max_cells)")).toBe("SELECT * FROM f(spatial_window_max_cells);");
    // oracle: hints: a bracketed hint word among arguments
    expect(print("SELECT * FROM f([nolock], 1)")).toBe("SELECT * FROM f(nolock, 1);");
  });

  it("prints a set operand's own ORDER BY bare after it", () => {
    // oracle: set: a middle operand's ORDER BY in a derived table
    expect(print("SELECT * FROM (SELECT 1 a UNION SELECT TOP 1 a FROM t ORDER BY a UNION SELECT 2) x")).toBe(
      "SELECT * FROM (SELECT 1 a UNION SELECT TOP 1 a FROM t ORDER BY a UNION SELECT 2) x;",
    );
  });

  it("prints a subquery TOP without doubled parentheses", () => {
    expect(print("SELECT TOP (SELECT 1) a FROM t")).toBe("SELECT TOP (SELECT 1) a FROM t;");
  });

  it("breaks a long query one clause per line", () => {
    const text = printer.statements(
      grammar.statements.parse(
        "SELECT a, b FROM dbo.t AS x JOIN dbo.u AS y ON x.a = y.a WHERE x.b > 10 GROUP BY a, b ORDER BY a",
      ),
      { width: 40 },
    );
    expect(text).toBe(
      [
        "SELECT a, b",
        "FROM",
        "  dbo.t AS x",
        "  JOIN dbo.u AS y",
        "    ON x.a = y.a",
        "WHERE x.b > 10",
        "GROUP BY a, b",
        "ORDER BY a;",
      ].join("\n"),
    );
  });
});

const SPAN = { start: { row: 1, col: 0 }, end: { row: 1, col: 0 } } as const;
