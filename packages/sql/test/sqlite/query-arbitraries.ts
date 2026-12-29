// Generated SQLite query text for the property test (R1): SELECT with every
// clause, compounds, VALUES, WITH, FROM with every join kind, table functions,
// subqueries and parentheses, windows and frames, and subqueries in
// expressions, valid by construction (no parse-time check fires: ON and USING
// only after a join, valid join words and frames, ORDER BY and LIMIT only at a
// query's end after a SELECT, no DISTINCT in a window call). Names come in
// every quote style and as fallback keywords; the window words (OVER, FILTER,
// WINDOW), whose meaning depends on the tokens around them, are left to the
// oracle rows (query-rows.ts).

import fc from "fast-check";
import { expression } from "./arbitraries";

const names = fc.constantFrom("a", "b2", "_x", "abort", "key", "replace", '"order"', "[left]", "`a``b`", '"1x"');
const aliases = fc.oneof(
  names.map((n) => ` AS ${n}`),
  fc.constantFrom(" x", " y2", " 'z'", ' "w w"', " key"),
);
const maybe = (arb: fc.Arbitrary<string>) => fc.oneof(fc.constant(""), arb);
const list = (arb: fc.Arbitrary<string>, max = 2) =>
  fc.array(arb, { minLength: 1, maxLength: max }).map((xs) => xs.join(", "));

const JOINS = [
  ",",
  " JOIN",
  " INNER JOIN",
  " CROSS JOIN",
  " LEFT JOIN",
  " LEFT OUTER JOIN",
  " RIGHT JOIN",
  " FULL OUTER JOIN",
  " NATURAL JOIN",
  " natural left join",
];

const frameBound = (end: boolean, e: fc.Arbitrary<string>) =>
  fc.oneof(
    fc.constant(end ? "UNBOUNDED FOLLOWING" : "UNBOUNDED PRECEDING"),
    fc.constant("CURRENT ROW"),
    e.map((x) => `(${x}) PRECEDING`),
  );

/** A frame SQLite takes: its start never FOLLOWING, so no end comes before it. */
const frame = (e: fc.Arbitrary<string>) =>
  fc
    .tuple(
      fc.constantFrom("ROWS", "RANGE", "GROUPS"),
      fc.oneof(
        frameBound(false, e),
        fc
          .tuple(
            frameBound(false, e),
            fc.oneof(
              frameBound(true, e),
              e.map((x) => `(${x}) FOLLOWING`),
            ),
          )
          .filter(([s, t]) => !(s === "CURRENT ROW" && t.endsWith("PRECEDING")))
          .map(([s, t]) => `BETWEEN ${s} AND ${t}`),
      ),
      maybe(fc.constantFrom(" EXCLUDE NO OTHERS", " EXCLUDE CURRENT ROW", " EXCLUDE GROUP", " EXCLUDE TIES")),
    )
    .map(([unit, bounds, exclude]) => `${unit} ${bounds}${exclude}`);

const windowSpec = (e: fc.Arbitrary<string>) =>
  fc
    .tuple(
      maybe(list(e, 2).map((x) => `PARTITION BY ${x}`)),
      maybe(list(e, 2).map((x) => `ORDER BY ${x}`)),
      maybe(frame(e)),
    )
    .map((parts) => `(${parts.filter((p) => p !== "").join(" ")})`);

