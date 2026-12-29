// The SQLite oracle corpus's `expr` rows: each expression is sent to SQLite
// 3.55 and 3.39 as `SELECT <expr>` + newline + `AS v` (the `AS` keeps a
// trailing word from reading as an alias, and the newline keeps a trailing
// `--` comment from swallowing it), and its `expect` is what this package's
// parser does: it parses when either engine's grammar took the text
// (`accepted` or `invalid`), with `only` naming the one engine that did. A
// `lax: limit` note marks a row the parser takes though an engine stops at a
// size limit. acceptance.test.ts holds the parser to the engines (and its
// error to 3.55's offset, except where `offset` says why not); oracle.test.ts
// holds its grouping and the printer to the engines' bytecode. Tests marked
// `// oracle: <note>` point at the row with that note.
//
// The operator-pair matrix (every pair of operators, both groupings) is not
// rows: it is generated from the grammar's binding powers by
// precedence-matrix.ts and checked by the oracle's bytecode check.

import type { EngineName, Refusal } from "./oracle-classes";

export interface ExprRow {
  expr: string;
  /** What the parser does. */
  expect: "accepted" | "rejected";
  /** The one engine that parses the text, where only one does. */
  only?: EngineName;
  /** Why the parser's error isn't where 3.55's offset points. */
  offset?: string;
  /** The class of an ambiguous message, per engine. */
  classes?: Partial<Record<EngineName, Refusal>>;
  note: string;
}

const ok = (expr: string, note: string, more: Partial<ExprRow> = {}): ExprRow => ({
  expr,
  expect: "accepted",
  note,
  ...more,
});
const no = (expr: string, note: string, more: Partial<ExprRow> = {}): ExprRow => ({
  expr,
  expect: "rejected",
  note,
  ...more,
});
const ONLY_355 = { only: "3.55" as const };
const VARIABLE = { classes: { "3.55": "check", "3.39": "check" } as const };

