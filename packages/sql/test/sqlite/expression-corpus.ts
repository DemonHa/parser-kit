// Expression sources the SQLite printer's round trips (P1–P4), the parity
// goldens and the family golden share: the accepted `expr` rows of the oracle
// corpus, plus the cases below that pin the printer's own choices
// (parentheses, spacing, quotes). MALFORMED feeds the diagnostics golden.

import { EXPRESSION_ROWS } from "./expression-rows";

/** Cases for the printer's choices, beyond the oracle rows. */
export const PRINTER_CASES: readonly string[] = [
  // Parentheses the levels need.
  "a = (b = c)",
  "(a OR b) AND c",
  "NOT (a AND b)",
  "(NOT a) = b",
  "a + NOT b = c",
  "(a + NOT b) = c",
  "(a LIKE b) = 1",
  "a LIKE (b LIKE c) ESCAPE d",
  "a LIKE b < (NOT c LIKE d) ESCAPE e",
  "a LIKE b < NOT c LIKE d ESCAPE e",
  "a BETWEEN (b BETWEEN c AND d) AND e",
  "a BETWEEN (b AND c) AND d",
  "a BETWEEN NOT b AND c",
  "(a NOT NULL) = b",
  "(a = b) NOT NULL",
  "a IS (NOT b)",
  "a IS NOT NULL + 1",
  "(a IS NOT NULL) + 1",
  "(a ISNULL) + 1",
  "(- a) COLLATE nocase",
  "(a + b) COLLATE nocase",
  "- (a * b)",
  "(a + b) * c",
  "a - (b - c)",
  "a || (b -> c)",
  "(a < b) < c",
  "a < (b < c)",
  // Spacing: `--` is a comment.
  "- -1",
  "-(-a)",
  "a - -b",
  "- - - a",
  // Quotes kept as written.
  '"select" + [order] + `key` + "a""b" + `a``b` + [a"b]',
  "\"t\".'c' + 't'.\"c\"",
  "CAST(1 AS \"int\" [x] `y` 'z'(1, -2))",
  "'a' COLLATE \"NOCASE\" COLLATE 'binary' COLLATE [rtrim]",
  '1 IN "log" + (1 IN [main].`log`)',
  '"abs"(1) + [abs](1) + `abs`(1)',
  // Spellings kept as written.
  "a == b AND a <> b AND a != b",
  "a ISNULL AND a NOTNULL AND a NOT NULL AND a IS NULL",
  "count(ALL a) + count(DISTINCT a) + count(a)",
  "group_concat(a ORDER BY b ASC NULLS FIRST, c DESC)",
  "x'aB' || X'Cd'",
  "1_000 + 0Xff + 1.E5 + .5",
  "$a::b(c) + :x + @y + ?3 + #z + ?",
  "CURRENT_TIME || current_date || Current_Timestamp",
  "RAISE(IGNORE) + RAISE(rollback, 'a' || b)",
  "(a, b) = (1, (2, 3))",
  // Long lines break at the width.
  "CASE WHEN aaaaaaaaaa = bbbbbbbbbb THEN cccccccccccccccc WHEN dddddddddd THEN eeeeeeeeee ELSE ffffffffff END",
  "coalesce(aaaaaaaaaaaaaaaa, bbbbbbbbbbbbbbbbbbbb, cccccccccccccccccccc, dddddddddddddddddddd, eeeeeeeeee)",
  "aaaaaaaaaaaaaaaa + bbbbbbbbbbbbbbbbbbbb * cccccccccccccccccccc - dddddddddddddddddddd / eeeeeeeeeeeeeee",
  "aaaaaaaaaaaa IN (bbbbbbbbbbbbbbbb, cccccccccccccccc, dddddddddddddddd, eeeeeeeeeeeeeeee, ffffffffffff)",
  "count(DISTINCT aaaaaaaaaaaa ORDER BY bbbbbbbbbbbbbbb DESC) FILTER (WHERE cccccccccccccc > ddddddddddddddd)",
  // L5: subqueries, EXISTS, IN a query, OVER.
  "(SELECT max(a) FROM t) + 1",
  "NOT EXISTS (SELECT 1 FROM t WHERE t.a = 1)",
  "a NOT IN (SELECT a FROM t UNION SELECT b FROM u)",
  "(a, b) IN ((SELECT 1, 2))",
  "count(*) FILTER (WHERE a > 1) OVER (PARTITION BY b ORDER BY c ROWS BETWEEN 1 PRECEDING AND CURRENT ROW)",
  "sum(a) OVER w",
];

/** Accepted rows the printer re-spells, so they don't print back to the same tree: pinned in expression-print.test.ts. */
export const RESPELLED: ReadonlySet<string> = new Set([
  // A JOIN_KW function name prints quoted, so the text reads back on 3.39 too.
  "left(1)",
]);

/** The rows the corpus takes: not the depth rows, whose trees expression-print.test.ts reads apart. */
const shallow = EXPRESSION_ROWS.filter((row) => !/^(lax: limit; )?depth:/.test(row.note));

export const EXPRESSIONS: readonly string[] = [
  ...shallow.filter((row) => row.expect === "accepted" && !RESPELLED.has(row.expr)).map((row) => row.expr),
  ...PRINTER_CASES,
];

export const MALFORMED: readonly string[] = shallow.filter((row) => row.expect === "rejected").map((row) => row.expr);
