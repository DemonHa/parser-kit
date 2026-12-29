// SQL Server queries and views as text (T5a): SELECT and its clauses, set
// operations, parenthesised queries, WITH, ORDER BY / OFFSET / FETCH, FROM
// items and joins, the select items, and CREATE / ALTER VIEW. Keywords upper
// case, names bracketed only where they need it, spellings kept as the tree
// keeps them (INNER, OUTER, AS, ROW / ROWS, FIRST / NEXT, hint forms), so a
// printed query hashes like its source. Each clause goes on a line of its own
// when the query doesn't fit the width.
//
// expr.ts and this module import each other and use each other's exports only
// inside functions, never at module load.

import { type Doc, group, indent, join, line } from "@parser-kit/core/print";
import { clause, commaList, parenList, parens } from "../../shared/print/docs";
import { NotPrintableError } from "../../shared/print/errors";
import type { SelectItem } from "../grammar";
import {
  type Cte,
  type FunctionArg,
  type GroupItem,
  type IndexRef,
  type Query,
  type QueryTail,
  type Select,
  TABLE_HINTS,
  type TableHint,
  type TableRef,
  type Top,
  type ViewStmt,
} from "../select";
import { bracket, dotted, namePart, orderItems, print, str, windowSpec } from "./expr";

const kw = (word: string) => word.toUpperCase();
const names = (list: readonly string[]): string => `(${list.map(namePart).join(", ")})`;

// --- select items ---

/** An alias: a name, bracketed where it needs it (never `"…"`, a string under QUOTED_IDENTIFIER OFF), or a string. */
const itemAlias = (item: Extract<SelectItem, { kind: "expr" }>): string => {
  const text = item.alias!;
  if (item.aliasString) return str(text, item.aliasNational);
  return dotted([text]);
};

export const selectItem = (item: SelectItem): Doc => {
  switch (item.kind) {
    case "star":
      return item.qualifier.length === 0 ? "*" : `${dotted(item.qualifier)}.*`;
    case "assign":
      return group([item.variable, " ", item.op, indent([line, print(item.expr)])]);
    case "expr": {
      const value = print(item.expr);
      if (item.alias === undefined) return value;
      switch (item.aliasForm) {
        case "equals":
          return group([itemAlias(item), " =", indent([line, value])]);
        case "bare":
          return [value, " ", itemAlias(item)];
        default:
          return [value, " AS ", itemAlias(item)];
      }
    }
    default:
      throw new NotPrintableError((item as { kind: string }).kind);
  }
};

// --- FROM ---

const alias = (a: { name: string; as?: true } | undefined): Doc =>
  a === undefined ? "" : [a.as ? " AS " : " ", namePart(a.name)];

/** An index by id as its number; by name bracketed where a bare spelling would misread, a number-shaped one included. */
const indexRef = (r: IndexRef): string => ("id" in r ? r.id : namePart(r.name));

const hintDoc = (h: TableHint): string => {
  const name = kw(h.name);
  if (h.index !== undefined) {
    const refs = h.index.map(indexRef);
    return h.equals ? `${name} = ${refs[0]}` : `${name}(${refs.join(", ")})`;
  }
  if (h.seek !== undefined) return `${name}(${indexRef(h.seek.index)} ${names(h.seek.columns)})`;
  if (h.value !== undefined) return `${name} = ${h.value}`;
  return name;
};

const hintList = (hints: readonly TableHint[]): string =>
  hints.map((h, i) => (i === 0 ? "" : h.spaced ? " " : ", ") + hintDoc(h)).join("");

const columnsDoc = (columns: readonly string[] | undefined): string =>
  columns === undefined ? "" : ` ${names(columns)}`;

/**
 * A table-valued function's argument. A lone column spelled like a table hint
 * is bracketed: bare, `t(NOLOCK)` reads as the legacy hint.
 */
const functionArg = (a: FunctionArg, count: number): Doc => {
  if (a.kind === "default") return "DEFAULT";
  if (count === 1 && a.kind === "name" && a.parts.length === 1 && TABLE_HINTS.has(a.parts[0]!.toLowerCase())) {
    return bracket(a.parts[0]!);
  }
  return print(a);
};

