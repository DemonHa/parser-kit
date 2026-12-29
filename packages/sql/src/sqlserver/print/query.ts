// SQL Server queries and views as text (T5a, T5b): SELECT and its clauses,
// set operations, parenthesised queries, WITH (XMLNAMESPACES too), ORDER BY /
// OFFSET / FETCH, FOR and OPTION, FROM items and joins (PIVOT, the row
// sources, `{oj}`), the select items, and CREATE / ALTER VIEW. Keywords upper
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
  type BulkOption,
  type Cte,
  type ForClause,
  type FunctionArg,
  type GroupItem,
  type IndexRef,
  type Query,
  type QueryHint,
  ROWSET_WORDS,
  type RowsetColumn,
  type Select,
  type SystemTime,
  TABLE_HINTS,
  type TableHint,
  type TableRef,
  type TableSample,
  type Top,
  type ViewStmt,
  type XmlNamespace,
} from "../select";
import { bracket, dataType, dotted, namePart, orderItems, print, str, windowSpec } from "./expr";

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

export const alias = (a: { name: string; as?: true } | undefined): Doc =>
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

export const hintList = (hints: readonly TableHint[]): string =>
  hints.map((h, i) => (i === 0 ? "" : h.spaced ? " " : ", ") + hintDoc(h)).join("");

const columnsDoc = (columns: readonly string[] | undefined): string =>
  columns === undefined ? "" : ` ${names(columns)}`;

/**
 * A table-valued function's argument. A lone column spelled like a table hint
 * is bracketed: bare, `t(NOLOCK)` reads as the legacy hint.
 */
