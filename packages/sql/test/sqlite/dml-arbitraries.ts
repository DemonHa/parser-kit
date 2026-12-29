// Generated SQLite DML and trigger text for the property test (R1): INSERT and
// REPLACE (conflict forms, aliases, columns, VALUES, queries, DEFAULT VALUES,
// upsert chains, RETURNING), UPDATE (OR, aliases, INDEXED BY, row-value SET,
// FROM, WHERE, RETURNING), DELETE, WITH before each, and CREATE TRIGGER with
// body steps, valid by construction (no parse-time check fires: an upsert
// follows VALUES or a SELECT ending in WHERE, a SET list's value has its size,
// a trigger body has no parameter, qualified target, INDEXED BY, RETURNING,
// DEFAULT VALUES or WITH before a step). Over query-arbitraries.ts and
// arbitraries.ts.

import fc from "fast-check";
import { expression } from "./arbitraries";
import { query } from "./query-arbitraries";

const names = fc.constantFrom("a", "b2", "_x", "abort", "key", "replace", '"order"', "[left]", "`a``b`", '"1x"');
const maybe = (arb: fc.Arbitrary<string>) => fc.oneof(fc.constant(""), arb);
const list = (arb: fc.Arbitrary<string>, max = 3) =>
  fc.array(arb, { minLength: 1, maxLength: max }).map((xs) => xs.join(", "));
const conflict = fc.constantFrom("ROLLBACK", "ABORT", "REPLACE", "FAIL", "IGNORE");

