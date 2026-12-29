// SQL Server DML (T7) as text: INSERT, UPDATE, DELETE, MERGE and TRUNCATE
// TABLE. Keywords upper case, names bracketed only where they need it,
// spellings kept as the tree keeps them (INTO, FROM, AS, BY TARGET), so a
// printed statement hashes like its source. A MERGE's doc ends in its `;`
// (10713 on the servers without one), so every caller prints it.
//
// Trees no spelling reads back throw NotPrintableError: every shape the
// parser refuses that the tree types can still express.

import { type Doc, group, indent, join, line } from "@parser-kit/core/print";
import { clause, commaList, parenList } from "../../shared/print/docs";
import { NotPrintableError } from "../../shared/print/errors";
import {
  type DefaultValue,
  type DmlStmt,
  type DmlTarget,
  type Insert,
  isTargetConstant,
  type MergeWhen,
  type Output,
  type SetItem,
} from "../dml";
import type { Expr, SelectItem } from "../grammar";
import type { Cte, Query, TableRef, Top, XmlNamespace } from "../select";
import { bracket, dotted, namePart, print, str } from "./expr";
import { printProceduralStatement } from "./procedural";
import { cte, functionArg, functionName, hintList, namespace, optionDoc, query, tableRef, topDoc } from "./query";

/** The most name parts a target (and an OUTPUT INTO table) has: 117 on the servers past it. */
const MAX_PARTS = 4;

const checkName = (name: readonly string[], what: string): void => {
  if (name.length === 0 || name.length > MAX_PARTS) throw new NotPrintableError(`${what} of ${name.length} parts`);
};

// --- pieces ---

/** DML's TOP: always parenthesised, never WITH TIES (102 / 156 on the servers otherwise). */
const top = (t: Top | undefined): Doc => {
  if (t === undefined) return "";
  if (!t.parenthesised) throw new NotPrintableError("a DML TOP without parentheses");
  if (t.withTies) throw new NotPrintableError("a DML TOP with WITH TIES");
  return [" ", topDoc(t)];
};

/** The WITH before a statement: XMLNAMESPACES, then the CTEs. */
const withDoc = (namespaces: readonly XmlNamespace[] | undefined, ctes: readonly Cte[] | undefined): Doc[] => {
  const items: Doc[] = [];
  if (namespaces !== undefined) items.push(["XMLNAMESPACES ", parenList(namespaces.map(namespace))]);
  if (ctes !== undefined) items.push(...ctes.map(cte));
  return items.length > 0 ? [clause("WITH", commaList(items))] : [];
};

const value = (v: Expr | DefaultValue): Doc => (v.kind === "default" ? "DEFAULT" : print(v));

/** A target, as each statement reads one back. */
const target = (t: DmlTarget, stmt: DmlStmt["kind"]): Doc => {
  const at = t as TableRef;
  if ("alias" in at && at.alias !== undefined) throw new NotPrintableError("an alias on a DML target");
  switch (at.kind) {
    case "table": {
      if (at.systemTime !== undefined || at.sample !== undefined) {
        throw new NotPrintableError("FOR SYSTEM_TIME or TABLESAMPLE on a DML target");
      }
      checkName(at.name, "a target");
      const h = at.hints;
      if (h !== undefined && (h.legacy || h.beforeAlias || h.hints.length === 0)) {
        throw new NotPrintableError("a legacy table hint on a DML target (WITH ( … ) only)");
      }
      // A row-source word before a `(` reads as the row source (or a call): bracketed, so a column list after it can't.
      return [functionName(at.name), h !== undefined ? ` WITH (${hintList(h.hints)})` : ""];
    }
    case "variable":
      return at.name;
    case "function": {
      if (at.columns !== undefined) throw new NotPrintableError("a column list on a function target");
      if (!at.args.every(isTargetConstant)) {
        throw new NotPrintableError("a function target with an argument that isn't a constant or a variable");
      }
      // In INSERT, `f()` reads as the table f and an empty column list.
      if (stmt === "insert" && at.args.length === 0)
        throw new NotPrintableError("an INSERT function target with no arguments");
      if (at.name.length > 3 || at.name.includes("")) throw new NotPrintableError("a function target's name");
      return [functionName(at.name), parenList(at.args.map((a) => functionArg(a, at.args.length)))];
    }
    case "openquery":
      return tableRef(at);
    case "openrowset":
      if (at.bulk !== undefined || at.provider === undefined)
        throw new NotPrintableError("OPENROWSET(BULK …) as a target");
      if (at.columns !== undefined) throw new NotPrintableError("a column list on an OPENROWSET target");
      return tableRef(at);
    default:
      throw new NotPrintableError(`a ${at.kind} as a DML target`);
  }
};

