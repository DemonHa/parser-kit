// The MySQL session statements (src/mysql/session.ts): trees, spans and
// messages. Acceptance itself is held to the servers by the oracle corpus
// (session-rows.ts); tests marked `// oracle: <note>` point at the corpus row
// with that note.

import { stripSpans } from "@parser-kit/core";
import { describe, expect, it } from "vitest";
import { createMysqlGrammar } from "../../src/mysql/grammar";

const parse = (text: string, modes: string[] = []) => createMysqlGrammar(modes).statement.parse(text);
const tree = (text: string, modes: string[] = []) => stripSpans(parse(text, modes));
const fails = (text: string, message: RegExp | string, modes: string[] = []) =>
  expect(() => parse(text, modes)).toThrow(message);

const n = (raw: string) => ({ kind: "number", raw });
const str = (value: string) => ({ kind: "string", value });
const sys = (name: string[], more: object = {}) => ({ kind: "systemVariable", ...more, name });
const assign = (target: unknown, value: unknown, more: object = {}) => ({
  kind: "setVariable",
  target,
  ...more,
  value,
});

describe("SET", () => {
  it("reads user and system variables, scoped, at-signed and with :=", () => {
    expect(tree("SET @a := 1, GLOBAL max_connections = 2, @@session.sql_mode = DEFAULT, sql_mode = ON")).toEqual({
      kind: "set",
      items: [
        assign({ kind: "userVar", name: "a" }, n("1"), { assign: ":=" }),
        assign(sys(["max_connections"], { scope: "global" }), n("2")),
        assign(sys(["sql_mode"], { at: true, scope: "session" }), { kind: "default" }),
        assign(sys(["sql_mode"]), { kind: "setWord", word: "on" }),
      ],
    });
  });

  it("reads NAMES and CHARACTER SET items, DEFAULT and COLLATE included", () => {
    expect(tree("SET NAMES 'utf8mb4' COLLATE utf8mb4_bin, NAMES DEFAULT, CHAR SET latin1, CHARSET DEFAULT")).toEqual({
      kind: "set",
      items: [
        { kind: "setNames", charset: "utf8mb4", collate: "utf8mb4_bin" },
        { kind: "setNames" },
        { kind: "setCharset", charset: "latin1" },
        { kind: "setCharset" },
      ],
    });
  });

  it("reads a bare word value only where nothing continues it", () => {
    const value = (text: string) => (tree(text) as { items: { value: unknown }[] }).items[0]!.value;
    expect(value("SET sql_mode = BINARY")).toEqual({ kind: "setWord", word: "binary" });
    expect(value("SET sql_mode = BINARY 'a'")).toMatchObject({ kind: "binaryCast" });
    expect(value("SET sql_mode = ROW")).toEqual({ kind: "setWord", word: "row" });
    expect(value("SET sql_mode = ROW(1, 2)")).toMatchObject({ kind: "row" });
    expect(value("SET sql_mode = DEFAULT(a)")).toMatchObject({ kind: "valuesOf" });
    // oracle: set: ON + 1 is no value
    fails("SET sql_mode = ON + 1", /Expected the end of the statement but found "\+"/);
    // oracle: set: a user variable can't be DEFAULT
    fails("SET @a = DEFAULT", /Expected an expression/);
  });

  it("reads TRANSACTION as the statement unless = follows", () => {
    expect(tree("SET GLOBAL TRANSACTION READ ONLY, ISOLATION LEVEL REPEATABLE READ")).toEqual({
      kind: "setTransaction",
      scope: "global",
      characteristics: [
        { kind: "access", mode: "read only" },
        { kind: "isolation", level: "repeatable read" },
      ],
    });
    // oracle: check: set: TRANSACTION as a variable (1193)
    expect(tree("SET transaction = 1")).toEqual({ kind: "set", items: [assign(sys(["transaction"]), n("1"))] });
    // oracle: set transaction: two access modes
    fails("SET TRANSACTION READ ONLY, READ WRITE", /Expected ISOLATION LEVEL but found "read"/);
    fails("SET TRANSACTION", /Expected ISOLATION LEVEL, READ ONLY or READ WRITE but found end of input/);
    fails("SET @a = 1, TRANSACTION READ ONLY", /Expected "=" or ":=" but found "read"/);
  });

  it("reads a word that leads another SET form as a variable's first part when a dot follows", () => {
    // oracle: check: set: TRANSACTION as a first part (1193)
    expect(tree("SET transaction.x = 1")).toEqual({ kind: "set", items: [assign(sys(["transaction", "x"]), n("1"))] });
    expect(tree("SET GLOBAL transaction.x = 1")).toMatchObject({
      items: [{ target: sys(["transaction", "x"], { scope: "global" }) }],
    });
    // oracle: check: set: NAMES as a first part (1193)
    expect(tree("SET names.x = 1, @a = 1, names.y = 2")).toMatchObject({
      items: [{ target: sys(["names", "x"]) }, {}, { target: sys(["names", "y"]) }],
    });
    expect(tree("SET charset.x = 1")).toMatchObject({ items: [{ target: sys(["charset", "x"]) }] });
    expect(tree("SET password.x = 1")).toMatchObject({ items: [{ target: sys(["password", "x"]) }] });
  });

  it("tells CHARSET the variable from CHARSET the item, and refuses CHARACTER alone", () => {
    // oracle: check: set: CHARSET as a variable (1193)
    expect(tree("SET charset = 1")).toEqual({ kind: "set", items: [assign(sys(["charset"]), n("1"))] });
    // oracle: set: CHARACTER is no variable
    fails("SET character = 1", /Expected "=" or ":=" but found "character"|Expected a variable/);
  });

  it("refuses scope words, NAMES and a first PASSWORD as variable names", () => {
    // oracle: set: GLOBAL alone
    fails("SET global = 1", /Expected a variable but found "="/);
    fails("SET names = 1", /Expected a variable but found "names"/);
    // oracle: set password: a number
    fails("SET password = 1", /Expected a password string but found "1"/);
    expect(tree("SET @a = 1, password = 2")).toMatchObject({ items: [{}, { target: sys(["password"]) }] });
    expect(tree("SET `global` = 1")).toMatchObject({ items: [{ target: sys(["global"]) }] });
  });

  it("reads two-part names, refusing GLOBAL, SESSION and LOCAL first", () => {
    // oracle: check: set: PERSIST_ONLY as a first part (1193)
    expect(tree("SET persist_only.x = 1")).toMatchObject({ items: [{ target: sys(["persist_only", "x"]) }] });
    // oracle: set: DEFAULT as a first part
    expect(tree("SET GLOBAL DEFAULT.key_buffer_size = 1")).toMatchObject({
      items: [{ target: sys(["DEFAULT", "key_buffer_size"], { scope: "global" }) }],
    });
    fails("SET global.x = 1", /Expected a variable/);
    fails("SET `session`.x = 1", /Expected a variable/);
    fails("SET a.b.c = 1", /Expected "=" or ":="/);
    // oracle: set: @@ a scope word first of two after a scope
    fails("SET @@global.local.x = 1", /Expected a variable name/);
    // oracle: set: @@ a space before the scope's dot
    expect(tree("SET @@session . autocommit = 1")).toMatchObject({
      items: [{ target: sys(["autocommit"], { at: true, scope: "session" }) }],
    });
    expect(tree("SET @@sql_mode .x = 1")).toMatchObject({ items: [{ target: sys(["sql_mode", "x"], { at: true }) }] });
    expect(tree("SET @@persist.x = 1, @@`persist`.x = 2")).toMatchObject({
      items: [{ target: sys(["x"], { at: true, scope: "persist" }) }, { target: sys(["persist", "x"], { at: true }) }],
    });
  });

  it("spans each item", () => {
    const set = parse("SET @a = 1, NAMES utf8mb4") as {
      items: { span: { start: { col: number }; end: { col: number } } }[];
    };
    expect(set.items.map((item) => [item.span.start.col, item.span.end.col])).toEqual([
      [4, 10],
      [12, 25],
    ]);
  });
});

