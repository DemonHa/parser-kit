// Pins the SQLite oracle classifier's engine-free parts (oracle-classes.ts):
// the statement kind the rules are keyed on, the rules whose class depends on
// the engine or the row, and whether an answer means the engine read the
// whole text.

import { createInputStream } from "@parser-kit/core";
import { describe, expect, it } from "vitest";
import { createSqliteLexer } from "../../src/sqlite/lexer";
import { scanScript } from "../../src/sqlite/script";
import { classify, readAll, type StatementKind, statementKind } from "./oracle-classes";
import { ORACLE_ROWS, textOf } from "./oracle-corpus";
import { SCRIPT_ROWS } from "./script-rows";

describe("statementKind", () => {
  it("reads the kind the rules are keyed on", () => {
    const cases: [string, StatementKind][] = [
      ["select 1", "select"],
      ["values (1)", "select"],
      ["with c as (select 1) select * from c", "select"],
      ["with c(x) as (select 1), d as (values (2)) insert into t select * from c", "insert"],
      ["with c as (select 1) update t set a = 1", "update"],
      ["with c as (select 1) delete from t", "delete"],
      ["replace into t values (1)", "insert"],
      ["explain select 1", "select"],
      ["explain query plan update t set a = 1", "update"],
      ["  /* c */ ; -- x\n  pragma foreign_keys = off", "pragma"],
      ["create table z(a)", "create_table"],
      ["create temp table z(a)", "create_table"],
      ["create temporary view w as select 1", "create_view"],
      ["create unique index i on t(a)", "create_index"],
      ["create temp trigger r after insert on t begin select 1; end", "create_trigger"],
      ["create virtual table f using fts5(x)", "create_vtab"],
      ["alter table t add x", "alter_add_column"],
      ["alter table t add column x int", "alter_add_column"],
      ["alter table main.t add column x", "alter_add_column"],
      ["alter table t add check (a > 0)", "alter"],
      ["alter table s.t add constraint c check (a > 0)", "alter"],
      ["alter table t rename to z", "alter"],
      ["drop table t", "drop"],
      ["begin", "other"],
      ["select 1 @", "select"],
      // A quoted name is a column, never ADD CHECK / ADD CONSTRAINT.
      ['alter table t add "check" int', "alter_add_column"],
      ["alter table t add [constraint] int", "alter_add_column"],
    ];
    for (const [sql, kind] of cases) expect(statementKind(sql), sql).toBe(kind);
  });
});

describe("classify", () => {
  it("keys a message on the statement kind", () => {
    expect(classify("3.55", "create_trigger", "no such table: main.x")?.classes).toEqual(["stopped"]);
    expect(classify("3.55", "select", "no such table: x")?.classes).toEqual(["invalid"]);
    expect(classify("3.55", "create_table", "table t already exists")?.classes).toEqual(["stopped"]);
    expect(classify("3.55", "create_view", "table t already exists")?.classes).toEqual(["invalid"]);
  });

  it("keys a message on the engine", () => {
    expect(classify("3.55", "select", "all VALUES must have the same number of terms")).toEqual({
      classes: ["check"],
      check: "values terms",
    });
    expect(classify("3.39", "select", "all VALUES must have the same number of terms")?.classes).toEqual(["invalid"]);
  });

  // 3.39's table lookup runs at ADD; its column checks, like 3.55's, run as the column definition is reduced.
  it("leaves ADD COLUMN's lookups to the row on 3.55, and stops 3.39's table lookups", () => {
    for (const message of [
      "no such table: x",
      "virtual tables may not be altered",
      "Cannot add a column to a view",
      "table sqlite_master may not be altered",
    ]) {
      expect(classify("3.55", "alter_add_column", message)?.classes, message).toEqual(["stopped", "invalid"]);
      expect(classify("3.39", "alter_add_column", message)?.classes, message).toEqual(["stopped"]);
    }
    for (const message of ["duplicate column name: a", "no such collation sequence: x"]) {
      for (const engine of ["3.55", "3.39"] as const) {
        expect(classify(engine, "alter_add_column", message)?.classes, `${engine} ${message}`).toEqual([
          "stopped",
          "invalid",
        ]);
      }
    }
  });

  it("knows no class for a message no rule covers", () => {
    expect(classify("3.55", "select", "something new")).toBeUndefined();
  });
});