export const functionArg = (a: FunctionArg, count: number): Doc => {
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
const rightSide = (t: TableRef, single: boolean): Doc => {
  if (single && (t.kind === "pivot" || t.kind === "unpivot")) {
    // `t CROSS APPLY u PIVOT (…) p` pivots the whole chain, and `(u PIVOT (…) p)` is 102: no spelling reads back.
    throw new NotPrintableError(`a ${t.kind} as a CROSS JOIN's or APPLY's right side`);
  }
  return single && (t.kind === "join" || t.kind === "apply") ? parens(group(tableRef(t))) : tableRef(t);
};

const systemTimeDoc = (s: SystemTime): Doc => {
  switch (s.form) {
    case "all":
      return " FOR SYSTEM_TIME ALL";
    case "asOf":
      return [" FOR SYSTEM_TIME AS OF ", print(s.at)];
    case "fromTo":
      return [" FOR SYSTEM_TIME FROM ", print(s.from), " TO ", print(s.to)];
    case "between":
      return [" FOR SYSTEM_TIME BETWEEN ", print(s.from), " AND ", print(s.to)];
    case "containedIn":
      return [" FOR SYSTEM_TIME CONTAINED IN (", print(s.from), ", ", print(s.to), ")"];
    default:
      throw new NotPrintableError(`FOR SYSTEM_TIME ${(s as { form: string }).form}`);
  }
};

const sampleDoc = (s: TableSample): Doc => [
  " TABLESAMPLE ",
  s.system ? "SYSTEM " : "",
  "(",
  print(s.size),
  s.unit !== undefined ? ` ${kw(s.unit)}` : "",
  ")",
  s.repeatable !== undefined ? [" REPEATABLE (", print(s.repeatable), ")"] : "",
];

const rowsetColumn = (c: RowsetColumn): Doc => [
  namePart(c.name),
  " ",
  dataType(c.type),
  c.collate !== undefined ? ` COLLATE ${namePart(c.collate)}` : "",
  c.path !== undefined ? [" ", print(c.path)] : "",
  c.asJson ? " AS JSON" : "",
];

const schemaDoc = (columns: readonly RowsetColumn[] | undefined): Doc =>
  columns === undefined ? "" : [" WITH ", parenList(columns.map(rowsetColumn))];

const bulkOption = (o: BulkOption): Doc => {
  if (o.order !== undefined) {
    const columns = o.order.columns.map(
      (c) => `${namePart(c.name)}${c.direction !== undefined ? ` ${kw(c.direction)}` : ""}`,
    );
    return `ORDER (${columns.join(", ")})${o.order.unique ? " UNIQUE" : ""}`;
  }
  return o.value !== undefined ? [kw(o.name), " = ", print(o.value)] : kw(o.name);
};

/**
 * A table-valued function's name. One whose last part is spelled like a row
 * source is bracketed there: bare, `OPENJSON(…)` reads as the source and
 * `dbo.OPENJSON(…)` is 102 on the servers.
 */
export const functionName = (name: readonly string[]): string => {
  const last = name.at(-1)!;
  if (!ROWSET_WORDS.has(last.toLowerCase())) return dotted(name);
  return [...name.slice(0, -1).map(namePart), bracket(last)].join(".");
};

/** A rowset function's head and arguments: `NAME(args)`. */
const call = (name: string, args: Doc[]): Doc => [name, parenList(args)];

export const tableRef = (t: TableRef): Doc => {
  switch (t.kind) {
    case "table": {
      const h = t.hints;
      const legacy = h?.legacy ? `(${hintDoc(h.hints[0]!)})` : "";
      if (h?.legacy && (t.systemTime !== undefined || t.sample !== undefined)) {
        throw new NotPrintableError("a legacy table hint with FOR SYSTEM_TIME or TABLESAMPLE");
      }
      return [
        // A legacy hint right after a table named like a row source: bare, `openjson (NOLOCK)` reads as OPENJSON.
        h?.legacy && h.beforeAlias ? functionName(t.name) : dotted(t.name),
        t.systemTime !== undefined ? systemTimeDoc(t.systemTime) : "",
        h?.legacy && h.beforeAlias ? ` ${legacy}` : "",
        alias(t.alias),
        t.sample !== undefined ? sampleDoc(t.sample) : "",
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
        functionName(t.name),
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
      if (t.join.kind === "pivot" || t.join.kind === "unpivot") {
        // `(t PIVOT (…) p)` is 102: parentheses hold a join.
        throw new NotPrintableError(`a ${t.join.kind} alone in parentheses`);
      }
      return parens(group(tableRef(t.join)));
    case "pivot":
      return [
        tableRef(t.source),
        line,
        group([
          "PIVOT ",
          parens([
            dotted(t.aggregate),
            `(${t.args.map(dotted).join(", ")})`,
            " FOR ",
            dotted(t.column),
            ` IN (${t.values.map(dotted).join(", ")})`,
          ]),
          alias(t.alias),
        ]),
      ];
    case "unpivot":
      return [
        tableRef(t.source),
        line,
        group([
          "UNPIVOT ",
          parens([dotted(t.value), " FOR ", dotted(t.column), ` IN (${t.columns.map(dotted).join(", ")})`]),
          alias(t.alias),
        ]),
      ];
    case "openjson":
      return [
        call("OPENJSON", t.path !== undefined ? [print(t.json), print(t.path)] : [print(t.json)]),
        schemaDoc(t.schema),
        alias(t.alias),
      ];
    case "openxml":
      return [
        call("OPENXML", [print(t.doc), print(t.pattern), ...(t.flags !== undefined ? [print(t.flags)] : [])]),
        schemaDoc(t.schema),
        t.table !== undefined ? ` WITH ${dotted(t.table)}` : "",
        alias(t.alias),
      ];
    case "openquery":
      return [call("OPENQUERY", [namePart(t.server), print(t.query)]), alias(t.alias)];
    case "openrowset": {
      let args: Doc[];
      if (t.bulk !== undefined) {
        const file = print(t.bulk.file);
        args = [["BULK ", t.bulk.parenthesised ? ["(", file, ")"] : file], ...t.bulk.options.map(bulkOption)];
      } else if (t.provider !== undefined) {
        const p = t.provider;
        const source =
          p.user !== undefined && p.password !== undefined
            ? [print(p.dataSource), "; ", print(p.user), "; ", print(p.password)]
            : print(p.dataSource);
        args = [print(p.provider), source, p.query !== undefined ? print(p.query) : dotted(p.object ?? [])];
      } else throw new NotPrintableError("an OPENROWSET with neither BULK nor a provider");
      return [call("OPENROWSET", args), schemaDoc(t.bulk?.schema), alias(t.alias), columnsDoc(t.columns)];
    }
    case "fulltextTable": {
      const c = t.columns;
      let columns: Doc;
      // `star` read as a property (`in` alone isn't a read the printer coverage sees).
      if ("star" in c && c.star) columns = "*";
      else if ("property" in c) columns = ["PROPERTY(", namePart(c.property.column), ", ", print(c.property.name), ")"];
      else if ("names" in c) columns = c.parenthesised || c.names.length !== 1 ? names(c.names) : namePart(c.names[0]!);
      else throw new NotPrintableError("full-text columns");
      const args: Doc[] = [dotted(t.table), columns, print(t.search)];
      if (t.language !== undefined) args.push(["LANGUAGE ", print(t.language)]);
      if (t.top !== undefined) args.push(print(t.top));
      return [call(kw(t.fn), args), alias(t.alias)];
    }
    case "odbcJoin":
      if (t.join.kind !== "join" || t.join.type === "cross" || t.join.on === undefined) {
        // `{oj t}`, a CROSS JOIN, an APPLY, a PIVOT or a parenthesised join outermost: 102.
        throw new NotPrintableError(`{oj …} around a ${t.join.kind === "join" ? "CROSS JOIN" : t.join.kind}`);
      }
      return ["{oj ", group(tableRef(t.join)), "}"];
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

export const topDoc = (t: Top): Doc => [
  "TOP ",
  // A subquery's own parentheses are TOP's: `TOP (SELECT 1)`.
  t.parenthesised && t.value.kind !== "subquery" ? parens(print(t.value)) : print(t.value),
  t.percent ? " PERCENT" : "",
  t.withTies ? " WITH TIES" : "",
];

/** A CTE: a bare `xmlnamespaces` there reads as the clause (156 / 102 on the servers), so it is bracketed. */
export const cte = (c: Cte): Doc => [
  c.name.toLowerCase() === "xmlnamespaces" ? bracket(c.name) : namePart(c.name),
  columnsDoc(c.columns),
  " AS ",
  parens(query(c.query)),
];

export const namespace = (n: XmlNamespace): Doc =>
  n.prefix === undefined ? ["DEFAULT ", print(n.uri)] : [print(n.uri), " AS ", namePart(n.prefix)];

const forDoc = (f: ForClause): Doc => {
  switch (f.mode) {
    case "browse":
      return "FOR BROWSE";
    case "xml": {
      const directives = f.directives.map((d): Doc => {
        switch (d.directive) {
          case "binaryBase64":
            return "BINARY BASE64";
          case "root":
            return d.name !== undefined ? ["ROOT(", print(d.name), ")"] : "ROOT";
          case "xmlschema":
            return d.uri !== undefined ? ["XMLSCHEMA(", print(d.uri), ")"] : "XMLSCHEMA";
          case "elements":
            return d.option !== undefined ? `ELEMENTS ${kw(d.option)}` : "ELEMENTS";
          default:
            return kw(d.directive);
        }
      });
      return [
        "FOR XML ",
        kw(f.xml),
        f.tag !== undefined ? ["(", print(f.tag), ")"] : "",
        ...directives.map((d) => [", ", d]),
      ];
    }
    case "json": {
      const directives = f.directives.map((d): Doc => {
        switch (d.directive) {
          case "root":
            return d.name !== undefined ? ["ROOT(", print(d.name), ")"] : "ROOT";
          case "includeNullValues":
            return "INCLUDE_NULL_VALUES";
          default:
            return "WITHOUT_ARRAY_WRAPPER";
        }
      });
      return ["FOR JSON ", kw(f.json), ...directives.map((d) => [", ", d])];
    }
    default:
      throw new NotPrintableError(`FOR ${(f as { mode: string }).mode}`);
  }
};

const queryHint = (h: QueryHint): Doc => {
  switch (h.hint) {
    case "optimize for":
      return [
        "OPTIMIZE FOR ",
        parenList(
          (h.variables ?? []).map(
            (v): Doc => (v.value === undefined ? `${v.name} UNKNOWN` : [v.name, " = ", print(v.value)]),
          ),
        ),
      ];
    case "use hint":
      return ["USE HINT ", parenList((h.names ?? []).map(print))];
    case "use plan":
      return ["USE PLAN ", print(h.value!)];
    case "table hint":
      return ["TABLE HINT (", dotted(h.object ?? []), ...(h.hints ?? []).map((t) => `, ${hintDoc(t)}`), ")"];
    case "max_grant_percent":
    case "min_grant_percent":
    case "label":
      return [kw(h.hint), " = ", print(h.value!)];
    default:
      return h.value !== undefined ? [kw(h.hint), " ", print(h.value)] : kw(h.hint);
  }
};

export const optionDoc = (hints: readonly QueryHint[]): Doc => ["OPTION ", parenList(hints.map(queryHint))];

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

/**
 * A set operation's operand: parenthesised where the tree needs it. An
 * operand's own ORDER BY, OFFSET and FETCH print bare after it, as a
 * subquery reads them (the only place they stand); a WITH takes parentheses.
 */
const operandDoc = (q: Query, op: string, right: boolean): Doc => {
  const tight =
    q.kind === "setOperation" && (right ? precedence(q.op) <= precedence(op) : precedence(q.op) < precedence(op));
  return tight || (q.kind !== "parenQuery" && q.with !== undefined) ? parens(query(q)) : query(q);
};

/** The body's own lines, without its WITH and tail. */
const bodyDoc = (q: Query): Doc[] => {
  switch (q.kind) {
    case "select":
      return selectDoc(q);
    case "setOperation":
      return [operandDoc(q.left, q.op, false), [kw(q.op), q.all ? " ALL" : ""], operandDoc(q.right, q.op, true)];
    case "parenQuery":
      return [parens(query(q.query))];
    default:
      throw new NotPrintableError((q as { kind: string }).kind);
  }
};

/** A whole query: its WITH, its body, then ORDER BY, OFFSET and FETCH. */
export const query = (q: Query): Doc => {
  const parts: Doc[] = [];
  const withItems: Doc[] = [];
  if (q.xmlNamespaces !== undefined) withItems.push(["XMLNAMESPACES ", parenList(q.xmlNamespaces.map(namespace))]);
  if (q.with !== undefined) withItems.push(...q.with.map(cte));
  if (withItems.length > 0) parts.push(clause("WITH", commaList(withItems)));
  parts.push(...bodyDoc(q));
  if (q.orderBy !== undefined) parts.push(clause("ORDER BY", orderItems(q.orderBy)));
  if (q.offset !== undefined) parts.push(["OFFSET ", print(q.offset.count), " ", kw(q.offset.rows)]);
  if (q.fetch !== undefined) {
    parts.push(["FETCH ", kw(q.fetch.first), " ", print(q.fetch.count), " ", kw(q.fetch.rows), " ONLY"]);
  }
  if (q.option !== undefined && q.optionFirst) parts.push(optionDoc(q.option));
  if (q.forClause !== undefined) parts.push(forDoc(q.forClause));
  if (q.option !== undefined && !q.optionFirst) parts.push(optionDoc(q.option));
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
