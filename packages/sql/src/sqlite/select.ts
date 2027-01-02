// SQLite's queries: SELECT, compound queries, WITH, VALUES, the FROM clause
// (tables, table-valued functions, subqueries, parenthesised joins, every
// join kind), WHERE / GROUP BY / HAVING / WINDOW / ORDER BY / LIMIT, and the
// window specifications calls use after OVER. After SQLite 3.55's `parse.y`
// (3.39 accepted too: what either engine accepts parses). grammar.ts builds it
// over the expression rules.
//
// SQLite's shapes, which the AST keeps:
//
// - A compound is a chain of oneselects (a SELECT or a VALUES), never
//   parenthesised; WITH only at the start. ORDER BY and LIMIT may follow any
//   oneselect, but SQLite refuses one on a non-last oneselect once the whole
//   query is read (`parserDoubleLinkSelect`), so the tree keeps them on the
//   Query.
// - FROM is a flat list: items joined by `,` or `[words] JOIN`, each with its
//   own ON or USING (ON after a comma too). Parentheses are kept, since `(t
//   join u) x` is a nested subquery to SQLite.
// - WINDOW, OVER and FILTER are keywords only where SQLite's tokenizer makes
//   them so (`windowKeyword` in tokens.ts); every bare name is read through
//   `nameAt`, which asks it.
//
// Checks raised from parser actions are mirrored with SQLite's timing (pending
// checks, raised by the statement root once the token after their reduction is
// read), each recorded as overriding: SQLite keeps the last message an action
// sets while one token is processed, and these actions don't yield to an
// earlier one. They are the compound clause order, an unknown join type, ON or
// USING on the first FROM item, and an unsupported frame. grammar.ts adds the
// window-call checks, tables.ts the view parameters.
//
// The rules never backtrack: every decision peeks.

import type { Position, Span } from "@parser-kit/core";
import type { Expr, OrderItem, QualifiedName, Quote } from "./grammar";
import type { NamePosition } from "./keywords";
import { quoteOf, sourceBetween } from "./lexer";
import type { Name } from "./tables";
import {
  type Ctx,
  eatPunc,
  eatWord,
  expected,
  expectPunc,
  expectWord,
  isOp,
  isPunc,
  isWord,
  nameAt,
  nameText,
  type Tok,
  windowKeyword,
} from "./tokens";

// --- the AST ---

/** A query: an optional WITH, a body, and the ORDER BY and LIMIT that belong to the whole of it. */
export interface Query {
  kind: "query";
  with?: With;
  body: QueryBody;
  orderBy?: OrderItem[];
  limit?: Limit;
  span: Span;
}

export type QueryBody = Select | ValuesQuery | SetOp;

export interface With {
  recursive?: true;
  ctes: Cte[];
  span: Span;
}

export interface Cte {
  name: Name;
  columns?: Name[];
  materialized?: "materialized" | "not materialized";
  query: Query;
  span: Span;
}

/** One SELECT, without the ORDER BY and LIMIT its query holds. */
export interface Select {
  kind: "select";
  quantifier?: "distinct" | "all";
  items: SelectItem[];
  from?: From;
  where?: Expr;
  groupBy?: Expr[];
  having?: Expr;
  windows?: NamedWindow[];
  span: Span;
}

export type SelectItem =
  | { kind: "star"; span: Span }
  /** `t.*` (no schema: `main.t.*` is a syntax error). */
  | { kind: "tableStar"; table: Name; span: Span }
  | { kind: "expr"; expr: Expr; alias?: Alias; span: Span };

/** `AS name` (`as`) or a bare alias: a word, a quoted name or a string. */
export interface Alias {
  name: string;
  quote?: Quote;
  as?: true;
  /** Where the name (or string) was written, without AS (set by the parser). */
  span?: Span;
}

/** `VALUES (…), (…)`: SQLite takes rows of different sizes at parse time on 3.39 (the union rule). */
export interface ValuesQuery {
  kind: "values";
  rows: Expr[][];
  span: Span;
}

