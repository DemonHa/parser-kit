// The SQL Server expression grammar's trees, spans and messages, layer by
// layer, and the statement roots. A test marked `// oracle: <note>` is
// confirmed on SQL Server 2022 and 2019 by the oracle row with that note
// (expression-rows.ts).

import { stripSpans } from "@parser-kit/core";
import { describe, expect, it } from "vitest";
import { createSqlserverGrammar, type Expr, isCondition } from "../../src/sqlserver/grammar";

const g = createSqlserverGrammar();
const off = createSqlserverGrammar(["QUOTED_IDENTIFIER_OFF"]);
const scalar = (text: string) => stripSpans(g.expression.parse(text)) as Expr;
const cond = (text: string) => stripSpans(g.condition.parse(text)) as Expr;
const stmts = (text: string) => stripSpans(g.statements.parse(text));
const n = (raw: string) => ({ kind: "number", raw });
const name = (...parts: string[]) => ({ kind: "name", parts });
const bin = (op: string, left: unknown, right: unknown) => ({ kind: "binary", op, left, right });
const neg = (operand: unknown) => ({ kind: "unary", op: "-", operand });

describe("the scalar levels", () => {
  it("read a prefix + or - with its operand at the * level, wherever it stands", () => {
    // oracle: ladder: a prefix minus binds tighter than &
    expect(scalar("-2 & 3")).toEqual(bin("&", neg(n("2")), n("3")));
    // oracle: ladder: a prefix minus reads its operand across `*`
    expect(scalar("-'5' * 2")).toEqual(neg(bin("*", { kind: "string", value: "5" }, n("2"))));
    // oracle: ladder: a prefix minus reads its operand across `*`, inside a right operand too
    expect(scalar("8 / -2 * 2")).toEqual(bin("/", n("8"), neg(bin("*", n("2"), n("2")))));
    // oracle: ladder: a prefix minus after a binary minus
    expect(scalar("10 - -2 * 3")).toEqual(bin("-", n("10"), neg(bin("*", n("2"), n("3")))));
  });

  it("read ~ above *, and a prefix under ~ across *", () => {
    // oracle: ladder: ~ binds tighter than *
    expect(scalar("~1 * 2")).toEqual(bin("*", { kind: "unary", op: "~", operand: n("1") }, n("2")));
    // oracle: ladder: `~` over a prefix minus reads across `*`
    expect(scalar("~ -1 * 2")).toEqual({ kind: "unary", op: "~", operand: neg(bin("*", n("1"), n("2"))) });
  });

  it("read + - & ^ | << >> as one left-associative level", () => {
    // oracle: ladder: & and ^ share a level, left to right
    expect(scalar("6 & 3 ^ 5")).toEqual(bin("^", bin("&", n("6"), n("3")), n("5")));
    // oracle: ladder: << shares the additive level (2022)
    expect(scalar("1 + 1 << 2")).toEqual(bin("<<", bin("+", n("1"), n("1")), n("2")));
    // oracle: ladder: >> shares the additive level, left to right (2022)
    expect(scalar("8 >> 1 - 1")).toEqual(bin("-", bin(">>", n("8"), n("1")), n("1")));
    // oracle: ladder: minus is left-associative
    expect(scalar("10 - 2 - 3")).toEqual(bin("-", bin("-", n("10"), n("2")), n("3")));
    // oracle: ladder: * binds tighter than |
    expect(scalar("5 | 2 * 3")).toEqual(bin("|", n("5"), bin("*", n("2"), n("3"))));
  });

  it("read AT TIME ZONE as an infix on the additive level, its zone at the * level", () => {
    const d = name("d");
    // oracle: AT TIME ZONE: its zone ends before +
    expect(scalar("d AT TIME ZONE 'U' + 'TC'")).toEqual(
      bin(
        "+",
        { kind: "atTimeZone", operand: d, zone: { kind: "string", value: "U" } },
        { kind: "string", value: "TC" },
      ),
    );
    // oracle: AT TIME ZONE: its zone runs across *
    expect(scalar("d AT TIME ZONE 'UTC' * 1")).toEqual({
      kind: "atTimeZone",
      operand: d,
      zone: bin("*", { kind: "string", value: "UTC" }, n("1")),
    });
    // oracle: AT TIME ZONE: converts the sum before it
    expect(scalar("d + 1 AT TIME ZONE 'UTC'")).toMatchObject({ kind: "atTimeZone", operand: bin("+", d, n("1")) });
  });

  it("read COLLATE as the tightest postfix, once", () => {
    // oracle: COLLATE: binds to the operand before it
    expect(scalar("1 + '1' COLLATE Latin1_General_CS_AS")).toEqual(
      bin("+", n("1"), { kind: "collate", operand: { kind: "string", value: "1" }, collation: "Latin1_General_CS_AS" }),
    );
    // oracle: COLLATE: doesn't chain
    expect(() => scalar("'x' COLLATE a COLLATE b")).toThrow(
      "COLLATE doesn't follow COLLATE (parenthesise the first) (1:14)",
    );
    // oracle: COLLATE: a parenthesised one chains
    expect(scalar("('x' COLLATE a) COLLATE b")).toMatchObject({ kind: "collate", collation: "b" });
    // oracle: COLLATE: no bracketed name
    expect(() => scalar("'a' COLLATE [x]")).toThrow('Expected a collation name but found "x"');
    // oracle: COLLATE: a name starting with #
    expect(scalar("'a' COLLATE #x")).toMatchObject({ collation: "#x" });
  });

  it("parse 500 levels of each nesting form", () => {
    const deep = (open: string, inner: string, close: string) => `${open.repeat(500)}${inner}${close.repeat(500)}`;
    expect(() => g.expression.parse(deep("(", "1", ")"))).not.toThrow();
    // Spaced: `--` would start a comment.
    expect(() => g.expression.parse(deep("- ", "1", ""))).not.toThrow();
    expect(() => g.expression.parse(deep("~", "1", ""))).not.toThrow();
    expect(() => g.expression.parse(deep("ABS(", "1", ")"))).not.toThrow();
    expect(() => g.condition.parse(deep("NOT ", "1 = 1", ""))).not.toThrow();
    expect(() => g.condition.parse(deep("(", "1 = 1", ")"))).not.toThrow();
    expect(() => g.condition.parse(`${"(".repeat(500)}1${")".repeat(500)} = 1`)).not.toThrow();
  });
});

