// Grammar helpers every dialect's grammar builds on. They build no AST nodes
// and call no dialect rule; each is generic over the dialect's token type.
import {
  custom,
  describeFound,
  type FirstEntry,
  makeRule,
  matchesFirst,
  type ParseContext,
  type PrattDef,
  quoteList,
  type Rule,
  renderLiteral,
  type Token,
} from "@parser-kit/core";

// Zero-or-more of a rule with no recovery: dispatch on its first set and stop
// the moment it no longer matches. Unlike repeat(), a failure inside propagates
// (so an enclosing delimited({recover}) can resync) instead of being swallowed.
export function many<T, K extends string>(rule: Rule<T, K>): Rule<T[], K> {
  const first = rule.first();
  return custom<T[], K>(
    (ctx) => {
      const items: T[] = [];
      while (matchesFirst(ctx.peek(), first)) items.push(ctx.parse(rule));
      return items;
    },
    { expected: rule.expected(), first },
  );
}

// A pratt match rule whose first set is built once. Pratt reads a match group's
// first set on every operator lookup — at each token that might continue an
// expression — and `token()` / `word()` build a fresh one per call, so wrap a
// match group's rule in this to keep that off the hot path.
export const fixedFirst = <T, K extends string>(rule: Rule<T, K>): Rule<T, K> => {
  const first = rule.first();
  return makeRule<T, K>({
    parse: (ctx) => rule.parse(ctx),
    first: () => first,
    expected: (labels) => rule.expected(labels),
  });
};

/** A Pratt table without its atom: the operator groups a dialect's expression rules share. */
export type PrattTable<N, K extends string> = Required<Omit<PrattDef<N, K>, "atom">>;

/** The groups of `table` that bind at least as tightly as `minBp`. */
export const cutTable = <N, K extends string>(table: PrattTable<N, K>, minBp: number): PrattTable<N, K> => ({
  prefix: table.prefix.filter((group) => group.bp >= minBp),
  infix: table.infix.filter((group) => group.bp >= minBp),
  postfix: table.postfix.filter((group) => group.bp >= minBp),
});

// --- keyword dispatch maps ---
// A rule that answers "which keyword leads here?" keeps the answer in a plain
// record keyed by the lead word instead of a `oneOf` chain or a ladder of
// `if`s, so extending it is a single entry and the `expected` string is
// derived from the record rather than restated alongside it. The lead word is
// an `ident` token: a dialect whose token type has no `ident` can't use these
// (`WithIdent` makes that a compile error rather than a map that never matches).
//
// Dispatch peeks; every handler consumes its own lead word.
export type DispatchEntry<T, A extends unknown[], K extends string> = {
  // How this branch names itself in an "Expected …" message. Defaults to the
  // quoted key, so it is spelled out only where the two differ — a multi-word
  // lead (`primary` → `"primary key"`) or two keys sharing one label.
  expected?: string;
  parse: (ctx: ParseContext<K>, ...args: A) => T;
};
export type DispatchMap<T, A extends unknown[], K extends string> = Record<string, DispatchEntry<T, A, K>>;

/** `unknown` when token type `K` names bare words `ident`, else `never`: intersected into a parameter, it rejects the call. */
type WithIdent<K extends string> = "ident" extends K ? unknown : never;

// The two expected-string derivations, which are NOT interchangeable.
//
// `joinExpected` is for a rule whose message is composed by an enclosing oneOf
// (`a or b or c`); it mirrors oneOf's own join, dedupe included, so nesting the
// rule in a oneOf reads exactly as the hand-written alternation did.
export const joinExpected = (map: Record<string, { expected?: string }>): string => {
  const parts: string[] = [];
  for (const [key, entry] of Object.entries(map)) {
    const part = entry.expected ?? renderLiteral(key);
    if (!parts.includes(part)) parts.push(part);
  }
  return parts.join(" or ");
};

// `quoteList(Object.keys(map))` is for a rule that croaks by hand, in the comma
// form (`"a", "b" or "c"`). It quotes the KEYS, ignoring entry labels entirely:
// a handler that goes on to consume `OWNER TO` still announces itself as
// "owner", which is the one word that actually selects it.
export const keyList = (map: Record<string, unknown>): string => quoteList(Object.keys(map));

/** The first set of a dispatch on `map`: each key as an `ident` token. */
export const dispatchFirst = <K extends string>(map: Record<string, unknown> & WithIdent<K>): FirstEntry<K>[] =>
  // `WithIdent` guarantees `ident` is one of K's members.
  Object.keys(map).map((value) => ({ type: "ident" as K, value }));

// The lead word's entry, or undefined when the word leads nothing here.
//
// `Object.hasOwn`, not a bare `!== undefined`: a record literal inherits
// `constructor` and `__proto__` from Object.prototype, so `ALTER TABLE t
// constructor;` would otherwise find an "entry" carrying no `parse` and throw a
// TypeError clear of the grammar instead of croaking like any other unknown
// word. The `ident` check is what keeps a quoted `"add"` (a `qident`) out.
export function lookup<T, A extends unknown[], K extends string>(
  map: DispatchMap<T, A, K> & WithIdent<K>,
  tok: Token<K> | null,
): DispatchEntry<T, A, K> | undefined {
  if (tok === null || tok.type !== "ident" || !Object.hasOwn(map, tok.value)) return undefined;
  return map[tok.value];
}

// Peek at the lead word and hand off to its entry, or croak with `expected`.
export function dispatch<T, A extends unknown[], K extends string>(
  map: DispatchMap<T, A, K> & WithIdent<K>,
  expected: string,
  ctx: ParseContext<K>,
  ...args: A
): T {
  const entry = lookup(map, ctx.peek());
  if (entry !== undefined) return entry.parse(ctx, ...args);
  return ctx.croak(`Expected ${expected} but found ${describeFound(ctx.peek())}`);
}
