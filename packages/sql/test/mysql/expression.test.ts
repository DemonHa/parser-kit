// The MySQL expression grammar (src/mysql/grammar.ts), one describe per layer
// or construct. Acceptance itself is held to the servers by the oracle corpus
// (expression-rows.ts); these tests pin the trees, spans and messages. Tests
// marked `// oracle: <note>` point at the corpus row with that note.

import { stripSpans } from "@parser-kit/core";
import { describe, expect, it } from "vitest";
import { CALLABLE_KEYWORDS, createMysqlGrammar, type Expr } from "../../src/mysql/grammar";
import { CALLABLE_KEYWORD_ARGS } from "./expression-rows";

const parse = (text: string, modes: string[] = []): Expr => createMysqlGrammar(modes).expression.parse(text);
const tree = (text: string, modes: string[] = []) => stripSpans(parse(text, modes));
const fails = (text: string, message: RegExp | string, modes: string[] = []) =>
  expect(() => parse(text, modes)).toThrow(message);

const n = (raw: string) => ({ kind: "number", raw });
const name = (...parts: string[]) => ({ kind: "name", parts });
const bin = (op: string, left: unknown, right: unknown) => ({ kind: "binary", op, left, right });

describe("the layers", () => {
  it("bind AND tighter than XOR, and XOR than OR", () => {
    expect(tree("a OR b XOR c AND d")).toEqual(
      bin("or", name("a"), bin("xor", name("b"), bin("and", name("c"), name("d")))),
    );
  });

  it("read || as OR, && as AND and != as <>", () => {
    expect(tree("a || b && c != d")).toEqual(
      bin("or", name("a"), bin("and", name("b"), bin("<>", name("c"), name("d")))),
    );
  });

  it("admit NOT only at the expr level", () => {
    // oracle: layers: NOT is only at the expr level
    fails("1 = NOT 0", /Expected an expression but found "not"/);
    fails("1 + NOT 0", /Expected an expression/);
    expect(tree("NOT 0 = 1")).toEqual({ kind: "unary", op: "not", operand: bin("=", n("0"), n("1")) });
  });

  it("bind NOT like ! under HIGH_NOT_PRECEDENCE", () => {
    // oracle: layers: NOT binds like ! under HIGH_NOT_PRECEDENCE
    expect(tree("1 = NOT 0", ["HIGH_NOT_PRECEDENCE"])).toEqual(
      bin("=", n("1"), { kind: "unary", op: "not", operand: n("0") }),
    );
    // oracle: layers: NOT binds before BETWEEN under HIGH_NOT_PRECEDENCE
    expect(tree("NOT 1 BETWEEN 2 AND 3", ["HIGH_NOT_PRECEDENCE"])).toEqual({
      kind: "between",
      operand: { kind: "unary", op: "not", operand: n("1") },
      low: n("2"),
      high: n("3"),
    });
    expect(tree("NOT 1 BETWEEN 2 AND 3")).toEqual({
      kind: "unary",
      op: "not",
      operand: { kind: "between", operand: n("1"), low: n("2"), high: n("3") },
    });
  });

  it("keep comparisons left-associative, each right side a predicate", () => {
    // oracle: layers: comparisons are left-associative
    expect(tree("2 = 1 = 0")).toEqual(bin("=", bin("=", n("2"), n("1")), n("0")));
    // oracle: layers: a comparison's right side is a predicate
    expect(tree("1 = 2 LIKE 0")).toEqual(
      bin("=", n("1"), { kind: "like", op: "like", operand: n("2"), pattern: n("0") }),
    );
  });

  it("chain IS NULL, which takes a comparison", () => {
    // oracle: layers: IS NULL chains
    expect(tree("1 IS NULL IS NOT NULL")).toEqual({
      kind: "isNull",
      operand: { kind: "isNull", operand: n("1") },
      not: true,
    });
    expect(tree("1 = 1 IS NULL")).toEqual({ kind: "isNull", operand: bin("=", n("1"), n("1")) });
    // oracle: layers: an IS NULL test is not an arithmetic operand
    fails("1 IS NULL + 1", /Expected the end of the expression but found "\+"/);
  });

  it("never chain predicates; BETWEEN nests only in its last operand", () => {
    // oracle: layers: predicates don't chain
    fails("0 LIKE 0 LIKE 1", /found "like"/);
    // oracle: layers: a predicate is not a predicate operand
    fails("1 IN (1) LIKE 1", /found "like"/);
    // oracle: layers: BETWEEN nests in its last operand
    expect(tree("1 BETWEEN 0 AND 2 BETWEEN 0 AND 1")).toEqual({
      kind: "between",
      operand: n("1"),
      low: n("0"),
      high: { kind: "between", operand: n("2"), low: n("0"), high: n("1") },
    });
    // oracle: layers: LIKE's pattern is a simple expression
    fails("1 LIKE 1 + 0", /found "\+"/);
  });

  it("apply IS TRUE once, tighter than NOT", () => {
    // oracle: layers: IS TRUE doesn't chain
    fails("1 IS TRUE IS TRUE", /found "is"/);
    // oracle: layers: a parenthesised IS TRUE test is an IS TRUE operand
    expect(tree("(1 IS TRUE) IS NOT FALSE")).toEqual({
      kind: "isTruth",
      operand: { kind: "isTruth", operand: n("1"), test: "true" },
      test: "false",
      not: true,
    });
    // oracle: layers: IS TRUE binds tighter than NOT
    expect(tree("NOT NULL IS TRUE")).toEqual({
      kind: "unary",
      op: "not",
      operand: { kind: "isTruth", operand: { kind: "null" }, test: "true" },
    });
  });

  it("bind the unary operators, BINARY and COLLATE tightest", () => {
    // oracle: layers: unary minus binds tighter than ^
    expect(tree("- 2 ^ 2")).toEqual(bin("^", { kind: "unary", op: "-", operand: n("2") }, n("2")));
    expect(tree("BINARY 'a' = 'A'")).toEqual(
      bin("=", { kind: "binaryCast", operand: { kind: "string", value: "a" } }, { kind: "string", value: "A" }),
    );
    expect(tree("- 'a' COLLATE utf8mb4_bin")).toEqual({
      kind: "unary",
      op: "-",
      operand: { kind: "collate", operand: { kind: "string", value: "a" }, collation: "utf8mb4_bin" },
    });
  });

  it("read || as concatenation under PIPES_AS_CONCAT, between ^ and the unary operators", () => {
    const concat = (left: unknown, right: unknown) => ({ kind: "concat", left, right });
    const s = (value: string) => ({ kind: "string", value });
    // oracle: layers: concatenation binds tighter than ^
    expect(tree("2 ^ '1' || '1'", ["PIPES_AS_CONCAT"])).toEqual(bin("^", n("2"), concat(s("1"), s("1"))));
    // oracle: layers: unary minus binds tighter than concatenation
    expect(tree("- 'a' || 'b'", ["PIPES_AS_CONCAT"])).toEqual(
      concat({ kind: "unary", op: "-", operand: s("a") }, s("b")),
    );
    // oracle: layers: concatenation is a simple expression
    expect(tree("'ab' LIKE 'a' || 'b'", ["PIPES_AS_CONCAT"])).toEqual({
      kind: "like",
      op: "like",
      operand: s("ab"),
      pattern: concat(s("a"), s("b")),
    });
  });

  it("read an assignment's right side as a whole expression", () => {
    // oracle: layers: an assignment is a comparison operand
    expect(tree("1 = @a := 2 = 3")).toEqual(
      bin("=", n("1"), { kind: "assign", target: "a", value: bin("=", n("2"), n("3")) }),
    );
  });
});