describe("conditions and values", () => {
  it("refuse a condition where a value belongs, at the operator", () => {
    // oracle: conditions: a comparison isn't a value
    expect(() => g.statements.parse("SELECT 1 = 1")).toThrow(
      "a condition can't be a value here (SQL Server has no boolean values) (1:9)",
    );
    // oracle: conditions: a parenthesised comparison isn't a value
    expect(() => g.statements.parse("SELECT (1 = 1)")).toThrow(
      "a condition can't be a value here (SQL Server has no boolean values) (1:8)",
    );
    // oracle: conditions: NOT isn't a value
    expect(() => g.statements.parse("SELECT NOT 1")).toThrow('Expected an expression but found "not" (1:7)');
    // oracle: conditions: IN isn't a value
    expect(() => g.statements.parse("SELECT 1 IN (1)")).toThrow("a condition can't be a value here");
    expect(() => scalar("(1 = 1) + 1")).toThrow(
      "a condition can't be a value here (SQL Server has no boolean values) (1:8)",
    );
  });

  it("refuse a value where a condition belongs (4145 on the servers, made here)", () => {
    // oracle: conditions: check: 4145, a value where a condition belongs (made by the parser)
    expect(() => cond("1")).toThrow("a value isn't a condition here (SQL Server has no boolean values) (1:0)");
    // oracle: conditions: check: 4145, IIF's test is a condition (made by the parser)
    expect(() => scalar("IIF(1, 1, 0)")).toThrow("a value isn't a condition here");
    // oracle: conditions: check: 4145, a searched CASE's WHEN is a condition (made by the parser)
    expect(() => scalar("CASE WHEN 1 THEN 1 END")).toThrow("a value isn't a condition here");
    expect(() => cond("1 AND 1 = 1")).toThrow(
      "a value isn't a condition here (SQL Server has no boolean values) (1:0)",
    );
  });

  it("don't chain comparisons or predicates, parenthesised or not", () => {
    const message = "comparisons and predicates don't chain (parenthesise one and compare its value)";
    // oracle: conditions: comparisons don't chain
    expect(() => cond("1 < 2 = 1")).toThrow(`${message} (1:6)`);
    // oracle: conditions: a parenthesised comparison isn't a comparison operand
    expect(() => cond("(1 < 2) = 1")).toThrow(`${message} (1:8)`);
    // oracle: conditions: IS NULL doesn't chain
    expect(() => cond("1 IS NULL IS NULL")).toThrow(message);
    // oracle: conditions: BETWEEN doesn't chain
    expect(() => cond("1 BETWEEN 0 AND 2 BETWEEN 0 AND 1")).toThrow(message);
    // oracle: conditions: NOT isn't a comparison operand
    expect(() => cond("1 = NOT 1")).toThrow('Expected an expression but found "not" (1:4)');
  });

  it("read a parenthesised group as whichever it holds", () => {
    // oracle: conditions: a parenthesised value is a comparison operand
    expect(cond("((1)) = 1")).toEqual(bin("=", n("1"), n("1")));
    // oracle: conditions: a condition in parentheses
    expect(cond("((1 = 1))")).toEqual(bin("=", n("1"), n("1")));
    // oracle: conditions: parenthesised conditions and values together
    expect(cond("(1 = 1) AND ((2) + 1 = 3)")).toMatchObject({ op: "and", right: { op: "=", left: { op: "+" } } });
  });

  it("read NOT above the predicates and AND above OR", () => {
    // oracle: ladder: AND binds tighter than OR
    expect(cond("a = 1 OR b = 2 AND c = 3")).toMatchObject({ op: "or", right: { op: "and" } });
    // oracle: ladder: NOT binds tighter than AND
    expect(cond("NOT a = 1 AND b = 2")).toMatchObject({ op: "and", left: { op: "not", operand: { op: "=" } } });
    // oracle: ladder: NOT binds looser than BETWEEN
    expect(cond("NOT 1 BETWEEN 2 AND 3")).toMatchObject({ kind: "unary", op: "not", operand: { kind: "between" } });
    // oracle: ladder: BETWEEN's AND is its own
    expect(cond("2 BETWEEN 1 AND 3 AND 1 = 0")).toMatchObject({ op: "and", left: { kind: "between" } });
  });

  it("read each predicate, with NOT where the syntax has it", () => {
    // oracle: predicates: NOT BETWEEN
    expect(cond("a NOT BETWEEN 1 AND 2")).toEqual({
      kind: "between",
      operand: name("a"),
      low: n("1"),
      high: n("2"),
      not: true,
    });
    // oracle: predicates: NOT IN
    expect(cond("a NOT IN (1, 2)")).toEqual({ kind: "in", operand: name("a"), list: [n("1"), n("2")], not: true });
    // oracle: predicates: NOT LIKE with ESCAPE
    expect(cond("a NOT LIKE 'b' ESCAPE '!'")).toMatchObject({ kind: "like", not: true, escape: { value: "!" } });
    // oracle: predicates: IS NOT NULL
    expect(cond("a IS NOT NULL")).toEqual({ kind: "isNull", operand: name("a"), not: true });
    // oracle: predicates: IS NOT DISTINCT FROM (2022)
    expect(cond("a IS NOT DISTINCT FROM 2")).toEqual({
      kind: "distinctFrom",
      left: name("a"),
      right: n("2"),
      not: true,
    });
    // oracle: conditions: IN needs a value
    expect(() => cond("a IN ()")).toThrow('Expected an expression but found ")"');
  });

  it("join a comparison written in two pieces, blanks or comments between", () => {
    // oracle: operators: `! =` with a blank between is a comparison
    expect(cond("1 ! = 2")).toEqual(bin("!=", n("1"), n("2")));
    // oracle: operators: `> =` with a blank between
    expect(cond("1 > = 2")).toEqual(bin(">=", n("1"), n("2")));
    // oracle: operators: `< >` with a blank between
    expect(cond("1 < > 2")).toEqual(bin("<>", n("1"), n("2")));
    // oracle: operators: a comment between `!` and `<`
    expect(cond("1 !/**/< 2")).toEqual(bin("!<", n("1"), n("2")));
    // oracle: operators: a line break between `>` and `=`
    const joined = g.condition.parse("1 >\n= 2");
    expect(joined).toMatchObject({ op: ">=", span: { start: { row: 1, col: 0 }, end: { row: 2, col: 3 } } });
    // oracle: operators: `< <` is no operator
    expect(() => cond("1 < < 2")).toThrow('Expected an expression but found "<"');
    // oracle: operators: only one pair joins
    expect(() => cond("1 <>= 2")).toThrow('Expected an expression but found "="');
    // oracle: operators: a lone `!` is no operator
    expect(() => cond("1 ! 2")).toThrow('Expected "=", "<" or ">" after "!" (1:2)');
    // oracle: operators: a lone `!` is no value operator
    expect(() => scalar("1 ! 2")).toThrow("a condition can't be a value here");
    // `!=` is kept apart from `<>`, as written.
    expect(cond("1 != 2")).toEqual(bin("!=", n("1"), n("2")));
  });

  it("classify every node it builds", () => {
    expect(isCondition(g.condition.parse("a = 1 OR NOT b IN (1)"))).toBe(true);
    expect(isCondition(g.expression.parse("CASE WHEN a = 1 THEN 1 END"))).toBe(false);
  });
});

