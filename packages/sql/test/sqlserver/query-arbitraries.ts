// Generated queries and views (T5a, T5b) for R1 (property.test.ts) and
// cross-mode.test.ts, and, with `runnable`, for the oracle's query check:
// queries over the fixture table `t` (columns a, b, c int, s varchar(10), d
// datetime2; test/sqlserver/fixtures/oracle-schema.sql) that both servers run,
// built from T3's evaluable expressions. Names include ones a bare spelling
// would misread. Nothing here is `"…"`, so the text reads the same under both
// QUOTED_IDENTIFIER settings.

import fc from "fast-check";
import { condition, expression } from "./arbitraries";

const pick = <T>(...values: T[]) => fc.constantFrom(...values);
const maybe = (arb: fc.Arbitrary<string>) => fc.option(arb, { nil: "" });
const spaced = (...parts: string[]) => parts.filter((p) => p !== "").join(" ");
const list = (arb: fc.Arbitrary<string>, max = 3) =>
  fc.array(arb, { minLength: 1, maxLength: max }).map((xs) => xs.join(", "));

export interface QueryOptions {
  /** Only queries the servers run over the oracle's fixture. */
  runnable?: boolean;
  /** No SQL Server 2022-only form (the WINDOW clause, 2022's expressions). */
  v2019?: boolean;
}

// --- the general generator ---

const tableName = pick("t", "dbo.t", "db..t", ".t", "#t", "##t", "[select]", "[a b]", "status", "[1e3]", "[x]]y]");
const alias = pick("x", "[from]", "status", "loop", "apply", "window", "offset", "[a b]", "[1a]");
const column = pick("a", "b", "x.a", "[from]", "status", "[a b]");
const hint = pick("NOLOCK", "READPAST", "INDEX(ix)", "INDEX = 1", "FORCESEEK (ix (a, b))", "NOEXPAND");

const scalar = expression();
const cond = condition();

const tableSource = fc.oneof(
  fc.tuple(tableName, maybe(alias)).map(([n, a]) => spaced(n, a)),
  fc.tuple(tableName, pick("AS", ""), alias, list(hint)).map(([n, as, a, h]) => spaced(n, as, a, `WITH (${h})`)),
  fc.tuple(tableName, pick("NOLOCK", "TABLOCK"), maybe(alias)).map(([n, h, a]) => spaced(n, `(${h})`, a)),
  fc
    .tuple(pick("f", "dbo.f"), list(fc.oneof(scalar, fc.constant("DEFAULT"))), maybe(alias))
    .map(([n, args, a]) => spaced(`${n}(${args})`, a)),
  fc.tuple(list(scalar, 2), alias).map(([row, a]) => `(VALUES (${row})) ${a}`),
  fc.constant("@tv AS v"),
  // T5b: FOR SYSTEM_TIME before the alias, TABLESAMPLE after it, row sources.
  fc
    .tuple(
      tableName,
      pick(
        "FOR SYSTEM_TIME ALL",
        "FOR SYSTEM_TIME AS OF '2020-01-01'",
        "FOR SYSTEM_TIME BETWEEN @a AND {d '2021-01-01'}",
        "",
      ),
      maybe(alias),
      pick("TABLESAMPLE (10)", "TABLESAMPLE SYSTEM (5 ROWS) REPEATABLE (1)", "TABLESAMPLE (1 PERCENT)", ""),
      maybe(list(hint).map((h) => `WITH (${h})`)),
    )
    .map((parts) => spaced(...parts)),
  fc
    .tuple(
      scalar,
      maybe(pick("'$.a'", "N'$'")),
      maybe(pick("WITH (a int '$.a', [b c] nvarchar(max) AS JSON)", "WITH (a int)")),
      maybe(alias),
    )
    .map(([j, p, w, a]) => spaced(`OPENJSON(${j}${p === "" ? "" : `, ${p}`})`, w, a)),
  pick(
    "OPENXML(@d, '/a', 1) WITH (a int '@a') x",
    "OPENQUERY(srv, 'SELECT 1') q",
    "OPENROWSET(BULK 'f', SINGLE_CLOB) r",
    "CONTAINSTABLE(t, (a, b), 'x', LANGUAGE 1033, 5) k",
    "FREETEXTTABLE(t, *, @s) AS k",
  ),
);