describe("`!`", () => {
  it("reads a touching `!!` as one `!`", () => {
    // oracle: bang: a touching !! is one !
    expect(tree("!!1")).toEqual({ kind: "unary", op: "!", operand: n("1") });
    // oracle: bang: ! ! is two
    expect(tree("! !1")).toEqual({ kind: "unary", op: "!", operand: { kind: "unary", op: "!", operand: n("1") } });
  });
});

describe("INTERVAL", () => {
  const iv = (value: unknown, unit = "day") => ({ kind: "interval", value, unit });
  const s = (value: string) => ({ kind: "string", value });

  it("is a + or - operand, its value a whole expression", () => {
    // oracle: interval: its value is a whole expression
    expect(tree("d + INTERVAL 1 + 1 DAY")).toEqual(bin("+", name("d"), iv(bin("+", n("1"), n("1")))));
    expect(tree("d - INTERVAL 1 SQL_TSI_DAY")).toEqual(bin("-", name("d"), iv(n("1"), "sql_tsi_day")));
  });

  it("is written first only before +, its right side ending before AND", () => {
    // oracle: interval: the leading form's right side ends before AND
    expect(tree("INTERVAL 1 DAY + '2020-01-01' AND 0")).toEqual(
      bin("and", bin("+", iv(n("1")), s("2020-01-01")), n("0")),
    );
    // oracle: interval: the leading form's right side takes a comparison
    expect(tree("INTERVAL 1 DAY + 'x' = 'y'")).toEqual(bin("+", iv(n("1")), bin("=", s("x"), s("y"))));
    // oracle: interval: written first, only before +
    fails("INTERVAL 1 DAY - d", /Expected "\+" after an INTERVAL value written first/);
    // oracle: interval: never alone
    fails("INTERVAL 1 DAY", /Expected "\+"/);
    // oracle: interval: never a * operand
    fails("1 * INTERVAL 1 DAY", /Expected "\+"/);
    // oracle: interval: the leading form is a simple expression
    expect(tree("1 * INTERVAL 1 DAY + 2")).toEqual(bin("*", n("1"), bin("+", iv(n("1")), n("2"))));
  });

  it("is the INTERVAL() function with two or more arguments", () => {
    expect(tree("INTERVAL(1, 2, 3)")).toEqual({ kind: "call", name: ["INTERVAL"], args: [n("1"), n("2"), n("3")] });
  });

  it("is the function when a comma stands at the parenthesis's own depth, and no query holds it", () => {
    const call = (...args: unknown[]) => ({ kind: "call", name: ["INTERVAL"], args });
    // oracle: interval: a subquery first argument and a comma is the function
    expect(tree("INTERVAL((SELECT 1), 2)")).toEqual(call(expect.objectContaining({ kind: "subquery" }), n("2")));
    // A comma inside a nested parenthesis or call isn't the function's.
    expect(tree("INTERVAL (CONCAT(1, 2)) DAY + 1")).toEqual(
      bin("+", iv({ kind: "call", name: ["CONCAT"], args: [n("1"), n("2")] }), n("1")),
    );
    expect(tree("INTERVAL ((1, 2) = (1, 2)) DAY + 1")).toMatchObject({ kind: "binary", left: { kind: "interval" } });
    // oracle: interval: a query in the parenthesis is the value, commas and all
    expect(tree("INTERVAL (SELECT 1, 2) DAY + 1")).toMatchObject({
      left: { kind: "interval", value: { kind: "subquery" } },
    });
    // oracle: interval: a set operation in the parenthesis is the value
    expect(tree("INTERVAL ((SELECT 1) UNION SELECT 2) DAY + 1")).toMatchObject({
      left: { kind: "interval", value: { kind: "subquery" } },
    });
    // A query word after a dot is a name part, not a query (`t.limit`).
    // oracle: interval: a keyword after a dot is no query word
    expect(tree("INTERVAL(t.limit, 1)")).toEqual(call(name("t", "limit"), n("1")));
    expect(tree("1 + INTERVAL(t.union, 2)")).toEqual(bin("+", n("1"), call(name("t", "union"), n("2"))));
    // One argument is the value's parenthesis: the unit must follow.
    fails("INTERVAL(1)", /Expected an interval unit/);
    fails("INTERVAL(1, )", /Expected an expression but found "\)"/);
  });
});

