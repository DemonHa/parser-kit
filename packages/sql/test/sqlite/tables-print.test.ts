// The SQLite DDL printer through the shared runners (harness/): P1 (parses
// back to the same tree) and P2 (idempotent) at every width, P3 (the width-80
// family golden), P4 (every variant and field read), over tables-corpus.ts.
// The parity goldens take these statements in expression-print.test.ts (one
// writer per golden file). The oracle holds the printed text to the engines'
// schemas (check 3, oracle.test.ts).

import { describe, expect, it } from "vitest";
import { NotPrintableError } from "../../src/shared/print/errors";
import { createSqliteGrammar } from "../../src/sqlite/grammar";
import { createSqlitePrinter } from "../../src/sqlite/print";
import type { AlterAction, ColumnConstraint, TableConstraint, TableStmt, TableStmtKind } from "../../src/sqlite/tables";
import { familyGolden, idempotent, parsesBack, printedCoverage, WIDTHS } from "../harness/round-trip";
import { sqliteStatements } from "../sqlite-adapter";
import { PRINTER_CASES, STATEMENTS } from "./tables-corpus";

/** The query statements L5 added, which query-print.test.ts holds, and L6's DROP TRIGGER, which dml-print.test.ts holds. */
type QueryStmtKind = "select" | "createView" | "dropView" | "createTableAs" | "dropTrigger";
/** Every DDL variant; the type checker keeps each list complete. */
const STMT_KINDS: Record<Exclude<TableStmtKind, QueryStmtKind>, true> = {
  createTable: true,
  createIndex: true,
  createVirtualTable: true,
  alterTable: true,
  dropTable: true,
  dropIndex: true,
};
const COLUMN_CONSTRAINT_KINDS: Record<ColumnConstraint["kind"], true> = {
  constraintName: true,
  default: true,
  null: true,
  notNull: true,
  primaryKey: true,
  unique: true,
  check: true,
  references: true,
  deferrable: true,
  collate: true,
  generated: true,
};
const TABLE_CONSTRAINT_KINDS: Record<TableConstraint["kind"], true> = {
  constraintName: true,
  primaryKey: true,
  unique: true,
  check: true,
  foreignKey: true,
};
const ALTER_KINDS: Record<AlterAction["kind"], true> = {
  renameTable: true,
  renameColumn: true,
  addColumn: true,
  addCheck: true,
  dropColumn: true,
  dropConstraint: true,
  dropNotNull: true,
  setNotNull: true,
};
const KINDS = [
  ...new Set([
    ...Object.keys(STMT_KINDS),
    ...Object.keys(COLUMN_CONSTRAINT_KINDS),
    ...Object.keys(TABLE_CONSTRAINT_KINDS),
    ...Object.keys(ALTER_KINDS),
    "on",
    "match",
    "typeName",
  ]),
];

const d = sqliteStatements();
const cases = STATEMENTS.flatMap((source) => d.parse(source).map((stmt) => ({ source, stmt })));
const parse = (text: string): TableStmt => createSqliteGrammar().statement.parse(text) as TableStmt;
const print = (s: TableStmt, width?: number): string => createSqlitePrinter().stmt(s, { width });

/** Every node kind in a tree. */
const kindsIn = (value: unknown, out = new Set<string>()): Set<string> => {
  if (Array.isArray(value)) for (const item of value) kindsIn(item, out);
  else if (value !== null && typeof value === "object") {
    const kind = (value as { kind?: unknown }).kind;
    if (typeof kind === "string") out.add(kind);
    for (const [key, child] of Object.entries(value)) if (key !== "span") kindsIn(child, out);
  }
  return out;
};