/** A query of nesting depth at most `depth`. */
export const query = (depth = 1): fc.Arbitrary<string> => {
  const e = expression();
  const sub = depth > 0 ? query(depth - 1) : fc.constant("SELECT 1");
  // An expression, or one with a subquery in it.
  const ex = fc.oneof(
    { weight: 6, arbitrary: e },
    { weight: 1, arbitrary: sub.map((q) => `(${q})`) },
    { weight: 1, arbitrary: sub.map((q) => `EXISTS (${q})`) },
    { weight: 1, arbitrary: fc.tuple(e, sub).map(([x, q]) => `(${x}) NOT IN (${q})`) },
  );
  const call = fc.oneof(
    fc.constant("count(*)"),
    e.map((x) => `sum(${x})`),
    fc.tuple(e, e).map(([x, y]) => `max(${x}) FILTER (WHERE ${y})`),
  );
  const windowed = fc.tuple(call, fc.oneof(fc.constant("w"), windowSpec(e))).map(([c, o]) => `${c} OVER ${o}`);
  const item = fc.oneof(
    { weight: 1, arbitrary: fc.constantFrom("*", "t.*", "'t'.*") },
    { weight: 6, arbitrary: fc.tuple(ex, maybe(aliases)).map(([x, a]) => `${x}${a}`) },
    { weight: 1, arbitrary: fc.tuple(windowed, maybe(aliases)).map(([x, a]) => `${x}${a}`) },
  );
  const tableRef = fc.oneof(
    {
      weight: 4,
      arbitrary: fc
        .tuple(
          fc.oneof(
            names,
            names.map((n) => `main.${n}`),
          ),
          maybe(aliases),
          maybe(fc.constantFrom(" INDEXED BY ti", " NOT INDEXED")),
        )
        .map((p) => p.join("")),
    },
    { weight: 1, arbitrary: fc.tuple(list(e, 2), maybe(aliases)).map(([args, a]) => `json_each(${args})${a}`) },
    { weight: 1, arbitrary: fc.tuple(sub, maybe(aliases)).map(([q, a]) => `(${q})${a}`) },
    { weight: 1, arbitrary: fc.tuple(names, names, maybe(aliases)).map(([x, y, a]) => `(${x}, ${y})${a}`) },
  );
  const joined = fc.tuple(
    fc.constantFrom(...JOINS),
    tableRef,
    maybe(
      fc.oneof(
        e.map((x) => ` ON ${x}`),
        names.map((n) => ` USING (${n})`),
      ),
    ),
  );
  const from = fc
    .tuple(tableRef, fc.array(joined, { maxLength: 2 }))
    .map(([first, rest]) =>
      [first, ...rest.map(([j, r, on]) => `${j} ${r}${j.includes("NATURAL") || j.includes("natural") ? "" : on}`)].join(
        "",
      ),
    );
  const select = fc
    .tuple(
      fc.constantFrom("SELECT", "SELECT DISTINCT", "SELECT ALL"),
      list(item),
      maybe(from.map((f) => ` FROM ${f}`)),
      maybe(ex.map((x) => ` WHERE ${x}`)),
      maybe(fc.tuple(list(e, 2), maybe(e.map((x) => ` HAVING ${x}`))).map(([g, h]) => ` GROUP BY ${g}${h}`)),
      maybe(windowSpec(e).map((s) => ` WINDOW w AS ${s}`)),
    )
    .map(([head, items, ...clauses]) => {
      // A windowed item names `w`: give it the clause when it hasn't one.
      const text = `${head} ${items}${clauses.join("")}`;
      return / OVER w\b/.test(text) && !text.includes(" WINDOW w AS ") ? `${text} WINDOW w AS ()` : text;
    });
  const values = fc
    .array(list(e, 2), { minLength: 1, maxLength: 2 })
    .map((rows) => `VALUES ${rows.map((r) => `(${r})`).join(", ")}`);
  const one = fc.oneof(
    { weight: 4, arbitrary: select.map((text) => ({ text, values: false })) },
    { weight: 1, arbitrary: values.map((text) => ({ text, values: true })) },
  );
  const op = fc.constantFrom(" UNION ", " UNION ALL ", " INTERSECT ", " EXCEPT ");
  const body = fc.tuple(one, fc.array(fc.tuple(op, one), { maxLength: 1 })).map(([first, rest]) => ({
    text: first.text + rest.map(([o, s]) => o + s.text).join(""),
    // ORDER BY and LIMIT follow only a SELECT: VALUES takes neither.
    endsInValues: (rest.length > 0 ? rest[rest.length - 1]![1] : first).values,
  }));
  const limit = fc.oneof(
    e.map((x) => ` LIMIT ${x}`),
    fc.tuple(e, e).map(([x, y]) => ` LIMIT ${x} OFFSET ${y}`),
    fc.tuple(e, e).map(([x, y]) => ` LIMIT ${x}, ${y}`),
  );
  const tail = fc.tuple(maybe(list(e, 2).map((x) => ` ORDER BY ${x}`)), maybe(limit));
  const cte = fc
    .tuple(
      names,
      fc.constantFrom("", " (a, b)"),
      fc.constantFrom(" AS ", " AS MATERIALIZED ", " AS NOT MATERIALIZED "),
      sub,
    )
    .map(([n, c, as, q]) => `${n}${c}${as}(${q})`);
  const withClause = maybe(
    fc.tuple(fc.constantFrom("WITH ", "WITH RECURSIVE "), list(cte, 2)).map(([w, ctes]) => `${w}${ctes} `),
  );
  return fc
    .tuple(withClause, body, tail)
    .map(([w, b, [order, lim]]) => `${w}${b.text}${b.endsInValues ? "" : order + lim}`);
};
