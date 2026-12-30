import { describeType, quoteList, renderLiteral, type TypeLabels } from "./describe";
import { ParseError } from "./error";
import type { Span } from "./position";
import {
  contextLabels,
  croakExpected,
  type FirstEntry,
  makeRule,
  matchesFirst,
  type ParseContext,
  type Printer,
  type Rule,
  type RuleTT,
} from "./rule";
import { matchesToken, type Token, type TokenMatch } from "./token";

// --- token() ---

export interface TokenNode<Ty extends string = string, V extends string = string> {
  type: Ty;
  value: V;
  span: Span;
}

export function token<TT extends string, Ty extends TT>(type: Ty): Rule<TokenNode<Ty>, TT>;
export function token<TT extends string, Ty extends TT, const V extends string>(
  type: Ty,
  opts: { values: readonly V[]; display?: string },
): Rule<TokenNode<Ty, V>, TT>;
export function token<TT extends string, Ty extends TT>(type: Ty, opts: { display: string }): Rule<TokenNode<Ty>, TT>;
export function token<TT extends string, Ty extends TT>(
  type: Ty,
  opts?: { values?: readonly string[]; display?: string },
): Rule<TokenNode<Ty>, TT> {
  const values = opts?.values;
  const expected = (labels?: TypeLabels) => opts?.display ?? (values ? quoteList(values) : describeType(type, labels));

  return makeRule<TokenNode<Ty>, TT>({
    parse: (ctx) => {
      const found = ctx.peek();
      if (found && found.type === type && (!values || values.includes(found.value))) {
        ctx.next();
        return { type, value: found.value, span: { ...found.position } };
      }
      return croakExpected(ctx, expected(contextLabels(ctx)));
    },
    first: () => (values ? values.map((value) => ({ type, value })) : [{ type }]),
    expected,
  });
}

// bindTokens<TT>() returns pre-parameterized factories so a grammar module
// doesn't have to repeat its token-type generic at every call site.
export function bindTokens<TT extends string>() {
  return {
    token: (<Ty extends TT>(type: Ty, opts?: { values?: readonly string[]; display?: string }) =>
      (token as (t: Ty, o?: unknown) => Rule<TokenNode<Ty>, TT>)(type, opts)) as {
      <Ty extends TT>(type: Ty): Rule<TokenNode<Ty>, TT>;
      <Ty extends TT, const V extends string>(
        type: Ty,
        opts: { values: readonly V[]; display?: string },
      ): Rule<TokenNode<Ty, V>, TT>;
      <Ty extends TT>(type: Ty, opts: { display: string }): Rule<TokenNode<Ty>, TT>;
    },
    match: (type: TT, value?: string): TokenMatch<TT> => ({ type, value }),
    word: <Ty extends TT, const V extends string>(type: Ty, text: V, opts?: { display?: string }) =>
      word<TT, Ty, V>(type, text, opts),
    phrase: <Ty extends TT>(type: Ty, ...words: readonly [string, ...string[]]) => phrase<TT, Ty>(type, ...words),
    identifierLike: <Ty extends TT>(
      type: Ty,
      opts: { exclude: ReadonlySet<string> | readonly string[]; display?: string },
    ) => identifierLike<TT, Ty>(type, opts),
  };
}

// --- word() / phrase() / identifierLike() ---

// The keyword strategy for folding lexers (PG, JS contextual keywords):
// keywords are never their own token type — everything lexes as an identifier,
// the lexer folds case, and keywords are matched here by exact value. Unreserved
// keywords stay usable as names because nothing was ever taken away.

// One keyword: an identifier-typed token matched by its (folded) value.
export function word<TT extends string, Ty extends TT, const V extends string>(
  type: Ty,
  text: V,
  opts: { display?: string } = {},
): Rule<TokenNode<Ty, V>, TT> {
  return token<TT, Ty, V>(type, { values: [text], display: opts.display ?? renderLiteral(text) });
}