describe("USE, LOCK and UNLOCK", () => {
  it("read USE's one name", () => {
    expect(tree("USE `select`")).toEqual({ kind: "use", database: "select" });
    fails("USE db.t", /Expected the end of the statement but found "\."/);
  });

  it("read LOCK's tables, aliases and lock types", () => {
    expect(tree("LOCK TABLE t AS x READ LOCAL, db.u local LOW_PRIORITY WRITE, v WRITE")).toEqual({
      kind: "lockTables",
      keyword: "table",
      tables: [
        { name: ["t"], alias: { name: "x", as: true }, lock: "read local" },
        { name: ["db", "u"], alias: { name: "local" }, lock: "low_priority write" },
        { name: ["v"], lock: "write" },
      ],
    });
    fails("LOCK TABLES t", /Expected READ or WRITE but found end of input/);
    // oracle: lock: a function word before (
    fails("LOCK TABLES count(a) READ", /Expected READ or WRITE but found "\("/);
    expect(tree("LOCK INSTANCE FOR BACKUP")).toEqual({ kind: "lockInstance" });
    expect(tree("UNLOCK INSTANCE")).toEqual({ kind: "unlock", what: "instance" });
  });
});

describe("transactions", () => {
  it("read START TRANSACTION's characteristics, one access mode at most", () => {
    expect(tree("START TRANSACTION WITH CONSISTENT SNAPSHOT, READ WRITE, WITH CONSISTENT SNAPSHOT")).toEqual({
      kind: "startTransaction",
      characteristics: ["with consistent snapshot", "read write", "with consistent snapshot"],
    });
    // oracle: start: two access modes
    fails("START TRANSACTION READ ONLY, READ WRITE", /Expected WITH CONSISTENT SNAPSHOT but found "read"/);
  });

  it("read COMMIT and ROLLBACK's chain and release options", () => {
    expect(tree("COMMIT WORK AND NO CHAIN RELEASE")).toEqual({
      kind: "commit",
      work: true,
      chain: false,
      release: true,
    });
    expect(tree("ROLLBACK AND CHAIN NO RELEASE")).toEqual({ kind: "rollback", chain: true, release: false });
    // oracle: commit: no AND CHAIN RELEASE
    fails("COMMIT AND CHAIN RELEASE", /Expected the end of the statement but found "release"/);
  });

  it("read ROLLBACK TO, the SAVEPOINT keyword kept", () => {
    expect(tree("ROLLBACK WORK TO SAVEPOINT savepoint")).toEqual({
      kind: "rollbackTo",
      work: true,
      savepoint: true,
      name: "savepoint",
    });
    expect(tree("ROLLBACK TO `savepoint`")).toEqual({ kind: "rollbackTo", name: "savepoint" });
    // oracle: rollback: TO the keyword SAVEPOINT alone
    fails("ROLLBACK TO savepoint", /Expected a savepoint name but found end of input/);
  });

  it("read XA statements and their ids", () => {
    expect(tree("XA START X'41', b'1', 1.5 JOIN")).toEqual({
      kind: "xa",
      action: "start",
      xid: {
        gtrid: { kind: "hexString", value: "41", form: "x" },
        bqual: { kind: "bitString", value: "1", form: "b" },
        formatId: n("1.5"),
      },
      option: "join",
    });
    expect(tree("XA END 'x' SUSPEND FOR MIGRATE")).toMatchObject({ option: "suspend for migrate" });
    expect(tree("XA RECOVER CONVERT XID")).toEqual({ kind: "xaRecover", convertXid: true });
    // oracle: xa: a placeholder format id
    fails("XA START 'x', 'b', ?", /Expected a format id but found "\?"/);
  });
});