describe("strings and literals", () => {
  it("join adjacent plain strings, across comments, as MySQL's grammar does", () => {
    // oracle: strings: adjacent strings join (join, not alias)
    expect(tree("'a' 'b'")).toEqual({ kind: "string", value: "ab" });
    // oracle: strings: adjacent strings join across a comment
    expect(tree("'a' /* c */ 'b' -- d\n 'c'")).toEqual({ kind: "string", value: "abc" });
    expect(tree("N'a' 'b'")).toEqual({ kind: "string", value: "ab", national: true });
    const joined = parse("'a'\n  'c'");
    expect(joined.span).toEqual({ start: { row: 1, col: 0 }, end: { row: 2, col: 5 } });
  });

  it("join nothing else", () => {
    // oracle: strings: a national string doesn't follow
    fails("'a' N'b'", /found/);
    // oracle: strings: a hex string doesn't lead a join
    fails("X'41' 'b'", /found/);
    // oracle: strings: under ANSI_QUOTES a double-quoted name doesn't join
    fails(`'a' "b"`, /found/, ["ANSI_QUOTES"]);
  });

  it("read introducers from the server's character-set list, before a string, hex or bit literal", () => {
    // oracle: introducers: a space after the introducer
    expect(tree("_utf8mb4 'a'")).toEqual({ kind: "string", value: "a", charset: "utf8mb4" });
    // oracle: introducers: before a 0x literal
    expect(tree("_binary 0x41")).toEqual({ kind: "hexString", value: "41", form: "0x", charset: "binary" });
    expect(tree("_LATIN1 b'1'")).toEqual({ kind: "bitString", value: "1", form: "b", charset: "latin1" });
    // oracle: introducers: a bare introducer is not a name
    fails("_utf8mb4", /Expected a string after the character set introducer _utf8mb4/);
    // oracle: introducers: an underscore name that is no character set is a name
    expect(tree("_nosuch")).toEqual(name("_nosuch"));
  });

  it("tell X'41' from 0x41 and b'1' from 0b1", () => {
    expect(tree("X'41' + 0x41")).toEqual(
      bin("+", { kind: "hexString", value: "41", form: "x" }, { kind: "hexString", value: "41", form: "0x" }),
    );
    expect(tree("b'1' + 0b1")).toEqual(
      bin("+", { kind: "bitString", value: "1", form: "b" }, { kind: "bitString", value: "1", form: "0b" }),
    );
  });

  it("read temporal literals, ODBC escapes, numbers, booleans and NULL", () => {
    expect(tree("DATE '2020-01-01'")).toEqual({ kind: "temporal", type: "date", value: "2020-01-01" });
    expect(tree("{ts '2020-01-01 10:00'}")).toEqual({
      kind: "temporal",
      type: "timestamp",
      value: "2020-01-01 10:00",
      odbc: true,
    });
    expect(tree("1.5e3")).toEqual(n("1.5e3"));
    expect(tree("TRUE")).toEqual({ kind: "bool", value: true });
    expect(tree("NULL")).toEqual({ kind: "null" });
  });
});