// A run of keywords ("primary key", "not null") as one node: value is the
// joined words, the span covers the whole run. Dispatches on the first word.
export function phrase<TT extends string, Ty extends TT>(
  type: Ty,
  ...words: readonly [string, ...string[]]
): Rule<TokenNode<Ty>, TT> {
  const wordRules = words.map((text) => word<TT, Ty, string>(type, text));
  const joined = words.join(" ");
  const expected = () => renderLiteral(joined);

  return makeRule<TokenNode<Ty>, TT>({
    parse: (ctx) => {
      const start = ctx.position();
      // A miss on the leading word reports the whole phrase; a miss deeper in
      // keeps the more precise per-word message (describe() semantics).
      if (!matchesFirst(ctx.peek(), wordRules[0]!.first())) {
        return croakExpected(ctx, expected());
      }
      for (const rule of wordRules) rule.parse(ctx);
      return { type, value: joined, span: ctx.spanFrom(start) };
    },
    first: () => [{ type, value: words[0] }],
    expected,
  });
}

// Any token of `type` whose value is not in `exclude` — the "identifier that
// isn't a reserved word" position. Reserved-word tiers are grammar data, not
// lexer config, so contextual positions can still accept them via word().
export function identifierLike<TT extends string, Ty extends TT>(
  type: Ty,
  opts: { exclude: ReadonlySet<string> | readonly string[]; display?: string },
): Rule<TokenNode<Ty>, TT> {
  const exclude: ReadonlySet<string> = opts.exclude instanceof Set ? opts.exclude : new Set(opts.exclude);
  const expected = (labels?: TypeLabels) => opts.display ?? describeType(type, labels);

  return makeRule<TokenNode<Ty>, TT>({
    parse: (ctx) => {
      const found = ctx.peek();
      if (found && found.type === type && !exclude.has(found.value)) {
        ctx.next();
        return { type, value: found.value, span: { ...found.position } };
      }
      return croakExpected(ctx, expected(contextLabels(ctx)));
    },
    // Type-only, so every word()/phrase() branch beats this one under oneOf's
    // value-specific-first dispatch (and two of these in one oneOf collide).
    first: () => [{ type }],
    expected,
  });
}

// --- seq() / field() / skip() ---

export interface FieldRule<K extends string, T, TT extends string = string> {
  readonly kind: "field";
  readonly name: K;
  readonly rule: Rule<T, TT>;
}

export interface SkipRule<TT extends string = string> {
  readonly kind: "skip";
  readonly rule: Rule<unknown, TT>;
}

export type SeqItem<TT extends string = string> = FieldRule<string, unknown, TT> | SkipRule<TT>;

export function field<const K extends string, T, TT extends string = string>(
  name: K,
  rule: Rule<T, TT>,
): FieldRule<K, T, TT> {
  return { kind: "field", name, rule };
}

export function skip<TT extends string = string>(rule: Rule<unknown, TT>): SkipRule<TT> {
  return { kind: "skip", rule };
}

type UnionToIntersection<U> = (U extends unknown ? (k: U) => void : never) extends (k: infer I) => void ? I : never;

type FieldsUnion<Rs extends readonly SeqItem<any>[]> = {
  [I in keyof Rs]: Rs[I] extends FieldRule<infer K, infer T, any> ? { [P in K]: T } : never;
}[number];

type MergeFields<Rs extends readonly SeqItem<any>[]> = [FieldsUnion<Rs>] extends [never]
  ? unknown
  : UnionToIntersection<FieldsUnion<Rs>>;

type Prettify<T> = { [K in keyof T]: T[K] };

