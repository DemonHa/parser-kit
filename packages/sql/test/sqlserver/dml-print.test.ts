// The SQL Server DML printer (T7) through the shared runners (harness/): P1
// (parses back to the same tree) and P2 (idempotent) at every width under each
// QUOTED_IDENTIFIER setting, P3 (the width-80 family golden, which pins every
// node kind) and P4 (every variant and field read), plus the trees no
// spelling reads back (NotPrintableError) and the spellings the printer must
// keep. The parity goldens are parity.test.ts's.

import { stripSpans } from "@parser-kit/core";
import { describe, expect, it } from "vitest";
import { NotPrintableError } from "../../src/shared/print/errors";
import type { DmlStmt } from "../../src/sqlserver/dml";
import { createSqlserverGrammar, type Stmt } from "../../src/sqlserver/grammar";
import { createSqlserverPrinter } from "../../src/sqlserver/print";
import { type Case, familyGolden, idempotent, parsesBack, printedCoverage, WIDTHS } from "../harness/round-trip";
import { MODE_SETS, type ModeSetName, sqlserverStatements } from "../sqlserver-adapter";
import { DML_ON_ONLY, DML_PRINTER_CASES, DML_STATEMENTS } from "./dml-corpus";

/** Every node kind with a `kind` of its own (the SET items' and CURRENT OF too). */
const KINDS = {
  insert: true,
  update: true,
  delete: true,
  merge: true,
  truncateTable: true,
  currentOf: true,
  column: true,
  variableColumn: true,
  write: true,
  method: true,
} as const satisfies Partial<Record<DmlStmt["kind"] | string, true>>;

const casesOf = (set: ModeSetName): Case<Stmt>[] => {
  const d = sqlserverStatements(MODE_SETS[set]);
  const sources = [...DML_STATEMENTS, ...(set === "default" ? DML_ON_ONLY : [])];
  return sources.flatMap((source) => d.parse(source).map((stmt) => ({ source, stmt })));
};

