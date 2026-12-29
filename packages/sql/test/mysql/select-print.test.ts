// The MySQL query printer through the shared runners (harness/): P1 (parses
// back to the same tree) and P2 (idempotent) at every width under each mode set
// in the matrix, P3 (the width-80 family golden) and P4 (every variant and
// field read). The parity goldens are pinned with the expressions' in
// expression-print.test.ts, one test per file.

import { describe, expect, it } from "vitest";
import { createMysqlGrammar, type Expr } from "../../src/mysql/grammar";
import { createMysqlPrinter } from "../../src/mysql/print";
import type { FrameBound, Into, JsonTableColumn, Locking, Over, QueryBody, TableRef } from "../../src/mysql/select";
import { familyGolden, idempotent, parsesBack, printedCoverage, WIDTHS } from "../harness/round-trip";
import { mysqlStatements } from "../mysql-adapter";
import { MODE_SETS, type ModeSetName } from "./expression-corpus";
import { MALFORMED_QUERIES, QUERIES, QUERY_PRINTER_CASES } from "./select-corpus";

type QueryKind =
  | "query"
  | "default"
  | QueryBody["kind"]
  | TableRef["kind"]
  | Into["kind"]
  | Locking["kind"]
  | JsonTableColumn["kind"]
  | Over["kind"]
  | FrameBound["kind"]
  | Extract<Expr["kind"], "subquery" | "exists" | "inQuery" | "quantified" | "windowCall">;

/** Every query-tree variant; the type checker keeps the list complete. */
const KINDS: Record<QueryKind, true> = {
  query: true,
  default: true,
  select: true,
  setOp: true,
  tableQuery: true,
  values: true,
  parenQuery: true,
  table: true,
  derived: true,
  jsonTable: true,
  join: true,
  parens: true,
  oj: true,
  dual: true,
  vars: true,
  outfile: true,
  dumpfile: true,
  for: true,
  lockInShareMode: true,
  ordinality: true,
  path: true,
  nested: true,
  windowName: true,
  windowSpec: true,
  unboundedPreceding: true,
  unboundedFollowing: true,
  currentRow: true,
  preceding: true,
  following: true,
  subquery: true,
  exists: true,
  inQuery: true,
  quantified: true,
  windowCall: true,
};

const casesOf = (set: ModeSetName) => {
  const d = mysqlStatements(MODE_SETS[set]);
  return { d, cases: QUERIES[set].map((source) => ({ source, stmt: d.parse(source)[0]! })) };
};

for (const set of Object.keys(MODE_SETS) as ModeSetName[]) {
  describe(`the MySQL query printer, ${set}`, () => {
    const { d, cases } = casesOf(set);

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
  });
}

