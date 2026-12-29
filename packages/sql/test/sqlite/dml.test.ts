// The SQLite DML and trigger grammar (src/sqlite/dml.ts, and grammar.ts's
// statement dispatch for WITH): the trees it builds, the upsert's ON against a
// join's, the trigger body's restrictions, depth, and the checks SQLite raises
// from its parser actions, in its order and timing. Each case marked `//
// oracle: <note>` is confirmed on both engines by that row of dml-rows.ts.

import { ParseError, stripSpans } from "@parser-kit/core";
import { describe, expect, it } from "vitest";
import type { CreateTrigger, Insert, Update } from "../../src/sqlite/dml";
import { createSqliteGrammar, type Statement } from "../../src/sqlite/grammar";
import { effectUnrunnable } from "./dml-rows";

const parse = (text: string): Statement => createSqliteGrammar().statement.parse(text);
const parseAll = (text: string): Statement[] => createSqliteGrammar().statements.parse(text);
const tree = (text: string) => stripSpans(parse(text));
/** The error a text gets: its message and the text from where it points. */
const error = (text: string): { message: string; at: string } => {
  try {
    parseAll(text);
  } catch (e) {
    expect(e).toBeInstanceOf(ParseError);
    const { msg, start } = e as ParseError;
    return { message: msg, at: text.split("\n")[start.row - 1]!.slice(start.col) };
  }
  throw new Error(`parsed: ${text}`);
};
const parses = (text: string) => expect(() => parseAll(text), text).not.toThrow();
const trig = (body: string) => `create trigger z after insert on t begin ${body} end`;