describe("PREPARE, EXECUTE and DEALLOCATE", () => {
  it("read their names, texts and variables", () => {
    expect(tree("PREPARE s FROM 'SELECT ?'")).toEqual({ kind: "prepare", name: "s", source: str("SELECT ?") });
    expect(tree("PREPARE s FROM @v")).toEqual({ kind: "prepare", name: "s", source: { kind: "userVar", name: "v" } });
    expect(tree("EXECUTE s USING @a, @`b`")).toEqual({
      kind: "execute",
      name: "s",
      using: [
        { kind: "userVar", name: "a" },
        { kind: "userVar", name: "b" },
      ],
    });
    expect(tree("DROP PREPARE s")).toEqual({ kind: "deallocatePrepare", keyword: "drop", name: "s" });
    // oracle: execute: a function word before (
    fails("EXECUTE count()", /Expected the end of the statement but found "\("/);
    // oracle: drop table: DROP TABLE
    fails("DROP TABLE", /Expected a table name but found end of input/);
  });
});

describe("SHOW", () => {
  it("reads its forms, filters and spellings", () => {
    expect(tree("SHOW EXTENDED FULL TABLES IN db LIKE 'a%'")).toEqual({
      kind: "show",
      show: "tables",
      extended: true,
      full: true,
      from: { keyword: "in", name: "db" },
      filter: { kind: "like", pattern: "a%" },
    });
    expect(tree("SHOW KEYS IN db.t FROM x WHERE 1")).toEqual({
      kind: "show",
      show: "index",
      keyword: "keys",
      table: { keyword: "in", name: ["db", "t"] },
      from: { keyword: "from", name: "x" },
      where: n("1"),
    });
    expect(tree("SHOW GRANTS FOR 'u'@'%' USING r, CURRENT_USER()")).toEqual({
      kind: "show",
      show: "grants",
      user: { kind: "user", name: "u", string: true, host: "%" },
      using: [
        { kind: "user", name: "r" },
        { kind: "currentUser", parens: true },
      ],
    });
    expect(tree("SHOW PROFILE BLOCK IO, CPU FOR QUERY 2 LIMIT 1")).toEqual({
      kind: "show",
      show: "profile",
      types: ["block io", "cpu"],
      forQuery: "2",
      limit: { count: n("1") },
    });
  });

  it("holds FOR QUERY to MySQL's NUM and FROM to its ulonglong_num", () => {
    // oracle: show profile: FOR QUERY past NUM
    fails("SHOW PROFILE FOR QUERY 2147483648", /Expected a query number but found "2147483648"/);
    // oracle: show profile: FOR QUERY the largest NUM
    expect(tree("SHOW PROFILE FOR QUERY 2147483647")).toMatchObject({ forQuery: "2147483647" });
    // oracle: show binlog: FROM a decimal
    expect(tree("SHOW BINLOG EVENTS FROM 1.5")).toMatchObject({ from: "1.5" });
    // oracle: show binlog: FROM past 2^64
    expect(tree("SHOW RELAYLOG EVENTS FROM 18446744073709551616")).toMatchObject({ from: "18446744073709551616" });
    fails("SHOW BINLOG EVENTS IN 'x' FROM 0x10", /Expected a log position/);
  });

  it("reads an empty host", () => {
    // oracle: show create user: an empty host
    expect(tree("SHOW CREATE USER u@")).toEqual({
      kind: "show",
      show: "createUser",
      user: { kind: "user", name: "u", host: "" },
    });
  });

  it("reads COUNT as MySQL's function token, so a space needs IGNORE_SPACE", () => {
    expect(tree("SHOW COUNT( * ) ERRORS")).toEqual({ kind: "show", show: "count", what: "errors" });
    // oracle: show count: a space before (
    fails("SHOW COUNT (*) WARNINGS", /Expected something to show but found "count"/);
    // oracle: show count: a space before ( under IGNORE_SPACE
    expect(tree("SHOW COUNT (*) WARNINGS", ["IGNORE_SPACE"])).toEqual({
      kind: "show",
      show: "count",
      what: "warnings",
    });
  });

  it("takes a placeholder where LIMIT does", () => {
    // oracle: check: show warnings: LIMIT two placeholders (1295)
    expect(tree("SHOW WARNINGS LIMIT ?, ?")).toMatchObject({
      limit: { offset: { kind: "param" }, count: { kind: "param" }, comma: true },
    });
  });
});

