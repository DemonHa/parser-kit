// The oracle corpus's expression, condition and statement rows (T3): each is
// sent to SQL Server 2022 and 2019 under SET PARSEONLY ON (an expression as
// `SELECT <expr> AS v`, a condition inside `CASE WHEN … THEN 1 ELSE 0 END`),
// and its `expect` is what this package's parser does, held to the servers'
// answers by the union rule (acceptance.test.ts). A `value` is what both
// servers evaluate the text to (oracle.test.ts's evaluation check): the rows
// with one are the precedence probe, among others. Tests marked
// `// oracle: <note>` point at the row with that note.

import type { CondRow, ExprRow, StmtRow } from "./oracle-corpus";

type More<R> = Partial<Omit<R, "expect" | "note">>;
const ok = (expr: string, note: string, more: More<ExprRow> = {}): ExprRow => ({
  expr,
  expect: "accepted",
  note,
  ...more,
});
const no = (expr: string, note: string, more: More<ExprRow> = {}): ExprRow => ({
  expr,
  expect: "rejected",
  note,
  ...more,
});
const okc = (cond: string, note: string, more: More<CondRow> = {}): CondRow => ({
  cond,
  expect: "accepted",
  note,
  ...more,
});
const noc = (cond: string, note: string, more: More<CondRow> = {}): CondRow => ({
  cond,
  expect: "rejected",
  note,
  ...more,
});
const oks = (stmt: string, note: string, more: More<StmtRow> = {}): StmtRow => ({
  stmt,
  expect: "accepted",
  note,
  ...more,
});
const nos = (stmt: string, note: string, more: More<StmtRow> = {}): StmtRow => ({
  stmt,
  expect: "rejected",
  note,
  ...more,
});
const V2022 = { only: "2022" } as const;