export interface SetOp {
  kind: "setOp";
  op: "union" | "union all" | "intersect" | "except";
  left: QueryBody;
  /** A oneselect: SQLite never parenthesises one, so the right side is never a set operation. */
  right: Select | ValuesQuery;
  span: Span;
}

/** `LIMIT count [OFFSET offset]`, or with `comma` `LIMIT offset, count` (kept as written). */
export interface Limit {
  count: Expr;
  offset?: Expr;
  comma?: true;
}

/** A FROM clause: its first item has no join; every later one has one. */
export interface From {
  items: FromItem[];
  span: Span;
}

export type JoinWord = "natural" | "left" | "outer" | "right" | "full" | "inner" | "cross";

/** How a FROM item joins the ones before it: a comma, or JOIN after up to three words (`sqlite3JoinType`'s). */
export type Join = { kind: "comma" } | { kind: "join"; words: JoinWord[] };

/** A FROM item: its join (none on the first), the table it reads, and ON or USING. */
export interface FromItem {
  join?: Join;
  ref: TableRef;
  on?: Expr;
  using?: Name[];
  span: Span;
}

export type TableRef =
  | {
      kind: "table";
      /** One or two parts (`schema.table`). */
      name: QualifiedName;
      alias?: Alias;
      indexed?: { by: Name } | { not: true };
      span: Span;
    }
  /** A table-valued function: `name(args)`. */
  | { kind: "function"; name: QualifiedName; args: Expr[]; alias?: Alias; span: Span }
  | { kind: "subquery"; query: Query; alias?: Alias; span: Span }
  /** `( from )`, kept as written. */
  | { kind: "parens"; from: From; alias?: Alias; span: Span };

export interface NamedWindow {
  name: Name;
  spec: WindowSpec;
  span: Span;
}

export interface WindowSpec {
  kind: "windowSpec";
  /** The window it builds on (`(w ORDER BY a)`). */
  base?: Name;
  partitionBy?: Expr[];
  orderBy?: OrderItem[];
  frame?: Frame;
  span: Span;
}

export interface Frame {
  unit: "rows" | "range" | "groups";
  start: FrameBound;
  /** With BETWEEN. Without it, SQLite takes CURRENT ROW as the end. */
  end?: FrameBound;
  exclude?: "no others" | "current row" | "group" | "ties";
}

export type FrameBound =
  | { kind: "unboundedPreceding" | "unboundedFollowing" | "currentRow" }
  | { kind: "preceding" | "following"; value: Expr };

/** OVER's window: a name, or a specification. */
export type Over = { kind: "windowName"; name: Name } | WindowSpec;

// --- what the expression grammar lends ---

export interface QueryKit {
  expr(ctx: Ctx): Expr;
  orderItem(ctx: Ctx): OrderItem;
  /** Records a check on what was just read, to fire once the token after it is read. */
  pend(ctx: Ctx, message: string, span: Span, overrides?: boolean): void;
  /** A parenthesised list of column names, with L4's column-list check (`eidlist`). */
  columnList(ctx: Ctx): Name[];
}

export interface Queries {
  /** A whole query (WITH, a compound, ORDER BY, LIMIT), the cursor on SELECT, VALUES or WITH, or with `w` read already. */
  query(ctx: Ctx, w?: With): Query;
  /** A WITH clause, the cursor on WITH (L6: a statement's WITH before INSERT, UPDATE or DELETE). */
  withClause(ctx: Ctx): With;
  /** FROM's items, the cursor on the first (L6: UPDATE … FROM). */
  from(ctx: Ctx): From;
  /** A result column (L6: RETURNING). */
  selectItem(ctx: Ctx): SelectItem;
  /** A window after OVER, the cursor after OVER. */
  over(ctx: Ctx): Over;
}

/** Whether a token starts a query: SELECT, VALUES or WITH (after `(`, WITH always does). */
export const startsQuery = (tok: Tok | null): boolean => isWord(tok, "select", "values", "with");

const spanFrom = (start: Position, ctx: Ctx): Span => ({ start, end: ctx.lastEnd() });