// TT can't be inferred through the union-typed item constraint, so it is
// derived from the items instead of taken as a type parameter.
type ItemTT<I> = I extends FieldRule<any, any, infer TT> ? TT : I extends SkipRule<infer TT> ? TT : never;
export function seq<const Rs extends readonly SeqItem<any>[]>(
  ...rules: Rs
): Rule<Prettify<MergeFields<Rs> & { span: Span }>, ItemTT<Rs[number]>> {
  type TT = ItemTT<Rs[number]>;
  type Out = Prettify<MergeFields<Rs> & { span: Span }>;

  const first = (): readonly FirstEntry<TT>[] => {
    // The dispatch set extends across leading nullable items (an optional
    // prefix means the next item's tokens can begin the sequence too).
    const entries: FirstEntry<TT>[] = [];
    for (const item of rules) {
      entries.push(...item.rule.first());
      if (!item.rule.nullable) break;
    }
    return entries;
  };

  return makeRule<Out, TT>({
    parse: (ctx) => {
      const start = ctx.position();
      const out: Record<string, unknown> = {};
      for (const item of rules) {
        const value = item.rule.parse(ctx);
        if (item.kind === "field") {
          out[item.name] = value;
        }
      }
      out.span = ctx.spanFrom(start);
      return out as Out;
    },
    first,
    expected: (labels) => rules[0]?.rule.expected(labels) ?? "nothing",
  });
}

// --- oneOf() / attempt() ---

type InferOut<R> = R extends Rule<infer T, any> ? T : never;

// Like seq(), TT is derived from the branches rather than taken as a type
// parameter, so it survives inference.
export function oneOf<const Rs extends readonly Rule<any, any>[]>(
  ...rules: Rs
): Rule<InferOut<Rs[number]>, RuleTT<Rs[number]>> {
  type TT = RuleTT<Rs[number]>;
  type Out = InferOut<Rs[number]>;

  // Validation: two committed (non-attempt) branches may not claim the same
  // first entry, which would make dispatch order-dependent. Duplicates within
  // one branch (e.g. nested alternatives sharing a prefix behind attempt())
  // are fine and deduped before the check.
  const validate = () => {
    const seen = new Set<string>();
    for (const rule of rules) {
      if (rule.backtracks) continue;
      const branchKeys = new Set(rule.first().map((entry) => `${entry.type ?? "*"}:${entry.value ?? "(any value)"}`));
      for (const key of branchKeys) {
        if (seen.has(key)) {
          throw new Error(`oneOf: overlapping first sets on ${key} - wrap one branch in attempt() if intentional`);
        }
        seen.add(key);
      }
    }
  };

  // The check runs on the first parse (and on each later one until it
  // passes), never when oneOf() is called. A branch behind lazy() may name a
  // rule defined later in the module (recursive grammars): natively that
  // reference sits in the `const` TDZ until then, but a bundler that rewrites
  // top-level `const` to `var` (esbuild, so Vite's dev server) makes it
  // `undefined` instead, and a definition-time check would crash the module's
  // load. By the first parse every rule exists.
  let validated = false;

  const branchMatches = (rule: Rule<unknown, TT>, tok: Token<TT>, valueSpecific: boolean) =>
    rule
      .first()
      .some(
        (entry) =>
          (entry.value !== undefined) === valueSpecific &&
          (entry.type === undefined || entry.type === tok.type) &&
          (entry.value === undefined || entry.value === tok.value),
      );

  const expected = (labels?: TypeLabels) => {
    const parts: string[] = [];
    for (const rule of rules) {
      const part = rule.expected(labels);
      if (!parts.includes(part)) parts.push(part);
    }
    return parts.join(" or ");
  };

  return makeRule<Out, TT>({
    parse: (ctx) => {
      if (!validated) {
        validate();
        validated = true;
      }
      const tok = ctx.peek();
      if (tok !== null) {
        // Value-specific entries beat type-only entries (a branch matching the
        // literal `"null"` wins over one accepting any keyword), branches in
        // declaration order within each pass. attempt() branches roll back on
        // failure and let later branches have a go.
        for (const valueSpecific of [true, false]) {
          for (const rule of rules) {
            if (!branchMatches(rule as Rule<unknown, TT>, tok, valueSpecific)) continue;
            if (rule.backtracks) {
              const result = ctx.tryParse(rule as Rule<Out, TT>);
              if (result !== null) return result;
            } else {
              return (rule as Rule<Out, TT>).parse(ctx);
            }
          }
        }
      }
      return croakExpected(ctx, expected(contextLabels(ctx)));
    },
    first: () => rules.flatMap((rule) => rule.first()),
    expected,
    nullable: rules.some((rule) => rule.nullable),
  });
}