/** An OUTPUT item: an expression with its alias (one spelled `output` bracketed), or a qualified star. */
const outputItem = (item: SelectItem): Doc => {
  switch (item.kind) {
    case "star":
      if (item.qualifier.length === 0) throw new NotPrintableError("an unqualified star in OUTPUT");
      return `${dotted(item.qualifier)}.*`;
    case "expr": {
      const v = print(item.expr);
      if (item.alias === undefined) return v;
      if (item.aliasForm === "equals") throw new NotPrintableError("an `alias = expr` OUTPUT item");
      const name = item.aliasString
        ? str(item.alias, item.aliasNational)
        : // `output` isn't reserved, but bare it would read as the next OUTPUT clause's word.
          item.alias.toLowerCase() === "output"
          ? bracket(item.alias)
          : dotted([item.alias]);
      return item.aliasForm === "bare" ? [v, " ", name] : [v, " AS ", name];
    }
    default:
      throw new NotPrintableError(`an OUTPUT item of kind ${item.kind}`);
  }
};

const outputDoc = (o: Output | undefined): Doc[] => {
  if (o === undefined) return [];
  if (o.items.length === 0) throw new NotPrintableError("an empty OUTPUT");
  const parts: Doc[] = [clause("OUTPUT", commaList(o.items.map(outputItem)))];
  if (o.into !== undefined) {
    const { table, variable, columns } = o.into;
    if ((table === undefined) === (variable === undefined)) throw new NotPrintableError("an OUTPUT INTO target");
    if (table !== undefined) checkName(table, "an OUTPUT INTO table");
    if (columns !== undefined && columns.length === 0) throw new NotPrintableError("an empty OUTPUT INTO column list");
    parts.push([
      "INTO ",
      table !== undefined ? dotted(table) : variable!,
      columns !== undefined ? [" ", parenList(columns.map((c) => dotted(c)))] : "",
    ]);
  }
  if (o.next !== undefined) {
    if (o.into === undefined) throw new NotPrintableError("a second OUTPUT without INTO in the first");
    if (o.next.length === 0) throw new NotPrintableError("an empty OUTPUT");
    parts.push(clause("OUTPUT", commaList(o.next.map(outputItem))));
  }
  return parts;
};

const setItem = (s: SetItem): Doc => {
  switch (s.kind) {
    case "column":
      if (s.value.kind === "default" && s.op !== "=")
        throw new NotPrintableError("DEFAULT after a compound assignment");
      return group([dotted(s.column), " ", s.op, indent([line, value(s.value)])]);
    case "variable":
      return group([s.variable, " ", s.op, indent([line, print(s.value)])]);
    case "variableColumn":
      return group([s.variable, " = ", dotted(s.column), " ", s.op, indent([line, print(s.value)])]);
    case "write":
      if (s.method.toLowerCase() !== "write" || s.args.length === 0) {
        throw new NotPrintableError("a .WRITE");
      }
      return [namePart(s.column), ".", namePart(s.method), parenList(s.args.map(print))];
    case "method":
      if (s.method.toLowerCase() === "write") throw new NotPrintableError("a method spelled WRITE");
      return [namePart(s.column), ".", namePart(s.method), parenList(s.args.map((a) => functionArg(a, 0)))];
    default:
      throw new NotPrintableError((s as { kind: string }).kind);
  }
};

const setDoc = (items: readonly SetItem[]): Doc => {
  if (items.length === 0) throw new NotPrintableError("an empty SET");
  return clause("SET", commaList(items.map(setItem)));
};

const whereDoc = (w: Expr | { kind: "currentOf"; global?: true; cursor: string } | undefined): Doc[] => {
  if (w === undefined) return [];
  if (w.kind === "currentOf") {
    if (w.global && w.cursor.startsWith("@")) throw new NotPrintableError("GLOBAL before a cursor variable");
    const cursor = w.cursor.startsWith("@")
      ? w.cursor
      : // Bare, a local cursor named global reads as GLOBAL and the next word.
        !w.global && w.cursor.toLowerCase() === "global"
        ? bracket(w.cursor)
        : namePart(w.cursor);
    return [["WHERE CURRENT OF ", w.global ? "GLOBAL " : "", cursor]];
  }
  return [clause("WHERE", print(w))];
};

const rowDoc = (row: readonly (Expr | DefaultValue)[]): Doc => {
  if (row.length === 0) throw new NotPrintableError("an empty VALUES row");
  return parenList(row.map(value));
};

