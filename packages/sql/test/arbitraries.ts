// Generators for the property tests (`property.test.ts`): random PostgreSQL
// expressions, queries, statements and scripts with comments, as SQL text.
//
// They build text, not trees, so every tree a property tests is one the parser
// produces, and a failure shrinks to readable SQL. Text they build must parse,
// by construction:
//
// - Parentheses by position. Each piece carries the binding power of its
//   outermost operator (`bp`, Infinity for an atom), read from the grammar's
//   own Pratt table (`expressionTable`) by operator. An operand goes bare only
//   where it binds tighter than its parent's operand position, or at the same
//   level where the tier chains: the left operand of a left-associative infix
//   tier (`a - b - c`), the operand of a prefix NOT (`not not a`), and the
//   operand of a cast or subscript (`a::int::text`, `a[1][2]`, though never a
//   cast before a subscript). Anywhere else it is wrapped.
//   That is stricter than the grammar needs (the printer's `precedence` view is
//   finer), on purpose: the generator mustn't share the printer's logic, or the
//   test would check the printer against itself. Random extra parentheses go on
//   top, so grouped trees are covered too.
// - A closed alphabet. Literals and quoted names use printable ASCII plus `'`,
//   `\`, `"`, `$` and LF: no NUL, no CR (bare CR is C1's; a follow-up adds it),
//   no non-ASCII (the lexer's `\p{L}` path stays with the fixed lists).
//
// A generated text that doesn't parse is triaged against the grammar first: the
// tiers come from the parser's table, so it may be a grammar or printer bug.

import { createInputStream } from "@parser-kit/core";
import fc from "fast-check";
import { expressionTable, RESERVED as GRAMMAR_RESERVED } from "../src/postgres/grammar";
import { postgres } from "../src/postgres/index";
import { PLAIN } from "./format-cases";

/** A piece of SQL and the binding power of its outermost operator (Infinity: an atom). */
export interface Piece {
  readonly t: string;
  readonly bp: number;
  /** A `::` cast, which a subscript can't follow bare: `x::int[][1]` reads as an array type. */
  readonly cast?: true;
}

const ATOM = Number.POSITIVE_INFINITY;
const atom = (t: string): Piece => ({ t, bp: ATOM });
const paren = (p: Piece): Piece => atom(`(${p.t})`);

// --- binding powers, from the grammar's table ---

/** The bp of the infix `ops` group that holds `op`, from `expressionTable`. */
const infixBp = (op: string): number => {
  for (const group of expressionTable.infix ?? []) {
    const ops = (group as { ops?: readonly string[] }).ops;
    if (ops?.includes(op)) return group.bp;
  }
  throw new Error(`no infix group holds ${op}`);
};
/** The bp of the group that builds `node` (a key of its printer-only `nodes`). */
const nodeBp = (kind: "infix" | "postfix", node: string): number => {
  for (const group of expressionTable[kind] ?? []) {
    const nodes = (group as { nodes?: readonly string[] | Record<string, unknown> }).nodes;
    if (nodes && (Array.isArray(nodes) ? nodes.includes(node) : node in nodes)) return group.bp;
  }
  throw new Error(`no ${kind} group builds ${node}`);
};
const prefixBp = (op: string): number => {
  for (const group of expressionTable.prefix ?? []) {
    if ((group as { ops?: readonly string[] }).ops?.includes(op)) return group.bp;
  }
  throw new Error(`no prefix group holds ${op}`);
};

/** Binary operators by tier, each with its bp; `left` tiers may chain on the left bare. */
const BINARY: readonly { ops: readonly string[]; bp: number; left: boolean }[] = [
  { ops: ["^"], bp: infixBp("^"), left: true },
  { ops: ["*", "/", "%"], bp: infixBp("*"), left: true },
  { ops: ["+", "-"], bp: infixBp("+"), left: true },
  {
    ops: ["||", "@>", "&", "|", "#", "<<", ">>", "->", "->>", "<@", "~", "!~", "~*", "@@"],
    bp: infixBp("||"),
    left: true,
  },
  // Comparisons don't associate in PostgreSQL: `a = b = c` is an error.
  { ops: ["<", ">", "<=", ">=", "=", "<>"], bp: infixBp("="), left: false },
  { ops: ["and"], bp: infixBp("and"), left: true },
  { ops: ["or"], bp: infixBp("or"), left: true },
];
// The bp-12 tier holds operators of other groups too; they all share one bp.
for (const tier of BINARY) for (const op of tier.ops) if (infixBp(op) !== tier.bp) throw new Error(`${op} moved tier`);

