// The SQLite query printer through the shared runners (harness/): P1 (parses
// back to the same tree) and P2 (idempotent) at every width, P3 (the width-80
// family golden), P4 (every variant and field read), over query-corpus.ts. The
// parity goldens take these statements in expression-print.test.ts (one writer
// per golden file). The oracle holds the printed text to the engines' bytecode
// (check 1) and schemas (check 3, for views and CREATE TABLE … AS).

import { describe, expect, it } from "vitest";
import { NotPrintableError } from "../../src/shared/print/errors";
import { createSqliteGrammar, type Statement } from "../../src/sqlite/grammar";
import { createSqlitePrinter } from "../../src/sqlite/print";
import type { FrameBound, Join, QueryBody, SelectItem, TableRef } from "../../src/sqlite/select";
import { familyGolden, idempotent, parsesBack, printedCoverage, WIDTHS } from "../harness/round-trip";
import { sqliteStatements } from "../sqlite-adapter";
import { PRINTER_CASES, QUERY_STATEMENTS } from "./query-corpus";

/** Every query node variant; the type checker keeps each list complete. */
const STMT_KINDS: Record<"select" | "createView" | "dropView" | "createTableAs", true> = {
  select: true,
  createView: true,
  dropView: true,
  createTableAs: true,
};
const BODY_KINDS: Record<QueryBody["kind"], true> = { select: true, values: true, setOp: true };
const ITEM_KINDS: Record<SelectItem["kind"], true> = { star: true, tableStar: true, expr: true };
const REF_KINDS: Record<TableRef["kind"], true> = { table: true, function: true, subquery: true, parens: true };
const JOIN_KINDS: Record<Join["kind"], true> = { comma: true, join: true };
const BOUND_KINDS: Record<FrameBound["kind"], true> = {
  unboundedPreceding: true,
  unboundedFollowing: true,
  currentRow: true,
  preceding: true,
  following: true,
};
const KINDS = [
  ...new Set([
    ...Object.keys(STMT_KINDS),
    ...Object.keys(BODY_KINDS),
    ...Object.keys(ITEM_KINDS),
    ...Object.keys(REF_KINDS),
    ...Object.keys(JOIN_KINDS),
    ...Object.keys(BOUND_KINDS),
    "query",
    "windowSpec",
    "windowName",
  ]),
];

const d = sqliteStatements();
const cases = QUERY_STATEMENTS.flatMap((source) => d.parse(source).map((stmt) => ({ source, stmt })));
const parse = (text: string): Statement => createSqliteGrammar().statement.parse(text);
const print = (s: Statement, width?: number): string => createSqlitePrinter().stmt(s, { width });
type SelectStmt = Extract<Statement, { kind: "select" }>;
const query = (text: string) => (parse(text) as SelectStmt).query;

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