describe("names, variables and parameters", () => {
  it("keep a name as written, take any word after a dot, and refuse a reserved word", () => {
    expect(tree("MyDb.MyTable.c")).toEqual(name("MyDb", "MyTable", "c"));
    // oracle: names: any word after a dot
    expect(tree("t.select")).toEqual(name("t", "select"));
    expect(tree("`select`")).toEqual(name("select"));
    fails("select", /Expected an expression but found "select"/);
    expect(tree("t.*")).toEqual({ kind: "star", parts: ["t"] });
  });

  it("refuse a word only when every version refuses it", () => {
    fails("cube", /Expected an expression/);
    // Refused by 8.4 only; 8.0 takes it as a name (the row carries `only`).
    expect(tree("manual")).toEqual(name("manual"));
  });

  it("read -> and ->> only after a written column", () => {
    // oracle: json: -> after a column
    expect(tree("t.c -> '$.a'")).toEqual({
      kind: "jsonExtract",
      op: "->",
      column: name("t", "c"),
      path: { kind: "string", value: "$.a" },
    });
    // oracle: json: -> only after a written column
    fails("(c) -> '$.a'", /found "->"/);
  });

  it("read user and system variables, scoped or not, and parameters", () => {
    expect(tree("@a + @@global.sql_mode + @@x + ?")).toEqual(
      bin(
        "+",
        bin("+", bin("+", { kind: "userVar", name: "a" }, { kind: "sysVar", scope: "global", name: ["sql_mode"] }), {
          kind: "sysVar",
          name: ["x"],
        }),
        { kind: "param" },
      ),
    );
  });

  it("read a system variable's scope and parts as the servers do", () => {
    const sys = (name: string[], scope?: string) => ({ kind: "sysVar", ...(scope && { scope }), name });
    // A name backticked right after `@@` is one name, never a scope (1193 on both servers).
    // oracle: check: unknown variable (1193): variables: a backticked name holding a scope word is no scope
    expect(tree("@@`global.sql_mode`")).toEqual(sys(["global.sql_mode"]));
    expect(tree("@@global.`sql_mode`")).toEqual(sys(["sql_mode"], "global"));
    // oracle: check: unknown variable (1193): variables: a backticked part, then a component
    expect(tree("@@global.`a`.b")).toEqual(sys(["a", "b"], "global"));
    expect(tree("@@global.`a.b`")).toEqual(sys(["a.b"], "global"));
    expect(tree("@@`x`.y")).toEqual(sys(["x", "y"]));
    expect(tree("@@global. sql_mode")).toEqual(sys(["sql_mode"], "global"));
    // A space before the dot too, after a scope or a bare part.
    // oracle: variables: a space before the scope's dot
    expect(tree("@@global .sql_mode")).toEqual(sys(["sql_mode"], "global"));
    // oracle: check: unknown variable (1193): variables: a space before a component's dot
    expect(tree("@@sql_mode .x")).toEqual(sys(["sql_mode", "x"]));
    fails("@@global .local .x", /Expected a variable name/);
    // At most two parts after the scope, and GLOBAL, SESSION or LOCAL never first of two.
    // oracle: variables: a scope word first of two parts after a scope
    fails("@@global.local.x", /Expected a variable name/);
    fails("@@global.`local`.x", /Expected a variable name/);
    fails("@@`global`.x", /Expected a variable name/);
    fails("@@x.y.z", /Expected a variable name/);
    fails("@@`x`.`y`.z", /Expected a variable name/);
    // oracle: variables: a bare scope is no variable
    fails("@@global", /Expected a variable name/);
    expect(tree("@@global.global")).toEqual(sys(["global"], "global"));
    fails("@@local", /Expected a variable name/);
    // In an expression only GLOBAL, SESSION and LOCAL are scopes: `@@persist.x` names the variable
    // `persist.x` (1193 on both servers), and `@@persist` is a name (SET reads all five as scopes).
    // oracle: check: unknown variable (1193): variables: PERSIST is no scope in an expression
    expect(tree("@@persist.sql_mode")).toEqual(sys(["persist", "sql_mode"]));
    expect(tree("@@persist_only")).toEqual(sys(["persist_only"]));
    fails("@@persist.a.b", /Expected a variable name/);
    // The parts stay apart, each as written: a part may hold dots, or be empty (1193 on both servers).
    // oracle: check: unknown variable (1193): variables: one backticked part holding two dots
    expect(tree("@@`a.b.c`")).toEqual(sys(["a.b.c"]));
    // oracle: check: unknown variable (1193): variables: a component holding a dot
    expect(tree("@@x.`y.z`")).toEqual(sys(["x", "y.z"]));
    expect(tree("@@`x`.`y.z`")).toEqual(sys(["x", "y.z"]));
    // oracle: check: unknown variable (1193): variables: a backticked part starting with a dot
    expect(tree("@@`.x`")).toEqual(sys([".x"]));
    // oracle: check: unknown variable (1193): variables: a backticked part ending with a dot
    expect(tree("@@`x.`")).toEqual(sys(["x."]));
    // oracle: check: unknown variable (1193): variables: an empty backticked component
    expect(tree("@@x.``")).toEqual(sys(["x", ""]));
    // oracle: check: unknown variable (1193): variables: an empty backticked name
    expect(tree("@@``")).toEqual(sys([""]));
    // oracle: check: unknown variable (1193): variables: a scoped part starting with a dot
    expect(tree("@@global.`.x`")).toEqual(sys([".x"], "global"));
    // oracle: variables: three bare parts
    fails("@@x.y.z", /Expected a variable name/);
    // oracle: variables: a dot right after @@
    fails("@@.x", /Expected a variable name/);
    // oracle: variables: a trailing dot
    fails("@@x.", /Expected a variable name/);
  });
});