const BP = {
  sign: prefixBp("-"),
  bitNot: prefixBp("~"),
  not: prefixBp("not"),
  like: nodeBp("infix", "like"),
  between: nodeBp("infix", "between"),
  in: nodeBp("postfix", "in"),
  is: nodeBp("postfix", "is"),
  cast: nodeBp("postfix", "cast"),
  collate: nodeBp("postfix", "collate"),
  atTimeZone: nodeBp("postfix", "atTimeZone"),
  // `a OPERATOR(schema.op) b`.
  operator: nodeBp("infix", "op"),
};
/** The bp LIKE's pattern and BETWEEN's bounds are read at. */
const LIKE_RHS = BP.like + 1;

/** `p`, wrapped unless it binds tighter than `min` (or as tightly, when `equalOk`). */
const at = (p: Piece, min: number, equalOk = false): string =>
  p.bp > min || (equalOk && p.bp === min) ? p.t : `(${p.t})`;

// --- the alphabet ---

const PRINTABLE = fc.constantFrom(
  ..." !#%&()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[]^_`abcdefghijklmnopqrstuvwxyz{|}~",
);
const SPECIAL = fc.constantFrom("'", "\\", '"', "$", "\n");
/** Text from the closed alphabet; specials are rarer than printable characters. */
const text = (maxLength: number) =>
  fc
    .array(fc.oneof({ weight: 6, arbitrary: PRINTABLE }, { weight: 1, arbitrary: SPECIAL }), { maxLength })
    .map((cs) => cs.join(""));

/** Reserved words the generator writes as quoted names. */
const RESERVED = [
  "select",
  "from",
  "where",
  "order",
  "group",
  "table",
  "user",
  "all",
  "case",
  "end",
  "and",
  "or",
  "not",
  "null",
  "true",
  "limit",
  "check",
  "default",
  "column",
  "primary",
  "with",
];
const BARE = fc
  .tuple(
    fc.constantFrom(..."abcdefghijklmnopqrstuvwxyz_"),
    fc.array(fc.constantFrom(..."abcdefghijklmnopqrstuvwxyz0123456789_"), { maxLength: 6 }),
  )
  .map(([h, t]) => h + t.join(""))
  // The grammar refuses its reserved words as bare names (a few more than PostgreSQL does, such as `set`).
  .filter((name) => !GRAMMAR_RESERVED.has(name) && !RESERVED.includes(name) && !KEYWORDISH.has(name));
// Words that are keywords somewhere a bare column name can stand; quoted only.
const KEYWORDISH = new Set([
  "as",
  "in",
  "is",
  "on",
  "do",
  "if",
  "of",
  "to",
  "by",
  "at",
  "asc",
  "desc",
  "for",
  "into",
  "like",
  "between",
  "only",
  "over",
  "filter",
  "within",
  "isnull",
  "notnull",
  "similar",
  "ilike",
  "escape",
  "using",
  "array",
  "row",
  "any",
  "some",
  "exists",
  "cast",
  "collate",
  "union",
  "except",
  "intersect",
  "fetch",
  "offset",
  "having",
  "window",
  "returning",
  "values",
  "natural",
  "join",
  "left",
  "right",
  "full",
  "inner",
  "outer",
  "cross",
  "lateral",
  "then",
  "else",
  "when",
  "unique",
  "distinct",
  "symmetric",
  "trim",
  "position",
  "substring",
  "overlay",
  "extract",
  "coalesce",
  "nullif",
  "greatest",
  "least",
  "interval",
  "time",
  "timestamp",
  "zone",
  "local",
  "character",
  "varying",
  "national",
  "nchar",
  "char",
  "bit",
  "double",
  "precision",
  "float",
  "numeric",
  "decimal",
  "int",
  "integer",
  "smallint",
  "bigint",
  "real",
  "boolean",
  "dec",
  "setof",
  "none",
  "verbose",
  "analyze",
  "first",
  "last",
  "nulls",
  "rows",
  "range",
  "groups",
  "unbounded",
  "preceding",
  "following",
  "current",
  "exclude",
  "ties",
  "others",
]);
/** A name, unquoted or quoted (capitals, spaces, quotes, keywords inside quotes). */
const name = fc.oneof(
  { weight: 5, arbitrary: BARE },
  {
    weight: 1,
    arbitrary: fc
      .oneof(
        fc.constantFrom(...RESERVED, "Mixed", "with space", 'a"b', "1x"),
        text(6).filter((s) => s.length > 0 && !s.includes("\n")),
      )
      .map((s) => `"${s.replaceAll('"', '""')}"`),
  },
);

