// Queries: SELECT, VALUES, TABLE and set operations, with their WITH and
// ORDER BY / LIMIT / OFFSET / FETCH / locking tails, and every FROM item.
//
// `expr.ts` and `query.ts` import each other (expressions hold subqueries,
// queries hold expressions), so neither may use the other's exports at module
// load (no top-level calls, spreads or `extendPrinter` of them), only inside
// functions.

import { createInputStream } from "@parser-kit/core";
import { type Doc, definePrinter, group, indent, join, line, type NodePrinter } from "@parser-kit/core/print";
import type {
  ColumnDefinition,
  Cte,
  Expr,
  FromItem,
  GroupByItem,
  JsonTableColumn,
  LockingClause,
  Preparable,
  Query,
  SelectItem,
  SelectStmt,
  SetOperation,
  SetOpKind,
  TableSample,
  XmlNamespace,
  XmlTableColumn,
} from "../ast";
import { sqlLexer } from "../lexer";
import {
  clause,
  commaList,
  firstText,
  functionWord,
  ident,
  kw,
  kwWords,
  mayOpenWithParen,
  parenList,
  parens,
  qualified,
  quoted,
  str,
} from "./context";
import {
  atomic,
  bExpr,
  expr,
  jsonBehavior,
  jsonFormat,
  jsonPassing,
  jsonQuotes,
  jsonValue,
  jsonWrapper,
  orderBy,
  printExpr,
  windowSpec,
  xmlPassing,
} from "./expr";
import { flat } from "./flat";
import { defineFamily, statementPrinter } from "./registry";
import { typeName } from "./types";

// --- names and aliases ---

/** ` AS alias (a, b)`, or nothing. AS is always written: a keyword alias needs it. */
// Exported for the DML family (UPDATE / DELETE / MERGE aliases), as are
// `selectItems` (RETURNING), `withClause`, `isQuery` and `columnDefinition`.
export const aliasClause = (alias: string | null | undefined, columns?: string[]): Doc =>
  alias === null || alias === undefined
    ? ""
    : columns === undefined
      ? ` ${kw("AS")} ${ident(alias)}`
      : [` ${kw("AS")} ${ident(alias)} `, parenList(columns.map(ident))];

const selectItem = (i: SelectItem): Doc =>
  i.alias !== null ? [expr(i.expr), ` ${kw("AS")} ${ident(i.alias)}`] : expr(i.expr);

/** A RETURNING-shaped list: what a SELECT list holds. */
export const selectItems = (items: readonly SelectItem[]): Doc => commaList(items.map(selectItem));

// --- WITH ---

const QUERY_KINDS = new Set(["select", "values", "tableCmd", "setOp"]);
export const isQuery = (s: Preparable): s is Query => QUERY_KINDS.has(s.kind);

const cte = (c: Cte): Doc => [
  // A first CTE named `recursive` would read as the keyword.
  c.name === "recursive" ? quoted(c.name) : ident(c.name),
  c.columns !== null ? [" ", parenList(c.columns.map(ident))] : "",
  " ",
  kw("AS"),
  " ",
  c.materialized === true ? `${kw("MATERIALIZED")} ` : c.materialized === false ? `${kw("NOT MATERIALIZED")} ` : "",
  parens(isQuery(c.query) ? printQuery(c.query) : statementPrinter.print(c.query)),
  c.search !== undefined
    ? [
        line,
        clause(
          kw(c.search.order === "depth" ? "SEARCH DEPTH FIRST BY" : "SEARCH BREADTH FIRST BY"),
          commaList(c.search.by.map(ident)),
        ),
        ` ${kw("SET")} ${ident(c.search.set)}`,
      ]
    : "",
  c.cycle !== undefined
    ? [
        line,
        clause(kw("CYCLE"), commaList(c.cycle.columns.map(ident))),
        " ",
        kw("SET"),
        " ",
        ident(c.cycle.set),
        c.cycle.mark !== null
          ? [" ", kw("TO"), " ", expr(c.cycle.mark.to), " ", kw("DEFAULT"), " ", expr(c.cycle.mark.default)]
          : "",
        " ",
        kw("USING"),
        " ",
        ident(c.cycle.using),
      ]
    : "",
];

/** `WITH [RECURSIVE] a AS (…), b AS (…)`. */
export const withClause = (ctes: readonly Cte[], recursive: boolean | undefined): Doc =>
  clause(recursive ? kw("WITH RECURSIVE") : kw("WITH"), commaList(ctes.map(cte)));

// --- queries ---