const join = fc.tuple(
  pick(
    "JOIN",
    "INNER JOIN",
    "LEFT JOIN",
    "LEFT OUTER JOIN",
    "RIGHT HASH JOIN",
    "FULL OUTER MERGE JOIN",
    "INNER LOOP JOIN",
  ),
  tableSource,
  cond,
);

const pivot = pick(
  "PIVOT (SUM(a) FOR b IN ([1], [2])) p",
  "PIVOT (dbo.agg(a, x.b) FOR [from] IN (x.y, [select])) AS [pivot]",
  "UNPIVOT (v FOR n IN (a, [b c])) AS u",
);

const from = fc.oneof(
  { weight: 3, arbitrary: tableSource },
  fc.tuple(tableSource, fc.array(pivot, { minLength: 1, maxLength: 2 })).map(([t, ps]) => [t, ...ps].join(" ")),
  fc
    .tuple(tableSource, pick("LEFT OUTER JOIN", "JOIN", "RIGHT LOOP JOIN"), tableSource, cond)
    .map(([l, j, r, c]) => `{oj ${l} ${j} ${r} ON ${c}}`),
  fc
    .tuple(tableSource, fc.array(join, { minLength: 1, maxLength: 3 }))
    .map(([first, js]) => [first, ...js.map(([j, t, c]) => `${j} ${t} ON ${c}`)].join(" ")),
  fc.tuple(tableSource, pick("CROSS APPLY", "OUTER APPLY"), tableSource).map(([l, a, r]) => `${l} ${a} ${r}`),
  fc.tuple(tableSource, tableSource, cond).map(([a, b, c]) => `(${a} JOIN ${b} ON ${c})`),
  fc.tuple(tableSource, tableSource).map(([a, b]) => `${a}, ${b}`),
);

const selectItem = fc.oneof(
  { weight: 3, arbitrary: scalar },
  fc.tuple(scalar, pick("AS", ""), alias).map(([e, as, a]) => spaced(e, as, a)),
  fc.tuple(alias, scalar).map(([a, e]) => `${a} = ${e}`),
  pick("*", "x.*"),
);

const groupBy = fc.oneof(
  list(column).map((c) => `GROUP BY ${c}`),
  list(column).map((c) => `GROUP BY ${c} WITH ROLLUP`),
  fc.tuple(list(column, 2), list(column, 2)).map(([a, b]) => `GROUP BY ROLLUP(${a}, (${b})), CUBE(${a})`),
  list(column, 2).map((c) => `GROUP BY GROUPING SETS ((${c}), (), ${c})`),
  fc.constant("GROUP BY ()"),
);

const generalSelect = (v2019: boolean): fc.Arbitrary<string> =>
  fc
    .tuple(
      pick("", "DISTINCT", "ALL"),
      maybe(pick("TOP 5", "TOP (5)", "TOP (5) PERCENT", "TOP 1.5 PERCENT")),
      list(selectItem),
      maybe(from.map((f) => `FROM ${f}`)),
      maybe(cond.map((c) => `WHERE ${c}`)),
      maybe(groupBy),
      maybe(cond.map((c) => `HAVING ${c}`)),
      v2019 ? fc.constant("") : maybe(pick("WINDOW w AS (PARTITION BY a)", "WINDOW w AS (), v AS (w ORDER BY b)")),
    )
    .map((parts) => spaced("SELECT", ...parts));