// attempt(rule): oneOf/optional try the branch with full backtracking instead
// of committing on its first set. Needed when branches share a prefix, e.g.
// `(a, b) => a` vs `(a + b)`.
export function attempt<T, TT extends string>(rule: Rule<T, TT>): Rule<T, TT> {
  return makeRule<T, TT>({
    parse: (ctx) => rule.parse(ctx),
    first: () => rule.first(),
    expected: (labels) => rule.expected(labels),
    nullable: rule.nullable,
    backtracks: true,
  });
}

// --- optional() ---

export function optional<T, TT extends string>(rule: Rule<T, TT>): Rule<T | null, TT>;
export function optional<T, const D, TT extends string>(rule: Rule<T, TT>, opts: { default: D }): Rule<T | D, TT>;
export function optional<T, TT extends string>(rule: Rule<T, TT>, opts?: { default: unknown }): Rule<unknown, TT> {
  const fallback = opts ? opts.default : null;
  return makeRule<unknown, TT>({
    parse: (ctx) => {
      if (!matchesFirst(ctx.peek(), rule.first())) return fallback;
      if (rule.backtracks) {
        const result = ctx.tryParse(rule);
        return result === null ? fallback : result;
      }
      return rule.parse(ctx);
    },
    first: () => rule.first(),
    expected: (labels) => rule.expected(labels),
    nullable: true,
  });
}

// --- delimited() / sepBy() ---

const matchLabel = (match: TokenMatch<string>) => match.value ?? match.type;

const eatMatch = <TT extends string>(ctx: ParseContext<TT>, match: TokenMatch<TT>, required: boolean) => {
  if (matchesToken(ctx.peek(), match)) {
    return ctx.next();
  }
  if (!required) return null;
  return croakExpected(ctx, quoteList(matchLabel(match)));
};

export function delimited<T, TT extends string>(
  open: TokenMatch<TT>,
  close: TokenMatch<TT>,
  separator: TokenMatch<TT>,
  item: Rule<T, TT>,
  opts: { interleaved?: boolean; recover?: boolean } = {},
): Rule<T[], TT> {
  const interleaved = opts.interleaved ?? false;
  const recover = opts.recover ?? false;

  return makeRule<T[], TT>({
    parse: (ctx) => {
      const items: T[] = [];
      let firstItem = true;
      let closed = false;

      // Non-interleaved bodies are separator-terminated lines: a run of
      // separators and trivia counts as one, so blank lines and comment lines
      // may appear between rows.
      const skipSoftSeparator = () => {
        ctx.skipTrivia();
        eatMatch(ctx, separator, true);
        while (true) {
          const tok = ctx.peek();
          if (tok === null) break;
          if (ctx.isTrivia(tok)) {
            ctx.next();
          } else if (matchesToken(tok, separator)) {
            ctx.next();
          } else {
            break;
          }
        }
      };

      eatMatch(ctx, open, true);
      if (!interleaved) skipSoftSeparator();
      while (!ctx.eof()) {
        if (matchesToken(ctx.peek(), close)) {
          ctx.next();
          closed = true;
          break;
        }

        if (interleaved && !firstItem) eatMatch(ctx, separator, true);
        try {
          items.push(item.parse(ctx));
        } catch (error) {
          if (!recover || !(error instanceof ParseError) || !ctx.report(error)) throw error;
          // Skip to this list's own next separator or close, counting nested
          // open/close pairs so an inner list's delimiters don't end the skip.
          // The loop consumes every token that isn't a depth-0 separator or
          // close, and the resumed outer loop consumes those — so recovery
          // always makes progress. The failed item is omitted (partial list).
          let depth = 0;
          while (true) {
            const tok = ctx.peek();
            if (tok === null) break;
            if (matchesToken(tok, open)) {
              depth++;
            } else if (matchesToken(tok, close)) {
              if (depth === 0) break;
              depth--;
            } else if (depth === 0 && matchesToken(tok, separator)) {
              break;
            }
            ctx.next();
          }
          firstItem = false;
          if (!interleaved && matchesToken(ctx.peek(), separator)) skipSoftSeparator();
          continue;
        }
        if (!interleaved) skipSoftSeparator();

        firstItem = false;
      }
      // The loop also ends at end of input; a strict grammar wants the close.
      if (!closed && ctx.strictDelimited) croakExpected(ctx, quoteList(matchLabel(close)));

      return items;
    },
    first: () => [open],
    expected: () => quoteList(matchLabel(open)),
  });
}