for (const set of Object.keys(MODE_SETS) as ModeSetName[]) {
  describe(`the SQL Server DML printer, ${set}`, () => {
    const d = sqlserverStatements(MODE_SETS[set]);
    const cases = casesOf(set);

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

describe("the SQL Server DML printer, default mode", () => {
  const d = sqlserverStatements();
  const pinned = DML_PRINTER_CASES.flatMap((source) => d.parse(source).map((stmt) => ({ source, stmt })));

  it("P3: pins the width-80 output of the printer cases", async () => {
    await expect(familyGolden(d, pinned)).toMatchFileSnapshot("../stringify.sqlserver.dml.golden.sql");
  });

  it("P3 pins every node kind", () => {
    const seen = kindsIn(pinned.map(({ stmt }) => stmt));
    expect(Object.keys(KINDS).filter((kind) => !seen.has(kind))).toEqual([]);
  });
});

describe("the SQL Server DML printer's spellings", () => {
  const grammar = createSqlserverGrammar();
  const printer = createSqlserverPrinter();
  const one = (text: string) => grammar.statements.parse(text)[0]!;

  it("ends a MERGE with its `;` in stmt, and never doubles or drops it in statements", () => {
    const merge = one("MERGE t USING u ON 1 = 1 WHEN MATCHED THEN DELETE;");
    expect(printer.stmt(merge)).toBe("MERGE t USING u ON 1 = 1 WHEN MATCHED THEN DELETE;");
    expect(printer.statements([merge, merge])).toBe(
      "MERGE t USING u ON 1 = 1 WHEN MATCHED THEN DELETE;\nMERGE t USING u ON 1 = 1 WHEN MATCHED THEN DELETE;",
    );
    expect(printer.statements([one("SELECT 1"), merge], { semicolons: "between" })).toBe(
      "SELECT 1;\nMERGE t USING u ON 1 = 1 WHEN MATCHED THEN DELETE;",
    );
    // The one-statement root reads it back: it refuses a MERGE with no `;` (10713).
    expect(grammar.statement.parse(printer.stmt(merge))).toEqual(grammar.statement.parse(printer.stmt(merge)));
  });

  it("brackets the names a bare spelling would misread", () => {
    expect(printer.stmt(one("INSERT [openjson] (a) VALUES (1)"))).toBe("INSERT [openjson] (a) VALUES (1)");
    expect(printer.stmt(one("DELETE t OUTPUT deleted.a output"))).toBe("DELETE t OUTPUT deleted.a [output]");
    expect(printer.stmt(one("MERGE t [using] USING u ON 1 = 1 WHEN MATCHED THEN DELETE;"))).toBe(
      "MERGE t [using] USING u ON 1 = 1 WHEN MATCHED THEN DELETE;",
    );
    // Right after USING, a bare `using` is 102 on the servers: a source so named stays bracketed.
    expect(printer.stmt(one("MERGE t USING [using] x ON 1 = 1 WHEN MATCHED THEN DELETE;"))).toBe(
      "MERGE t USING [using] x ON 1 = 1 WHEN MATCHED THEN DELETE;",
    );
    expect(
      printer.stmt(one("MERGE t USING [Using].dbo.u JOIN [using] ON 1 = 1 ON 1 = 1 WHEN MATCHED THEN DELETE;")),
    ).toBe("MERGE t USING [Using].dbo.u JOIN [using] ON 1 = 1 ON 1 = 1 WHEN MATCHED THEN DELETE;");
    expect(printer.stmt(one("UPDATE t SET a = 1 WHERE CURRENT OF [global]"))).toBe(
      "UPDATE t SET a = 1 WHERE CURRENT OF [global]",
    );
    expect(printer.stmt(one("UPDATE t SET a = 1 WHERE CURRENT OF GLOBAL global"))).toBe(
      "UPDATE t SET a = 1 WHERE CURRENT OF GLOBAL global",
    );
  });

  it("keeps the spellings the tree keeps", () => {
    for (const text of [
      "INSERT t VALUES (1)",
      "INSERT INTO t VALUES (1)",
      "DELETE t",
      "DELETE FROM t",
      "MERGE INTO t AS x USING u ON 1 = 1 WHEN NOT MATCHED BY TARGET THEN INSERT DEFAULT VALUES;",
      "MERGE t x USING u ON 1 = 1 WHEN NOT MATCHED THEN INSERT DEFAULT VALUES;",
      "UPDATE t SET s.write('x', 0, 1)",
    ]) {
      expect(printer.stmt(one(text))).toBe(text);
    }
  });
});

describe("the SQL Server DML printer's refusals", () => {
  const grammar = createSqlserverGrammar();
  const printer = createSqlserverPrinter();
  const one = <T extends Stmt>(text: string) => grammar.statements.parse(text)[0] as T;
  type Ins = Extract<DmlStmt, { kind: "insert" }>;
  type Upd = Extract<DmlStmt, { kind: "update" }>;
  type Mrg = Extract<DmlStmt, { kind: "merge" }>;
  const SPAN = { start: { offset: 0, line: 1, column: 0 }, end: { offset: 0, line: 1, column: 0 } };
  const refuses = (tree: unknown) => expect(() => printer.stmt(tree as Stmt)).toThrow(NotPrintableError);

  it("refuses a DML TOP without parentheses or with WITH TIES", () => {
    const ins = one<Ins>("INSERT TOP (1) t VALUES (1)");
    refuses({ ...ins, top: { ...ins.top!, parenthesised: undefined } });
    refuses({ ...ins, top: { ...ins.top!, withTies: true } });
  });

  it("refuses targets no statement reads back", () => {
    const ins = one<Ins>("INSERT t VALUES (1)");
    const table = ins.target as Extract<Ins["target"], { kind: "table" }>;
    refuses({ ...ins, target: { ...table, alias: { name: "x" } } });
    refuses({ ...ins, target: { ...table, sample: { size: { kind: "number", raw: "1", span: SPAN } } } });
    refuses({ ...ins, target: { ...table, hints: { hints: [{ name: "tablock" }], legacy: true } } });
    refuses({ ...ins, target: { ...table, name: ["a", "b", "c", "d", "e"] } });
    const fn = one<Ins>("INSERT dbo.f(1) VALUES (1)").target as Extract<Ins["target"], { kind: "function" }>;
    refuses({ ...ins, target: { ...fn, args: [] } });
    refuses({ ...ins, target: { ...fn, args: [{ kind: "name", parts: ["a"], span: SPAN }] } });
    refuses({ ...ins, target: { ...fn, columns: ["a"] } });
    const upd = one<Upd>("UPDATE dbo.f(1) SET a = 1");
    refuses({ ...upd, target: { ...fn, args: [{ kind: "name", parts: ["a"], span: SPAN }] } });
    const ors = one<Ins>("INSERT OPENROWSET('SQLNCLI', 'd', 'q') VALUES (1)").target;
    refuses({ ...ins, target: { ...ors, columns: ["a"] } });
    refuses({
      ...ins,
      target: { ...ors, provider: undefined, bulk: { file: { kind: "string", value: "f", span: SPAN }, options: [] } },
    });
    const derived = one<Upd>("UPDATE t SET a = 1 FROM (SELECT 1 a) d").from![0]!;
    refuses({ ...ins, target: derived });
  });

  it("refuses OUTPUT items and clauses no spelling reads back", () => {
    const del = one<Extract<DmlStmt, { kind: "delete" }>>("DELETE t OUTPUT deleted.a INTO u OUTPUT deleted.b");
    const out = del.output!;
    refuses({ ...del, output: { ...out, items: [{ kind: "star", qualifier: [], span: SPAN }] } });
    refuses({ ...del, output: { ...out, items: [{ ...out.items[0]!, alias: "x", aliasForm: "equals" }] } });
    refuses({
      ...del,
      output: {
        ...out,
        items: [
          {
            kind: "assign",
            variable: "@v",
            op: "=",
            expr: out.items[0]!.kind === "expr" ? out.items[0]!.expr : undefined,
            span: SPAN,
          },
        ],
      },
    });
    refuses({ ...del, output: { items: out.items, next: out.next } });
    refuses({ ...del, output: { ...out, into: { table: ["a", "b", "c", "d", "e"] } } });
  });

  it("refuses INSERT sources no spelling reads back", () => {
    const ins = one<Ins>("INSERT t (a) (SELECT 1)");
    refuses({ ...ins, columns: undefined });
    const out = one<Ins>("INSERT t (a) OUTPUT 1 x INTO u (a) (SELECT 1)");
    refuses({ ...out, output: { ...out.output!, into: { table: ["u"] } } });
    // `OUTPUT inserted.a (SELECT 1)` reads `inserted.a (` as a call (156 on the servers).
    const bare = one<Ins>("INSERT t (a) OUTPUT inserted.a SELECT 1");
    const paren = one<Ins>("INSERT t (a) (SELECT 1)").source;
    refuses({ ...bare, source: paren });
    const added = one<Ins>("INSERT t (a) OUTPUT inserted.a + inserted.b SELECT 1");
    refuses({ ...added, source: paren });
    // A niladic word before `(` reads as a call it doesn't take ("CURRENT_TIMESTAMP takes no parentheses").
    for (const item of ["CURRENT_TIMESTAMP", "1 + SYSTEM_USER", "-CURRENT_USER"]) {
      refuses({ ...one<Ins>(`INSERT t (a) OUTPUT ${item} SELECT 1`), source: paren });
    }
    const second = one<Ins>("INSERT t (a) OUTPUT 1 INTO u (a) OUTPUT inserted.a SELECT 1");
    refuses({ ...second, source: paren });
    // A set operation whose first operand is parenthesised starts with `(` too.
    const setOp = one<Ins>("INSERT t (a) (SELECT a FROM u) UNION (SELECT 1)");
    refuses({ ...setOp, columns: undefined });
    refuses({ ...bare, source: setOp.source });
    const intoCols = one<Ins>("INSERT t (a) OUTPUT inserted.a INTO x (b) (SELECT a FROM u) UNION (SELECT 1)");
    refuses({ ...intoCols, output: { ...intoCols.output!, into: { table: ["x"] } } });
    // An alias, a literal or a star before the `(` reads back as written.
    for (const text of [
      "INSERT t (a) OUTPUT 1 x (SELECT 1)",
      "INSERT t (a) OUTPUT inserted.* (SELECT 1)",
      "INSERT t (a) OUTPUT 1 (SELECT 1)",
    ]) {
      expect(printer.stmt(one(text))).toBe(text);
    }
    refuses({ ...ins, source: { kind: "values", rows: [] } });
    refuses({ ...ins, source: { kind: "values", rows: [[]] } });
    const assigning = one<Stmt>("SELECT @v = 1") as never;
    refuses({ ...ins, source: { kind: "query", query: assigning } });
  });

  it("refuses INSERT … EXEC with OUTPUT (483) or OPTION (156)", () => {
    const exec = one<Ins>("INSERT t EXEC p");
    const out = one<Ins>("INSERT t OUTPUT inserted.a VALUES (1)");
    refuses({ ...exec, output: out.output });
    refuses({ ...exec, option: one<Ins>("INSERT t VALUES (1) OPTION (MAXDOP 1)").option });
  });

  it("prints a MERGE nested in IF and BEGIN…END with its `;`, which reads back", () => {
    const nested = one("IF 1 = 1 MERGE t USING u ON 1 = 1 WHEN MATCHED THEN DELETE; ELSE DELETE t");
    expect(printer.stmt(nested)).toBe("IF 1 = 1 MERGE t USING u ON 1 = 1 WHEN MATCHED THEN DELETE;; ELSE DELETE t");
    expect(grammar.statements.parse(printer.stmt(nested))).toEqual(grammar.statements.parse(printer.stmt(nested)));
    expect(stripSpans(grammar.statements.parse(printer.stmt(nested))[0])).toEqual(stripSpans(nested));
  });

  it("refuses GLOBAL before a cursor variable", () => {
    const upd = one<Upd>("UPDATE t SET a = 1 WHERE CURRENT OF @c");
    refuses({ ...upd, where: { kind: "currentOf", global: true, cursor: "@c" } });
  });

  it("refuses SET items and MERGE clauses no spelling reads back", () => {
    const upd = one<Upd>("UPDATE t SET a += 1");
    refuses({ ...upd, set: [] });
    refuses({ ...upd, set: [{ ...upd.set[0]!, value: { kind: "default", span: SPAN } }] });
    const merge = one<Mrg>(
      "MERGE t USING u ON 1 = 1 WHEN MATCHED THEN DELETE WHEN NOT MATCHED THEN INSERT (a) VALUES (1);",
    );
    refuses({ ...merge, when: [] });
    refuses({ ...merge, when: [merge.when[0]!, merge.when[0]!] });
    refuses({ ...merge, when: [{ ...merge.when[0]!, match: "notMatched" }] });
    refuses({ ...merge, when: [{ ...merge.when[1]!, match: "matched" }] });
    refuses({ ...merge, when: [{ ...merge.when[0]!, byTarget: true }] });
  });
});