/** Text with no parameter (a trigger refuses them): parameter characters outside strings are left out. */
const noParameters = (arb: fc.Arbitrary<string>) => arb.filter((text) => !/[?:@$#]/.test(text.replace(/'[^']*'/g, "")));

const e = expression();
const table = fc.oneof(
  names,
  names.map((n) => `main.${n}`),
);

const assignment = fc.oneof(
  fc.tuple(names, e).map(([n, x]) => `${n} = ${x}`),
  fc.tuple(names, e).map(([n, x]) => `${n} == ${x}`),
  fc.array(fc.tuple(names, e), { minLength: 1, maxLength: 3 }).map((pairs) =>
    pairs.length === 1
      ? // `x IS NULL` is one term even when x is a row value, which would count its own size.
        `(${pairs[0]![0]}) = ${pairs[0]![1]} IS NULL`
      : `(${pairs.map(([n]) => n).join(", ")}) = (${pairs.map(([, x]) => x).join(", ")})`,
  ),
  fc.tuple(names, names).map(([a, b]) => `(${a}, ${b}) = (SELECT 1, 2)`),
);
const setList = list(assignment);
const returning = fc.oneof(
  fc.constant(" RETURNING *"),
  list(fc.tuple(e, maybe(names.map((n) => ` AS ${n}`))).map(([x, a]) => `${x}${a}`)).map((l) => ` RETURNING ${l}`),
);
const upsertTarget = fc
  .tuple(
    list(fc.tuple(names, fc.constantFrom("", " ASC", " DESC", " COLLATE nocase")).map(([n, d]) => `${n}${d}`)),
    maybe(e.map((x) => ` WHERE ${x}`)),
  )
  .map(([cols, w]) => ` (${cols})${w}`);
const upsertAction = fc.oneof(
  fc.constant(" DO NOTHING"),
  fc.tuple(setList, maybe(e.map((x) => ` WHERE ${x}`))).map(([s, w]) => ` DO UPDATE SET ${s}${w}`),
);
/** A chain: every upsert but the last has a target. */
const upserts = fc
  .tuple(fc.array(fc.tuple(upsertTarget, upsertAction), { maxLength: 2 }), maybe(upsertTarget), upsertAction)
  .map(([firsts, lastTarget, lastAction]) =>
    [...firsts.map(([t, a]) => ` ON CONFLICT${t}${a}`), ` ON CONFLICT${lastTarget}${lastAction}`].join(""),
  );
const values = list(
  list(e).map((row) => `(${row})`),
  2,
).map((rows) => `VALUES ${rows}`);
/** A source an upsert may follow: VALUES, or a SELECT ending in WHERE (an ON after FROM would be the join's). */
const upsertSource = fc.oneof(
  values,
  fc.tuple(query(), e).map(([q, w]) => `SELECT * FROM (${q}) WHERE ${w}`),
);

const insert = (trigger: boolean) =>
  fc
    .tuple(
      fc.oneof(
        fc.constant("INSERT"),
        fc.constant("REPLACE"),
        conflict.map((c) => `INSERT OR ${c}`),
      ),
      trigger ? names : table,
      trigger ? fc.constant("") : maybe(names.map((n) => ` AS ${n}`)),
      maybe(list(names).map((l) => ` (${l})`)),
      fc.oneof(
        ...(trigger ? [] : [fc.constant(" DEFAULT VALUES")]),
        query().map((q) => ` ${q}`),
        fc.tuple(upsertSource, upserts).map(([s, u]) => ` ${s}${u}`),
      ),
      trigger ? fc.constant("") : maybe(returning),
    )
    .map(([verb, t, alias, cols, source, ret]) => `${verb} INTO ${t}${alias}${cols}${source}${ret}`);

const update = (trigger: boolean) =>
  fc
    .tuple(
      maybe(conflict.map((c) => ` OR ${c}`)),
      trigger ? names : table,
      trigger ? fc.constant("") : maybe(names.map((n) => ` AS ${n}`)),
      trigger
        ? fc.constant("")
        : maybe(
            fc.oneof(
              fc.constant(" NOT INDEXED"),
              names.map((n) => ` INDEXED BY ${n}`),
            ),
          ),
      setList,
      maybe(query().map((q) => ` FROM (${q})`)),
      maybe(e.map((x) => ` WHERE ${x}`)),
      trigger ? fc.constant("") : maybe(returning),
    )
    .map(
      ([or, t, alias, idx, set, from, where, ret]) => `UPDATE${or} ${t}${alias}${idx} SET ${set}${from}${where}${ret}`,
    );

const del = (trigger: boolean) =>
  fc
    .tuple(
      trigger ? names : table,
      trigger ? fc.constant("") : maybe(names.map((n) => ` AS ${n}`)),
      trigger
        ? fc.constant("")
        : maybe(
            fc.oneof(
              fc.constant(" NOT INDEXED"),
              names.map((n) => ` INDEXED BY ${n}`),
            ),
          ),
      maybe(e.map((x) => ` WHERE ${x}`)),
      trigger ? fc.constant("") : maybe(returning),
    )
    .map(([t, alias, idx, where, ret]) => `DELETE FROM ${t}${alias}${idx}${where}${ret}`);

const withClause = query().map((q) => `WITH c AS (${q}) `);

/** An INSERT, REPLACE, UPDATE or DELETE, maybe after WITH. */
export const dmlStatement = (): fc.Arbitrary<string> =>
  fc.tuple(maybe(withClause), fc.oneof(insert(false), update(false), del(false))).map(([w, s]) => `${w}${s}`);

/** A CREATE TRIGGER with one to three steps. */
export const triggerStatement = (): fc.Arbitrary<string> =>
  noParameters(
    fc
      .tuple(
        fc.constantFrom("", "TEMP ", "TEMPORARY "),
        maybe(fc.constant("IF NOT EXISTS ")),
        names,
        fc.constantFrom("", " BEFORE", " AFTER", " INSTEAD OF"),
        fc.oneof(
          fc.constantFrom(" INSERT", " DELETE", " UPDATE"),
          list(names).map((l) => ` UPDATE OF ${l}`),
        ),
        table,
        maybe(fc.constant(" FOR EACH ROW")),
        maybe(e.map((x) => ` WHEN ${x}`)),
        fc.array(fc.oneof(query(), insert(true), update(true), del(true)), { minLength: 1, maxLength: 3 }),
      )
      .map(
        ([temp, ifNot, name, timing, event, t, each, when, steps]) =>
          `CREATE ${temp}TRIGGER ${ifNot}${name}${timing}${event} ON ${t}${each}${when} BEGIN ${steps.map((s) => `${s}; `).join("")}END`,
      ),
  );
