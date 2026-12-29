// The SQLite session printer through the shared runners (harness/): P1
// (parses back to the same tree) and P2 (idempotent) at every width, P3 (the
// width-80 family golden), P4 (every variant and field read), over
// session-corpus.ts. The parity goldens take these statements in
// expression-print.test.ts (one writer per golden file). The oracle holds the
// printed text to the engines (check 1 and the PRAGMA read-back,
// oracle.test.ts).

import { describe, expect, it } from "vitest";
import { NotPrintableError } from "../../src/shared/print/errors";
import { createSqliteGrammar, type Expr, type Statement } from "../../src/sqlite/grammar";
import { createSqlitePrinter } from "../../src/sqlite/print";
import type { PragmaValue, SessionKind, SessionStmt } from "../../src/sqlite/session";
import { familyGolden, idempotent, parsesBack, printedCoverage, WIDTHS } from "../harness/round-trip";
import { sqliteStatements } from "../sqlite-adapter";
import { PRINTER_CASES, STATEMENTS } from "./session-corpus";

/** Every session variant; the type checker keeps each list complete. */
const SESSION_KINDS: Record<SessionKind, true> = {
  pragma: true,
  begin: true,
  commit: true,
  rollback: true,
  savepoint: true,
  release: true,
  attach: true,
  detach: true,
  vacuum: true,
  analyze: true,
  reindex: true,
  explain: true,
};
const PRAGMA_VALUE_KINDS: Record<PragmaValue["kind"], true> = { pragmaName: true, pragmaNumber: true };
const KINDS = [...Object.keys(SESSION_KINDS), ...Object.keys(PRAGMA_VALUE_KINDS)];

const d = sqliteStatements();
const cases = STATEMENTS.flatMap((source) => d.parse(source).map((stmt) => ({ source, stmt })));
const parse = (text: string): Statement => createSqliteGrammar().statement.parse(text);
const print = (s: Statement, width?: number): string => createSqlitePrinter().stmt(s, { width });
const session = <K extends SessionKind>(text: string, kind: K) => {
  const s = parse(text);
  expect(s.kind).toBe(kind);
  return s as Extract<SessionStmt, { kind: K }>;
};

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

