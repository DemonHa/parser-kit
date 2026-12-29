// The SQLite session grammar (src/sqlite/session.ts): the trees it builds and
// where it refuses. Each case marked `// oracle: <note>` is confirmed on both
// engines by the row with that note (session-rows.ts). Also: the rules the
// session rows keep (a PRAGMA first, no process-wide pragma) and the tripwire
// for the rows waiting on L5 and L6.

import { createInputStream, ParseError, stripSpans } from "@parser-kit/core";
import { describe, expect, it } from "vitest";
import { createSqliteGrammar, type Statement } from "../../src/sqlite/grammar";
import { createSqliteLexer } from "../../src/sqlite/lexer";
import { BANNED_PRAGMAS, PENDING_L5, PENDING_L6, SESSION_ROWS } from "./session-rows";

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

describe("the SQLite session grammar", () => {
  describe("PRAGMA", () => {
    it("reads a name, a schema and each value form", () => {
      expect(tree("pragma foreign_keys")).toEqual({ kind: "pragma", name: { parts: ["foreign_keys"] } });
      expect(tree("pragma main.user_version = -7")).toEqual({
        kind: "pragma",
        name: { parts: ["main", "user_version"] },
        value: { kind: "pragmaNumber", sign: "-", raw: "7" },
        form: "=",
      });
      // oracle: pragma value: ==
      expect(tree("pragma x == 1")).toMatchObject({ form: "==", value: { kind: "pragmaNumber", raw: "1" } });
      // oracle: pragma read back: a table-valued pragma
      expect(tree("pragma table_info(t)")).toMatchObject({
        form: "()",
        value: { kind: "pragmaName", name: { name: "t" } },
      });
      // oracle: pragma value: a spaced sign
      expect(tree("pragma x = - 1")).toMatchObject({ value: { sign: "-", raw: "1" } });
      expect(tree("pragma x = +0x10")).toMatchObject({ value: { sign: "+", raw: "0x10" } });
      expect(tree("pragma x = 1.")).toMatchObject({ value: { raw: "1." } });
    });

    it("keeps quotes: a quoted name, a string as `'`", () => {
      // oracle: pragma: a string as the name
      expect(tree("pragma 'user_version'")).toEqual({
        kind: "pragma",
        name: { parts: ["user_version"], quotes: ["'"] },
      });
      // oracle: pragma value: a backticked ON
      expect(tree("pragma x = `on`")).toMatchObject({
        value: { kind: "pragmaName", name: { name: "on", quote: "`" } },
      });
      // oracle: pragma value: a string with a quote
      expect(tree("pragma x = 'a''b'")).toMatchObject({ value: { name: { name: "a'b", quote: "'" } } });
    });

    it("takes ON, DELETE and DEFAULT as values, and refuses other reserved words", () => {
      for (const word of ["on", "delete", "default"]) {
        expect(tree(`pragma x = ${word}`)).toMatchObject({ value: { kind: "pragmaName", name: { name: word } } });
        expect(tree(`pragma x(${word})`)).toMatchObject({ value: { name: { name: word } } });
      }
      // oracle: pragma value: a reserved word
      expect(error("pragma x = order")).toEqual({ message: 'Expected a value but found "order"', at: "order" });
      // oracle: pragma value: NULL
      expect(error("pragma x = null").at).toBe("null");
    });

    it("refuses what isn't a value: a digit separator, a blob, a parameter, an expression", () => {
      // oracle: pragma value: a digit separator (3.55: a QNUMBER only expressions take)
      expect(error("pragma x = 1_000").at).toBe("1_000");
      expect(error("pragma x(1_0)").at).toBe("1_0)");
      expect(error("pragma x = x'00'").at).toBe("x'00'");
      expect(error("pragma x = ?").at).toBe("?");
      expect(error("pragma x = 1 + 1").at).toBe("+ 1");
      expect(error("pragma x = (1)").at).toBe("(1)");
      // oracle: pragma value: a sign before a word
      expect(error("pragma x = - on")).toEqual({ message: 'Expected a number but found "on"', at: "on" });
      expect(error("pragma x = +-1").at).toBe("-1");
      expect(error("pragma x = a.b").at).toBe(".b");
    });

    it("refuses a bad name or shape", () => {
      // oracle: pragma: no name
      expect(error("pragma").message).toBe("Expected a pragma name but found end of input");
      expect(error("pragma .x").at).toBe(".x");
      // oracle: pragma: three name parts
      expect(error("pragma a.b.c").at).toBe(".c");
      expect(error("pragma order").at).toBe("order");
      expect(error("pragma x()").at).toBe(")");
      expect(error("pragma x(a, b)").at).toBe(", b)");
      expect(error("pragma x 1").at).toBe("1");
      expect(error("pragma x =").message).toBe("Expected a value but found end of input");
    });
  });

  describe("transactions and savepoints", () => {
    it("reads BEGIN, COMMIT, END and ROLLBACK with their optional words", () => {
      expect(tree("begin")).toEqual({ kind: "begin" });
      expect(tree("begin exclusive transaction tx")).toEqual({
        kind: "begin",
        mode: "exclusive",
        transaction: true,
        name: { name: "tx" },
      });
      // oracle: begin: a mode word as the name
      expect(tree("begin transaction deferred")).toEqual({
        kind: "begin",
        transaction: true,
        name: { name: "deferred" },
      });
      expect(tree("end transaction")).toEqual({ kind: "commit", end: true, transaction: true });
      expect(tree("commit")).toEqual({ kind: "commit" });
      expect(tree("rollback transaction tx to savepoint s")).toEqual({
        kind: "rollback",
        transaction: true,
        name: { name: "tx" },
        to: { savepoint: true, name: { name: "s" } },
      });
      expect(tree("rollback to s")).toEqual({ kind: "rollback", to: { name: { name: "s" } } });
    });

    it("takes a transaction name only after TRANSACTION, and never TO", () => {
      // oracle: begin: a name without TRANSACTION
      expect(error("begin tx").at).toBe("tx");
      expect(error("commit tx").at).toBe("tx");
      // oracle: rollback: TRANSACTION TO alone
      expect(error("rollback transaction to").message).toBe("Expected a savepoint name but found end of input");
      expect(error("begin transaction to").at).toBe("to");
      expect(error("begin deferred deferred").at).toBe("deferred");
      expect(error("begin transaction transaction").at).toBe("transaction");
    });

    it("takes SAVEPOINT after RELEASE and ROLLBACK TO as the keyword", () => {
      expect(tree("savepoint savepoint")).toEqual({ kind: "savepoint", name: { name: "savepoint" } });
      // oracle: release: SAVEPOINT as the name, after SAVEPOINT
      expect(tree("release savepoint savepoint")).toEqual({
        kind: "release",
        savepoint: true,
        name: { name: "savepoint" },
      });
      expect(tree('release "savepoint"')).toEqual({ kind: "release", name: { name: "savepoint", quote: '"' } });
      // oracle: release: SAVEPOINT alone
      expect(error("release savepoint").message).toBe("Expected a savepoint name but found end of input");
      expect(error("rollback to savepoint").message).toBe("Expected a savepoint name but found end of input");
      expect(error("release to").at).toBe("to");
      expect(error("savepoint transaction").at).toBe("transaction");
    });
  });

  describe("ATTACH and DETACH", () => {
    it("reads expressions, DATABASE and KEY", () => {
      expect(tree("attach database 'f' as x key 'k'")).toEqual({
        kind: "attach",
        database: true,
        file: { kind: "string", value: "f" },
        schema: { kind: "name", parts: ["x"] },
        key: { kind: "string", value: "k" },
      });
      // oracle: attach: AS inside the file expression
      expect(tree("attach cast('f' as text) as x")).toMatchObject({ file: { kind: "cast" } });
      expect(tree("detach x")).toEqual({ kind: "detach", schema: { kind: "name", parts: ["x"] } });
    });

    it("takes DATABASE as the keyword when it comes first", () => {
      // oracle: attach: DATABASE then AS
      expect(error("attach database as x").at).toBe("as x");
      // oracle: attach: DATABASE as the file, after DATABASE
      expect(tree("attach database database as x")).toMatchObject({
        database: true,
        file: { kind: "name", parts: ["database"] },
      });
      // oracle: attach: DATABASE then a parenthesised file
      expect(tree("attach database(1) as x")).toMatchObject({ database: true, file: { kind: "number", raw: "1" } });
      expect(tree("attach (database) as x")).toMatchObject({ file: { kind: "name", parts: ["database"] } });
      expect(error("attach database.x as y").at).toBe(".x as y");
      expect(error("detach database").message).toBe("Expected an expression but found end of input");
    });

    it("refuses a missing or doubled part", () => {
      expect(error("attach 'f'").message).toBe("Expected AS but found end of input");
      expect(error("attach 'f' as x key").message).toBe("Expected an expression but found end of input");
      // oracle: attach: KEY twice
      expect(error("attach 'f' as x key 1 key 2").at).toBe("key 2");
      expect(error("attach 'f' as order").at).toBe("order");
      expect(error("detach x y").at).toBe("y");
    });
  });

  describe("VACUUM, ANALYZE and REINDEX", () => {
    it("reads an optional name and INTO", () => {
      expect(tree("vacuum")).toEqual({ kind: "vacuum" });
      expect(tree("vacuum main into 'f'")).toEqual({
        kind: "vacuum",
        schema: { name: "main" },
        into: { kind: "string", value: "f" },
      });
      expect(tree("vacuum into ?")).toEqual({ kind: "vacuum", into: { kind: "param", text: "?" } });
      expect(tree("analyze")).toEqual({ kind: "analyze" });
      expect(tree('analyze "main".[t]')).toEqual({
        kind: "analyze",
        name: { parts: ["main", "t"], quotes: ['"', "["] },
      });
      expect(tree("reindex nocase")).toEqual({ kind: "reindex", name: { parts: ["nocase"] } });
    });

    it("refuses a second part after VACUUM, a third after ANALYZE or REINDEX, and INTO alone", () => {
      // oracle: vacuum: two name parts
      expect(error("vacuum main.x").at).toBe(".x");
      expect(error("vacuum into").message).toBe("Expected an expression but found end of input");
      expect(error("vacuum into into 'f'").at).toBe("into 'f'");
      expect(error("analyze a.b.c").at).toBe(".c");
      expect(error("reindex order").at).toBe("order");
      expect(error("analyze main.").message).toBe("Expected a name but found end of input");
    });
  });

  describe("EXPLAIN", () => {
    it("wraps any statement the grammar reads, once", () => {
      expect(tree("explain query plan begin")).toEqual({ kind: "explain", queryPlan: true, stmt: { kind: "begin" } });
      expect(tree("explain create table z(a)")).toMatchObject({ kind: "explain", stmt: { kind: "createTable" } });
      expect(tree("explain pragma user_version = 5")).toMatchObject({ stmt: { kind: "pragma" } });
      // Every kind the grammar reads today, under EXPLAIN and EXPLAIN QUERY PLAN.
      const kinds: [string, string][] = [
        ["create index z on t(a)", "createIndex"],
        ["create virtual table z using fts5(a)", "createVirtualTable"],
        ["alter table t add d", "alterTable"],
        ["drop table t", "dropTable"],
        ["drop index ti", "dropIndex"],
        ["commit", "commit"],
        ["end", "commit"],
        ["rollback to s", "rollback"],
        ["savepoint s", "savepoint"],
        ["release s", "release"],
        ["attach 'f' as x", "attach"],
        ["detach aux", "detach"],
        ["vacuum into 'f'", "vacuum"],
        ["analyze", "analyze"],
        ["reindex", "reindex"],
      ];
      for (const [text, kind] of kinds) {
        expect(tree(`explain ${text}`), text).toMatchObject({ kind: "explain", stmt: { kind } });
        expect(tree(`explain query plan ${text}`), text).toMatchObject({ queryPlan: true, stmt: { kind } });
      }
      // oracle: explain: twice
      expect(error("explain explain begin")).toEqual({
        message: 'Expected a statement but found "explain"',
        at: "explain begin",
      });
      expect(error("explain query plan explain begin").at).toBe("explain begin");
    });

    it("refuses QUERY without PLAN, PLAN alone, and nothing after it", () => {
      expect(error("explain query begin").at).toBe("begin");
      expect(error("explain plan begin").at).toBe("plan begin");
      expect(error("explain").message).toBe("Expected a statement but found end of input");
      expect(error("explain query plan").message).toBe("Expected a statement but found end of input");
      expect(error("explain;").at).toBe(";");
    });
  });

  it("keeps each statement's span, and reads them between semicolons", () => {
    const text = "pragma foreign_keys=OFF;\nBEGIN TRANSACTION;\nCOMMIT;";
    const list = parseAll(text);
    expect(list.map((s) => s.kind)).toEqual(["pragma", "begin", "commit"]);
    expect(list[1]!.span).toEqual({ start: { row: 2, col: 0 }, end: { row: 2, col: 17 } });
  });

  it("reads long statement lists and deep expressions without running out of stack", () => {
    const many = parseAll("savepoint a;".repeat(10_000));
    expect(many).toHaveLength(10_000);
    const deep = `attach ${"(".repeat(1000)}'f'${")".repeat(1000)} as x`;
    expect(parse(deep)).toMatchObject({ kind: "attach", file: { kind: "string" } });
  });
});

