// fast-check generators of SQL Server expression text: scalar expressions and
// search conditions, kept apart (T-SQL has no booleans). Each piece carries its
// level (src/sqlserver/print/levels.ts, the grammar's ladder), and an operand
// below its position's level is parenthesised here, by the generator's own
// rules, so a printer or a grammar that reads a level differently is caught by
// the round trip (R1) rather than agreed with. Operands are also parenthesised
// at random, which puts prefixes at the right edge of left operands
// (`(a * -b) % c`), the case the printer's right-edge rule exists for.
//
// `evaluable` builds the expressions the oracle evaluates on the servers:
// numbers and the names `a`, `b`, `c` (bound to 7, 2, 3), the string `s` and
// the datetime2 `d`, no variables and only deterministic calls. `v2019` leaves
// out 2022-only forms (shifts, IS DISTINCT FROM).

import fc from "fast-check";
import { LEVEL } from "../../src/sqlserver/print/levels";

interface Piece {
  t: string;
  level: number;
  /** A prefix `+` / `-` / `~` at the top. */
  prefix?: true;
  /** Its rightmost path ends in a prefix `+` or `-`, whose operand would run on over `*`. */
  signTail?: true;
}

const atom = (t: string): Piece => ({ t, level: LEVEL.primary });
const wrapped = (p: Piece): Piece => ({ t: `(${p.t})`, level: LEVEL.primary });
/** `p` where an operand that needs `min` starts. */
const at = (p: Piece, min: number): string =>
  p.level >= min || (p.prefix && p.level >= LEVEL.additive) ? p.t : `(${p.t})`;
/** `p` as a left operand at `min`, an operator of level `next` after it. */
const left = (p: Piece, min: number, next: number): string =>
  p.level < min || (next >= LEVEL.multiplicative && p.signTail) ? `(${p.t})` : p.t;

export interface ExpressionOptions {
  /** Only what the servers can evaluate, bound by the oracle's derived table. */
  evaluable?: boolean;
  /** Leave out what SQL Server 2019 doesn't read. */
  v2019?: boolean;
}

