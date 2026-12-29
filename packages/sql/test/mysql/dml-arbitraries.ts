// fast-check generators of MySQL DML text over the oracle's query fixtures, `t`
// and `u` (`a INT PRIMARY KEY, b INT, c VARCHAR(10)`). The text varies the
// spellings the printer keeps as written (INTO, VALUE, `:=`, AS, the options,
// `t.*` targets), so R1 and the oracle job reach them.
//
// The statements are valid by construction, and runnable, so the effect check
// can run them and their printed forms over the fixtures: an INSERT names its
// columns and uses fresh keys (`a` from 100 up, distinct within the statement,
// or a query's `a + 100`); values fit their columns; an UPDATE or ODKU never
// sets `a` except as `a + 100`; a multi-table UPDATE's values read only its
// target table; and a LIMIT comes after ORDER BY `a`, the key.

import fc from "fast-check";

const pick = <T>(...values: T[]) => fc.constantFrom(...values);

/** A predicate over `t`'s columns, qualified by `q`. */
const predicate = (q: string) =>
  pick(
    `${q}a > 1`,
    `${q}b IS NULL`,
    `${q}b = 20`,
    `${q}c LIKE 'x%'`,
    `${q}a IN (1, 3)`,
    `${q}a IN (SELECT a FROM u)`,
    `EXISTS (SELECT 1 FROM u WHERE u.b = ${q}b)`,
  );

/** A value for `b` or `c`, by column. */
const columnValue = (column: "b" | "c") =>
  column === "b"
    ? pick("1", "NULL", "DEFAULT", "2 + 3", "-7")
    : pick("'x'", "NULL", "DEFAULT", "'abc'", "CONCAT('p', 'q')");

/** INSERT … VALUES rows with fresh keys. */
const insertValues = fc
  .record({
    head: pick("INSERT INTO", "INSERT", "INSERT IGNORE INTO", "INSERT LOW_PRIORITY INTO", "REPLACE INTO", "REPLACE"),
    keyword: pick("VALUES", "VALUE"),
    rows: fc.array(fc.tuple(columnValue("b"), columnValue("c")), { minLength: 1, maxLength: 3 }),
    alias: pick("", " AS n", " AS n (x, y, z)"),
    update: pick("", "b = 0", "b := t.b + 1, c = DEFAULT", "c = VALUES(c)", "b = n.b"),
  })
  .map(({ head, keyword, rows, alias, update }) => {
    const replace = head.startsWith("REPLACE");
    const values = rows.map(([b, c], i) => `(${100 + i}, ${b}, ${c})`).join(", ");
    // A row alias and ODKU are INSERT's only; `n.b` needs the alias, and `n (x, y, z)` hides `n.b`.
    const rowAlias = replace ? "" : alias;
    const odku =
      replace || update === "" || (update === "b = n.b" && rowAlias !== " AS n")
        ? ""
        : ` ON DUPLICATE KEY UPDATE ${update}`;
    return `${head} t (a, b, c) ${keyword} ${values}${rowAlias}${odku}`;
  });

/** INSERT … SET with a fresh key. */
const insertSet = fc
  .record({
    b: columnValue("b"),
    c: columnValue("c"),
    assign: pick("=", ":="),
    odku: pick("", " AS n ON DUPLICATE KEY UPDATE b = n.b"),
  })
  .map(({ b, c, assign, odku }) => `INSERT INTO t SET a ${assign} 100, b = ${b}, c = ${c}${odku}`);

/** INSERT or REPLACE from a query, its keys `a + 100`, in a fixed order. */
const insertQuery = fc
  .record({
    head: pick("INSERT INTO", "INSERT IGNORE INTO", "REPLACE INTO"),
    source: pick(
      "SELECT a + 100, b, c FROM u ORDER BY 1, 2, 3",
      "(SELECT a + 100, b, c FROM u WHERE b IS NOT NULL ORDER BY 1, 2, 3)",
      "SELECT a + 100, b, c FROM t WHERE a > 1 ORDER BY 1, 2, 3",
      "VALUES ROW(100, 1, 'x'), ROW(101, 2, 'y')",
      "WITH s AS (SELECT a + 100 AS k FROM u) SELECT k, 0, 'w' FROM s ORDER BY 1, 2, 3",
    ),
    odku: pick("", " ON DUPLICATE KEY UPDATE b = 1"),
  })
  .map(({ head, source, odku }) => `${head} t (a, b, c) ${source}${head.startsWith("REPLACE") ? "" : odku}`);