describe("names and literals", () => {
  it("read dotted names with empty parts, and keep their case", () => {
    // oracle: names: an empty part
    expect(scalar("a..b")).toEqual(name("a", "", "b"));
    // oracle: names: two leading dots
    expect(scalar("..a")).toEqual(name("", "", "a"));
    // oracle: names: seven parts
    expect(scalar("a.b.c.d.e.f.g")).toEqual(name("a", "b", "c", "d", "e", "f", "g"));
    expect(scalar("Abc.[D e]")).toEqual(name("Abc", "D e"));
    // oracle: names: a reserved word after a dot
    expect(() => scalar("t.from")).toThrow('Expected a name but found "from"');
    // oracle: names: a bracketed reserved word after a dot
    expect(scalar("t.[from]")).toEqual(name("t", "from"));
  });

  it('read `"…"` as a name under QUOTED_IDENTIFIER ON and a string under OFF', () => {
    expect(scalar('"a b"')).toEqual(name("a b"));
    expect(stripSpans(off.expression.parse('"a b"'))).toEqual({ kind: "string", value: "a b" });
  });

  it("read literals with their spelling", () => {
    expect(scalar("$-5")).toEqual({ kind: "money", raw: "$-5" });
    expect(scalar("0x1F")).toEqual({ kind: "hex", value: "1F" });
    expect(scalar("N'x'")).toEqual({ kind: "string", value: "x", national: true });
    expect(scalar("1.5E-3")).toEqual(n("1.5E-3"));
    expect(scalar("NULL")).toEqual({ kind: "null" });
    expect(scalar("@v")).toEqual({ kind: "variable", name: "@v" });
    expect(scalar("@@ROWCOUNT")).toEqual({ kind: "globalVariable", name: "@@ROWCOUNT" });
  });

  it("read $ words and $PARTITION", () => {
    // oracle: dollar: a qualified $IDENTITY
    expect(scalar("a.b.$IDENTITY")).toEqual({ kind: "dollar", name: "$IDENTITY", qualifier: ["a", "b"] });
    // oracle: dollar: $PARTITION after a database name
    expect(scalar("[db].$PARTITION.pf(1)")).toEqual({
      kind: "partition",
      database: "db",
      function: "pf",
      args: [n("1")],
    });
    // oracle: dollar: check: 126, an unknown $ word (made by the parser)
    expect(() => scalar("$foo")).toThrow("Unknown $ word $foo (1:0)");
    // oracle: dollar: $PARTITION takes one qualifier
    expect(() => scalar("a.b.$PARTITION.pf(1)")).toThrow("$PARTITION takes at most a database name before it");
  });
});

