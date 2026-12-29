// The MySQL expression printer through the shared runners (harness/): P1 (parses
// back to the same tree) and P2 (idempotent) at every width under each mode set
// in the matrix, P3 (the width-80 family golden), P4 (every variant and field
// read), and the parity goldens (every AST, spans included, and every
// diagnostic). Cross-mode printing has its own test (cross-mode.test.ts).

import { stripSpans } from "@parser-kit/core";
import { describe, expect, it } from "vitest";
import type { Expr, ExprKind } from "../../src/mysql/grammar";
import { createMysqlGrammar } from "../../src/mysql/grammar";
import { createMysqlPrinter } from "../../src/mysql/print";
import { parityAst, parityDiagnostics, serialise } from "../harness/parity";
import { type Case, familyGolden, idempotent, parsesBack, printedCoverage, WIDTHS } from "../harness/round-trip";
import { mysqlExpressions, mysqlStatements } from "../mysql-adapter";
import { ACCOUNTS, MALFORMED_ACCOUNTS } from "./accounts-corpus";
import { DDL, MALFORMED_DDL } from "./ddl-corpus";
import { DML, MALFORMED_DML } from "./dml-corpus";
import { EXPRESSIONS, MALFORMED, MODE_SETS, type ModeSetName, PRINTER_CASES } from "./expression-corpus";
import { HAND_ROWS } from "./expression-rows";
import { MALFORMED_QUERIES, QUERIES } from "./select-corpus";
import { MALFORMED_SESSION, SESSION } from "./session-corpus";
import { MALFORMED_STATEMENTS, STATEMENTS } from "./tables-corpus";

/** The `expr` rows' texts, which the servers answer (`pnpm oracle:mysql`). */
const EXPR_ROW_TEXTS = new Set(HAND_ROWS.map((row) => row.expr));

const SPAN = { start: { row: 1, col: 0 }, end: { row: 1, col: 0 } };

/** Every expression variant; the type checker keeps the list complete. */
const KINDS: Record<ExprKind, true> = {
  name: true,
  star: true,
  number: true,
  string: true,
  hexString: true,
  bitString: true,
  bool: true,
  null: true,
  temporal: true,
  param: true,
  userVar: true,
  sysVar: true,
  assign: true,
  binary: true,
  unary: true,
  binaryCast: true,
  collate: true,
  concat: true,
  between: true,
  in: true,
  like: true,
  memberOf: true,
  isNull: true,
  isTruth: true,
  jsonExtract: true,
  interval: true,
  row: true,
  case: true,
  cast: true,
  convert: true,
  call: true,
  niladic: true,
  aggregate: true,
  trim: true,
  substring: true,
  position: true,
  extract: true,
  char: true,
  dateAdd: true,
  timestampAdd: true,
  getFormat: true,
  weightString: true,
  match: true,
  valuesOf: true,
  subquery: true,
  exists: true,
  inQuery: true,
  quantified: true,
  windowCall: true,
};

const casesOf = (set: ModeSetName) => {
  const d = mysqlExpressions(MODE_SETS[set]);
  return { d, cases: EXPRESSIONS[set].map((source) => ({ source, stmt: d.parse(source)[0]! })) };
};

for (const set of Object.keys(MODE_SETS) as ModeSetName[]) {
  describe(`the MySQL expression printer, ${set}`, () => {
    const { d, cases } = casesOf(set);

    it("has cases", () => {
      expect(cases.length).toBeGreaterThan(100);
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
      // `concat` exists only where `||` concatenates; the cross-mode test prints it elsewhere.
      const kinds = [
        ...Object.keys(KINDS).filter((kind) => kind !== "concat" || set === "ANSI_QUOTES,PIPES_AS_CONCAT"),
        "castType",
      ];
      expect(printedCoverage(d, cases, kinds)).toEqual({ kinds: [], fields: [] });
    });
  });
}