describe("calls and keyword forms", () => {
  it("read a plain call, keeping whether its name was quoted", () => {
    // oracle: calls: a reserved word that is a call name
    expect(tree("IF(1, 2, 3)")).toEqual({ kind: "call", name: ["IF"], args: [n("1"), n("2"), n("3")] });
    // oracle: calls: a quoted builtin is a stored-function call
    expect(tree("`IF`(1, 2, 3)")).toEqual({ kind: "call", name: ["IF"], args: [n("1"), n("2"), n("3")], quoted: true });
    expect(tree("db.f()")).toEqual({ kind: "call", name: ["db", "f"], args: [] });
  });

  it("read aggregates with *, DISTINCT, ORDER BY and SEPARATOR", () => {
    expect(tree("COUNT(*)")).toEqual({ kind: "aggregate", name: "count", args: [], star: true });
    expect(tree("COUNT(DISTINCT a)")).toEqual({ kind: "aggregate", name: "count", args: [name("a")], distinct: true });
    expect(tree("GROUP_CONCAT(a ORDER BY b DESC SEPARATOR ';')")).toEqual({
      kind: "aggregate",
      name: "group_concat",
      args: [name("a")],
      orderBy: [{ expr: name("b"), desc: true }],
      separator: { kind: "string", value: ";" },
    });
    // oracle: calls: a quoted aggregate name is a stored-function call
    expect(tree("`count`(1)")).toEqual({ kind: "call", name: ["count"], args: [n("1")], quoted: true });
  });

  it("read SUBSTRING and ADDDATE in their keyword form, else as plain calls", () => {
    expect(tree("SUBSTRING('abc' FROM 2 FOR 1)")).toEqual({
      kind: "substring",
      name: "substring",
      expr: { kind: "string", value: "abc" },
      from: n("2"),
      for: n("1"),
    });
    expect(tree("SUBSTRING('abc', 2)")).toEqual({
      kind: "call",
      name: ["SUBSTRING"],
      args: [{ kind: "string", value: "abc" }, n("2")],
    });
    expect(tree("ADDDATE(d, 1)")).toEqual({ kind: "call", name: ["ADDDATE"], args: [name("d"), n("1")] });
    expect(tree("ADDDATE(d, INTERVAL 1 DAY)")).toEqual({
      kind: "dateAdd",
      name: "adddate",
      date: name("d"),
      interval: { kind: "interval", value: n("1"), unit: "day" },
    });
  });

  it("read CAST with its own small type grammar, AT TIME ZONE and ARRAY", () => {
    expect(tree("CAST(1 AS CHAR(10) CHARACTER SET utf8mb4)")).toEqual({
      kind: "cast",
      expr: n("1"),
      type: { kind: "castType", name: "char", size: ["10"], charset: "utf8mb4" },
    });
    expect(tree("CAST(x AT TIME ZONE '+00:00' AS DATETIME)")).toEqual({
      kind: "cast",
      expr: name("x"),
      type: { kind: "castType", name: "datetime" },
      atTimeZone: { kind: "string", value: "+00:00" },
    });
    expect(tree("CAST(x AS UNSIGNED ARRAY)")).toEqual({
      kind: "cast",
      expr: name("x"),
      type: { kind: "castType", name: "unsigned" },
      array: true,
    });
  });

  it("read CASE, rows and the niladic words", () => {
    expect(tree("CASE x WHEN 1 THEN 2 END")).toEqual({
      kind: "case",
      operand: name("x"),
      whens: [{ when: n("1"), result: n("2") }],
    });
    expect(tree("ROW(1, 2) = (1, 2)")).toEqual(
      bin("=", { kind: "row", items: [n("1"), n("2")], keyword: true }, { kind: "row", items: [n("1"), n("2")] }),
    );
    expect(tree("CURRENT_TIMESTAMP(3)")).toEqual({
      kind: "niladic",
      name: "current_timestamp",
      parens: true,
      precision: "3",
    });
    expect(tree("CURRENT_DATE")).toEqual({ kind: "niladic", name: "current_date" });
  });

  it("hold ADDDATE's plain form, ROW() and ST_COLLECT to their counts", () => {
    // oracle: calls: ADDDATE's plain form takes two arguments
    fails("ADDDATE('2020-01-01', 1, 2)", /ADDDATE takes 2 arguments/);
    // oracle: calls: ROW takes at least two values
    fails("ROW(1) = ROW(1)", /ROW takes at least 2 values/);
    // oracle: calls: ST_COLLECT takes one argument
    fails("ST_COLLECT(1, 2)", /ST_COLLECT takes 1 argument/);
    expect(tree("`ST_COLLECT`(1, 2)")).toMatchObject({ kind: "call", quoted: true });
  });

  it("take only a column name in MATCH, VALUES() and DEFAULT(), as MySQL does", () => {
    // oracle: calls: VALUES() takes a column only
    fails("VALUES(f(1))", /found "\("/);
    fails("VALUES(a.*)", /found "\*"/);
    fails("VALUES(c -> '$.a')", /found "->"/);
    fails("DEFAULT(f(1))", /found "\("/);
    // oracle: calls: MATCH takes columns only
    fails("MATCH(f(1)) AGAINST('x')", /found "\("/);
    fails("MATCH(a.*) AGAINST('x')", /found "\*"/);
    expect(tree("VALUES(t.a)")).toEqual({ kind: "valuesOf", name: "values", column: name("t", "a") });
  });

  it("read subqueries and window calls", () => {
    const one = {
      kind: "query",
      body: { kind: "select", options: [], items: [{ expr: n("1") }], windows: [] },
      locking: [],
    };
    // oracle: subqueries: plus one
    expect(tree("(SELECT 1)")).toEqual({ kind: "subquery", query: one });
    expect(tree("EXISTS (SELECT 1)")).toEqual({ kind: "exists", query: one });
    expect(tree("1 IN (SELECT 1)")).toEqual({ kind: "inQuery", operand: n("1"), query: one });
    expect(tree("1 = ANY (SELECT 1)")).toEqual({
      kind: "quantified",
      op: "=",
      left: n("1"),
      quantifier: "any",
      query: one,
    });
    // oracle: winfn: COUNT(*) OVER
    expect(tree("COUNT(*) OVER ()")).toEqual({
      kind: "aggregate",
      name: "count",
      args: [],
      star: true,
      over: { kind: "windowSpec" },
    });
  });
});