describe("calls and special forms", () => {
  it("read calls by a bare or qualified name, never a quoted one-part name", () => {
    expect(scalar("dbo.f(1, 2)")).toEqual({ kind: "call", name: ["dbo", "f"], args: [n("1"), n("2")] });
    // oracle: names: a quoted two-part name is a call
    expect(scalar("[dbo].[f](1)")).toEqual({ kind: "call", name: ["dbo", "f"], args: [n("1")] });
    // oracle: names: a quoted one-part name is never a call
    expect(() => scalar("[f](1)")).toThrow(
      "A quoted one-part name can't be called (only a bare one or a qualified one) (1:3)",
    );
    // oracle: names: a called name has no empty parts
    expect(() => scalar("a..f(1)")).toThrow("A called name has no empty parts");
    // oracle: calls: LEFT and RIGHT, reserved words, are calls
    expect(scalar("LEFT('ab', 1)")).toMatchObject({ kind: "call", name: ["LEFT"] });
    // oracle: calls: COALESCE takes at least two arguments
    expect(() => scalar("COALESCE(1)")).toThrow("COALESCE takes at least 2 arguments (1:0)");
    // oracle: calls: NULLIF takes two arguments
    expect(() => scalar("NULLIF(1, 2, 3)")).toThrow("NULLIF takes 2 arguments (1:0)");
  });

  it("read * only in COUNT, COUNT_BIG, CHECKSUM and BINARY_CHECKSUM, and DISTINCT or ALL in any call", () => {
    // oracle: calls: the four that take *
    expect(scalar("count_big(*)")).toEqual({ kind: "call", name: ["count_big"], args: [], star: true });
    // oracle: calls: * only in COUNT and its kin
    expect(() => scalar("ABS(*)")).toThrow('Expected an expression but found "*"');
    // oracle: calls: no DISTINCT *
    expect(() => scalar("COUNT(DISTINCT *)")).toThrow('Expected an expression but found "*"');
    // oracle: calls: DISTINCT in a qualified call
    expect(scalar("dbo.f(DISTINCT 1)")).toMatchObject({ quantifier: "distinct" });
  });

  it("read the niladic words bare, and refuse parentheses after them", () => {
    // oracle: calls: the user niladic words
    expect(scalar("USER")).toEqual({ kind: "niladic", name: "USER" });
    // oracle: calls: CURRENT_TIMESTAMP takes no parentheses
    expect(() => scalar("CURRENT_TIMESTAMP()")).toThrow("CURRENT_TIMESTAMP takes no parentheses (1:17)");
    // oracle: calls: CURRENT_DATE is reserved and no function
    expect(() => scalar("CURRENT_DATE")).toThrow('Expected an expression but found "current_date"');
  });

  it("read CAST, CONVERT and PARSE with their types", () => {
    // oracle: types: national character varying
    expect(scalar("CAST(1 AS national character varying(10))")).toMatchObject({
      kind: "cast",
      type: { name: ["national character varying"], words: true, args: ["10"] },
    });
    // oracle: types: MAX in upper case
    expect(scalar("CAST(1 AS varchar(MAX))")).toMatchObject({ type: { args: ["max"] } });
    // oracle: types: xml with CONTENT
    expect(scalar("CAST(1 AS xml(CONTENT dbo.sc))")).toMatchObject({
      type: { xml: { form: "content", schema: ["dbo", "sc"] } },
    });
    // oracle: types: CONTENT needs a schema collection
    expect(() => scalar("CAST(1 AS xml(content))")).toThrow('Expected an xml schema collection name but found ")"');
    // oracle: types: a bracketed xml takes a schema collection
    expect(scalar("CAST(1 AS [xml](x))")).toMatchObject({ type: { name: ["xml"], xml: { schema: ["x"] } } });
    // oracle: types: xml with a number is a length, not a schema collection
    expect(scalar("CAST(1 AS xml(1))")).toMatchObject({ type: { name: ["xml"], args: ["1"] } });
    // oracle: types: xml(max) is a length
    expect(scalar("CAST(1 AS xml(max))")).toMatchObject({ type: { name: ["xml"], args: ["max"] } });
    // oracle: types: a double-quoted char takes no MAX (ON)
    expect(() => scalar('CAST(1 AS "char"(max))')).toThrow("CHAR takes no MAX length");
    // oracle: types: a bracketed char takes no MAX either
    expect(() => scalar("CAST(1 AS [char](max))")).toThrow("CHAR takes no MAX length");
    expect(scalar("CAST(1 AS [varchar](max))")).toMatchObject({ type: { name: ["varchar"], args: ["max"] } });
    // oracle: types: char takes no MAX
    expect(() => scalar("CAST(1 AS char(max))")).toThrow("CHAR takes no MAX length");
    // oracle: types: check: 117, a type of three parts (made by the parser)
    expect(() => scalar("CAST(1 AS a.b.c)")).toThrow("A type name has at most 2 parts (1:10)");
    // oracle: types: a whole number only
    expect(() => scalar("CAST(1 AS varchar(1.5))")).toThrow('Expected a whole number but found "1.5"');
    // oracle: types: double alone is no type
    expect(() => scalar("CAST(1 AS double)")).toThrow('Expected a type name but found "double"');
    // oracle: types: CONVERT with a style
    expect(scalar("CONVERT(varchar(8), d, 112)")).toMatchObject({ kind: "convert", style: n("112") });
    // oracle: types: TRY_PARSE with an N string culture
    expect(scalar("TRY_PARSE('x' AS int USING N'en-US')")).toMatchObject({ kind: "parse", try: true });
  });

  it("read CASE, IIF, NEXT VALUE FOR and TRIM", () => {
    // oracle: CASE: simple
    expect(scalar("CASE 1 WHEN 1 THEN 'a' ELSE 'c' END")).toMatchObject({ operand: n("1"), whens: [{ when: n("1") }] });
    // oracle: CASE: needs a WHEN
    expect(() => scalar("CASE END")).toThrow('Expected WHEN but found "end"');
    // oracle: IIF: a condition and two values
    expect(scalar("IIF(a = 1, 'x', 'y')")).toMatchObject({ kind: "iif", condition: { op: "=" } });
    // oracle: NEXT VALUE FOR: three parts, then an operator
    expect(scalar("NEXT VALUE FOR db.dbo.s + 1")).toEqual(
      bin("+", { kind: "nextValue", sequence: ["db", "dbo", "s"] }, n("1")),
    );
    // oracle: NEXT VALUE FOR: check: 117, four parts (made by the parser)
    expect(() => scalar("NEXT VALUE FOR a.b.c.d")).toThrow("A sequence name has at most 3 parts");
    // oracle: TRIM: LEADING (2022)
    expect(scalar("TRIM(LEADING 'x' FROM a)")).toMatchObject({ kind: "trim", side: "leading", chars: { value: "x" } });
    // oracle: TRIM: BOTH before FROM is a column (2019)
    expect(scalar("TRIM(BOTH FROM a)")).toEqual({ kind: "trim", chars: name("BOTH"), from: name("a") });
    // oracle: TRIM: a side word before a sign is the side (2022's reading)
    expect(scalar("TRIM(LEADING -1 FROM a)")).toEqual({
      kind: "trim",
      side: "leading",
      chars: neg(n("1")),
      from: name("a"),
    });
    // oracle: TRIM: a side word before ~ is the side (2022)
    expect(scalar("TRIM(BOTH ~1 FROM a)")).toMatchObject({ side: "both", chars: { op: "~" } });
    // oracle: TRIM: a side word then a value with no FROM is a column (2019)
    expect(scalar("TRIM(LEADING -1)")).toEqual({ kind: "trim", from: bin("-", name("LEADING"), n("1")) });
    // oracle: TRIM: check: 195, a side word before a parenthesis with no FROM is a call (2019)
    expect(scalar("TRIM(LEADING(1))")).toEqual({
      kind: "trim",
      from: { kind: "call", name: ["LEADING"], args: [n("1")] },
    });
    // oracle: TRIM: check: 195 on 2019, a side word before a parenthesis then FROM is the side (2022)
    expect(scalar("TRIM(LEADING ('x') FROM a)")).toMatchObject({ side: "leading", chars: { value: "x" } });
    // oracle: TRIM: check: 195, a side word before an empty parenthesis then FROM is a call (2019)
    expect(scalar("TRIM(LEADING() FROM 'a')")).toMatchObject({ chars: { kind: "call", name: ["LEADING"], args: [] } });
    // oracle: TRIM: check: 195, a side word before two arguments then FROM is a call (2019)
    expect(scalar("TRIM(LEADING(1, 2) FROM 'a')")).toMatchObject({ chars: { kind: "call", args: [n("1"), n("2")] } });
    // Nested TRIMs whose side word could still be a column don't parse their text twice per level.
    for (const make of [
      (k: number) => `${"TRIM(LEADING (".repeat(k)}1${"))".repeat(k)}`,
      (k: number) => `${"TRIM(LEADING -".repeat(k)}1${")".repeat(k)}`,
      (k: number) => `${"TRIM(LEADING -".repeat(k)}1${" FROM a)".repeat(k)}`,
    ]) {
      const started = performance.now();
      g.expression.parse(make(60));
      expect(performance.now() - started, make(2)).toBeLessThan(500);
    }
    // A malformed side form reports where it breaks, not at the characters.
    expect(() => scalar("TRIM(LEADING 'x' FROM)")).toThrow('Expected an expression but found ")" (1:21)');
    expect(() => scalar("TRIM(LEADING 'x' FORM a)")).toThrow('Expected FROM but found "form" (1:17)');
    expect(() => scalar("TRIM(LEADING 'x' FROM a")).toThrow('Expected ")" but found end of input (1:23)');
    // oracle: TRIM: a side word then a dotted name with no FROM is a column (2019)
    expect(scalar("TRIM(leading.x)")).toEqual({ kind: "trim", from: name("leading", "x") });
    // oracle: TRIM: a side word, a dot and FROM is the side with a dotted name (2022)
    expect(scalar("TRIM(leading.x FROM 'a')")).toMatchObject({ side: "leading", chars: name("", "x") });
    // oracle: TRIM: check: 1004 on 2022, a side word before a qualified $ pseudocolumn is its qualifier (2019)
    expect(scalar("TRIM(leading.$IDENTITY FROM 'a')")).toMatchObject({
      chars: { kind: "dollar", qualifier: ["leading"] },
    });
    // oracle: TRIM: FROM needs characters before it
    expect(() => scalar("TRIM(FROM 'a')")).toThrow('Expected an expression but found "from"');
  });

  it("read subqueries (T5a), each a scalar or a condition by kind", () => {
    const one = { kind: "select", items: [{ kind: "expr", expr: { kind: "number", raw: "1" } }] };
    expect(scalar("(SELECT 1)")).toEqual({ kind: "subquery", query: one });
    expect(cond("EXISTS (SELECT 1)")).toEqual({ kind: "exists", query: one });
    expect(cond("a IN (SELECT 1)")).toEqual({ kind: "inSubquery", operand: name("a"), query: one });
    expect(cond("a NOT IN (SELECT 1)")).toMatchObject({ kind: "inSubquery", not: true });
    expect(cond("a = ANY (SELECT 1)")).toEqual({
      kind: "quantified",
      op: "=",
      quantifier: "any",
      left: name("a"),
      query: one,
    });
    // EXISTS is a condition: a scalar position refuses it.
    expect(() => scalar("EXISTS (SELECT 1)")).toThrow("a condition can't be a value here");
    // oracle: subquery: ANY takes a query, never a list
    expect(() => cond("a = ANY (1, 2)")).toThrow("Expected a query");
  });
});

const call = (fn: string, args: unknown[], more: object = {}) => ({ kind: "call", name: [fn], args, ...more });
const order = (expr: unknown, direction?: string) => ({ expr, ...(direction !== undefined && { direction }) });