describe("DESCRIBE and EXPLAIN", () => {
  it("read the table form, a column or a pattern", () => {
    expect(tree("DESCRIBE db.t 'a%'")).toEqual({
      kind: "describe",
      keyword: "explain",
      table: ["db", "t"],
      column: { kind: "pattern", value: str("a%") },
    });
    expect(tree("DESC t `select`")).toEqual({
      kind: "describe",
      keyword: "desc",
      table: ["t"],
      column: { kind: "name", name: "select" },
    });
  });

  it("read a table where no statement or option starts, DO and FORMAT included", () => {
    // oracle: describe: a table named do
    expect(tree("EXPLAIN do")).toEqual({ kind: "describe", keyword: "explain", table: ["do"] });
    expect(tree("EXPLAIN format json")).toMatchObject({ table: ["format"], column: { kind: "name", name: "json" } });
    // oracle: explain: no DO
    fails("EXPLAIN DO 1", /Expected the end of the statement but found "1"/);
    // oracle: explain: FORMAT without =
    fails("EXPLAIN FORMAT JSON SELECT 1", /Expected the end of the statement but found "select"/);
    // oracle: explain: no LOAD alone
    fails("EXPLAIN load", /Expected a query, INSERT, REPLACE, UPDATE or DELETE but found "load"/);
  });

  it("read the statement form's options and statement", () => {
    expect(tree("EXPLAIN ANALYZE FORMAT = 'tree' WITH c AS (SELECT 1) UPDATE t SET a = 1")).toMatchObject({
      kind: "explain",
      keyword: "explain",
      analyze: true,
      format: { value: "tree", string: true },
      target: { kind: "update", with: {} },
    });
    // oracle: explain: INTO with FORMAT = JSON
    expect(tree("EXPLAIN FORMAT = JSON INTO @x SELECT 1")).toMatchObject({
      format: { value: "JSON" },
      into: { kind: "userVar", name: "x" },
      target: { kind: "query" },
    });
    expect(tree("DESC FOR DATABASE oracle SELECT 1")).toMatchObject({ keyword: "desc", schema: "oracle" });
    expect(tree("EXPLAIN FOR CONNECTION 0x10")).toMatchObject({
      target: { kind: "forConnection", id: { kind: "hexString", value: "10" } },
    });
    fails(
      "EXPLAIN ANALYZE FORMAT = JSON INTO @x SELECT 1",
      /Expected a query, INSERT, REPLACE, UPDATE or DELETE but found "into"/,
    );
  });
});