const JOIN_WORDS = {
  inner: "INNER",
  left: "LEFT",
  right: "RIGHT",
  full: "FULL",
  cross: "CROSS",
} as const;

/**
 * A join's right side. CROSS JOIN and APPLY read one source there, so a join
 * on their right is parenthesised; a qualified join's right side reads back as
 * written, its own ON first.
 */
const rightSide = (t: TableRef, single: boolean): Doc =>
  single && (t.kind === "join" || t.kind === "apply") ? parens(group(tableRef(t))) : tableRef(t);

export const tableRef = (t: TableRef): Doc => {
  switch (t.kind) {
    case "table": {
      const h = t.hints;
      const legacy = h?.legacy ? `(${hintDoc(h.hints[0]!)})` : "";
      return [
        dotted(t.name),
        h?.legacy && h.beforeAlias ? ` ${legacy}` : "",
        alias(t.alias),
        h === undefined || h.beforeAlias ? "" : h.legacy ? ` ${legacy}` : ` WITH (${hintList(h.hints)})`,
      ];
    }
    case "variable":
      return [t.name, alias(t.alias)];
    case "derived":
      return [parens(query(t.query)), alias(t.alias), columnsDoc(t.columns)];
    case "values":
      return [
        parens(["VALUES", indent([line, commaList(t.rows.map((row) => parenList(row.map(print))))])]),
        alias(t.alias),
        columnsDoc(t.columns),
      ];
    case "function":
      return [
        dotted(t.name),
        parenList(t.args.map((a) => functionArg(a, t.args.length))),
        alias(t.alias),
        columnsDoc(t.columns),
      ];
    case "join": {
      const head = [
        t.type === "inner" ? (t.inner ? "INNER " : "") : `${JOIN_WORDS[t.type]} `,
        t.outer ? "OUTER " : "",
        t.hint !== undefined ? `${kw(t.hint)} ` : "",
        "JOIN",
      ];
      return [
        tableRef(t.left),
        line,
        group([...head, indent([line, rightSide(t.right, t.type === "cross")])]),
        t.on !== undefined ? indent([line, clause("ON", print(t.on))]) : "",
      ];
    }
    case "apply":
      return [tableRef(t.left), line, group([`${kw(t.type)} APPLY`, indent([line, rightSide(t.right, true)])])];
    case "parenJoin":
      return parens(group(tableRef(t.join)));
    default:
      throw new NotPrintableError((t as { kind: string }).kind);
  }
};

// --- GROUP BY ---

const groupItem = (g: GroupItem): Doc => {
  switch (g.kind) {
    case "expr":
      return print(g.expr);
    case "list":
      return g.items.length === 0 ? "()" : parenList(g.items.map(groupItem));
    case "rollup":
    case "cube":
      return [kw(g.kind), parenList(g.items.map(groupItem))];
    case "groupingSets":
      return ["GROUPING SETS ", parenList(g.items.map(groupItem))];
    default:
      throw new NotPrintableError((g as { kind: string }).kind);
  }
};

// --- queries ---

const topDoc = (t: Top): Doc => [
  "TOP ",
  // A subquery's own parentheses are TOP's: `TOP (SELECT 1)`.
  t.parenthesised && t.value.kind !== "subquery" ? parens(print(t.value)) : print(t.value),
  t.percent ? " PERCENT" : "",
  t.withTies ? " WITH TIES" : "",
];

const cte = (c: Cte): Doc => [namePart(c.name), columnsDoc(c.columns), " AS ", parens(query(c.query))];

