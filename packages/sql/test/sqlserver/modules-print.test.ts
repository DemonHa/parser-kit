// The SQL Server modules' printer (procedures, functions and triggers: T6b's
// headers, T9's bodies as statements, BEGIN…END or RETURN query; and ENABLE /
// DISABLE TRIGGER) through the shared runners
// (harness/): P1 (parses back to the same tree) and P2 (idempotent) at every
// width under each QUOTED_IDENTIFIER setting, P3 (the width-80 family golden,
// which pins every node kind) and P4 (every variant and field read), plus the
// printer's module rules. The parity goldens are parity.test.ts's.

import { stripSpans } from "@parser-kit/core";
import { describe, expect, it } from "vitest";
import { NotPrintableError } from "../../src/shared/print/errors";
import { createSqlserverGrammar, type Stmt } from "../../src/sqlserver/grammar";
import type { FunctionStmt, ModuleKind, ProcedureStmt } from "../../src/sqlserver/modules";
import { createSqlserverPrinter } from "../../src/sqlserver/print";
import { type Case, familyGolden, idempotent, parsesBack, printedCoverage, WIDTHS } from "../harness/round-trip";
import { MODE_SETS, type ModeSetName, sqlserverStatements } from "../sqlserver-adapter";
import { MODULE_ON_ONLY, MODULE_PRINTER_CASES, MODULE_STATEMENTS } from "./module-corpus";
import { PROCEDURAL_ROWS } from "./procedural-rows";
import { holdsEnableTrigger, PROCEDURAL_ON_ONLY, PROCEDURAL_STATEMENTS } from "./script-corpus";

/** Every node kind; the type checker keeps the list complete. */
const KINDS: Record<ModuleKind, true> = {
  createProcedure: true,
  alterProcedure: true,
  createFunction: true,
  alterFunction: true,
  createTrigger: true,
  alterTrigger: true,
  enableTrigger: true,
  returnQuery: true,
};

const casesOf = (set: ModeSetName): Case<Stmt>[] => {
  const d = sqlserverStatements(MODE_SETS[set]);
  const sources = [...MODULE_STATEMENTS, ...(set === "default" ? MODULE_ON_ONLY : [])];
  return sources.flatMap((source) => d.parse(source).map((stmt) => ({ source, stmt })));
};