describe("depth", () => {
  it("reads a 500-deep SET value and SHOW WHERE", () => {
    const deep = `${"(".repeat(500)}1${")".repeat(500)}`;
    expect(() => parse(`SET @a = ${deep}`)).not.toThrow();
    expect(() => parse(`SHOW TABLES WHERE ${deep}`)).not.toThrow();
  });

  it("reads 10,000 SET items and 10,000 locked tables in loops", () => {
    const items = Array.from({ length: 10_000 }, (_, i) => `@a${i} = ${i}`).join(", ");
    expect((parse(`SET ${items}`) as { items: unknown[] }).items).toHaveLength(10_000);
    const tables = Array.from({ length: 10_000 }, (_, i) => `t${i} READ`).join(", ");
    expect((parse(`LOCK TABLES ${tables}`) as { tables: unknown[] }).tables).toHaveLength(10_000);
  });
});

describe("a word directly before a dot", () => {
  it("is a name in SHOW and in SET's variable names", () => {
    // oracle: dots: a reserved word before a touching dot in SHOW
    expect(tree("SHOW COLUMNS FROM select.t")).toMatchObject({ table: { name: ["select", "t"] } });
    const target = (text: string) => (tree(text) as { items: { target: unknown }[] }).items[0]!.target;
    // oracle: check: unknown variable (1193): dots: CHARACTER before a touching dot is a variable's first part
    expect(target("SET character.x = 1")).toEqual(sys(["character", "x"]));
    // oracle: check: set: NAMES as a first part (1193)
    expect(target("SET names.x = 1")).toEqual(sys(["names", "x"]));
    // oracle: check: set: PASSWORD as a first part (1193)
    expect(target("SET password.x = 1")).toEqual(sys(["password", "x"]));
    // oracle: check: set: TRANSACTION as a first part (1193)
    expect(target("SET transaction.x = 1")).toEqual(sys(["transaction", "x"]));
    // oracle: check: unknown variable (1193): dots: PERSIST before a touching dot is a variable's first part
    expect(target("SET persist.x = 1")).toEqual(sys(["persist", "x"]));
    // oracle: check: set: PERSIST_ONLY as a first part (1193)
    expect(target("SET persist_only.x = 1")).toEqual(sys(["persist_only", "x"]));
    // oracle: check: set: PERSIST as a first part (1193)
    expect(target("SET `persist`.x = 1")).toEqual(sys(["persist", "x"]));
    // GLOBAL, SESSION and LOCAL are never the first of two parts.
    // oracle: dots: SESSION before a touching dot is no variable's first part
    fails("SET session.x = 1", /Expected a variable/);
    // oracle: dots: LOCAL before a touching dot is no variable's first part
    fails("SET local.x = 1", /Expected a variable/);
  });

  it("stays the keyword with a space: `SET persist .x` is refused", () => {
    // oracle: dots: PERSIST, a space and a dot is the scope keyword
    fails("SET persist .x = 1", /Expected a variable/);
    // oracle: dots: PERSIST_ONLY, a space and a dot is the scope keyword
    fails("SET persist_only .x = 1", /Expected a variable/);
  });
});

