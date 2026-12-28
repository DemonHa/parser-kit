// The oracle corpus's `expr` rows: each expression is sent to MySQL 8.4 and 8.0
// as `SELECT 0, <expr> AS v`, and its `expect` is what this package's parser
// does. acceptance.test.ts holds the parser to the servers under the union
// rule (accepted if either server accepts, `only` naming the one that does).
// Tests marked `// oracle: <note>` point at the row with that note.

import { NOT_NAMES, RESERVED_80, RESERVED_84 } from "../../src/mysql/keywords";
import { KEYWORDS_80, KEYWORDS_84 } from "../../src/mysql/server-lists";
import type { ExprRow } from "./oracle-corpus";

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
const PIPES = { modes: ["PIPES_AS_CONCAT"] };
const HIGH_NOT = { modes: ["HIGH_NOT_PRECEDENCE"] };
const ANSI = { modes: ["ANSI_QUOTES"] };
const NO_BACKSLASH = { modes: ["NO_BACKSLASH_ESCAPES"] };

export const HAND_ROWS: ExprRow[] = [
  // --- The layers (sql_yacc.yy's expr > bool_pri > predicate > bit_expr > simple_expr) ---
  ok("1 XOR 0 AND 0", "layers: AND binds tighter than XOR"),
  ok("NOT 0 = 1", "layers: NOT takes a comparison"),
  no("1 = NOT 0", "layers: NOT is only at the expr level"),
  no("1 + NOT 0", "layers: NOT can't be an arithmetic operand"),
  ok("1 = NOT 0", "layers: NOT binds like ! under HIGH_NOT_PRECEDENCE", HIGH_NOT),
  ok("1 + NOT 0", "layers: NOT is an arithmetic operand under HIGH_NOT_PRECEDENCE", HIGH_NOT),
  ok("NOT 1 BETWEEN 2 AND 3", "layers: NOT takes a predicate"),
  ok("NOT 1 BETWEEN 2 AND 3", "layers: NOT binds before BETWEEN under HIGH_NOT_PRECEDENCE", HIGH_NOT),
  ok("2 = 1 = 0", "layers: comparisons are left-associative"),
  ok("1 = 2 LIKE 0", "layers: a comparison's right side is a predicate"),
  ok("1 < 2 < 3", "layers: comparisons chain"),
  ok("1 = 1 IS NULL", "layers: IS NULL takes a comparison"),
  ok("1 IS NULL IS NULL", "layers: IS NULL chains"),
  ok("1 IS NULL = 1", "layers: an IS NULL test is a comparison operand"),
  no("1 IS NULL + 1", "layers: an IS NULL test is not an arithmetic operand"),
  ok("(1 IS NULL) + 1", "layers: a parenthesised IS NULL test is an arithmetic operand"),
  no("1 IS NULL LIKE 0", "layers: an IS NULL test is not a predicate operand"),
  no("0 LIKE 0 LIKE 1", "layers: predicates don't chain"),
  no("1 IN (1) IN (1)", "layers: IN doesn't chain"),
  no("1 IN (1) LIKE 1", "layers: a predicate is not a predicate operand"),
  ok("1 BETWEEN 0 AND 2 BETWEEN 0 AND 1", "layers: BETWEEN nests in its last operand"),
  ok("(1 BETWEEN 0 AND 2) BETWEEN 0 AND 1", "layers: a parenthesised BETWEEN is a BETWEEN operand"),
  no("1 LIKE 1 + 0", "layers: LIKE's pattern is a simple expression"),
  ok("1 LIKE 'a' ESCAPE 'x'", "layers: LIKE with ESCAPE"),
  ok("'ab' LIKE 'a' || 'b'", "layers: concatenation is a simple expression", PIPES),
  ok("1 IS TRUE", "layers: IS TRUE"),
  no("1 IS TRUE IS TRUE", "layers: IS TRUE doesn't chain"),
  ok("(1 IS TRUE) IS TRUE", "layers: a parenthesised IS TRUE test is an IS TRUE operand"),
  no("1 IS TRUE = 1", "layers: an IS TRUE test is not a comparison operand"),
  ok("NOT NULL IS TRUE", "layers: IS TRUE binds tighter than NOT"),
  ok("NOT 1 XOR 1", "layers: NOT binds tighter than XOR"),
  ok("- 2 ^ 2", "layers: unary minus binds tighter than ^"),
  ok("2 ^ '1' || '1'", "layers: concatenation binds tighter than ^", PIPES),
  ok("- 'a' || 'b'", "layers: unary minus binds tighter than concatenation", PIPES),
  ok("'2' || '1' * 3", "layers: concatenation binds tighter than *", PIPES),
  ok("1 DIV 2 * 3", "layers: DIV and * share a tier"),
  ok("7 MOD 3 % 2", "layers: MOD and % share a tier"),
  ok("1 << 2 + 1", "layers: + binds tighter than <<"),
  ok("1 & 3 | 4", "layers: & binds tighter than |"),
  ok("~1 + 1", "layers: ~ binds tighter than +"),
  ok("1 + + 1", "layers: unary plus"),
  ok("BINARY 'a' = 'A'", "layers: BINARY binds tighter than ="),
  ok("'a' COLLATE utf8mb4_bin = 'A'", "layers: COLLATE binds tighter than ="),
  ok("'a' COLLATE utf8mb4_bin COLLATE utf8mb4_bin", "layers: COLLATE chains"),
  ok("@a := 1 = 1", "layers: an assignment takes a whole expression"),
  ok("1 = @a := 2", "layers: an assignment is a comparison operand"),
  ok("a || b", "layers: || is OR by default"),
  ok("a OR b AND c", "layers: AND binds tighter than OR"),
  ok("a && b", "layers: && is AND"),
  ok("1 != 2", "layers: != is <>"),

  // --- `!` ---
  ok("!!1", "bang: a touching !! is one !"),
  ok("! !1", "bang: ! ! is two"),
  ok("!!!1", "bang: !!! is !! and !"),

  // --- INTERVAL ---
  ok("'2020-01-01' + INTERVAL 1 DAY", "interval: after +"),
  ok("'2020-01-02' - INTERVAL 1 DAY", "interval: after -"),
  ok("INTERVAL 1 DAY + '2020-01-01'", "interval: written first, before +"),
  no("INTERVAL 1 DAY - '2020-01-02'", "interval: written first, only before +"),
  no("INTERVAL 1 DAY", "interval: never alone"),
  no("'2020-01-01' + (INTERVAL 1 DAY)", "interval: never parenthesised"),
  no("1 * INTERVAL 1 DAY", "interval: never a * operand"),
  ok("1 * INTERVAL 1 DAY + 2", "interval: the leading form is a simple expression"),
  ok("'2020-01-01' + INTERVAL 1 + 1 DAY", "interval: its value is a whole expression"),
  ok("INTERVAL 1 + 1 DAY + '2020-01-01'", "interval: the leading form's value is a whole expression"),
  ok("INTERVAL 1 DAY + '2020-01-01' = '2020-01-02'", "interval: the leading form's right side takes a comparison"),
  ok("INTERVAL 1 DAY + '2020-01-01' IS TRUE", "interval: the leading form's right side takes IS TRUE"),
  ok("INTERVAL 1 DAY + NOT 0", "interval: the leading form's right side can start with NOT"),
  ok("INTERVAL 1 DAY + '2020-01-01' AND 0", "interval: the leading form's right side ends before AND"),
  ok("'2020-01-01' + INTERVAL 1 DAY + INTERVAL 1 DAY", "interval: chains"),
  ok("'2020-01-01' + INTERVAL 1 SQL_TSI_DAY", "interval: SQL_TSI units"),
  ok("INTERVAL(1, 2, 3)", "interval: the INTERVAL() function"),
  ok("1 + INTERVAL(1, 2)", "interval: the INTERVAL() function after +"),
  ok("1 - INTERVAL(5, 2)", "interval: the INTERVAL() function after -"),
  ok("'2020-01-01' + INTERVAL(1) DAY", "interval: a parenthesised value after +"),

  // --- Strings ---
  ok("'a' 'b'", "strings: adjacent strings join (join, not alias)"),
  ok("'a' /* c */ 'b'", "strings: adjacent strings join across a comment"),
  ok("'a' -- c\n 'b'", "strings: adjacent strings join across a line comment"),
  ok("'a' /*!40101 'b' */", "strings: adjacent strings join across a versioned comment"),
  ok("'a' 'b' 'c'", "strings: three strings join"),
  ok("'a' \"b\"", "strings: a double-quoted string joins"),
  no("'a' \"b\"", "strings: under ANSI_QUOTES a double-quoted name doesn't join", ANSI),
  ok("N'a' 'b'", "strings: a national string leads a join"),
  no("'a' N'b'", "strings: a national string doesn't follow"),
  ok("_utf8mb4'a' 'b'", "strings: an introduced string leads a join"),
  no("'a' _utf8mb4'b'", "strings: an introduced string doesn't follow"),
  no("X'41' 'b'", "strings: a hex string doesn't lead a join"),
  no("'a' X'42'", "strings: a hex string doesn't follow"),
  no("0x41 'b'", "strings: a 0x literal doesn't lead a join"),
  ok("'a\\'b'", "strings: a backslash escapes a quote"),
  ok("'a\\\\'", "strings: a doubled backslash", NO_BACKSLASH),

  // --- Literals and introducers ---
  ok("_utf8mb4 'a'", "introducers: a space after the introducer"),
  ok("_binary 0x41", "introducers: before a 0x literal"),
  ok("_utf8mb4 X'41'", "introducers: before a hex string"),
  ok("_latin1 b'1'", "introducers: before a bit string"),
  no("_utf8mb4", "introducers: a bare introducer is not a name"),
  ok("_nosuch", "introducers: an underscore name that is no character set is a name"),
  ok("X'41' + 0x41 + b'1' + 0b1", "literals: hex and bit forms"),
  ok("DATE '2020-01-01'", "literals: DATE"),
  ok("TIME '10:00:00'", "literals: TIME"),
  ok("TIMESTAMP '2020-01-01 10:00:00'", "literals: TIMESTAMP"),
  ok("{d '2020-01-01'}", "literals: ODBC date"),
  ok("{ts '2020-01-01 10:00:00'}", "literals: ODBC timestamp"),
  ok("TRUE AND FALSE", "literals: booleans"),
  ok("NULL IS NULL", "literals: NULL"),
  ok("1.5e3 + .5 + 1.", "literals: numbers"),

  // --- Names, variables, parameters ---
  ok("t.select", "names: any word after a dot"),
  ok("db.t.order", "names: any word after a dot, three parts"),
  ok("`select`", "names: a backticked reserved word"),
  ok('"t".x', "names: an ANSI-quoted name", ANSI),
  ok("@a + @@global.sql_mode + @@session.sql_mode + @@sql_mode", "variables: user and system variables"),
  ok("t.c -> '$.a'", "json: -> after a column"),
  ok("t.c ->> '$.a'", "json: ->> after a column"),
  no("(c) -> '$.a'", "json: -> only after a written column"),
  no("'[1]' -> '$[0]'", "json: -> not after a literal"),

  // --- Rows, CASE, CAST, CONVERT ---
  ok("ROW(1, 2) = (1, 2)", "rows: ROW and a parenthesised list"),
  ok("(1, 2) IN ((1, 2))", "rows: a row IN a list of rows"),
  ok("CASE WHEN 1 THEN 2 END", "case: searched"),
  ok("CASE 1 WHEN 1 THEN 'a' WHEN 2 THEN 'b' ELSE 'c' END", "case: simple, with ELSE"),
  ok("CAST(1 AS CHAR)", "cast: CHAR"),
  ok("CAST(1 AS CHAR(10) CHARACTER SET utf8mb4)", "cast: CHAR with a length and a character set"),
  ok("CAST('1.5' AS DECIMAL(5, 2))", "cast: DECIMAL"),
  ok("CAST(-1 AS UNSIGNED INTEGER)", "cast: UNSIGNED INTEGER"),
  ok("CAST('2020-01-01' AS DATETIME(3))", "cast: DATETIME"),
  ok("CAST('[1]' AS UNSIGNED ARRAY)", "cast: ARRAY"),
  ok("CAST('2020-01-01 00:00:00' AT TIME ZONE '+00:00' AS DATETIME)", "cast: AT TIME ZONE"),
  ok("CONVERT('a' USING utf8mb4)", "convert: USING"),
  ok("CONVERT('1', SIGNED)", "convert: a type"),

  // --- Calls ---
  ok("CONCAT('a', 'b')", "calls: a plain call"),
  ok("oracle.f(1)", "calls: a qualified call"),
  ok("IF(1, 2, 3)", "calls: a reserved word that is a call name"),
  ok("`IF`(1, 2, 3)", "calls: a quoted builtin is a stored-function call"),
  ok("LEFT('ab', 1)", "calls: LEFT"),
  ok("`count`(1)", "calls: a quoted aggregate name is a stored-function call"),
  no("`COUNT`(*)", "calls: a quoted COUNT doesn't take *"),
  ok("`_utf8mb4`(1)", "calls: a quoted introducer-shaped name is a call"),
  ok("COUNT(*)", "calls: COUNT(*)"),
  ok("COUNT(DISTINCT 1)", "calls: COUNT(DISTINCT)"),
  ok("SUM(ALL 1)", "calls: an aggregate with ALL"),
  ok("GROUP_CONCAT(1 ORDER BY 1 DESC SEPARATOR ',')", "calls: GROUP_CONCAT"),
  ok("TRIM(LEADING 'x' FROM 'xa')", "calls: TRIM LEADING … FROM"),
  ok("TRIM('x' FROM 'xa')", "calls: TRIM … FROM"),
  ok("TRIM(BOTH FROM ' a ')", "calls: TRIM BOTH FROM"),
  ok("SUBSTRING('abc' FROM 2 FOR 1)", "calls: SUBSTRING FROM FOR"),
  ok("SUBSTRING('abc', 2)", "calls: SUBSTRING with commas"),
  ok("POSITION('b' IN 'abc')", "calls: POSITION IN"),
  ok("EXTRACT(YEAR FROM '2020-01-01')", "calls: EXTRACT"),
  ok("CHAR(77, 121 USING utf8mb4)", "calls: CHAR USING"),
  ok("DATE_ADD('2020-01-01', INTERVAL 1 DAY)", "calls: DATE_ADD"),
  ok("ADDDATE('2020-01-01', 1)", "calls: ADDDATE without INTERVAL"),
  ok("ADDDATE('2020-01-01', INTERVAL 1 DAY)", "calls: ADDDATE with INTERVAL"),
  ok("ADDDATE('2020-01-01', INTERVAL(1, 2))", "calls: ADDDATE with the INTERVAL() function"),
  no("ADDDATE('2020-01-01', 1, 2)", "calls: ADDDATE's plain form takes two arguments"),
  no("ROW(1) = ROW(1)", "calls: ROW takes at least two values"),
  no("ST_COLLECT(1, 2)", "calls: ST_COLLECT takes one argument"),
  ok("TIMESTAMPDIFF(DAY, '2020-01-01', '2020-01-02')", "calls: TIMESTAMPDIFF"),
  ok("GET_FORMAT(DATE, 'EUR')", "calls: GET_FORMAT"),
  ok("WEIGHT_STRING('a' AS CHAR(3))", "calls: WEIGHT_STRING AS"),
  ok("MATCH (a, b) AGAINST ('x' IN BOOLEAN MODE)", "calls: MATCH AGAINST"),
  ok("VALUES(a)", "calls: VALUES(column)"),
  no("VALUES(f(1))", "calls: VALUES() takes a column only"),
  no("DEFAULT(a.*)", "calls: DEFAULT() takes a column only"),
  no("MATCH (f(1)) AGAINST ('x')", "calls: MATCH takes columns only"),
  ok("CURRENT_TIMESTAMP(3) + CURRENT_DATE + LOCALTIME()", "calls: the niladic words"),
  // A space before a space-sensitive builtin's ( makes a stored-function call,
  // unless IGNORE_SPACE is on; other builtins don't care.
  ok("NOW ()", "spacing: NOW () without IGNORE_SPACE"),
  ok("NOW ()", "spacing: NOW () under IGNORE_SPACE", { modes: ["IGNORE_SPACE"] }),
  ok("CURDATE ()", "spacing: CURDATE () without IGNORE_SPACE"),
  ok("CURDATE ()", "spacing: CURDATE () under IGNORE_SPACE", { modes: ["IGNORE_SPACE"] }),
  ok("SUBSTRING ('abc', 2)", "spacing: SUBSTRING () without IGNORE_SPACE"),
  ok("SUBSTRING ('abc', 2)", "spacing: SUBSTRING () under IGNORE_SPACE", { modes: ["IGNORE_SPACE"] }),
  ok("MAX (1)", "spacing: MAX () without IGNORE_SPACE"),
  ok("MAX (1)", "spacing: MAX () under IGNORE_SPACE", { modes: ["IGNORE_SPACE"] }),
  ok("TRIM ('a')", "spacing: TRIM () without IGNORE_SPACE"),
  ok("TRIM ('a')", "spacing: TRIM () under IGNORE_SPACE", { modes: ["IGNORE_SPACE"] }),
  no("COUNT (*)", "spacing: COUNT (*) without IGNORE_SPACE"),
  ok("COUNT (*)", "spacing: COUNT (*) under IGNORE_SPACE", { modes: ["IGNORE_SPACE"] }),
  ok("MID ('abc', 2)", "spacing: MID () without IGNORE_SPACE"),
  ok("MID ('abc', 2)", "spacing: MID () under IGNORE_SPACE", { modes: ["IGNORE_SPACE"] }),
  ok("SESSION_USER ()", "spacing: SESSION_USER () without IGNORE_SPACE"),
  ok("SYSTEM_USER ()", "spacing: SYSTEM_USER () without IGNORE_SPACE"),
  no("MID('abc')", "calls: MID takes two or three arguments"),
  ok("NOW /**/ ()", "spacing: a comment before ( under IGNORE_SPACE", { modes: ["IGNORE_SPACE"] }),
  ok("NOW/**/()", "spacing: a comment before ( without IGNORE_SPACE"),
  no("COUNT /* c */ (*)", "spacing: COUNT with a comment before (* under IGNORE_SPACE", { modes: ["IGNORE_SPACE"] }),
  ok("NOW\n()", "spacing: a newline before ( under IGNORE_SPACE", { modes: ["IGNORE_SPACE"] }),
  ok("MID('abc', 2)", "spacing: MID('abc', 2) is SUBSTRING"),
  ok("CONCAT ('a')", "spacing: CONCAT () is the same call either way"),
  ok("CONCAT ('a')", "spacing: CONCAT () under IGNORE_SPACE", { modes: ["IGNORE_SPACE"] }),
  no("MAX(1, 2)", "calls: an aggregate takes one argument"),
  no("COUNT(1, 2)", "calls: COUNT takes one argument without DISTINCT"),
  ok("COUNT(DISTINCT 1, 2)", "calls: COUNT(DISTINCT) takes several"),
  no("JSON_OBJECTAGG(1)", "calls: JSON_OBJECTAGG takes two arguments"),
  ok("JSON_OBJECTAGG('k', 1)", "calls: JSON_OBJECTAGG with two arguments"),
  no("STD(DISTINCT 1)", "calls: STD doesn't take DISTINCT"),
  no("GROUP_CONCAT(ALL 1)", "calls: GROUP_CONCAT doesn't take ALL"),
  ok("AVG(DISTINCT 1) + MIN(DISTINCT 1) + MAX(DISTINCT 1)", "calls: AVG, MIN and MAX take DISTINCT"),
  no("IF(1, 2)", "calls: IF takes three arguments"),
  no("LEFT('abc')", "calls: LEFT takes two arguments"),
  no("SUBSTRING('abc')", "calls: SUBSTRING takes two or three arguments"),
  no("DAY(1, 2)", "calls: DAY takes one argument"),
  ok("DATE('2020-01-01 10:00')", "calls: DATE(…) is a builtin call"),
  ok("TIMESTAMP('2020-01-01', '10:00')", "calls: TIMESTAMP(…) takes two arguments"),
  ok("DATABASE() = DATABASE()", "calls: DATABASE() takes none"),
  ok("CHAR(65, 66)", "calls: CHAR with two arguments"),
  no("t.c -> '$' ''", "strings: a JSON path is one string"),
  no("GROUP_CONCAT(1 SEPARATOR '-' '+')", "strings: a SEPARATOR is one string"),
  no("CAST('2020-01-01' AT TIME ZONE '+00:00' '' AS DATETIME)", "strings: AT TIME ZONE takes one string"),
  ok("{d '2020-' '01-02'}", "strings: an ODBC literal joins adjacent strings"),
  no("DATE '2020-' '01-02'", "strings: a temporal literal is one string"),
  ok("1 MEMBER OF ('[1]')", "calls: MEMBER OF"),
  ok("1 MEMBER ('[1]')", "calls: MEMBER without OF"),
  ok("'a' SOUNDS LIKE 'a'", "calls: SOUNDS LIKE"),
  ok("1 REGEXP 'a' = 0", "calls: REGEXP"),
  ok("1 NOT IN (1, 2)", "predicates: NOT IN"),
  ok("1 NOT BETWEEN 0 AND 2", "predicates: NOT BETWEEN"),
  ok("'a' NOT LIKE 'b' ESCAPE 'c'", "predicates: NOT LIKE ESCAPE"),

  // --- Checks MySQL makes while building its tree: the parser leaves them to the server ---
  ok("CONCAT_WS('a')", "check: native function arity (CONCAT_WS)"),
  ok("LPAD('a')", "check: native function arity (LPAD)"),
  ok("IFNULL(1)", "check: native function arity (IFNULL)"),
];

/** Every word in either server's keyword list, as an `expr` row; `expect` and `only` follow from the lists. */
export const keywordRows = (parses: (word: string) => "name" | "other" | "rejected"): ExprRow[] => {
  const words = [...new Set([...KEYWORDS_84, ...KEYWORDS_80].map(([word]) => word))].sort();
  const notName = (word: string, version: "8.4" | "8.0") =>
    NOT_NAMES.some((entry) => entry.word === word && entry.refusedBy.includes(version));
  return words.map((word) => {
    const reading = parses(word);
    const row: ExprRow = {
      expr: word,
      expect: reading === "rejected" ? "rejected" : "accepted",
      note: `keyword: ${word}`,
    };
    if (reading === "name") {
      const refused84 = RESERVED_84.has(word) || notName(word, "8.4");
      const refused80 = RESERVED_80.has(word) || notName(word, "8.0");
      if (refused84 !== refused80) row.only = refused84 ? "8.0" : "8.4";
    }
    return row;
  });
};
