// The SQLite DML and trigger printer through the shared runners (harness/):
// P1 (parses back to the same tree) and P2 (idempotent) at every width, P3
// (the width-80 family golden), P4 (every variant and field read), over
// dml-corpus.ts, DROP TRIGGER included. The parity goldens take these
// statements in expression-print.test.ts (one writer per golden file). The
// oracle holds the printed text to the engines: the same bytecode (check 1),
// the same tables after running it (the effect check), and the same trigger
// (the trigger check).

import { describe, expect, it } from "vitest";
import { NotPrintableError } from "../../src/shared/print/errors";
import type { Assignment, CreateTrigger, Delete, Insert, TriggerStep, Update, Upsert } from "../../src/sqlite/dml";
import { createSqliteGrammar, type Statement } from "../../src/sqlite/grammar";
import { createSqlitePrinter } from "../../src/sqlite/print";
import { familyGolden, idempotent, parsesBack, printedCoverage, WIDTHS } from "../harness/round-trip";
import { sqliteStatements } from "../sqlite-adapter";
import { DML_STATEMENTS, PRINTER_CASES } from "./dml-corpus";

/** Every DML and trigger variant; the type checker keeps each list complete. */
const STMT_KINDS: Record<
  Insert["kind"] | Update["kind"] | Delete["kind"] | CreateTrigger["kind"] | "dropTrigger",
  true
> = {
  insert: true,
  update: true,
  delete: true,
  createTrigger: true,
  dropTrigger: true,
};
const SOURCE_KINDS: Record<Insert["source"]["kind"], true> = { defaultValues: true, query: true };
const ACTION_KINDS: Record<Upsert["action"]["kind"], true> = { nothing: true, update: true };
const EVENT_KINDS: Record<CreateTrigger["event"]["kind"], true> = { insert: true, delete: true, update: true };
const STEP_KINDS: Record<TriggerStep["kind"], true> = { select: true, insert: true, update: true, delete: true };
const KINDS = [
  ...new Set([
    ...Object.keys(STMT_KINDS),
    ...Object.keys(SOURCE_KINDS),
    ...Object.keys(ACTION_KINDS),
    ...Object.keys(EVENT_KINDS),
    ...Object.keys(STEP_KINDS),
  ]),
];

const d = sqliteStatements();
const cases = DML_STATEMENTS.flatMap((source) => d.parse(source).map((stmt) => ({ source, stmt })));
const parse = (text: string): Statement => createSqliteGrammar().statement.parse(text);
const print = (s: Statement, width?: number): string => createSqlitePrinter().stmt(s, { width });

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