/** UPDATE: one table, or several with values from the target only. */
const update = fc.oneof(
  fc
    .record({
      head: pick("UPDATE", "UPDATE LOW_PRIORITY", "UPDATE IGNORE", "UPDATE LOW_PRIORITY IGNORE"),
      target: fc.oneof(
        fc.record({ text: pick("t"), q: fc.constant("") }),
        fc.record({ text: pick("t AS x", "t x"), q: fc.constant("x.") }),
      ),
      set: pick("b = b + 1", "b := 0, c = 'y'", "c = DEFAULT", "a = a + 100", "b = (SELECT MAX(b) FROM u)"),
      where: fc.boolean(),
      limit: pick("", " ORDER BY a LIMIT 2", " ORDER BY a DESC LIMIT 1"),
    })
    .chain(({ head, target, set, where, limit }) =>
      (where ? predicate(target.q) : fc.constant("")).map((pred) => {
        const assignments = set.replace(/\b([abc])\b(?=\s*:?=)/g, `${target.q}$1`);
        return `${head} ${target.text} SET ${assignments}${pred === "" ? "" : ` WHERE ${pred}`}${limit}`;
      }),
    ),
  fc
    .record({
      refs: pick("t JOIN u ON t.a = u.a", "t, u", "t LEFT JOIN u USING (a)", "t STRAIGHT_JOIN u ON u.b = t.b"),
      set: pick("t.b = t.b + 1", "t.c = 'j'", "t.b = DEFAULT, t.c = UPPER(t.c)"),
      where: pick("", " WHERE t.a = u.a", " WHERE u.b IS NOT NULL"),
    })
    .map(({ refs, set, where }) => `UPDATE ${refs} SET ${set}${refs === "t LEFT JOIN u USING (a)" ? "" : where}`),
  pick(
    "WITH c AS (SELECT 1 AS k) UPDATE t SET b = 0 WHERE a IN (SELECT k FROM c)",
    "WITH c (k) AS (SELECT a FROM u) UPDATE t, c SET t.b = 9 WHERE t.a = c.k",
  ),
);

/** DELETE: one table, or several. */
const del = fc.oneof(
  fc
    .record({
      head: pick("DELETE", "DELETE QUICK", "DELETE LOW_PRIORITY IGNORE", "DELETE IGNORE QUICK"),
      target: fc.oneof(
        fc.record({ text: pick("t"), q: fc.constant("") }),
        fc.record({ text: pick("t AS x", "t x"), q: fc.constant("x.") }),
      ),
      where: fc.boolean(),
      limit: pick("", " ORDER BY a LIMIT 2", " ORDER BY a DESC LIMIT 1"),
    })
    .chain(({ head, target, where, limit }) =>
      (where ? predicate(target.q) : fc.constant("")).map(
        (pred) => `${head} FROM ${target.text}${pred === "" ? "" : ` WHERE ${pred}`}${limit}`,
      ),
    ),
  pick(
    "DELETE t FROM t JOIN u ON t.a = u.a",
    "DELETE t.* FROM t, u WHERE t.b = u.b",
    "DELETE t, u FROM t JOIN u USING (a)",
    "DELETE FROM t USING t JOIN u ON t.a = u.a WHERE u.b > 10",
    "DELETE FROM t.*, u USING t, u WHERE t.a = u.a AND t.a > 1",
    "WITH c AS (SELECT a FROM u) DELETE FROM t WHERE a IN (SELECT a FROM c)",
  ),
);

/** A DML statement, valid on both servers and runnable over the fixtures by construction. */
export const dml = (): fc.Arbitrary<string> => fc.oneof(insertValues, insertSet, insertQuery, update, del);