// Bare separated list with no enclosing delimiters: `item (sep item)*`.
export function sepBy<T, TT extends string>(item: Rule<T, TT>, separator: TokenMatch<TT>): Rule<T[], TT> {
  return makeRule<T[], TT>({
    parse: (ctx) => {
      const items: T[] = [item.parse(ctx)];
      while (matchesToken(ctx.peek(), separator)) {
        ctx.next();
        items.push(item.parse(ctx));
      }
      return items;
    },
    first: () => item.first(),
    expected: (labels) => item.expected(labels),
  });
}

// --- repeat() ---

export function repeat<T, TT extends string>(
  rule: Rule<T, TT>,
  opts: { until?: readonly TokenMatch<TT>[] } = {},
): Rule<T[], TT> {
  const { until = [] } = opts;

  return makeRule<T[], TT>({
    parse: (ctx) => {
      const items: T[] = [];
      while (true) {
        try {
          ctx.skipTrivia();
          const tok = ctx.peek();
          if (tok === null) break;
          if (until.some((match) => matchesToken(tok, match))) break;
          if (!matchesFirst(tok, rule.first())) {
            croakExpected(ctx, rule.expected(contextLabels(ctx)));
          }
          items.push(rule.parse(ctx));
        } catch (error) {
          if (!(error instanceof ParseError)) throw error;
          const before = ctx.consumed();
          // Recovery mode records the diagnostic and resynchronizes; strict
          // mode rethrows on the first failure.
          if (!ctx.recover(error)) throw error;
          // Guarantee progress when the sync point is where we already stand.
          if (ctx.consumed() === before && !ctx.eof()) ctx.next();
        }
      }
      return items;
    },
    first: () => rule.first(),
    expected: (labels) => rule.expected(labels),
    nullable: true,
  });
}

// --- lazy() / custom() ---

export function lazy<T, TT extends string = string>(thunk: () => Rule<T, TT>): Rule<T, TT> {
  let cached: Rule<T, TT> | null = null;
  const resolve = () => (cached ??= thunk());
  return makeRule<T, TT>({
    parse: (ctx) => resolve().parse(ctx),
    first: () => resolve().first(),
    expected: (labels) => resolve().expected(labels),
  });
}

export function custom<T, TT extends string = string>(
  parse: (ctx: ParseContext<TT>) => T,
  meta: {
    expected: string;
    first: readonly FirstEntry<TT>[];
    /** @deprecated Never called by parser-kit. Printing will be provided by `@parser-kit/core/print`; this option was never wired up and will be removed before 1.0. */
    print?: (value: T, out: Printer) => void;
  },
): Rule<T, TT> {
  return makeRule<T, TT>({
    parse,
    first: () => meta.first,
    expected: () => meta.expected,
    print: meta.print,
  });
}
