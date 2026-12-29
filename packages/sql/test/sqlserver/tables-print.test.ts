// The SQL Server table statements' printer (CREATE TABLE, ALTER TABLE, CREATE
// INDEX) through the shared runners (harness/): P1 (parses back to the same
// tree) and P2 (idempotent) at every width under each QUOTED_IDENTIFIER
// setting, P3 (the width-80 family golden, which pins every node kind) and P4
// (every variant and field read), plus the spellings the printer must keep.
// The parity goldens are parity.test.ts's; printing for the other mode is
// cross-mode.test.ts's.

import { describe, expect, it } from "vitest";
import { createSqlserverGrammar, type Stmt } from "../../src/sqlserver/grammar";
import { createSqlserverPrinter } from "../../src/sqlserver/print";
import type { TableKind } from "../../src/sqlserver/tables";
import { type Case, familyGolden, idempotent, parsesBack, printedCoverage, WIDTHS } from "../harness/round-trip";
import { MODE_SETS, type ModeSetName, sqlserverStatements } from "../sqlserver-adapter";
import { TABLE_PRINTER_CASES, TABLE_STATEMENTS, TABLES_ON_ONLY } from "./tables-corpus";

/** Every node kind the table statements add; the type checker keeps the list complete. */
const KINDS: Record<TableKind, true> = {
  createTable: true,
  alterTable: true,
  createIndex: true,
  column: true,
  computedColumn: true,
  period: true,
  index: true,
  primaryKey: true,
  unique: true,
  foreignKey: true,
  check: true,
  default: true,
  nullability: true,
  collation: true,
  identity: true,
  rowguidcol: true,
  sparse: true,
  filestream: true,
  masked: true,
  generated: true,
  encrypted: true,
  add: true,
  checkConstraints: true,
  alterColumn: true,
  alterColumnProperty: true,
  drop: true,
  triggers: true,
  changeTracking: true,
  set: true,
  dropColumn: true,
  dropName: true,
  dropConstraint: true,
  dropPeriod: true,
  storage: true,
  option: true,
};

const casesOf = (set: ModeSetName): Case<Stmt>[] => {
  const d = sqlserverStatements(MODE_SETS[set]);
  const sources = [...TABLE_STATEMENTS, ...(set === "default" ? TABLES_ON_ONLY : [])];
  return sources.flatMap((source) => d.parse(source).map((stmt) => ({ source, stmt })));
};

for (const set of Object.keys(MODE_SETS) as ModeSetName[]) {
  describe(`the SQL Server table statements' printer, ${set}`, () => {
    const d = sqlserverStatements(MODE_SETS[set]);
    const cases = casesOf(set);

    it("has cases", () => {
      expect(cases.length).toBeGreaterThan(250);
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

describe("the SQL Server table statements' printer, default mode", () => {
  const d = sqlserverStatements();
  const pinned = TABLE_PRINTER_CASES.flatMap((source) => d.parse(source).map((stmt) => ({ source, stmt })));

  it("P3: pins the width-80 output of the printer cases", async () => {
    await expect(familyGolden(d, pinned)).toMatchFileSnapshot("../stringify.sqlserver.tables.golden.sql");
  });

  it("P3 pins every node kind", () => {
    const seen = kindsIn(pinned.map(({ stmt }) => stmt));
    expect(Object.keys(KINDS).filter((kind) => !seen.has(kind))).toEqual([]);
  });

  const printer = createSqlserverPrinter();
  const print = (text: string, modes: string[] = []) =>
    printer.statements(createSqlserverGrammar(modes).statements.parse(text));

  it("prints keywords upper case, names bare where they read back, and every statement with `;`", () => {
    expect(print("create table [dbo].[t] ([a] [int] not null primary key)")).toBe(
      "CREATE TABLE dbo.t (a int NOT NULL PRIMARY KEY);",
    );
    expect(print("CREATE TABLE t (a int) ALTER TABLE t ADD b int")).toBe(
      "CREATE TABLE t (a int);\nALTER TABLE t ADD b int;",
    );
  });

  it("brackets names a bare spelling would misread, and only those", () => {
    // oracle: names: bracketed reserved words and odd names
    expect(print("CREATE TABLE [select] ([from] int, [a b] int, [1e3] int, [x]]y] int, [a.b] int)")).toBe(
      "CREATE TABLE [select] ([from] int, [a b] int, [1e3] int, [x]]y] int, [a.b] int);",
    );
    // oracle: names: non-reserved attribute words as column names
    expect(print("CREATE TABLE t (sparse int, period int, hidden int, persisted int)")).toBe(
      "CREATE TABLE t (sparse int, period int, hidden int, persisted int);",
    );
    // A column named like a reserved item word is bracketed (bare, it would start an index or a key).
    expect(print("CREATE TABLE t ([index] int, [primary] int)")).toBe("CREATE TABLE t ([index] int, [primary] int);");
  });

  it('prints `"…"` names bracketed and ON "default" as ON [default], which read the same in both modes', () => {
    // oracle: names: a quoted table name under QUOTED_IDENTIFIER ON
    expect(print('CREATE TABLE "t" ("x" int)')).toBe("CREATE TABLE t (x int);");
    // oracle: storage: ON "default"
    expect(print('CREATE TABLE t (a int) ON "default"')).toBe("CREATE TABLE t (a int) ON [default];");
  });

  it("keeps empty name parts", () => {
    // oracle: names: an empty schema
    expect(print("CREATE TABLE parser_kit_snapshot..t (a int)")).toBe("CREATE TABLE parser_kit_snapshot..t (a int);");
    expect(print("CREATE INDEX ix ON .t (a)")).toBe("CREATE INDEX ix ON .t (a);");
  });

  it("folds the legacy index options into the parenthesised list", () => {
    // oracle: create index: legacy options
    expect(print("CREATE INDEX ix ON t (a) WITH FILLFACTOR = 80, PAD_INDEX")).toBe(
      "CREATE INDEX ix ON t (a) WITH (FILLFACTOR = 80, PAD_INDEX = ON);",
    );
  });

  it("keeps a typeless timestamp column typeless", () => {
    // oracle: tables: a column named timestamp needs no type
    expect(print("CREATE TABLE t (timestamp, a int)")).toBe("CREATE TABLE t (timestamp, a int);");
    expect(print("CREATE TABLE t (timestamp timestamp)")).toBe("CREATE TABLE t (timestamp timestamp);");
  });

  it("breaks a long table one item per line", () => {
    const text = printer.statements(
      createSqlserverGrammar().statements.parse(
        "CREATE TABLE dbo.t (id int IDENTITY(1, 1) NOT NULL, name nvarchar(100) NOT NULL, created datetime2 NOT NULL DEFAULT SYSDATETIME(), CONSTRAINT pk PRIMARY KEY CLUSTERED (id)) ON [PRIMARY]",
      ),
      { width: 60 },
    );
    expect(text).toBe(
      [
        "CREATE TABLE dbo.t (",
        "  id int IDENTITY(1, 1) NOT NULL,",
        "  name nvarchar(100) NOT NULL,",
        "  created datetime2 NOT NULL DEFAULT SYSDATETIME(),",
        "  CONSTRAINT pk PRIMARY KEY CLUSTERED (id)",
        ")",
        "  ON [PRIMARY];",
      ].join("\n"),
    );
  });
});
