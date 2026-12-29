// The MySQL statement printer's `queries` family: SELECT, set operations, WITH,
// TABLE and VALUES, and the window specifications the expression printer's
// window calls print. Built per mode set, with that mode set's expression
// printer; the expression printer prints subqueries with this one, at call
// time only.
//
// Spellings are printed as the tree keeps them (INNER, CROSS, OUTER, AS, KEY
// in hints, UNION DISTINCT, LIMIT's comma form), so a query and its printed
// form digest alike; a parsed tree's parentheses are ParenQuery and `parens`
// nodes, printed as they are. Parentheses are added only where the grammar
// needs them and the tree has none: a built UNION as an INTERSECT's operand,
// or an item ending in a string before a string alias without AS (`('x') 'y'`),
// which MySQL would otherwise join into one string.

import { type Doc, group, indent, join, line } from "@parser-kit/core/print";
import { commaList, parenList, parens } from "../../shared/print/docs";
import { NotPrintableError } from "../../shared/print/errors";
import { type DefineFamily, defineFamily as defineAnyFamily } from "../../shared/print/registry";
import type { Expr } from "../grammar";
import type {
  ExportOption,
  Frame,
  FrameBound,
  IndexHint,
  Into,
  JsonTableColumn,
  Limit,
  Locking,
  OrderItem,
  Over,
  Query,
  QueryBody,
  Select,
  SelectItem,
  TableRef,
  WindowSpec,
  With,
} from "../select";
import type { DataType, Stmt } from "../tables";

const defineFamily = defineAnyFamily as DefineFamily<Stmt>;
const kw = (word: string) => word.toUpperCase();

/** What the family needs from the mode set's other printers. */
export interface QueryPrintBase {
  /** An expression, at any level. */
  expr: (e: Expr) => Doc;
  /** A string literal for the target mode. */
  str: (value: string) => string;
  /** Whether a printed doc ends in a quote: a string alias written after it would join it. */
  endsInString: (doc: Doc) => boolean;
  /** A name, backticked. */
  name: (name: string) => string;
  /** A character-set or collation name. */
  charset: (name: string) => string;
  /** A data type, as CREATE TABLE prints it (JSON_TABLE's columns). */
  dataType: (t: DataType) => Doc;
}

/** How tightly a set operation binds: INTERSECT above UNION and EXCEPT. */
const setLevel = (b: QueryBody): number => (b.kind !== "setOp" ? 3 : b.op === "intersect" ? 2 : 1);