describe("keywords as call names", () => {
  // A keyword in both servers' lists is never MySQL's IDENT_sys, so it names no stored function: a
  // one-part, unquoted keyword is a call only where MySQL has a form for it (sent to both servers
  // for every keyword, with 0 to 4 arguments, and strings).
  it("refuses a keyword MySQL doesn't call, the error at its `(`", () => {
    // oracle: keyword (call): STATUS
    fails("status(1)", /found "\("/);
    // oracle: keyword (call): FIRST
    fails("first(1)", /found "\("/);
    // oracle: keyword (call): ROLLUP
    fails("rollup(1)", /found "\("/);
    // oracle: calls: a keyword MySQL doesn't call, spaced
    fails("status (1)", /found "\("/);
    fails("status (1)", /found "\("/, ["IGNORE_SPACE"]);
    // The word alone is a name.
    expect(tree("status")).toEqual(name("status"));
  });

  it("reads a backticked or qualified keyword as a stored function", () => {
    // oracle: calls: a backticked keyword is a stored function
    expect(tree("`status`(1)")).toEqual({ kind: "call", name: ["status"], args: [n("1")], quoted: true });
    // oracle: calls: a qualified keyword is a stored function
    expect(tree("oracle.status(1)")).toEqual({ kind: "call", name: ["oracle", "status"], args: [n("1")] });
  });

  it("calls the keywords MySQL calls, at the arguments the servers took", () => {
    expect([...CALLABLE_KEYWORDS].sort()).toEqual(
      Object.keys(CALLABLE_KEYWORD_ARGS)
        .map((w) => w.toLowerCase())
        .sort(),
    );
    for (const [word, args] of Object.entries(CALLABLE_KEYWORD_ARGS)) {
      expect(() => parse(`${word}${args}`), word).not.toThrow();
    }
    // oracle: keyword (call): JSON_VALUE
    expect(tree("JSON_VALUE('{}', '$.a')")).toMatchObject({ kind: "call", name: ["JSON_VALUE"] });
  });

  it("reads CHARACTER(…) as CHAR(…), as MySQL's lexer does", () => {
    // oracle: calls: CHARACTER(…) is CHAR(…)
    expect(tree("CHARACTER(65)")).toEqual({ kind: "char", args: [n("65")] });
    // oracle: calls: CHARACTER(… USING cs) is CHAR(… USING cs)
    expect(tree("CHARACTER(65, 66 USING utf8mb4)")).toEqual({
      kind: "char",
      args: [n("65"), n("66")],
      using: "utf8mb4",
    });
    // oracle: calls: CHARACTER, a space and ( is CHAR's form
    expect(tree("CHARACTER (65)")).toEqual({ kind: "char", args: [n("65")] });
  });

  it("holds SQL_TSI_<unit>(…) to its unit's arity, keeping its spelling", () => {
    // oracle: keyword (call): SQL_TSI_DAY
    expect(tree("SQL_TSI_DAY(1)")).toEqual({ kind: "call", name: ["SQL_TSI_DAY"], args: [n("1")] });
    // oracle: calls: SQL_TSI_DAY takes no second argument
    fails("SQL_TSI_DAY(1, 1)", /SQL_TSI_DAY/);
    // Only the SQL_TSI_ unit keywords alias: another name so spelled is a stored function.
    // oracle: calls: a stored function named like SQL_TSI_ and a keyword
    expect(tree("sql_tsi_if(1)")).toEqual({ kind: "call", name: ["sql_tsi_if"], args: [n("1")] });
    // oracle: calls: SQL_TSI_WEEK takes WEEK's second argument
    expect(tree("SQL_TSI_WEEK(1, 1)")).toMatchObject({ kind: "call", args: [n("1"), n("1")] });
  });

  it("reads WEIGHT_STRING's four-argument form", () => {
    // oracle: calls: WEIGHT_STRING's four-argument form
    expect(tree("WEIGHT_STRING('a', 1, 2, 0)")).toEqual({
      kind: "weightString",
      expr: { kind: "string", value: "a" },
      levels: ["1", "2", "0"],
    });
    // oracle: calls: WEIGHT_STRING takes no second argument alone
    fails("WEIGHT_STRING('a', 1)", /Expected ","/);
  });
});

