// Query and view sources (T5a) that the statement printer's round trips
// (P1–P4), the parity goldens, cross-mode.test.ts and the oracle's PARSEONLY
// pairs share: the printer cases below, then every accepted `stmt` row of
// select-rows.ts that the parser reads under both QUOTED_IDENTIFIER settings
// (assigning SELECTs, rows outside the oracle's fixture and view rows
// included). A row read only under QUOTED_IDENTIFIER ON goes to
// SELECT_ON_ONLY, read under ON alone.

import { createSqlserverGrammar } from "../../src/sqlserver/grammar";
import { SELECT_ROWS } from "./select-rows";

/** Statements for the printer's layout and spellings, one or more per node kind, beyond the oracle rows. */
export const SELECT_PRINTER_CASES: readonly string[] = [
  // SELECT and every clause.
  "SELECT DISTINCT TOP (5) PERCENT WITH TIES t.a, b AS x, c y, z = a + 1, 'w' = b, N'v' = c, u.* INTO dbo.x ON [PRIMARY] FROM dbo.t AS t WITH (NOLOCK, INDEX(ix), INDEX = 2 FORCESEEK (ix (a, b)), SPATIAL_WINDOW_MAX_CELLS = 8) JOIN u ON t.a = u.a WHERE t.a > 0 AND EXISTS (SELECT 1) GROUP BY ALL t.a, b WITH ROLLUP HAVING COUNT(*) > 1 ORDER BY t.a DESC, b",
  "SELECT ALL TOP 10 a FROM t ORDER BY a",
  "SELECT a FROM t ORDER BY a OFFSET 10 ROWS FETCH NEXT 5 ROWS ONLY",
  "SELECT TOP (SELECT 1) a FROM t",
  "SELECT a FROM t GROUP BY GROUPING SETS ((a, b), (), a, ROLLUP(a, (b, c)), CUBE(c)), ROLLUP(a), CUBE(b), ()",
  "SELECT a, ROW_NUMBER() OVER w AS n FROM t WINDOW w AS (PARTITION BY a ORDER BY b ROWS UNBOUNDED PRECEDING), v AS (w), e AS ()",
  "SELECT @v = a, @w += b, @x *= 2 FROM t ORDER BY a",
  // FROM: every source and join.
  "SELECT * FROM t (NOLOCK) x, u y (READPAST), [db]..[t] [z] WITH (NOLOCK NOWAIT), @t AS v, #tmp, (SELECT 1 a) AS d (c), (VALUES (1, 2), (3, 4)) v2 (a, b), dbo.f(1, DEFAULT) AS g (c), f() h",
  "SELECT * FROM t INNER JOIN u ON t.a = u.a LEFT OUTER JOIN v ON 1 = 1 RIGHT JOIN w ON 1 = 1 FULL OUTER HASH JOIN x ON 1 = 1 CROSS JOIN y INNER LOOP JOIN z ON 1 = 1 LEFT MERGE JOIN q ON 1 = 1 INNER REMOTE JOIN r ON 1 = 1",
  "SELECT * FROM t JOIN u JOIN v ON 1 = 1 ON 2 = 2 CROSS APPLY f(t.a) AS c OUTER APPLY (SELECT TOP 1 b FROM u ORDER BY b) d",
  "SELECT * FROM ((t JOIN u ON 1 = 1) JOIN v ON 1 = 1), ((SELECT 1 a) x CROSS JOIN t), ((SELECT 1 a)) y, (t CROSS APPLY f(t.a))",
  // Set operations, WITH, ORDER BY.
  "WITH c (a) AS (SELECT 1), d AS (SELECT a FROM c UNION ALL SELECT a + 1 FROM d WHERE a < 3) SELECT a FROM d UNION SELECT 2 EXCEPT (SELECT 3 INTERSECT SELECT 4) ORDER BY 1 OFFSET 1 ROW FETCH FIRST 1 ROW ONLY",
  "(SELECT 1) UNION (SELECT 2) ORDER BY 1",
  "((SELECT 1))",
  "SELECT a INTO x FROM t UNION SELECT 1 INTO y",
  // Subqueries in expressions.
  "SELECT (SELECT 1) + 1, ((SELECT 1) UNION SELECT 2), (SELECT a FROM t WHERE a IN (SELECT a FROM u) AND a > ALL (SELECT 1) AND a = SOME (SELECT 1) AND a <> ANY (SELECT 1) AND NOT EXISTS (SELECT 1) AND a NOT IN ((SELECT 1)))",
  // Views.
  "CREATE VIEW v AS SELECT 1 a",
  "CREATE OR ALTER VIEW dbo.v (x, y) WITH SCHEMABINDING, ENCRYPTION, VIEW_METADATA AS WITH c AS (SELECT 1 a) SELECT a, a FROM c WITH CHECK OPTION",
  "ALTER VIEW [v w] AS (SELECT 1 a UNION SELECT 2)",
  // Names a bare spelling would misread: printed bracketed where they need it.
  "SELECT [from] FROM [select] AS [where] JOIN [1e3] [x y] ON 1 = 1 CROSS APPLY [a]]b] AS loop",
  // Statements in a row, with no `;`, and a statement starting with `(`.
  "SELECT 1 a (SELECT 2) SELECT 3; WITH c AS (SELECT 1 a) SELECT a FROM c",
];

