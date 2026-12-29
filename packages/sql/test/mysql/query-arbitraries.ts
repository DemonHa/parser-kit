// fast-check generators of MySQL query text over the oracle's query fixtures,
// `t` and `u` (`a INT PRIMARY KEY, b INT, c VARCHAR(10)`). The text varies the
// spellings the printer keeps as written (INNER and CROSS, OUTER, AS, KEY and
// INDEX in hints, UNION DISTINCT, LIMIT's comma form), so R1 and the oracle job
// reach them.
//
// The queries are valid by construction, so the result check can run them and
// their printed forms: columns are qualified wherever a join could make them
// ambiguous; a grouped query selects only its grouping columns and aggregates
// (ONLY_FULL_GROUP_BY); set-operation operands have the same width; and a LIMIT
// on a one-column query comes with `ORDER BY 1`, so the rows it keeps are the
// same on both sides (ties in that column are equal rows); other queries are
// compared as multisets, or in order where they order by every column.

import fc from "fast-check";

const pick = <T>(...values: T[]) => fc.constantFrom(...values);

/** A predicate over the columns a source exposes, qualified by `q`. */
const predicate = (q: string) =>
  fc.oneof(
    pick(`${q}a > 1`, `${q}b IS NULL`, `${q}b = 20`, `${q}c LIKE 'x%'`, `${q}a BETWEEN 1 AND 3`, `${q}a IN (1, 3)`),
    pick(`${q}a IN (SELECT a FROM u)`, `EXISTS (SELECT 1 FROM u WHERE u.a = ${q}a)`, `${q}a = ANY (SELECT a FROM u)`),
    pick(`${q}a > ALL (SELECT a FROM u WHERE a < 2)`, `(${q}a, ${q}b) IN (SELECT a, b FROM u)`),
  );

/** A FROM clause and how its columns are qualified (the table `t` is always there, as `q`). */
const from = fc.oneof(
  fc.record({ text: pick("t", "t AS t", "t t"), q: fc.constant("t.") }),
  fc.record({
    text: fc
      .tuple(
        pick("JOIN", "INNER JOIN", "LEFT JOIN", "LEFT OUTER JOIN", "STRAIGHT_JOIN", "CROSS JOIN"),
        pick("ON t.a = u.a", "USING (a)", "ON u.b = t.b"),
      )
      .map(([join, condition]) => `t ${join} u ${condition}`),
    q: fc.constant("t."),
  }),
  fc.record({ text: pick("t, u", "(t, u)"), q: fc.constant("t.") }),
  fc.record({ text: pick("t USE INDEX (PRIMARY)", "t FORCE KEY FOR ORDER BY (PRIMARY)"), q: fc.constant("t.") }),
  fc.record({
    text: pick("(SELECT a, b, c FROM t) AS t", "(SELECT a, b, c FROM t WHERE a > 0) t", "(TABLE t) AS t"),
    q: fc.constant("t."),
  }),
);

/** A plain SELECT of `width` columns (1 or 2). */
const plainSelect = (width: 1 | 2) =>
  fc
    .record({
      distinct: pick("", "DISTINCT ", "DISTINCTROW ", "ALL "),
      source: from,
      items: width === 1 ? pick(["a"], ["b"], ["a + 1"], ["UPPER(c)"]) : pick(["a", "b"], ["a", "c"], ["b", "a * 2"]),
      alias: pick("", " AS x", " x"),
      where: fc.option(fc.integer({ min: 0, max: 2 }), { nil: undefined }),
    })
    .chain(({ distinct, source, items, alias, where }) =>
      (where === undefined ? fc.constant(undefined) : predicate(source.q)).map((pred) => {
        const list = items.map(
          (item, i) =>
            `${/^[a-z]$/.test(item) ? source.q + item : item.replace(/\b([abc])\b/g, `${source.q}$1`)}${i === 0 ? alias : ""}`,
        );
        return `SELECT ${distinct}${list.join(", ")} FROM ${source.text}${pred === undefined ? "" : ` WHERE ${pred}`}`;
      }),
    );