const quoteOfToken = (tok: Tok): Quote | undefined => (tok.type === "string" ? "'" : quoteOf(tok));
const nameOf = (tok: Tok): Name => {
  const quote = quoteOfToken(tok);
  return quote === undefined ? { name: nameText(tok) } : { name: nameText(tok), quote };
};
const rawText = (tok: Tok): string => sourceBetween(tok, tok) ?? tok.value;
const qualified = (parts: Name[]): QualifiedName =>
  parts.some((p) => p.quote !== undefined)
    ? { parts: parts.map((p) => p.name), quotes: parts.map((p) => p.quote ?? null) }
    : { parts: parts.map((p) => p.name) };

const JOIN_WORDS: Record<JoinWord, number> = {
  natural: 1,
  left: 2 | 4,
  outer: 4,
  right: 8 | 4,
  full: 2 | 8 | 4,
  inner: 16,
  cross: 16 | 32,
};
/** Whether a word is one of `sqlite3JoinType`'s seven (not an Object.prototype key). */
export const isJoinWord = (word: string): word is JoinWord => Object.hasOwn(JOIN_WORDS, word);
const LEFT = 2;
const OUTER = 4;
const RIGHT = 8;
const INNER = 16;
const JOIN_KW = new Set(["cross", "full", "inner", "left", "natural", "outer", "right"]);

/** `sqlite3JoinType`'s verdict on the words before JOIN: refused when unknown or contradictory. */
export const joinTypeError = (words: readonly string[]): boolean => {
  let type = 0;
  for (const word of words) {
    // An own key only: `constructor` and `__proto__` are words too, which SQLite refuses.
    if (!isJoinWord(word)) return true;
    type |= JOIN_WORDS[word];
  }
  return (type & (INNER | OUTER)) === (INNER | OUTER) || (type & (OUTER | LEFT | RIGHT)) === OUTER;
};

/** `sqlite3WindowAlloc`'s check: a frame that ends before it starts. Without BETWEEN the end is CURRENT ROW. */
export const frameError = (frame: Frame): boolean => {
  const start = frame.start.kind;
  const end = frame.end?.kind ?? "currentRow";
  return (
    (start === "currentRow" && end === "preceding") ||
    (start === "following" && (end === "preceding" || end === "currentRow"))
  );
};

const SET_OPS = ["union", "intersect", "except"];
const OP_NAMES: Record<SetOp["op"], string> = {
  union: "UNION",
  "union all": "UNION ALL",
  intersect: "INTERSECT",
  except: "EXCEPT",
};