/** Malformed statements for the diagnostics golden: the errors each part of the query grammar reports. */
export const MALFORMED_SELECT_STATEMENTS: readonly string[] = [
  "SELECT TOP -1 a FROM t",
  "SELECT TOP (5) WITH TIES a FROM t",
  "SELECT @v = 1, 2",
  "SELECT a INTO @t FROM t",
  "SELECT * FROM a.b.c.d.e",
  "SELECT * FROM t WITH (FOO)",
  "SELECT * FROM t (NOLOCK, INDEX(ix))",
  "SELECT * FROM (SELECT 1 a)",
  "SELECT * FROM (t)",
  "SELECT * FROM t JOIN u",
  "SELECT * FROM t CROSS LOOP JOIN u",
  "SELECT a FROM t GROUP BY (a, b)",
  "SELECT a FROM t OFFSET 1 ROWS",
  "SELECT a FROM t ORDER BY a FETCH NEXT 2 ROWS ONLY",
  "SELECT TOP 1 a FROM t ORDER BY a OFFSET 1 ROWS",
  "SELECT 1 EXCEPT ALL SELECT 2",
  "(SELECT 1 ORDER BY 1) UNION SELECT 2",
  "SELECT 1 WITH c AS (SELECT 1 a) SELECT a FROM c",
  "WITH c AS (WITH d AS (SELECT 1 a) SELECT a FROM d) SELECT a FROM c",
  "SELECT 1 CREATE VIEW v AS SELECT 1 a",
  "CREATE VIEW v AS SELECT 1 a; SELECT 2",
  "CREATE VIEW db.dbo.v AS SELECT 1 a",
  "SELECT (SELECT a INTO x FROM t)",
  "SELECT * FROM t PIVOT (SUM(a) FOR b IN ([1])) p",
  "SELECT * FROM OPENJSON(N'[]')",
  "SELECT a FROM t FOR JSON PATH",
  "SELECT a FROM t OPTION (MAXDOP 1)",
  "WITH XMLNAMESPACES ('x' AS y) SELECT 1",
  // An error, then a statement with no `;`: recovery at SELECT.
  "SELECT a FROM t WHERE SELECT 1",
  "SELECT a FROM t JOIN SELECT 1",
];

const readsUnder = (modes: string[], text: string): boolean => {
  try {
    createSqlserverGrammar(modes).statements.parse(text);
    return true;
  } catch {
    return false;
  }
};

const accepted = SELECT_ROWS.flatMap((row) =>
  row.expect === "accepted" && (row.modes ?? ["DEFAULT"]).includes("DEFAULT") ? [row.stmt] : [],
);

/** The query statements every SQL Server suite reads under both QUOTED_IDENTIFIER settings. */
export const SELECT_STATEMENTS: readonly string[] = [
  ...new Set([...SELECT_PRINTER_CASES, ...accepted].filter((text) => readsUnder(["QUOTED_IDENTIFIER_OFF"], text))),
];

/** The query statements read only under QUOTED_IDENTIFIER ON. */
export const SELECT_ON_ONLY: readonly string[] = [
  ...new Set([...SELECT_PRINTER_CASES, ...accepted].filter((text) => !readsUnder(["QUOTED_IDENTIFIER_OFF"], text))),
];