// --- literals ---

const stringLiteral = fc.oneof(
  { weight: 4, arbitrary: text(8).map((s) => `'${s.replaceAll("'", "''")}'`) },
  // E'' escapes: backslash escapes and a doubled quote.
  { weight: 1, arbitrary: text(6).map((s) => `E'${s.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}'`) },
  // Dollar quotes: a body that can't hold its own closing tag.
  {
    weight: 1,
    arbitrary: fc
      .tuple(fc.constantFrom("", "x", "tag"), text(8))
      .map(([tag, body]) => `$${tag}$${body.replaceAll("$", "")}$${tag}$`),
  },
);
const numberLiteral = fc.oneof(
  fc.nat(100000).map(String),
  fc.tuple(fc.nat(999), fc.nat(99)).map(([a, b]) => `${a}.${b}`),
  fc.tuple(fc.nat(9), fc.integer({ min: -5, max: 5 })).map(([a, e]) => `${a}e${e}`),
  fc.nat(99).map((n) => `.${n}`),
);
const literal: fc.Arbitrary<Piece> = fc.oneof(
  { weight: 3, arbitrary: numberLiteral.map(atom) },
  { weight: 3, arbitrary: stringLiteral.map(atom) },
  {
    weight: 1,
    arbitrary: fc
      .constantFrom(
        "null",
        "true",
        "false",
        "B'0101'",
        "X'1F'",
        "$1",
        "$2",
        "$1.f",
        "$1.*",
        "$1[1].f",
        "current_date",
        "current_user",
      )
      .map(atom),
  },
);

const TYPES = [
  "int",
  "integer",
  "bigint",
  "smallint",
  "text",
  "boolean",
  "numeric",
  "numeric(10, 2)",
  "varchar(20)",
  "char(3)",
  "double precision",
  "real",
  "timestamp",
  "timestamptz",
  "timestamp with time zone",
  "date",
  "interval",
  "jsonb",
  "uuid",
  "bytea",
  "bit varying(8)",
  "int[]",
  "text[][]",
  "pg_catalog.int4",
  '"MyType"',
];
const typeName = fc.constantFrom(...TYPES);

// --- expressions, queries and statements ---

// One depth for every recursive choice, so pieces stay small: past it, each
// `oneof` takes its first (non-recursive) branch and each option is absent.
const DEPTH_ID = "sql";
const DEPTH = { maxDepth: 3, depthIdentifier: DEPTH_ID, withCrossShrink: true } as const;
const OPT = { nil: undefined, depthIdentifier: DEPTH_ID, depthSize: "small" } as const;

const extraParens = fc.nat(9).map((n) => n === 9);
const list = <T>(arb: fc.Arbitrary<T>, min = 1, max = 3) => fc.array(arb, { minLength: min, maxLength: max });

interface Arbs {
  expr: Piece;
  atomExpr: Piece;
  compound: Piece;
  query: string;
  select: string;
}

