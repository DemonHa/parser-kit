// The SQLite query printer: SELECT, compounds, WITH, VALUES, FROM and joins,
// the clauses after them, and the window specifications OVER prints.
// Unexported until the dialect ships.
//
// Keywords print upper case and spellings as written (DISTINCT / ALL, AS in
// aliases, the join words, `LIMIT a, b`, UNION ALL, MATERIALIZED); a parsed
// tree's FROM parentheses are `parens` nodes, printed as they are. Each clause
// starts a line when the query doesn't fit the width. Names keep their quotes;
// a name with none prints bare where its position takes the word, else
// double-quoted (names.ts). A bare alias `over` that would follow `)` and come
// before a name-like token (the WINDOW clause, a JOIN_KW join) would read as
// the OVER keyword (`tokenize.c`), so there it is double-quoted; a parsed
// tree never puts one there, since the text it came from would have failed.
//
// A tree the grammar can't produce is refused (NotPrintableError) rather than
// printed as text that reads back otherwise.

import { type Doc, group, indent, join, line } from "@parser-kit/core/print";
import { clause, commaList, lastText, parenList, parens } from "../../shared/print/docs";
import { NotPrintableError } from "../../shared/print/errors";
import type { Expr, OrderItem, QualifiedName } from "../grammar";
import type { NamePosition } from "../keywords";
import {
  type Alias,
  type Frame,
  type FrameBound,
  type From,
  type FromItem,
  frameError,
  type Join,
  joinTypeError,
  type Limit,
  type Over,
  type Query,
  type QueryBody,
  type Select,
  type SelectItem,
  type TableRef,
  type ValuesQuery,
  type WindowSpec,
  type With,
} from "../select";
import type { Name } from "../tables";
import { nameIn } from "./names";

/** What the expression printer lends. */
export interface QueryDocs {
  expr(e: Expr): Doc;
  orderItem(item: OrderItem): Doc;
}

export interface QueryPrinter {
  query(q: Query): Doc;
  over(o: Over): Doc;
  /** A WITH clause (L6: before INSERT, UPDATE or DELETE). */
  withClause(w: With): Doc;
  /** FROM's items (L6: UPDATE … FROM), followed by no name-like word. */
  from(f: From): Doc;
  /** A result column (L6: RETURNING), followed by no name-like word. */
  selectItem(item: SelectItem): Doc;
}

const name = (n: Name, position: NamePosition = "column"): string => nameIn(n.name, n.quote, position);

/** A table or function name of one or two parts. */
const tableName = (q: QualifiedName): string => {
  if (q.parts.length === 0 || q.parts.length > 2)
    throw new NotPrintableError(`a table name of ${q.parts.length} parts`);
  return q.parts.map((part, i) => nameIn(part, q.quotes?.[i], "column")).join(".");
};

/** How a FROM item or select item ends, for the window-word rule: whether `)` is its last token. */
type Ending = "paren" | "other";

