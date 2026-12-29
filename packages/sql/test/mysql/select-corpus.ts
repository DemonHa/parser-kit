// Query sources the query printer's round trips (P1–P4), the parity goldens and
// the family golden share, by mode set. Each mode set reads the accepted query
// rows of the oracle corpus that parse under it (the sweep's name-position rows
// included: they are the round trip for every name position and spelling),
// plus the cases below that pin the printer's layout and spellings.

import { createMysqlGrammar } from "../../src/mysql/grammar";
import { MODE_SETS, type ModeSetName } from "./expression-corpus";
import { QUERY_ROWS } from "./query-rows";

/** Queries for the printer's choices, beyond the oracle rows. */
export const QUERY_PRINTER_CASES: readonly string[] = [
  // An ORM's query: long enough to break one clause per line at width 80.
  "SELECT `users`.`id`, `users`.`email`, COUNT(`orders`.`id`) AS `order_count`, SUM(`orders`.`total`) AS `spent` FROM `users` LEFT JOIN `orders` ON `orders`.`user_id` = `users`.`id` AND `orders`.`status` <> 'cancelled' WHERE `users`.`created_at` >= '2024-01-01' GROUP BY `users`.`id`, `users`.`email` HAVING COUNT(`orders`.`id`) > 2 ORDER BY `spent` DESC LIMIT 20 OFFSET 40",
  // A reporting query: WITH, window functions, a derived table and a set operation.
  "WITH RECURSIVE months (m) AS (SELECT 1 UNION ALL SELECT m + 1 FROM months WHERE m < 12) SELECT m, SUM(total) OVER (ORDER BY m ROWS BETWEEN 2 PRECEDING AND CURRENT ROW) AS rolling, RANK() OVER w AS place FROM months LEFT JOIN (SELECT MONTH(created_at) AS month, SUM(total) AS total FROM orders GROUP BY MONTH(created_at)) AS sales ON sales.month = months.m WINDOW w AS (ORDER BY total DESC)",
  "(SELECT a, b FROM t WHERE a > 1 ORDER BY a LIMIT 2) UNION ALL (SELECT a, b FROM u ORDER BY b DESC LIMIT 2) ORDER BY 1 LIMIT 3",
  "SELECT a FROM t INTERSECT SELECT a FROM u EXCEPT DISTINCT SELECT a FROM t WHERE b IS NULL",
  // Spellings kept as written.
  "SELECT DISTINCTROW t.a x FROM t INNER JOIN u USING (a) CROSS JOIN u AS v NATURAL LEFT OUTER JOIN t AS w STRAIGHT_JOIN u AS y ON y.a = t.a",
  "SELECT a FROM t USE KEY FOR ORDER BY (PRIMARY) FORCE INDEX (PRIMARY) LIMIT 1, 2 LOCK IN SHARE MODE",
  "SELECT SQL_NO_CACHE SQL_CALC_FOUND_ROWS * FROM t PARTITION (p0, p1) AS x WHERE x.a = SOME (SELECT a FROM u) FOR UPDATE OF x SKIP LOCKED FOR SHARE NOWAIT",
  // Subqueries, joins and their parentheses kept.
  "SELECT (SELECT MAX(a) FROM u WHERE u.b = t.b) AS m, EXISTS (TABLE u) AS e FROM t WHERE (a, b) IN (SELECT a, b FROM u) AND a > ALL (VALUES ROW(1), ROW(2))",
  "SELECT t.a FROM (t JOIN u ON t.a = u.a), LATERAL (SELECT t.b AS x) AS d (y), { OJ t AS v LEFT JOIN u AS w ON v.a = w.a }",
  "SELECT 1 FROM t JOIN u JOIN t AS v ON v.a = u.a ON t.a = u.a",
  "SELECT d.a FROM ((SELECT a FROM t) UNION (SELECT a FROM u)) AS d WHERE d.a IN ((SELECT 1) UNION SELECT 2)",
  // INTO in each position, and the clauses after it.
  "SELECT a, b INTO @x, @y FROM t WHERE a = 1",
  "SELECT a FROM t WHERE a = 1 FOR UPDATE INTO @x",
  "SELECT a, b FROM t INTO OUTFILE '/tmp/out.csv' CHARACTER SET utf8mb4 FIELDS TERMINATED BY ',' OPTIONALLY ENCLOSED BY '\"' ESCAPED BY '\\\\' LINES STARTING BY '>' TERMINATED BY '\\n'",
  // JSON_TABLE, window frames, TABLE and VALUES.
  "SELECT j.* FROM t, JSON_TABLE(t.c, '$[*]' COLUMNS (n FOR ORDINALITY, id INT PATH '$.id' DEFAULT '0' ON EMPTY NULL ON ERROR, name VARCHAR(20) COLLATE utf8mb4_bin PATH '$.name', has_tags INT EXISTS PATH '$.tags', NESTED PATH '$.tags[*]' COLUMNS (tag TEXT PATH '$'))) AS j",
  "SELECT LEAD(a, 1, 0) IGNORE NULLS OVER (PARTITION BY b ORDER BY a RANGE BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING EXCLUDE TIES), NTH_VALUE(a, 2) FROM LAST OVER w FROM t WINDOW w AS (ORDER BY a ROWS 2 PRECEDING)",
  "TABLE t ORDER BY a LIMIT 2",
  "VALUES ROW(1, 'a'), ROW(2, DEFAULT) ORDER BY column_0",
  // CREATE TABLE … AS, each form.
  "CREATE TABLE t2 IGNORE AS SELECT a, b FROM t WHERE a > 1",
  "CREATE TABLE t2 (a INT PRIMARY KEY) ENGINE=InnoDB (SELECT a FROM t)",
];

