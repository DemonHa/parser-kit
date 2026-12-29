// The SQL Server object statements' printer (DROP, T6a; T8's statements) through the shared runners
// (harness/): P1 (parses back to the same tree) and P2 (idempotent) at every
// width under each QUOTED_IDENTIFIER setting, P3 (the width-80 family golden,
// which pins every node kind) and P4 (every variant and field read), plus the
// spellings the printer must keep. The parity goldens are parity.test.ts's.

import { describe, expect, it } from "vitest";
import type { Stmt } from "../../src/sqlserver/grammar";
import type { ObjectKind } from "../../src/sqlserver/objects";
import { type Case, familyGolden, idempotent, parsesBack, printedCoverage, WIDTHS } from "../harness/round-trip";
import { MODE_SETS, type ModeSetName, sqlserverStatements } from "../sqlserver-adapter";
import { OBJECT_PRINTER_CASES, OBJECT_STATEMENTS, OBJECTS_ON_ONLY } from "./script-corpus";

/** Every node kind; the type checker keeps the list complete. */
const KINDS: Record<ObjectKind, true> = {
  drop: true,
  dropIndex: true,
  dropIndexItem: true,
  createSchema: true,
  alterSchema: true,
  createType: true,
  createSequence: true,
  alterSequence: true,
  createSynonym: true,
  createDatabase: true,
  createUser: true,
  alterUser: true,
  createRole: true,
  alterRole: true,
  createLogin: true,
  alterLogin: true,
  grant: true,
  deny: true,
  revoke: true,
};

const casesOf = (set: ModeSetName): Case<Stmt>[] => {
  const d = sqlserverStatements(MODE_SETS[set]);
  const sources = [...OBJECT_STATEMENTS, ...(set === "default" ? OBJECTS_ON_ONLY : [])];
  return sources.flatMap((source) => d.parse(source).map((stmt) => ({ source, stmt })));
};

for (const set of Object.keys(MODE_SETS) as ModeSetName[]) {
  describe(`the SQL Server object statements' printer, ${set}`, () => {
    const d = sqlserverStatements(MODE_SETS[set]);
    const cases = casesOf(set);

    it("has cases", () => {
      expect(cases.length).toBeGreaterThan(60);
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

describe("the SQL Server object statements' printer, default mode", () => {
  const d = sqlserverStatements();
  const pinned = OBJECT_PRINTER_CASES.flatMap((source) => d.parse(source).map((stmt) => ({ source, stmt })));

  it("P3: pins the width-80 output of the printer cases", async () => {
    await expect(familyGolden(d, pinned)).toMatchFileSnapshot("../stringify.sqlserver.objects.golden.sql");
  });

  it("P3 pins every node kind", () => {
    const seen = kindsIn(pinned.map(({ stmt }) => stmt));
    expect(Object.keys(KINDS).filter((kind) => !seen.has(kind))).toEqual([]);
  });
});