const selectDoc = (s: Select): Doc[] => {
  const head: Doc[] = ["SELECT"];
  if (s.quantifier !== undefined) head.push(" ", kw(s.quantifier));
  if (s.top !== undefined) head.push(" ", topDoc(s.top));
  const parts: Doc[] = [group([...head, indent([line, commaList(s.items.map(selectItem))])])];
  if (s.into !== undefined) {
    parts.push(clause("INTO", [dotted(s.into.table), s.into.on !== undefined ? ` ON ${namePart(s.into.on)}` : ""]));
  }
  if (s.from !== undefined) parts.push(clause("FROM", commaList(s.from.map((t) => group(tableRef(t))))));
  if (s.where !== undefined) parts.push(clause("WHERE", print(s.where)));
  if (s.groupBy !== undefined) {
    const g = s.groupBy;
    parts.push(
      clause(g.all ? "GROUP BY ALL" : "GROUP BY", [
        commaList(g.items.map(groupItem)),
        g.with !== undefined ? ` WITH ${kw(g.with)}` : "",
      ]),
    );
  }
  if (s.having !== undefined) parts.push(clause("HAVING", print(s.having)));
  if (s.window !== undefined) {
    parts.push(clause("WINDOW", commaList(s.window.map((w) => [namePart(w.name), " AS ", windowSpec(w.spec)]))));
  }
  return parts;
};

/** A set operator's precedence: INTERSECT binds tighter than UNION and EXCEPT. */
const precedence = (op: string): number => (op === "intersect" ? 2 : 1);

/** A query's own ORDER BY, OFFSET or FETCH. */
const ownTail = (q: QueryTail): boolean => q.orderBy !== undefined || q.offset !== undefined || q.fetch !== undefined;

/**
 * A set operation's operand: parenthesised where the tree needs it. An
 * operand's own ORDER BY, OFFSET and FETCH print bare after it (as a subquery
 * reads them) unless it is the last operand of the whole query, where they
 * would read as the whole query's; a WITH always takes parentheses.
 */
const operandDoc = (q: Query, op: string, right: boolean, last: boolean): Doc => {
  const tight =
    q.kind === "setOperation" && (right ? precedence(q.op) <= precedence(op) : precedence(q.op) < precedence(op));
  const tailed = q.kind !== "parenQuery" && (q.with !== undefined || (last && ownTail(q)));
  return tight || tailed ? parens(query(q)) : query(q, last);
};

/** The body's own lines, without its WITH and tail; `last` marks the rightmost part of the whole query. */
const bodyDoc = (q: Query, last: boolean): Doc[] => {
  switch (q.kind) {
    case "select":
      return selectDoc(q);
    case "setOperation":
      return [
        operandDoc(q.left, q.op, false, false),
        [kw(q.op), q.all ? " ALL" : ""],
        operandDoc(q.right, q.op, true, last && !ownTail(q)),
      ];
    case "parenQuery":
      return [parens(query(q.query))];
    default:
      throw new NotPrintableError((q as { kind: string }).kind);
  }
};

/** A whole query: its WITH, its body, then ORDER BY, OFFSET and FETCH. */
export const query = (q: Query, last = true): Doc => {
  const parts: Doc[] = [];
  if (q.with !== undefined) parts.push(clause("WITH", commaList(q.with.map(cte))));
  parts.push(...bodyDoc(q, last));
  if (q.orderBy !== undefined) parts.push(clause("ORDER BY", orderItems(q.orderBy)));
  if (q.offset !== undefined) parts.push(["OFFSET ", print(q.offset.count), " ", kw(q.offset.rows)]);
  if (q.fetch !== undefined) {
    parts.push(["FETCH ", kw(q.fetch.first), " ", print(q.fetch.count), " ", kw(q.fetch.rows), " ONLY"]);
  }
  return group(join(line, parts));
};

// --- views ---

export const view = (v: ViewStmt): Doc => {
  const head = [
    v.kind === "alterView" ? "ALTER VIEW " : v.orAlter ? "CREATE OR ALTER VIEW " : "CREATE VIEW ",
    dotted(v.name),
    columnsDoc(v.columns),
    v.options !== undefined ? ` WITH ${v.options.map(kw).join(", ")}` : "",
    " AS",
  ];
  return group([...head, indent([line, query(v.query)]), v.checkOption ? [line, "WITH CHECK OPTION"] : ""]);
};