const build = ({ evaluable = false, v2019 = false }: ExpressionOptions) => {
  const numbers = ["1", "2", "7", "0", "10", "1.5", ".5", "5.", "1e1", "$2", "$-3", "0x0F"];
  const names = evaluable ? ["a", "b", "c"] : ["a", "t.b", "[c d]", "db..x", "[select]", "#t.y", "@v", "@@ROWCOUNT"];
  const strings = evaluable ? ["s", "'ab'", "N'x'", "''", "'it''s'"] : ["'ab'", "N'x'", "''", "'it''s'", "s"];

  const leaf: fc.Arbitrary<Piece> = fc.oneof(
    { weight: 4, arbitrary: fc.constantFrom(...numbers).map(atom) },
    { weight: 4, arbitrary: fc.constantFrom(...names).map(atom) },
    { weight: 1, arbitrary: fc.constant(atom("NULL")) },
  );
  const stringLeaf = fc.constantFrom(...strings).map(atom);

  const SCALAR_OPS: readonly (readonly [string, number])[] = [
    ["+", LEVEL.additive],
    ["-", LEVEL.additive],
    ["&", LEVEL.additive],
    ["|", LEVEL.additive],
    ["^", LEVEL.additive],
    ...(v2019 ? [] : ([["<<", LEVEL.additive]] as const)),
    ["*", LEVEL.multiplicative],
    ["/", LEVEL.multiplicative],
    ["%", LEVEL.multiplicative],
  ];

  const { scalar } = fc.letrec<{ scalar: Piece }>((tie) => {
    const s = () => tie("scalar") as fc.Arbitrary<Piece>;
    const binary = fc.tuple(s(), fc.constantFrom(...SCALAR_OPS), s()).map(([l, [op, level], r]): Piece => {
      const right = at(r, level + 1);
      return {
        t: `${left(l, level, level)} ${op} ${right}`,
        level,
        ...((r.prefix && (r.t.startsWith("-") || r.t.startsWith("+")) && right === r.t) || (right === r.t && r.signTail)
          ? { signTail: true as const }
          : {}),
      };
    });
    const prefix = fc.tuple(fc.constantFrom("-", "+", "~"), s()).map(([op, operand]): Piece => {
      const min = op === "~" ? LEVEL.tilde : LEVEL.multiplicative;
      const inner = at(operand, min);
      const text = `${op}${op === "-" && inner.startsWith("-") ? " " : ""}${inner}`;
      if (op === "~")
        return {
          t: text,
          level: LEVEL.tilde,
          prefix: true,
          ...(inner === operand.t && operand.signTail ? { signTail: true as const } : {}),
        };
      return { t: text, level: LEVEL.additive, prefix: true, signTail: true };
    });
    const call = fc.oneof(
      fc.tuple(s(), s()).map(([x, y]) => atom(`COALESCE(${x.t}, ${y.t})`)),
      fc.tuple(s(), s()).map(([x, y]) => atom(`NULLIF(${x.t}, ${y.t})`)),
      s().map((x) => atom(`ABS(${x.t})`)),
      s().map((x) => atom(`CAST(${x.t} AS decimal(10, 2))`)),
      s().map((x) => atom(`CONVERT(varchar(20), ${x.t})`)),
      fc.tuple(cond(s), s(), s()).map(([c, x, y]) => atom(`IIF(${c.t}, ${x.t}, ${y.t})`)),
      fc.tuple(cond(s), s()).map(([c, x]) => atom(`CASE WHEN ${c.t} THEN ${x.t} END`)),
      fc.tuple(s(), s(), s()).map(([x, y, z]) => atom(`CASE ${x.t} WHEN ${y.t} THEN ${z.t} ELSE 0 END`)),
      stringLeaf.map((x) => ({ t: `${x.t} COLLATE Latin1_General_CS_AS`, level: LEVEL.collate })),
      ...(evaluable ? [] : [s().map((x) => atom(`dbo.f(${x.t})`)), fc.constant(atom("NEXT VALUE FOR s"))]),
      // T3b: windows over leaves (never nested in an aggregate), ordered by a column (a
      // constant ORDER BY item is a run-time error), ODBC, members and statics
      fc
        .tuple(
          fc.constantFrom("SUM", "MAX", "COUNT"),
          leaf,
          fc.constantFrom("a", "b", "c"),
          fc.constantFrom("", " DESC"),
        )
        .map(([fn, x, y, dir]) => atom(`${fn}(${at(x, LEVEL.additive)}) OVER (ORDER BY ${y}${dir})`)),
      fc
        .tuple(leaf, fc.constantFrom("a", "b", "c"))
        .map(([x, y]) => atom(`SUM(${x.t}) OVER (PARTITION BY ${x.t} ORDER BY ${y} ROWS UNBOUNDED PRECEDING)`)),
      fc.constantFrom("a", "b", "c").map((y) => atom(`ROW_NUMBER() OVER (ORDER BY ${y})`)),
      s().map((x) => atom(`{fn ABS(${x.t})}`)),
      stringLeaf.map((x) => atom(`{fn UCASE(${x.t})}`)),
      fc.constant(atom("{d '2020-01-02'}")),
      fc.constant(atom("CAST('<a>5</a>' AS xml).value('(/a)[1]', 'int')")),
      fc.constant(atom("hierarchyid::Parse('/1/').GetLevel()")),
      ...(v2019
        ? []
        : [
            fc.tuple(s(), s()).map(([x, y]) => atom(`JSON_OBJECT('k': ${x.t}, s : ${y.t})`)),
            fc
              .tuple(s(), fc.boolean())
              .map(([x, nulls]) => atom(`JSON_ARRAY(${x.t}, NULL${nulls ? " NULL ON NULL" : ""})`)),
          ]),
      ...(evaluable ? [] : [s().map((x) => atom(`(${x.t}).m(1).p`)), fc.constant(atom("x::y"))]),
    );
    return {
      scalar: fc.oneof(
        { depthSize: "small", withCrossShrink: true },
        { weight: 6, arbitrary: leaf },
        { weight: 1, arbitrary: stringLeaf },
        { weight: 4, arbitrary: binary },
        { weight: 2, arbitrary: prefix },
        { weight: 1, arbitrary: call },
        { weight: 1, arbitrary: s().map(wrapped) },
      ),
    };
  });

  /** A search condition over scalars from `s`. */
  function cond(s: () => fc.Arbitrary<Piece>): fc.Arbitrary<Piece> {
    const comparison = fc.tuple(s(), fc.constantFrom("=", "<>", "!=", "<", ">", "<=", ">=", "!<", "!>"), s()).map(
      ([l, op, r]): Piece => ({
        t: `${at(l, LEVEL.additive)} ${op} ${at(r, LEVEL.additive)}`,
        level: LEVEL.predicate,
      }),
    );
    const predicate = fc.oneof(
      comparison,
      fc.tuple(s(), fc.boolean(), s(), s()).map(
        ([x, not, lo, hi]): Piece => ({
          t: `${at(x, LEVEL.additive)} ${not ? "NOT " : ""}BETWEEN ${lo.t} AND ${hi.t}`,
          level: LEVEL.predicate,
        }),
      ),
      fc.tuple(s(), fc.boolean(), fc.array(s(), { minLength: 1, maxLength: 3 })).map(
        ([x, not, list]): Piece => ({
          t: `${at(x, LEVEL.additive)} ${not ? "NOT " : ""}IN (${list.map((p) => p.t).join(", ")})`,
          level: LEVEL.predicate,
        }),
      ),
      fc.tuple(s(), fc.boolean()).map(
        ([x, not]): Piece => ({
          t: `${at(x, LEVEL.additive)} IS ${not ? "NOT " : ""}NULL`,
          level: LEVEL.predicate,
        }),
      ),
      fc.tuple(stringLeaf, fc.boolean(), stringLeaf).map(
        ([x, not, p]): Piece => ({
          t: `${x.t} ${not ? "NOT " : ""}LIKE ${p.t}`,
          level: LEVEL.predicate,
        }),
      ),
      ...(v2019
        ? []
        : [
            fc.tuple(s(), fc.boolean(), s()).map(
              ([x, not, y]): Piece => ({
                t: `${at(x, LEVEL.additive)} IS ${not ? "NOT " : ""}DISTINCT FROM ${y.t}`,
                level: LEVEL.predicate,
              }),
            ),
          ]),
    );
    return fc.letrec<{ c: Piece }>((tie) => {
      const c = () => tie("c") as fc.Arbitrary<Piece>;
      return {
        c: fc.oneof(
          { depthSize: "small", withCrossShrink: true },
          { weight: 4, arbitrary: predicate },
          {
            weight: 2,
            arbitrary: fc
              .tuple(c(), fc.constantFrom(["OR", LEVEL.or] as const, ["AND", LEVEL.and] as const), c())
              .map(([l, [op, level], r]): Piece => ({ t: `${at(l, level)} ${op} ${at(r, level + 1)}`, level })),
          },
          { weight: 1, arbitrary: c().map((x): Piece => ({ t: `NOT ${at(x, LEVEL.not)}`, level: LEVEL.not })) },
          { weight: 1, arbitrary: c().map(wrapped) },
        ),
      };
    }).c;
  }

  return { scalar, condition: cond(() => scalar) };
};

/** Scalar expression text. */
export const expression = (options: ExpressionOptions = {}): fc.Arbitrary<string> =>
  build(options).scalar.map((p) => p.t);
/** Search condition text. */
export const condition = (options: ExpressionOptions = {}): fc.Arbitrary<string> =>
  build(options).condition.map((p) => p.t);