const HAND_ROWS: ExprRow[] = [
  // --- Literals ---
  ok("1", "literal: an integer"),
  ok("1.5", "literal: a decimal"),
  ok("1.", "literal: a trailing dot"),
  ok(".5", "literal: a leading dot"),
  ok("1e5", "literal: an exponent"),
  ok("1E+5", "literal: a signed exponent"),
  ok("2.5e-3", "literal: a negative exponent"),
  ok("0x1F", "literal: hex"),
  ok("0XaB", "literal: hex with an upper-case X"),
  ok("9223372036854775807", "literal: the largest integer"),
  ok("9223372036854775808", "literal: one past it is a real"),
  ok("-9223372036854775808", "literal: the smallest integer, through unary minus"),
  ok("0xFFFFFFFFFFFFFFFFF", "literal: hex too big is refused at code generation (invalid)"),
  ok("1e999", "literal: an infinite real"),
  ok("1_000", "literal: a digit separator", ONLY_355),
  ok("1_000.5_5e1_0", "literal: separators in every part", ONLY_355),
  ok("0x1_F", "literal: a separator in hex", ONLY_355),
  ok("'abc'", "literal: a string"),
  ok("'it''s'", "literal: a doubled quote"),
  ok("''", "literal: the empty string"),
  ok("'a\nb'", "literal: a line break in a string"),
  ok("x'0aFF'", "literal: a blob"),
  ok("X''", "literal: the empty blob"),
  ok("NULL", "literal: NULL"),
  ok("current_time", "literal: CURRENT_TIME"),
  ok("CURRENT_DATE", "literal: CURRENT_DATE"),
  ok("current_timestamp", "literal: CURRENT_TIMESTAMP"),
  no("current_time()", "literal: CURRENT_TIME takes no parentheses"),
  ok("true", "literal: TRUE is a name that falls back to the constant"),
  ok("FALSE", "literal: FALSE likewise"),
  no("'a' 'b'", "literal: adjacent strings are an error", {
    offset: "in a result column the second string is an alias, so SQLite fails at the appended AS",
  }),
  // --- Digit separators the grammar refuses, as it reduces the number ---
  no("1_", "separator: a trailing separator, at the end"),
  no("1__0", "separator: two in a row"),
  no("1._5", "separator: after the dot"),
  no("1_2_", "separator: quoted half-dequoted"),
  no("1_ + 1", "separator: reported when a valid token follows"),
  no("1_ )", "separator: a syntax error at the next token wins"),
  no("(1_)", "separator: inside parentheses"),
  no("1_ !", "separator: a bad next token wins"),
  no("1_ + 'a", "separator: an error two tokens on loses"),
  no("1_ + 1 x", "separator: before a trailing word"),
  no("-1_", "separator: under unary minus"),
  no("cast(1 as int(1_000))", "separator: a type's size takes no separated number"),
  // --- Parameters ---
  ok("?", "param: ?"),
  ok("?1", "param: ?NNN"),
  ok("?01", "param: a leading zero"),
  ok("?32766", "param: the largest number"),
  no("?0", "parse-check: variable number; param: ?0", VARIABLE),
  no("?00", "parse-check: variable number; param: ?00", VARIABLE),
  no("?0 + 1", "parse-check: variable number; param: ?0 before a valid token", VARIABLE),
  no("?0 )", "param: ?0 before a syntax error, which wins"),
  ok("?32767", "lax: limit; param: one past the limit", { classes: { "3.55": "limit", "3.39": "limit" } }),
  ok(":a", "param: :name"),
  ok(":1", "param: a colon and digits"),
  ok("@a", "param: @name"),
  ok("$a", "param: $name"),
  ok("$a::b(c)", "param: a TCL suffix"),
  ok("#a", "param: #name"),
  no("#1", "param: # and a digit is a syntax error"),
  no("#1a", "param: # and a digit, then letters"),
  no("#1 + 1", "param: # and a digit before a valid token"),
  no("#1 )", "param: # and a digit before a syntax error, which wins"),
  no("#1 !", "param: # and a digit before a bad token"),
  no("#1 + 'a", "param: # and a digit, an error two tokens on"),
  // --- Names ---
  ok("a", "name: a column"),
  ok("t.a", "name: two parts"),
  ok("main.t.a", "name: three parts"),
  no("main.t.a.b", "name: four parts"),
  ok("'t'.a", "name: a string as the table"),
  ok("t.'a'", "name: a string as the column"),
  ok('"t"."a"', "name: double-quoted parts"),
  ok("[t].`a`", "name: bracketed and backticked parts"),
  no("null.a", "name: NULL is no table"),
  no("t.", "name: a dot and nothing"),
  ok("indexed", "name: INDEXED as a column"),
  ok("rowid", "name: rowid"),
  // --- Operators and their levels ---
  ok("1 + 2 * 3", "ops: * before +"),
  ok("1 || 2 -> 3 ->> 4", "ops: concatenation and JSON arrows share a level"),
  ok("1 & 2 | 3 << 4 >> 5", "ops: the bit operators share a level"),
  ok("1 < 2 < 3", "ops: comparisons chain"),
  ok("1 = 2 = 3", "ops: equality chains"),
  ok("1 == 2 != 3 <> 4", "ops: every equality spelling"),
  ok("1 <= 2 >= 3 > 4", "ops: every comparison spelling"),
  ok("1 % 2 / 3", "ops: remainder and division"),
  ok("NOT 1 = 2", "ops: NOT takes an equality"),
  ok("1 + NOT 2 = 3", "ops: prefix NOT as a right operand reads at its own level"),
  ok("NOT NOT 1", "ops: NOT twice"),
  ok("- - 1", "ops: unary minus twice"),
  ok("~ ~ 1", "ops: ~ twice"),
  ok("- NOT 1", "ops: NOT under unary minus"),
  ok("+ 'a'", "ops: unary plus"),
  ok("1 - -1", "ops: minus a negative"),
  no("1 +", "ops: a missing right operand"),
  no("* 1", "ops: no prefix *", { offset: "in a result column `*` is the star, so SQLite fails at the 1" }),
  no("1 ! 2", "ops: a lone ! is a bad token"),
  // --- IS ---
  ok("1 IS 2", "is: IS"),
  ok("1 IS NOT 2", "is: IS NOT"),
  ok("1 IS NULL", "is: IS NULL"),
  ok("1 IS NOT NULL", "is: IS NOT NULL"),
  ok("1 IS NOT NULL + 1", "is: IS NOT reads its operand at 5"),
  ok("1 IS DISTINCT FROM 2", "is: IS DISTINCT FROM"),
  ok("1 IS NOT DISTINCT FROM 2", "is: IS NOT DISTINCT FROM"),
  no("1 IS DISTINCT 2", "is: DISTINCT without FROM"),
  ok("1 IS NOT NOT 2", "is: IS NOT and a prefix NOT"),
  ok("1 IS 2 IS 3", "is: IS chains"),
  // --- NULL tests ---
  ok("1 ISNULL", "null test: ISNULL"),
  ok("1 NOTNULL", "null test: NOTNULL"),
  ok("1 NOT NULL", "null test: NOT NULL"),
  ok("1 ISNULL ISNULL", "null test: chains"),
  ok("1 NOT NULL NOT NULL", "null test: NOT NULL chains"),
  ok("1 = 2 ISNULL", "null test: after an equality"),
  ok("1 NOT NULL = 2", "null test: NOT NULL before an equality"),
  // --- LIKE, GLOB, REGEXP, MATCH ---
  ok("'a' LIKE 'b'", "like: LIKE"),
  ok("'a' NOT LIKE 'b'", "like: NOT LIKE"),
  ok("'a' LIKE 'b' ESCAPE 'c'", "like: ESCAPE"),
  ok("'a' NOT LIKE 'b' ESCAPE 'c'", "like: NOT LIKE with ESCAPE"),
  ok("'a' GLOB 'b'", "like: GLOB"),
  ok("'a' NOT GLOB 'b'", "like: NOT GLOB"),
  ok("'a' GLOB 'b' ESCAPE 'c'", "like: GLOB with ESCAPE parses (wrong argument count after)"),
  ok("'a' REGEXP 'b'", "like: REGEXP (no regexp() is invalid, after the parse)"),
  ok("'a' NOT REGEXP 'b'", "like: NOT REGEXP"),
  ok("'a' MATCH 'b'", "like: MATCH"),
  ok("'a' NOT MATCH 'b' ESCAPE 'c'", "like: NOT MATCH with ESCAPE"),
  ok("'a' LIKE 'b' LIKE 'c'", "like: chains"),
  ok("1 LIKE 2 ESCAPE 3 = 4", "like: an equality after ESCAPE takes the whole LIKE"),
  ok("1 LIKE 2 ESCAPE 3 < 4", "like: a comparison after ESCAPE is in the escape"),
  ok("1 LIKE 2 < 3 ESCAPE 4", "like: a comparison in the pattern"),
  no("1 LIKE 2 = 3 ESCAPE 4", "like: ESCAPE after an equality"),
  no("1 ESCAPE 2", "like: ESCAPE without LIKE"),
  no("1 LIKE 2 ESCAPE 3 ESCAPE 4", "like: two ESCAPEs"),
  // --- BETWEEN ---
  ok("1 BETWEEN 0 AND 2", "between: BETWEEN"),
  ok("1 NOT BETWEEN 0 AND 2", "between: NOT BETWEEN"),
  ok("1 BETWEEN 0 AND 2 AND 3", "between: the AND after it is a conjunction"),
  ok("1 BETWEEN 0 AND 2 BETWEEN 1 AND 3", "between: chains"),
  ok("1 BETWEEN 0 = 1 AND 2", "between: an equality in the low bound"),
  ok("1 BETWEEN NOT 0 AND 2", "between: a prefix NOT in the low bound"),
  ok("1 BETWEEN 0 AND 2 + 1", "between: arithmetic in the high bound"),
  no("1 BETWEEN 0 OR 1 AND 2", "between: OR in the low bound, refused after the OR chain"),
  no("1 BETWEEN 0", "between: no AND"),
  // --- IN ---
  ok("1 IN ()", "in: an empty list"),
  ok("1 IN (1)", "in: one item"),
  ok("1 IN (1, 2, 3)", "in: a list"),
  ok("1 NOT IN (1, 2)", "in: NOT IN"),
  ok("1 IN ((1))", "in: a parenthesised item"),
  ok("(1, 2) IN ((1, 2), (3, 4))", "in: row values"),
  ok("(1, 2) IN ()", "in: a row value and an empty list"),
  ok("1 IN ((1, 2))", "in: a row item for a scalar (row value misused, after the parse)"),
  no("(1, 2) IN (1)", "parse-check: in terms; in: a scalar item for a row value"),
  no("(1, 2) IN ((1, 2), (3, 4, 5))", "parse-check: in terms; in: a longer row item"),
  no("(1, 2) IN ((1, 2), 3) + 1", "parse-check: in terms; in: reported before a valid token"),
  no("(1, 2) IN ((1, 2, 3)) )", "in: a syntax error at the next token wins over the terms check"),
  no("(1, 2) IN ((1, 2), 3) AND 1_ + 1", "parse-check: in terms; in: before a later separator"),
  no("1_ + 1 AND (1, 2) IN ((1, 2), 3)", "in: a separator before it wins"),
  ok("1 IN log", "in: a table"),
  ok("1 IN main.log", "in: a qualified table"),
  ok('1 NOT IN "log"', "in: a quoted table"),
  ok("1 IN 'log'", "in: a string as the table"),
  ok("1 IN log()", "in: a table-valued function with no arguments"),
  ok("1 IN json_each('[1]')", "in: a table-valued function (column count after the parse)"),
  ok("1 IN main.json_each('[1]', '$')", "in: a qualified table-valued function"),
  no("1 IN (1,)", "in: a trailing comma"),
  ok("1 IN (1) IN (1)", "in: chains"),
  // --- COLLATE ---
  ok("'a' COLLATE nocase", "collate: COLLATE"),
  ok("'a' COLLATE nocase COLLATE binary", "collate: twice"),
  ok("'a' COLLATE 'nocase'", "collate: a string"),
  ok("'a' COLLATE \"nocase\"", "collate: a quoted name"),
  ok("'a' COLLATE nosuch", "collate: an unknown collation (after the parse)"),
  ok("- 'a' COLLATE nocase", "collate: under unary minus"),
  no("'a' COLLATE", "collate: no name"),
  // --- CAST ---
  ok("CAST(1 AS int)", "cast: a type"),
  ok("CAST(1 AS)", "cast: no type"),
  ok("CAST(1 AS unsigned big int)", "cast: several words"),
  ok("CAST(1 AS varchar(10))", "cast: a size"),
  ok("CAST(1 AS decimal(10, 2))", "cast: two sizes"),
  ok("CAST(1 AS int(+1, -2))", "cast: signed sizes"),
  ok("CAST(1 AS int(+ 1))", "cast: a sign apart from its number"),
  ok("CAST(1 AS int(0x10, 1.5e1))", "cast: hex and real sizes"),
  ok("CAST(1 AS 'text')", "cast: a string type"),
  ok('CAST(1 AS "int")', "cast: a quoted type"),
  ok("CAST(1 AS [int] `x`)", "cast: bracketed and backticked words"),
  ok("CAST(1 AS 'a' 'b')", "cast: two strings"),
  ok("CAST(1 AS key abort replace)", "cast: fallback keywords"),
  no("CAST(1 AS int(1, 2, 3))", "cast: three sizes"),
  no("CAST(1 AS int())", "cast: an empty size"),
  no("CAST(1 AS int(a))", "cast: a name as a size"),
  no("CAST(1 AS int(- - 1))", "cast: two signs"),
  no("CAST(1 AS int(1) varchar)", "cast: a word after the size"),
  no("CAST(1 AS null)", "cast: NULL as a type"),
  no("CAST(1)", "cast: no AS"),
  // --- CASE ---
  ok("CASE WHEN 1 THEN 2 END", "case: a searched CASE"),
  ok("CASE 1 WHEN 1 THEN 2 ELSE 3 END", "case: a simple CASE with ELSE"),
  ok("CASE WHEN 1 THEN 2 WHEN 3 THEN 4 END", "case: two WHENs"),
  no("CASE END", "case: no WHEN"),
  no("CASE 1 ELSE 3 END", "case: ELSE without WHEN"),
  no("CASE WHEN 1 THEN 2", "case: no END"),
  // --- Calls ---
  ok("abs(1)", "call: a function"),
  ok("random()", "call: no arguments"),
  ok("count(*)", "call: a star"),
  ok("count(DISTINCT 1)", "call: DISTINCT"),
  ok("count(ALL 1)", "call: ALL"),
  ok("count(DISTINCT)", "call: DISTINCT and no arguments (after the parse)"),
  ok("max(1, 2)", "call: two arguments"),
  ok("group_concat(1, ',' ORDER BY 2 DESC NULLS LAST)", "call: ORDER BY in the call", ONLY_355),
  ok("group_concat(DISTINCT 1 ORDER BY 1)", "call: DISTINCT and ORDER BY", ONLY_355),
  ok("max(ORDER BY 1)", "call: ORDER BY and no arguments", ONLY_355),
  ok("max(1 ORDER BY 1 ASC, 2 NULLS FIRST)", "call: ASC and NULLS FIRST", ONLY_355),
  ok("count(*) FILTER (WHERE 1)", "call: FILTER"),
  ok("max(1) FILTER (WHERE 1 > 0)", "call: FILTER after arguments"),
  ok("abs(1) FILTER (WHERE 1)", "call: FILTER on a scalar function (after the parse)"),
  ok('"abs"(1)', "call: a quoted name"),
  ok("[abs](1)", "call: a bracketed name"),
  ok("abs (1)", "call: a space before the parenthesis"),
  ok("replace('a', 'a', 'b')", "call: a fallback keyword"),
  ok("like('a', 'b')", "call: LIKE as a function"),
  ok("glob('a', 'b')", "call: GLOB as a function"),
  ok("indexed(1)", "call: INDEXED"),
  no("count(DISTINCT *)", "call: DISTINCT and a star"),
  no("count(* ORDER BY 1)", "call: a star and ORDER BY"),
  no("max(1 ORDER BY)", "call: ORDER BY and no term"),
  no("count(*) FILTER (WHERE 1) FILTER (WHERE 1)", "call: two FILTERs"),
  no("max(1) FILTER (WHERE)", "call: FILTER and no condition"),
  no("abs(1,)", "call: a trailing comma"),
  no("abs(, 1)", "call: a leading comma"),
  no("'abs'(1)", "call: a string as a name"),
  no("main.abs(1)", "call: a qualified name"),
  // --- RAISE ---
  ok("RAISE(IGNORE)", "raise: IGNORE (only within a trigger: after the parse)"),
  ok("RAISE(ROLLBACK, 'm')", "raise: ROLLBACK"),
  ok("RAISE(ABORT, m)", "raise: a name as the message"),
  ok("RAISE(FAIL, 'm')", "raise: FAIL"),
  ok("RAISE(ABORT, 'a' || 'b')", "raise: an expression as the message", ONLY_355),
  no("RAISE(IGNORE, 'm')", "raise: IGNORE takes no message"),
  no("RAISE(ABORT)", "raise: ABORT needs a message"),
  no("RAISE(STOP, 'm')", "raise: an unknown action"),
  // --- Parentheses and row values ---
  ok("(1)", "row: parentheses"),
  ok("((1))", "row: parentheses twice"),
  ok("(1, 2)", "row: a row value alone (row value misused, after the parse)"),
  ok("((1, 2))", "row: a parenthesised row value"),
  ok("(1, 2) = (1, 2)", "row: compared"),
  no("(1,)", "row: a trailing comma"),
  no("()", "row: empty parentheses"),
  no("(1", "row: unclosed"),
  // --- Comments and spacing ---
  ok("1 /* c */ + 2", "spacing: a block comment"),
  ok("1 -- c", "spacing: a line comment before the suffix's newline"),
  ok("abs/**/(1)", "spacing: a comment before the call's parenthesis"),
];

