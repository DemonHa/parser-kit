// fast-check generators of SQLite expression text, from the grammar's binding
// powers (src/sqlite/grammar.ts `BP`). Each piece carries its head (the
// binding power of its top operator; Infinity for atoms and prefix-led
// pieces), its tail (the lowest binding power an operator after it would need
// to be read into its last operand) and whether a LIKE without ESCAPE ends it.
// An operand is parenthesised here by the same head/tail rules the printer
// follows (print/levels.ts), written again over text rather than trees: R1
// holds both to the parser, and the oracle holds the parser and printer to the
// engines' bytecode, which is what catches a rule both got wrong.
//
// `constants` builds what the oracle evaluates on both engines (§3.3 check
// 2): no names, parameters, CURRENT_* or nondeterministic calls, no row
// values alone, and no function either engine lacks (REGEXP, MATCH).

import fc from "fast-check";
import { BP } from "../../src/sqlite/grammar";

interface Piece {
  t: string;
  head: number;
  tail: number;
  /** A LIKE without ESCAPE ends it: an ESCAPE after it would attach there. */
  openLike?: true;
  /** A row value: an IN list after it needs rows of its size (the grammar's IN-terms check). */
  row?: true;
}

const INF = Number.POSITIVE_INFINITY;
const atom = (t: string): Piece => ({ t, head: INF, tail: INF });

/** `p` in a slot read at `min`, followed by an operator at `follow` (if any), or by ESCAPE. */
const slot = (p: Piece, min: number, follow?: number, beforeEscape = false): { t: string; piece: Piece | null } =>
  p.head < min || (follow !== undefined && p.tail <= follow) || (beforeEscape && p.openLike)
    ? { t: `(${p.t})`, piece: null }
    : { t: p.t, piece: p };

/** The tail of a node whose last operand sits in a slot read at `min`. */
const tailAfter = (min: number, last: { piece: Piece | null }) => Math.min(min, last.piece?.tail ?? INF);

const BINARY: readonly (readonly [string, number])[] = [
  ["OR", BP.or],
  ["AND", BP.and],
  ["=", BP.equality],
  ["==", BP.equality],
  ["!=", BP.equality],
  ["<>", BP.equality],
  ["IS", BP.equality],
  ["IS NOT", BP.equality],
  ["IS DISTINCT FROM", BP.equality],
  ["IS NOT DISTINCT FROM", BP.equality],
  ["<", BP.comparison],
  ["<=", BP.comparison],
  [">", BP.comparison],
  [">=", BP.comparison],
  ["&", BP.bit],
  ["|", BP.bit],
  ["<<", BP.bit],
  [">>", BP.bit],
  ["+", BP.additive],
  ["-", BP.additive],
  ["*", BP.multiplicative],
  ["/", BP.multiplicative],
  ["%", BP.multiplicative],
  ["||", BP.concat],
  ["->", BP.concat],
  ["->>", BP.concat],
];

export interface ExpressionOptions {
  /** Only what both engines evaluate alike, without a table: constants. */
  constants?: boolean;
}