const orderTail = fc.oneof(
  list(column).map((c) => `ORDER BY ${c}`),
  fc
    .tuple(list(column), pick("1", "(1 + 1)"), pick("ROW", "ROWS"))
    .map(([c, n, r]) => `ORDER BY ${c} OFFSET ${n} ${r}`),
  fc
    .tuple(list(column), pick("FIRST", "NEXT"), pick("ROW", "ROWS"))
    .map(([c, f, r]) => `ORDER BY ${c} OFFSET 0 ROWS FETCH ${f} 2 ${r} ONLY`),
);

const generalQuery = (v2019: boolean): fc.Arbitrary<string> => {
  const select = generalSelect(v2019);
  const setOp = fc
    .tuple(
      select,
      pick("UNION", "UNION ALL", "EXCEPT", "INTERSECT"),
      fc.oneof(
        select,
        select.map((s) => `(${s})`),
      ),
    )
    .map(([l, o, r]) => `${l} ${o} ${r}`);
  const body = fc.oneof({ weight: 3, arbitrary: select }, setOp);
  // T5b: FOR and OPTION end a statement's whole query, in either order.
  const forClause = pick(
    "FOR XML RAW",
    "FOR XML PATH(''), TYPE, ROOT('r')",
    "FOR XML AUTO, ELEMENTS XSINIL, XMLSCHEMA",
    "FOR JSON PATH, INCLUDE_NULL_VALUES",
    "FOR JSON AUTO, WITHOUT_ARRAY_WRAPPER",
    "FOR BROWSE",
  );
  const option = pick(
    "OPTION (RECOMPILE)",
    "OPTION (MAXDOP 1, HASH GROUP)",
    "OPTION (OPTIMIZE FOR (@p = 1, @q UNKNOWN))",
  );
  const tailClauses = fc.oneof(
    { weight: 3, arbitrary: fc.constant("") },
    forClause,
    option,
    fc.tuple(forClause, option).map(([f, o]) => `${f} ${o}`),
    fc.tuple(option, forClause).map(([o, f]) => `${o} ${f}`),
  );
  const namespaces = pick("XMLNAMESPACES ('urn:a' AS a)", "XMLNAMESPACES (DEFAULT 'urn:b', 'urn:c' AS [c])");
  const cte = fc
    .tuple(pick("c", "[select]", "d"), maybe(pick("(a)", "(a, [b c])")), select)
    .map(([n, cols, q]) => spaced(n, cols, `AS (${q})`));
  return (
    fc
      .tuple(maybe(namespaces), maybe(list(cte, 2)), body, maybe(orderTail), tailClauses)
      .map(([n, c, b, o, t]) => {
        const items = [n, c].filter((x) => x !== "");
        return spaced(items.length > 0 ? `WITH ${items.join(", ")}` : "", b, o, t);
      })
      // TOP and OFFSET don't mix (10741); TOP … WITH TIES isn't generated.
      .filter((text) => !(/\bTOP\b/.test(text) && /\bOFFSET\b/.test(text)))
      // Two CTEs of one name are the servers' check (252), and the parser's own.
      .filter((text) => !/WITH (\S+) .* AS \(.*\), \1 /.test(text))
  );
};

const view = (v2019: boolean): fc.Arbitrary<string> =>
  fc
    .tuple(
      pick("CREATE VIEW", "CREATE OR ALTER VIEW", "ALTER VIEW"),
      pick("v", "dbo.v", "[select]", "[v w]"),
      maybe(pick("(x)", "([from], y)")),
      maybe(pick("WITH SCHEMABINDING", "WITH ENCRYPTION, VIEW_METADATA")),
      generalSelect(v2019),
      maybe(fc.constant("WITH CHECK OPTION")),
    )
    .map(([head, n, cols, opts, q, check]) => spaced(head, n, cols, opts, "AS", q, check));

// --- the runnable generator (the oracle's fixture) ---

/**
 * A SELECT over the fixture; `single` gives it one column (a set operation's
 * operand); `ordered` leaves out DISTINCT, so an ORDER BY may name columns
 * outside the list (145 with DISTINCT).
 */