export const queriesFamily = (base: QueryPrintBase) => {
  const { expr, str, name, charset } = base;
  const qualified = (parts: readonly string[]) => parts.map(name).join(".");
  const names = (list: readonly string[]) => parenList(list.map(name));

  // --- small pieces ---

  const orderItems = (items: readonly OrderItem[]): Doc =>
    commaList(items.map((item) => [expr(item.expr), item.dir === undefined ? "" : ` ${kw(item.dir)}`]));

  const limitValue = (e: Expr): Doc => (e.kind === "name" ? name(e.parts[0]!) : expr(e));
  const limit = (l: Limit): Doc =>
    l.comma
      ? ["LIMIT ", limitValue(l.offset!), ", ", limitValue(l.count)]
      : ["LIMIT ", limitValue(l.count), l.offset === undefined ? "" : [" OFFSET ", limitValue(l.offset)]];

  const locking = (l: Locking): Doc => {
    if (l.kind === "lockInShareMode") return "LOCK IN SHARE MODE";
    return [
      `FOR ${kw(l.mode)}`,
      l.of === undefined
        ? ""
        : [
            " OF ",
            join(
              ", ",
              l.of.map((t) => `${qualified(t.name)}${t.wild ? ".*" : ""}`),
            ),
          ],
      l.wait === undefined ? "" : ` ${kw(l.wait)}`,
    ];
  };

  const exportOption = (o: ExportOption): Doc => [
    `${o.optionally ? "OPTIONALLY " : ""}${kw(o.kind)} BY `,
    expr(o.value),
  ];

  const into = (i: Into): Doc => {
    switch (i.kind) {
      case "vars":
        return [
          "INTO ",
          join(
            ", ",
            i.targets.map((t) =>
              t.kind === "name" ? name(t.parts[0]!) : t.kind === "string" ? str(t.value) : expr(t),
            ),
          ),
        ];
      case "outfile":
        return group([
          `INTO OUTFILE ${str(i.file)}`,
          indent([
            i.charset === undefined ? "" : [line, `CHARACTER SET ${charset(i.charset)}`],
            i.fields === undefined
              ? ""
              : [line, kw(i.fields.keyword), " ", join(" ", i.fields.options.map(exportOption))],
            i.lines === undefined ? "" : [line, "LINES ", join(" ", i.lines.map(exportOption))],
          ]),
        ]);
      case "dumpfile":
        return `INTO DUMPFILE ${str(i.file)}`;
    }
  };

  // --- windows ---

  const bound = (b: FrameBound): Doc => {
    switch (b.kind) {
      case "unboundedPreceding":
        return "UNBOUNDED PRECEDING";
      case "unboundedFollowing":
        return "UNBOUNDED FOLLOWING";
      case "currentRow":
        return "CURRENT ROW";
      default:
        return [expr(b.value), ` ${kw(b.kind)}`];
    }
  };
  const frame = (f: Frame): Doc => [
    kw(f.unit),
    " ",
    f.end === undefined ? bound(f.start) : ["BETWEEN ", bound(f.start), " AND ", bound(f.end)],
    f.exclude === undefined ? "" : ` EXCLUDE ${kw(f.exclude)}`,
  ];
  const windowSpec = (w: WindowSpec): Doc => {
    if (w.kind !== "windowSpec") throw new NotPrintableError((w as { kind: string }).kind);
    const parts: Doc[] = [];
    if (w.name !== undefined) parts.push(name(w.name));
    if (w.partitionBy !== undefined) parts.push(["PARTITION BY ", commaList(w.partitionBy.map(expr))]);
    if (w.orderBy !== undefined) parts.push(["ORDER BY ", orderItems(w.orderBy)]);
    if (w.frame !== undefined) parts.push(frame(w.frame));
    return group(["(", indent(join(line, parts)), ")"]);
  };
  /** `OVER w` or `OVER (spec)`. */
  const over = (o: Over): Doc => (o.kind === "windowName" ? `OVER ${name(o.name)}` : ["OVER ", windowSpec(o)]);

  // --- FROM ---

  const alias = (a: { name: string; as?: true } | undefined): string =>
    a === undefined ? "" : `${a.as ? " AS" : ""} ${name(a.name)}`;

  const hint = (h: IndexHint): Doc => [
    `${kw(h.type)} ${h.key ? "KEY" : "INDEX"}`,
    h.for === undefined ? "" : ` FOR ${kw(h.for)}`,
    " ",
    h.indexes.length === 0 ? "()" : parenList(h.indexes.map((i) => (i === "PRIMARY" ? i : name(i)))),
  ];

  const jsonColumn = (c: JsonTableColumn): Doc => {
    switch (c.kind) {
      case "ordinality":
        return `${name(c.name)} FOR ORDINALITY`;
      case "nested":
        return ["NESTED PATH ", expr(c.path), " COLUMNS ", parenList(c.columns.map(jsonColumn))];
      case "path":
        return [
          name(c.name),
          " ",
          base.dataType(c.type),
          c.collate === undefined ? "" : ` COLLATE ${charset(c.collate)}`,
          c.exists ? " EXISTS" : "",
          " PATH ",
          expr(c.path),
          ...c.on.map(
            (o): Doc => [
              " ",
              o.action === "default" ? ["DEFAULT ", expr(o.value!)] : kw(o.action),
              ` ON ${kw(o.when)}`,
            ],
          ),
        ];
    }
  };

  const joinKeyword = (j: Extract<TableRef, { kind: "join" }>): string => {
    const natural = j.natural ? "NATURAL " : "";
    switch (j.type) {
      case "inner":
        return `${natural}${j.spelling === undefined ? "" : `${kw(j.spelling)} `}JOIN`;
      case "straight":
        return "STRAIGHT_JOIN";
      default:
        return `${natural}${kw(j.type)} ${j.outer ? "OUTER " : ""}JOIN`;
    }
  };

  const tableRef = (r: TableRef): Doc => {
    switch (r.kind) {
      case "table":
        return [
          qualified(r.name),
          r.partitions === undefined ? "" : [" PARTITION ", names(r.partitions)],
          alias(r.alias),
          ...r.hints.map((h) => [" ", hint(h)]),
          r.sample === undefined ? "" : [` TABLESAMPLE ${kw(r.sample.method)} (`, expr(r.sample.percent), ")"],
        ];
      case "derived":
        return [
          r.lateral ? "LATERAL " : "",
          parens(query(r.query)),
          alias(r.alias),
          r.columns === undefined ? "" : [" ", names(r.columns)],
        ];
      case "jsonTable":
        return [
          "JSON_TABLE(",
          expr(r.doc),
          ", ",
          expr(r.path),
          " COLUMNS ",
          parenList(r.columns.map(jsonColumn)),
          ")",
          alias(r.alias),
        ];
      case "join":
        return group([
          tableRef(r.left),
          indent([
            line,
            joinKeyword(r),
            " ",
            tableRef(r.right),
            r.on !== undefined ? [" ON ", expr(r.on)] : r.using !== undefined ? [" USING ", names(r.using)] : "",
          ]),
        ]);
      case "parens":
        return parenList(r.items.map(tableRef));
      case "oj":
        return ["{ OJ ", tableRef(r.ref), " }"];
      case "dual":
        return "DUAL";
    }
  };

  // --- SELECT ---

  const item = (i: SelectItem): Doc => {
    if (i.alias === undefined) return expr(i.expr);
    const aliasName = i.alias.string ? str(i.alias.name) : name(i.alias.name);
    // MySQL joins adjacent strings: `('x') 'y'` keeps its parentheses, or `'y'` would join `'x'`.
    // The doc is laid out once to test it and printed from the same doc: nesting costs no more per level.
    const doc = expr(i.expr);
    const joins = i.alias.string && !i.alias.as && base.endsInString(doc);
    return [joins ? parens(doc) : doc, i.alias.as ? " AS " : " ", aliasName];
  };

  /** A clause: its keyword, then its body indented when it breaks. */
  const clause = (keyword: string, body: Doc): Doc => group([keyword, indent([line, body])]);

  const select = (s: Select): Doc => {
    const head = ["SELECT", ...s.options.map((o) => ` ${kw(o)}`)];
    const parts: Doc[] = [group([...head, indent([line, commaList(s.items.map(item))])])];
    if (s.into !== undefined) parts.push(into(s.into));
    if (s.from !== undefined) parts.push(clause("FROM", commaList(s.from.map(tableRef))));
    if (s.where !== undefined) parts.push(clause("WHERE", expr(s.where)));
    if (s.groupBy !== undefined) {
      const g = s.groupBy;
      const list = commaList(g.items.map(expr));
      const body: Doc =
        g.rollup === "call"
          ? ["ROLLUP ", parens(list)]
          : g.cube
            ? ["CUBE ", parens(list)]
            : [list, g.rollup === "with" ? " WITH ROLLUP" : ""];
      parts.push(clause("GROUP BY", body));
    }
    if (s.having !== undefined) parts.push(clause("HAVING", expr(s.having)));
    if (s.windows.length > 0) {
      parts.push(clause("WINDOW", commaList(s.windows.map((w) => [name(w.name), " AS ", windowSpec(w.spec)]))));
    }
    if (s.qualify !== undefined) parts.push(clause("QUALIFY", expr(s.qualify)));
    return group(join(line, parts));
  };

  // --- queries ---

  const withClause = (w: With): Doc =>
    clause(
      w.recursive ? "WITH RECURSIVE" : "WITH",
      commaList(
        w.ctes.map((c) => [
          name(c.name),
          c.columns === undefined ? "" : [" ", names(c.columns)],
          " AS ",
          parens(query(c.query)),
        ]),
      ),
    );

  /** A set operation's operand: wrapped where the tree needs parentheses the grammar would otherwise drop. */
  const operand = (b: QueryBody, min: number): Doc => (setLevel(b) < min ? ["(", body(b), ")"] : body(b));

  const body = (b: QueryBody): Doc => {
    switch (b.kind) {
      case "select":
        return select(b);
      case "setOp": {
        const level = setLevel(b);
        const word = `${kw(b.op)}${b.all ? " ALL" : b.distinct ? " DISTINCT" : ""}`;
        return [operand(b.left, level), line, word, line, operand(b.right, level + 1)];
      }
      case "tableQuery":
        return `TABLE ${qualified(b.name)}`;
      case "values":
        return [
          "VALUES ",
          commaList(
            b.rows.map((row) => ["ROW", parenList(row.items.map((i) => (i.kind === "default" ? "DEFAULT" : expr(i))))]),
          ),
        ];
      case "parenQuery":
        return ["(", query(b.query), ")"];
    }
  };

  const query = (q: Query): Doc => {
    if (q.kind !== "query") throw new NotPrintableError((q as { kind: string }).kind);
    const parts: Doc[] = [];
    if (q.with !== undefined) parts.push(withClause(q.with));
    parts.push(body(q.body));
    if (q.orderBy !== undefined) parts.push(clause("ORDER BY", orderItems(q.orderBy)));
    if (q.limit !== undefined) parts.push(limit(q.limit));
    if (q.into !== undefined && !q.into.afterLocking) parts.push(into(q.into.target));
    parts.push(...q.locking.map(locking));
    if (q.into?.afterLocking) parts.push(into(q.into.target));
    return group(join(line, parts));
  };

  const family = defineFamily("queries", { query: (q) => query(q) }, []);
  return {
    family,
    query,
    over,
    tableRef,
    item,
    withClause,
    orderItems,
    limitValue,
    exportOption,
    alias,
    clause,
  };
};