describe("the SQLite DML grammar", () => {
  describe("INSERT and REPLACE", () => {
    it("reads the verb, OR, the target, an AS alias, columns, a source, upserts and RETURNING", () => {
      // oracle: upsert: a chain of three
      expect(
        tree(
          "insert or ignore into main.t as x (a, b) values (1, 2) on conflict (a) where a > 0 do update set b = 1 where 1 on conflict do nothing returning *",
        ),
      ).toMatchObject({
        kind: "insert",
        verb: "insert",
        or: "ignore",
        table: { parts: ["main", "t"] },
        alias: { name: "x" },
        columns: [{ name: "a" }, { name: "b" }],
        source: { kind: "query", body: { kind: "values" } },
        upsert: [
          {
            target: { columns: [{ expr: { kind: "name" } }], where: { kind: "binary" } },
            action: { kind: "update", set: [{ columns: [{ name: "b" }] }], where: { kind: "number" } },
          },
          { action: { kind: "nothing" } },
        ],
        returning: [{ kind: "star" }],
      });
      // oracle: insert: REPLACE
      expect(tree("replace into t values (1, 2, 3)")).toMatchObject({ kind: "insert", verb: "replace" });
      // oracle: insert: DEFAULT VALUES and RETURNING
      expect(tree("insert into u default values returning id")).toMatchObject({
        source: { kind: "defaultValues" },
        returning: [{ kind: "expr" }],
      });
    });

    it("refuses what SQLite's grammar refuses", () => {
      // oracle: insert: REPLACE takes no OR
      expect(error("replace or ignore into t values (1, 2, 3)").at).toBe("or ignore into t values (1, 2, 3)");
      // oracle: insert: a bare alias is refused
      expect(error("insert into t x values (1, 2, 3)").at).toBe("x values (1, 2, 3)");
      // oracle: insert: no upsert after DEFAULT VALUES
      expect(error("insert into u default values on conflict do nothing").at).toBe("on conflict do nothing");
      // oracle: upsert: only the last may omit its target
      expect(error("insert into u values (1, 2, 3) on conflict do nothing on conflict (id) do nothing").at).toBe(
        "on conflict (id) do nothing",
      );
      // oracle: insert: the columns are an idlist (no COLLATE)
      expect(error("insert into t(a collate nocase) values (1)").at).toBe("collate nocase) values (1)");
      // oracle: upsert: no FROM in DO UPDATE
      expect(error("insert into u values (1, 2, 3) on conflict do update set a = 1 from t").at).toBe("from t");
    });

    it("reads an ON after a FROM item as the join's, as SQLite's parser does: only an upsert after it needs a WHERE", () => {
      // oracle: upsert: after FROM the ON is the join's
      expect(error("insert into u select * from u on conflict do nothing").at).toBe("do nothing");
      // oracle: upsert: WHERE disambiguates
      expect(tree("insert into u select * from u where 1 on conflict do nothing")).toMatchObject({
        upsert: [{ action: { kind: "nothing" } }],
      });
      // oracle: upsert: after a join's ON
      parses("insert into u select u.* from u join t on 1 on conflict do nothing");
      // oracle: upsert: after USING
      parses("insert into u select u.* from u join t using (a) on conflict do nothing");
      // oracle: upsert: after SELECT with no FROM
      parses("insert into u select 1, 2, 3 on conflict do nothing");
      // oracle: upsert: after LIMIT
      parses("insert into u select * from u limit 1 on conflict do nothing");
    });
  });

  describe("UPDATE and DELETE", () => {
    it("reads OR, the alias, INDEXED BY, row-value SET, FROM, WHERE and RETURNING", () => {
      // oracle: update: an alias then INDEXED BY
      expect(
        tree("update or abort t as x indexed by ti set a = 1, (b, c) = (1, 2) from u where 1 returning a"),
      ).toMatchObject({
        kind: "update",
        or: "abort",
        alias: { name: "x" },
        indexed: { by: { name: "ti" } },
        set: [{ columns: [{ name: "a" }] }, { columns: [{ name: "b" }, { name: "c" }], list: true }],
        from: { items: [{ ref: { kind: "table" } }] },
        where: {},
        returning: [{}],
      });
      // oracle: update: ==
      expect((parse("update t set a == 1") as Update).set[0]).toMatchObject({ op: "==" });
      // oracle: delete: NOT INDEXED
      expect(tree("delete from t not indexed")).toMatchObject({ kind: "delete", indexed: { not: true } });
      // oracle: update: a bare alias
      expect(error("update t x set a = 1").at).toBe("x set a = 1");
      // oracle: update: no ORDER BY / LIMIT (optional build)
      expect(error("update t set a = 1 order by a limit 1").at).toBe("order by a limit 1");
      // oracle: delete: no LIMIT (optional build)
      expect(error("delete from t limit 1").at).toBe("limit 1");
    });

    it("checks a SET list's size when its value isn't a subquery, as the item is reduced", () => {
      // oracle: parse-check: columns assigned; set: one value for two columns
      expect(error("update t set (a, b) = (1)")).toEqual({
        message: "2 columns assigned 1 values",
        at: "(a, b) = (1)",
      });
      // oracle: parse-check: columns assigned; set: the check before a later separator
      expect(error("update t set (a, b) = (1), c = 1_").message).toBe("2 columns assigned 1 values");
      // oracle: parse-check: columns assigned; set: the check at WHERE before the error
      expect(error("update t set (a, b) = (1) where from").message).toBe("2 columns assigned 1 values");
      // oracle: set: a bad follower wins over the check
      expect(error("update t set (a, b) = (1) junk").at).toBe("junk");
      // oracle: set: a subquery counted at code generation
      parses("update t set (a, b) = (select 1)");
      // oracle: set: a parenthesised row value
      parses("update t set (a, b) = ((1, 2))");
      // oracle: parse-check: columns assigned; set: a negated row value counts one
      expect(error("update t set (a, b) = -(1, 2)").message).toBe("2 columns assigned 1 values");
    });
  });

  describe("WITH before DML", () => {
    it("gives a statement's WITH to INSERT, REPLACE, UPDATE and DELETE", () => {
      // oracle: with: before UPDATE
      expect(tree("with c as (select 1 limit 1) update t set a = 1")).toMatchObject({
        kind: "update",
        with: { ctes: [{ name: { name: "c" } }] },
      });
      // oracle: with: before REPLACE
      expect(tree("with c as (select 1 limit 1) replace into log values (1)")).toMatchObject({ verb: "replace" });
      // oracle: with: before a session statement
      expect(error("with c as (select 1) pragma x")).toEqual({
        message: 'Expected SELECT, VALUES, INSERT, REPLACE, UPDATE or DELETE but found "pragma"',
        at: "pragma x",
      });
      // oracle: with: DML in a subquery
      expect(error("select * from (with c as (select 1) insert into log values (1))").at).toBe(
        "insert into log values (1))",
      );
    });
  });
});