export const expression = ({ constants = false }: ExpressionOptions = {}): fc.Arbitrary<string> => {
  const w = (weight: number, arbitrary: fc.Arbitrary<Piece>) => ({ weight, arbitrary });
  const numbers = ["0", "1", "2", "5", "10", "2.5", "1e3", ".5", "1.", "0x1F", "1_000", "9223372036854775807"];
  const literals: fc.Arbitrary<Piece> = fc.oneof(
    w(6, fc.constantFrom(...numbers).map(atom)),
    w(2, fc.constantFrom("'a'", "''", "'it''s'", "'10'", "'ab_c%'").map(atom)),
    w(1, fc.constantFrom("x'41'", "X''", "x'0aFF'").map(atom)),
    w(1, fc.constantFrom("NULL", "true", "FALSE").map(atom)),
    ...(constants
      ? []
      : [
          w(4, fc.constantFrom("a", "b", "c", "t.a", '"a"', "[b]", "`c`", "main.t.c").map(atom)),
          w(1, fc.constantFrom("?", "?1", ":p", "@p", "$p::q(r)", "#p", "CURRENT_TIME").map(atom)),
        ]),
  );

  const tree = fc.letrec<{ e: Piece }>((tie) => {
    const e = tie("e");
    const binary = fc.tuple(fc.constantFrom(...BINARY), e, e).map(([[op, bp], l, r]): Piece => {
      const left = slot(l, bp, bp);
      // `a IS NOT b` would read as IS NOT: a NOT operand of IS is wrapped.
      const right = op === "IS" && r.t.startsWith("NOT ") ? { t: `(${r.t})`, piece: null } : slot(r, bp + 1);
      return {
        t: `${left.t} ${op} ${right.t}`,
        head: bp,
        tail: tailAfter(bp + 1, right),
        ...(right.piece?.openLike && { openLike: true as const }),
      };
    });
    const prefix = fc.tuple(fc.constantFrom("-", "+", "~"), e).map(([op, operand]): Piece => {
      const inner = slot(operand, BP.unary);
      const t = op === "-" && inner.t.startsWith("-") ? `- ${inner.t}` : `${op}${inner.t}`;
      return { t, head: INF, tail: tailAfter(BP.unary, inner), ...(inner.piece?.openLike && { openLike: true }) };
    });
    const not = e.map((operand): Piece => {
      const inner = slot(operand, BP.not);
      return {
        t: `NOT ${inner.t}`,
        head: INF,
        tail: tailAfter(BP.not, inner),
        ...(inner.piece?.openLike && { openLike: true as const }),
      };
    });
    const lead = (negated: boolean) => (negated ? BP.not : BP.equality);
    const likeOps = constants ? ["LIKE", "GLOB"] : ["LIKE", "GLOB", "REGEXP", "MATCH"];
    const like = fc
      .tuple(fc.constantFrom(...likeOps), fc.boolean(), e, e, fc.option(e, { nil: undefined }))
      .map(([op, negated, x, p, esc]): Piece => {
        const bp = lead(negated);
        const operand = slot(x, bp, bp);
        const pattern = slot(p, BP.comparison, undefined, esc !== undefined);
        const escapeSlot = esc === undefined ? undefined : slot(esc, BP.comparison);
        const last = escapeSlot ?? pattern;
        return {
          t: `${operand.t} ${negated ? "NOT " : ""}${op} ${pattern.t}${escapeSlot === undefined ? "" : ` ESCAPE ${escapeSlot.t}`}`,
          head: bp,
          tail: tailAfter(BP.comparison, last),
          ...((escapeSlot === undefined || escapeSlot.piece?.openLike) && { openLike: true as const }),
        };
      });
    const between = fc.tuple(fc.boolean(), e, e, e).map(([negated, x, lo, hi]): Piece => {
      const bp = lead(negated);
      const high = slot(hi, BP.comparison);
      return {
        t: `${slot(x, bp, bp).t} ${negated ? "NOT " : ""}BETWEEN ${slot(lo, BP.not, BP.and).t} AND ${high.t}`,
        head: bp,
        tail: tailAfter(BP.comparison, high),
        ...(high.piece?.openLike && { openLike: true as const }),
      };
    });
    const postfix = (x: Piece, bp: number, text: string): Piece => ({
      t: `${slot(x, bp, bp).t} ${text}`,
      head: bp,
      tail: INF,
    });
    const tests = fc.oneof(
      fc
        .tuple(fc.boolean(), e, fc.array(e, { maxLength: 3 }))
        .map(([negated, x, items]) =>
          postfix(
            x,
            lead(negated),
            `${negated ? "NOT " : ""}IN (${items.map((i) => (x.row ? `(${i.t}, ${i.t})` : i.t)).join(", ")})`,
          ),
        ),
      fc
        .tuple(fc.boolean(), e, fc.constantFrom("log", "main.log", "json_each('[1]')", '"log"'))
        .map(([negated, x, table]) => postfix(x, lead(negated), `${negated ? "NOT " : ""}IN ${table}`)),
      fc
        .tuple(fc.constantFrom("ISNULL", "NOTNULL", "NOT NULL"), e)
        .map(([form, x]) => postfix(x, form === "NOT NULL" ? BP.not : BP.equality, form)),
      fc
        .tuple(fc.constantFrom("nocase", "binary", "rtrim", "'nocase'", '"binary"'), e)
        .map(([name, x]) => postfix(x, BP.collate, `COLLATE ${name}`)),
    );
    const calls = fc.oneof(
      e.map((x) => atom(`abs(${x.t})`)),
      fc.tuple(e, e).map(([x, y]) => atom(`coalesce(${x.t}, ${y.t})`)),
      fc.tuple(e, e, e).map(([x, y, z]) => atom(`iif(${x.t}, ${y.t}, ${z.t})`)),
      e.map((x) => atom(`max(DISTINCT ${x.t})`)),
      fc.constant(atom("count(*)")),
      fc.tuple(e, e).map(([x, y]) => atom(`count(${x.t}) FILTER (WHERE ${y.t})`)),
      fc.tuple(e, e).map(([x, y]) => atom(`group_concat(${x.t}, ',' ORDER BY ${y.t} DESC NULLS LAST)`)),
      e.map((x) => atom(`[abs](${x.t})`)),
    );
    const forms = fc.oneof(
      fc
        .tuple(
          e,
          fc.constantFrom("", "int", "text", "real", "blob", "numeric", "varchar(10)", "decimal(10, -2)", "'int'"),
        )
        .map(([x, type]) => atom(`CAST(${x.t} AS${type === "" ? "" : ` ${type}`})`)),
      fc.tuple(e, e, e).map(([x, y, z]) => atom(`CASE WHEN ${x.t} THEN ${y.t} ELSE ${z.t} END`)),
      fc.tuple(e, e, e).map(([x, y, z]) => atom(`CASE ${x.t} WHEN ${y.t} THEN ${z.t} END`)),
      // Parentheses around a row value leave a row value (SQLite drops them): it keeps its flag, so an IN list after
      // it still gets rows of its size.
      e.map((x): Piece => ({ ...atom(`(${x.t})`), ...(x.row && { row: true as const }) })),
      ...(constants
        ? []
        : [
            fc.tuple(e, e).map(([x, y]): Piece => ({ ...atom(`(${x.t}, ${y.t})`), row: true })),
            e.map((x) => atom(`RAISE(ABORT, ${x.t})`)),
            fc.constant(atom("RAISE(IGNORE)")),
          ]),
    );
    return {
      e: fc.oneof(
        { depthSize: "small", withCrossShrink: true },
        w(4, literals),
        w(6, binary),
        w(2, prefix),
        w(1, not),
        w(2, like),
        w(1, between),
        w(2, tests),
        w(2, calls),
        w(2, forms),
      ),
    };
  });
  return tree.e.map((piece) => piece.t);
};