describe("the SQLite query printer", () => {
  it("has cases", () => {
    expect(cases.length).toBeGreaterThan(600);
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
    await expect(familyGolden(d, pinned)).toMatchFileSnapshot("../stringify.sqlite.query.golden.sql");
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

  it("keeps spellings: DISTINCT or ALL, AS, the join words, LIMIT's comma, UNION ALL, MATERIALIZED", () => {
    expect(print(parse("select all a x, b as y from t left outer join u"))).toBe(
      "SELECT ALL a x, b AS y FROM t LEFT OUTER JOIN u",
    );
    expect(print(parse("select 1 limit 2, 3"))).toBe("SELECT 1 LIMIT 2, 3");
    expect(print(parse("select 1 limit 3 offset 2"))).toBe("SELECT 1 LIMIT 3 OFFSET 2");
    expect(print(parse("select 1 union all select 2"))).toBe("SELECT 1 UNION ALL SELECT 2");
    expect(print(parse("with c as not materialized (select 1) select * from c"))).toBe(
      "WITH c AS NOT MATERIALIZED (SELECT 1) SELECT * FROM c",
    );
    expect(print(parse("select * from (t)"))).toBe("SELECT * FROM (t)");
    // A later WINDOW name is a plain name: `filter` there prints bare.
    expect(print(parse("select 1 from t window x as (), filter as ()"))).toBe(
      "SELECT 1 FROM t WINDOW x AS (), filter AS ()",
    );
    // RECURSIVE is a keyword only right after WITH: a later CTE named `recursive` prints bare.
    expect(print(parse("with a as (select 1), recursive as (select 1) select 1"))).toBe(
      "WITH a AS (SELECT 1), recursive AS (SELECT 1) SELECT 1",
    );
    expect(print(parse("with recursive recursive as (select 1) select 1"))).toBe(
      "WITH RECURSIVE recursive AS (SELECT 1) SELECT 1",
    );
    expect(print(parse("select (a, b) in ((select 1, 2)) from t"))).toBe("SELECT (a, b) IN ((SELECT 1, 2)) FROM t");
  });

  it("puts a clause per line when the query doesn't fit", () => {
    expect(print(parse("select a, b from t where a > 1 order by b limit 1"), 20)).toBe(
      "SELECT a, b\nFROM t\nWHERE a > 1\nORDER BY b\nLIMIT 1",
    );
  });

  it("quotes a bare alias OVER where SQLite's tokenizer would read it as the keyword (built trees only)", () => {
    // oracle: window word: OVER before WINDOW (a name to the tokenizer)
    const q = query("select abs(1) x window w as ()");
    const items = q.body.kind === "select" ? q.body.items : [];
    const built = { ...q, body: { ...q.body, items: [{ ...items[0]!, alias: { name: "over" } }] } };
    const printed = print({ kind: "select", query: built } as Statement);
    expect(printed).toBe('SELECT abs(1) "over" WINDOW w AS ()');
    expect(() => parse(printed)).not.toThrow();
    // oracle: window word: OVER before a JOIN_KW word
    const j = query("select * from (select 1) x natural join u");
    const from = j.body.kind === "select" ? j.body.from! : undefined;
    const ref = from!.items[0]!.ref as Extract<TableRef, { kind: "subquery" }>;
    const joined = {
      ...j,
      body: {
        ...j.body,
        from: { ...from!, items: [{ ...from!.items[0]!, ref: { ...ref, alias: { name: "over" } } }, from!.items[1]!] },
      },
    };
    expect(print({ kind: "select", query: joined } as Statement)).toBe(
      'SELECT * FROM (SELECT 1) "over" NATURAL JOIN u',
    );
    // A parsed bare OVER stays bare: its text was read as a name there.
    expect(print(parse("select abs(1) over"))).toBe("SELECT abs(1) over");
    expect(print(parse("select * from (select 1) over join u"))).toBe("SELECT * FROM (SELECT 1) over JOIN u");
  });

  it("quotes a bare WINDOW before a name and a generated column's AS (built trees only)", () => {
    // oracle: window word: WINDOW as a column before a name and AS
    const s = parse("create table z(b, a x as (1))") as Extract<Statement, { kind: "createTable" }>;
    const col = s.columns[1]!;
    const named = { ...s, columns: [s.columns[0]!, { ...col, name: { name: "window" } }] } as Statement;
    expect(print(named)).toBe('CREATE TABLE z (b, "window" x AS (1))');
    expect(() => parse(print(named))).not.toThrow();
    // oracle: window word: WINDOW in a type before a name and AS
    const typed = {
      ...s,
      columns: [s.columns[0]!, { ...col, type: { ...col.type!, words: ["window", "x"] } }],
    } as Statement;
    expect(print(typed)).toBe('CREATE TABLE z (b, a "window" x AS (1))');
    expect(() => parse(print(typed))).not.toThrow();
    // Parsed, the word was a name there, so it stays bare.
    expect(print(parse("create table z(window int)"))).toBe("CREATE TABLE z (window int)");
    expect(print(parse("create table z(a window int)"))).toBe("CREATE TABLE z (a window int)");
  });

  it("refuses to print a tree no text reads back as", () => {
    const q = query("select a from t join u on 1 window w as (rows 1 preceding) limit 1");
    const sel = q.body as Extract<QueryBody, { kind: "select" }>;
    const items = sel.from!.items;
    const throws = (body: object, what: string, more: object = {}) =>
      expect(() => print({ kind: "select", query: { ...q, body, ...more } } as Statement), what).toThrow(
        NotPrintableError,
      );
    throws({ ...sel, items: [] }, "no items");
    throws(
      { ...sel, from: { ...sel.from!, items: [{ ...items[0]!, join: { kind: "comma" } }, items[1]!] } },
      "a join first",
    );
    throws({ ...sel, from: { ...sel.from!, items: [items[0]!, { ...items[1]!, join: undefined }] } }, "no join later");
    throws({ ...sel, from: { ...sel.from!, items: [{ ...items[0]!, on: items[1]!.on }, items[1]!] } }, "ON first");
    throws(
      { ...sel, from: { ...sel.from!, items: [items[0]!, { ...items[1]!, using: [{ name: "a" }] }] } },
      "ON and USING",
    );
    throws(
      {
        ...sel,
        from: { ...sel.from!, items: [items[0]!, { ...items[1]!, join: { kind: "join", words: ["outer"] } }] },
      },
      "OUTER alone",
    );
    throws(
      {
        ...sel,
        from: { ...sel.from!, items: [items[0]!, { ...items[1]!, join: { kind: "join", words: ["inner", "outer"] } }] },
      },
      "INNER OUTER",
    );
    throws(
      {
        ...sel,
        from: {
          ...sel.from!,
          items: [items[0]!, { ...items[1]!, join: { kind: "join", words: ["left", "constructor"] } }],
        },
      },
      "an Object.prototype key as a join word",
    );
    const spec = sel.windows![0]!.spec;
    const frame = (f: object) => ({
      ...sel,
      windows: [{ ...sel.windows![0]!, spec: { ...spec, frame: { ...spec.frame!, ...f } } }],
    });
    throws(frame({ start: { kind: "unboundedFollowing" } }), "UNBOUNDED FOLLOWING first");
    throws(frame({ end: { kind: "unboundedPreceding" } }), "UNBOUNDED PRECEDING last");
    throws(frame({ start: { kind: "following", value: { kind: "number", raw: "1" } } }), "n FOLLOWING alone");
    throws(
      frame({ start: { kind: "currentRow" }, end: { kind: "preceding", value: { kind: "number", raw: "1" } } }),
      "CURRENT ROW, then PRECEDING",
    );
    throws(sel, "a comma LIMIT without an offset", { limit: { count: q.limit!.count, comma: true } });
    const values = query("values (1)").body;
    throws(values, "ORDER BY after VALUES", { limit: q.limit });
    throws({ ...values, rows: [[]] }, "an empty VALUES row");
    throws(
      { kind: "setOp", op: "union", left: sel, right: { kind: "setOp", op: "union", left: sel, right: sel } },
      "a set operation on the right",
    );
  });
});