const built = fc.letrec<Arbs>((tie) => {
  const expr = tie("expr") as fc.Arbitrary<Piece>;
  const query = tie("query") as fc.Arbitrary<string>;
  const select = tie("select") as fc.Arbitrary<string>;
  const sub = query.map((q) => `(${q})`);
  const exprs = (min = 1, max = 3) => list(expr, min, max).map((es) => es.map((e) => e.t).join(", "));

  const column = fc.oneof(
    { weight: 4, arbitrary: name },
    { weight: 1, arbitrary: fc.tuple(name, name).map(([a, b]) => `${a}.${b}`) },
  );
  const orderBy = list(
    fc
      .tuple(expr, fc.constantFrom("", " asc", " desc", " desc nulls last", " nulls first", " using <"))
      .map(([e, d]) => e.t + d),
  ).map((items) => ` order by ${items.join(", ")}`);
  const frame = fc.constantFrom(
    "",
    " rows between unbounded preceding and current row",
    " range unbounded preceding",
    " rows 2 preceding",
    " groups between 1 preceding and 1 following exclude ties",
  );
  const windowSpec = fc
    .tuple(fc.option(exprs(), OPT), fc.option(orderBy, OPT), frame)
    .map(([part, order, f]) =>
      [part ? `partition by ${part}` : "", order ? order.trimStart() : "", order ? f.trimStart() : ""]
        .filter(Boolean)
        .join(" "),
    );
  const call = fc.oneof(
    {
      weight: 3,
      arbitrary: fc
        .tuple(fc.constantFrom("f", "lower", "abs", "my_schema.fn", '"Fn"'), exprs(0, 3))
        .map(([f, a]) => `${f}(${a})`),
    },
    {
      weight: 2,
      arbitrary: fc
        .tuple(
          fc.constantFrom("count", "sum", "max", "string_agg", "array_agg"),
          fc.boolean(),
          exprs(1, 2),
          fc.option(orderBy, OPT),
          fc.option(expr, OPT),
          fc.option(windowSpec, OPT),
        )
        .map(([f, distinct, args, order, filter, over]) =>
          [
            `${f}(${distinct ? "distinct " : ""}${args}${order ?? ""})`,
            filter ? ` filter (where ${filter.t})` : "",
            over !== undefined ? ` over (${over})` : "",
          ].join(""),
        ),
    },
    {
      weight: 1,
      arbitrary: fc.option(windowSpec, OPT).map((over) => `count(*)${over !== undefined ? ` over (${over})` : ""}`),
    },
    { weight: 1, arbitrary: fc.tuple(expr, expr).map(([a, b]) => `f(a => ${a.t}, "b" => ${b.t})`) },
    { weight: 1, arbitrary: exprs(1, 2).map((a) => `f(variadic array[${a}])`) },
  );
  const special = fc.oneof(
    fc.tuple(fc.constantFrom("year", "month", "epoch", "dow"), expr).map(([f, e]) => `extract(${f} from ${e.t})`),
    fc.tuple(expr, expr).map(([a, b]) => `position(${at(a, BP.like)} in ${at(b, BP.like)})`),
    fc
      .tuple(expr, expr, fc.option(expr, OPT))
      .map(([s, f, n]) => `substring(${s.t} from ${f.t}${n ? ` for ${n.t}` : ""})`),
    // `trim(e)`, `trim([side] [chars] from e)`.
    fc
      .tuple(fc.constantFrom("", "leading ", "trailing ", "both "), fc.option(expr, OPT), expr)
      .map(([side, chars, e]) =>
        side || chars ? `trim(${side}${chars ? `${chars.t} ` : ""}from ${e.t})` : `trim(${e.t})`,
      ),
    fc.tuple(expr, expr, expr).map(([a, b, c]) => `overlay(${a.t} placing ${b.t} from ${c.t})`),
    fc.tuple(fc.constantFrom("coalesce", "nullif", "greatest", "least"), exprs(2, 3)).map(([f, a]) => `${f}(${a})`),
  );
  const caseExpr = fc
    .tuple(fc.option(expr, OPT), list(fc.tuple(expr, expr), 1, 3), fc.option(expr, OPT))
    .map(([subject, whens, otherwise]) =>
      [
        "case",
        subject ? ` ${subject.t}` : "",
        ...whens.map(([w, t]) => ` when ${w.t} then ${t.t}`),
        otherwise ? ` else ${otherwise.t}` : "",
        " end",
      ].join(""),
    );
  const atomExpr: fc.Arbitrary<Piece> = fc.oneof(
    DEPTH,
    { weight: 6, arbitrary: literal },
    { weight: 6, arbitrary: column.map(atom) },
    { weight: 2, arbitrary: call.map(atom) },
    { weight: 1, arbitrary: special.map(atom) },
    { weight: 1, arbitrary: caseExpr.map(atom) },
    { weight: 1, arbitrary: exprs(0, 3).map((a) => atom(`array[${a}]`)) },
    { weight: 1, arbitrary: exprs(2, 3).map((a) => atom(`row(${a})`)) },
    { weight: 1, arbitrary: fc.tuple(typeName, expr).map(([t, e]) => atom(`cast(${e.t} as ${t})`)) },
    { weight: 1, arbitrary: sub.map(atom) },
    {
      weight: 1,
      arbitrary: fc
        .tuple(fc.boolean(), sub)
        .map(([not, s]) => (not ? { t: `not exists ${s}`, bp: BP.not } : atom(`exists ${s}`))),
    },
    { weight: 1, arbitrary: fc.tuple(expr, name).map(([e, f]) => atom(`(${e.t}).${f}`)) },
  );
  const compound: fc.Arbitrary<Piece> = fc.oneof(
    DEPTH,
    {
      weight: 6,
      arbitrary: fc.tuple(fc.constantFrom(...BINARY), fc.nat(), expr, expr).map(([tier, i, l, r]): Piece => {
        const op = tier.ops[i % tier.ops.length]!;
        return { t: `${at(l, tier.bp, tier.left)} ${op} ${at(r, tier.bp)}`, bp: tier.bp };
      }),
    },
    {
      weight: 1,
      arbitrary: fc
        .tuple(fc.constantFrom("-", "+"), expr)
        // No space needed: an operand bare here is an atom or a cast, and neither
        // starts with a sign, so `--` (a comment) and `-+` can't form.
        .map(([op, e]): Piece => ({ t: `${op}${at(e, BP.sign)}`, bp: BP.sign })),
    },
    // A space after `~` keeps `~ ~a` from lexing as the one operator `~~`.
    { weight: 1, arbitrary: expr.map((e): Piece => ({ t: `~ ${at(e, BP.bitNot)}`, bp: BP.bitNot })) },
    { weight: 2, arbitrary: expr.map((e): Piece => ({ t: `not ${at(e, BP.not, true)}`, bp: BP.not })) },
    {
      weight: 2,
      arbitrary: fc
        .tuple(
          expr,
          fc.constantFrom("is null", "is not null", "is true", "is not false", "is unknown", "isnull", "notnull"),
        )
        .map(([e, test]): Piece => ({ t: `${at(e, BP.is)} ${test}`, bp: BP.is })),
    },
    {
      weight: 1,
      arbitrary: fc.tuple(expr, fc.boolean(), expr).map(
        ([a, not, b]): Piece => ({
          t: `${at(a, BP.is)} is ${not ? "not " : ""}distinct from ${at(b, BP.is + 1)}`,
          bp: BP.is,
        }),
      ),
    },
    {
      weight: 2,
      arbitrary: fc
        .tuple(
          expr,
          fc.constantFrom("like", "not like", "ilike", "not ilike", "similar to", "not similar to"),
          expr,
          fc.option(expr, OPT),
        )
        .map(
          ([e, op, p, esc]): Piece => ({
            t: `${at(e, BP.like)} ${op} ${at(p, LIKE_RHS)}${esc ? ` escape ${at(esc, LIKE_RHS)}` : ""}`,
            bp: BP.like,
          }),
        ),
    },
    {
      weight: 2,
      arbitrary: fc
        .tuple(
          expr,
          fc.constantFrom("between", "not between", "between symmetric", "not between symmetric"),
          expr,
          expr,
        )
        .map(
          ([e, op, lo, hi]): Piece => ({
            t: `${at(e, BP.between)} ${op} ${at(lo, LIKE_RHS)} and ${at(hi, LIKE_RHS)}`,
            bp: BP.between,
          }),
        ),
    },
    {
      weight: 2,
      arbitrary: fc
        .tuple(
          expr,
          fc.boolean(),
          fc.oneof(
            exprs(1, 3).map((a) => `(${a})`),
            sub,
          ),
        )
        .map(([e, not, set]): Piece => ({ t: `${at(e, BP.in)} ${not ? "not in" : "in"} ${set}`, bp: BP.in })),
    },
    {
      weight: 1,
      arbitrary: fc
        .tuple(
          expr,
          fc.constantFrom("=", "<>", "<", ">="),
          fc.constantFrom("any", "all", "some"),
          fc.oneof(
            sub,
            expr.map((e) => `(${e.t})`),
          ),
        )
        .map(([e, op, q, set]): Piece => ({ t: `${at(e, infixBp("="))} ${op} ${q} ${set}`, bp: infixBp("=") })),
    },
    {
      weight: 2,
      arbitrary: fc
        .tuple(expr, typeName)
        .map(([e, t]): Piece => ({ t: `${at(e, BP.cast, true)}::${t}`, bp: BP.cast, cast: true })),
    },
    {
      weight: 1,
      arbitrary: fc.tuple(expr, expr, fc.option(fc.option(expr, OPT), OPT)).map(
        ([e, i, upper]): Piece => ({
          t: `${e.cast ? `(${e.t})` : at(e, BP.cast, true)}[${i.t}${upper === undefined ? "" : `:${upper?.t ?? ""}`}]`,
          bp: BP.cast,
        }),
      ),
    },
    { weight: 1, arbitrary: expr.map((e): Piece => ({ t: `${at(e, BP.collate)} collate "C"`, bp: BP.collate })) },
    {
      weight: 1,
      arbitrary: fc.tuple(expr, expr).map(
        ([e, z]): Piece => ({
          t: `${at(e, BP.atTimeZone)} at time zone ${at(z, BP.atTimeZone + 1)}`,
          bp: BP.atTimeZone,
        }),
      ),
    },
    {
      weight: 1,
      arbitrary: fc.tuple(expr, expr).map(
        ([a, b]): Piece => ({
          t: `${at(a, BP.operator)} operator(pg_catalog.+) ${at(b, BP.operator)}`,
          bp: BP.operator,
        }),
      ),
    },
  );

  // --- queries ---
  const alias = fc.option(
    fc
      .tuple(name, fc.option(list(name, 1, 2), OPT))
      .map(([a, cols]) => ` as ${a}${cols ? `(${cols.join(", ")})` : ""}`),
    { ...OPT, nil: "" },
  );
  const sample = fc.option(
    fc
      .tuple(fc.constantFrom("system", "bernoulli"), exprs(1, 2), fc.option(expr, OPT))
      .map(([method, args, seed]) => ` tablesample ${method} (${args})${seed ? ` repeatable (${seed.t})` : ""}`),
    { ...OPT, nil: "" },
  );
  const tableRef = fc
    .tuple(fc.boolean(), column, alias, sample)
    .map(([only, t, a, ts]) => `${only ? "only " : ""}${t}${a}${ts}`);
  const fromItem: fc.Arbitrary<string> = fc.letrec<{ item: string }>((tieFrom) => ({
    item: fc.oneof(
      DEPTH,
      { weight: 4, arbitrary: tableRef },
      {
        weight: 1,
        arbitrary: fc
          .tuple(fc.boolean(), sub, name)
          .map(([lateral, s, a]) => `${lateral ? "lateral " : ""}${s} as ${a}`),
      },
      {
        weight: 1,
        arbitrary: fc
          .tuple(exprs(1, 2), fc.boolean(), name)
          .map(([a, ord, n]) => `generate_series(${a})${ord ? " with ordinality" : ""} as ${n}`),
      },
      {
        weight: 2,
        arbitrary: fc
          .tuple(
            tieFrom("item"),
            fc.constantFrom(
              "join",
              "inner join",
              "left join",
              "left outer join",
              "right join",
              "full join",
              "cross join",
              "natural join",
            ),
            tieFrom("item"),
            fc.oneof(
              expr.map((e) => ` on ${e.t}`),
              list(name, 1, 2).map((cols) => ` using (${cols.join(", ")})`),
            ),
            extraParens,
          )
          .map(([l, kind, r, cond, wrap]) => {
            // A join's right side is a single item or a parenthesised join.
            const right = / join /.test(r) ? `(${r})` : r;
            const bare = kind === "cross join" || kind === "natural join";
            const j = `${l} ${kind} ${right}${bare ? "" : cond}`;
            return wrap ? `(${j})` : j;
          }),
      },
    ),
  })).item;
  const groupBy = fc.oneof(
    { weight: 3, arbitrary: exprs(1, 3) },
    { weight: 1, arbitrary: fc.tuple(fc.constantFrom("rollup", "cube"), exprs(1, 2)).map(([f, a]) => `${f} (${a})`) },
    {
      weight: 1,
      arbitrary: list(
        fc.oneof(
          { weight: 3, arbitrary: exprs(0, 2).map((a) => `(${a})`) },
          // ROLLUP, CUBE and GROUPING SETS nested in GROUPING SETS, as PostgreSQL's group_by_item allows.
          {
            weight: 1,
            arbitrary: fc.tuple(fc.constantFrom("rollup", "cube"), exprs(1, 2)).map(([f, a]) => `${f} (${a})`),
          },
          { weight: 1, arbitrary: exprs(1, 2).map((a) => `grouping sets (${a})`) },
        ),
        1,
        2,
      ).map((sets) => `grouping sets (${sets.join(", ")})`),
    },
  );
  const selectItem = fc.oneof(
    { weight: 5, arbitrary: fc.tuple(expr, fc.option(name, OPT)).map(([e, a]) => (a ? `${e.t} as ${a}` : e.t)) },
    { weight: 1, arbitrary: fc.constantFrom("*", "t.*") },
  );
  const limit = fc.oneof(
    fc.nat(100).map((n) => ` limit ${n}`),
    fc.tuple(fc.nat(100), fc.nat(100)).map(([n, o]) => ` limit ${n} offset ${o}`),
    fc.tuple(fc.nat(100), fc.boolean()).map(([n, ties]) => ` fetch first ${n} rows ${ties ? "with ties" : "only"}`),
  );
  const selectCore = fc
    .record(
      {
        distinct: fc.constantFrom("", "distinct ", "all "),
        on: fc.option(exprs(1, 2), OPT),
        items: list(selectItem, 1, 3),
        from: fc.option(list(fromItem, 1, 2), OPT),
        where: fc.option(expr, OPT),
        group: fc.option(groupBy, OPT),
        having: fc.option(expr, OPT),
        // `WINDOW w AS (…)`, the second one built on the first.
        window: fc.option(fc.tuple(windowSpec, fc.option(orderBy, OPT)), OPT),
      },
      { requiredKeys: ["items"] },
    )
    .map((s) =>
      [
        "select ",
        s.on && s.distinct === "distinct " ? `distinct on (${s.on}) ` : (s.distinct ?? ""),
        s.items.join(", "),
        s.from ? ` from ${s.from.join(", ")}` : "",
        s.where ? ` where ${s.where.t}` : "",
        s.group ? ` group by ${s.group}` : "",
        s.having ? ` having ${s.having.t}` : "",
        s.window ? ` window w1 as (${s.window[0]})${s.window[1] ? `, w2 as (w1${s.window[1]})` : ""}` : "",
      ].join(""),
    );
  const simple = fc.oneof(
    DEPTH,
    { weight: 5, arbitrary: selectCore },
    // VALUES rows all have the same number of columns.
    {
      weight: 1,
      arbitrary: fc
        .integer({ min: 1, max: 3 })
        .chain((width) =>
          list(
            list(expr, width, width).map((r) => `(${r.map((e) => e.t).join(", ")})`),
            1,
            2,
          ),
        )
        .map((rows) => `values ${rows.join(", ")}`),
    },
    { weight: 1, arbitrary: column.map((t) => `table ${t}`) },
  );
  // WITH TIES needs an ORDER BY and takes no locking clause.
  const tail = fc
    .tuple(
      fc.option(orderBy, { ...OPT, nil: "" }),
      fc.option(limit, { ...OPT, nil: "" }),
      fc.constantFrom("", "", "", " for update", " for share skip locked"),
    )
    .map(([order, lim, lock]) => {
      const ties = lim.includes("with ties");
      return order + (ties && !order ? lim.replace("with ties", "only") : lim) + (ties && order ? "" : lock);
    });
  const setOp = fc.constantFrom("union", "union all", "intersect", "except all");
  const selectArb: fc.Arbitrary<string> = fc.oneof(
    DEPTH,
    { weight: 4, arbitrary: simple },
    {
      weight: 1,
      // Each arm of a set operation is a simple select or a parenthesised query.
      arbitrary: fc
        .tuple(
          fc.oneof(
            simple,
            query.map((q) => `(${q})`),
          ),
          setOp,
          fc.oneof(
            selectCore,
            query.map((q) => `(${q})`),
          ),
        )
        .map(([l, op, r]) => `${l} ${op} ${r}`),
    },
  );
  const cte = fc
    .tuple(name, fc.option(list(name, 1, 2), OPT), fc.constantFrom("", "materialized ", "not materialized "), query)
    .map(([n, cols, m, q]) => `${n}${cols ? `(${cols.join(", ")})` : ""} as ${m}(${q})`);
  const queryArb: fc.Arbitrary<string> = fc
    .tuple(fc.option(fc.tuple(fc.boolean(), list(cte, 1, 2)), OPT), select, tail)
    .map(([w, body, t]) => {
      // A tail on a set operation applies to the whole of it; on a `values` or `table` it needs no parentheses either.
      const head = w ? `with ${w[0] ? "recursive " : ""}${w[1].join(", ")} ` : "";
      return `${head}${body}${t}`;
    });

  return {
    expr: fc
      .oneof(DEPTH, { weight: 3, arbitrary: atomExpr }, { weight: 2, arbitrary: compound })
      .chain((e) => extraParens.map((wrap) => (wrap ? paren(e) : e))),
    atomExpr,
    compound,
    query: queryArb,
    select: selectArb,
  };
});