export const buildQueries = (kit: QueryKit): Queries => {
  const { expr, orderItem, pend } = kit;

  /** A name in `position`: a quoted name, a string (`nm` takes one), or a word the position takes. */
  const nm = (ctx: Ctx, position: NamePosition, what = "a name"): Name => {
    const tok = ctx.peek();
    if (tok === null || !(tok.type === "string" || nameAt(ctx, position))) return expected(ctx, what);
    ctx.next();
    return nameOf(tok);
  };

  const exprList = (ctx: Ctx): Expr[] => {
    const items = [expr(ctx)];
    while (eatPunc(ctx, ",")) items.push(expr(ctx));
    return items;
  };
  const sortList = (ctx: Ctx): OrderItem[] => {
    const items = [orderItem(ctx)];
    while (eatPunc(ctx, ",")) items.push(orderItem(ctx));
    return items;
  };

  /** `AS nm`, or a bare alias where `bare` takes the word (a string or a quoted name always): `as(X)`. */
  const alias = (ctx: Ctx, bare: NamePosition): Alias | undefined => {
    if (eatWord(ctx, "as")) {
      const at = ctx.position();
      const name = nm(ctx, "column", "an alias");
      return { ...name, as: true, span: spanFrom(at, ctx) };
    }
    const tok = ctx.peek();
    if (tok !== null && (tok.type === "string" || nameAt(ctx, bare))) {
      ctx.next();
      return { ...nameOf(tok), span: tok.position };
    }
    return undefined;
  };

  // --- WITH ---

  /**
   * A CTE, its name in `position`: RECURSIVE is the keyword only right after
   * WITH, so only the first name with no RECURSIVE before it refuses the word
   * (`cte`); every other is an `nm` (`column`).
   */
  const cte = (ctx: Ctx, position: "cte" | "column"): Cte => {
    const start = ctx.position();
    const name: Name = { ...nm(ctx, position, "a CTE name"), span: spanFrom(start, ctx) };
    const columns = isPunc(ctx.peek(), "(") ? kit.columnList(ctx) : undefined;
    expectWord(ctx, "as");
    let materialized: Cte["materialized"];
    if (eatWord(ctx, "materialized")) materialized = "materialized";
    else if (isWord(ctx.peek(), "not") && isWord(ctx.peekAhead(1), "materialized")) {
      ctx.next();
      ctx.next();
      materialized = "not materialized";
    }
    expectPunc(ctx, "(");
    if (!startsQuery(ctx.peek())) return expected(ctx, "SELECT, VALUES or WITH");
    const q = query(ctx);
    expectPunc(ctx, ")");
    return {
      name,
      ...(columns !== undefined && { columns }),
      ...(materialized !== undefined && { materialized }),
      query: q,
      span: spanFrom(start, ctx),
    };
  };

  const withClause = (ctx: Ctx): With => {
    const start = ctx.position();
    expectWord(ctx, "with");
    const recursive = eatWord(ctx, "recursive");
    const ctes = [cte(ctx, recursive ? "column" : "cte")];
    while (eatPunc(ctx, ",")) ctes.push(cte(ctx, "column"));
    return { ...(recursive && { recursive: true as const }), ctes, span: spanFrom(start, ctx) };
  };

  // --- FROM ---

  const usingList = (ctx: Ctx): Name[] => {
    expectPunc(ctx, "(");
    const names = [nm(ctx, "column", "a column name")];
    while (eatPunc(ctx, ",")) names.push(nm(ctx, "column", "a column name"));
    expectPunc(ctx, ")");
    return names;
  };

  /** The join before a FROM item, the cursor on it, or undefined when none follows. */
  const joinOp = (ctx: Ctx): Join | undefined => {
    if (eatPunc(ctx, ",")) return { kind: "comma" };
    if (eatWord(ctx, "join")) return { kind: "join", words: [] };
    const tok = ctx.peek();
    if (tok === null || tok.type !== "ident" || !JOIN_KW.has(tok.value)) return undefined;
    // JOIN_KW [nm [nm]] JOIN: the words after the first are any `nm`, checked by sqlite3JoinType once the
    // token after JOIN is read.
    ctx.next();
    const words: Tok[] = [tok];
    while (words.length < 3 && !isWord(ctx.peek(), "join")) {
      const next = ctx.peek();
      if (next === null || !(next.type === "string" || nameAt(ctx, "column"))) break;
      ctx.next();
      words.push(next);
    }
    const last = expectWord(ctx, "join");
    const text = words.map((w) => (w.type === "ident" ? w.value : rawText(w)));
    if (joinTypeError(text)) {
      pend(
        ctx,
        `unknown join type: ${words.map(rawText).join(" ")}`,
        { start: tok.position.start, end: last.position.end },
        true,
      );
    }
    return { kind: "join", words: text.filter(isJoinWord) };
  };

  /** One FROM item's table reference, the cursor on it. */
  const tableRef = (ctx: Ctx): TableRef => {
    const start = ctx.position();
    if (eatPunc(ctx, "(")) {
      if (startsQuery(ctx.peek())) {
        const q = query(ctx);
        expectPunc(ctx, ")");
        const a = alias(ctx, "tableAlias");
        return { kind: "subquery", query: q, ...(a !== undefined && { alias: a }), span: spanFrom(start, ctx) };
      }
      const inner = from(ctx);
      expectPunc(ctx, ")");
      const a = alias(ctx, "tableAlias");
      return { kind: "parens", from: inner, ...(a !== undefined && { alias: a }), span: spanFrom(start, ctx) };
    }
    const parts = [nm(ctx, "column", "a table name")];
    if (eatPunc(ctx, ".")) parts.push(nm(ctx, "column", "a table name"));
    const name = qualified(parts);
    const nameSpan = spanFrom(start, ctx);
    if (eatPunc(ctx, "(")) {
      const args = isPunc(ctx.peek(), ")") ? [] : exprList(ctx);
      expectPunc(ctx, ")");
      const a = alias(ctx, "tableAlias");
      return { kind: "function", name, args, ...(a !== undefined && { alias: a }), span: spanFrom(start, ctx) };
    }
    const a = alias(ctx, "tableAlias");
    let indexed: { by: Name } | { not: true } | undefined;
    if (isWord(ctx.peek(), "indexed")) {
      ctx.next();
      expectWord(ctx, "by");
      indexed = { by: nm(ctx, "column", "an index name") };
    } else if (isWord(ctx.peek(), "not")) {
      ctx.next();
      expectWord(ctx, "indexed");
      indexed = { not: true };
    }
    return {
      kind: "table",
      name: { ...name, span: nameSpan },
      ...(a !== undefined && { alias: a }),
      ...(indexed !== undefined && { indexed }),
      span: spanFrom(start, ctx),
    };
  };

  /** `seltablist`: FROM's items, the cursor on the first. */
  const from = (ctx: Ctx): From => {
    const start = ctx.position();
    const items: FromItem[] = [];
    let join: Join | undefined;
    do {
      const at = ctx.position();
      const ref = tableRef(ctx);
      let on: Expr | undefined;
      let using: Name[] | undefined;
      const keyword = ctx.peek();
      if (eatWord(ctx, "on")) on = expr(ctx);
      else if (eatWord(ctx, "using")) using = usingList(ctx);
      const item: FromItem = {
        ...(join !== undefined && { join }),
        ref,
        ...(on !== undefined && { on }),
        ...(using !== undefined && { using }),
        span: spanFrom(at, ctx),
      };
      // sqlite3SrcListAppendFromTerm, as the item is reduced.
      if (items.length === 0 && keyword !== null && (on !== undefined || using !== undefined)) {
        pend(ctx, `a JOIN clause is required before ${on !== undefined ? "ON" : "USING"}`, keyword.position, true);
      }
      items.push(item);
      join = joinOp(ctx);
    } while (join !== undefined);
    return { items, span: spanFrom(start, ctx) };
  };

  // --- windows ---

  const frameBound = (ctx: Ctx, end: boolean): FrameBound => {
    if (isWord(ctx.peek(), "unbounded")) {
      ctx.next();
      expectWord(ctx, end ? "following" : "preceding");
      return { kind: end ? "unboundedFollowing" : "unboundedPreceding" };
    }
    if (isWord(ctx.peek(), "current")) {
      ctx.next();
      expectWord(ctx, "row");
      return { kind: "currentRow" };
    }
    const value = expr(ctx);
    const tok = ctx.peek();
    if (!isWord(tok, "preceding", "following")) return expected(ctx, "PRECEDING or FOLLOWING");
    ctx.next();
    return { kind: tok.value as "preceding" | "following", value };
  };

  const frame = (ctx: Ctx): Frame | undefined => {
    const tok = ctx.peek();
    if (!isWord(tok, "rows", "range", "groups")) return undefined;
    const start = ctx.position();
    ctx.next();
    const unit = tok.value as Frame["unit"];
    let f: Frame;
    if (eatWord(ctx, "between")) {
      const first = frameBound(ctx, false);
      expectWord(ctx, "and");
      f = { unit, start: first, end: frameBound(ctx, true) };
    } else f = { unit, start: frameBound(ctx, false) };
    if (eatWord(ctx, "exclude")) {
      if (eatWord(ctx, "no")) {
        expectWord(ctx, "others");
        f.exclude = "no others";
      } else if (eatWord(ctx, "current")) {
        expectWord(ctx, "row");
        f.exclude = "current row";
      } else if (eatWord(ctx, "group")) f.exclude = "group";
      else if (eatWord(ctx, "ties")) f.exclude = "ties";
      else return expected(ctx, "NO OTHERS, CURRENT ROW, GROUP or TIES");
    }
    // sqlite3WindowAlloc, as the frame is reduced.
    if (frameError(f)) pend(ctx, "unsupported frame specification", spanFrom(start, ctx), true);
    return f;
  };

  /** A window specification inside its parentheses, the cursor after `(`. */
  const windowSpec = (ctx: Ctx, start: Position): WindowSpec => {
    const base = ctx.peek()?.type === "string" || nameAt(ctx, "windowBase") ? nameOf(ctx.next()!) : undefined;
    let partitionBy: Expr[] | undefined;
    if (eatWord(ctx, "partition")) {
      expectWord(ctx, "by");
      partitionBy = exprList(ctx);
    }
    let orderBy: OrderItem[] | undefined;
    if (eatWord(ctx, "order")) {
      expectWord(ctx, "by");
      orderBy = sortList(ctx);
    }
    const f = frame(ctx);
    expectPunc(ctx, ")");
    return {
      kind: "windowSpec",
      ...(base !== undefined && { base }),
      ...(partitionBy !== undefined && { partitionBy }),
      ...(orderBy !== undefined && { orderBy }),
      ...(f !== undefined && { frame: f }),
      span: spanFrom(start, ctx),
    };
  };

  const over = (ctx: Ctx): Over => {
    const start = ctx.position();
    if (eatPunc(ctx, "(")) return windowSpec(ctx, start);
    return { kind: "windowName", name: nm(ctx, "window", "a window name") };
  };

  /**
   * A WINDOW-clause definition, its name in `position`: SQLite's tokenizer
   * decides only the word right after WINDOW (`window`); a later name is an
   * `nm` (`column`).
   */
  const namedWindow = (ctx: Ctx, position: "window" | "column"): NamedWindow => {
    const start = ctx.position();
    const name = nm(ctx, position, "a window name");
    expectWord(ctx, "as");
    const specStart = ctx.position();
    expectPunc(ctx, "(");
    return { name, spec: windowSpec(ctx, specStart), span: spanFrom(start, ctx) };
  };

  // --- SELECT, VALUES and compounds ---

  const selectItem = (ctx: Ctx): SelectItem => {
    const start = ctx.position();
    if (isOp(ctx.peek(), "*")) {
      ctx.next();
      return { kind: "star", span: spanFrom(start, ctx) };
    }
    const tok = ctx.peek();
    if (
      tok !== null &&
      (tok.type === "string" || nameAt(ctx, "qualifier")) &&
      isPunc(ctx.peekAhead(1), ".") &&
      isOp(ctx.peekAhead(2), "*")
    ) {
      ctx.next();
      ctx.next();
      ctx.next();
      return { kind: "tableStar", table: nameOf(tok), span: spanFrom(start, ctx) };
    }
    const e = expr(ctx);
    const a = alias(ctx, "alias");
    return { kind: "expr", expr: e, ...(a !== undefined && { alias: a }), span: spanFrom(start, ctx) };
  };

  /** A oneselect and the ORDER BY and LIMIT after it. */
  interface One {
    body: Select | ValuesQuery;
    orderBy?: OrderItem[];
    limit?: Limit;
  }

  const values = (ctx: Ctx): ValuesQuery => {
    const start = ctx.position();
    expectWord(ctx, "values");
    const rows: Expr[][] = [];
    do {
      expectPunc(ctx, "(");
      rows.push(exprList(ctx));
      expectPunc(ctx, ")");
    } while (eatPunc(ctx, ","));
    return { kind: "values", rows, span: spanFrom(start, ctx) };
  };

  const oneSelect = (ctx: Ctx): One => {
    if (isWord(ctx.peek(), "values")) return { body: values(ctx) };
    const start = ctx.position();
    expectWord(ctx, "select");
    let quantifier: Select["quantifier"];
    if (isWord(ctx.peek(), "distinct", "all")) quantifier = ctx.next()!.value as "distinct" | "all";
    const items = [selectItem(ctx)];
    while (eatPunc(ctx, ",")) items.push(selectItem(ctx));
    const f = eatWord(ctx, "from") ? from(ctx) : undefined;
    const where = eatWord(ctx, "where") ? expr(ctx) : undefined;
    let groupBy: Expr[] | undefined;
    if (eatWord(ctx, "group")) {
      expectWord(ctx, "by");
      groupBy = exprList(ctx);
    }
    const having = eatWord(ctx, "having") ? expr(ctx) : undefined;
    let windows: NamedWindow[] | undefined;
    if (isWord(ctx.peek(), "window") && windowKeyword(ctx)) {
      ctx.next();
      windows = [namedWindow(ctx, "window")];
      while (eatPunc(ctx, ",")) windows.push(namedWindow(ctx, "column"));
    }
    const body: Select = {
      kind: "select",
      ...(quantifier !== undefined && { quantifier }),
      items,
      ...(f !== undefined && { from: f }),
      ...(where !== undefined && { where }),
      ...(groupBy !== undefined && { groupBy }),
      ...(having !== undefined && { having }),
      ...(windows !== undefined && { windows }),
      span: spanFrom(start, ctx),
    };
    let orderBy: OrderItem[] | undefined;
    if (eatWord(ctx, "order")) {
      expectWord(ctx, "by");
      orderBy = sortList(ctx);
    }
    let limit: Limit | undefined;
    if (eatWord(ctx, "limit")) {
      const first = expr(ctx);
      if (eatWord(ctx, "offset")) limit = { count: first, offset: expr(ctx) };
      else if (eatPunc(ctx, ",")) limit = { count: expr(ctx), offset: first, comma: true };
      else limit = { count: first };
    }
    return { body, ...(orderBy !== undefined && { orderBy }), ...(limit !== undefined && { limit }) };
  };

  const setOp = (ctx: Ctx): SetOp["op"] | undefined => {
    const tok = ctx.peek();
    if (!isWord(tok, ...SET_OPS)) return undefined;
    ctx.next();
    if (tok.value === "union" && eatWord(ctx, "all")) return "union all";
    return tok.value as SetOp["op"];
  };

  const query = (ctx: Ctx, given?: With): Query => {
    const start = given?.span.start ?? ctx.position();
    const w = given ?? (isWord(ctx.peek(), "with") ? withClause(ctx) : undefined);
    const ones: One[] = [oneSelect(ctx)];
    const ops: SetOp["op"][] = [];
    let body: QueryBody = ones[0]!.body;
    for (let op = setOp(ctx); op !== undefined; op = setOp(ctx)) {
      const one = oneSelect(ctx);
      ones.push(one);
      ops.push(op);
      body = {
        kind: "setOp",
        op,
        left: body,
        right: one.body,
        span: { start: body.span.start, end: one.body.span.end },
      };
    }
    const last = ones[ones.length - 1]!;
    const q: Query = {
      kind: "query",
      ...(w !== undefined && { with: w }),
      body,
      ...(last.orderBy !== undefined && { orderBy: last.orderBy }),
      ...(last.limit !== undefined && { limit: last.limit }),
      span: spanFrom(start, ctx),
    };
    // parserDoubleLinkSelect, once the whole query is reduced: the last oneselect before the end with an ORDER
    // BY or LIMIT, named by the operator after it (ORDER BY over LIMIT).
    for (let i = ones.length - 2; i >= 0; i--) {
      const one = ones[i]!;
      if (one.orderBy === undefined && one.limit === undefined) continue;
      const clause = one.orderBy !== undefined ? "ORDER BY" : "LIMIT";
      pend(ctx, `${clause} clause should come after ${OP_NAMES[ops[i]!]} not before`, q.span, true);
      break;
    }
    return q;
  };

  return { query: (ctx, w) => query(ctx, w), over, withClause, from, selectItem };
};
