// fast-check generators of MySQL expression text, one per mode set. Each
// piece carries its level (src/mysql/print/levels.ts, which mirrors the
// grammar's layers), and an operand below its position's level is
// parenthesised here, by the generator's own rules: so a printer that
// parenthesises differently, or a grammar that reads a layer differently, is
// caught by the round trip (R1) rather than agreed with.
//
// `restricted` builds the expressions the oracle job evaluates on the servers:
// no assignment, parameter or user variable (they carry session state or have
// no value), no rows, and only deterministic calls; names are `a`, `b` and `c`,
// which the oracle binds through a derived table.

import fc from "fast-check";
import { BIT, LEVEL, SIMPLE } from "../../src/mysql/print/levels";

interface Piece {
  t: string;
  level: number;
  /** A prefix operator node: a prefix operator's operand may be one. */
  prefix?: true;
  /** The text reads everything after it (an assignment, the leading INTERVAL form). */
  open?: true;
}

const atom = (t: string): Piece => ({ t, level: LEVEL.atom });
const wrap = (p: Piece): Piece => ({ t: `(${p.t})`, level: LEVEL.atom });
/** `p` as an operand that needs `min`, followed by more text when `followed`. */
const at = (p: Piece, min: number, followed = true): string =>
  p.level < min || (followed && p.open) ? `(${p.t})` : p.t;
/** `p` as a prefix operator's operand. */
const prefixOperand = (p: Piece): string => (p.prefix ? at(p, 0) : at(p, LEVEL.collate));

const BINARY: readonly (readonly [string, number])[] = [
  ["OR", LEVEL.or],
  ["XOR", LEVEL.xor],
  ["AND", LEVEL.and],
  ["=", LEVEL.boolPri],
  ["<>", LEVEL.boolPri],
  ["<", LEVEL.boolPri],
  ["<=>", LEVEL.boolPri],
  ["|", LEVEL["|"]],
  ["&", LEVEL["&"]],
  ["<<", LEVEL.shift],
  ["+", LEVEL.additive],
  ["-", LEVEL.additive],
  ["*", LEVEL.multiplicative],
  ["DIV", LEVEL.multiplicative],
  ["%", LEVEL.multiplicative],
  ["^", LEVEL["^"]],
];

export interface ExpressionOptions {
  modes: readonly string[];
  /** Only what the servers can evaluate deterministically, without session state. */
  restricted?: boolean;
}

