// Generated DML (T7) for R1–R3 (property.test.ts) and cross-mode.test.ts,
// and, with `runnable`, for the oracle's DML check: statements over the
// fixture tables `t` and `u` (columns a, b, c int, s varchar(10), d
// datetime2; fixtures/oracle-schema.sql) that both servers run and that pick
// their rows deterministically (no DML TOP, no UPDATE … FROM, no MERGE
// UPDATE: two runs could pick different rows), with no volatile call. Names
// include ones a bare spelling would misread. Nothing here is `"…"`, so the
// text reads the same under both QUOTED_IDENTIFIER settings.

import fc from "fast-check";
import { condition, expression } from "./arbitraries";
import { query } from "./query-arbitraries";

const pick = <T>(...values: T[]) => fc.constantFrom(...values);
const maybe = (arb: fc.Arbitrary<string>) => fc.option(arb, { nil: "" });
const spaced = (...parts: string[]) => parts.filter((p) => p !== "").join(" ");
const list = (arb: fc.Arbitrary<string>, max = 3) =>
  fc.array(arb, { minLength: 1, maxLength: max }).map((xs) => xs.join(", "));

export interface DmlOptions {
  /** Only statements the servers run over the oracle's fixture, deterministically. */
  runnable?: boolean;
}

// --- the general generator ---

const tableName = pick("t", "dbo.t", "srv.db..t", "#t", "##t", "[select]", "[a b]", "status", "[openjson]", "[x]]y]");
const target = fc.oneof(
  { weight: 4, arbitrary: tableName },
  fc
    .tuple(tableName, list(pick("TABLOCK", "HOLDLOCK", "ROWLOCK", "UPDLOCK", "READPAST")))
    .map(([n, h]) => `${n} WITH (${h})`),
  pick("@tv", "OPENQUERY(srv, 'SELECT a FROM t')", "OPENROWSET('SQLNCLI', 'd', 'q')", "dbo.f(1, -2, @x, DEFAULT)"),
);
const column = pick("a", "b", "t.a", "[from]", "status", "[a b]", "x.y.z.a");
const scalar = expression();
const cond = condition();
const top = maybe(pick("TOP (3)", "TOP (50) PERCENT", "TOP ((SELECT 1))"));
const value = fc.oneof({ weight: 4, arbitrary: scalar }, fc.constant("DEFAULT"));
const alias = pick("x", "[from]", "status", "[output]", "[1a]", "'str'");
const outputItem = fc.oneof(
  pick("inserted.*", "deleted.*", "inserted.a", "deleted.[b]", "$action"),
  fc.tuple(scalar, pick("AS ", ""), alias).map(([e, as, a]) => `${e} ${as}${a}`),
);
const output = maybe(
  fc.oneof(
    list(outputItem).map((items) => `OUTPUT ${items}`),
    fc
      .tuple(
        list(outputItem),
        pick("@log", "dbo.log", "#log"),
        maybe(pick("(a)", "(a, b)", "(x.a)")),
        maybe(list(outputItem)),
      )
      .map(([items, into, cols, next]) =>
        spaced(`OUTPUT ${items} INTO`, into, cols, next !== "" ? `OUTPUT ${next}` : ""),
      ),
  ),
);
const option = maybe(pick("OPTION (MAXDOP 1)", "OPTION (RECOMPILE, LOOP JOIN)"));
const withClause = maybe(pick("WITH c AS (SELECT 1 a)", "WITH XMLNAMESPACES ('urn:a' AS p)"));
const from = maybe(
  pick("FROM t x JOIN u ON x.a = u.a", "FROM u, (SELECT 1 z) d", "FROM t AS x CROSS APPLY dbo.f(x.a) y"),
);
const where = maybe(
  fc.oneof(
    cond.map((c) => `WHERE ${c}`),
    pick("WHERE CURRENT OF c", "WHERE CURRENT OF GLOBAL [global]", "WHERE CURRENT OF @c"),
  ),
);
const setItem = fc.oneof(
  { weight: 3, arbitrary: fc.tuple(column, value).map(([c, v]) => `${c} = ${v}`) },
  fc.tuple(column, pick("+=", "-=", "*=", "|="), scalar).map(([c, op, v]) => `${c} ${op} ${v}`),
  fc.tuple(pick("@v", "@w"), pick("=", "+="), scalar).map(([v, op, e]) => `${v} ${op} ${e}`),
  fc
    .tuple(
      column.filter((c) => !c.includes(".")),
      scalar,
    )
    .map(([c, e]) => `@v = ${c} = ${e}`),
  pick("s.WRITE(N'x', 0, NULL)", "g.SetXY(1, DEFAULT)"),
);

const insert = fc
  .tuple(
    withClause,
    top,
    pick("INTO", ""),
    tableName,
    maybe(pick("(a)", "(a, b)", "(x.y.a, [from])")),
    output,
    fc.oneof(
      list(
        list(value, 2).map((r) => `(${r})`),
        3,
      ).map((rows) => `VALUES ${rows}`),
      fc.constant("DEFAULT VALUES"),
      query().filter((q) => !/^(WITH|CREATE|ALTER)\b/i.test(q) && !/\b(INTO|OPTION)\b/i.test(q)),
    ),
    option,
  )
  .map(([w, t, into, n, cols, out, src, opt]) =>
    spaced(w, "INSERT", t, into, n, src.startsWith("(") && cols === "" ? "(a)" : cols, out, src, opt),
  );

const update = fc
  .tuple(withClause, top, target, list(setItem), output, from, where, option)
  .map(([w, t, tgt, set, out, f, wh, opt]) => spaced(w, "UPDATE", t, tgt, `SET ${set}`, out, f, wh, opt));