describe("windows", () => {
  it("read OVER with its clauses and frames", () => {
    // oracle: windows: OVER with ORDER BY
    expect(scalar("ROW_NUMBER() OVER (ORDER BY a)")).toEqual(
      call("ROW_NUMBER", [], { over: { kind: "window", orderBy: [order(name("a"))] } }),
    );
    // oracle: windows: an empty OVER
    expect(scalar("SUM(a) OVER ()")).toEqual(call("SUM", [name("a")], { over: { kind: "window" } }));
    // oracle: windows: every clause
    expect(scalar("SUM(a) OVER (PARTITION BY a, b ORDER BY c DESC ROWS UNBOUNDED PRECEDING)")).toMatchObject({
      over: {
        partitionBy: [name("a"), name("b")],
        orderBy: [order(name("c"), "desc")],
        frame: { unit: "rows", start: { bound: "unbounded", direction: "preceding" } },
      },
    });
    // oracle: windows: ROWS BETWEEN
    expect(scalar("SUM(a) OVER (ORDER BY a ROWS BETWEEN 1 PRECEDING AND CURRENT ROW)")).toMatchObject({
      over: {
        frame: {
          unit: "rows",
          start: { bound: "offset", direction: "preceding", offset: "1" },
          end: { bound: "current" },
        },
      },
    });
    // oracle: windows: lower case
    expect(scalar("SUM(a) over (order by a rows unbounded preceding)")).toMatchObject({ over: { frame: {} } });
    // oracle: windows: a windowed call is a primary
    expect(scalar("SUM(a) OVER () * 2")).toMatchObject({ kind: "binary", op: "*", left: { over: {} } });
    // oracle: windows: NEXT VALUE FOR takes OVER
    expect(scalar("NEXT VALUE FOR s OVER (ORDER BY a)")).toMatchObject({
      kind: "nextValue",
      over: { orderBy: [order(name("a"))] },
    });
    // oracle: windows: a qualified call's window takes PARTITION BY
    expect(scalar("dbo.SUM(a) OVER (PARTITION BY a)")).toMatchObject({ name: ["dbo", "SUM"], over: {} });
  });

  it("read named windows, and clause words as names where no clause follows", () => {
    // oracle: windows: a named window (2022)
    expect(scalar("SUM(a) OVER w")).toMatchObject({ over: { kind: "window", name: "w" } });
    // oracle: windows: a bracketed reserved window name (2022)
    expect(scalar("SUM(a) OVER [select]")).toMatchObject({ over: { name: "select" } });
    // oracle: windows: partition names a window before ORDER BY (2022)
    expect(scalar("SUM(a) OVER (partition ORDER BY c)")).toMatchObject({ over: { name: "partition", orderBy: [{}] } });
    // oracle: windows: rows names a window before ORDER BY (2022)
    expect(scalar("SUM(a) OVER (rows ORDER BY c)")).toMatchObject({ over: { name: "rows" } });
    // oracle: windows: a named window takes a frame (2022)
    expect(scalar("SUM(a) OVER (w ROWS UNBOUNDED PRECEDING)")).toMatchObject({ over: { name: "w", frame: {} } });
    // oracle: windows: member access after a named window (2022)
    expect(scalar("SUM(a) OVER w.x")).toMatchObject({ kind: "member", object: { over: { name: "w" } }, name: "x" });
  });

  it("refuse what the servers refuse", () => {
    // oracle: windows: a name in parentheses needs a clause
    expect(() => scalar("SUM(a) OVER (w)")).toThrow('Expected PARTITION BY, ORDER BY, ROWS or RANGE but found ")"');
    // oracle: windows: check: 10756, a frame with no ORDER BY
    expect(() => scalar("SUM(a) OVER (PARTITION BY a ROWS UNBOUNDED PRECEDING)")).toThrow(
      "A window frame needs ORDER BY (1:28)",
    );
    // oracle: windows: a frame first needs ORDER BY
    expect(() => scalar("SUM(a) OVER (ROWS UNBOUNDED PRECEDING)")).toThrow("A window frame needs ORDER BY");
    // oracle: windows: an offset past int
    expect(() => scalar("SUM(a) OVER (ORDER BY a ROWS 2147483648 PRECEDING)")).toThrow(
      'Expected UNBOUNDED, CURRENT ROW or an unsigned integer but found "2147483648"',
    );
    // oracle: windows: a decimal offset
    expect(() => scalar("SUM(a) OVER (ORDER BY a ROWS 2.0 PRECEDING)")).toThrow("an unsigned integer");
    // oracle: windows: no short UNBOUNDED FOLLOWING
    expect(() => scalar("SUM(a) OVER (ORDER BY a ROWS UNBOUNDED FOLLOWING)")).toThrow(
      "A frame can't start UNBOUNDED FOLLOWING",
    );
    // oracle: windows: no frame ends UNBOUNDED PRECEDING
    expect(() => scalar("SUM(a) OVER (ORDER BY a ROWS BETWEEN CURRENT ROW AND UNBOUNDED PRECEDING)")).toThrow(
      "A frame can't end UNBOUNDED PRECEDING",
    );
    // oracle: windows: a qualified call's window takes no ORDER BY
    expect(() => scalar("dbo.SUM(a) OVER (ORDER BY a)")).toThrow("A qualified call's window takes no ORDER BY");
    // oracle: windows: a qualified call's window takes no frame
    expect(() => scalar("dbo.f(a) OVER (w ROWS UNBOUNDED PRECEDING)")).toThrow(
      "A qualified call's window takes no frame",
    );
    // oracle: windows: a reserved call takes no OVER
    expect(() => scalar("LEFT('a', 1) OVER ()")).toThrow('Expected the end of the expression but found "over"');
    // oracle: windows: check: 4113, TRIM is no window function
    expect(() => scalar("TRIM(s) OVER ()")).toThrow('Expected the end of the expression but found "over"');
    // oracle: windows: a condition is no ORDER BY item
    expect(() => scalar("SUM(a) OVER (ORDER BY a = 1)")).toThrow("a condition can't be a value here");
  });
});

describe("WITHIN GROUP and IGNORE / RESPECT NULLS", () => {
  it("read them after a one-part call", () => {
    // oracle: within group: STRING_AGG
    expect(scalar("STRING_AGG(s, ',') WITHIN GROUP (ORDER BY s DESC)")).toEqual(
      call("STRING_AGG", [name("s"), { kind: "string", value: "," }], { withinGroup: [order(name("s"), "desc")] }),
    );
    // oracle: within group: then OVER
    expect(scalar("PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY a) OVER (PARTITION BY b)")).toMatchObject({
      withinGroup: [{}],
      over: { partitionBy: [name("b")] },
    });
    // oracle: nulls: check: 10753 on 2019, IGNORE NULLS (2022)
    expect(scalar("FIRST_VALUE(a) IGNORE NULLS OVER (ORDER BY b)")).toMatchObject({ nulls: "ignore", over: {} });
    // oracle: nulls: check: 10753 on 2019, RESPECT NULLS, lower case (2022)
    expect(scalar("LAST_VALUE(a) respect nulls over (order by b)")).toMatchObject({ nulls: "respect" });
  });

  it("leave within, ignore and respect to the alias reader where their clause doesn't follow", () => {
    // oracle: within group: within is an alias
    expect(stmts("SELECT COUNT(*) within")).toMatchObject([{ items: [{ alias: "within" }] }]);
    // oracle: within group: ignore, respect and nulls are aliases
    expect(stmts("SELECT 1 ignore, 2 respect, 3 nulls")).toMatchObject([
      { items: [{ alias: "ignore" }, { alias: "respect" }, { alias: "nulls" }] },
    ]);
  });

  it("refuse what the servers refuse", () => {
    // oracle: nulls: check: 10753 on 2019, IGNORE NULLS needs OVER (156 on 2022)
    expect(() => scalar("FIRST_VALUE(a) IGNORE NULLS")).toThrow("Expected OVER but found end of input (1:27)");
    // oracle: within group: not after a qualified call
    expect(() => scalar("dbo.f(a) WITHIN GROUP (ORDER BY a)")).toThrow('found "within"');
    // oracle: within group: not after DISTINCT
    expect(() => scalar("STRING_AGG(DISTINCT s, ',') WITHIN GROUP (ORDER BY s)")).toThrow('found "within"');
    // oracle: within group: no frame
    expect(() => scalar("STRING_AGG(s, ',') WITHIN GROUP (ORDER BY s ROWS UNBOUNDED PRECEDING)")).toThrow(
      'Expected ")" but found "rows"',
    );
  });
});