const hasWith = (q: Query): boolean => q.with_ !== null && q.with_ !== undefined;
const hasTail = (q: Query): boolean => q.orderBy != null || q.limit != null || q.offset != null || q.locking != null;

// The grammar puts a WITH written over a set operation on its leftmost arm
// (see attachWith), reaching through any parenthesised arm on the way. So a
// leftmost arm's WITH is written at the front of the whole query, where it
// came from, unless some set operation on the way down has a WITH of its own,
// or an operand on the way down is marked `parens` (its WITH is its own).
const hoistedWith = (q: Query): Query | null => {
  let node = q;
  while (node.kind === "setOp") {
    if (hasWith(node)) return null;
    node = node.left;
    if (node.parens) return null;
  }
  return node !== q && hasWith(node) ? node : null;
};

// INTERSECT binds tighter than UNION and EXCEPT.
const level = (op: SetOpKind): number => (op.startsWith("intersect") ? 2 : 1);

/**
 * A query, WITH and tail included. `hoisted` is a leftmost arm whose WITH an
 * enclosing query has already written, when `q` is on the way down to it.
 */
export const printQuery = (q: Query, hoisted: Query | null = null): Doc => {
  const parts: Doc[] = [];
  let skip = hoisted;
  if (hasWith(q)) {
    if (q !== hoisted) parts.push(withClause(q.with_!, q.recursive));
  } else if (hoisted === null) {
    skip = hoistedWith(q);
    if (skip !== null) parts.push(withClause(skip.with_!, skip.recursive));
  }
  body(q, skip, parts);
  tail(q, parts);
  return group(join(line, parts));
};

// The clauses of a query without its WITH and tail, appended to `parts`.
const body = (q: Query, hoisted: Query | null, parts: Doc[]): void => {
  switch (q.kind) {
    case "select":
      selectBody(q, parts);
      return;
    case "values":
      parts.push(clause(kw("VALUES"), commaList(q.rows.map((row) => parenList(row.map(expr))))));
      return;
    case "tableCmd":
      parts.push([kw("TABLE"), " ", q.only ? `${kw("ONLY")} ` : "", qualified(q.name)]);
      return;
    case "setOp": {
      // A left-deep run of set operations (`SELECT 1 UNION ALL SELECT 2 …`, as
      // generated bulk SQL runs to thousands) is walked in a loop.
      const spine: SetOperation[] = [q];
      let node = q;
      while (node.left.kind === "setOp" && !needsParens(node.left, hoisted, level(node.left.op) < level(node.op))) {
        node = node.left;
        spine.push(node);
      }
      arm(node.left, hoisted, (a) => a.kind === "setOp" && level(a.op) < level(node.op), parts);
      for (let i = spine.length - 1; i >= 0; i--) {
        const n = spine[i]!;
        parts.push(kwWords(n.op));
        arm(n.right, null, (a) => a.kind === "setOp" && level(a.op) <= level(n.op), parts);
      }
      return;
    }
  }
};

// A set-operation arm, parenthesised when it has a WITH or a tail of its own
// (which would otherwise belong to the whole query), is marked `parens` (its
// WITH, on a leaf below, is its own) or binds looser than the set operation it
// is in.
const needsParens = (a: Query, hoisted: Query | null, looser: boolean): boolean =>
  a.parens === true || hasTail(a) || (hasWith(a) && a !== hoisted) || looser;
const arm = (a: Query, hoisted: Query | null, looser: (a: Query) => boolean, parts: Doc[]): void => {
  if (needsParens(a, hoisted, looser(a))) {
    parts.push(parens(printQuery(a, hoisted)));
  } else {
    body(a, hoisted, parts);
  }
};

const selectBody = (q: SelectStmt, parts: Doc[]): void => {
  const head =
    q.distinct === false
      ? kw("SELECT")
      : q.distinct === true
        ? kw("SELECT DISTINCT")
        : [kw("SELECT DISTINCT ON"), " ", parenList(q.distinct.map(expr))];
  parts.push(q.columns.length === 0 ? head : clause(head, selectItems(q.columns)));
  if (q.into !== undefined) {
    const modifiers = q.into.modifiers?.map((m) => `${kw(m.toUpperCase())} `) ?? [];
    parts.push([kw("INTO"), " ", modifiers, qualified(q.into.name)]);
  }
  if (q.from !== null) parts.push(clause(kw("FROM"), commaList(q.from.map(printFrom))));
  if (q.where !== null) parts.push(clause(kw("WHERE"), expr(q.where)));
  if (q.groupBy !== null) {
    parts.push(
      clause(q.groupByDistinct ? kw("GROUP BY DISTINCT") : kw("GROUP BY"), commaList(q.groupBy.map(groupByItem))),
    );
  }
  if (q.having !== null) parts.push(clause(kw("HAVING"), expr(q.having)));
  if (q.window !== null) {
    parts.push(
      clause(kw("WINDOW"), commaList(q.window.map((w) => [ident(w.name), " ", kw("AS"), " ", windowSpec(w.spec)]))),
    );
  }
};