describe("the SQLite DDL printer", () => {
  it("has cases", () => {
    expect(cases.length).toBeGreaterThan(500);
  });

  for (const width of WIDTHS) {
    it(`P1: parses back to the same tree at width ${width}`, () => {
      expect(parsesBack(d, cases, { width })).toEqual([]);
    });
  }

  it("P2: printing what it printed gives the same text", () => {
    expect(idempotent(d, cases, WIDTHS)).toEqual([]);
  });

  it("P3: pins the width-80 output of the printer cases", async () => {
    const pinned = cases.filter(({ source }) => PRINTER_CASES.includes(source));
    await expect(familyGolden(d, pinned)).toMatchFileSnapshot("../stringify.sqlite.tables.golden.sql");
  });

  it("P4: reads every variant and field of the trees it prints", () => {
    expect(printedCoverage(d, cases, KINDS)).toEqual({ kinds: [], fields: [] });
  });

  it("pins every kind in the family golden, and the corpus has each", () => {
    const seen = kindsIn(cases.map(({ stmt }) => stmt));
    const pinned = kindsIn(cases.filter(({ source }) => PRINTER_CASES.includes(source)).map(({ stmt }) => stmt));
    for (const kind of KINDS) {
      expect(seen.has(kind), `corpus: ${kind}`).toBe(true);
      expect(pinned.has(kind), `family golden: ${kind}`).toBe(true);
    }
  });

  it("prints statements with the semicolons asked for", () => {
    const list = createSqliteGrammar().statements.parse("create table z(a); drop table z");
    const printer = createSqlitePrinter();
    expect(printer.statements(list)).toBe("CREATE TABLE z (a);\nDROP TABLE z;");
    expect(printer.statements(list, { semicolons: "between" })).toBe("CREATE TABLE z (a);\nDROP TABLE z");
    expect(printer.statements(list, { semicolons: "never" })).toBe("CREATE TABLE z (a)\nDROP TABLE z");
  });

  it("keeps spellings: TEMP or TEMPORARY, COLUMN, a missing comma, quotes, module arguments as written", () => {
    expect(print(parse("create temporary table z(a)"))).toBe("CREATE TEMPORARY TABLE z (a)");
    expect(print(parse("alter table t add column d"))).toBe("ALTER TABLE t ADD COLUMN d");
    expect(print(parse("alter table t add d"))).toBe("ALTER TABLE t ADD d");
    expect(print(parse("create table z(a, check(1) check(2))"))).toBe("CREATE TABLE z (a, CHECK (1) CHECK (2))");
    expect(print(parse("create table [z](\"a\" `b`, 'c')"))).toBe("CREATE TABLE [z] (\"a\" `b`, 'c')");
    expect(print(parse("create virtual table z using m(a  /* x */ b, (c,d))"))).toBe(
      "CREATE VIRTUAL TABLE z USING m(a  /* x */ b, (c,d))",
    );
  });

  it("puts a table's elements one per line when it doesn't fit", () => {
    expect(print(parse("create table z(alpha integer primary key, beta text not null) strict"), 30)).toBe(
      "CREATE TABLE z (\n  alpha integer PRIMARY KEY,\n  beta text NOT NULL\n) STRICT",
    );
    expect(print(parse("create table z(a, check(1) check(2))"), 1)).toBe(
      "CREATE TABLE z (\n  a,\n  CHECK (1) CHECK (2)\n)",
    );
  });

  it("parenthesises a built DEFAULT that isn't a literal, a signed literal or a word", () => {
    const stmt = parse("create table z(a default 1)") as Extract<TableStmt, { kind: "createTable" }>;
    const value = parse("create table z(a default (1 + 1))") as Extract<TableStmt, { kind: "createTable" }>;
    const built = {
      ...stmt,
      columns: [{ ...stmt.columns[0]!, constraints: [{ ...value.columns[0]!.constraints[0]!, parens: undefined }] }],
    } as TableStmt;
    expect(print(built)).toBe("CREATE TABLE z (a DEFAULT (1 + 1))");
  });

  it("refuses to print a tree no text reads back as", () => {
    const stmt = parse("create table z(a int, check (1)), strict") as Extract<TableStmt, { kind: "createTable" }>;
    expect(stmt.optionsComma).toBe(true);
    const throws = (s: object, what: string) => expect(() => print(s as TableStmt), what).toThrow(NotPrintableError);
    throws({ ...stmt, columns: [] }, "a table with no columns");
    throws(
      { ...stmt, constraints: [{ ...stmt.constraints[0]!, noComma: true }] },
      "a first constraint without a comma",
    );
    throws({ ...stmt, options: [] }, "a comma with no table option");
  });

  it("quotes a type's last word where a bare GENERATED ALWAYS would join the generated column", () => {
    const stmt = parse("create table z(b, a x generated always as (1))") as Extract<TableStmt, { kind: "createTable" }>;
    const col = stmt.columns[1]!;
    expect(col.type?.words).toEqual(["x"]);
    const built = {
      ...stmt,
      columns: [
        stmt.columns[0]!,
        {
          ...col,
          type: { ...col.type!, words: ["x", "generated", "always"] },
          constraints: [{ ...col.constraints[0]!, always: undefined }],
        },
      ],
    } as TableStmt;
    expect(print(built)).toBe('CREATE TABLE z (b, a x generated "always" AS (1))');
  });
});