/** A whole expression, as a `Piece`. */
export const expression = built.expr;
/** A query (`SELECT`, `VALUES`, `TABLE`, set operations, CTEs). */
export const query = built.query;

const returning = fc.option(
  fc
    .oneof(
      fc.constant("*"),
      list(expression, 1, 2).map((es) => es.map((e) => e.t).join(", ")),
    )
    .map((r) => ` returning ${r}`),
  { ...OPT, nil: "" },
);
/** A statement: a query, or INSERT / UPDATE / DELETE built on queries and expressions. */
export const statement: fc.Arbitrary<string> = fc.oneof(
  { weight: 5, arbitrary: query },
  {
    weight: 1,
    arbitrary: fc
      .tuple(
        name,
        fc.option(list(name, 1, 3), OPT),
        // A query (VALUES-led ones included, with their set operations and
        // tails), bare VALUES rows built as such, or DEFAULT VALUES.
        fc.oneof(
          query,
          fc
            .integer({ min: 1, max: 3 })
            .chain((width) => list(list(expression, width, width), 1, 2))
            .map((rows) => `values ${rows.map((r) => `(${r.map((e) => e.t).join(", ")})`).join(", ")}`),
          fc.constant("default values"),
        ),
        fc.oneof(
          fc.constant(""),
          fc.constant(" on conflict do nothing"),
          fc.tuple(name, expression).map(([c, e]) => ` on conflict (${c}) do update set ${c} = ${e.t}`),
        ),
        returning,
      )
      .map(
        ([t, cols, src, conflict, ret]) =>
          `insert into ${t}${cols && src !== "default values" ? ` (${cols.join(", ")})` : ""} ${src}${conflict}${ret}`,
      ),
  },
  {
    weight: 1,
    arbitrary: fc
      .tuple(
        name,
        // A value is an expression or DEFAULT, bare or in parentheses.
        list(
          fc.tuple(
            name,
            fc.oneof(
              { weight: 6, arbitrary: expression.map((e) => e.t) },
              { weight: 1, arbitrary: fc.constantFrom("default", "(default)") },
            ),
          ),
          1,
          2,
        ),
        fc.option(name, OPT),
        fc.option(expression, OPT),
        returning,
      )
      .map(
        ([t, sets, from, where, ret]) =>
          `update ${t} set ${sets.map(([c, v]) => `${c} = ${v}`).join(", ")}${from ? ` from ${from}` : ""}${where ? ` where ${where.t}` : ""}${ret}`,
      ),
  },
  {
    weight: 1,
    arbitrary: fc
      .tuple(name, fc.option(name, OPT), fc.option(expression, OPT), returning)
      .map(
        ([t, using, where, ret]) =>
          `delete from ${t}${using ? ` using ${using}` : ""}${where ? ` where ${where.t}` : ""}${ret}`,
      ),
  },
);