describe("the SQLite trigger grammar", () => {
  it("reads the header in each form and the body steps", () => {
    // oracle: trigger: UPDATE OF
    expect(
      tree(
        "create temp trigger if not exists z before update of a, b on t for each row when 1 begin select 1; delete from log; end",
      ),
    ).toMatchObject({
      kind: "createTrigger",
      temp: "temp",
      ifNotExists: true,
      name: { parts: ["z"] },
      timing: "before",
      event: { kind: "update", columns: [{ name: "a" }, { name: "b" }] },
      table: { parts: ["t"] },
      forEachRow: true,
      when: {},
      body: [{ kind: "select" }, { kind: "delete" }],
    });
    // oracle: trigger: INSTEAD OF on a view
    expect(tree("create trigger z instead of insert on v begin select 1; end")).toMatchObject({ timing: "instead of" });
    // oracle: trigger: no timing
    expect((parse("create trigger z insert on t begin select 1; end") as CreateTrigger).timing).toBeUndefined();
    // After IF NOT EXISTS the name is an `nm`: IF is a name there, as in CREATE VIEW.
    // oracle: dml name probe: trigger if not exists, if
    expect(tree("create trigger if not exists if after insert on t begin select 1; end")).toMatchObject({
      ifNotExists: true,
      name: { parts: ["if"] },
    });
    // oracle: drop trigger: IF EXISTS and a schema
    expect(tree("drop trigger if exists main.z")).toMatchObject({ kind: "dropTrigger", ifExists: true });
  });

  it("reads END as a name inside a step, and CASE's END as the CASE's", () => {
    // oracle: body: END inside CASE
    parses(trig("select case when 1 then 2 end;"));
    // oracle: body: END as an alias
    parses(trig("select 1 as end;"));
    // oracle: body: END in WHERE
    parses(trig("delete from log where end;"));
    // oracle: trigger: a word after END
    expect(error(`${trig("select 1;")} extra`).at).toBe("extra");
  });

  it("refuses what the body grammar refuses", () => {
    // oracle: body: no DEFAULT VALUES
    expect(error(trig("insert into log default values;")).at).toBe("default values; end");
    // oracle: body: no WITH before INSERT
    expect(error(trig("with c as (select 1) insert into log select * from c;")).at).toMatch(/^insert into log/);
    // oracle: body: no RETURNING on UPDATE
    expect(error(trig("update log set x = 1 returning x;")).at).toBe("returning x; end");
    // oracle: body: no PRAGMA
    expect(error(trig("pragma x;")).at).toBe("pragma x; end");
    // oracle: trigger: an empty body
    expect(error("create trigger z after insert on t begin end").at).toBe("end");
    // oracle: trigger: no FOR EACH STATEMENT
    expect(error("create trigger z after insert on t for each statement begin select 1; end").at).toMatch(/^statement/);
  });

  it("raises the body's checks with SQLite's timing", () => {
    // oracle: parse-check: trigger qualified name; body: raised at the step's ;, before a later error
    expect(error(trig("insert into main.log values (1); select from;")).message).toBe(
      "qualified table names are not allowed on INSERT, UPDATE, and DELETE statements within triggers",
    );
    // oracle: parse-check: trigger qualified name; body: a bad token first (3.39: the check)
    expect(error(trig("insert into main.log values (1) junk;")).at).toBe("junk; end");
    // oracle: parse-check: trigger qualified name; body: a separator wins on 3.55 (3.39: the check)
    expect(error(trig("delete from main.log where 1_;")).message).toBe('unrecognized token: "1_"');
    // oracle: parse-check: trigger qualified name; body: at the end of input too
    expect(error("create trigger z after insert on t begin delete from main.log").message).toMatch(/^qualified/);
    // oracle: parse-check: trigger indexed by; body: INDEXED BY at SET, before an error
    expect(error(trig("update log indexed by ti set from;")).message).toMatch(/^the INDEXED BY clause/);
    // oracle: body: INDEXED BY, then a bad token
    expect(error(trig("update log indexed by ti junk;")).at).toBe("junk; end");
    // oracle: parse-check: trigger not indexed; body: NOT INDEXED on DELETE
    expect(error(trig("delete from log not indexed;")).message).toMatch(/^the NOT INDEXED clause/);
    // oracle: parse-check: trigger returning; body: RETURNING at the end of input
    expect(error("create trigger z after insert on t begin insert into log values (1) returning x").message).toBe(
      "cannot use RETURNING in a trigger",
    );
    // oracle: parse-check: trigger returning; body: RETURNING over a separator (3.39: the separator)
    expect(error("create trigger z after insert on t begin insert into log values (1) returning x, 1_").message).toBe(
      "cannot use RETURNING in a trigger",
    );
    // oracle: parse-check: nulls; body: the first NULLS is named
    expect(
      error(trig("insert into log values (1) on conflict (x nulls first, x nulls last) do nothing;")).message,
    ).toBe("unsupported use of NULLS FIRST");
    // oracle: body: NULLS in a later target
    parses(trig("insert into log values (1) on conflict (x) do nothing on conflict (x nulls last) do nothing;"));
    // oracle: body: a separator at the end of input
    expect(error("create trigger z after insert on t begin select 1_").message).toBe('unrecognized token: "1_"');
  });

  it("refuses a TEMP trigger's qualified name once BEGIN is read, and parameters at the end", () => {
    // oracle: parse-check: temp trigger qualified; trigger: over a separator in WHEN (3.39: the separator)
    expect(error("create temp trigger main.z after insert on t when 1_ begin select 1; end").message).toBe(
      "temporary trigger may not have qualified name",
    );
    // oracle: trigger: TEMP qualified, a bad token for BEGIN
    expect(error("create temp trigger main.z after insert on t junk").at).toBe("junk");
    // oracle: parse-check: trigger variables; variables: in WHEN
    expect(error("create trigger z after insert on t when ? begin select 1; end")).toEqual({
      message: "trigger cannot use variables",
      at: "create trigger z after insert on t when ? begin select 1; end",
    });
    // oracle: parse-check: variable number; variables: ?0 keeps its own check
    expect(error(trig("select ?0;")).message).toBe("variable number must be between ?1 and ?32766");
    // oracle: variables: a bad token after END
    expect(error(`${trig("select ?;")} junk`).at).toBe("junk");
    // oracle: variables: no END
    expect(error("create trigger z after insert on t begin select ?;").message).toMatch(/end of input/);
  });
});

