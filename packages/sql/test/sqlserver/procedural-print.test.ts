// The SQL Server procedural statements' printer (SET and USE, T6; IF, BEGIN…END,
// DECLARE, EXEC and PRINT, T6b) through the shared runners
// (harness/): P1 (parses back to the same tree) and P2 (idempotent) at every
// width under each QUOTED_IDENTIFIER setting, P3 (the width-80 family golden,
// which pins every node kind) and P4 (every variant and field read), plus the
// spellings the printer must keep. The parity goldens are parity.test.ts's.

import { stripSpans } from "@parser-kit/core";
import { describe, expect, it } from "vitest";
import { NotPrintableError } from "../../src/shared/print/errors";
import type { Stmt } from "../../src/sqlserver/grammar";
import { createSqlserverPrinter } from "../../src/sqlserver/print";
import type { ProceduralKind } from "../../src/sqlserver/procedural";
import { type Case, familyGolden, idempotent, parsesBack, printedCoverage, WIDTHS } from "../harness/round-trip";
import { MODE_SETS, type ModeSetName, sqlserverStatements } from "../sqlserver-adapter";
import { PROCEDURAL_ON_ONLY, PROCEDURAL_PRINTER_CASES, PROCEDURAL_STATEMENTS } from "./script-corpus";

/** Every node kind; the type checker keeps the list complete. */
const KINDS: Record<ProceduralKind, true> = {
  setOnOff: true,
  setValue: true,
  setIdentityInsert: true,
  setIsolation: true,
  setVariable: true,
  use: true,
  if: true,
  block: true,
  declare: true,
  declareTable: true,
  exec: true,
  execString: true,
  print: true,
  while: true,
  break: true,
  continue: true,
  goto: true,
  label: true,
  return: true,
  waitfor: true,
  tryCatch: true,
  throw: true,
  raiserror: true,
  beginTransaction: true,
  commit: true,
  rollback: true,
  saveTransaction: true,
  declareCursor: true,
  setCursor: true,
  openCursor: true,
  closeCursor: true,
  deallocateCursor: true,
  fetch: true,
  executeAsStatement: true,
  revert: true,
  setMember: true,
};

const casesOf = (set: ModeSetName): Case<Stmt>[] => {
  const d = sqlserverStatements(MODE_SETS[set]);
  const sources = [...PROCEDURAL_STATEMENTS, ...(set === "default" ? PROCEDURAL_ON_ONLY : [])];
  return sources.flatMap((source) => d.parse(source).map((stmt) => ({ source, stmt })));
};

for (const set of Object.keys(MODE_SETS) as ModeSetName[]) {
  describe(`the SQL Server procedural statements' printer, ${set}`, () => {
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

describe("the SQL Server procedural statements' printer, default mode", () => {
  const d = sqlserverStatements();
  const pinned = PROCEDURAL_PRINTER_CASES.flatMap((source) => d.parse(source).map((stmt) => ({ source, stmt })));

  it("P3: pins the width-80 output of the printer cases", async () => {
    await expect(familyGolden(d, pinned)).toMatchFileSnapshot("../stringify.sqlserver.procedural.golden.sql");
  });

  it("P3 pins every node kind", () => {
    const seen = kindsIn(pinned.map(({ stmt }) => stmt));
    expect(Object.keys(KINDS).filter((kind) => !seen.has(kind))).toEqual([]);
  });
});

describe("the SQL Server procedural printer's refusals (T9)", () => {
  const d = sqlserverStatements();
  const printer = createSqlserverPrinter();
  const one = (text: string) => d.parse(text)[0] as Stmt;
  const THEN = "then";
  const set = (node: Stmt, key: string, value: unknown): Stmt => {
    const copy = structuredClone(node) as unknown as Record<string, unknown>;
    copy[key] = value;
    return copy as unknown as Stmt;
  };

  it("refuses an IF without ELSE inside a WHILE before an ELSE, which it would take when read back", () => {
    const outer = one("IF 1=1 PRINT 1 ELSE PRINT 2");
    const loop = one("WHILE 1=0 IF 2=2 PRINT 1");
    expect(() => printer.stmt(set(outer, THEN, loop))).toThrow(NotPrintableError);
    // The same at the end of an ELSE IF chain that ends in such a WHILE.
    const chain = one("IF 3=3 PRINT 3 ELSE WHILE 1=0 IF 2=2 PRINT 1");
    expect(() => printer.stmt(set(outer, THEN, chain))).toThrow(NotPrintableError);
    // A WHILE whose IF has its ELSE reads back as written.
    const closed = one("IF 1=1 WHILE 1=0 IF 2=2 PRINT 1 ELSE PRINT 3 ELSE PRINT 2");
    expect(stripSpans(one(printer.stmt(closed)))).toEqual(stripSpans(closed));
  });

  it("refuses labels and GOTO targets no spelling reads back, an empty TRY, an orientation without FROM, and SET on a member with nothing", () => {
    const label = one("lbl: PRINT 1");
    for (const name of ["select", "@x", "a b", "[x]", ""]) {
      expect(() => printer.stmt(set(label, "name", name)), name).toThrow(NotPrintableError);
      expect(() => printer.stmt(set(one("GOTO lbl"), "label", name)), name).toThrow(NotPrintableError);
    }
    expect(() => printer.stmt(set(one("BEGIN TRY PRINT 1 END TRY BEGIN CATCH END CATCH"), "try", []))).toThrow(
      NotPrintableError,
    );
    expect(() => printer.stmt(set(one("FETCH NEXT FROM c"), "from", undefined))).toThrow(NotPrintableError);
    const member = one("SET @x.p = 1");
    expect(() => printer.stmt(set(set(member, "op", undefined), "value", undefined))).toThrow(NotPrintableError);
  });
});
