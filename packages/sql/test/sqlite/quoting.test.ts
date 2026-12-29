// The SQLite printer's quoting rule, with no engine: a built name (no quote of
// its own) prints bare exactly where its position's list (PRINTER_QUOTES:
// refused by either engine there, from engine-lists.golden.json) lets the word
// through and it lexes as one bare name; elsewhere it prints double-quoted. A
// parsed name keeps its own quote. The oracle checks each recorded list
// against the engines; this holds the printer to the lists, in every DDL,
// query and DML position, and checks that what it prints reads back.

import { stripSpans } from "@parser-kit/core";
import { describe, expect, it } from "vitest";
import { createSqliteGrammar } from "../../src/sqlite/grammar";
import { KEYWORDS, PRINTER_QUOTES } from "../../src/sqlite/keywords";
import { createSqlitePrinter } from "../../src/sqlite/print";
import { nameIn } from "../../src/sqlite/print/names";
import type { TableStmt } from "../../src/sqlite/tables";

const statements = createSqliteGrammar().statements;
const printer = createSqlitePrinter();

/** Statements with `W` where a name goes, and the position that name is printed in (L4's DDL, L5's queries). */
const SLOTS: [string, string][] = [
  ["create table W(a)", "head"],
  ["create table if not exists W(a)", "column"],
  ["create table z(W int)", "column"],
  ["create table z(a W)", "type"],
  ["create table z(a constraint W check (1))", "column"],
  ["create table z(a references W(W) match W)", "column"],
  ["create table z(a default W)", "default"],
  ["create table z(a collate W)", "collation"],
  ["create index W on W(a)", "head"],
  ["create virtual table W using W", "head"],
  ["alter table W rename to W", "column"],
  ["alter table t add W", "altered"],
  ["alter table t add column W", "column"],
  ["alter table t rename W to W", "altered"],
  ["alter table t drop W", "altered"],
  ["drop table W", "head"],
  // L5's query slots.
  ["select 1 as W", "column"],
  ["select 1 W", "alias"],
  ["select * from W.W", "column"],
  ["select * from t W where 1", "tableAlias"],
  ["select * from (select 1) W where 1", "tableAlias"],
  ["select * from W(1)", "column"],
  ["select * from t indexed by W", "column"],
  ["select * from t join u using (W)", "column"],
  ["select W.* from t", "qualifier"],
  ["with W as (select 1) select 1", "cte"],
  ["with c(W) as (select 1) select 1", "column"],
  ["select 1 from t window W as ()", "window"],
  ["select count(*) over W from t window W as ()", "window"],
  ["select count(*) over (W) from t", "windowBase"],
  ["create view W as select 1", "head"],
  ["create view z(W) as select 1", "column"],
  ["drop view W", "head"],
  ["create table W as select 1", "head"],
  // L6's DML and trigger slots.
  ["insert into W.W as W (W) values (1)", "column"],
  ["replace into W values (1)", "column"],
  ["update W as W indexed by W set W = 1, (W) = (1)", "column"],
  ["insert into u values (1) on conflict do update set W = 1", "column"],
  ["delete from W as W", "column"],
  ["delete from t returning a as W", "column"],
  ["delete from t returning a W", "alias"],
  ["create trigger W after update of W on W.W begin update W set W = 1; end", "head"],
  ["create trigger if not exists W after insert on t begin select 1; end", "column"],
  ["drop trigger W", "head"],
];

/** `template` with every `W` replaced by a name built with no quote, printed, as the printer prints the tree. */
const roundTrip = (template: string, word: string): { printed: string; same: boolean } => {
  // Parse with a placeholder, then put the word into the tree as a built name (no quote).
  const parsed = statements.parse(template.replaceAll("W", "placeholder_w"));
  const built = JSON.parse(JSON.stringify(parsed), (_, value) =>
    value === "placeholder_w" ? word : value,
  ) as TableStmt[];
  const printed = printer.statements(built);
  let back: unknown;
  try {
    back = statements.parse(printed);
  } catch {
    return { printed, same: false };
  }
  // The printer may quote a built name: the names must read back the same, quoted or not.
  const unquoted = (value: unknown) =>
    JSON.stringify(stripSpans(value), (key, v) => (key === "quote" || key === "quotes" ? undefined : v));
  return { printed, same: unquoted(back) === unquoted(built) };
};

describe("the SQLite printer's quoting", () => {
  it("prints a built name bare exactly where its position's list lets the word through", () => {
    for (const position of Object.keys(PRINTER_QUOTES) as (keyof typeof PRINTER_QUOTES)[]) {
      for (const word of KEYWORDS) {
        const lower = word.toLowerCase();
        expect(nameIn(lower, undefined, position), `${position}: ${word}`).toBe(
          PRINTER_QUOTES[position].has(word) ? `"${lower}"` : lower,
        );
      }
    }
  });

  it("reads back every keyword, as a built name, in every DDL and query position", () => {
    const failures: string[] = [];
    for (const [template] of SLOTS) {
      for (const word of [
        ...KEYWORDS.map((w) => w.toLowerCase()),
        "Order",
        "1",
        "1e5",
        "0x1",
        "1_0",
        "_1",
        "x_1",
        'a"b',
      ]) {
        const { printed, same } = roundTrip(template, word);
        if (!same) failures.push(`${template} with ${JSON.stringify(word)}: ${printed}`);
      }
    }
    expect(failures).toEqual([]);
  });

  it("quotes RETURNING everywhere, IF after CREATE TABLE, COLUMN after ADD, and the literals as a DEFAULT word", () => {
    for (const [template, position] of SLOTS) {
      expect(roundTrip(template, "returning").printed, `${position}: ${template}`).toContain('"returning"');
    }
    expect(roundTrip("create table W(a)", "if").printed).toBe('CREATE TABLE "if" (a);');
    expect(roundTrip("create table if not exists W(a)", "if").printed).toBe("CREATE TABLE IF NOT EXISTS if (a);");
    expect(roundTrip("alter table t add W", "column").printed).toBe('ALTER TABLE t ADD "column";');
    expect(roundTrip("alter table t add column W", "column").printed).toBe("ALTER TABLE t ADD COLUMN column;");
    for (const word of ["null", "current_time", "current_date", "current_timestamp", "left", "1"]) {
      expect(roundTrip("create table z(a default W)", word).printed).toBe(`CREATE TABLE z (a DEFAULT "${word}");`);
    }
    expect(roundTrip("create table z(a default W)", "abc").printed).toBe("CREATE TABLE z (a DEFAULT abc);");
    // The one word refused by 3.39 only, as a function name: 3.55 calls `left(1)`.
    expect(nameIn("left", undefined, "function")).toBe('"left"');
  });

  it("keeps a parsed name's quote", () => {
    const [stmt] = statements.parse('create table [order](`key` \'text\', "a""b")');
    expect(printer.stmt(stmt!)).toBe('CREATE TABLE [order] (`key` \'text\', "a""b")');
  });
});