// --- scripts with comments ---

const commentText = text(10).map((s) => s.replaceAll("*/", "* /").replaceAll("/*", "/ *").replaceAll("\n", " "));
/** A comment and the whitespace around it, with `nl` as the line end a `--` comment needs. */
const comment = fc.oneof(
  { weight: 2, arbitrary: commentText.map((t) => (nl: string) => ` -- ${t}${nl}`) },
  { weight: 2, arbitrary: commentText.map((t) => (_nl: string) => ` /* ${t} */ `) },
  {
    weight: 1,
    arbitrary: fc.tuple(commentText, commentText).map(
      ([a, b]) =>
        (_nl: string) =>
          ` /* ${a} /* ${b} */ */ `,
    ),
  },
  { weight: 1, arbitrary: fc.constant((nl: string) => `${nl}${nl}`) },
);

/** Where a comment may go in `sql`: before each token that starts plainly, as `format-cases.ts`'s `withComments` places them. */
export const plainTokenStarts = (sql: string): number[] => {
  const lines = [0];
  for (let i = sql.indexOf("\n"); i !== -1; i = sql.indexOf("\n", i + 1)) lines.push(i + 1);
  const starts: number[] = [];
  const stream = postgres.lexer.tokenize(createInputStream(sql));
  for (let token = stream.next(), i = 0; token !== null; token = stream.next(), i++) {
    if (i > 0 && PLAIN.has(token.type)) starts.push(lines[token.position.start.row - 1]! + token.position.start.col);
  }
  return starts;
};