describe("the SQLite DML and trigger printer", () => {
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
    await expect(familyGolden(d, pinned)).toMatchFileSnapshot("../stringify.sqlite.dml.golden.sql");
  });

  it("P4: reads every variant and field of the trees it prints", () => {
    const dml = cases.filter(({ stmt }) => stmt.kind in STMT_KINDS);
    expect(printedCoverage(d, dml, KINDS)).toEqual({ kinds: [], fields: [] });
  });

  it("pins every kind in the family golden, and the corpus has each", () => {
    const seen = kindsIn(cases.map(({ stmt }) => stmt));
    const pinned = kindsIn(cases.filter(({ source }) => PRINTER_CASES.includes(source)).map(({ stmt }) => stmt));
    for (const kind of KINDS) {
      expect(seen.has(kind), `corpus: ${kind}`).toBe(true);
      expect(pinned.has(kind), `family golden: ${kind}`).toBe(true);
    }
  });

  it("keeps spellings: REPLACE, OR, ==, a one-column list, TEMP or TEMPORARY, FOR EACH ROW, no timing", () => {
    expect(print(parse("replace into t values (1)"))).toBe("REPLACE INTO t VALUES (1)");
    expect(print(parse("insert or replace into t values (1)"))).toBe("INSERT OR REPLACE INTO t VALUES (1)");
    expect(print(parse("update t set a == 1, (b) = (2)"))).toBe("UPDATE t SET a == 1, (b) = 2");
    expect(print(parse("create temporary trigger z insert on t for each row begin select 1; end"))).toBe(
      "CREATE TEMPORARY TRIGGER z INSERT ON t FOR EACH ROW BEGIN SELECT 1; END",
    );
    expect(print(parse("drop trigger if exists z"))).toBe("DROP TRIGGER IF EXISTS z");
  });

  it("puts a clause per line when a statement doesn't fit, and a trigger's steps on their own lines", () => {
    expect(print(parse("update t set a = 1 where b = 2 returning a"), 20)).toBe(
      "UPDATE t\nSET a = 1\nWHERE b = 2\nRETURNING a",
    );
    expect(print(parse("create trigger z after insert on t begin select 1; delete from log; end"), 40)).toBe(
      "CREATE TRIGGER z AFTER INSERT ON t\nBEGIN\n  SELECT 1;\n  DELETE FROM log;\nEND",
    );
  });

  it("prints a built name bare where its slot takes the word, else double-quoted", () => {
    // Every keyword in every DML and trigger slot reads back: quoting.test.ts.
    // oracle: dml name probe: insert target, order
    const t = parse("insert into t values (1)") as Insert;
    expect(print({ ...t, table: { parts: ["order"] } })).toBe('INSERT INTO "order" VALUES (1)');
    expect(print({ ...t, table: { parts: ["abort"] } })).toBe("INSERT INTO abort VALUES (1)");
    // A trigger's name refuses IF as well (`head`).
    const z = parse("create trigger z after insert on t begin select 1; end") as CreateTrigger;
    expect(print({ ...z, name: { parts: ["if"] } })).toBe('CREATE TRIGGER "if" AFTER INSERT ON t BEGIN SELECT 1; END');
  });

  it("refuses to print a tree no text reads back as", () => {
    const throws = (stmt: object, what: string) =>
      expect(() => print(stmt as Statement), what).toThrow(NotPrintableError);
    const ins = parse("insert into u select 1 where 1 on conflict (id) do nothing on conflict do nothing") as Insert;
    throws({ ...ins, verb: "replace", or: "ignore" }, "REPLACE with OR");
    throws({ ...ins, source: { kind: "defaultValues" } }, "an upsert after DEFAULT VALUES");
    throws({ ...ins, upsert: [ins.upsert![1]!, ins.upsert![0]!] }, "an upsert without a target first");
    throws({ ...ins, upsert: [] }, "an empty upsert list");
    throws({ ...ins, columns: [] }, "an empty column list");
    throws({ ...ins, returning: [] }, "an empty RETURNING");
    throws({ ...ins, table: { parts: ["a", "b", "c"] } }, "a three-part table");
    const open = parse("insert into u select * from u where 1 on conflict do nothing") as Insert;
    const q = open.source as Extract<Insert["source"], { kind: "query" }>;
    const body = q.body as Extract<typeof q.body, { kind: "select" }>;
    throws({ ...open, source: { ...q, body: { ...body, where: undefined } } }, "an upsert after an open FROM item");
    const upd = parse("update t set (a, b) = (1, 2)") as Update;
    const item = upd.set[0]!;
    throws({ ...upd, set: [] }, "an empty SET");
    throws({ ...upd, set: [{ ...item, value: { kind: "number", raw: "1" } } as Assignment] }, "two columns, one value");
    throws({ ...upd, set: [{ ...item, list: undefined }] }, "two columns without a list");
    throws({ ...upd, set: [{ ...item, columns: [] }] }, "a SET item with no columns");
    const trig = parse(
      "create trigger z after insert on t begin insert into log values (1) on conflict (x) do nothing; update log set x = 1; delete from log; end",
    ) as CreateTrigger;
    const [i, u, del] = trig.body as [Insert, Update, Delete];
    const step = (s: TriggerStep, what: string) => throws({ ...trig, body: [s] }, what);
    throws({ ...trig, body: [] }, "a trigger with no steps");
    throws({ ...trig, temp: "temp", name: { parts: ["main", "z"] } }, "a TEMP trigger with a qualified name");
    throws({ ...trig, when: { kind: "param", text: "?" } }, "a parameter in a trigger");
    step({ ...i, source: { kind: "defaultValues" }, upsert: undefined }, "DEFAULT VALUES in a trigger");
    step({ ...i, returning: [{ kind: "star", span: i.span }] }, "RETURNING in a trigger");
    step({ ...i, table: { parts: ["main", "log"] } }, "a qualified target in a trigger");
    step(
      { ...i, with: (parse("with c as (select 1) select 1") as Extract<Statement, { kind: "select" }>).query.with },
      "WITH",
    );
    const target = i.upsert![0]!.target!;
    step(
      {
        ...i,
        upsert: [{ ...i.upsert![0]!, target: { ...target, columns: [{ ...target.columns[0]!, nulls: "first" }] } }],
      },
      "NULLS in a trigger's upsert target",
    );
    step({ ...u, returning: [{ kind: "star", span: u.span }] }, "RETURNING on UPDATE in a trigger");
    step({ ...u, indexed: { not: true } }, "NOT INDEXED in a trigger");
    step({ ...del, indexed: { by: { name: "ti" } } }, "INDEXED BY in a trigger");
    step({ ...del, returning: [{ kind: "star", span: del.span }] }, "RETURNING on DELETE in a trigger");
    throws({ ...trig, event: { kind: "update", columns: [] } }, "an empty UPDATE OF list");
  });
});
