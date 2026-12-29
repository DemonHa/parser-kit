// Where an expression may stand unparenthesised, by the grammar's layers
// (grammar.ts). Each node has a level, from OR (the loosest) to an atom (the
// tightest); each operand position accepts nodes from some level up. The
// printer wraps a child below its position's level, and the arbitrary
// (test/mysql/arbitraries.ts) builds text from the same table, so the printer,
// the generator and the grammar are held together by the round trips (P1, R1).
//
// The grammar's layers are separate rules, so these levels are one ladder for
// the printer, not binding powers the parser uses.

import type { Expr } from "../grammar";

export const LEVEL = {
  or: 1,
  xor: 2,
  and: 3,
  /** Prefix NOT in the default mode. */
  not: 4,
  /** IS [NOT] TRUE / FALSE / UNKNOWN. */
  truth: 5,
  /** Comparisons and IS [NOT] NULL. */
  boolPri: 6,
  /** IN, BETWEEN, LIKE, REGEXP, MEMBER OF, SOUNDS LIKE. */
  predicate: 7,
  "|": 8,
  "&": 9,
  shift: 10,
  additive: 11,
  multiplicative: 12,
  "^": 13,
  /** `||` under PIPES_AS_CONCAT: the loosest of the simple expressions. */
  concat: 14,
  /** Unary - + ~. */
  unary: 15,
  /** `!`, and NOT under HIGH_NOT_PRECEDENCE. */
  bang: 16,
  binary: 17,
  collate: 18,
  atom: 19,
} as const;

/** The lowest level a simple expression may have (LIKE's pattern, MEMBER OF's operand). */
export const SIMPLE = LEVEL.concat;
/** The lowest level a bit expression may have (a predicate's operand). */
export const BIT = LEVEL["|"];

const BINARY_LEVEL: Readonly<Record<string, number>> = {
  or: LEVEL.or,
  xor: LEVEL.xor,
  and: LEVEL.and,
  "=": LEVEL.boolPri,
  "<=>": LEVEL.boolPri,
  ">=": LEVEL.boolPri,
  ">": LEVEL.boolPri,
  "<=": LEVEL.boolPri,
  "<": LEVEL.boolPri,
  "<>": LEVEL.boolPri,
  "|": LEVEL["|"],
  "&": LEVEL["&"],
  "<<": LEVEL.shift,
  ">>": LEVEL.shift,
  "+": LEVEL.additive,
  "-": LEVEL.additive,
  "*": LEVEL.multiplicative,
  "/": LEVEL.multiplicative,
  "%": LEVEL.multiplicative,
  div: LEVEL.multiplicative,
  "^": LEVEL["^"],
};

/** Whether a node is the leading INTERVAL form, `INTERVAL e unit + x`: an atom whose tail is open. */
export const isLeadingInterval = (e: Expr): boolean => e.kind === "binary" && e.left.kind === "interval";

/** Whether a node is a prefix operator: its operand may be any prefix node. */
export const isPrefix = (e: Expr, highNot: boolean): boolean =>
  e.kind === "binaryCast" || (e.kind === "unary" && (e.op !== "not" || highNot));

export const levelOf = (e: Expr, highNot: boolean): number => {
  switch (e.kind) {
    case "binary":
      return isLeadingInterval(e) ? LEVEL.atom : BINARY_LEVEL[e.op]!;
    case "unary":
      if (e.op === "not") return highNot ? LEVEL.bang : LEVEL.not;
      return e.op === "!" ? LEVEL.bang : LEVEL.unary;
    case "isTruth":
      return LEVEL.truth;
    case "isNull":
      return LEVEL.boolPri;
    case "between":
    case "in":
    case "inQuery":
    case "like":
    case "memberOf":
      return LEVEL.predicate;
    case "quantified":
      return LEVEL.boolPri;
    case "concat":
      return LEVEL.concat;
    case "binaryCast":
      return LEVEL.binary;
    case "collate":
      return LEVEL.collate;
    default:
      return LEVEL.atom;
  }
};

/** The level a binary operator's operands need: left at its level, right one above (all are left-associative). */
export const binaryLevel = (op: string): number => BINARY_LEVEL[op]!;

/** The lowest level a prefix operator's operand may have unwrapped: any prefix node, else a COLLATE or an atom. */
export const prefixOperandMin = (child: Expr, highNot: boolean): number =>
  isPrefix(child, highNot) ? 0 : LEVEL.collate;

/**
 * The lowest level each trailing operand may have unwrapped, as the printer
 * places it (index.ts): what decides whether a node's open tail shows.
 */
const trailingMin = (e: Expr, child: Expr, highNot: boolean): number => {
  switch (e.kind) {
    case "binary":
      return isLeadingInterval(e) ? LEVEL.not : binaryLevel(e.op) + 1;
    case "concat":
      return LEVEL.unary;
    case "unary":
      return e.op === "not" && !highNot ? LEVEL.not : prefixOperandMin(child, highNot);
    case "binaryCast":
      return prefixOperandMin(child, highNot);
    case "between":
      return LEVEL.predicate;
    case "like":
      return e.escape === undefined && e.op !== "like" ? BIT : SIMPLE;
    default:
      return 0;
  }
};

/**
 * How far a node's trailing operand reaches: an operator at this level or
 * tighter that follows the node would be read into it. Infinity when the node
 * ends in a token of its own. Only an assignment (`@a := e`, whose value is a
 * whole expression) and the leading INTERVAL form (whose right side stops
 * only before AND, XOR and OR) leave a tail open; others pass on their last
 * operand's, unless the printer wraps that operand.
 */
export const tailOf = (e: Expr, highNot: boolean): number => {
  const last = (child: Expr) =>
    levelOf(child, highNot) < trailingMin(e, child, highNot) ? Number.POSITIVE_INFINITY : tailOf(child, highNot);
  switch (e.kind) {
    case "assign":
      return 0;
    case "binary":
      if (isLeadingInterval(e)) return Math.min(LEVEL.not, last(e.right));
      return e.right.kind === "interval" ? Number.POSITIVE_INFINITY : last(e.right);
    case "concat":
      return last(e.right);
    case "unary":
    case "binaryCast":
      return last(e.operand);
    case "between":
      return last(e.high);
    case "like":
      return last(e.escape ?? e.pattern);
    default:
      return Number.POSITIVE_INFINITY;
  }
};
