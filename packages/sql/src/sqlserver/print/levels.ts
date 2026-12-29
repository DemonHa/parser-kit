// The level ladder the SQL Server printer parenthesises by, and the test
// generator follows. It is the grammar's (grammar.ts), highest first:
//
//   9 primary, 8 COLLATE, 7 ~, 6 * / %, 5 + - & ^ | << >> AT TIME ZONE and
//   prefix + -, 4 the predicates, 3 NOT, 2 AND, 1 OR.

import type { Expr } from "../grammar";

export const LEVEL = {
  or: 1,
  and: 2,
  not: 3,
  predicate: 4,
  additive: 5,
  multiplicative: 6,
  tilde: 7,
  collate: 8,
  primary: 9,
} as const;

const MULTIPLICATIVE = new Set(["*", "/", "%"]);
const PREDICATE_OPS = new Set(["=", "<>", "!=", "<", ">", "<=", ">=", "!<", "!>"]);

/** The level a node prints at: the loosest operator at its top. */
export const levelOf = (e: Expr): number => {
  switch (e.kind) {
    case "binary":
      if (e.op === "or") return LEVEL.or;
      if (e.op === "and") return LEVEL.and;
      if (PREDICATE_OPS.has(e.op)) return LEVEL.predicate;
      return MULTIPLICATIVE.has(e.op) ? LEVEL.multiplicative : LEVEL.additive;
    case "unary":
      if (e.op === "not") return LEVEL.not;
      return e.op === "~" ? LEVEL.tilde : LEVEL.additive;
    case "atTimeZone":
      return LEVEL.additive;
    case "collate":
      return LEVEL.collate;
    case "between":
    case "in":
    case "like":
    case "isNull":
    case "distinctFrom":
    case "inSubquery":
    case "quantified":
      return LEVEL.predicate;
    default:
      return LEVEL.primary;
  }
};

/** Whether a node is a prefix the grammar reads wherever an operand starts: `+`, `-`, `~`, NOT. */
export const isPrefix = (e: Expr): boolean => e.kind === "unary";

/**
 * Whether a node's text ends in a prefix `+` or `-` whose operand runs on: its
 * rightmost path (right operands, prefix operands, a zone) reaches one. A
 * prefix `+` or `-` reads its operand at level 6 wherever it stands, so such a
 * node, printed bare as the left operand of `*`, `/` or `%`, would swallow it:
 * the tree `(8 / -2) * 2` must not print `8 / -2 * 2`.
 */
export const endsInSignPrefix = (e: Expr): boolean => {
  for (let node: Expr = e; ; ) {
    switch (node.kind) {
      case "unary":
        if (node.op === "-" || node.op === "+") return true;
        node = node.operand;
        break;
      case "binary":
        node = node.right;
        break;
      case "atTimeZone":
        node = node.zone;
        break;
      default:
        return false;
    }
  }
};