describe("readAll", () => {
  it("is true when every statement was read: all accepted, or the failing one invalid and last", () => {
    const invalid = { status: "invalid" as const, message: "no such table: x", statements: 0 };
    expect(readAll("select 1; select 2", { status: "accepted", statements: 2 })).toBe(true);
    expect(readAll("select * from x", invalid)).toBe(true);
    expect(readAll("select * from x;", invalid)).toBe(true);
    expect(readAll("select * from x; ; -- c\n /* d */ ;", invalid)).toBe(true);
    expect(readAll("select * from x where a = ';'", invalid)).toBe(true);
    expect(readAll("select * from x where a = ';x'; ", invalid)).toBe(true);
    // A statement after the failing one was never read.
    expect(readAll("select * from x; select 2", invalid)).toBe(false);
    expect(readAll("select * from x; -- c\n select 2", invalid)).toBe(false);
    // The failing statement is the second (`at` is its byte offset), and nothing follows it.
    expect(readAll("select 1; select * from x", { ...invalid, at: 9, statements: 1 })).toBe(true);
    expect(readAll("select 1; select * from x; select 3", { ...invalid, at: 9, statements: 1 })).toBe(false);
    // Quoted names and comments hold `;` and quotes that end nothing.
    expect(readAll('select "a;b", [c;d], `e;f` from x', invalid)).toBe(true);
    expect(readAll("select a from x -- a;b", invalid)).toBe(true);
    expect(readAll("select a from x /* a;b */", invalid)).toBe(true);
    expect(readAll("select a from x; -- don't\n select 'a'", invalid)).toBe(false);
    // A trigger body's `;` ends no statement; the `;` after END does.
    const trigger = "create trigger r after insert on t begin select * from x; end";
    expect(readAll(trigger, invalid)).toBe(true);
    expect(readAll(`${trigger}; select 2`, invalid)).toBe(false);
    const withCase = "create trigger r after insert on t begin select case when a then 1 end from x; end";
    expect(readAll(withCase, invalid)).toBe(true);
    expect(readAll(`${withCase}; select 2`, invalid)).toBe(false);
    // END is a plain name in a body (L6): the trigger's own END is the first one right after a `;`.
    for (const step of [
      "update x set end = 1",
      "insert into x(end) values (1)",
      "delete from x where end",
      "select end from x",
      "select 1 as end",
      "select x.end from x",
    ]) {
      const named = `create trigger r after insert on t begin ${step}; end`;
      expect(readAll(named, invalid), step).toBe(true);
      expect(readAll(`${named}; select 2`, invalid), step).toBe(false);
    }
    // A refusal never read the whole text.
    expect(readAll("selec 1", { status: "rejected", message: 'near "selec": syntax error', statements: 0 })).toBe(
      false,
    );
  });
});

// L4 mirrors the end-of-statement shape rules its statements raise, and L5
// CREATE VIEW's parameter rule: each is a `check` in its own statement kind
// only, and stays `invalid` elsewhere (in ADD COLUMN a STRICT or WITHOUT ROWID
// message depends on the target table).
describe("the shape rules L4 and L5 mirror", () => {
  const SHAPES: [string, StatementKind, string][] = [
    ["PRIMARY KEY missing on table z", "create_table", "without rowid key"],
    ["AUTOINCREMENT not allowed on WITHOUT ROWID tables", "create_table", "without rowid autoincrement"],
    ["missing datatype for z.a", "create_table", "strict datatype"],
    ['unknown datatype for z.a: "INT(10)"', "create_table", "strict datatype"],
    ["must have at least one non-generated column", "create_table", "generated only"],
    ["Cannot add a PRIMARY KEY column", "alter_add_column", "add column key"],
    ["Cannot add a UNIQUE column", "alter_add_column", "add column key"],
    ["unsupported use of NULLS FIRST", "create_index", "index nulls"],
    // L5, under L4's precedent: sqlite3CreateView raises it first, before any name lookup.
    ["parameters are not allowed in views", "create_view", "view parameters"],
  ];

  it("are checks in their own kind, on both engines", () => {
    for (const [message, kind, check] of SHAPES) {
      for (const engine of ["3.55", "3.39"] as const) {
        expect(classify(engine, kind, message), `${engine} ${kind}: ${message}`).toEqual({ classes: ["check"], check });
      }
    }
  });

  it("stay invalid in other kinds", () => {
    const others: [string, StatementKind][] = [
      ["missing datatype for t.d", "alter_add_column"],
      ['unknown datatype for t.d: "foo"', "alter_add_column"],
      ["PRIMARY KEY missing on table t", "alter_add_column"],
      ["missing datatype for z.a", "select"],
      ["PRIMARY KEY missing on table z", "select"],
      ["Cannot add a UNIQUE column", "create_table"],
      ["unsupported use of NULLS FIRST", "insert"],
      ["parameters are not allowed in views", "select"],
    ];
    for (const [message, kind] of others) {
      expect(classify("3.55", kind, message)?.classes, `${kind}: ${message}`).toEqual(["invalid"]);
    }
  });
});

// readAll keeps its own copy of the trigger-END rule (a trigger ends at the first `;` after the first `end` that
// follows a `;`); scanScript (src/sqlite/script.ts) follows sqlite3_complete. They must agree on where the first
// statement of every `stmt` and `script` row ends: readAll calls an `invalid` first statement the whole text
// exactly when only `;`s (and comments) follow that end.
describe("readAll against scanScript", () => {
  const lexes = (text: string) => {
    try {
      const stream = createSqliteLexer().lexer.tokenize(createInputStream(text));
      while (stream.next() !== null);
      return true;
    } catch {
      return false;
    }
  };
  it("ends every row's first statement where scanScript does", () => {
    const texts = [
      ...ORACLE_ROWS.filter((row) => "stmt" in row).map(textOf),
      ...SCRIPT_ROWS.map((row) => row.script),
    ].filter(lexes);
    expect(texts.length).toBeGreaterThan(1500);
    const differences: string[] = [];
    for (const text of texts) {
      const [first] = scanScript(text).ends;
      const rest = first === undefined ? "" : text.slice(first);
      const only = rest.replace(/--[^\n]*(\n|$)|\/\*[\s\S]*?(\*\/|$)/g, " ").replace(/[\s;]/g, "") === "";
      const ours = readAll(text, { status: "invalid", statements: 0 });
      if (ours !== only) differences.push(`readAll ${ours}, scanScript ${only}: ${JSON.stringify(text)}`);
    }
    expect(differences).toEqual([]);
  });
});