/** A grouped SELECT: its grouping column and aggregates only. */
const groupedSelect = fc
  .record({
    aggregates: pick("COUNT(*)", "SUM(a)", "MAX(a), MIN(c)", "COUNT(DISTINCT c)", "AVG(a)"),
    rollup: pick("", " WITH ROLLUP"),
    having: pick("", " HAVING COUNT(*) > 0", " HAVING MAX(a) >= 1"),
  })
  .map(({ aggregates, rollup, having }) => `SELECT b, ${aggregates} FROM t GROUP BY b${rollup}${having}`);

/** A SELECT with window functions over a unique order. */
const windowSelect = pick(
  "SELECT a, ROW_NUMBER() OVER (ORDER BY a) AS n FROM t",
  "SELECT a, SUM(a) OVER (PARTITION BY b ORDER BY a ROWS BETWEEN 1 PRECEDING AND CURRENT ROW) AS s FROM t",
  "SELECT a, LAG(a, 1, 0) OVER w AS p, LEAD(c) OVER w AS q FROM t WINDOW w AS (ORDER BY a)",
  "SELECT a, RANK() OVER (ORDER BY b DESC, a) AS r, COUNT(*) OVER () AS n FROM t",
  "SELECT a, FIRST_VALUE(c) OVER (ORDER BY a RANGE BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS f FROM t",
);

/** ORDER BY and LIMIT for a one-column query: a LIMIT always after `ORDER BY 1`, over the only column. */
const tail = fc
  .record({
    order: pick("", " ORDER BY 1", " ORDER BY 1 DESC"),
    limit: pick("", " LIMIT 2", " LIMIT 1, 2", " LIMIT 2 OFFSET 1"),
  })
  .map(({ order, limit }) => (limit !== "" && order === "" ? ` ORDER BY 1${limit}` : `${order}${limit}`));

/** A set operation over one-column operands. */
const setOperation = fc
  .tuple(
    plainSelect(1),
    pick("UNION", "UNION ALL", "UNION DISTINCT", "INTERSECT", "EXCEPT", "EXCEPT ALL"),
    pick("SELECT a FROM u", "(SELECT a FROM u ORDER BY a LIMIT 2)", "VALUES ROW(1), ROW(5)"),
    tail,
  )
  .map(([left, op, right, rest]) => `${left} ${op} ${right}${rest}`);

/** A WITH query. */
const withQuery = pick(
  "WITH c AS (SELECT a, b FROM t WHERE a > 1) SELECT a FROM c",
  "WITH c (x) AS (SELECT a FROM u) SELECT t.a FROM t JOIN c ON c.x = t.a",
  "WITH RECURSIVE r (n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM r WHERE n < 4) SELECT n FROM r",
);

/** A query statement, valid on both servers by construction. */
export const query = (): fc.Arbitrary<string> =>
  fc.oneof(
    fc.tuple(plainSelect(1), tail).map(([select, rest]) => `${select}${rest}`),
    plainSelect(2).map((select) => `${select} ORDER BY 1, 2`),
    groupedSelect,
    windowSelect,
    setOperation,
    withQuery,
    pick(
      "TABLE t ORDER BY a LIMIT 2",
      // TABLE has the fixtures' three columns, so it pairs with another TABLE or a star.
      "TABLE t UNION TABLE u",
      "SELECT * FROM t EXCEPT TABLE u",
      "VALUES ROW(1, 'x'), ROW(2, NULL) ORDER BY column_0",
      "(SELECT a FROM t ORDER BY a LIMIT 2) ORDER BY a DESC",
      "SELECT (SELECT MAX(a) FROM u WHERE u.b = t.b) AS m FROM t ORDER BY t.a",
      "SELECT t.a, d.n FROM t, LATERAL (SELECT COUNT(*) AS n FROM u WHERE u.a <= t.a) AS d ORDER BY t.a",
      "SELECT j.x FROM t, JSON_TABLE(CONCAT('[', t.a, ']'), '$[*]' COLUMNS (x INT PATH '$')) AS j ORDER BY j.x",
      "SELECT a FROM t WHERE a > 1 FOR UPDATE",
      "SELECT a FROM t LOCK IN SHARE MODE",
    ),
  );