describe("JSON_OBJECT and JSON_ARRAY", () => {
  const str = (value: string) => ({ kind: "string", value });
  it("read pairs, items and ON NULL", () => {
    // oracle: json: an object
    expect(scalar("JSON_OBJECT('a': 1, 'b': s)")).toEqual({
      kind: "jsonObject",
      pairs: [
        { key: str("a"), value: n("1") },
        { key: str("b"), value: name("s") },
      ],
    });
    // oracle: json: ABSENT ON NULL
    expect(scalar("JSON_OBJECT('a': NULL ABSENT ON NULL)")).toMatchObject({ onNull: "absent" });
    // oracle: json: NULL ON NULL
    expect(scalar("JSON_ARRAY(1, NULL NULL ON NULL)")).toEqual({
      kind: "jsonArray",
      items: [n("1"), { kind: "null" }],
      onNull: "null",
    });
    // oracle: json: an empty object with its clause
    expect(scalar("JSON_OBJECT(NULL ON NULL)")).toEqual({ kind: "jsonObject", pairs: [], onNull: "null" });
    // oracle: json: NULL as key
    expect(scalar("JSON_OBJECT(null: 1)")).toMatchObject({ pairs: [{ key: { kind: "null" } }] });
    // A one-word key touching its colon is a label token, read as the expression reader reads the word.
    expect(scalar("JSON_OBJECT(null: 1, absent: 2)")).toEqual(scalar("JSON_OBJECT(null : 1, absent : 2)"));
    expect(scalar("JSON_OBJECT(current_user:1)")).toEqual(scalar("JSON_OBJECT(current_user :1)"));
    // oracle: json: one bare word touching its colon
    expect(scalar("JSON_OBJECT(a:1)")).toMatchObject({ pairs: [{ key: name("a") }] });
    // oracle: json: a dotted key spaced from its colon
    expect(scalar("JSON_OBJECT(a.b :1)")).toMatchObject({ pairs: [{ key: name("a", "b") }] });
    // oracle: json: a key ending in a bracketed part touching its colon
    expect(scalar("JSON_OBJECT(a.[b]:1)")).toMatchObject({ pairs: [{ key: name("a", "b") }] });
    // oracle: json: a qualified JSON_ARRAY is an ordinary call
    expect(scalar("dbo.JSON_ARRAY(1)")).toMatchObject({ kind: "call", name: ["dbo", "JSON_ARRAY"] });
    // oracle: json: a double-quoted string key (OFF, 2022)
    expect(stripSpans(off.expression.parse('JSON_OBJECT("a": 1)'))).toMatchObject({ pairs: [{ key: str("a") }] });
  });

  it("refuse a key whose last bare word touches its colon (a label), and what the servers refuse", () => {
    // A bare word touching its `:` lexes as a label (T9), which stands only as a whole key.
    // oracle: json: a dotted key touching its colon (a label)
    expect(() => scalar("JSON_OBJECT(a.b:1)")).toThrow('Expected a name but found "b:"');
    // oracle: json: a static key touching its colon
    expect(() => scalar("JSON_OBJECT(x::y:1)")).toThrow('Expected a member name but found "y:"');
    // oracle: json: a collation touching its colon
    expect(() => scalar("JSON_OBJECT(s COLLATE Latin1_General_CI_AS:1)")).toThrow(
      'Expected a collation name but found "latin1_general_ci_as:"',
    );
    // oracle: json: an expression ending in a bare name touching its colon
    expect(() => scalar("JSON_OBJECT(1 + a:1)")).toThrow('Expected an expression but found "a:"');
    // A reserved word as a one-word key: a label, which no key takes.
    expect(() => scalar("JSON_OBJECT(select: 1)")).toThrow('Expected an expression but found "select:"');
    // oracle: json: check: 195 on 2019, where JSON_OBJECT is no function; a comma is no colon
    expect(() => scalar("JSON_OBJECT('a', 1)")).toThrow('Expected ":" but found ","');
    // oracle: json: no comma before the clause
    expect(() => scalar("JSON_OBJECT('a': 1, NULL ON NULL)")).toThrow('Expected ":" but found "on"');
    // oracle: json: check: 195, DISTINCT makes JSON_ARRAY an unknown function
    expect(() => scalar("JSON_ARRAY(DISTINCT 1)")).toThrow('Expected an expression but found "distinct"');
    // oracle: json: a condition is no value
    expect(() => scalar("JSON_OBJECT('a': 1 = 1)")).toThrow("a condition can't be a value here");
  });
});

describe("ODBC escapes", () => {
  it("read calls and literals", () => {
    // oracle: odbc: a function
    expect(scalar("{fn UCASE('a')}")).toEqual({
      kind: "odbcCall",
      name: "UCASE",
      args: [{ kind: "string", value: "a" }],
    });
    // oracle: odbc: CONVERT to an ODBC type
    expect(scalar("{fn CONVERT(1, SQL_VARCHAR)}")).toEqual({
      kind: "odbcCall",
      name: "CONVERT",
      args: [n("1")],
      type: "SQL_VARCHAR",
    });
    // oracle: odbc: EXTRACT with an abbreviation
    expect(scalar("{fn EXTRACT(yy FROM d)}")).toEqual({
      kind: "odbcCall",
      name: "EXTRACT",
      args: [name("d")],
      unit: "yy",
    });
    // oracle: odbc: CURRENT_TIMESTAMP with no parentheses
    expect(scalar("{fn CURRENT_TIMESTAMP}")).toEqual({ kind: "odbcCall", name: "CURRENT_TIMESTAMP" });
    // oracle: odbc: nested
    expect(scalar("{fn UCASE({fn LCASE('A')})}")).toMatchObject({ args: [{ kind: "odbcCall", name: "LCASE" }] });
    // oracle: odbc: a date in capitals, an N string
    expect(scalar("{D N'2020-01-02'}")).toEqual({
      kind: "odbcLiteral",
      type: "d",
      value: "2020-01-02",
      national: true,
    });
    // oracle: odbc: a literal as an operand
    expect(scalar("{ d '2020-01-02' } + 1")).toMatchObject({ kind: "binary", left: { kind: "odbcLiteral" } });
    // oracle: odbc: a double-quoted string (OFF)
    expect(stripSpans(off.expression.parse('{d "2020-01-02"}'))).toMatchObject({ value: "2020-01-02" });
  });

  it("refuse what the servers refuse", () => {
    // oracle: odbc: check: 155, an unknown escape (refused)
    expect(() => scalar("{x '1'}")).toThrow("Unknown ODBC escape x (1:1)");
    // oracle: odbc: {oj} belongs to FROM
    expect(() => scalar("{oj 1}")).toThrow("Unknown ODBC escape oj");
    // oracle: odbc: check: 189, CURRENT_TIMESTAMP takes at most one argument
    expect(() => scalar("{fn CURRENT_TIMESTAMP(1, 2)}")).toThrow("{fn CURRENT_TIMESTAMP} takes at most 1 argument");
    // oracle: odbc: TRUNCATE takes two arguments
    expect(() => scalar("{fn TRUNCATE(1)}")).toThrow("{fn TRUNCATE} takes 2 arguments");
    // oracle: odbc: CURRENT_DATE needs parentheses
    expect(() => scalar("{fn CURRENT_DATE}")).toThrow('Expected "(" but found "}"');
    // oracle: odbc: CAST is no ODBC function
    expect(() => scalar("{fn CAST(1 AS int)}")).toThrow('Expected ")" but found "as"');
    // oracle: odbc: COALESCE is no ODBC function
    expect(() => scalar("{fn COALESCE(1, 2)}")).toThrow('Expected a function name but found "coalesce"');
    // oracle: odbc: one call between the braces
    expect(() => scalar("{fn UCASE('a') + 'b'}")).toThrow('Expected "}" but found "+"');
    // oracle: odbc: EXTRACT takes six units
    expect(() => scalar("{fn EXTRACT(WEEK FROM d)}")).toThrow("Expected YEAR, MONTH, DAY, HOUR, MINUTE or SECOND");
    // oracle: odbc: a literal takes a string
    expect(() => scalar("{d 1}")).toThrow('Expected a string but found "1"');
  });
});

