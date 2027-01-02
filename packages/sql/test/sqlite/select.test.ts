// The SQLite query grammar (src/sqlite/select.ts, and grammar.ts's subquery
// sites and OVER): the trees it builds, the window keywords as SQLite's
// tokenizer decides them, depth, and the checks SQLite raises from its parser
// actions, in its order and timing. Each check here is confirmed on both
// engines by the oracle row its `// oracle: <note>` pointer names
// (query-rows.ts).

import { ParseError, stripSpans } from "@parser-kit/core";
import { describe, expect, it } from "vitest";
import { createSqliteGrammar, type Stmt } from "../../src/sqlite/grammar";
import { frameError, joinTypeError } from "../../src/sqlite/select";

const parse = (text: string): Stmt => createSqliteGrammar().statement.parse(text);
const parseAll = (text: string): Stmt[] => createSqliteGrammar().statements.parse(text);
const tree = (text: string) => stripSpans(parse(text));
const query = (text: string) => (parse(text) as Extract<Stmt, { kind: "select" }>).query;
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

describe("the SQLite query grammar", () => {
  describe("SELECT", () => {
    it("reads items, aliases and every clause in order", () => {
      // oracle: select: every clause
      expect(
        tree("select distinct a, b from t where a > 0 group by a, b having count(*) > 1 order by a limit 10 offset 5"),
      ).toMatchObject({
        kind: "select",
        query: {
          kind: "query",
          body: {
            kind: "select",
            quantifier: "distinct",
            items: [{ kind: "expr" }, { kind: "expr" }],
            from: { items: [{ ref: { kind: "table", name: { parts: ["t"] } } }] },
            where: { kind: "binary" },
            groupBy: [{}, {}],
            having: {},
          },
          orderBy: [{ expr: { kind: "name" } }],
          limit: { count: { raw: "10" }, offset: { raw: "5" } },
        },
      });
    });

    it("keeps the alias forms: AS, a bare word, a quoted name, a string", () => {
      // oracle: alias: AS and every bare form
      const body = query("select 1 as x, 2 y, 3 'z', 4 \"w\"").body as Extract<
        ReturnType<typeof query>["body"],
        { kind: "select" }
      >;
      expect(body.items.map((i) => (i.kind === "expr" ? i.alias : undefined))).toEqual([
        { name: "x", as: true, span: { start: { row: 1, col: 12 }, end: { row: 1, col: 13 } } },
        { name: "y", span: { start: { row: 1, col: 17 }, end: { row: 1, col: 18 } } },
        { name: "z", quote: "'", span: { start: { row: 1, col: 22 }, end: { row: 1, col: 25 } } },
        { name: "w", quote: '"', span: { start: { row: 1, col: 29 }, end: { row: 1, col: 32 } } },
      ]);
    });

    it("reads stars, a string table star, and no schema-qualified star", () => {
      // oracle: select: a string table star
      expect(tree("select *, t.*, 't'.* from t")).toMatchObject({
        query: {
          body: {
            items: [
              { kind: "star" },
              { kind: "tableStar", table: { name: "t" } },
              { kind: "tableStar", table: { quote: "'" } },
            ],
          },
        },
      });
      // oracle: select: a schema-qualified star
      expect(error("select main.t.* from t").at).toBe("* from t");
    });

    it("keeps LIMIT's comma form as written: offset first", () => {
      // oracle: limit: the comma form
      expect(tree("select 1 limit 1, 2")).toMatchObject({
        query: { limit: { count: { raw: "2" }, offset: { raw: "1" }, comma: true } },
      });
    });
  });

  describe("FROM", () => {
    it("reads tables, schemas, aliases, INDEXED BY and NOT INDEXED", () => {
      // oracle: from: an alias, NOT INDEXED and WHERE
      expect(tree("select * from main.t as x indexed by ti, u y not indexed")).toMatchObject({
        query: {
          body: {
            from: {
              items: [
                {
                  ref: {
                    kind: "table",
                    name: { parts: ["main", "t"] },
                    alias: { name: "x", as: true },
                    indexed: { by: { name: "ti" } },
                  },
                },
                { join: { kind: "comma" }, ref: { alias: { name: "y" }, indexed: { not: true } } },
              ],
            },
          },
        },
      });
    });

    it("reads table functions, subqueries and kept parentheses", () => {
      // oracle: from: a table, a subquery and a function
      expect(tree("select * from json_each('[1]') j, (select 1) s, ((t))")).toMatchObject({
        query: {
          body: {
            from: {
              items: [
                { ref: { kind: "function", args: [{ kind: "string" }], alias: { name: "j" } } },
                { ref: { kind: "subquery", alias: { name: "s" } } },
                { ref: { kind: "parens", from: { items: [{ ref: { kind: "parens" } }] } } },
              ],
            },
          },
        },
      });
    });

    it("reads every join's words, ON after a comma, and USING", () => {
      // oracle: join: NATURAL LEFT OUTER
      expect(tree("select * from t natural left outer join u, v on 1 cross join t using (a, b)")).toMatchObject({
        query: {
          body: {
            from: {
              items: [
                {},
                { join: { kind: "join", words: ["natural", "left", "outer"] } },
                { join: { kind: "comma" }, on: { raw: "1" } },
                { join: { kind: "join", words: ["cross"] }, using: [{ name: "a" }, { name: "b" }] },
              ],
            },
          },
        },
      });
    });

    it("refuses join words as sqlite3JoinType does, once the token after JOIN is read", () => {
      for (const words of [
        ["outer"],
        ["inner", "outer"],
        ["left", "inner"],
        ["inner", "left"],
        ["left", "foo"],
        // Words an object lookup would find on Object.prototype.
        ["left", "constructor"],
        ["natural", "__proto__"],
      ]) {
        expect(joinTypeError(words), words.join(" ")).toBe(true);
      }
      for (const words of [
        ["left"],
        ["left", "left"],
        ["natural", "natural"],
        ["cross", "natural"],
        ["natural", "full", "outer"],
      ]) {
        expect(joinTypeError(words), words.join(" ")).toBe(false);
      }
      // oracle: parse-check: join type; join: an unknown word
      expect(error("select * from t left foo join u on 1")).toEqual({
        message: "unknown join type: left foo",
        at: "left foo join u on 1",
      });
      // oracle: parse-check: join type; join: a word named like an Object.prototype key
      expect(error("select * from t left constructor join u").message).toBe("unknown join type: left constructor");
      // oracle: parse-check: join type; join: a quoted word
      expect(error('select * from t left "outer" join u on 1').message).toBe('unknown join type: left "outer"');
      // oracle: parse-check: join type; join: the check fires before a later syntax error
      expect(error("select * from t outer join u x y").message).toBe("unknown join type: outer");
      // oracle: join: the check waits for a token that can follow
      expect(error("select * from t outer join 1").at).toBe("1");
      // oracle: join: the check at the end of input
      expect(error("select * from t outer join").message).toMatch(/^Expected a table name/);
    });

    it("refuses ON or USING on the first item, once the item is reduced", () => {
      // oracle: parse-check: join required; join: ON on the first item
      expect(error("select * from t on 1").message).toBe("a JOIN clause is required before ON");
      // oracle: parse-check: join required; join: USING on the first item
      expect(error("select * from t using (a)").message).toBe("a JOIN clause is required before USING");
      // oracle: parse-check: join required; join: ON on the first item in parentheses
      expect(error("select * from (t on 1) join u").message).toBe("a JOIN clause is required before ON");
      // oracle: join: a syntax error before the check's follower
      expect(error("select * from t on 1 x y").at).toBe("x y");
    });
  });

  describe("the checks SQLite keeps the last message of", () => {
    // SQLite runs every action a token triggers, and each sqlite3ErrorMsg overwrites the last: L5's checks override
    // a check raised on the same follower token; L3's and L4's yield.
    it("lets a later overriding check replace an earlier plain one on the same token", () => {
      // oracle: parse-check: join required; join: the check wins over a separator on the same token
      expect(error("select * from t on 1_ join u").message).toBe("a JOIN clause is required before ON");
      // oracle: parse-check: clause order; compound: the check wins over a separator on the same token
      expect(error("select 1 order by 1 union select 2 order by 1_").message).toBe(
        "ORDER BY clause should come after UNION not before",
      );
      // oracle: parse-check: view parameters; view: wins over a separator on the same token
      expect(error("create view z as select ?, 1_").message).toBe("parameters are not allowed in views");
    });

    it("keeps an overriding check against a later plain one on the same token", () => {
      // The view rule (overriding) is recorded before `?0`'s check (plain) only when `?0` comes first: then their
      // followers differ. On the same token, `?1, ?0` records ?0's check first, the view's last.
      // oracle: parse-check: view parameters; view: ?0 checked, ?1 counted, on the same token
      expect(error("create view z as select ?1, ?0").message).toBe("parameters are not allowed in views");
      // An overriding check followed by a plain one on one token: the overriding one stays.
      // oracle: parse-check: frame; window: the frame check after FILTER
      expect(error("select count(*) filter (where 1) over (rows 1 following) from t").message).toBe(
        "unsupported frame specification",
      );
      expect(error("select count(*) over (rows 1 following) from t where 1_").message).toBe(
        "unsupported frame specification",
      );
    });

    it("raises the earliest follower's check first", () => {
      // oracle: parse-check: join required; join: the check before a later separator
      expect(error("select * from t using (a) where 1_").message).toBe("a JOIN clause is required before USING");
      // oracle: compound: a separator before the check
      expect(error("select 1 order by 1_ union select 2").message).toBe('unrecognized token: "1_"');
    });
  });

  describe("compounds, VALUES and WITH", () => {
    it("chains set operations to the left, ORDER BY and LIMIT on the whole query", () => {
      // oracle: compound: ORDER BY and LIMIT at the end
      expect(tree("select 1 union values (2) except select 3 order by 1 limit 1 offset 1")).toMatchObject({
        query: {
          body: {
            kind: "setOp",
            op: "except",
            left: { kind: "setOp", op: "union", right: { kind: "values" } },
            right: { kind: "select" },
          },
          orderBy: [{}],
          limit: { offset: {} },
        },
      });
    });

    it("refuses ORDER BY or LIMIT before a set operation, once the whole query is read", () => {
      // oracle: parse-check: clause order; compound: LIMIT before UNION
      expect(error("select 1 limit 1 union select 2").message).toBe("LIMIT clause should come after UNION not before");
      // oracle: parse-check: clause order; compound: ORDER BY named over LIMIT
      expect(error("select 1 order by 1 limit 1 except select 2").message).toBe(
        "ORDER BY clause should come after EXCEPT not before",
      );
      // oracle: parse-check: clause order; compound: the last offender is named
      expect(error("select 1 order by 1 limit 1 union select 2 limit 1 union select 3").message).toBe(
        "LIMIT clause should come after UNION not before",
      );
      // oracle: parse-check: clause order; compound: the check at a subquery's `)`
      expect(error("select (select 1 order by 1 union select 2) x y").message).toBe(
        "ORDER BY clause should come after UNION not before",
      );
      // oracle: compound: a syntax error at the check's follower
      expect(error("select 1 order by 1 union select 2 )").at).toBe(")");
    });

    it("reads VALUES rows of any size (3.39 parses them; the union rule)", () => {
      // oracle: parse-check: values terms; values: rows of different sizes (3.55 refuses them mid-statement, 3.39 parses)
      expect(tree("values (1), (1, 2)")).toMatchObject({ query: { body: { kind: "values", rows: [[{}], [{}, {}]] } } });
      // oracle: values: ORDER BY
      expect(error("values (1) order by 1").at).toBe("order by 1");
    });

    it("reads WITH: RECURSIVE, columns, MATERIALIZED", () => {
      // oracle: with: NOT MATERIALIZED
      expect(
        tree("with recursive c(n) as not materialized (select 1), d as materialized (values (2)) select 1"),
      ).toMatchObject({
        query: {
          with: {
            recursive: true,
            ctes: [
              { name: { name: "c" }, columns: [{ name: "n" }], materialized: "not materialized" },
              { name: { name: "d" }, materialized: "materialized" },
            ],
          },
        },
      });
      // oracle: parse-check: column list; with: DESC in the column list
      expect(error("with c(a desc) as (select 1) select * from c").message).toBe('syntax error after column name "a"');
    });

    it("takes RECURSIVE as a keyword only right after WITH, and as a CTE name anywhere else", () => {
      // oracle: with: RECURSIVE as a later CTE name
      expect(tree("with a as (select 1), recursive as (select 1) select * from recursive")).toMatchObject({
        query: { with: { ctes: [{ name: { name: "a" } }, { name: { name: "recursive" } }] } },
      });
      // oracle: with: RECURSIVE as a CTE name after WITH RECURSIVE
      expect(tree("with recursive recursive as (select 1) select 1")).toMatchObject({
        query: { with: { recursive: true, ctes: [{ name: { name: "recursive" } }] } },
      });
      // oracle: query name probe: cte, recursive
      expect(error("with recursive as (select 1) select 1").at).toBe("as (select 1) select 1");
    });

    it("leaves WITH before INSERT, UPDATE and DELETE to the statement root (L6)", () => {
      // oracle: with: before INSERT
      expect(parseAll("with c as (select 1 limit 1) insert into log values (1)")[0]).toMatchObject({
        kind: "insert",
        with: { ctes: [{ name: { name: "c" } }] },
      });
      // A query's WITH doesn't take DML: only a statement's does.
      expect(() => parseAll("select * from (with c as (select 1) delete from t)")).toThrow(ParseError);
    });
  });

  describe("windows", () => {
    it("reads OVER by name and by specification, FILTER first", () => {
      // oracle: window: PARTITION BY, ORDER BY and a frame
      expect(
        tree(
          "select count(*) filter (where a) over (w partition by a order by b rows between 1 preceding and current row exclude ties) from t",
        ),
      ).toMatchObject({
        query: {
          body: {
            items: [
              {
                expr: {
                  kind: "call",
                  filter: {},
                  over: {
                    kind: "windowSpec",
                    base: { name: "w" },
                    partitionBy: [{}],
                    orderBy: [{}],
                    frame: { unit: "rows", start: { kind: "preceding" }, end: { kind: "currentRow" }, exclude: "ties" },
                  },
                },
              },
            ],
          },
        },
      });
      // oracle: window: OVER then FILTER
      expect(error("select count(*) over () filter (where a) from t").at).toBe("filter (where a) from t");
    });

    it("refuses a frame that ends before it starts, once the frame is read", () => {
      const n = { kind: "number" as const, raw: "1", span: { start: { row: 1, col: 0 }, end: { row: 1, col: 1 } } };
      expect(frameError({ unit: "rows", start: { kind: "following", value: n } })).toBe(true);
      expect(frameError({ unit: "rows", start: { kind: "currentRow" }, end: { kind: "preceding", value: n } })).toBe(
        true,
      );
      expect(frameError({ unit: "rows", start: { kind: "preceding", value: n } })).toBe(false);
      // oracle: parse-check: frame; window: a FOLLOWING start alone
      expect(error("select count(*) over (rows 1 following) from t").message).toBe("unsupported frame specification");
      // oracle: window: a syntax error before the frame check fires
      expect(error("select count(*) over (rows 1 following x) from t").at).toBe("x) from t");
      // oracle: window: UNBOUNDED FOLLOWING as the start
      expect(error("select count(*) over (rows unbounded following) from t").at).toBe("following) from t");
    });

    it("refuses DISTINCT, then ORDER BY, in a window call", () => {
      // oracle: parse-check: window distinct; window: DISTINCT with OVER
      expect(error("select sum(distinct a) over () from t").message).toBe(
        "DISTINCT is not supported for window functions",
      );
      // oracle: parse-check: order by non-aggregate; window: ORDER BY in a window call
      expect(error("select sum(a order by b) over () from t")).toEqual({
        message: "ORDER BY may not be used with non-aggregate sum()",
        at: "sum(a order by b) over () from t",
      });
      // oracle: window: DISTINCT with FILTER alone
      parses("select sum(distinct a) filter (where 1) from t");
    });

    it("takes WINDOW, OVER and FILTER as keywords only where SQLite's tokenizer does", () => {
      // oracle: window word: OVER after `)` at the end is an alias
      expect(tree("select abs(1) over")).toMatchObject({ query: { body: { items: [{ alias: { name: "over" } }] } } });
      // oracle: window word: OVER after `)` before `(` is the keyword
      expect(error("select (a) over (partition by b) from t").at).toBe("over (partition by b) from t");
      // oracle: window word: FILTER after `)` before `(` is the keyword
      expect(error("select (a) filter (where 1) from t").at).toBe("filter (where 1) from t");
      // oracle: window word: OVER before a JOIN_KW word
      expect(error("select * from (select 1) over natural join u").at).toBe("over natural join u");
      // oracle: window word: OVER before JOIN is an alias
      parses("select * from (select 1) over join u");
      // oracle: query name probe: table bare alias, window
      expect(tree("select * from t window where 1")).toMatchObject({
        query: { body: { from: { items: [{ ref: { alias: { name: "window" } } }] } } },
      });
      // oracle: window word: a WINDOW clause with no FROM
      expect(tree("select 1 window w as ()")).toMatchObject({
        query: { body: { windows: [{ name: { name: "w" } }] } },
      });
      // oracle: window word: comments inside WINDOW … AS
      parses("select 1 from t window /*c*/ w /*c*/ as ()");
      // oracle: window word: a comment before OVER
      parses("select count(*) /*c*/ over (order by a) from t");
    });

    it("reads a later WINDOW-clause name as a plain name: the tokenizer decides only the first", () => {
      // oracle: query name probe: later window, filter
      expect(tree("select 1 from t window x as (), filter as ()")).toMatchObject({
        query: { body: { windows: [{ name: { name: "x" } }, { name: { name: "filter" } }] } },
      });
      // oracle: query name probe: later window, indexed
      parses("select 1 from t window x as (), indexed as ()");
      // oracle: query name probe: window, filter
      expect(error("select 1 from t window filter as ()").at).toBe("filter as ()");
    });

    it("refuses WINDOW before a name and AS in any name slot, as SQLite's tokenizer does", () => {
      // oracle: window word: WINDOW in a type before a name and AS
      expect(error("create table z(a int window x as (1))").at).toBe("window x as (1))");
      // oracle: window word: WINDOW as a column before a name and AS
      expect(error("create table z(window x as (1))").at).toBe("window x as (1))");
      // oracle: window word: WINDOW in ADD COLUMN's type
      expect(error("alter table t add a window x as (1)").at).toBe("window x as (1)");
      // oracle: window word: WINDOW in a CAST type
      expect(error("select cast(1 as int window x as (1))").at).toBe("window x as (1))");
      // oracle: window word: WINDOW as a type word
      parses("create table z(a window int)");
      // oracle: window word: OVER after the column list before a name
      expect(error("create table z(a) over strict").at).toBe("over strict");
    });
  });

  describe("subqueries", () => {
    it("starts a query after `(`, IN's `(` and EXISTS on SELECT, VALUES or WITH (WITH is a name elsewhere)", () => {
      // oracle: subquery: after `(`, WITH always starts a query
      expect(error("select (with) from t").at).toBe(") from t");
      // oracle: subquery: WITH as a column name (resolution)
      parses("select with from t");
      // oracle: subquery: EXISTS before FROM
      expect(error("select exists from t").at).toBe("from t");
    });

    it("keeps a list of one subquery as a list, with no IN-terms check (3.55 reads it as an IN-subquery)", () => {
      // oracle: parse-check: in terms; subquery: a row value and a one-subquery list (3.39 checks its terms, 3.55 reads an IN-subquery)
      parses("select (a,b) in ((select 1, 2)) from t");
      // oracle: parse-check: in terms; subquery: a subquery among row values
      expect(error("select (a,b) in ((select 1), (1,2)) from t").message).toBe(
        "IN(...) element has 1 term - expected 2",
      );
    });
  });

  describe("views and CREATE TABLE … AS", () => {
    it("reads CREATE VIEW, DROP VIEW and CREATE TABLE … AS", () => {
      // oracle: view: TEMPORARY and IF NOT EXISTS
      expect(tree("create temporary view if not exists z(a) as select 1")).toMatchObject({
        kind: "createView",
        temp: "temporary",
        ifNotExists: true,
        name: { parts: ["z"] },
        columns: [{ name: "a" }],
        query: {},
      });
      // oracle: drop view: IF EXISTS
      expect(tree("drop view if exists z")).toMatchObject({ kind: "dropView", ifExists: true });
      // oracle: ctas: TEMP
      expect(tree("create temp table z as select 1")).toMatchObject({ kind: "createTableAs", temp: "temp" });
    });

    it("refuses a numbered parameter in a view, at its end and over the earlier messages", () => {
      // oracle: parse-check: view parameters; view: a parameter
      expect(error("create view z as select ?")).toEqual({
        message: "parameters are not allowed in views",
        at: "create view z as select ?",
      });
      // oracle: parse-check: view parameters; view: a parameter in a subquery
      expect(error("create view z as select (select ?)").message).toBe("parameters are not allowed in views");
      // oracle: parse-check: view parameters; view: wins over the compound order
      expect(error("create view z as select ? order by 1 union select 2").message).toBe(
        "parameters are not allowed in views",
      );
      // oracle: parse-check: variable number; view: ?0 alone gets no number
      expect(error("create view z as select ?0").message).toBe("variable number must be between ?1 and ?32766");
      // oracle: parse-check: variable number; view: ?0's check fires first
      expect(error("create view z as select ?0, ?1").message).toBe("variable number must be between ?1 and ?32766");
      // oracle: view: a syntax error before the end
      expect(error("create view z as select ? x y").at).toBe("y");
      // oracle: ctas: a parameter
      parses("create table z as select ?");
    });
  });

  describe("depth", () => {
    it("parses 300 nested subqueries and 500 nested FROM parentheses", () => {
      parses(`select ${"(select ".repeat(300)}1${")".repeat(300)}`);
      parses(`select * from ${"(".repeat(500)}t${")".repeat(500)}`);
      parses(`select 1 ${"union select 1 ".repeat(2000)}`);
      parses(`select * from t${" join t".repeat(2000)}`);
    });
  });
});
