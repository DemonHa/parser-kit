// Where an expression may stand unparenthesised, by the grammar's binding
// powers (grammar.ts `BP`). The printer (index.ts) and the generator
// (test/sqlite/arbitraries.ts) follow this table, and the round trips (P1,
// R1) and the oracle's bytecode checks hold the three to the engines.
//
// Each node has a *head*: the binding power of its top operator, as the
// climbing loop sees it after the node's left part (Infinity for atoms and
// prefix-led nodes, which may start anywhere). A slot read at `min` takes a
// child whose head is at least `min`. Each node also has a *tail*: the
// lowest binding power an operator after the node would need to be read into
// its last operand (Infinity when the node ends in a token of its own). A
// left operand is wrapped when its tail would take its parent's operator.

import { BINARY_BP, BP, type Expr } from "../grammar";

/** The slot a binary operator's right operand is read at (all are left-associative). */
export const rightMin = (op: string): number => BINARY_BP[op]! + 1;

/** The binding power of a node's top operator; Infinity for an atom or a prefix-led node. */
export const headOf = (e: Expr): number => {
  switch (e.kind) {
    case "binary":
      return BINARY_BP[e.op]!;
    case "like":
    case "between":
    case "in":
    case "inTable":
      return e.not ? BP.not : BP.equality;
    case "nullTest":
      return e.form === "not null" ? BP.not : BP.equality;
    case "collate":
      return BP.collate;
    default:
      return Number.POSITIVE_INFINITY;
  }
};

/** Whether `a IS <right>` must wrap its right operand: `a IS NOT b` would read as IS NOT. */
export const isNotAfterIs = (e: Expr & { kind: "binary" }): boolean =>
  e.op === "is" && e.right.kind === "unary" && e.right.op === "not";

/** A node's trailing operand and the slot it is read at; null when the node ends in a token of its own. */
export const lastSlot = (e: Expr): { child: Expr; min: number; wrapped?: true } | null => {
  switch (e.kind) {
    case "binary":
      return { child: e.right, min: rightMin(e.op), ...(isNotAfterIs(e) && { wrapped: true as const }) };
    case "unary":
      return { child: e.operand, min: e.op === "not" ? BP.not : BP.unary };
    case "like":
      return { child: e.escape ?? e.pattern, min: BP.comparison };
    case "between":
      return { child: e.high, min: BP.comparison };
    default:
      return null;
  }
};

/** Whether a child in a slot read at `min` would be wrapped for its head alone. */
export const wrapsFor = (child: Expr, min: number): boolean => headOf(child) < min;

const tails = new WeakMap<Expr, number>();

/** How far a node's trailing operand reaches, as printed: an operator at this level or tighter after the node is read into it. */
export const tailOf = (e: Expr): number => {
  const known = tails.get(e);
  if (known !== undefined) return known;
  let tail = Number.POSITIVE_INFINITY;
  // Walk the right edge iteratively: deep right-nested trees (`not not … a`) stay off the stack.
  const edge: { min: number }[] = [];
  for (let node: Expr | null = e; node !== null; ) {
    const slot = lastSlot(node);
    if (slot === null) break;
    edge.push({ min: slot.min });
    if (slot.wrapped || wrapsFor(slot.child, slot.min)) break;
    const cached = tails.get(slot.child);
    if (cached !== undefined) {
      edge.push({ min: cached });
      break;
    }
    node = slot.child;
  }
  for (const { min } of edge) tail = Math.min(tail, min);
  tails.set(e, tail);
  return tail;
};

/**
 * Whether a LIKE without ESCAPE ends the node's printed right edge: an ESCAPE
 * printed after the node would attach to it. A LIKE's pattern must not, when
 * the LIKE has an ESCAPE of its own.
 */
export const endsInOpenLike = (e: Expr): boolean => {
  for (let node: Expr | null = e; node !== null; ) {
    if (node.kind === "like" && node.escape === undefined) return true;
    const slot = lastSlot(node);
    if (slot === null || slot.wrapped || wrapsFor(slot.child, slot.min)) return false;
    node = slot.child;
  }
  return false;
};