/** How deep the depth rows nest. 3.39's parser overflows at about 94 levels, 3.55 stops at an expression depth of 1,000. */
const DEPTH = 500;

const DEPTH_ROWS: ExprRow[] = [
  ok(`${"(".repeat(DEPTH)}1${")".repeat(DEPTH)}`, `lax: limit; depth: ${DEPTH} parentheses`, ONLY_355),
  ok(`${"- ".repeat(DEPTH)}1`, `lax: limit; depth: ${DEPTH} unary minuses`, ONLY_355),
  ok(`${"NOT ".repeat(DEPTH)}1`, `lax: limit; depth: ${DEPTH} NOTs`, ONLY_355),
  ok(`${"abs(".repeat(DEPTH)}1${")".repeat(DEPTH)}`, `lax: limit; depth: ${DEPTH} nested calls`, ONLY_355),
  ok(Array.from({ length: 900 }, () => "1").join(" + "), "depth: a flat chain of 900 terms"),
];

// --- Names in unusual positions (plan §5's lesson 2): every expression name
// position, each spelling. Where SQLite refuses the bare word, so does the
// parser; quoted forms are names everywhere.

const SPELLINGS: readonly { text: string; bare: boolean }[] = [
  { text: "abort", bare: true },
  { text: "key", bare: true },
  { text: "replace", bare: true },
  { text: "temp", bare: true },
  { text: "order", bare: true },
  { text: "returning", bare: true },
  { text: "left", bare: true },
  { text: "Key", bare: true },
  { text: "_1", bare: true },
  { text: "x_1", bare: true },
  { text: '"x"', bare: false },
  { text: "`x`", bare: false },
  { text: "[x]", bare: false },
  { text: '"a""b"', bare: false },
  { text: "`a``b`", bare: false },
  { text: '[a"b]', bare: false },
  { text: '"1x"', bare: false },
  { text: '"Order"', bare: false },
];