const groupByItem = (g: GroupByItem): Doc => {
  switch (g.kind) {
    case "rollup":
    case "cube":
      return [kw(g.kind.toUpperCase()), " ", parenList(g.args.map((arg) => grouping(arg)))];
    case "groupingSets":
      return [
        kw("GROUPING SETS"),
        " ",
        parenList(g.sets.map((set) => (Array.isArray(set) ? grouping(set, true) : groupByItem(set)))),
      ];
    case "emptyGrouping":
      return "()";
    default: {
      // An item opening with a call named like the ROLLUP / CUBE constructs
      // would read as one.
      const doc = expr(g);
      return /^(?:rollup|cube)$/.test(firstText(doc)) && opensCall(doc) ? ["(", doc, ")"] : doc;
    }
  }
};

// Whether the doc's first word is followed by `(`.
const opensCall = (doc: Doc): boolean => /^[a-z]+\(/.test(flat(group(doc)) ?? "");

// Whether the grammar would read the flat text as a parenthesised grouping:
// its first token is `(` and the bracket matching it (counting `(` and `[`, as
// the grammar's `parenEndsElement` does) is its last token. Undefined when the
// text can't be had or lexed (a hand-built `raw`), for the caller's fallback.
const enclosed = (text: string | null): boolean | undefined => {
  if (text === null) return undefined;
  try {
    const tokens = sqlLexer.tokenize(createInputStream(text));
    let depth = 0;
    for (let token = tokens.next(); token !== null; token = tokens.next()) {
      if (depth === 0 && !(token.type === "punc" && token.value === "(")) return false;
      if (token.type !== "punc") continue;
      if (token.value === "(" || token.value === "[") depth++;
      else if (token.value === ")" || token.value === "]") depth--;
      if (depth === 0) return tokens.next() === null;
    }
    return false;
  } catch {
    return undefined;
  }
};

// One grouping inside ROLLUP / CUBE / GROUPING SETS: `a`, `(a, b)` or `()`. A
// lone expression the grammar would read as a grouping (`enclosed`) is
// parenthesised once more, or its own parentheses would be the grouping's;
// when that can't be told, whenever it may open with `(`.
// In GROUPING SETS (`sets`), so is anything that opens with a bare `rollup(` /
// `cube(` call, a lone call included (`(rollup(a))`, `(rollup(a) + 1)`): bare,
// it would open the ROLLUP / CUBE construct. In ROLLUP and CUBE themselves a
// call is never the construct.
const grouping = (exprs: Expr[], sets?: true): Doc => {
  if (exprs.length !== 1) return parenList(exprs.map(expr));
  const doc = expr(exprs[0]!);
  return (enclosed(flat(group(doc))) ?? mayOpenWithParen(doc)) ||
    (sets && /^(?:rollup|cube)$/.test(firstText(doc)) && opensCall(doc))
    ? ["(", doc, ")"]
    : doc;
};

// --- the tail ---

const locking = (l: LockingClause): Doc => [
  l.of.length > 0
    ? clause(`${kw("FOR")} ${kwWords(l.strength)} ${kw("OF")}`, commaList(l.of.map(qualified)))
    : `${kw("FOR")} ${kwWords(l.strength)}`,
  l.wait === "nowait" ? ` ${kw("NOWAIT")}` : l.wait === "skipLocked" ? ` ${kw("SKIP LOCKED")}` : "",
];

// A FETCH count is PG's select_fetch_first_value, a c_expr or a signed
// constant: anything else is parenthesised.
const fetchCount = (e: Expr): Doc => (e.kind === "number" || e.kind === "param" ? expr(e) : ["(", expr(e), ")"]);

// LIMIT n OFFSET m, or the standard OFFSET m FETCH FIRST n ROWS … when the
// limit needs the FETCH spelling (WITH TIES, or the count-less ROW ONLY).
const tail = (q: Query, parts: Doc[]): void => {
  if (q.orderBy != null) parts.push(orderBy(q.orderBy));
  const offset = q.offset != null ? clause(kw("OFFSET"), expr(q.offset)) : null;
  if (q.limit != null) {
    const implicit = q.limit.kind === "number" && q.limit.implicit === true;
    if (q.withTies || implicit) {
      if (offset !== null) parts.push(offset);
      parts.push([
        kw("FETCH FIRST"),
        " ",
        implicit ? "" : [fetchCount(q.limit), " "],
        kw(implicit ? "ROW" : "ROWS"),
        " ",
        kw(q.withTies ? "WITH TIES" : "ONLY"),
      ]);
    } else {
      parts.push(clause(kw("LIMIT"), expr(q.limit)));
      if (offset !== null) parts.push(offset);
    }
  } else if (offset !== null) {
    parts.push(offset);
  }
  if (q.locking != null) for (const l of q.locking) parts.push(locking(l));
};

// --- FROM items ---

/** `name type [COLLATE c]`: a column definition list's entry, a composite type's attribute. */
export const columnDefinition = (d: ColumnDefinition): Doc => [
  ident(d.name),
  " ",
  typeName(d.type),
  d.collate !== undefined ? [" ", kw("COLLATE"), " ", qualified(d.collate)] : "",
];

// PG's func_alias_clause: an alias clause, or a column definition list with or
// without an alias.
const funcAlias = (
  alias: string | null,
  columns: string[] | undefined,
  definitions: ColumnDefinition[] | undefined,
): Doc =>
  definitions === undefined
    ? aliasClause(alias, columns)
    : [" ", kw("AS"), " ", alias !== null ? [ident(alias), " "] : "", parenList(definitions.map(columnDefinition))];

const lateral = (l: boolean | undefined): string => (l ? `${kw("LATERAL")} ` : "");
const ordinality = (o: boolean | undefined): string => (o ? ` ${kw("WITH ORDINALITY")}` : "");

const tablesample = (t: TableSample | undefined): Doc =>
  t === undefined
    ? ""
    : [
        " ",
        kw("TABLESAMPLE"),
        " ",
        functionWord(t.method),
        " ",
        parenList(t.args.map(expr)),
        t.repeatable !== null ? [" ", kw("REPEATABLE"), " ", parens(expr(t.repeatable))] : "",
      ];

type Join = Extract<FromItem, { kind: "join" }>;

// A join without its alias clause. Joins nest to the left, so the left item is
// written bare; a join on the right is parenthesised (PG nests `a JOIN b JOIN
// c ON p ON q` that way, and the parentheses say so).
// A left-deep run of joins (`a JOIN b ON … JOIN c ON …`) is walked in a loop,
// so thousands of them don't run out of stack.
const joinBody = (j: Join): Doc => {
  const spine: Join[] = [j];
  let node = j;
  while (node.left.kind === "join" && node.left.alias === undefined) {
    node = node.left;
    spine.push(node);
  }
  const parts: Doc[] = [printFrom(node.left)];
  for (let i = spine.length - 1; i >= 0; i--) parts.push(joinStep(spine[i]!));
  return parts;
};

// One join after its left item: the join words, the right item and the qualifier.
const joinStep = (j: Join): Doc => [
  line,
  j.natural ? `${kw("NATURAL")} ` : "",
  j.joinType === "inner" ? kw("JOIN") : `${kwWords(j.joinType)} ${kw("JOIN")}`,
  " ",
  j.right.kind === "join" && j.right.alias === undefined ? parens(joinBody(j.right)) : printFrom(j.right),
  j.on !== null ? [" ", kw("ON"), " ", expr(j.on)] : "",
  j.using !== null
    ? [
        " ",
        kw("USING"),
        " ",
        parenList(j.using.map(ident)),
        j.usingAlias !== undefined ? [" ", kw("AS"), " ", ident(j.usingAlias)] : "",
      ]
    : "",
];

// The variant tests read the flag itself (not `in`), so the field-coverage
// check sees it read.
const xmlNamespace = (n: XmlNamespace): Doc =>
  (n as { default?: true }).default
    ? [kw("DEFAULT"), " ", bExpr(n.uri)]
    : [bExpr(n.uri), " ", kw("AS"), " ", ident((n as { name: string }).name)];

const xmlTableColumn = (c: XmlTableColumn): Doc => {
  if ((c as { forOrdinality?: true }).forOrdinality) return [ident(c.name), " ", kw("FOR ORDINALITY")];
  const col = c as Extract<XmlTableColumn, { type: unknown }>;
  return [
    ident(col.name),
    " ",
    typeName(col.type),
    col.path !== undefined ? [" ", kw("PATH"), " ", bExpr(col.path)] : "",
    col.default !== undefined ? [" ", kw("DEFAULT"), " ", bExpr(col.default)] : "",
    col.notNull === true ? ` ${kw("NOT NULL")}` : col.notNull === false ? ` ${kw("NULL")}` : "",
  ];
};

const jsonPath = (path: string | undefined): Doc[] => (path === undefined ? [] : [[kw("PATH"), " ", str(path)]]);

// A column named `nested` would open a NESTED PATH entry.
const jsonColumnName = (name: string): string => (name === "nested" ? quoted(name) : ident(name));

const jsonTableColumn = (c: JsonTableColumn): Doc => {
  switch (c.kind) {
    case "ordinality":
      return [jsonColumnName(c.name), " ", kw("FOR ORDINALITY")];
    case "exists":
      return join(" ", [
        jsonColumnName(c.name),
        typeName(c.type),
        kw("EXISTS"),
        ...jsonPath(c.path),
        ...jsonBehavior(c.onError, "ERROR"),
      ]);
    case "value":
      return join(" ", [
        [jsonColumnName(c.name), " ", typeName(c.type), jsonFormat(c.format)],
        ...jsonPath(c.path),
        ...jsonWrapper(c.wrapper),
        ...jsonQuotes(c.quotes),
        ...jsonBehavior(c.onEmpty, "EMPTY"),
        ...jsonBehavior(c.onError, "ERROR"),
      ]);
    case "nested":
      return [
        kw("NESTED PATH"),
        " ",
        str(c.path),
        c.pathName !== undefined ? [" ", kw("AS"), " ", ident(c.pathName)] : "",
        " ",
        kw("COLUMNS"),
        " ",
        parenList(c.columns.map(jsonTableColumn)),
      ];
  }
};

/** A FROM item. */
export const printFrom: NodePrinter<FromItem, "kind"> = definePrinter<FromItem>()("kind", {
  table: (t) => [
    t.only ? `${kw("ONLY")} ` : "",
    qualified(t.name),
    aliasClause(t.alias, t.columns),
    tablesample(t.tablesample),
  ],
  subquery: (s) => [lateral(s.lateral), parens(printQuery(s.query)), aliasClause(s.alias, s.columns)],
  function: (f) => [
    lateral(f.lateral),
    printExpr(f.call),
    ordinality(f.ordinality),
    funcAlias(f.alias, f.columns, f.columnDefinitions),
  ],
  rowsFrom: (r) => [
    lateral(r.lateral),
    kw("ROWS FROM"),
    " ",
    parenList(
      r.calls.map((c, i) => {
        const defs = r.callColumnDefinitions?.[i];
        return defs ? [printExpr(c), " ", kw("AS"), " ", parenList(defs.map(columnDefinition))] : printExpr(c);
      }),
    ),
    ordinality(r.ordinality),
    funcAlias(r.alias, r.columns, r.columnDefinitions),
  ],
  jsonTable: (j) => [
    lateral(j.lateral),
    kw("JSON_TABLE"),
    parens([
      commaList([
        jsonValue(j.table.context),
        [str(j.table.path), j.table.pathName !== undefined ? [" ", kw("AS"), " ", ident(j.table.pathName)] : ""],
      ]),
      ...jsonPassing(j.table.passing).map((d) => [line, d]),
      line,
      kw("COLUMNS"),
      " ",
      parenList(j.table.columns.map(jsonTableColumn)),
      ...jsonBehavior(j.table.onError, "ERROR").map((d) => [line, d]),
    ]),
    aliasClause(j.alias, j.columns),
  ],
  xmlTable: (x) => [
    lateral(x.lateral),
    kw("XMLTABLE"),
    parens([
      x.namespaces !== undefined ? [kw("XMLNAMESPACES"), parenList(x.namespaces.map(xmlNamespace)), ",", line] : "",
      atomic(x.rowPath),
      " ",
      xmlPassing(x.passing),
      line,
      kw("COLUMNS"),
      " ",
      indent(commaList(x.tableColumns.map(xmlTableColumn))),
    ]),
    aliasClause(x.alias, x.columns),
  ],
  join: (j) => (j.alias === undefined ? joinBody(j) : [parens(joinBody(j)), aliasClause(j.alias, j.columns)]),
});

/** The query statements. */
export const queryFamily = defineFamily(
  "query",
  {
    select: (q) => printQuery(q),
    values: (q) => printQuery(q),
    tableCmd: (q) => printQuery(q),
    setOp: (q) => printQuery(q),
  },
  [],
);
