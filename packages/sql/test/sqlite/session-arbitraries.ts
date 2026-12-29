// Generated SQLite session statements for the property test (R1): PRAGMA in
// every value form, transactions and savepoints with their optional words,
// ATTACH / DETACH over generated expressions, VACUUM, ANALYZE, REINDEX, and
// EXPLAIN [QUERY PLAN] over any of them or a generated DDL statement. Valid by
// construction, with names in every quote style and as keywords the slot
// takes (SAVEPOINT after SAVEPOINT, ON / DELETE / DEFAULT as PRAGMA values).

import fc from "fast-check";
import { expression } from "./arbitraries";
import { ddlStatement } from "./table-arbitraries";

const names = fc.constantFrom("a", "b2", "_x", "abort", "key", "temp", '"order"', "[left]", "`a``b`", "'s'", '"1x"');
const qualified = fc.oneof(
  names,
  fc.tuple(names, names).map(([a, b]) => `${a}.${b}`),
);
const opt = (arb: fc.Arbitrary<string>) => fc.oneof(fc.constant(""), arb);

const pragmaValue = fc.oneof(
  fc
    .tuple(fc.constantFrom("", "+", "-", "- "), fc.constantFrom("0", "1", "1.5", "1.", ".5", "1e5", "0x10"))
    .map(([sign, n]) => `${sign}${n}`),
  names,
  fc.constantFrom("on", "off", "delete", "default", "yes", "'wal'"),
);
const pragma = fc
  .tuple(qualified, fc.constantFrom("", "=", "==", "()"), pragmaValue)
  .map(([name, form, value]) =>
    form === "" ? `pragma ${name}` : form === "()" ? `pragma ${name}(${value})` : `pragma ${name} ${form} ${value}`,
  );

const transOpt = opt(fc.tuple(fc.constant(" transaction"), opt(names.map((n) => ` ${n}`))).map(([t, n]) => t + n));
const savepointName = fc.oneof(
  names,
  fc.constant("savepoint savepoint"),
  names.map((n) => `savepoint ${n}`),
);
const transaction = fc.oneof(
  fc
    .tuple(opt(fc.constantFrom(" deferred", " immediate", " exclusive")), transOpt)
    .map(([mode, rest]) => `begin${mode}${rest}`),
  fc.tuple(fc.constantFrom("commit", "end"), transOpt).map(([w, rest]) => w + rest),
  fc.tuple(transOpt, opt(savepointName.map((s) => ` to ${s}`))).map(([rest, to]) => `rollback${rest}${to}`),
  fc.oneof(names, fc.constant("savepoint")).map((n) => `savepoint ${n}`),
  savepointName.map((s) => `release ${s}`),
);

const expr = expression();
const attach = fc.oneof(
  fc
    .tuple(fc.constantFrom("", " database"), expr, expr, opt(expr.map((k) => ` key ${k}`)))
    .map(([db, file, schema, key]) => `attach${db} ${file} as ${schema}${key}`),
  fc.tuple(fc.constantFrom("", " database"), expr).map(([db, schema]) => `detach${db} ${schema}`),
);

const maintenance = fc.oneof(
  fc.tuple(opt(names.map((n) => ` ${n}`)), opt(expr.map((e) => ` into ${e}`))).map(([s, into]) => `vacuum${s}${into}`),
  fc.tuple(fc.constantFrom("analyze", "reindex"), opt(qualified.map((n) => ` ${n}`))).map(([w, n]) => w + n),
);

const plain = fc.oneof(pragma, transaction, attach, maintenance);

/** A session statement, or an EXPLAIN of one or of a DDL statement. */
export const sessionStatement = (): fc.Arbitrary<string> =>
  fc.oneof(
    { weight: 4, arbitrary: plain },
    {
      weight: 1,
      arbitrary: fc
        .tuple(fc.constantFrom("explain ", "explain query plan "), fc.oneof(plain, ddlStatement()))
        .map(([prefix, s]) => prefix + s),
    },
  );
