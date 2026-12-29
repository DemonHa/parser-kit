// Expression sources the MySQL printer's round trips (P1–P4), the parity
// goldens and the family golden share, by mode set. Each mode set reads the
// accepted rows of the oracle corpus that parse under it, plus the cases below
// that pin the printer's own choices (parentheses, spacing, call names).

import { createMysqlGrammar } from "../../src/mysql/grammar";
import { HAND_ROWS } from "./expression-rows";

/** The mode sets every round trip runs under (parent plan §2.3). */
export const MODE_SETS = {
  default: [],
  "ANSI_QUOTES,PIPES_AS_CONCAT": ["ANSI_QUOTES", "PIPES_AS_CONCAT"],
  NO_BACKSLASH_ESCAPES: ["NO_BACKSLASH_ESCAPES"],
  HIGH_NOT_PRECEDENCE: ["HIGH_NOT_PRECEDENCE"],
  IGNORE_SPACE: ["IGNORE_SPACE"],
} as const satisfies Record<string, readonly string[]>;
export type ModeSetName = keyof typeof MODE_SETS;

/** Cases for the printer's choices, beyond the oracle rows. */
export const PRINTER_CASES: readonly string[] = [
  // Window calls: a window function and an aggregate with OVER (the query rows hold them to the servers).
  "LEAD(a, 1, 0) RESPECT NULLS OVER (PARTITION BY b ORDER BY a DESC) + SUM(b) OVER w",
  // Parentheses the layers need.
  "a = (b = c)",
  "(a OR b) AND c",
  "NOT (a AND b)",
  "(a LIKE b) = 1",
  "(a IN (1)) IS NULL",
  "a BETWEEN (b BETWEEN c AND d) AND e",
  "(1 IS TRUE) IS TRUE",
  "(a IS NULL) + 1",
  "(- a) COLLATE utf8mb4_bin",
  "- (a * b)",
  "(a + b) * c",
  "a - (b - c)",
  // Open tails: an assignment and the leading INTERVAL form read everything after them.
  "(@a := 1) + 2",
  "(@a := 1) = 2 AND b",
  "(INTERVAL 1 DAY + d) = 1",
  "(INTERVAL 1 DAY + d) AND 0",
  "a BETWEEN (@x := 1) AND 2",
  "d + INTERVAL @a := 1 DAY",
  // Spacing: `!!` is one `!`, and `--` before a space is a comment.
  "! !a",
  "!(!a)",
  "- -1",
  "-(-a)",
  "a - -b",
  "a - (-b)",
  // Call names: bare only where the bare spelling reads back as the same call.
  "IF(1, 2, 3)",
  "`IF`(1, 2, 3)",
  "`_utf8mb4`(1)",
  "`row`(1)",
  "`count`(1)",
  "`concat`('a')",
  "my_func(1)",
  "1abc(1)",
  "é(1)",
  "db.f(1)",
  "SUBSTRING('abc', 2)",
  "INTERVAL(1, 2)",
  "1 + (INTERVAL(1, 2))",
  "ADDDATE(a, (INTERVAL(1, 2)))",
  "SUBDATE(a, INTERVAL(1, 2))",
  "a + INTERVAL ((1, 2)) DAY",
  "INTERVAL ((1, 2)) DAY + a",
  // Parameters and `t.*` (not oracle rows: a select list's `t.*` takes no alias).
  "? + 1",
  "t.*",
  // Literals.
  "'it''s \\\\ \\n \\0'",
  "N'a' 'b'",
  "_utf8mb4 X'41'",
  "@`a b` + @@`x``y`",
];

/** Malformed expressions for the diagnostics golden: each error the layers and forms report. */
export const MALFORMED: readonly string[] = [
  "1 = NOT 0",
  "1 + NOT 0",
  "0 LIKE 0 LIKE 1",
  "1 IN (1) LIKE 1",
  "1 IS TRUE IS TRUE",
  "1 IS NULL + 1",
  "INTERVAL 1 DAY - d",
  "INTERVAL 1 DAY",
  "1 * INTERVAL 1 DAY",
  "(c) -> '$.a'",
  "_utf8mb4",
  "'abc",
  "CAST(1 AS)",
  "CASE END",
  "f(1,",
  "1 +",
  "1 1",
  "select",
  "(SELECT 1",
  "EXISTS (SELECT)",
  "ROW_NUMBER()",
  "`COUNT`(*)",
];