/** The positions, each a template around `@`, and the bare words it refuses among the spellings, by engine. */
const NAME_POSITIONS: readonly {
  name: string;
  template: string;
  refused: readonly string[];
  /** Bare words only 3.55 takes. */
  only355?: readonly string[];
  /** Whether a string spelling is a name there. */
  strings?: boolean;
}[] = [
  { name: "column", template: "@", refused: ["order", "returning"] },
  { name: "qualifier", template: "@.a", refused: ["order", "returning"], strings: true },
  { name: "member", template: "t.@", refused: ["order", "returning"], strings: true },
  { name: "schema", template: "@.t.a", refused: ["order", "returning"], strings: true },
  { name: "function", template: "@(1)", refused: ["order", "returning"], only355: ["left"] },
  { name: "collation", template: "'a' COLLATE @", refused: ["order", "returning", "left"], strings: true },
  { name: "type", template: "CAST(1 AS @)", refused: ["order", "returning", "left"], strings: true },
  { name: "in table", template: "1 IN @", refused: ["order", "returning"], strings: true },
  { name: "in function", template: "1 IN @(1)", refused: ["order", "returning"], strings: true },
];

const NAME_ROWS: ExprRow[] = NAME_POSITIONS.flatMap((position) => [
  ...SPELLINGS.map(({ text, bare }) => {
    const word = text.toLowerCase();
    const refused = bare && position.refused.includes(word);
    const only = bare && position.only355?.includes(word) ? ONLY_355 : {};
    return refused
      ? no(position.template.replace("@", text), `name probe: ${position.name}, ${text}`)
      : ok(position.template.replace("@", text), `name probe: ${position.name}, ${text}`, only);
  }),
  ...(position.strings ? [ok(position.template.replace("@", "'x'"), `name probe: ${position.name}, 'x'`)] : []),
]);

export const EXPRESSION_ROWS: readonly ExprRow[] = [...HAND_ROWS, ...DEPTH_ROWS, ...NAME_ROWS];
