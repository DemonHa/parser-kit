// How statement families plug into a dialect's statement printer. A family
// module declares the kinds it prints and the kinds it doesn't print yet,
// which throw NotPrintableError; the dialect's printer joins its families,
// checking at compile time that every kind belongs to exactly one.
import type { Doc, Handlers } from "@parser-kit/core/print";
import { NotPrintableError } from "./errors";

/** One statement family of node union `N`: the kinds it prints, and the kinds it will print but doesn't yet. */
export interface Family<N extends { kind: string }, K extends N["kind"], P extends readonly N["kind"][]> {
  readonly name: string;
  readonly statements: Pick<Handlers<N, "kind">, K>;
  readonly pending: P;
}

/**
 * `defineFamily`, typed for node union `N`: a dialect instantiates it as
 * `defineFamily as DefineFamily<Stmt>` (a cast, so no wrapper at run time).
 * Each handler's node is typed from its key, a key that is no kind of `N` is
 * an error, and so is a kind both printed and pending. Printing a kind means
 * moving it from `pending` to `statements`.
 */
export type DefineFamily<N extends { kind: string }> = <
  const K extends N["kind"],
  const P extends readonly Exclude<N["kind"], K>[],
>(
  name: string,
  statements: Pick<Handlers<N, "kind">, K>,
  pending: P,
) => Family<N, K, P>;

export const defineFamily = (
  name: string,
  statements: Record<string, unknown>,
  pending: readonly string[],
): { name: string; statements: Record<string, unknown>; pending: readonly string[] } => ({
  name,
  statements,
  pending,
});

const notYet = (node: { kind: string }): Doc => {
  throw new NotPrintableError(node.kind);
};

/** A family's handlers, its pending kinds throwing NotPrintableError. */
export const handlersOf = <N extends { kind: string }, K extends N["kind"], P extends readonly N["kind"][]>(
  family: Family<N, K, P>,
): Pick<Handlers<N, "kind">, K> & Record<P[number], typeof notYet> => ({
  ...(Object.fromEntries(family.pending.map((kind) => [kind, notYet])) as Record<P[number], typeof notYet>),
  ...family.statements,
});

/** The kinds a family names, printed or pending. */
export type KindsOf<F> = F extends Family<infer _N, infer K, infer P> ? K | P[number] : never;

/**
 * The kinds two or more of the families in `T` name. A dialect's printer
 * requires this to be `never`: a kind named twice would be printed by
 * whichever family's handlers are spread last.
 */
export type Shared<T extends readonly unknown[], Seen = never> = T extends readonly [infer H, ...infer R]
  ? (KindsOf<H> & Seen) | Shared<R, Seen | KindsOf<H>>
  : never;
