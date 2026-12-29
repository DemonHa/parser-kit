// The SQLite DDL grammar (src/sqlite/tables.ts): the trees it builds, and the
// checks SQLite raises from its parser actions, in SQLite's order and timing.
// Each check here is confirmed on both engines by the oracle row its
// `// oracle: <note>` pointer names (table-rows.ts).

import { readFileSync } from "node:fs";
import { ParseError, stripSpans } from "@parser-kit/core";
import { describe, expect, it } from "vitest";
import { createSqliteGrammar } from "../../src/sqlite/grammar";
import { dequote, isConstantDefault, type TableStmt } from "../../src/sqlite/tables";

// DDL texts only: the statements read here are tables.ts's.
const parse = (text: string): TableStmt => createSqliteGrammar().statement.parse(text) as TableStmt;
const parseAll = (text: string): TableStmt[] => createSqliteGrammar().statements.parse(text) as TableStmt[];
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
const table = (text: string) => parse(text) as Extract<TableStmt, { kind: "createTable" }>;

describe("the SQLite DDL grammar", () => {
  describe("CREATE TABLE", () => {
    it("reads columns, types, constraints in source order and table options", () => {
      expect(
        tree("create temp table if not exists main.z(a int(1, -2) not null primary key, b) without rowid"),
      ).toEqual({
        kind: "createTable",
        temp: "temp",
        ifNotExists: true,
        name: { parts: ["main", "z"] },
        columns: [
          {
            name: { name: "a" },
            type: { kind: "typeName", words: ["int"], size: ["1", "-2"] },
            constraints: [{ kind: "notNull" }, { kind: "primaryKey" }],
          },
          { name: { name: "b" }, constraints: [] },
        ],
        constraints: [],
        options: ["without rowid"],
      });
    });

    it("keeps each name's quote, a string as `'`", () => {
      // oracle: table: every quote style
      const t = table("create table [z](\"a\" `b`, [c] 'd')");
      expect(t.name).toEqual({ parts: ["z"], quotes: ["["] });
      expect(t.columns.map((c) => c.name)).toEqual([
        { name: "a", quote: '"' },
        { name: "c", quote: "[" },
      ]);
      expect(t.columns[0]!.type).toMatchObject({ words: ["b"], quotes: ["`"] });
      expect(t.columns[1]!.type).toMatchObject({ words: ["d"], quotes: ["'"] });
    });

    it("gives a trailing bare GENERATED ALWAYS before AS to the generated column, and keeps it in the type otherwise", () => {
      // oracle: generated: GENERATED ALWAYS, STORED
      expect(table("create table z(b, a int generated always as (1) stored)").columns[1]).toMatchObject({
        type: { words: ["int"] },
        constraints: [{ kind: "generated", always: true, storage: "stored" }],
      });
      expect(table("create table z(b, a generated always as (1))").columns[1]!.type).toBeUndefined();
      // oracle: type: GENERATED ALWAYS without AS stays in the type
      expect(table("create table z(a int generated always)").columns[0]!.type?.words).toEqual([
        "int",
        "generated",
        "always",
      ]);
      // oracle: generated: a quoted GENERATED is a type word
      expect(table('create table z(b, a "generated" always as (1))').columns[1]).toMatchObject({
        type: { words: ["generated", "always"] },
        constraints: [{ kind: "generated" }],
      });
    });

    it("reads each DEFAULT form", () => {
      const defaults = table(
        'create table z(a default 1, b default -1, c default (1 + 2), d default abc, e default "q", f default null)',
      ).columns.map((c) => stripSpans(c.constraints[0]!));
      expect(defaults).toEqual([
        { kind: "default", value: { kind: "number", raw: "1" } },
        { kind: "default", value: { kind: "unary", op: "-", operand: { kind: "number", raw: "1" } } },
        {
          kind: "default",
          parens: true,
          value: { kind: "binary", op: "+", left: { kind: "number", raw: "1" }, right: { kind: "number", raw: "2" } },
        },
        { kind: "default", value: { kind: "name", parts: ["abc"] } },
        { kind: "default", value: { kind: "name", parts: ["q"], quotes: ['"'] } },
        { kind: "default", value: { kind: "null" } },
      ]);
    });

    it("keeps a table constraint's missing comma, and its name as a constraint of its own", () => {
      // oracle: table constraint: no comma between two
      const t = table("create table z(a, constraint k primary key(a) on conflict ignore unique(a))");
      expect(t.constraints.map((c) => [c.kind, c.noComma ?? false])).toEqual([
        ["constraintName", false],
        ["primaryKey", true],
        ["unique", true],
      ]);
    });

    it("reads REFERENCES' arguments in order, repeats kept", () => {
      // oracle: references: an action twice
      expect(
        stripSpans(table("create table z(a references u on delete no action on delete cascade match x)").columns[0]),
      ).toMatchObject({
        constraints: [
          {
            kind: "references",
            references: {
              table: { name: "u" },
              args: [
                { kind: "on", event: "delete", action: "no action" },
                { kind: "on", event: "delete", action: "cascade" },
                { kind: "match", name: { name: "x" } },
              ],
            },
          },
        ],
      });
    });

    it("takes a comma before the first table option, and keeps it", () => {
      // oracle: option: a comma before the first
      const t = table("create table z(a int), strict");
      expect(t).toMatchObject({ options: ["strict"], optionsComma: true });
      // oracle: parse-check: table option; option: a comma before an unknown one
      expect(error("create table z(a int), x").message).toBe("unknown table option: x");
    });

    it("reads CREATE TABLE … AS a query (L5), with nothing before or after it", () => {
      expect(createSqliteGrammar().statement.parse("create temp table if not exists z as select 1")).toMatchObject({
        kind: "createTableAs",
        temp: "temp",
        ifNotExists: true,
        query: { body: { kind: "select" } },
      });
      expect(error("create table z as (select 1)").message).toMatch(/^Expected SELECT, VALUES or WITH/);
      expect(error("create table z(a) as select 1").message).toMatch(/^Expected the end of the statement/);
    });
  });

  describe("the checks SQLite raises as it reduces", () => {
    it("refuses a DEFAULT that isn't constant, once a valid token follows", () => {
      // oracle: parse-check: default not constant; default: the check, a valid follower
      expect(error("create table z(a default (?) not null)")).toEqual({
        message: "default value of column [a] is not constant",
        at: "default (?) not null)",
      });
      // oracle: default: a bad follower comes first
      expect(error("create table z(a default (?) foo)").at).toBe("foo)");
    });

    it("takes as constant what sqlite3ExprIsConstantOrFunction takes", () => {
      const value = (text: string) => {
        const c = table(`create table z(a default (${text.replaceAll("?", "1")}))`).columns[0]!.constraints[0]!;
        return isConstantDefault((c as Extract<typeof c, { kind: "default" }>).value);
      };
      // oracle: default: AND with 0 folds to 0
      expect(() => parse("create table z(a default (0 and x))")).not.toThrow();
      // oracle: default: an empty IN folds to a constant
      expect(() => parse("create table z(a default (x in ()))")).not.toThrow();
      // oracle: parse-check: default not constant; default: NOT IN () is 1, no fold
      expect(error("create table z(a default ((x not in ()) and y))").message).toBe(
        "default value of column [a] is not constant",
      );
      // oracle: parse-check: default not constant; default: a call with FILTER
      expect(error("create table z(a default (count(*) filter (where 1)))").message).toBe(
        "default value of column [a] is not constant",
      );
      for (const text of [
        "1 + 2",
        "abs(-1)",
        "count(*)",
        "nosuch(1)",
        "cast(1 as int)",
        "true",
        "(1, 2)",
        "'a' collate x",
      ]) {
        expect(value(text), text).toBe(true);
      }
      expect(
        ["b", "t.a", '"x"', "abs(b)", "1 in t"].map((text) => {
          try {
            parse(`create table z(a default (${text}))`);
            return true;
          } catch {
            return false;
          }
        }),
      ).toEqual([false, false, false, false, false]);
    });

    it("refuses COLLATE or a direction in a column-name list, quoting the name as written", () => {
      // oracle: parse-check: column list; references: the check quotes the name as written
      expect(error('create table z(a references u("id" asc))').message).toBe('syntax error after column name ""id""');
    });

    it("refuses a column FOREIGN KEY naming two columns, at the table's name", () => {
      // oracle: parse-check: foreign key column; references: two columns
      expect(error("create table z(a references u(id, b))")).toEqual({
        message: "foreign key on a should reference only one column of table u",
        at: "u(id, b))",
      });
    });

    it("refuses an unknown storage word, and a DEFAULT on either side of a generated column", () => {
      // oracle: parse-check: generated column; generated: an unknown storage word
      expect(error("create table z(b, a as (1) foo)").message).toBe('error in generated column "a"');
      // oracle: parse-check: generated column; generated: after a DEFAULT
      expect(error("create table z(b, a default 1 as (1))").message).toBe('error in generated column "a"');
      // oracle: parse-check: generated column; generated: twice
      expect(error("create table z(b, a as (1) as (2))").message).toBe('error in generated column "a"');
      // oracle: parse-check: generated column; generated: twice in ADD COLUMN
      expect(error("alter table t add d as (1) as (2)").message).toBe('error in generated column "d"');
      // oracle: generated: NULL after it is a constraint, not a storage word
      expect(table("create table z(a as (1) null, b)").columns[0]!.constraints.map((c) => c.kind)).toEqual([
        "generated",
        "null",
      ]);
      // oracle: generated: a JOIN_KW word is no storage word
      expect(error("create table z(a as (1) left, b)").message).toMatch(/^Expected /);
      // oracle: parse-check: generated default; generated: then a DEFAULT
      expect(error("create table z(b, a as (1) default 1)").message).toBe("cannot use DEFAULT on a generated column");
    });

    it("raises an unknown table option at once before a comma, else at the end", () => {
      // oracle: parse-check: table option; option: unknown, then a comma (stops there)
      expect(error("create table z(a int) x, strict").message).toBe("unknown table option: x");
      // oracle: parse-check: table option; option: a quoted name
      expect(error('create table z(a int) "strict"').message).toBe('unknown table option: "strict"');
      // oracle: parse-check: table option; option: no shape rule to replace it
      expect(error("create table z(a primary key) without rowid, x").message).toBe("unknown table option: x");
    });
  });

  describe("the shape rules SQLite raises at the end", () => {
    it("reports EndTable's first rule only, in its order", () => {
      // oracle: parse-check: strict datatype; shape order: STRICT before the key
      expect(error("create table z(a) strict, without rowid").message).toBe("missing datatype for z.a");
      // oracle: parse-check: without rowid key; shape order: the key before generated
      expect(error("create table z(a int as (1)) strict, without rowid").message).toBe(
        "PRIMARY KEY missing on table z",
      );
      // oracle: parse-check: strict datatype; shape: STRICT, the first column first
      expect(error("create table z(a, b foo) strict").message).toBe("missing datatype for z.a");
    });

    it("lets a shape rule replace an unknown last table option, as SQLite keeps the last message", () => {
      // oracle: parse-check: strict datatype; overwrite: STRICT replaces an unknown last option
      expect(error("create table z(a) strict, x").message).toBe("missing datatype for z.a");
      // oracle: parse-check: generated only; overwrite: generated-only replaces it
      expect(error("create table z(a int as (1)) x").message).toBe("must have at least one non-generated column");
      // oracle: parse-check: table option; overwrite: not past a comma
      expect(error("create table z(a as (1)) x, strict").message).toBe("unknown table option: x");
    });

    it("quotes a STRICT column's type as SQLite keeps it", () => {
      // oracle: parse-check: strict datatype; shape: STRICT, the message dequotes
      expect(error('create table z(a "in""t") strict').message).toBe('unknown datatype for z.a: "in"t"');
      // oracle: parse-check: strict datatype; shape: STRICT, dequoted to the first close
      expect(error('create table z(a "foo" "bar") strict').message).toBe('unknown datatype for z.a: "foo"');
      // oracle: parse-check: strict datatype; shape: STRICT, a comment inside the type
      expect(error("create table z(a int  /* c */  eger) strict").message).toBe(
        'unknown datatype for z.a: "int  /* c */  eger"',
      );
      // oracle: parse-check: strict datatype; shape: STRICT, trimmed to x
      expect(error("create table z(a x generated always) strict").message).toBe('unknown datatype for z.a: "x"');
      expect(dequote('[a"b]')).toBe('a"b');
      expect(dequote("x'y'")).toBe("x'y'");
    });

    it("passes a STRICT type that either engine's GENERATED ALWAYS trim passes", () => {
      // oracle: parse-check: strict datatype; shape: STRICT, 3.39 trims ALWAYS as text
      expect(() => parse("create table z(a integer      always) strict")).not.toThrow();
      // oracle: parse-check: strict datatype; shape: STRICT, 3.39 trims GENERATED as text
      expect(() => parse("create table z(a intgenerated always) strict")).not.toThrow();
      // oracle: parse-check: strict datatype; shape: STRICT, neither engine passes it
      expect(error("create table z(a foo always always) strict").message).toBe(
        'unknown datatype for z.a: "foo always always"',
      );
    });

    it("leaves ADD COLUMN's key rule behind the column's own checks", () => {
      // oracle: parse-check: add column key; alter: ADD a UNIQUE column
      expect(error("alter table t add d unique").message).toBe("Cannot add a UNIQUE column");
      // oracle: parse-check: add column key; alter: the key before UNIQUE
      expect(error("alter table t add d not null primary key").message).toBe("Cannot add a PRIMARY KEY column");
      // oracle: parse-check: default not constant; alter: the column's check wins
      expect(error("alter table t add d primary key default (?)").message).toBe(
        "default value of column [d] is not constant",
      );
      // oracle: parse-check: foreign key column; alter: the FK check wins
      expect(error("alter table t add d unique references u(id, a)").message).toBe(
        "foreign key on d should reference only one column of table u",
      );
    });

    it("refuses NULLS in an index, naming what was written", () => {
      // oracle: parse-check: index nulls; index: the first NULLS
      expect(error("create index z on t(a desc nulls last, b nulls first)").message).toBe(
        "unsupported use of NULLS LAST",
      );
      // oracle: index: a syntax error wins over NULLS
      expect(error("create index z on t(a nulls first) x").at).toBe("x");
    });

    it("raises a statement's checks before the next statement is read", () => {
      // oracle: parse-check: table option; option: unknown last before a semicolon
      expect(error("create table z(a int) x; create table z2(b)").message).toBe("unknown table option: x");
      expect(error("create table z(a int) x; create table").message).toBe("unknown table option: x");
    });
  });

  describe("the other statements", () => {
    it("reads CREATE INDEX, CREATE VIRTUAL TABLE, ALTER TABLE and DROP", () => {
      expect(tree("create unique index if not exists z on t(a collate nocase desc) where a > 0")).toMatchObject({
        kind: "createIndex",
        unique: true,
        ifNotExists: true,
        table: { name: "t" },
        columns: [{ direction: "desc", expr: { kind: "collate", collation: "nocase" } }],
        where: { kind: "binary", op: ">" },
      });
      // oracle: virtual: arguments of several tokens
      expect(tree("create virtual table z using m(a b c, (d, e), 'f' g)")).toEqual({
        kind: "createVirtualTable",
        name: { parts: ["z"] },
        module: { name: "m" },
        args: ["a b c", "(d, e)", "'f' g"],
      });
      // oracle: virtual: two empty arguments
      expect(tree("create virtual table z using m(,)")).toMatchObject({ args: ["", ""] });
      expect(tree("create virtual table z using m")).not.toHaveProperty("args");
      expect(tree("alter table t rename column a to z")).toMatchObject({
        action: { kind: "renameColumn", column: true, from: { name: "a" }, to: { name: "z" } },
      });
      expect(tree("alter table u alter a set not null on conflict ignore")).toMatchObject({
        action: { kind: "setNotNull", name: { name: "a" }, onConflict: "ignore" },
      });
      expect(tree("drop index if exists main.ti")).toEqual({
        kind: "dropIndex",
        ifExists: true,
        name: { parts: ["main", "ti"] },
      });
    });

    it("reads IF and COLUMN as the keywords where they start a clause", () => {
      // oracle: DDL name probe: table, if
      expect(error("create table if(a)").at).toBe("(a)");
      // oracle: DDL name probe: add, column
      expect(error("alter table t add column").message).toMatch(/^Expected a column name/);
      // oracle: DDL name probe: add column, column
      expect(tree("alter table t add column column")).toMatchObject({
        action: { kind: "addColumn", column: true, def: { name: { name: "column" } } },
      });
    });

    it("spans each statement and element", () => {
      const t = table("create table z(a int, check (a > 0))");
      expect(t.span).toEqual({ start: { row: 1, col: 0 }, end: { row: 1, col: 36 } });
      expect(t.columns[0]!.span).toEqual({ start: { row: 1, col: 15 }, end: { row: 1, col: 20 } });
      expect(t.constraints[0]!.span).toEqual({ start: { row: 1, col: 22 }, end: { row: 1, col: 35 } });
    });

    it("never backtracks, so a check recorded is a check on the final tree", () => {
      const source = readFileSync(new URL("../../src/sqlite/tables.ts", import.meta.url), "utf8");
      expect(source).not.toMatch(/\b(attempt|tryParse|optional|oneOf)\(/);
    });

    it("parses deep expressions in a CHECK and a DEFAULT", () => {
      const deep = `${"(".repeat(1000)}1${")".repeat(1000)}`;
      expect(() => parse(`create table z(a check (${deep}) default (${deep}))`)).not.toThrow();
    });
  });
});