for (const set of Object.keys(MODE_SETS) as ModeSetName[]) {
  describe(`the SQL Server modules' printer, ${set}`, () => {
    const d = sqlserverStatements(MODE_SETS[set]);
    const cases = casesOf(set);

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

describe("the SQL Server modules' printer, default mode", () => {
  const d = sqlserverStatements();
  const pinned = MODULE_PRINTER_CASES.flatMap((source) => d.parse(source).map((stmt) => ({ source, stmt })));

  it("P3: pins the width-80 output of the printer cases", async () => {
    await expect(familyGolden(d, pinned)).toMatchFileSnapshot("../stringify.sqlserver.modules.golden.sql");
  });

  it("P3 pins every node kind", () => {
    const seen = kindsIn(pinned.map(({ stmt }) => stmt));
    expect(Object.keys(KINDS).filter((kind) => !seen.has(kind))).toEqual([]);
  });

  it("keeps every ENABLE / DISABLE TRIGGER source in the module corpus and no other", () => {
    const enables = PROCEDURAL_ROWS.filter((row) => row.expect === "accepted" && holdsEnableTrigger(row.stmt));
    expect(enables.length).toBeGreaterThan(5);
    const modules = new Set([...MODULE_STATEMENTS, ...MODULE_ON_ONLY]);
    for (const row of enables) {
      if (createSqlserverGrammar().statements.parse(row.stmt).length === 0) continue;
      expect(modules.has(row.stmt), row.stmt).toBe(true);
    }
    expect([...PROCEDURAL_STATEMENTS, ...PROCEDURAL_ON_ONLY].filter(holdsEnableTrigger)).toEqual([]);
  });
});

/** An IF node's then-branch field, by a key the linter's no-`then` rule doesn't read as a thenable. */
const THEN = "then";

describe("the SQL Server printer's module rules", () => {
  const g = createSqlserverGrammar();
  const p = createSqlserverPrinter();
  const parse = (text: string) => g.statements.parse(text);
  const proc = parse("CREATE PROC p AS SELECT 1")[0]!;
  const select = parse("SELECT 1")[0]!;

  it("prints a module with no `;` after it, whatever `semicolons` says (its body statements take theirs)", () => {
    expect(p.statements([proc])).toBe("CREATE PROCEDURE p\nAS\nSELECT 1;");
    expect(p.statements([proc], { semicolons: "between" })).toBe("CREATE PROCEDURE p\nAS\nSELECT 1;");
  });

  it("refuses a module that isn't alone in its list (111 before it, its body after it)", () => {
    expect(() => p.statements([select, proc])).toThrow(NotPrintableError);
    expect(() => p.statements([proc, select])).toThrow(NotPrintableError);
  });

  it("refuses a view or module inside IF or BEGIN…END (156 on the servers)", () => {
    const iff = parse("IF 1=1 SELECT 1")[0] as Extract<Stmt, { kind: "if" }>;
    const withModule = structuredClone(iff);
    (withModule as unknown as Record<string, unknown>)[THEN] = proc;
    expect(() => p.stmt(withModule)).toThrow(NotPrintableError);
    const view = parse("CREATE VIEW v AS SELECT 1")[0]!;
    const block = parse("BEGIN SELECT 1 END")[0] as Extract<Stmt, { kind: "block" }>;
    expect(() => p.stmt({ ...block, statements: [view] })).toThrow(NotPrintableError);
  });

  it("refuses an IF without ELSE as an IF-with-ELSE's then-branch (ELSE binds the nearer IF)", () => {
    const inner = parse("IF 2=2 SELECT 2")[0]!;
    const outer = parse("IF 1=1 SELECT 1 ELSE SELECT 3")[0] as Extract<Stmt, { kind: "if" }>;
    const dangling = structuredClone(outer);
    (dangling as unknown as Record<string, unknown>)[THEN] = inner;
    expect(() => p.stmt(dangling)).toThrow(NotPrintableError);
    // The same at the end of an ELSE IF chain: IF b X ELSE IF c Y, the last IF without ELSE.
    const chained = structuredClone(outer);
    (chained as unknown as Record<string, unknown>)[THEN] = parse("IF 1=1 PRINT 1 ELSE IF 2=2 PRINT 2")[0]!;
    expect(() => p.stmt(chained)).toThrow(NotPrintableError);
    // A chain that ends in ELSE reads back as written.
    const closed = parse("IF 3=3 IF 1=1 PRINT 1 ELSE IF 2=2 PRINT 2 ELSE PRINT 8 ELSE PRINT 9")[0]!;
    expect(stripSpans(parse(p.stmt(closed))[0])).toEqual(stripSpans(closed));
  });

  it("prints a procedure's body as its statements after AS, each with its `;` (a MERGE's own once)", () => {
    const [tree] = parse("CREATE PROC p AS\r\nSELECT 1 -- c\r\n/* d */ SELECT 2") as [ProcedureStmt];
    expect(tree.body.map((s) => s.kind)).toEqual(["select", "select"]);
    expect(p.stmt(tree)).toBe("CREATE PROCEDURE p\nAS\nSELECT 1;\nSELECT 2;");
    const [merge] = parse("CREATE PROC p AS MERGE t USING u ON 1 = 1 WHEN MATCHED THEN DELETE; PRINT 1") as [
      ProcedureStmt,
    ];
    expect(p.stmt(merge)).toBe("CREATE PROCEDURE p\nAS\nMERGE t USING u ON 1 = 1 WHEN MATCHED THEN DELETE;\nPRINT 1;");
    const [empty] = parse("CREATE PROC p AS") as [ProcedureStmt];
    expect(p.stmt(empty)).toBe("CREATE PROCEDURE p\nAS");
  });

  it("prints labels named like sqlcmd's commands, which no line read as a command, in a script", () => {
    const text = "CREATE PROC p AS\nGO:\nquit:\nreset: RETURN\nGO\n";
    const batches = g.script.parse(text);
    const printed = p.script(batches);
    expect(printed).toBe("CREATE PROCEDURE p\nAS\nGO:;\nquit:;\nreset:;\nRETURN;\nGO");
    expect(stripSpans(g.script.parse(printed))).toEqual(stripSpans(batches));
  });

  it("refuses a trigger with no statement in its body (a trigger's body has one: 102)", () => {
    const [tr] = parse("CREATE TRIGGER tr ON t AFTER INSERT AS PRINT 1") as [Stmt];
    expect(() => p.stmt({ ...(tr as ProcedureStmt), body: [] } as unknown as Stmt)).toThrow(NotPrintableError);
  });

  it("refuses a view, module or schema in a body, which no spelling reads back", () => {
    const [tree] = parse("CREATE PROC p AS SELECT 1") as [ProcedureStmt];
    for (const text of ["CREATE VIEW v AS SELECT 1", "CREATE PROC q AS SELECT 1", "CREATE SCHEMA s"]) {
      const inner = g.statements.parse(text)[0]!;
      expect(() => p.stmt({ ...tree, body: [inner] })).toThrow(NotPrintableError);
    }
    const [fn] = parse("CREATE FUNCTION f() RETURNS int AS BEGIN RETURN 1 END") as [FunctionStmt];
    const view = g.statements.parse("CREATE VIEW v AS SELECT 1")[0]!;
    expect(() => p.stmt({ ...fn, body: { kind: "block", statements: [view], span: fn.span } })).toThrow(
      NotPrintableError,
    );
  });

  it("brackets a bare go read through a one-batch root, so the printed script is one batch", () => {
    const [tree] = g.statements.parse("CREATE PROC p AS SELECT 1\nGO\nSELECT 2") as [ProcedureStmt];
    const printed = p.script([{ kind: "batch", statements: [tree], go: null, span: tree.span }]);
    expect(g.script.parse(printed)).toHaveLength(1);
  });

  it("prints a body holding GO inside a comment or a string, in a script", () => {
    const text = "CREATE PROC p AS\n/*\nGO\n*/\nSELECT 'a\nGO\nb'\nGO\n";
    const batches = g.script.parse(text);
    const printed = p.script(batches);
    expect(g.script.parse(printed).map((b) => b.statements.length)).toEqual([1]);
  });

  it("brackets the sqlcmd words in bare-word values at a narrow width", () => {
    for (const source of ["EXEC p go, quit", "CREATE PROC p @p varchar(9) = go AS SELECT 1"]) {
      const out = p.statements(parse(source), { width: 1 });
      expect(out, source).not.toMatch(/^\s*(go|quit)\b/im);
    }
  });
});