describe("mode sets", () => {
  it("build one grammar per parsing mode set, ignoring the other modes", () => {
    expect(createMysqlGrammar(["PIPES_AS_CONCAT", "STRICT_TRANS_TABLES"])).toBe(
      createMysqlGrammar(["PIPES_AS_CONCAT"]),
    );
    expect(createMysqlGrammar(["PIPES_AS_CONCAT"])).not.toBe(createMysqlGrammar());
    expect(() => createMysqlGrammar(["ANSI"])).toThrow("Unknown or combined sql_mode name: ANSI");
  });
});

describe("a space before a builtin's parenthesis", () => {
  // Without IGNORE_SPACE, MySQL reads a space-sensitive builtin followed by a
  // space as a call to a stored function of that name (errno 1630 when none
  // exists); under IGNORE_SPACE, as the builtin.
  it("makes a stored-function call without IGNORE_SPACE", () => {
    // oracle: spacing: NOW () without IGNORE_SPACE
    expect(tree("NOW ()")).toEqual({ kind: "call", name: ["NOW"], args: [], quoted: true });
    expect(tree("MAX (1, 2)")).toEqual({ kind: "call", name: ["MAX"], args: [n("1"), n("2")], quoted: true });
    // oracle: spacing: COUNT (*) without IGNORE_SPACE
    fails("COUNT (*)", /Expected an expression/);
    fails("TRIM (LEADING 'a' FROM 'b')", /found/);
    expect(tree("NOW()")).toEqual({ kind: "call", name: ["NOW"], args: [] });
  });

  it("reads the builtin under IGNORE_SPACE", () => {
    // oracle: spacing: NOW () under IGNORE_SPACE
    expect(tree("NOW ()", ["IGNORE_SPACE"])).toEqual({ kind: "call", name: ["NOW"], args: [] });
    // oracle: spacing: COUNT (*) under IGNORE_SPACE
    expect(tree("COUNT (*)", ["IGNORE_SPACE"])).toEqual({ kind: "aggregate", name: "count", args: [], star: true });
  });

  it("leaves the other builtins alone", () => {
    // oracle: spacing: CONCAT () is the same call either way
    expect(tree("CONCAT ('a')")).toEqual({ kind: "call", name: ["CONCAT"], args: [{ kind: "string", value: "a" }] });
    expect(tree("AVG (1)")).toMatchObject({ kind: "aggregate", name: "avg" });
  });

  it("covers the builtins' aliases: MID, SESSION_USER, SYSTEM_USER", () => {
    // oracle: spacing: MID () without IGNORE_SPACE
    expect(tree("MID ('abc', 2)")).toMatchObject({ kind: "call", name: ["MID"], quoted: true });
    expect(tree("SESSION_USER ()")).toMatchObject({ kind: "call", name: ["SESSION_USER"], quoted: true });
    expect(tree("MID ('abc', 2)", ["IGNORE_SPACE"])).toEqual({
      kind: "call",
      name: ["MID"],
      args: [{ kind: "string", value: "abc" }, n("2")],
    });
    fails("MID('abc')", /MID takes 2 or 3 arguments/);
    fails("SESSION_USER(1)", /SESSION_USER takes 0 arguments/);
  });

  it("makes a stored-function call when a comment comes before (, in any mode", () => {
    // MySQL skips only whitespace there under IGNORE_SPACE.
    // oracle: spacing: a comment before ( under IGNORE_SPACE
    expect(tree("NOW /**/ ()", ["IGNORE_SPACE"])).toMatchObject({ kind: "call", name: ["NOW"], quoted: true });
    expect(tree("NOW/**/()")).toMatchObject({ kind: "call", name: ["NOW"], quoted: true });
    // oracle: spacing: COUNT with a comment before (* under IGNORE_SPACE
    fails("COUNT /* c */ (*)", /Expected an expression/, ["IGNORE_SPACE"]);
    // oracle: spacing: a newline before ( under IGNORE_SPACE
    expect(tree("NOW\n()", ["IGNORE_SPACE"])).toEqual({ kind: "call", name: ["NOW"], args: [] });
  });

  it("builds a grammar per IGNORE_SPACE setting", () => {
    expect(createMysqlGrammar(["IGNORE_SPACE"])).not.toBe(createMysqlGrammar());
  });
});