const runnableSelect = (v2019: boolean, single = false, ordered = false): fc.Arbitrary<string> => {
  const e = expression({ evaluable: true, v2019 });
  const c = condition({ evaluable: true, v2019 });
  const item = fc.tuple(e, fc.nat(99)).map(([x, i]) => `${x} AS c${i}`);
  return fc
    .tuple(
      ordered ? fc.constant("") : pick("", "DISTINCT"),
      single ? item : list(item),
      pick("t", "t AS x", "t WITH (NOLOCK)", "(SELECT a, b, c, s, d FROM t) AS x", "u"),
      maybe(c.map((w) => `WHERE ${w}`)),
      maybe(
        pick(
          "WHERE a IN (SELECT b FROM u)",
          "WHERE EXISTS (SELECT 1 FROM u WHERE u.a = 1)",
          "WHERE a > ALL (SELECT b FROM u WHERE b < 0)",
        ),
      ),
    )
    .map(([q, items, src, where, sub]) => spaced("SELECT", q, items, `FROM ${src}`, where !== "" ? where : sub));
};

const runnableQuery = (v2019: boolean): fc.Arbitrary<string> => {
  const select = runnableSelect(v2019);
  const ordered = runnableSelect(v2019, false, true);
  // Set operation operands of one column each, so the column counts match.
  const one = runnableSelect(v2019, true);
  return fc.oneof(
    { weight: 3, arbitrary: select },
    ordered.map((s) => `${s} ORDER BY a, b, c, s, d`),
    fc
      .tuple(pick("TOP (3)", "TOP 2", "TOP (50) PERCENT", "TOP (2) WITH TIES"), ordered)
      .map(([top, s]) => `${s.replace(/^SELECT/, `SELECT ${top}`)} ORDER BY a, b`),
    ordered.map((s) => `${s} ORDER BY a, b, c OFFSET 1 ROWS FETCH NEXT 2 ROWS ONLY`),
    // T5b, the forms that run deterministically over the fixture.
    ordered.map((s) => `${s} ORDER BY a, b, c, s, d FOR JSON PATH, INCLUDE_NULL_VALUES`),
    ordered.map((s) => `${s} ORDER BY a, b, c, s, d FOR XML RAW, ELEMENTS XSINIL`),
    select.map((s) => `${s} OPTION (RECOMPILE, MAXDOP 1)`),
    pick(
      "SELECT * FROM (SELECT a, b, c FROM t) d PIVOT (SUM(c) FOR b IN ([1], [2], [5])) AS p",
      "SELECT * FROM (SELECT a, b, c FROM u) d PIVOT (MAX(a) FOR c IN ([0], [3], [6])) p",
      "SELECT * FROM (SELECT a, b, c FROM t) d UNPIVOT (v FOR n IN (b, c)) AS q",
      "SELECT t.a, u.b FROM {oj t LEFT OUTER JOIN u ON t.a = u.a}",
      "SELECT * FROM {oj t FULL OUTER JOIN u ON t.a = u.a LEFT JOIN vt ON vt.a = t.a}",
      `SELECT * FROM OPENJSON(N'[{"a": 1, "s": "x"}, {"a": 2}]') WITH (a int '$.a', s varchar(9) '$.s') j`,
      "SELECT t.a, j.[value] FROM t CROSS APPLY OPENJSON(N'[1, 2]') j",
    ),
    fc.tuple(one, pick("UNION", "UNION ALL", "EXCEPT", "INTERSECT"), one).map(([l, o, r]) => `${l} ${o} ${r}`),
    one.map((s) => `WITH q AS (${s}) SELECT * FROM q`),
  );
};

/** A query (or, unless `runnable`, a view) as text. */
export const query = (options: QueryOptions = {}): fc.Arbitrary<string> =>
  options.runnable
    ? runnableQuery(options.v2019 ?? false)
    : fc.oneof({ weight: 4, arbitrary: generalQuery(options.v2019 ?? false) }, view(options.v2019 ?? false));