describe("a function word touching `(` where a name may stand", () => {
  it("is no CTE name after EXPLAIN", () => {
    // oracle: function words: EXPLAIN's CTE name touching (
    fails("EXPLAIN WITH count(a) AS (SELECT 1) SELECT * FROM count", /Expected a CTE name but found "count"/);
    // oracle: function words: EXPLAIN's CTE name before a space
    expect(tree("EXPLAIN WITH count (a) AS (SELECT 1) SELECT * FROM count")).toMatchObject({ kind: "explain" });
  });
});

describe("SET's account forms", () => {
  const span = expect.any(Object);
  it("reads SET PASSWORD with FOR, :=, TO RANDOM, REPLACE and RETAIN, the passwords with their spans", () => {
    expect(parse("SET PASSWORD FOR 'u'@'h' := 'x' REPLACE 'y' RETAIN CURRENT PASSWORD")).toMatchObject({
      kind: "setPassword",
      for: { kind: "user", name: "u", string: true, host: "h" },
      value: { kind: "password", password: { value: "x", span }, assign: ":=" },
      replace: { value: "y", span },
      retain: true,
    });
    const set = parse("SET PASSWORD = 'x'") as { value: { password: { span: { start: { col: number } } } } };
    expect(set.value.password.span.start.col).toBe(15);
    expect(tree("SET PASSWORD TO RANDOM")).toEqual({ kind: "setPassword", value: { kind: "random" } });
    // oracle: set password: a function
    fails("SET PASSWORD = PASSWORD('x')", /Expected a password string/);
    // oracle: set password: N'x'
    fails("SET PASSWORD = N'x'", /Expected a password string/);
    // oracle: set password: with an item after it
    fails("SET PASSWORD = 'x', @a = 1", /Expected the end of the statement but found ","/);
    // oracle: set password: FOR USER()
    fails("SET PASSWORD FOR USER() = 'x'", /Expected "=", ":=" or TO RANDOM but found "\("/);
    // oracle: check: set password: as a later item (1193)
    expect(tree("SET @a = 1, PASSWORD = 'x'")).toMatchObject({ kind: "set" });
    // oracle: check: set password: GLOBAL PASSWORD (1193)
    expect(tree("SET GLOBAL PASSWORD = 'x'")).toMatchObject({ kind: "set" });
  });

  it("reads SET ROLE, and leaves ROLE before =, := or . a variable", () => {
    expect(tree("SET ROLE ALL EXCEPT r, 'r2'@'%'")).toEqual({
      kind: "setRole",
      roles: {
        all: true,
        except: [
          { kind: "user", name: "r" },
          { kind: "user", name: "r2", string: true, host: "%" },
        ],
      },
    });
    expect(tree("SET ROLE NONE")).toEqual({ kind: "setRole", roles: "none" });
    expect(tree("SET ROLE DEFAULT")).toEqual({ kind: "setRole", roles: "default" });
    expect(tree("SET ROLE ALL")).toEqual({ kind: "setRole", roles: { all: true } });
    // oracle: set role: a role keyword
    fails("SET ROLE event", /Expected a role name but found "event"/);
    expect(tree("SET ROLE `none`")).toMatchObject({ roles: [{ name: "none" }] });
    // oracle: set role: NONE in a list
    fails("SET ROLE NONE, r", /Expected the end of the statement but found ","/);
    // oracle: check: keyword (variable): ROLE (1193)
    expect(tree("SET ROLE = 1")).toMatchObject({ kind: "set" });
    expect(tree("SET ROLE := 1")).toMatchObject({ kind: "set" });
    // oracle: check: set role: ROLE .x (1193)
    expect(tree("SET role .x = 1")).toMatchObject({ kind: "set", items: [{ target: sys(["role", "x"]) }] });
    // oracle: check: set role: ROLE.x (1193)
    expect(tree("SET role.x = 1")).toMatchObject({ kind: "set", items: [{ target: sys(["role", "x"]) }] });
  });

  it("reads SET DEFAULT ROLE … TO roles", () => {
    expect(tree("SET DEFAULT ROLE ALL TO u, 'v'@'h'")).toEqual({
      kind: "setDefaultRole",
      roles: "all",
      to: [
        { kind: "user", name: "u" },
        { kind: "user", name: "v", string: true, host: "h" },
      ],
    });
    expect(tree("SET DEFAULT ROLE r1, r2 TO u")).toMatchObject({ roles: [{ name: "r1" }, { name: "r2" }] });
    // oracle: keyword (set default role to): CURRENT_USER
    fails("SET DEFAULT ROLE r TO CURRENT_USER", /Expected a role name but found "current_user"/);
    // oracle: set default role: TO a role keyword
    fails("SET DEFAULT ROLE r TO event", /Expected a role name/);
    // oracle: set default role: no TO
    fails("SET DEFAULT ROLE r", /Expected TO/);
    // oracle: set default role: DEFAULT
    fails("SET DEFAULT ROLE DEFAULT TO u", /Expected a role name but found "default"/);
  });

  it("reads SET RESOURCE GROUP, keeping the commas between thread ids", () => {
    expect(tree("SET RESOURCE GROUP g FOR 1, 2 0x10")).toEqual({
      kind: "setResourceGroup",
      name: "g",
      threads: [{ id: "1" }, { id: "2", comma: true }, { id: "0x10" }],
    });
    // oracle: set resource group: a string name
    fails("SET RESOURCE GROUP 'g'", /Expected a resource group name/);
    // oracle: set resource group: a trailing comma
    fails("SET RESOURCE GROUP g FOR 1,", /Expected a whole number/);
    // oracle: set resource group: a fraction
    fails("SET RESOURCE GROUP g FOR 1.5", /Expected a whole number/);
    // oracle: check: set resource group: RESOURCE.x (1193)
    expect(tree("SET resource.x = 1")).toMatchObject({ kind: "set" });
  });
});