const parses = (source: string, modes: readonly string[]) => {
  try {
    createMysqlGrammar(modes).expression.parse(source);
    return true;
  } catch {
    return false;
  }
};

const rowModes = (row: { modes?: string[] }) => row.modes?.[0] ?? "DEFAULT";
const SET_OF_ROW: Readonly<Record<string, ModeSetName>> = {
  PIPES_AS_CONCAT: "ANSI_QUOTES,PIPES_AS_CONCAT",
  ANSI_QUOTES: "ANSI_QUOTES,PIPES_AS_CONCAT",
  NO_BACKSLASH_ESCAPES: "NO_BACKSLASH_ESCAPES",
  HIGH_NOT_PRECEDENCE: "HIGH_NOT_PRECEDENCE",
  IGNORE_SPACE: "IGNORE_SPACE",
};

/** Each mode set's sources: the default rows and printer cases that parse under it, and its own rows. */
export const EXPRESSIONS: Readonly<Record<ModeSetName, readonly string[]>> = Object.fromEntries(
  (Object.keys(MODE_SETS) as ModeSetName[]).map((set) => {
    const modes = MODE_SETS[set];
    const own = HAND_ROWS.filter((row) => row.expect === "accepted" && SET_OF_ROW[rowModes(row)] === set);
    const shared = HAND_ROWS.filter((row) => row.expect === "accepted" && rowModes(row) === "DEFAULT");
    const sources = [...shared.map((row) => row.expr), ...PRINTER_CASES, ...own.map((row) => row.expr)];
    return [set, [...new Set(sources)].filter((source) => parses(source, modes))];
  }),
) as unknown as Record<ModeSetName, readonly string[]>;

/**
 * Trees parsed in one mode set and printed for another: the printer prints for
 * its target, from a mode-neutral tree. `printed` pins the text; the
 * cross-mode test checks it parses under the target, and the oracle job checks
 * both sides give the same value, each under its own mode.
 */
export const CROSS_MODE: readonly {
  source: string;
  from: readonly string[];
  to: readonly string[];
  printed: string;
}[] = [
  { source: "'a' || 'b'", from: ["PIPES_AS_CONCAT"], to: [], printed: "CONCAT('a', 'b')" },
  { source: "'a' || 'b' || 'c'", from: ["PIPES_AS_CONCAT"], to: [], printed: "CONCAT('a', 'b', 'c')" },
  { source: "('a' || 'b') = 'ab'", from: ["PIPES_AS_CONCAT"], to: [], printed: "CONCAT('a', 'b') = 'ab'" },
  { source: "1 || 0", from: [], to: ["PIPES_AS_CONCAT"], printed: "1 OR 0" },
  { source: "'a' || 'b'", from: ["PIPES_AS_CONCAT"], to: ["PIPES_AS_CONCAT"], printed: "'a' || 'b'" },
  { source: "1 = NOT 0", from: ["HIGH_NOT_PRECEDENCE"], to: [], printed: "1 = (NOT 0)" },
  { source: "NOT 1 BETWEEN 2 AND 3", from: ["HIGH_NOT_PRECEDENCE"], to: [], printed: "(NOT 1) BETWEEN 2 AND 3" },
  { source: "NOT 1 BETWEEN 2 AND 3", from: [], to: ["HIGH_NOT_PRECEDENCE"], printed: "NOT (1 BETWEEN 2 AND 3)" },
  { source: "NOT 0 + 1", from: [], to: ["HIGH_NOT_PRECEDENCE"], printed: "NOT (0 + 1)" },
  { source: "'a\\\\b'", from: [], to: ["NO_BACKSLASH_ESCAPES"], printed: "'a\\b'" },
  { source: "'a\\b'", from: ["NO_BACKSLASH_ESCAPES"], to: [], printed: "'a\\\\b'" },
  { source: "'line\\nbreak'", from: [], to: ["NO_BACKSLASH_ESCAPES"], printed: "'line\nbreak'" },
  { source: '"a"', from: [], to: ["ANSI_QUOTES"], printed: "'a'" },
  { source: '"a" = 1', from: ["ANSI_QUOTES"], to: [], printed: "`a` = 1" },
];