const fromDoc = (from: readonly TableRef[] | undefined): Doc[] =>
  from === undefined ? [] : [clause("FROM", commaList(from.map((t) => group(tableRef(t)))))];

const optionParts = (option: Parameters<typeof optionDoc>[0] | undefined): Doc[] =>
  option === undefined ? [] : [optionDoc(option)];

/** Whether a query holds an assigning SELECT (199 in INSERT). */
const assigns = (q: Query): boolean => {
  const stack: Query[] = [q];
  for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
    if (node.kind === "select") {
      if (node.items.some((i) => i.kind === "assign") || node.into !== undefined) return true;
    } else if (node.kind === "setOperation") stack.push(node.left, node.right);
    else stack.push(node.query);
  }
  return false;
};

/**
 * Whether an OUTPUT item followed by `(` reads otherwise: one with no alias
 * whose text ends in a name (`inserted.a (SELECT 1)` reads as a call: 156 on
 * the servers), a COLLATE's collation, a member or a niladic word.
 */
const endsInName = (item: SelectItem): boolean => {
  if (item.kind !== "expr" || item.alias !== undefined) return false;
  let e: Expr = item.expr;
  for (;;) {
    switch (e.kind) {
      case "binary":
        e = e.right;
        continue;
      case "unary":
        e = e.operand;
        continue;
      case "atTimeZone":
        e = e.zone;
        continue;
      case "between":
        e = e.high;
        continue;
      case "like":
        e = e.escape ?? e.pattern;
        continue;
      case "name":
      case "dollar":
      case "member":
      case "collate":
      // CURRENT_TIMESTAMP and kin take no parentheses: one before `(` is refused.
      case "niladic":
        return true;
      case "nextValue":
        return e.over === undefined;
      case "static":
        return e.args === undefined;
      default:
        return false;
    }
  }
};

// --- statements ---

const insert = (s: Insert): Doc => {
  const parts: Doc[] = withDoc(s.xmlNamespaces, s.with);
  const columns = s.columns;
  if (columns?.some((c) => c.length === 0)) throw new NotPrintableError("an empty column name");
  parts.push(
    group([
      "INSERT",
      top(s.top),
      s.into ? " INTO" : "",
      " ",
      target(s.target, "insert"),
      columns !== undefined ? [" ", parenList(columns.map((c) => dotted(c)))] : "",
    ]),
  );
  parts.push(...outputDoc(s.output));
  switch (s.source.kind) {
    case "values":
      if (s.source.rows.length === 0) throw new NotPrintableError("an empty VALUES list");
      parts.push(clause("VALUES", commaList(s.source.rows.map(rowDoc))));
      break;
    case "defaultValues":
      parts.push("DEFAULT VALUES");
      break;
    case "exec":
      // Error 483 on the servers: OUTPUT never stands with EXEC.
      if (s.output !== undefined) throw new NotPrintableError("an INSERT … EXEC with OUTPUT");
      // 156 on the servers: no OPTION after EXEC.
      if (s.option !== undefined) throw new NotPrintableError("an INSERT … EXEC with OPTION");
      parts.push(printProceduralStatement(s.source.exec, () => ""));
      break;
    case "query": {
      const q = s.source.query;
      if (q.with !== undefined || q.xmlNamespaces !== undefined || q.option !== undefined) {
        throw new NotPrintableError("an INSERT's query with its own WITH or OPTION");
      }
      if (assigns(q)) throw new NotPrintableError("an INSERT's query that assigns or has INTO");
      // A parenthesised source reads as a column list without one before it, and as INTO's after OUTPUT … INTO.
      // A set operation starts with its leftmost operand's text.
      let lead: Query = q;
      while (lead.kind === "setOperation") lead = lead.left;
      if (lead.kind === "parenQuery") {
        // The `(` follows a column list, OUTPUT INTO's column list, or an OUTPUT item that doesn't read it as a call.
        const o = s.output;
        const last = o?.next?.at(-1) ?? (o?.into === undefined ? o?.items.at(-1) : undefined);
        if (columns === undefined || (o?.into !== undefined && o.next === undefined && o.into.columns === undefined)) {
          throw new NotPrintableError("a parenthesised INSERT query with no column list before it");
        }
        if (last !== undefined && endsInName(last)) {
          throw new NotPrintableError("a parenthesised INSERT query after an OUTPUT item that would read it as a call");
        }
      }
      parts.push(query(q));
      break;
    }
    default:
      throw new NotPrintableError((s.source as { kind: string }).kind);
  }
  parts.push(...optionParts(s.option));
  return group(join(line, parts));
};