describe("the SQLite session printer", () => {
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
    await expect(familyGolden(d, pinned)).toMatchFileSnapshot("../stringify.sqlite.session.golden.sql");
  });

  it("P4: reads every variant and field of the trees it prints", () => {
    const own = cases.filter(({ stmt }) => SESSION_KINDS[stmt.kind as SessionKind]);
    expect(printedCoverage(d, own, KINDS)).toEqual({ kinds: [], fields: [] });
  });

  it("pins every kind in the family golden, and the corpus (the parity goldens' source) has each", () => {
    const seen = kindsIn(cases.map(({ stmt }) => stmt));
    const pinned = kindsIn(cases.filter(({ source }) => PRINTER_CASES.includes(source)).map(({ stmt }) => stmt));
    for (const kind of KINDS) {
      expect(seen.has(kind), `corpus: ${kind}`).toBe(true);
      expect(pinned.has(kind), `family golden: ${kind}`).toBe(true);
    }
  });

  it("keeps spellings: =, == or (…), a sign, COMMIT or END, TRANSACTION, SAVEPOINT, DATABASE, the mode", () => {
    expect(print(parse("pragma x == 1"))).toBe("PRAGMA x == 1");
    expect(print(parse("pragma x(+1)"))).toBe("PRAGMA x(+1)");
    expect(print(parse("pragma x = - 1"))).toBe("PRAGMA x = -1");
    expect(print(parse("end transaction"))).toBe("END TRANSACTION");
    expect(print(parse("commit"))).toBe("COMMIT");
    expect(print(parse("begin deferred"))).toBe("BEGIN DEFERRED");
    expect(print(parse("rollback to savepoint s"))).toBe("ROLLBACK TO SAVEPOINT s");
    expect(print(parse("attach database 'f' as x"))).toBe("ATTACH DATABASE 'f' AS x");
    expect(print(parse("detach x"))).toBe("DETACH x");
    expect(print(parse("pragma 'a'.\"b\" = [on]"))).toBe("PRAGMA 'a'.\"b\" = [on]");
  });

  it("parenthesises ATTACH's and DETACH's first expression when it would start with a bare `database`", () => {
    // oracle: attach: DATABASE in parentheses
    expect(print(parse("attach (database) as x"))).toBe("ATTACH (database) AS x");
    expect(print(parse("attach (database(1)) as x"))).toBe("ATTACH (database(1)) AS x");
    expect(print(parse("attach (database.x) as y"))).toBe("ATTACH (database.x) AS y");
    expect(print(parse("attach (database || 'f') as x"))).toBe("ATTACH (database || 'f') AS x");
    expect(print(parse("detach (DataBase)"))).toBe("DETACH (DataBase)");
    // Not after DATABASE, nor for a longer name or a quoted one.
    expect(print(parse("attach database database as x"))).toBe("ATTACH DATABASE database AS x");
    expect(print(parse("attach databases as x"))).toBe("ATTACH databases AS x");
    expect(print(parse('attach "database" as x'))).toBe('ATTACH "database" AS x');
  });

  it("prints a built name bare where its slot takes the word, else double-quoted", () => {
    const pragma = session("pragma x = y", "pragma");
    const value = (name: string) =>
      print({ ...pragma, value: { kind: "pragmaName", name: { name }, span: pragma.span } });
    expect(value("on")).toBe("PRAGMA x = on");
    expect(value("delete")).toBe("PRAGMA x = delete");
    expect(value("order")).toBe('PRAGMA x = "order"');
    expect(value("1x")).toBe('PRAGMA x = "1x"');
    const release = session("release s", "release");
    expect(print({ ...release, name: { name: "savepoint" } })).toBe('RELEASE "savepoint"');
    expect(print({ ...release, savepoint: true, name: { name: "savepoint" } })).toBe("RELEASE SAVEPOINT savepoint");
    const rollback = session("rollback to s", "rollback");
    expect(print({ ...rollback, to: { name: { name: "savepoint" } } })).toBe('ROLLBACK TO "savepoint"');
    const savepoint = session("savepoint s", "savepoint");
    expect(print({ ...savepoint, name: { name: "savepoint" } })).toBe("SAVEPOINT savepoint");
    expect(print({ ...savepoint, name: { name: "on" } })).toBe('SAVEPOINT "on"');
    const vacuum = session("vacuum main", "vacuum");
    expect(print({ ...vacuum, schema: { name: "into" } })).toBe('VACUUM "into"');
    const begin = session("begin transaction tx", "begin");
    expect(print({ ...begin, name: { name: "to" } })).toBe('BEGIN TRANSACTION "to"');
  });

  it("parenthesises a built `database` name that leads ATTACH's or DETACH's expression", () => {
    const attach = session("attach 'f' as x", "attach");
    const database: Expr = { kind: "name", parts: ["database"], span: attach.span };
    expect(print({ ...attach, file: database })).toBe("ATTACH (database) AS x");
    expect(print({ ...attach, database: true, file: database })).toBe("ATTACH DATABASE database AS x");
    const call: Expr = { kind: "call", name: "database", args: [database], span: attach.span };
    expect(print({ ...attach, file: call })).toBe("ATTACH (database(database)) AS x");
  });

  it("refuses to print a tree no text reads back as", () => {
    const throws = (s: object, what: string) => expect(() => print(s as Statement), what).toThrow(NotPrintableError);
    const pragma = session("pragma x = 1", "pragma");
    const number = (raw: string) => ({ ...pragma, value: { kind: "pragmaNumber", raw, span: pragma.span } });
    throws(number("1_000"), "a digit-separated number");
    throws(number("-1"), "a sign inside the number");
    throws(number("x"), "a word as a number");
    throws(number(""), "an empty number");
    throws({ ...pragma, value: undefined }, "a form with no value");
    throws({ ...pragma, name: { parts: [] } }, "a pragma name of no parts");
    throws({ ...pragma, name: { parts: ["a", "b", "c"] } }, "a pragma name of three parts");
    const begin = session("begin transaction tx", "begin");
    throws({ ...begin, transaction: undefined }, "BEGIN with a name and no TRANSACTION");
    throws({ ...session("commit transaction tx", "commit"), transaction: undefined }, "COMMIT likewise");
    throws({ ...session("rollback transaction tx", "rollback"), transaction: undefined }, "ROLLBACK likewise");
    throws({ ...session("analyze a.b", "analyze"), name: { parts: ["a", "b", "c"] } }, "ANALYZE of three parts");
    throws({ ...session("reindex a", "reindex"), name: { parts: [] } }, "REINDEX of no parts");
    const explain = session("explain begin", "explain");
    throws({ ...explain, stmt: explain }, "an EXPLAIN of an EXPLAIN");
  });

  it("keeps a statement on one line, and breaks only inside long expressions", () => {
    expect(print(parse("pragma main.user_version = 7"), 1)).toBe("PRAGMA main.user_version = 7");
    expect(print(parse("begin immediate transaction tx"), 1)).toBe("BEGIN IMMEDIATE TRANSACTION tx");
    expect(print(parse("attach 'a' || 'b' as x"), 1)).toBe("ATTACH 'a' ||\n  'b' AS x");
  });
});