describe("CONTAINS and FREETEXT", () => {
  it("read their columns, search and language", () => {
    const x = { kind: "string", value: "x" };
    // oracle: fulltext: CONTAINS
    expect(cond("CONTAINS(a, 'x')")).toEqual({
      kind: "fulltext",
      predicate: "contains",
      columns: { list: [name("a")] },
      search: x,
    });
    // oracle: fulltext: one column in parentheses
    expect(cond("CONTAINS((a), 'x')")).toEqual(cond("CONTAINS(a, 'x')"));
    // oracle: fulltext: a column list
    expect(cond("CONTAINS((a, b.c), 'x')")).toMatchObject({ columns: { list: [name("a"), name("b", "c")] } });
    // oracle: fulltext: every column, a language number
    expect(cond("CONTAINS(*, 'x', LANGUAGE 1033)")).toMatchObject({ columns: { star: [] }, language: n("1033") });
    // oracle: fulltext: a qualified star in parentheses
    expect(cond("CONTAINS((t.*), 'x', LANGUAGE 0x409)")).toMatchObject({ columns: { star: ["t"] } });
    // oracle: fulltext: PROPERTY
    expect(cond("CONTAINS(PROPERTY(a, 'Title'), 'x')")).toMatchObject({
      columns: { property: { value: "Title" }, column: ["a"] },
    });
    // oracle: fulltext: PROPERTY alone is a column
    expect(cond("CONTAINS(PROPERTY, 'x')")).toMatchObject({ columns: { list: [name("PROPERTY")] } });
    // oracle: fulltext: a $ pseudocolumn
    expect(cond("CONTAINS($IDENTITY, 'x')")).toMatchObject({ columns: { list: [{ kind: "dollar" }] } });
    // oracle: fulltext: variables as search and language
    expect(cond("CONTAINS(a, @s, LANGUAGE @l)")).toMatchObject({
      search: { kind: "variable", name: "@s" },
      language: { kind: "variable" },
    });
    // oracle: fulltext: inside NOT, AND and OR
    expect(isCondition(cond("NOT CONTAINS(a, 'x') AND FREETEXT(b, 'y') OR 1 = 1"))).toBe(true);
  });

  it("are conditions, and refuse what the servers refuse", () => {
    // oracle: fulltext: a condition is no value
    expect(() => scalar("CONTAINS(a, 'x')")).toThrow("a condition can't be a value here");
    // oracle: fulltext: a condition doesn't compare
    expect(() => cond("CONTAINS(a, 'x') = 1")).toThrow("comparisons and predicates don't chain");
    // oracle: fulltext: a search starting with a string is one string
    expect(() => cond("CONTAINS(a, 'x' + 'y')")).toThrow('Expected ")" but found "+"');
    // oracle: fulltext: a variable search takes no operator
    expect(() => cond("CONTAINS(a, @s + 'x')")).toThrow('Expected ")" but found "+"');
    // oracle: fulltext: a column is no search
    expect(() => cond("CONTAINS(a, s)")).toThrow('Expected a search string or a variable but found "s"');
    // oracle: fulltext: no star in a list
    expect(() => cond("CONTAINS((a, *), 'x')")).toThrow('Expected a column name but found "*"');
    // oracle: fulltext: PROPERTY takes a name
    expect(() => cond("CONTAINS(PROPERTY(a), 'x')")).toThrow('Expected "," but found ")"');
    // oracle: fulltext: a quoted name is no search (ON)
    expect(() => cond('CONTAINS(a, "x")')).toThrow("Expected a search string or a variable");
  });
});