const MATCH_WORDS = {
  matched: "WHEN MATCHED",
  notMatched: "WHEN NOT MATCHED",
  notMatchedBySource: "WHEN NOT MATCHED BY SOURCE",
} as const;

const whenDoc = (w: MergeWhen): Doc => {
  if (w.byTarget && w.match !== "notMatched") throw new NotPrintableError("BY TARGET on a matched or BY SOURCE clause");
  const head: Doc[] = [w.byTarget ? "WHEN NOT MATCHED BY TARGET" : MATCH_WORDS[w.match]];
  if (w.and !== undefined) head.push(" AND ", print(w.and));
  head.push(" THEN");
  const a = w.action;
  let action: Doc;
  switch (a.type) {
    case "delete":
      action = "DELETE";
      break;
    case "update":
      action = group(["UPDATE", line, setDoc(a.set)]);
      break;
    case "insert": {
      if (a.columns !== undefined && a.columns.length === 0) throw new NotPrintableError("an empty MERGE column list");
      const cols = a.columns !== undefined ? [" ", parenList(a.columns.map(namePart))] : "";
      action =
        a.values === "default" ? ["INSERT", cols, " DEFAULT VALUES"] : ["INSERT", cols, " VALUES ", rowDoc(a.values)];
      break;
    }
    default:
      throw new NotPrintableError((a as { type: string }).type);
  }
  return group([...head, indent([line, action])]);
};

const ALLOWED: Readonly<Record<MergeWhen["match"], readonly string[]>> = {
  matched: ["update", "delete"],
  notMatched: ["insert"],
  notMatchedBySource: ["update", "delete"],
};

const merge = (s: Extract<DmlStmt, { kind: "merge" }>): Doc => {
  if (s.when.length === 0) throw new NotPrintableError("a MERGE with no WHEN");
  const seen = new Set<string>();
  for (const w of s.when) {
    const key = `${w.match} ${w.action.type}`;
    if (!ALLOWED[w.match].includes(w.action.type) || seen.has(key)) {
      throw new NotPrintableError(`a MERGE ${MATCH_WORDS[w.match]} … ${w.action.type}`);
    }
    seen.add(key);
  }
  const a = s.alias;
  const aliasDoc = a === undefined ? "" : [a.as ? " AS " : " ", namePart(a.name)];
  const parts: Doc[] = withDoc(s.xmlNamespaces, s.with);
  parts.push(group(["MERGE", top(s.top), s.into ? " INTO" : "", " ", target(s.target, "merge"), aliasDoc]));
  parts.push(clause("USING", group(tableRef(s.source))));
  parts.push(clause("ON", print(s.on)));
  parts.push(...s.when.map(whenDoc));
  parts.push(...outputDoc(s.output));
  parts.push(...optionParts(s.option));
  return [group(join(line, parts)), ";"];
};

export const printDmlStatement = (s: DmlStmt): Doc => {
  switch (s.kind) {
    case "insert":
      return insert(s);
    case "update": {
      const parts: Doc[] = withDoc(s.xmlNamespaces, s.with);
      parts.push(group(["UPDATE", top(s.top), " ", target(s.target, "update")]));
      parts.push(setDoc(s.set), ...outputDoc(s.output), ...fromDoc(s.from), ...whereDoc(s.where));
      parts.push(...optionParts(s.option));
      return group(join(line, parts));
    }
    case "delete": {
      const parts: Doc[] = withDoc(s.xmlNamespaces, s.with);
      parts.push(group(["DELETE", top(s.top), s.fromWritten ? " FROM" : "", " ", target(s.target, "delete")]));
      parts.push(...outputDoc(s.output), ...fromDoc(s.from), ...whereDoc(s.where));
      parts.push(...optionParts(s.option));
      return group(join(line, parts));
    }
    case "merge":
      return merge(s);
    case "truncateTable": {
      checkName(s.name, "a table name");
      if (s.partitions !== undefined && s.partitions.length === 0)
        throw new NotPrintableError("an empty PARTITIONS list");
      const head = `TRUNCATE TABLE ${dotted(s.name)}`;
      if (s.partitions === undefined) return head;
      const ranges = s.partitions.map(
        (r): Doc => (r.to !== undefined ? [print(r.from), " TO ", print(r.to)] : print(r.from)),
      );
      return group([head, indent([line, "WITH (PARTITIONS ", parenList(ranges), ")"])]);
    }
    default:
      throw new NotPrintableError((s as { kind: string }).kind);
  }
};