export const EXPRESSION_ROWS: (ExprRow | CondRow | StmtRow)[] = [
  // --- the ladder, by value (T0b item 5 and this slice's probes) ---
  ok("-2 & 3", "ladder: a prefix minus binds tighter than &", { value: "2" }),
  ok("-2 | 1", "ladder: a prefix minus binds tighter than |", { value: "-1" }),
  ok("-'5' * 2", "ladder: a prefix minus reads its operand across `*`", { value: "-10" }),
  ok("8 / -2 * 2", "ladder: a prefix minus reads its operand across `*`, inside a right operand too", {
    value: "-2",
  }),
  ok("(8 / -2) * 2", "ladder: a parenthesised prefix ends where its parenthesis does", { value: "-8" }),
  ok("1.0 / -3 * 3", "ladder: a prefix minus in a right operand, by a decimal's value", {
    value: "-0.111111111111",
  }),
  ok("7 % -2 * 3", "ladder: a prefix minus after %", { value: "1" }),
  ok("10 - -2 * 3", "ladder: a prefix minus after a binary minus", { value: "16" }),
  // With the evaluation's bindings a = 7, b = 2, c = 3: (7 * -2) % 3, not 7 * -(2 % 3).
  ok("(a * -b) % c", "ladder: a left operand ending in a prefix, parenthesised", { value: "-2" }),
  ok("~ -1 * 2", "ladder: `~` over a prefix minus reads across `*`", { value: "1" }),
  ok("~ +1 * 2", "ladder: `~` over a prefix plus reads across `*`", { value: "-3" }),
  ok("(~-1) * 2", "ladder: a parenthesised `~` over a prefix", { value: "0" }),
  ok("~1 * 2", "ladder: ~ binds tighter than *", { value: "-4" }),
  ok("- ~1 * 2", "ladder: a prefix minus over ~ reads across `*`", { value: "4" }),
  ok("6 & 3 ^ 5", "ladder: & and ^ share a level, left to right", { value: "7" }),
  ok("6 ^ 3 & 5", "ladder: ^ and & share a level, left to right", { value: "5" }),
  ok("5 | 2 * 3", "ladder: * binds tighter than |", { value: "7" }),
  ok("1 + 2 & 1", "ladder: + and & share a level", { value: "1" }),
  ok("10 - 2 - 3", "ladder: minus is left-associative", { value: "5" }),
  ok("10 - (2 - 3)", "ladder: a parenthesised right operand", { value: "11" }),
  ok("1 + 1 << 2", "ladder: << shares the additive level (2022)", { value: "8", ...V2022, errors2019: [102] }),
  ok("8 >> 1 - 1", "ladder: >> shares the additive level, left to right (2022)", {
    value: "3",
    ...V2022,
    errors2019: [102],
  }),
  ok("16 >> 2 >> 1", "ladder: >> chains left to right (2022)", { value: "2", ...V2022, errors2019: [102] }),
  ok("-1 << 1", "ladder: a prefix minus binds tighter than << (2022)", { value: "-2", ...V2022, errors2019: [102] }),
  ok("- - 1", "ladder: prefix minuses nest", { value: "1" }),
  ok("+'a' + 'b'", "ladder: a prefix plus on a string", { value: '"ab"' }),
  okc("1 = 1 OR 1 = 0 AND 1 = 0", "ladder: AND binds tighter than OR", { value: "1" }),
  okc("NOT 1 = 0 AND 1 = 0", "ladder: NOT binds tighter than AND", { value: "0" }),
  okc("NOT 1 BETWEEN 2 AND 3", "ladder: NOT binds looser than BETWEEN", { value: "1" }),
  okc("2 BETWEEN 1 AND 3 AND 1 = 0", "ladder: BETWEEN's AND is its own", { value: "0" }),
  okc("3 BETWEEN 1 + 1 AND 2 + 2", "ladder: BETWEEN's bounds are additive expressions", { value: "1" }),
  okc("1 + 1 IN (2)", "ladder: IN's operand is an additive expression", { value: "1" }),
  okc("'a' LIKE 'a' + '%'", "ladder: LIKE's pattern is an additive expression", { value: "1" }),
  okc("NOT NOT 1 = 1", "ladder: NOT nests", { value: "1" }),
  okc("(1 = 1 OR 1 = 0) AND 1 = 0", "ladder: a parenthesised OR under AND", { value: "0" }),

  // --- AT TIME ZONE: an infix on the additive level ---
  ok("CAST('2020-01-01' AS datetime) + 1 AT TIME ZONE 'UTC'", "AT TIME ZONE: converts the sum before it", {
    value: '"2020-01-02T00:00:00Z"',
  }),
  ok("CAST('2020-01-01' AS datetime2) AT TIME ZONE 'U' + 'TC'", "AT TIME ZONE: its zone ends before +", {
    value: { error: 402 },
  }),
  ok("CAST('2020-01-01' AS datetime2) AT TIME ZONE 'UTC' * 1", "AT TIME ZONE: its zone runs across *", {
    value: { error: 8116 },
  }),
  ok("1 * CAST('2020-01-01' AS datetime2) AT TIME ZONE 'UTC'", "AT TIME ZONE: * binds tighter", {
    value: { error: 206 },
  }),
  ok(
    "CAST('2020-01-01' AS datetime2) AT TIME ZONE 'UTC' AT TIME ZONE 'Pacific Standard Time'",
    "AT TIME ZONE: chains",
    { value: '"2019-12-31T16:00:00-08:00"' },
  ),
  okc(
    "CAST('2020-01-01' AS datetime2) AT TIME ZONE 'UTC' = CAST('2020-01-01 00:00 +00:00' AS datetimeoffset)",
    "AT TIME ZONE: binds tighter than a comparison",
    { value: "1" },
  ),

  // --- COLLATE ---
  ok("1 + '1' COLLATE Latin1_General_CS_AS", "COLLATE: binds to the operand before it", { value: "2" }),
  no("'x' COLLATE Latin1_General_CS_AS COLLATE Latin1_General_CI_AS", "COLLATE: doesn't chain", { errors: [156] }),
  ok("('x' COLLATE Latin1_General_CS_AS) COLLATE Latin1_General_CI_AS", "COLLATE: a parenthesised one chains", {
    value: '"x"',
  }),
  ok("'a' COLLATE database_default", "COLLATE: database_default"),
  ok("'a' COLLATE #x", "COLLATE: a name starting with #"),
  no("'a' COLLATE [Latin1_General_CS_AS]", "COLLATE: no bracketed name", { errors: [102] }),
  no("'a' COLLATE 'Latin1_General_CS_AS'", "COLLATE: no string", { errors: [102] }),
  no("'a' COLLATE a.b", "COLLATE: no dotted name", { errors: [102] }),
  no("'a' COLLATE select", "COLLATE: no reserved word", { errors: [156] }),

  // --- conditions are not values ---
  nos("SELECT 1 = 1", "conditions: a comparison isn't a value", { errors: [102] }),
  nos("SELECT (1 = 1)", "conditions: a parenthesised comparison isn't a value", { errors: [102] }),
  nos("SELECT NOT 1", "conditions: NOT isn't a value", { errors: [156] }),
  nos("SELECT 1 IN (1)", "conditions: IN isn't a value", { errors: [156] }),
  noc("1 = NOT 1", "conditions: NOT isn't a comparison operand", { errors: [156] }),
  noc("1 < 2 = 1", "conditions: comparisons don't chain", { errors: [102] }),
  noc("(1 < 2) = 1", "conditions: a parenthesised comparison isn't a comparison operand", { errors: [102] }),
  noc("(1 BETWEEN 0 AND 2) = 1", "conditions: a parenthesised BETWEEN isn't a comparison operand", {
    errors: [102],
  }),
  noc("1 IS NULL IS NULL", "conditions: IS NULL doesn't chain", { errors: [156] }),
  noc("1 IN (1) IN (1)", "conditions: IN doesn't chain", { errors: [156] }),
  noc("1 LIKE 1 LIKE 1", "conditions: LIKE doesn't chain", { errors: [156] }),
  noc("1 BETWEEN 0 AND 2 BETWEEN 0 AND 1", "conditions: BETWEEN doesn't chain", { errors: [156] }),
  okc("((1)) = 1", "conditions: a parenthesised value is a comparison operand", { value: "1" }),
  okc("((1 = 1))", "conditions: a condition in parentheses", { value: "1" }),
  okc("(1 = 1) AND ((2) + 1 = 3)", "conditions: parenthesised conditions and values together", { value: "1" }),
  noc("1", "conditions: check: 4145, a value where a condition belongs (made by the parser)", {
    parserCheck: true,
    errors: [4145],
  }),
  noc("(1)", "conditions: check: 4145, a parenthesised value where a condition belongs (made by the parser)", {
    parserCheck: true,
    errors: [4145],
  }),
  no("IIF(1, 1, 0)", "conditions: check: 4145, IIF's test is a condition (made by the parser)", {
    parserCheck: true,
    errors: [4145],
  }),
  no("CASE WHEN 1 THEN 1 END", "conditions: check: 4145, a searched CASE's WHEN is a condition (made by the parser)", {
    parserCheck: true,
    errors: [4145],
  }),
  no("CASE 1 WHEN 1 = 1 THEN 1 END", "conditions: a simple CASE's WHEN is a value", { errors: [102] }),
  no("CASE 1 WHEN 1 THEN 1 = 1 END", "conditions: a CASE's THEN is a value", { errors: [102] }),
  noc("1 NOT = 1", "conditions: NOT doesn't come before a comparison operator", { errors: [102] }),
  noc("1 IN ()", "conditions: IN needs a value", { errors: [102] }),
  noc("1 IN (1,)", "conditions: IN takes no trailing comma", { errors: [102] }),

  // --- predicates ---
  okc("1 NOT BETWEEN 0 AND 2", "predicates: NOT BETWEEN", { value: "0" }),
  okc("1 NOT IN (1, 2)", "predicates: NOT IN", { value: "0" }),
  okc("'a' NOT LIKE 'b' ESCAPE '!'", "predicates: NOT LIKE with ESCAPE", { value: "1" }),
  okc("NULL IS NULL", "predicates: IS NULL", { value: "1" }),
  okc("1 IS NOT NULL", "predicates: IS NOT NULL", { value: "1" }),
  okc("NOT 1 IS NULL", "predicates: NOT before IS NULL", { value: "1" }),
  okc("1 IS DISTINCT FROM NULL", "predicates: IS DISTINCT FROM (2022)", {
    value: "1",
    ...V2022,
    errors2019: [156],
  }),
  okc("1 IS NOT DISTINCT FROM 2", "predicates: IS NOT DISTINCT FROM (2022)", {
    value: "0",
    ...V2022,
    errors2019: [156],
  }),

  // --- comparison operators, joined across blanks and comments ---
  okc("1 !< 2 AND 1 !> 2 AND 1 != 2 AND 1 <> 2", "operators: !<, !>, != and <>", { value: "0" }),
  okc("1 ! = 2", "operators: `! =` with a blank between is a comparison", { value: "1" }),
  okc("1 ! < 2", "operators: `! <` with a blank between", { value: "0" }),
  okc("1 ! > 2", "operators: `! >` with a blank between", { value: "1" }),
  okc("1 > = 2", "operators: `> =` with a blank between", { value: "0" }),
  okc("1 < = 2", "operators: `< =` with a blank between", { value: "1" }),
  okc("1 < > 2", "operators: `< >` with a blank between", { value: "1" }),
  okc("1 >/**/= 2", "operators: a comment between `>` and `=`", { value: "0" }),
  okc("1 !/**/< 2", "operators: a comment between `!` and `<`", { value: "0" }),
  okc("1 >\n= 2", "operators: a line break between `>` and `=`", { value: "0" }),
  noc("1 < < 2", "operators: `< <` is no operator", { errors: [102] }),
  noc("1 > > 2", "operators: `> >` is no operator", { errors: [102] }),
  noc("1 > < 2", "operators: `> <` is no operator", { errors: [102] }),
  noc("1 = = 2", "operators: `= =` is no operator", { errors: [102] }),
  noc("1 = < 2", "operators: `= <` is no operator", { errors: [102] }),
  noc("1 <>= 2", "operators: only one pair joins", { errors: [102] }),
  noc("1 ! 2", "operators: a lone `!` is no operator", { errors: [102] }),
  no("1 ! 2", "operators: a lone `!` is no value operator", { errors: [102] }),
  no("geography : : Point(1, 2, 3)", "operators: split colons are no `::`", { errors: [102] }),

  // --- literals and their values (T2's open value markers) ---
  ok("'ab\\\ncd'", "literals: a line continuation inside a string is removed", { value: '"abcd"' }),
  ok("'ab\\\r\ncd'", "literals: a CRLF line continuation inside a string is removed", { value: '"abcd"' }),
  ok("N'ab\\\ncd'", "literals: a line continuation inside an N string is removed", { value: '"abcd"' }),
  ok('"ab\\\ncd"', "literals: a line continuation inside a double-quoted string (QUOTED_IDENTIFIER OFF) is removed", {
    modes: ["QUOTED_IDENTIFIER_OFF"],
    value: '"abcd"',
  }),
  ok("'a\\\\\n\nb'", "literals: a backslash before a line break, kept by a continuation", {
    value: '"a\\\\\\nb"',
  }),
  ok("CONVERT(varbinary(20), 'a\\\\\n\nb')", "literals: a backslash before a line break, by its bytes", {
    value: '"YVwKYg=="',
  }),
  ok("$-5", "literals: money with a sign after the symbol", { value: "-5.0000" }),
  ok("$ -5", "literals: money with a blank before its sign", { value: "-5.0000" }),
  ok("$+5", "literals: money with a plus sign", { value: "5.0000" }),
  ok("-$5", "literals: a prefix minus on money", { value: "-5.0000" }),
  ok("-$-5", "literals: a prefix minus on negative money", { value: "5.0000" }),
  ok("$", "literals: a lone currency symbol is money 0", { value: "0.0000" }),
  ok("£1.5", "literals: money after another currency symbol", { value: "1.5000" }),
  ok("$1.2345", "literals: money keeps four decimals", { value: "1.2345" }),
  ok("0x1", "literals: an odd hex digit count pads a leading 0", { value: '"AQ=="' }),
  ok("0x", "literals: 0x alone is an empty binary", { value: '""' }),
  ok("0x1F", "literals: a binary literal", { value: '"Hw=="' }),
  ok("1e", "literals: 1e is a float", { value: "1.000000000000000e+000" }),
  ok("1.5E-3", "literals: a float with a signed exponent", { value: "1.500000000000000e-003" }),
  ok(".5", "literals: a decimal with no integer part", { value: "0.5" }),
  ok("5.", "literals: a decimal with no fraction", { value: "5" }),
  ok("N'it''s'", "literals: an N string with a doubled quote", { value: '"it\'s"' }),
  ok("NULL", "literals: NULL", { value: "null" }),
  oks("SELECT 1ex", "literals: 1ex is the float 1e and the alias x", {
    value: ["1.000000000000000e+000"],
    columns: ["x"],
  }),
  oks("SELECT 1 AS [ab\\\ncd]", "literals: a line continuation inside a bracketed name is removed", {
    value: ["1"],
    columns: ["abcd"],
  }),
  oks('SELECT 1 AS "ab\\\ncd"', "literals: a line continuation inside a double-quoted name (ON) is removed", {
    value: ["1"],
    columns: ["abcd"],
  }),
  oks("SELECT 1 AS [a\\\\\n\nb]", "literals: a backslash before a line break in a name, kept by a continuation", {
    value: ["1"],
    columns: ["a\\\nb"],
  }),

  // --- names ---
  ok("a.b.c.d.e.f.g", "names: seven parts"),
  ok("a..b", "names: an empty part"),
  ok("a...b", "names: two empty parts"),
  ok(".a", "names: a leading dot"),
  ok("..a", "names: two leading dots"),
  no("t.from", "names: a reserved word after a dot", { errors: [156] }),
  ok("t.[from]", "names: a bracketed reserved word after a dot"),
  ok("[select]", "names: a bracketed reserved word"),
  ok("[status] + status", "names: a non-reserved keyword, bracketed and bare"),
  ok("[1a] + [1e3]", "names: number-shaped names, bracketed"),
  ok("[a.b].[c d]", "names: names holding a dot and a space"),
  ok("[a]]b]", "names: a bracketed name holding ]"),
  ok("['q']", "names: a bracketed name holding quotes"),
  ok("[@x] + [#t] + [$y]", "names: names starting with @, # and $, bracketed"),
  ok("#t.a + ##g.a", "names: temp table qualifiers"),
  ok("next", "names: next alone is a column"),
  // `AS` after the text makes the error 156 (102 as `SELECT next value` alone).
  no("next value", "names: NEXT VALUE starts the sequence form, so a column named next prints bracketed", {
    errors: [156],
  }),
  ok("[next]", "names: a bracketed next is a column"),
  no("[f](1)", "names: a quoted one-part name is never a call", { errors: [102] }),
  no('"f"(1)', "names: a double-quoted one-part name is never a call", { errors: [102] }),
  no("[x] (1)", "names: a bracketed name before a parenthesis is no call", { errors: [102] }),
  no("[COUNT](*)", "names: a bracketed builtin name is no call", { errors: [102] }),
  ok("[dbo].[f](1)", "names: a quoted two-part name is a call"),
  ok("dbo.[LEFT]('a', 1)", "names: a qualified reserved word is a call"),
  no("a..f(1)", "names: a called name has no empty parts", { errors: [102] }),
  ok("a.b.c.d.e.f(1)", "names: a six-part call name"),
  ok("@v + 1", "names: a variable", { declare: "@v int", value: "null" }),
  ok("@@ROWCOUNT", "names: a system function"),
  ok("@@ROWCOUNT + @@ERROR", "names: system functions in an expression"),

  // --- $ words ---
  ok("$IDENTITY + $ROWGUID", "dollar: $IDENTITY and $ROWGUID"),
  ok("$action", "dollar: $action"),
  ok("a.b.$IDENTITY", "dollar: a qualified $IDENTITY"),
  ok("[t].$ROWGUID", "dollar: a $ROWGUID after a bracketed name"),
  no("$foo", "dollar: check: 126, an unknown $ word (made by the parser)", { parserCheck: true, errors: [126] }),
  ok("$PARTITION.pf(1)", "dollar: $PARTITION"),
  ok("$PARTITION.[pf](1, 2)", "dollar: $PARTITION with a bracketed function and two arguments"),
  ok("[db].$PARTITION.pf(1)", "dollar: $PARTITION after a database name"),
  no("a.b.$PARTITION.pf(1)", "dollar: $PARTITION takes one qualifier", { errors: [102] }),
  no("$PARTITION.pf", "dollar: $PARTITION needs a call", { errors: [156] }),
  no("$PARTITION.dbo.pf(1)", "dollar: $PARTITION's function has one part", { errors: [102] }),
  no("$PARTITION.pf()", "dollar: $PARTITION needs an argument", { errors: [102] }),

  // --- calls ---
  ok("COUNT(*) + COUNT_BIG(*) + CHECKSUM(*) + BINARY_CHECKSUM(*)", "calls: the four that take *"),
  no("ABS(*)", "calls: * only in COUNT and its kin", { errors: [102] }),
  no("dbo.f(*)", "calls: * not in a qualified call", { errors: [102] }),
  no("COUNT(t.*)", "calls: no qualified * in COUNT", { errors: [102] }),
  no("COUNT(DISTINCT *)", "calls: no DISTINCT *", { errors: [102] }),
  ok("COUNT(DISTINCT a) + COUNT(ALL a)", "calls: DISTINCT and ALL", { value: "2" }),
  ok("ABS(DISTINCT 1)", "calls: check: 195, DISTINCT in a call that isn't an aggregate", { errors: [195] }),
  ok("dbo.f(DISTINCT 1)", "calls: DISTINCT in a qualified call"),
  ok("no_such_function(1)", "calls: check: 195, an unknown one-part function", { errors: [195] }),
  ok("COALESCE(1, 2, 3)", "calls: COALESCE", { value: "1" }),
  no("COALESCE(1)", "calls: COALESCE takes at least two arguments", { errors: [102] }),
  ok("NULLIF(1, 2)", "calls: NULLIF", { value: "1" }),
  no("NULLIF(1, 2, 3)", "calls: NULLIF takes two arguments", { errors: [102] }),
  ok("LEFT('ab', 1) + RIGHT('ab', 1)", "calls: LEFT and RIGHT, reserved words, are calls", { value: '"ab"' }),
  ok("LEFT(1)", "calls: check: 174, LEFT's argument count", { errors: [174] }),
  no("USER(1)", "calls: USER is no call", { errors: [102] }),
  no("UPDATE(a)", "calls: UPDATE() is not a value", { errors: [156] }),
  ok("CHOOSE(2, 'a', 'b')", "calls: CHOOSE", { value: '"b"' }),
  ok("GREATEST(1, 2)", "calls: check: 195 on 2019, GREATEST (2022)", { value: "2", errors2019: [195] }),
  ok("CURRENT_TIMESTAMP", "calls: CURRENT_TIMESTAMP"),
  ok("CURRENT_USER + SESSION_USER + SYSTEM_USER + USER", "calls: the user niladic words"),
  no("CURRENT_TIMESTAMP()", "calls: CURRENT_TIMESTAMP takes no parentheses", { errors: [102] }),
  no("CURRENT_DATE", "calls: CURRENT_DATE is reserved and no function", { errors: [156] }),

  // --- CAST, CONVERT, PARSE ---
  ok("CAST(1 AS nvarchar(max))", "types: nvarchar(max)", { value: '"1"' }),
  ok("CAST(1 AS varchar(MAX))", "types: MAX in upper case", { value: '"1"' }),
  ok("CAST(1.5 AS decimal(10, 2))", "types: precision and scale", { value: "1.50" }),
  ok("CAST(1 AS dbo.t)", "types: a qualified type"),
  ok("CAST(1 AS [int])", "types: a bracketed type", { value: "1" }),
  ok("CAST(1 AS [nvarchar](10))", "types: a bracketed type with a length", { value: '"1"' }),
  ok("CAST(1 AS double precision)", "types: double precision", { value: "1.000000000000000e+000" }),
  ok("CAST(1 AS double precision(5))", "types: double precision with a precision"),
  ok("CAST(1 AS [double precision])", "types: a bracketed name holding a space"),
  ok("CAST(1 AS char varying(10))", "types: char varying", { value: '"1"' }),
  // CAST's default length for character is 30, padded.
  ok("CAST(1 AS character)", "types: character", { value: `"1${" ".repeat(29)}"` }),
  ok("CAST(1 AS character varying(5))", "types: character varying", { value: '"1"' }),
  ok("CAST(1 AS national character varying(10))", "types: national character varying", { value: '"1"' }),
  ok("CAST(1 AS national char(1))", "types: national char", { value: '"1"' }),
  ok("CAST(1 AS national character)", "types: national character"),
  ok("CAST('a' AS national text)", "types: national text"),
  ok("CAST(1 AS nchar varying)", "types: nchar varying", { value: '"1"' }),
  ok("CAST(1 AS binary varying)", "types: binary varying"),
  no("CAST(1 AS varbinary varying)", "types: varbinary varying is no type", { errors: [102] }),
  no("CAST(1 AS double)", "types: double alone is no type", { errors: [102] }),
  no("CAST(1 AS national)", "types: national alone is no type", { errors: [102] }),
  ok("CAST(1 AS xml(dbo.sc))", "types: xml with a schema collection"),
  ok("CAST(1 AS xml(CONTENT dbo.sc))", "types: xml with CONTENT"),
  ok("CAST(1 AS xml(document sc))", "types: xml with DOCUMENT"),
  no("CAST(1 AS xml(content))", "types: CONTENT needs a schema collection", { errors: [102] }),
  no("CAST(1 AS xml(dbo.a.b))", "types: check: 117, an xml schema collection of three parts (made by the parser)", {
    parserCheck: true,
    errors: [117],
  }),
  no("CAST(1 AS int(1, 2, 3))", "types: at most two numbers", { errors: [102] }),
  no("CAST(1 AS decimal(10, 2, 3))", "types: at most two numbers, again", { errors: [102] }),
  no("CAST(1 AS varchar(-1))", "types: no sign in a length", { errors: [102] }),
  no("CAST(1 AS varchar(1.5))", "types: a whole number only", { errors: [102] }),
  no("CAST(1 AS varchar(0x1))", "types: no binary length", { errors: [102] }),
  ok("CAST(1 AS varchar(010))", "types: a length with a leading zero", { value: '"1"' }),
  ok("CAST(1 AS varchar (10))", "types: a blank before the length", { value: '"1"' }),
  no("CAST(1 AS a.b.c)", "types: check: 117, a type of three parts (made by the parser)", {
    parserCheck: true,
    errors: [117],
  }),
  no("CAST(1 AS table)", "types: TABLE is no type here", { errors: [156] }),
  no("CAST(1 AS @t)", "types: a variable is no type", { errors: [102] }),
  ok("CAST(1 AS int(max))", "types: int(max) parses"),
  ok("CAST(1 AS foo(max))", "types: an unknown type with max parses"),
  ok("CAST(1 AS float(max))", "types: float(max) parses"),
  no("CAST(1 AS char(max))", "types: char takes no MAX", { errors: [156] }),
  no("CAST(1 AS [char](max))", "types: a bracketed char takes no MAX either", { errors: [156] }),
  no('CAST(1 AS "char"(max))', "types: a double-quoted char takes no MAX (ON)", { errors: [156] }),
  ok("CAST(1 AS [xml](x))", "types: a bracketed xml takes a schema collection"),
  ok("CAST(1 AS xml(1))", "types: xml with a number is a length, not a schema collection"),
  ok("CAST(1 AS xml(max))", "types: xml(max) is a length"),
  ok("CAST(1 AS xml([max]))", "types: a bracketed max in xml is a schema collection"),
  ok("CAST(1 AS xml(DOCUMENT max))", "types: a bare max after DOCUMENT is a schema collection"),
  ok("CAST(1 AS [xml](1, 2))", "types: check: 192, xml with two numbers", { errors: [192] }),
  ok("CAST(1 AS [varchar](max))", "types: a bracketed varchar takes MAX", { value: '"1"' }),
  no("CAST(1 AS nchar(max))", "types: nchar takes no MAX", { errors: [156] }),
  no("CAST(1 AS binary(max))", "types: binary takes no MAX", { errors: [156] }),
  no("CAST(1 AS decimal(max))", "types: decimal takes no MAX", { errors: [156] }),
  no("CAST(1 AS numeric(max))", "types: numeric takes no MAX", { errors: [156] }),
  no("CAST(1 AS nvarchar(max, 1))", "types: MAX alone", { errors: [102] }),
  ok("CAST(1 AS foo(1, 2))", "types: check: 192, a scale over the precision", { errors: [192] }),
  ok("TRY_CAST('x' AS int)", "types: TRY_CAST", { value: "null" }),
  ok("CONVERT(varchar(8), CAST('2020-01-02' AS date), 112)", "types: CONVERT with a style", {
    value: '"20200102"',
  }),
  ok("TRY_CONVERT(int, 'x')", "types: TRY_CONVERT", { value: "null" }),
  ok("CONVERT(int, '1', 1 + 1)", "types: CONVERT's style is an expression", { value: "1" }),
  no("CONVERT(int)", "types: CONVERT needs a value", { errors: [102] }),
  no("CONVERT(int, 1, 1, 2)", "types: CONVERT takes at most a style", { errors: [102] }),
  ok("PARSE('1' AS int)", "types: PARSE", { value: "1" }),
  ok("PARSE('1,5' AS decimal(3, 1) USING 'de-DE')", "types: PARSE with a culture", { value: "1.5" }),
  ok("TRY_PARSE('x' AS int USING N'en-US')", "types: TRY_PARSE with an N string culture", { value: "null" }),

  // --- CASE, IIF ---
  ok("CASE 1 WHEN 1 THEN 'a' WHEN 2 THEN 'b' ELSE 'c' END", "CASE: simple", { value: '"a"' }),
  ok("CASE WHEN 1 = 0 THEN 1 END", "CASE: searched with no ELSE", { value: "null" }),
  no("CASE END", "CASE: needs a WHEN", { errors: [156] }),
  no("CASE 1 ELSE 2 END", "CASE: an ELSE alone is no CASE", { errors: [156] }),
  ok("IIF(1 = 1, 'x', 'y')", "IIF: a condition and two values", { value: '"x"' }),
  ok("IIF((1 = 0 OR 1 = 1) AND NOT 2 < 1, 1, 0)", "IIF: a condition of several parts", { value: "1" }),

  // --- NEXT VALUE FOR ---
  ok("NEXT VALUE FOR s", "NEXT VALUE FOR: a sequence"),
  ok("NEXT VALUE FOR db.dbo.s + 1", "NEXT VALUE FOR: three parts, then an operator"),
  ok("1 + NEXT VALUE FOR [s]", "NEXT VALUE FOR: as a right operand"),
  no("NEXT VALUE FOR a.b.c.d", "NEXT VALUE FOR: check: 117, four parts (made by the parser)", {
    parserCheck: true,
    errors: [117],
  }),

  // --- TRIM ---
  ok("TRIM(' a ')", "TRIM: one argument", { value: '"a"' }),
  ok("TRIM('x' FROM 'xax')", "TRIM: characters FROM", { value: '"a"' }),
  ok("TRIM(LEADING 'x' FROM 'xax')", "TRIM: LEADING (2022)", { value: '"ax"', ...V2022, errors2019: [102] }),
  ok("TRIM(TRAILING 'x' FROM 'xax')", "TRIM: TRAILING (2022)", { value: '"xa"', ...V2022, errors2019: [102] }),
  ok("TRIM(BOTH 'x' FROM 'xax')", "TRIM: BOTH (2022)", { value: '"a"', ...V2022, errors2019: [102] }),
  ok("TRIM(BOTH FROM 'a')", "TRIM: BOTH before FROM is a column (2019)", { only: "2019", errors: [156] }),
  ok("TRIM([BOTH] FROM 'a')", "TRIM: BOTH bracketed is a column on both servers"),
  // 2019 reads LEADING here as a column (207 when run), 2022 as the side.
  ok("TRIM(LEADING +'x' FROM 'xxa')", "TRIM: a side word before a sign is the side (2022's reading)"),
  ok("TRIM(BOTH ~1 FROM 'a')", "TRIM: a side word before ~ is the side (2022)", { ...V2022, errors2019: [102] }),
  ok("TRIM(both)", "TRIM: a lone side word is a column (2019), printed bracketed", { only: "2019", errors: [102] }),
  ok("TRIM(LEADING(1))", "TRIM: check: 195, a side word before a parenthesis with no FROM is a call (2019)", {
    only: "2019",
    errors: [102],
    errors2019: [195],
  }),
  ok(
    "TRIM(LEADING ('x') FROM 'xxa')",
    "TRIM: check: 195 on 2019, a side word before a parenthesis then FROM is the side (2022)",
    {
      errors2019: [195],
    },
  ),
  ok(
    "TRIM(LEADING() FROM 'a')",
    "TRIM: check: 195, a side word before an empty parenthesis then FROM is a call (2019)",
    {
      only: "2019",
      errors: [102],
      errors2019: [195],
    },
  ),
  ok("TRIM(LEADING(1, 2) FROM 'a')", "TRIM: check: 195, a side word before two arguments then FROM is a call (2019)", {
    only: "2019",
    errors: [102],
    errors2019: [195],
  }),
  ok("TRIM(LEADING -1)", "TRIM: a side word then a value with no FROM is a column (2019)", {
    only: "2019",
    errors: [102],
  }),
  no("TRIM(FROM 'a')", "TRIM: FROM needs characters before it", { errors: [156] }),

  // --- T3b's forms (not parsed yet) and subqueries (T5) get rows in their slices ---

  // --- the select list and the statement boundary ---
  oks("SELECT x = 1", "select: alias = value", { value: ["1"], columns: ["x"] }),
  oks("SELECT 'x' = 1, [y] = 2, N'z' = 3", "select: string, bracketed and N string aliases with =", {
    value: ["1", "2", "3"],
    columns: ["x", "y", "z"],
  }),
  oks('SELECT "x" = 1', "select: a double-quoted alias with = (ON)", { value: ["1"], columns: ["x"] }),
  oks("SELECT 1 AS 'x', 2 'y', 3 N'z', 4 w, 5 AS [v w]", "select: alias forms", {
    value: ["1", "2", "3", "4", "5"],
    columns: ["x", "y", "z", "w", "v w"],
  }),
  oks("SELECT 1 + 1 x", "select: a bare alias after an expression", { value: ["2"], columns: ["x"] }),
  oks("SELECT 1 AS #t, 2 #u", "select: aliases starting with #", { value: ["1", "2"], columns: ["#t", "#u"] }),
  oks("SELECT 1 [select]", "select: a bracketed reserved alias", { value: ["1"], columns: ["select"] }),
  nos("SELECT x = 1 = 1", "select: an alias's value is no comparison", { errors: [102] }),
  nos("SELECT x.y = 1", "select: a dotted name is no alias", { errors: [102] }),
  nos("SELECT x = y = 1", "select: no chained alias", { errors: [102] }),
  nos("SELECT 1 1", "select: a number is no alias", { errors: [102] }),
  nos("SELECT 1 AS select", "select: a reserved word is no alias", { errors: [156] }),
  nos("SELECT 1 AS", "select: AS needs an alias", { errors: [102] }),
  nos("SELECT 1 x y", "select: one alias", { errors: [102] }),
  nos("SELECT 1 AS @x", "select: a variable is no alias", { errors: [102] }),
  nos("SELECT 1 @x", "select: a variable after a value", { errors: [102] }),
  nos("SELECT x += 1", "select: no compound assignment to a column", { errors: [102] }),
  nos("SELECT 1 AS x = 2", "select: AS alias then = is no item", { errors: [102] }),
  oks("SELECT t.*", "select: a qualified star"),
  oks("SELECT a.b.c.*", "select: a three-part qualified star"),
  nos("SELECT a.b.c.d.*", "select: check: 117, a four-part qualified star (made by the parser)", {
    parserCheck: true,
    errors: [117],
  }),
  nos("SELECT 1 + *", "select: * is no operand", { errors: [102] }),
  oks("SELECT 1 SELECT 2", "boundary: two statements with no semicolon", { value: ["1"] }),
  oks("SELECT 1 x SELECT 2", "boundary: an alias, then the next statement", { value: ["1"], columns: ["x"] }),
  oks("SELECT 1;;SELECT 2", "boundary: empty statements", { value: ["1"] }),
  oks("SELECT 1 next", "boundary: next is an alias at the end of a statement", { value: ["1"], columns: ["next"] }),
];