/**
 * A script: 1–4 statements with comments put between tokens and statements.
 * The statements and the insertions are drawn independently (not chained on the
 * text), so both shrink; an insertion's `at` is taken modulo the places there are.
 */
export const script: fc.Arbitrary<string> = fc
  .record({
    statements: list(statement, 1, 4),
    insertions: fc.array(fc.record({ at: fc.nat(), comment }), { maxLength: 6 }),
    crlf: fc.boolean(),
    leading: fc.option(comment, OPT),
    trailing: fc.option(comment, OPT),
  })
  .map(({ statements, insertions, crlf, leading, trailing }) => {
    const nl = crlf ? "\r\n" : "\n";
    const body = statements.join(`;${nl}`);
    const starts = plainTokenStarts(body);
    const at = new Map<number, string>();
    if (starts.length > 0) {
      for (const { at: i, comment: c } of insertions) {
        const pos = starts[i % starts.length]!;
        at.set(pos, (at.get(pos) ?? "") + c(nl));
      }
    }
    let out = leading ? leading(nl) : "";
    let last = 0;
    for (const pos of [...at.keys()].sort((a, b) => a - b)) {
      out += body.slice(last, pos) + at.get(pos);
      last = pos;
    }
    return `${out + body.slice(last)};${trailing ? trailing(nl) : nl}`;
  });