describe("depth and size", () => {
  it("reads 10,000 VALUES rows, 10,000 SET items, 1,000 trigger steps and a 1,000-deep SET value", () => {
    parses(`insert into t values ${Array.from({ length: 10_000 }, () => "(1, 2, 3)").join(", ")}`);
    parses(`update t set ${Array.from({ length: 10_000 }, (_, i) => `a${i} = ${i}`).join(", ")}`);
    expect((parse(trig("select 1; ".repeat(1_000))) as CreateTrigger).body).toHaveLength(1_000);
    parses(`update t set a = ${"(".repeat(1_000)}1${")".repeat(1_000)}`);
    const big = parse(`insert into u values ${Array.from({ length: 1_000 }, () => "(1)").join(", ")}`) as Insert;
    expect(big.source.kind).toBe("query");
  });
});

describe("the effect check's skip list", () => {
  it("skips rows whose effect a volatile call decides, and only those", () => {
    expect(effectUnrunnable("insert into log values (random())")).toBe("a volatile call");
    expect(effectUnrunnable("update t set a = datetime('now')")).toBe("a volatile call");
    expect(effectUnrunnable("insert into log values (current_timestamp)")).toBe("a volatile call");
    expect(effectUnrunnable("insert into log values (last_insert_rowid ())")).toBe("a volatile call");
    expect(effectUnrunnable("update t set a = 1 where b = 'random'")).toBeNull();
    expect(effectUnrunnable("delete from t")).toBeNull();
  });
});