export const buildQueryPrinter = (docs: QueryDocs): QueryPrinter => {
  const { expr, orderItem } = docs;

  /**
   * An alias, `AS` as written or bare. A bare `over` right after `)` and before
   * a name-like token (`nextNameLike`) is double-quoted: SQLite's tokenizer
   * would read it as OVER.
   */
  const alias = (a: Alias, bare: NamePosition, ending: Ending, nextNameLike: boolean): Doc => {
    if (a.as) return ` AS ${nameIn(a.name, a.quote, "column")}`;
    if (a.quote === undefined && ending === "paren" && nextNameLike && a.name.toLowerCase() === "over") {
      return ` ${nameIn(a.name, '"', bare)}`;
    }
    return ` ${nameIn(a.name, a.quote, bare)}`;
  };

  // --- FROM ---

  const joinDoc = (j: Join): string => {
    if (j.kind === "comma") return ",";
    if (j.words.length > 3 || joinTypeError(j.words)) {
      throw new NotPrintableError(`a join of ${j.words.join(" ") || "no words"} (sqlite3JoinType refuses it)`);
    }
    return [...j.words.map((w) => w.toUpperCase()), "JOIN"].join(" ");
  };

  /** Whether the item after one prints a name-like word first (a JOIN_KW join). */
  const startsNameLike = (next: FromItem | undefined): boolean =>
    next?.join?.kind === "join" && next.join.words.length > 0;

  const tableRef = (r: TableRef, nextNameLike: boolean): Doc => {
    switch (r.kind) {
      case "table": {
        const i = r.indexed as { by?: Name; not?: true } | undefined;
        const indexed = i === undefined ? "" : i.not ? " NOT INDEXED" : ` INDEXED BY ${name(i.by!)}`;
        return [tableName(r.name), r.alias === undefined ? "" : alias(r.alias, "tableAlias", "other", false), indexed];
      }
      case "function":
        return [
          tableName(r.name),
          r.args.length === 0 ? "()" : parenList(r.args.map(expr)),
          r.alias === undefined ? "" : alias(r.alias, "tableAlias", "paren", nextNameLike),
        ];
      case "subquery":
        return [
          parens(query(r.query)),
          r.alias === undefined ? "" : alias(r.alias, "tableAlias", "paren", nextNameLike),
        ];
      case "parens":
        return [
          "(",
          from(r.from),
          ")",
          r.alias === undefined ? "" : alias(r.alias, "tableAlias", "paren", nextNameLike),
        ];
      default: {
        const never: never = r;
        throw new NotPrintableError((never as { kind: string }).kind);
      }
    }
  };

  /** FROM's items; `nextNameLike` when a name-like word (the WINDOW clause) prints right after the last. */
  const from = (f: From, nextNameLike = false): Doc => {
    if (f.items.length === 0) throw new NotPrintableError("an empty FROM clause");
    const parts: Doc[] = [];
    f.items.forEach((item, i) => {
      if ((i === 0) !== (item.join === undefined)) {
        throw new NotPrintableError(i === 0 ? "a join before the first FROM item" : "a FROM item without its join");
      }
      if (i === 0 && (item.on !== undefined || item.using !== undefined)) {
        throw new NotPrintableError("ON or USING on the first FROM item");
      }
      if (item.on !== undefined && item.using !== undefined) throw new NotPrintableError("both ON and USING");
      if (item.using !== undefined && item.using.length === 0) throw new NotPrintableError("USING no columns");
      const next = i === f.items.length - 1 ? nextNameLike : startsNameLike(f.items[i + 1]);
      const ref = tableRef(item.ref, item.on === undefined && item.using === undefined && next);
      const tail: Doc[] = [];
      if (item.on !== undefined) tail.push(indent([line, "ON ", expr(item.on)]));
      if (item.using !== undefined) tail.push(` USING (${item.using.map((n) => name(n)).join(", ")})`);
      const body = group([ref, ...tail]);
      if (item.join === undefined) parts.push(body);
      else if (item.join.kind === "comma") parts.push([",", line, body]);
      else parts.push([line, joinDoc(item.join), " ", body]);
    });
    return group(parts);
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
      case "preceding":
        return [expr(b.value), " PRECEDING"];
      case "following":
        return [expr(b.value), " FOLLOWING"];
      default: {
        const never: never = b;
        throw new NotPrintableError((never as { kind: string }).kind);
      }
    }
  };

  const frame = (f: Frame): Doc => {
    if (f.start.kind === "unboundedFollowing") throw new NotPrintableError("a frame starting UNBOUNDED FOLLOWING");
    if (f.end?.kind === "unboundedPreceding") throw new NotPrintableError("a frame ending UNBOUNDED PRECEDING");
    if (frameError(f)) throw new NotPrintableError("a frame ending before it starts (unsupported frame specification)");
    return [
      f.unit.toUpperCase(),
      " ",
      f.end === undefined ? bound(f.start) : ["BETWEEN ", bound(f.start), " AND ", bound(f.end)],
      f.exclude === undefined ? "" : ` EXCLUDE ${f.exclude.toUpperCase()}`,
    ];
  };

  const windowSpec = (w: WindowSpec): Doc => {
    if (w.kind !== "windowSpec") throw new NotPrintableError((w as { kind: string }).kind);
    const parts: Doc[] = [];
    if (w.base !== undefined) parts.push(name(w.base, "windowBase"));
    if (w.partitionBy !== undefined) {
      if (w.partitionBy.length === 0) throw new NotPrintableError("PARTITION BY nothing");
      parts.push(["PARTITION BY ", commaList(w.partitionBy.map(expr))]);
    }
    if (w.orderBy !== undefined) {
      if (w.orderBy.length === 0) throw new NotPrintableError("ORDER BY nothing");
      parts.push(["ORDER BY ", commaList(w.orderBy.map(orderItem))]);
    }
    if (w.frame !== undefined) parts.push(frame(w.frame));
    return parts.length === 0 ? "()" : parens(join(line, parts));
  };

  const over = (o: Over): Doc => (o.kind === "windowName" ? name(o.name, "window") : windowSpec(o));

  // --- SELECT ---

  const selectItem = (item: SelectItem, nextNameLike: boolean): Doc => {
    switch (item.kind) {
      case "star":
        return "*";
      case "tableStar":
        return `${name(item.table, "qualifier")}.*`;
      case "expr": {
        const e = expr(item.expr);
        if (item.alias === undefined) return e;
        return [e, alias(item.alias, "alias", lastText(e).endsWith(")") ? "paren" : "other", nextNameLike)];
      }
      default: {
        const never: never = item;
        throw new NotPrintableError((never as { kind: string }).kind);
      }
    }
  };

  const select = (s: Select): Doc => {
    if (s.items.length === 0) throw new NotPrintableError("a SELECT with no items");
    const windows = s.windows ?? [];
    // The last item's alias is followed by the WINDOW clause, a name-like word, when there is no clause between.
    const windowNext =
      windows.length > 0 &&
      s.from === undefined &&
      s.where === undefined &&
      s.groupBy === undefined &&
      s.having === undefined;
    const items = s.items.map((item, i) => selectItem(item, i === s.items.length - 1 && windowNext));
    const head: Doc = s.quantifier === undefined ? "SELECT" : `SELECT ${s.quantifier.toUpperCase()}`;
    const parts: Doc[] = [group([head, indent([line, commaList(items)])])];
    const windowAfterFrom =
      windows.length > 0 && s.where === undefined && s.groupBy === undefined && s.having === undefined;
    if (s.from !== undefined) parts.push(clause("FROM", from(s.from, windowAfterFrom)));
    if (s.where !== undefined) parts.push(clause("WHERE", expr(s.where)));
    if (s.groupBy !== undefined) {
      if (s.groupBy.length === 0) throw new NotPrintableError("GROUP BY nothing");
      parts.push(clause("GROUP BY", commaList(s.groupBy.map(expr))));
    }
    if (s.having !== undefined) parts.push(clause("HAVING", expr(s.having)));
    if (windows.length > 0) {
      // The tokenizer decides only the name right after WINDOW; a later one is a plain name.
      const defs = windows.map((w, i) => [name(w.name, i === 0 ? "window" : "column"), " AS ", windowSpec(w.spec)]);
      parts.push(clause("WINDOW", commaList(defs)));
    }
    return group(join(line, parts));
  };

  const values = (v: ValuesQuery): Doc => {
    if (v.rows.length === 0) throw new NotPrintableError("VALUES with no rows");
    for (const row of v.rows) if (row.length === 0) throw new NotPrintableError("an empty VALUES row");
    return clause("VALUES", commaList(v.rows.map((row) => parenList(row.map(expr)))));
  };

  const OPS = { union: "UNION", "union all": "UNION ALL", intersect: "INTERSECT", except: "EXCEPT" } as const;

  /** A query body, its set operations down the left spine in a loop. */
  const body = (b: QueryBody): Doc => {
    const spine: Doc[] = [];
    let node: QueryBody = b;
    while (node.kind === "setOp") {
      // A built tree may hold one, which no text can say: a oneselect is never parenthesised.
      if ((node.right as QueryBody).kind === "setOp") {
        throw new NotPrintableError("a set operation on the right of another");
      }
      spine.push(oneSelect(node.right), OPS[node.op]);
      node = node.left;
    }
    spine.push(oneSelect(node));
    return join(line, spine.reverse());
  };

  const oneSelect = (b: Select | ValuesQuery): Doc => {
    switch (b.kind) {
      case "select":
        return select(b);
      case "values":
        return values(b);
      default:
        throw new NotPrintableError((b as { kind: string }).kind);
    }
  };

  const withClause = (w: With): Doc => {
    if (w.ctes.length === 0) throw new NotPrintableError("WITH no CTEs");
    return clause(
      w.recursive ? "WITH RECURSIVE" : "WITH",
      commaList(
        w.ctes.map((c, i) => {
          if (c.columns !== undefined && c.columns.length === 0) throw new NotPrintableError("a CTE with no columns");
          return [
            // RECURSIVE is the keyword only right after WITH: elsewhere a CTE name is an `nm`.
            name(c.name, i === 0 && !w.recursive ? "cte" : "column"),
            c.columns === undefined ? "" : ` (${c.columns.map((n) => name(n)).join(", ")})`,
            " AS ",
            c.materialized === undefined ? "" : `${c.materialized.toUpperCase()} `,
            parens(query(c.query)),
          ];
        }),
      ),
    );
  };

  const limit = (l: Limit): Doc => {
    if (l.comma) {
      if (l.offset === undefined) throw new NotPrintableError("LIMIT's comma form without an offset");
      return clause("LIMIT", [expr(l.offset), ", ", expr(l.count)]);
    }
    return clause("LIMIT", [expr(l.count), l.offset === undefined ? "" : [" OFFSET ", expr(l.offset)]]);
  };

  const lastOneSelect = (b: QueryBody): Select | ValuesQuery => (b.kind === "setOp" ? b.right : b);

  const query = (q: Query): Doc => {
    if (q.kind !== "query") throw new NotPrintableError((q as { kind: string }).kind);
    if ((q.orderBy !== undefined || q.limit !== undefined) && lastOneSelect(q.body).kind === "values") {
      throw new NotPrintableError("ORDER BY or LIMIT after VALUES");
    }
    const parts: Doc[] = [];
    if (q.with !== undefined) parts.push(withClause(q.with));
    parts.push(body(q.body));
    if (q.orderBy !== undefined) {
      if (q.orderBy.length === 0) throw new NotPrintableError("ORDER BY nothing");
      parts.push(clause("ORDER BY", commaList(q.orderBy.map(orderItem))));
    }
    if (q.limit !== undefined) parts.push(limit(q.limit));
    return group(join(line, parts));
  };

  return { query, over, withClause, from: (f) => from(f), selectItem: (item) => selectItem(item, false) };
};