describe("the MySQL query printer, default mode", () => {
  const { d, cases } = casesOf("default");

  it("P4: reads every variant and field of the trees it prints", () => {
    expect(printedCoverage(d, cases, Object.keys(KINDS))).toEqual({ kinds: [], fields: [] });
  });

  it("P3: pins the width-80 output of the queries", async () => {
    await expect(familyGolden(d, cases)).toMatchFileSnapshot("../stringify.mysql.select.golden.sql");
  });

  it("refuses every malformed query", () => {
    const parsed = MALFORMED_QUERIES.filter((source) => {
      try {
        createMysqlGrammar().statements.parse(source);
        return true;
      } catch {
        return false;
      }
    });
    expect(parsed).toEqual([]);
  });

  it("prints every printer case", () => {
    expect(QUERY_PRINTER_CASES.filter((source) => !QUERIES.default.includes(source))).toEqual([]);
  });

  it("prints LIMIT's comma form as written, so placeholders keep their order", () => {
    const print = (text: string) => createMysqlPrinter().stmt(createMysqlGrammar().statement.parse(text));
    // oracle: limit: LIMIT two placeholders
    expect(print("SELECT a FROM t LIMIT ?, ?")).toBe("SELECT `a` FROM `t` LIMIT ?, ?");
    expect(print("SELECT a FROM t LIMIT ? OFFSET ?")).toBe("SELECT `a` FROM `t` LIMIT ? OFFSET ?");
  });

  it("keeps a query's spellings as written", () => {
    const print = (text: string) => createMysqlPrinter().stmt(createMysqlGrammar().statement.parse(text));
    expect(print("SELECT a x FROM t AS y INNER JOIN u CROSS JOIN u AS v LEFT OUTER JOIN t AS w USING (a)")).toBe(
      "SELECT `a` `x` FROM `t` AS `y` INNER JOIN `u` CROSS JOIN `u` AS `v` LEFT OUTER JOIN `t` AS `w` USING (`a`)",
    );
    expect(print("SELECT 1 UNION DISTINCT SELECT 2 FROM t USE KEY (i)")).toBe(
      "SELECT 1 UNION DISTINCT SELECT 2 FROM `t` USE KEY (`i`)",
    );
    // The digest's own folds: DISTINCTROW is DISTINCT, SOME is ANY.
    expect(print("SELECT DISTINCTROW a FROM t WHERE a = SOME (SELECT a FROM u)")).toBe(
      "SELECT DISTINCT `a` FROM `t` WHERE `a` = ANY (SELECT `a` FROM `u`)",
    );
  });

  it("prints a window call's qualified argument whole", () => {
    const print = (text: string) => createMysqlPrinter().stmt(createMysqlGrammar().statement.parse(text));
    expect(print("SELECT LEAD(t.a, 1) OVER () FROM t")).toBe("SELECT LEAD(`t`.`a`, 1) OVER () FROM `t`");
    expect(print("SELECT NTH_VALUE(db.t.a, 2) OVER () FROM db.t")).toBe(
      "SELECT NTH_VALUE(`db`.`t`.`a`, 2) OVER () FROM `db`.`t`",
    );
  });

  it("prints NTH_VALUE's simple expression and OF's .* so they read back", () => {
    const print = (text: string) => createMysqlPrinter().stmt(createMysqlGrammar().statement.parse(text));
    expect(print("SELECT NTH_VALUE(a, (1 + 1)) OVER () FROM t")).toBe(
      "SELECT NTH_VALUE(`a`, (1 + 1)) OVER () FROM `t`",
    );
    expect(print("SELECT a FROM t FOR UPDATE OF t.*, oracle.u.*")).toBe(
      "SELECT `a` FROM `t` FOR UPDATE OF `t`.*, `oracle`.`u`.*",
    );
  });

  it("prints qualify as a derived table's alias quoted, so 8.4 reads it as one too", () => {
    const print = (text: string) => createMysqlPrinter().stmt(createMysqlGrammar().statement.parse(text));
    expect(print("SELECT 1 FROM (SELECT 1 a) qualify (b) WHERE 1")).toBe(
      "SELECT 1 FROM (SELECT 1 `a`) `qualify` (`b`) WHERE 1",
    );
  });

  it("keeps a string alias without AS apart from an item that ends in a string", () => {
    // MySQL joins adjacent strings, so `'x' 'y'` would be one item, 'xy'.
    const print = (text: string) => createMysqlPrinter().stmt(createMysqlGrammar().statement.parse(text));
    // oracle: items: a string alias after a parenthesised string
    expect(print("SELECT ('x') 'y'")).toBe("SELECT ('x') 'y'");
    // oracle: items: a string alias after a parenthesised LIKE
    expect(print("SELECT (a LIKE 'x') 'y' FROM t")).toBe("SELECT (`a` LIKE 'x') 'y' FROM `t`");
    expect(print("SELECT (- 'x') 'y'")).toBe("SELECT (-'x') 'y'");
    expect(print("SELECT a 'y' FROM t")).toBe("SELECT `a` 'y' FROM `t`");
    expect(print("SELECT 'x' AS 'y'")).toBe("SELECT 'x' AS 'y'");
  });

  it("prints nested items with string aliases in time", () => {
    // Each item's check for a trailing string lays out the doc it then prints, so nesting doesn't double the work.
    const text = `SELECT ${"(SELECT ".repeat(30)}1${") 'y'".repeat(30)}`;
    const stmt = createMysqlGrammar().statement.parse(text);
    const begin = performance.now();
    createMysqlPrinter().stmt(stmt);
    expect(performance.now() - begin).toBeLessThan(2000);
  });

  it("prints export options and JSON_TABLE's literals as written", () => {
    const print = (text: string) => createMysqlPrinter().stmt(createMysqlGrammar().statement.parse(text));
    expect(print("SELECT 1 INTO OUTFILE 'f' FIELDS TERMINATED BY 0x2c LINES TERMINATED BY x'0d0a'")).toBe(
      "SELECT 1 INTO OUTFILE 'f' FIELDS TERMINATED BY 0x2c LINES TERMINATED BY X'0d0a'",
    );
    expect(
      print("SELECT * FROM JSON_TABLE('[]', N'$' COLUMNS (a INT PATH _utf8mb4'$' DEFAULT -1 ON EMPTY)) AS j"),
    ).toBe("SELECT * FROM JSON_TABLE('[]', N'$' COLUMNS (`a` INT PATH _utf8mb4'$' DEFAULT -1 ON EMPTY)) AS `j`");
  });

  it("adds parentheses only where a built tree needs them", () => {
    const grammar = createMysqlGrammar();
    const printer = createMysqlPrinter();
    // Parsed parentheses print as written, none added: a 3954 row's INTO stays in place.
    // oracle: check: in a first operand (3954)
    expect(printer.stmt(grammar.statement.parse("SELECT 1 INTO @x UNION SELECT 2"))).toBe(
      "SELECT 1 INTO @x UNION SELECT 2",
    );
    // A UNION built as an INTERSECT's right operand needs them.
    const union = grammar.statement.parse("SELECT 1 UNION SELECT 2");
    const one = grammar.statement.parse("SELECT 3");
    if (union.kind !== "query" || one.kind !== "query") throw new Error("expected queries");
    const built = {
      ...one,
      body: { kind: "setOp" as const, op: "intersect" as const, left: one.body, right: union.body, span: one.span },
    };
    const printed = printer.stmt(built);
    expect(printed).toBe("SELECT 3 INTERSECT (SELECT 1 UNION SELECT 2)");
    expect(grammar.statement.parse(printed)).toMatchObject({
      body: { op: "intersect", right: { kind: "parenQuery" } },
    });
  });
});