describe("nesting depth", () => {
  // SECURITY.md: a stack overflow at shallow nesting is a bug. Every
  // parenthesis passes through each of the grammar's layers, so the layers are
  // kept to short stack frames; at the time of writing the default stack takes
  // about 640 levels here (PostgreSQL's `SELECT ((…))`: about 850).
  // SECURITY.md: untrusted input must not hang the parser. Choosing between the INTERVAL()
  // function and an INTERVAL value used to parse each level twice (exponential: 18 levels of
  // `INTERVAL (…) DAY + 1` took about 2.6 s); a scan ahead now decides, once per INTERVAL(.
  it("parses nested INTERVAL( in bounded time, in every position that decides it", () => {
    const levels = 60;
    const nest = (wrap: (inner: string) => string) => {
      let text = "1";
      for (let i = 0; i < levels; i++) text = wrap(text);
      return text;
    };
    for (const text of [
      nest((x) => `INTERVAL(${x}, 1)`),
      nest((x) => `INTERVAL (${x}) DAY + 1`),
      nest((x) => `ADDDATE(1, INTERVAL (${x}) DAY)`),
      nest((x) => `1 + INTERVAL (${x}) DAY`),
      nest((x) => `1 + INTERVAL(${x}, 2)`),
    ]) {
      const started = performance.now();
      parse(text);
      expect(performance.now() - started, text.slice(0, 40)).toBeLessThan(500);
    }
    // A malformed nest fails just as fast.
    const started = performance.now();
    fails(
      nest((x) => `INTERVAL(${x})`),
      /Expected an interval unit/,
    );
    expect(performance.now() - started).toBeLessThan(500);
  });

  it("parses 500 nested parentheses, and 500 nested unary operators", () => {
    const depth = 500;
    expect(parse(`${"(".repeat(depth)}1${")".repeat(depth)}`)).toMatchObject({ kind: "number", raw: "1" });
    expect(parse(`${"-(".repeat(depth)}1${")".repeat(depth)}`).kind).toBe("unary");
    expect(parse(`${"NOT ".repeat(depth)}1`).kind).toBe("unary");
  });
});

describe("argument counts and single strings, as the servers take them", () => {
  it("hold aggregates to their arity, and DISTINCT to the aggregates that take it", () => {
    // oracle: calls: an aggregate takes one argument
    fails("MAX(1, 2)", /MAX takes 1 argument/);
    fails("COUNT(1, 2)", /COUNT takes 1 argument/);
    expect(tree("COUNT(DISTINCT 1, 2)")).toMatchObject({ kind: "aggregate", name: "count", distinct: true });
    // oracle: calls: JSON_OBJECTAGG takes two arguments
    fails("JSON_OBJECTAGG(1)", /JSON_OBJECTAGG takes 2 arguments/);
    // oracle: calls: STD doesn't take DISTINCT
    fails("STD(DISTINCT 1)", /STD doesn't take DISTINCT/);
    fails("BIT_AND(DISTINCT 1)", /BIT_AND doesn't take DISTINCT/);
  });

  it("hold keyword calls to their arity", () => {
    // oracle: calls: IF takes three arguments
    fails("IF(1, 2)", /IF takes 3 arguments/);
    fails("LEFT('abc')", /LEFT takes 2 arguments/);
    fails("DATABASE(1)", /DATABASE takes 0 arguments/);
    fails("SUBSTRING('abc')", /SUBSTRING takes 2 or 3 arguments/);
    // oracle: calls: DAY takes one argument
    fails("DAY(1, 2)", /DAY takes 1 argument/);
    fails("DATE(1, 2)", /DATE takes 1 argument/);
    expect(tree("TIMESTAMP('2020-01-01', '10:00')")).toMatchObject({ kind: "call", name: ["TIMESTAMP"] });
    // A quoted name is a stored function: any count.
    expect(tree("`IF`(1, 2)")).toMatchObject({ kind: "call", quoted: true });
    expect(tree("my_func(1, 2, 3, 4, 5)")).toMatchObject({ kind: "call" });
  });

  it("read INTERVAL(…) after + and - as the function, INTERVAL e unit otherwise", () => {
    // oracle: interval: the INTERVAL() function after +
    expect(tree("1 + INTERVAL(1, 2)")).toEqual(
      bin("+", n("1"), { kind: "call", name: ["INTERVAL"], args: [n("1"), n("2")] }),
    );
    expect(tree("1 + INTERVAL(1) DAY")).toEqual(bin("+", n("1"), { kind: "interval", value: n("1"), unit: "day" }));
  });

  it("take ALL in every aggregate but GROUP_CONCAT", () => {
    // oracle: calls: GROUP_CONCAT doesn't take ALL
    fails("GROUP_CONCAT(ALL 1)", /GROUP_CONCAT doesn't take ALL/);
    expect(tree("SUM(ALL 1)")).toMatchObject({ kind: "aggregate", name: "sum" });
  });

  it("take exactly one string where MySQL does, and join where it does", () => {
    // oracle: strings: a JSON path is one string
    fails("t.c -> '$' ''", /found/);
    // oracle: strings: a SEPARATOR is one string
    fails("GROUP_CONCAT(a SEPARATOR '-' '+')", /found/);
    // oracle: strings: AT TIME ZONE takes one string
    fails("CAST(x AT TIME ZONE '+00:00' '' AS DATETIME)", /found/);
    // oracle: strings: an ODBC literal joins adjacent strings
    expect(tree("{d '2020-' '01-02'}")).toMatchObject({ kind: "temporal", value: "2020-01-02", odbc: true });
  });
});