describe("the MySQL expression printer, default mode", () => {
  const { d, cases } = casesOf("default");

  it("P3: pins the width-80 output of the printer cases", async () => {
    const pinned = cases.filter(({ source }) => PRINTER_CASES.includes(source));
    await expect(familyGolden(d, pinned)).toMatchFileSnapshot("../stringify.mysql.expr.golden.sql");
  });

  // The expressions' entries, then the statements' (tables, queries, DML, session, DDL, accounts): one test per golden file.
  it("pins every AST, spans included", async () => {
    const expressions = parityAst(d, EXPRESSIONS.default);
    const statements = parityAst(mysqlStatements([]), STATEMENTS.default);
    const queries = parityAst(mysqlStatements([]), QUERIES.default);
    const dml = parityAst(mysqlStatements([]), DML.default);
    const session = parityAst(mysqlStatements([]), SESSION.default);
    const ddl = parityAst(mysqlStatements([]), DDL.default);
    const accounts = parityAst(mysqlStatements([]), ACCOUNTS.default);
    expect([
      ...expressions.failures,
      ...statements.failures,
      ...queries.failures,
      ...dml.failures,
      ...session.failures,
      ...ddl.failures,
      ...accounts.failures,
    ]).toEqual([]);
    const text = serialise([
      ...JSON.parse(expressions.text),
      ...JSON.parse(statements.text),
      ...JSON.parse(queries.text),
      ...JSON.parse(dml.text),
      ...JSON.parse(session.text),
      ...JSON.parse(ddl.text),
      ...JSON.parse(accounts.text),
    ]);
    await expect(text).toMatchFileSnapshot("../parity.mysql.ast.golden.json");
  });

  it("pins every diagnostic", async () => {
    const expressions = parityDiagnostics(d, MALFORMED);
    const statements = parityDiagnostics(mysqlStatements([]), MALFORMED_STATEMENTS);
    const queries = parityDiagnostics(mysqlStatements([]), MALFORMED_QUERIES);
    const dml = parityDiagnostics(mysqlStatements([]), MALFORMED_DML);
    const session = parityDiagnostics(mysqlStatements([]), MALFORMED_SESSION);
    const ddl = parityDiagnostics(mysqlStatements([]), MALFORMED_DDL);
    const accounts = parityDiagnostics(mysqlStatements([]), MALFORMED_ACCOUNTS);
    expect([
      ...expressions.failures,
      ...statements.failures,
      ...queries.failures,
      ...dml.failures,
      ...session.failures,
      ...ddl.failures,
      ...accounts.failures,
    ]).toEqual([]);
    const text = serialise([
      ...JSON.parse(expressions.text),
      ...JSON.parse(statements.text),
      ...JSON.parse(queries.text),
      ...JSON.parse(dml.text),
      ...JSON.parse(session.text),
      ...JSON.parse(ddl.text),
      ...JSON.parse(accounts.text),
    ]);
    await expect(text).toMatchFileSnapshot("../parity.mysql.diagnostics.golden.json");
  });

  it("refuses every malformed case", () => {
    const parsed = MALFORMED.filter((source) => {
      try {
        createMysqlGrammar().expression.parse(source);
        return true;
      } catch {
        return false;
      }
    });
    expect(parsed).toEqual([]);
  });

  it("prints DATE(…), TIME(…) and TIMESTAMP(…) bare: written so, they read back as the same calls", () => {
    // Backticked, `DATE`(…) would be a stored function (errno 1630 on the servers).
    const printer = createMysqlPrinter();
    for (const text of ["DATE('2020-01-01 10:00')", "TIME('10:00:00')", "TIMESTAMP('2020-01-01', '10:00')"]) {
      expect(printer.expr(createMysqlGrammar().expression.parse(text))).toBe(text);
    }
  });

  it("prints a call bare wherever the grammar reads the bare name back as the same call", () => {
    // MASTER_BIND is reserved only in 8.0, so it is a name; digit-led and non-ASCII names are names too.
    const printer = createMysqlPrinter();
    for (const text of ["master_bind(1)", "1abc(1)", "é(1)"]) {
      expect(printer.expr(createMysqlGrammar().expression.parse(text))).toBe(text);
    }
  });

  it("backticks a one-part call named by a keyword MySQL doesn't call", () => {
    // `status(1)` doesn't read back (STATUS is a keyword, never a stored function's bare name).
    const printer = createMysqlPrinter();
    const call = (word: string): Expr => ({
      kind: "call",
      name: [word],
      args: [{ kind: "number", raw: "1", span: SPAN }],
      span: SPAN,
    });
    expect(printer.expr(call("status"))).toBe("`status`(1)");
    expect(printer.expr(call("first"))).toBe("`first`(1)");
    // A keyword MySQL calls stays bare.
    expect(printer.expr(call("reverse"))).toBe("reverse(1)");
    expect(printer.expr(call("JSON_VALUE"))).toBe("JSON_VALUE(1)");
  });

  it("prints CHAR(…) on one line where it fits", () => {
    const printer = createMysqlPrinter();
    expect(printer.expr(createMysqlGrammar().expression.parse("CHAR(65, 66 USING utf8mb4)"))).toBe(
      "CHAR(65, 66 USING utf8mb4)",
    );
  });

  it("keeps a call's quoting: `IF`(…) is a stored function, IF(…) the builtin", () => {
    // Q7 of the plan: the flag survives printing, so the meaning does.
    const printer = createMysqlPrinter();
    const parse = (text: string) => createMysqlGrammar().expression.parse(text);
    expect(printer.expr(parse("`IF`(1, 2, 3)"))).toBe("`IF`(1, 2, 3)");
    expect(printer.expr(parse("IF(1, 2, 3)"))).toBe("IF(1, 2, 3)");
    expect(printer.expr(parse("if(1, 2, 3)"))).toBe("if(1, 2, 3)");
    expect(stripSpans(parse("`IF`(1, 2, 3)"))).not.toEqual(stripSpans(parse("IF(1, 2, 3)")));
  });

  it("backticks a system variable whose name would read back with another scope", () => {
    // `` @@`global.sql_mode` `` names the variable `global.sql_mode`: printed bare, it would read back
    // as `sql_mode` in the GLOBAL scope.
    const printer = createMysqlPrinter();
    const parse = (text: string) => createMysqlGrammar().expression.parse(text);
    for (const [source, printed] of [
      ["@@`global.sql_mode`", "@@`global.sql_mode`"],
      ["@@`session.x`", "@@`session.x`"],
      ["@@`global`", "@@`global`"],
      // Scoped too: a part holding a dot after a scope word is one part (`global.x` in SESSION).
      // oracle: check: unknown variable (1193): variables: a scoped part holding a scope word and a dot
      ["@@session.`global.x`", "@@session.`global.x`"],
      ["@@global.`local.x`", "@@global.`local.x`"],
      ["@@global.`global`", "@@global.global"],
      ["@@global.`sql_mode`", "@@global.sql_mode"],
      ["@@persist.sql_mode", "@@persist.sql_mode"],
      ["@@x.y", "@@x.y"],
      // A part holding a dot, or empty, is backticked: bare, it would read as more parts or none.
      ["@@`a.b.c`", "@@`a.b.c`"],
      ["@@x.`y.z`", "@@x.`y.z`"],
      ["@@`x`.`y.z`", "@@x.`y.z`"],
      ["@@`a.b`", "@@`a.b`"],
      ["@@global.`a.b`", "@@global.`a.b`"],
      ["@@`.x`", "@@`.x`"],
      ["@@`x.`", "@@`x.`"],
      ["@@x.``", "@@x.``"],
      ["@@`x`.``", "@@x.``"],
      ["@@``", "@@``"],
      ["@@global.`.x`", "@@global.`.x`"],
    ] as const) {
      expect(printer.expr(parse(source)), source).toBe(printed);
      expect(stripSpans(parse(printed)), printed).toEqual(stripSpans(parse(source)));
      // No oracle check sees a printed `@@` form (a variable isn't evaluated, and an unknown one is
      // a check, not digested), so each printed text is an oracle row itself.
      expect(EXPR_ROW_TEXTS.has(printed), `${printed} is an oracle row`).toBe(true);
    }
  });
});

/** Case is exported for the type of `cases` above; keep the import used. */
export type { Case };