export const expression = ({ modes, restricted = false }: ExpressionOptions): fc.Arbitrary<string> => {
  const pipes = modes.includes("PIPES_AS_CONCAT");
  const highNot = modes.includes("HIGH_NOT_PRECEDENCE");
  const ansi = modes.includes("ANSI_QUOTES");
  const noBackslash = modes.includes("NO_BACKSLASH_ESCAPES");

  const strings = [
    "'a'",
    "''",
    "'it''s'",
    "'2020-01-01'",
    noBackslash ? "'a\\b'" : "'a\\nb\\\\c'",
    "'a' 'b'",
    "N'x'",
    "_utf8mb4'x'",
    "_utf8mb4 'x' 'y'",
    ...(ansi ? [] : ['"q"']),
  ];
  // For the oracle's evaluation, numbers and names (bound to distinct numbers)
  // dominate, so a wrong grouping shows in the value rather than vanishing
  // into NULL or a string's 0.
  const w = (weight: number, arbitrary: fc.Arbitrary<Piece>) => ({ weight: restricted ? weight : 1, arbitrary });
  const literals: fc.Arbitrary<Piece> = fc.oneof(
    w(6, fc.constantFrom("0", "1", "2", "5", "10", "2.5", "1e3", ".5").map(atom)),
    w(1, fc.constantFrom(...strings).map(atom)),
    w(1, fc.constantFrom("X'41'", "0x41", "b'1'", "0b101", "_binary 0x41").map(atom)),
    w(1, fc.constantFrom("NULL", "TRUE", "FALSE", "DATE '2020-01-02'", "{d '2020-01-02'}").map(atom)),
    w(4, fc.constantFrom("a", "b", "c", "t.a", "`a`").map(atom)),
    ...(restricted ? [] : [w(1, fc.constantFrom("?", "@v", "@@sql_mode", "@@global.max_connections").map(atom))]),
  );

  const tree = fc.letrec<{ e: Piece }>((tie) => {
    const e = tie("e");
    const binary = fc.tuple(fc.constantFrom(...BINARY), e, e).map(([[op, level], l, r]): Piece => {
      let right = at(r, level + 1, false);
      if (op === "-" && right.startsWith("-")) right = `(${right})`;
      return { t: `${at(l, level)} ${op} ${right}`, level };
    });
    const prefix = fc.tuple(fc.constantFrom("-", "~", "!", "BINARY "), e).map(([op, operand]): Piece => {
      let inner = prefixOperand(operand);
      if (op === "-" && inner.startsWith("-")) inner = `(${inner})`;
      if (op === "!" && inner.startsWith("!")) inner = ` ${inner}`;
      return {
        t: `${op}${inner}`,
        level: op === "!" ? LEVEL.bang : op === "BINARY " ? LEVEL.binary : LEVEL.unary,
        prefix: true,
      };
    });
    const not = e.map(
      (operand): Piece =>
        highNot
          ? { t: `NOT ${prefixOperand(operand)}`, level: LEVEL.bang, prefix: true }
          : { t: `NOT ${at(operand, LEVEL.not)}`, level: LEVEL.not },
    );
    const predicate = fc.oneof(
      fc.tuple(e, e, e).map(
        ([x, lo, hi]): Piece => ({
          t: `${at(x, BIT)} BETWEEN ${at(lo, BIT)} AND ${at(hi, LEVEL.predicate, false)}`,
          level: LEVEL.predicate,
        }),
      ),
      fc.tuple(e, e, e).map(([x, y, z]): Piece => ({ t: `${at(x, BIT)} IN (${y.t}, ${z.t})`, level: LEVEL.predicate })),
      fc
        .tuple(e, e)
        .map(([x, p]): Piece => ({ t: `${at(x, BIT)} LIKE ${at(p, SIMPLE, false)}`, level: LEVEL.predicate })),
      fc
        .tuple(e, e)
        .map(([x, p]): Piece => ({ t: `${at(x, BIT)} NOT REGEXP ${at(p, BIT, false)}`, level: LEVEL.predicate })),
    );
    const tests = fc.oneof(
      e.map((x): Piece => ({ t: `${at(x, LEVEL.boolPri)} IS NULL`, level: LEVEL.boolPri })),
      e.map(
        (x): Piece => ({
          t: `${x.level === LEVEL.truth ? `(${x.t})` : at(x, LEVEL.boolPri)} IS NOT TRUE`,
          level: LEVEL.truth,
        }),
      ),
    );
    const others = fc.oneof(
      e.map((x): Piece => ({ t: `${at(x, LEVEL.collate)} COLLATE utf8mb4_bin`, level: LEVEL.collate })),
      fc.tuple(e, e).map(([x, y]) => atom(`CONCAT(${x.t}, ${y.t})`)),
      fc.tuple(e, e, e).map(([x, y, z]) => atom(`IF(${x.t}, ${y.t}, ${z.t})`)),
      fc.tuple(e, e).map(([x, y]) => atom(`CASE WHEN ${x.t} THEN ${y.t} END`)),
      e.map((x) => atom(`CAST(${x.t} AS CHAR)`)),
      e.map((x) => wrap(x)),
      fc.tuple(e, fc.constantFrom("DAY", "HOUR")).map(
        ([x, unit]): Piece => ({
          t: `${at(x, LEVEL.additive)} + INTERVAL 1 ${unit}`,
          level: LEVEL.additive,
        }),
      ),
      ...(pipes
        ? [
            fc.tuple(e, e).map(
              ([x, y]): Piece => ({
                t: `${at(x, LEVEL.concat)} || ${at(y, LEVEL.unary, false)}`,
                level: LEVEL.concat,
              }),
            ),
          ]
        : []),
      ...(restricted ? [] : [e.map((x): Piece => ({ t: `@v := ${x.t}`, level: LEVEL.atom, open: true }))]),
    );
    return {
      e: fc.oneof(
        { depthSize: "small", withCrossShrink: true },
        w(3, literals),
        w(6, binary),
        w(2, prefix),
        w(1, not),
        w(2, predicate),
        w(1, tests),
        w(2, others),
      ),
    };
  });
  return tree.e.map((piece) => piece.t);
};