/** Malformed queries for the diagnostics golden: the errors each part of the query grammar reports. */
export const MALFORMED_QUERIES: readonly string[] = [
  "SELECT a, * FROM t",
  "SELECT a AS select FROM t",
  "SELECT a FROM t WHERE 1 WHERE 1",
  "SELECT a FROM t LEFT JOIN u",
  "SELECT a FROM t NATURAL JOIN u ON 1",
  "SELECT a FROM t USE INDEX (PRIMARY) x",
  "SELECT a FROM t GROUP BY a ASC",
  "SELECT a FROM t LIMIT 1.5",
  "SELECT a FROM t LOCK IN SHARE MODE NOWAIT",
  "SELECT 1 ORDER BY 1 UNION SELECT 2",
  "(SELECT 1 FROM DUAL INTO @x) UNION SELECT 2",
  "SELECT (SELECT 1 FROM DUAL INTO @x)",
  "SELECT ROW_NUMBER() FROM t",
  "SELECT SUM(a) OVER (ORDER BY a ROWS 1 FOLLOWING) FROM t",
  "SELECT 1 FROM JSON_TABLE('[]', '$' COLUMNS ()) j",
  "SELECT 1 FROM ((SELECT 1 a) d)",
  "WITH c AS (SELECT 1) WITH d AS (SELECT 2) SELECT 1",
  "TABLE t WHERE a = 1",
  "VALUES (1)",
  "SELECT 1 UNION",
];

const parses = (source: string, modes: readonly string[]) => {
  try {
    return createMysqlGrammar(modes).statements.parse(source).length === 1;
  } catch {
    return false;
  }
};

const rowModes = (row: { modes?: string[] }) => row.modes?.[0] ?? "DEFAULT";
const SET_OF_ROW: Readonly<Record<string, ModeSetName>> = {
  ANSI_QUOTES: "ANSI_QUOTES,PIPES_AS_CONCAT",
  PIPES_AS_CONCAT: "ANSI_QUOTES,PIPES_AS_CONCAT",
  NO_BACKSLASH_ESCAPES: "NO_BACKSLASH_ESCAPES",
  HIGH_NOT_PRECEDENCE: "HIGH_NOT_PRECEDENCE",
  IGNORE_SPACE: "IGNORE_SPACE",
};

const accepted = QUERY_ROWS.filter((row) => row.expect === "accepted");

/** Each mode set's queries: the default rows and printer cases that parse under it, and its own rows. */
export const QUERIES: Readonly<Record<ModeSetName, readonly string[]>> = Object.fromEntries(
  (Object.keys(MODE_SETS) as ModeSetName[]).map((set) => {
    const modes = MODE_SETS[set];
    const own = accepted.filter((row) => SET_OF_ROW[rowModes(row)] === set);
    const shared = accepted.filter((row) => rowModes(row) === "DEFAULT");
    const sources = [...shared.map((row) => row.stmt), ...QUERY_PRINTER_CASES, ...own.map((row) => row.stmt)];
    return [set, [...new Set(sources)].filter((source) => parses(source, modes))];
  }),
) as unknown as Record<ModeSetName, readonly string[]>;