describe("the session rows", () => {
  /** The words of a text, outside strings and quoted names, folded. */
  const words = (text: string): string[] => {
    const out: string[] = [];
    try {
      const stream = createSqliteLexer().parseLexer.tokenize(createInputStream(text));
      for (let t = stream.next(); t !== null; t = stream.next()) if (t.type === "ident") out.push(t.value);
    } catch {
      // A token error ends the words.
    }
    return out;
  };

  it("never name a pragma that changes the whole engine module's state", () => {
    const offending = SESSION_ROWS.filter((row) => BANNED_PRAGMAS.some((p) => row.stmt.toLowerCase().includes(p)));
    expect(offending.map((row) => row.stmt)).toEqual([]);
  });

  it("start with their PRAGMA, when they hold one (the oracle gives such rows fresh connections)", () => {
    const offending = SESSION_ROWS.filter((row) => {
      const w = words(row.stmt);
      const first = w[0] === "explain" ? (w[1] === "query" ? w[3] : w[1]) : w[0];
      return w.includes("pragma") && first !== "pragma";
    });
    expect(offending.map((row) => row.stmt)).toEqual([]);
  });

  it("wait for L5 and L6: the pending texts don't parse yet", () => {
    for (const [slice, texts] of [
      ["L5", PENDING_L5],
      ["L6", PENDING_L6],
    ] as const) {
      const parsing = texts.filter((text) => {
        try {
          parseAll(text);
          return true;
        } catch {
          return false;
        }
      });
      expect(
        parsing,
        `${slice} parses these now: move them from PENDING_${slice} into SESSION_ROWS (session-rows.ts) and run \`pnpm oracle:sqlite --update\``,
      ).toEqual([]);
    }
  });
});