const del = fc
  .tuple(withClause, top, pick("FROM", ""), target, output, from, where, option)
  .map(([w, t, fr, tgt, out, f, wh, opt]) => spaced(w, "DELETE", t, fr, tgt, out, f, wh, opt));

const whenClause = fc.oneof(
  fc
    .tuple(maybe(cond.map((c) => `AND ${c}`)), list(setItem))
    .map(([a, s]) => spaced("WHEN MATCHED", a, `THEN UPDATE SET ${s}`)),
  fc
    .tuple(pick("WHEN NOT MATCHED", "WHEN NOT MATCHED BY TARGET"), maybe(pick("(a)", "(a, b)")))
    .map(([w, cols]) =>
      spaced(w, "THEN INSERT", cols, cols === "" ? "DEFAULT VALUES" : `VALUES (1${cols.includes(",") ? ", 2" : ""})`),
    ),
  fc.tuple(maybe(cond.map((c) => `AND ${c}`))).map(([a]) => spaced("WHEN NOT MATCHED BY SOURCE", a, "THEN DELETE")),
);

const merge = fc
  .tuple(
    withClause,
    top,
    pick("INTO", ""),
    target,
    maybe(pick("AS x", "x", "[using]", "AS [output]")),
    pick("u", "u AS s", "(SELECT a FROM u) AS s", "(VALUES (1), (2)) s (a)", "u JOIN t ON u.a = t.a", "[using]"),
    cond,
    fc.uniqueArray(whenClause, {
      minLength: 1,
      maxLength: 3,
      selector: (w) => w.split(" THEN ")[0]!.split(" AND ")[0]!.replace(" BY TARGET", ""),
    }),
    output,
    option,
  )
  .map(
    ([w, t, into, tgt, a, src, on, whens, out, opt]) =>
      `${spaced(w, "MERGE", t, into, tgt, a, "USING", src, "ON", on, ...whens, out, opt)};`,
  );

const truncate = fc
  .tuple(tableName, maybe(list(pick("1", "2 TO 4", "$PARTITION.pf(1)", "-1 TO 1"))))
  .map(([n, p]) => spaced("TRUNCATE TABLE", n, p !== "" ? `WITH (PARTITIONS (${p}))` : ""));

const generalDml = fc.oneof(insert, update, del, merge, truncate);

// --- runnable over the fixture ---

/** Scalars over t's (and u's) int columns that never fail at run time. */
const intValue = pick("1", "a + 1", "b * 2", "COALESCE(c, 0)", "-a", "ABS(a - 3)", "NULL", "(SELECT MAX(a) FROM u)");
const literal = pick("1", "-2", "NULL", "7");
const runCond = pick("a > 1", "b IS NULL", "a IN (1, 2, 5)", "s LIKE 'b%'", "a BETWEEN 2 AND 5", "NOT a = 2", "1 = 1");
const runOutput = maybe(
  pick("OUTPUT deleted.a, deleted.b", "OUTPUT deleted.*", "OUTPUT deleted.a AS [output], deleted.s 'old'"),
);

const runnableDml = fc.oneof(
  fc
    .tuple(
      pick("INTO ", ""),
      list(
        fc.tuple(literal, literal).map(([a, b]) => `(${a}, ${b})`),
        3,
      ),
    )
    .map(([into, rows]) => `INSERT ${into}t (a, b) VALUES ${rows}`),
  fc.tuple(runCond).map(([c]) => `INSERT INTO t (a, b, s) SELECT a, b, s FROM u WHERE ${c.replace(/^NOT /, "")}`),
  pick(
    "INSERT INTO t (a) (SELECT a FROM u) UNION (SELECT 9)",
    "INSERT t DEFAULT VALUES",
    "INSERT INTO u (a) OUTPUT inserted.a VALUES (42)",
  ),
  fc
    .tuple(
      list(
        fc.tuple(pick("a", "b", "c"), pick("=", "+=", "*="), intValue).map(([c, o, v]) => `${c} ${o} ${v}`),
        2,
      ),
      runCond,
    )
    .filter(([set]) => !/\b(\w) .*\b\1 [=+*]/.test(set))
    .map(([set, c]) => `UPDATE t SET ${set} WHERE ${c}`),
  pick(
    "UPDATE t SET s = 'zz', d = DEFAULT WHERE a = 2",
    "UPDATE u SET b = NULL OUTPUT deleted.b, inserted.b WHERE a > 1",
  ),
  fc.tuple(pick("", "FROM "), runCond).map(([f, c]) => `DELETE ${f}t WHERE ${c}`),
  pick("DELETE u OUTPUT deleted.a, deleted.s", "DELETE FROM t WHERE a IN (SELECT a FROM u)", "TRUNCATE TABLE u"),
  pick(
    "MERGE t USING u ON t.a = u.a WHEN MATCHED THEN DELETE;",
    "MERGE INTO u AS x USING (SELECT DISTINCT a FROM t) AS s ON x.a = s.a WHEN NOT MATCHED BY TARGET THEN INSERT (a) VALUES (s.a) OUTPUT $action, inserted.a;",
    "MERGE u USING (VALUES (1), (9)) s (a) ON u.a = s.a WHEN NOT MATCHED THEN INSERT (a, b) VALUES (s.a, 0) WHEN NOT MATCHED BY SOURCE AND u.b = 0 THEN DELETE;",
    "WITH c AS (SELECT a FROM t WHERE a > 2) DELETE c",
  ),
  runOutput.map((out) => spaced("DELETE t", out, "WHERE a = 5")),
);

/** A DML statement as text. */
export const dml = (options: DmlOptions = {}): fc.Arbitrary<string> => (options.runnable ? runnableDml : generalDml);