describe("`::` statics, members and methods", () => {
  it("read a static after a name of one or two parts", () => {
    // oracle: static: a static method, then a method
    expect(scalar("geography::Point(1, 2, 4326).STAsText()")).toEqual({
      kind: "method",
      object: { kind: "static", type: ["geography"], name: "Point", args: [n("1"), n("2"), n("4326")] },
      name: "STAsText",
      args: [],
    });
    // oracle: static: a property, blanks around
    expect(scalar("x :: y")).toEqual({ kind: "static", type: ["x"], name: "y" });
    // oracle: static: a two-part type
    expect(scalar("dbo.geography::Point(1, 2, 3)")).toMatchObject({ type: ["dbo", "geography"] });
    // oracle: static: an empty first part
    expect(scalar(".x::y")).toMatchObject({ type: ["", "x"] });
    // oracle: static: next as a type
    expect(scalar("next::x(1)")).toMatchObject({ kind: "static", type: ["next"] });
    // oracle: static: a primary
    expect(scalar("- x::y + 1")).toMatchObject({
      kind: "binary",
      left: { kind: "unary", operand: { kind: "static" } },
    });
  });

  it("read members and methods after any value that isn't a bare name", () => {
    // oracle: members: an xml method on CAST
    expect(scalar("CAST('<a>5</a>' AS xml).value('(/a)[1]', 'int')")).toMatchObject({
      kind: "method",
      object: { kind: "cast" },
      name: "value",
      args: [{}, {}],
    });
    // oracle: members: a parenthesised name
    expect(scalar("(a).x")).toEqual({ kind: "member", object: name("a"), name: "x" });
    // oracle: members: a parenthesised $ pseudocolumn
    expect(scalar("($IDENTITY).x")).toMatchObject({ kind: "member", object: { kind: "dollar" } });
    // oracle: members: parenthesised money
    expect(scalar("($1).x")).toMatchObject({ object: { kind: "money", raw: "$1" } });
    // oracle: members: check: 195, a chain after an unknown function
    expect(scalar("f(1).g(2).h")).toMatchObject({
      kind: "member",
      name: "h",
      object: { kind: "method", name: "g", object: { kind: "call" } },
    });
    // oracle: members: after $PARTITION
    expect(scalar("$PARTITION.pf(1).x")).toMatchObject({ kind: "member", object: { kind: "partition" } });
    // oracle: members: COLLATE after a member
    expect(scalar("(1).x COLLATE Latin1_General_CI_AS")).toMatchObject({
      kind: "collate",
      operand: { kind: "member" },
    });
    // oracle: members: a bracketed reserved member
    expect(scalar("(1).[select]")).toMatchObject({ name: "select" });
    // A name keeps reading its dots: `a.b(1)` stays a qualified call.
    expect(scalar("a.b(1)")).toMatchObject({ kind: "call", name: ["a", "b"] });
  });

  it("refuse what the servers refuse", () => {
    // oracle: static: check: 117, three parts before `::`
    expect(() => scalar("a.b.c::z(1)")).toThrow("A type name before `::` has at most 2 parts (1:0)");
    // oracle: static: not after a call
    expect(() => scalar("f(1)::x")).toThrow("`::` follows only a type name of one or two parts");
    // oracle: static: once
    expect(() => scalar("x::y::z")).toThrow("`::` follows only a type name of one or two parts");
    // oracle: static: a reserved word is no member
    expect(() => scalar("x::select")).toThrow('Expected a member name but found "select"');
    // oracle: members: not after a $ pseudocolumn
    expect(() => scalar("$IDENTITY.x")).toThrow('Expected the end of the expression but found "."');
    // oracle: members: a condition has no members
    expect(() => scalar("(1 = 1).x")).toThrow("a condition can't be a value here");
    // oracle: members: no star
    expect(() => scalar("(1).*")).toThrow('Expected a member name but found "*"');
    // oracle: members: no star argument
    expect(() => scalar("(1).f(*)")).toThrow('Expected an expression but found "*"');
    // oracle: members: a method takes no window
    expect(() => scalar("(1).f() OVER ()")).toThrow('Expected the end of the expression but found "over"');
  });

  it("nest deeply without overflowing", () => {
    expect(() => scalar(`(1)${".f(1)".repeat(500)}`)).not.toThrow();
    expect(() => scalar(`${"{fn UCASE(".repeat(200)}'a'${")}".repeat(200)}`)).not.toThrow();
    expect(() => scalar(`${"SUM(".repeat(200)}a${") OVER ()".repeat(200)}`)).not.toThrow();
  });
});

describe("the statement roots", () => {
  const select = (...items: unknown[]) => ({ kind: "select", items });
  const item = (expr: unknown, more: object = {}) => ({ kind: "expr", expr, ...more });

  it("read the select list's alias forms", () => {
    // oracle: select: alias = value
    expect(stmts("SELECT x = 1")).toEqual([select(item(n("1"), { alias: "x", aliasForm: "equals" }))]);
    // oracle: select: string, bracketed and N string aliases with =
    expect(stmts("SELECT N'z' = 3")).toEqual([
      select(item(n("3"), { alias: "z", aliasForm: "equals", aliasString: true, aliasNational: true })),
    ]);
    // oracle: select: alias forms
    expect(stmts("SELECT 1 AS 'x', 4 w")).toEqual([
      select(
        item(n("1"), { alias: "x", aliasForm: "as", aliasString: true }),
        item(n("4"), { alias: "w", aliasForm: "bare" }),
      ),
    ]);
    // oracle: select: aliases starting with #
    expect(stmts("SELECT 1 #u")).toEqual([select(item(n("1"), { alias: "#u", aliasForm: "bare" }))]);
    // oracle: select: a three-part qualified star
    expect(stmts("SELECT *, a.b.c.*")).toEqual([
      select({ kind: "star", qualifier: [] }, { kind: "star", qualifier: ["a", "b", "c"] }),
    ]);
  });

  it("refuse what the servers refuse in the select list", () => {
    // oracle: select: an alias's value is no comparison
    expect(() => g.statements.parse("SELECT x = 1 = 1")).toThrow("a condition can't be a value here");
    // oracle: select: a dotted name is no alias
    expect(() => g.statements.parse("SELECT x.y = 1")).toThrow("a condition can't be a value here");
    // oracle: select: a reserved word is no alias
    expect(() => g.statements.parse("SELECT 1 AS select")).toThrow('Expected an alias but found "select"');
    // oracle: select: a number is no alias
    expect(() => g.statements.parse("SELECT 1 1")).toThrow('Expected ";" or the next statement but found "1" (1:9)');
    // oracle: select: check: 117, a four-part qualified star (made by the parser)
    expect(() => g.statements.parse("SELECT a.b.c.d.*")).toThrow("A star's qualifier has at most 3 parts");
  });

  it("end a statement at the next statement's first word, with no `;` needed", () => {
    // oracle: boundary: two statements with no semicolon
    expect(stmts("SELECT 1 SELECT 2")).toEqual([select(item(n("1"))), select(item(n("2")))]);
    // oracle: boundary: an alias, then the next statement
    expect(stmts("SELECT a x SELECT b")).toEqual([
      select(item(name("a"), { alias: "x", aliasForm: "bare" })),
      select(item(name("b"))),
    ]);
    // oracle: boundary: empty statements
    expect(stmts(";SELECT 1;;SELECT 2;")).toHaveLength(2);
    expect(g.statement.parse("SELECT 1;")).toMatchObject({ kind: "select" });
    expect(() => g.statement.parse("SELECT 1 SELECT 2")).toThrow(
      'Expected the end of the statement but found "select"',
    );
  });

  it("recover at `;` and at a statement's first word", () => {
    const diagnose = (text: string) => {
      const { ast, errors } = g.statements.diagnose(text);
      return { ast: stripSpans(ast), errors: errors.map((e) => e.message) };
    };
    expect(diagnose("SELECT SELECT 1")).toEqual({
      ast: [select(item(n("1")))],
      errors: ['Expected an expression but found "select" (1:7)'],
    });
    expect(diagnose("SELECT 1, SELECT 2")).toEqual({
      ast: [select(item(n("2")))],
      errors: ['Expected an expression but found "select" (1:10)'],
    });
    expect(diagnose("SELECT 1; garbage; SELECT 2")).toEqual({
      ast: [select(item(n("1"))), select(item(n("2")))],
      errors: ['Expected a statement but found "garbage" (1:10)'],
    });
    expect(diagnose("SELECT 1 = 1 SELECT 2")).toEqual({
      ast: [select(item(n("2")))],
      errors: ["a condition can't be a value here (SQL Server has no boolean values) (1:9)"],
    });
  });

  it("give spans that cover the text", () => {
    const [stmt] = g.statements.parse("SELECT a + 1 AS x, 2");
    expect(stmt).toMatchObject({
      span: { start: { row: 1, col: 0 }, end: { row: 1, col: 20 } },
      items: [
        { span: { start: { col: 7 }, end: { col: 17 } }, expr: { span: { start: { col: 7 }, end: { col: 12 } } } },
        { span: { start: { col: 19 }, end: { col: 20 } } },
      ],
    });
  });
});
