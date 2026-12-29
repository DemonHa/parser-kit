// The MySQL statement printer's `dml` family: INSERT and REPLACE, UPDATE,
// DELETE, LOAD DATA and LOAD XML, DO and CALL. Built per mode set; queries,
// table references and select items print through the `queries` family.
//
// Spellings are printed as the tree keeps them (INTO, VALUE, `:=`, AS, the
// options in source order, `t.*` targets, LINES or ROWS, FIELDS or COLUMNS), so
// a statement and its printed form digest alike. Names are always backticked,
// so a function word before `(` (`` INSERT INTO `count` (a) ``) reads back as a
// name; LOAD DATA's MEMORY size is IDENT_sys, backticked only where it must be.
// An assignment's value prints at the expression grammar's top level: `SET a =
// b = c` is the tree `a = (b = c)` and prints back as written.

import { type Doc, group, indent, join, line } from "@parser-kit/core/print";
import { commaList, parenList } from "../../shared/print/docs";
import { type DefineFamily, defineFamily as defineAnyFamily } from "../../shared/print/registry";
import type { Assignment, Delete, Insert, LoadData } from "../dml";
import type { Expr } from "../grammar";
import { KEYWORDS_ANY } from "../keywords";
import type { DefaultKeyword, ExportOption, OrderItem, Query, SelectItem, TableRef, With } from "../select";
import type { Stmt } from "../tables";
import { PLAIN } from "./names";

const defineFamily = defineAnyFamily as DefineFamily<Stmt>;
const kw = (word: string) => word.toUpperCase();

/** What the family needs from the mode set's other printers. */
export interface DmlPrintBase {
  expr: (e: Expr) => Doc;
  str: (value: string) => string;
  name: (name: string) => string;
  charset: (name: string) => string;
  query: (q: Query) => Doc;
  tableRef: (r: TableRef) => Doc;
  item: (i: SelectItem) => Doc;
  withClause: (w: With) => Doc;
  orderItems: (items: readonly OrderItem[]) => Doc;
  limitValue: (e: Expr) => Doc;
  exportOption: (o: ExportOption) => Doc;
  alias: (a: { name: string; as?: true } | undefined) => string;
  clause: (keyword: string, body: Doc) => Doc;
}

export const dmlFamily = (base: DmlPrintBase) => {
  const { expr, str, name, clause } = base;
  const qualified = (parts: readonly string[]) => parts.map(name).join(".");
  const names = (list: readonly string[]) => parenList(list.map(name));
  /** MySQL's IDENT_sys (LOAD DATA's MEMORY size): bare when plain and no keyword, else backticked. */
  const identSys = (text: string) => (PLAIN.test(text) && !KEYWORDS_ANY.has(text.toUpperCase()) ? text : name(text));

  const value = (v: Expr | DefaultKeyword): Doc => (v.kind === "default" ? "DEFAULT" : expr(v));
  const assignment = (a: Assignment): Doc => [qualified(a.column), a.assign === ":=" ? " := " : " = ", value(a.value)];
  const assignments = (list: readonly Assignment[]): Doc => commaList(list.map(assignment));

  /** WHERE, ORDER BY and LIMIT, for UPDATE and DELETE. */
  const tail = (s: { where?: Expr; orderBy?: OrderItem[]; limit?: Expr }): Doc[] => [
    ...(s.where === undefined ? [] : [clause("WHERE", expr(s.where))]),
    ...(s.orderBy === undefined ? [] : [clause("ORDER BY", base.orderItems(s.orderBy))]),
    ...(s.limit === undefined ? [] : [["LIMIT ", base.limitValue(s.limit)]]),
  ];
  const statement = (parts: Doc[]): Doc => group(join(line, parts));

  const insert = (s: Insert): Doc => {
    const head: Doc[] = [
      s.replace ? "REPLACE" : "INSERT",
      ...s.options.map((o) => ` ${kw(o)}`),
      s.into ? " INTO " : " ",
      qualified(s.table),
      s.partitions === undefined ? "" : [" PARTITION ", names(s.partitions)],
      s.columns === undefined ? "" : [" ", parenList(s.columns.map(qualified))],
    ];
    const parts: Doc[] = [head];
    const src = s.source;
    if (src.kind === "insertValues") {
      parts.push(clause(kw(src.keyword), commaList(src.rows.map((row) => parenList(row.items.map(value))))));
    } else if (src.kind === "insertSet") parts.push(clause("SET", assignments(src.assignments)));
    else parts.push(base.query(src));
    if (s.alias !== undefined) {
      parts.push(["AS ", name(s.alias.name), s.alias.columns === undefined ? "" : [" ", names(s.alias.columns)]]);
    }
    if (s.onDuplicate !== undefined) parts.push(clause("ON DUPLICATE KEY UPDATE", assignments(s.onDuplicate)));
    return statement(parts);
  };

  const del = (s: Delete): Doc => {
    const parts: Doc[] = [];
    if (s.with !== undefined) parts.push(base.withClause(s.with));
    const head = ["DELETE", ...s.options.map((o) => ` ${kw(o)}`)].join("");
    const f = s.from;
    if (f.kind === "single") {
      parts.push([
        head,
        " FROM ",
        qualified(f.table),
        base.alias(f.alias),
        f.partitions === undefined ? "" : [" PARTITION ", names(f.partitions)],
      ]);
    } else {
      const targets = commaList(f.targets.map((t) => `${qualified(t.name)}${t.star ? ".*" : ""}`));
      const tables = commaList(f.tables.map(base.tableRef));
      if (f.using) parts.push([head, " FROM ", targets], clause("USING", tables));
      else parts.push(group([head, indent([line, targets])]), clause("FROM", tables));
    }
    parts.push(...tail(s));
    return statement(parts);
  };

  const exportOptions = (options: readonly ExportOption[]): Doc => join(" ", options.map(base.exportOption));

  const load = (s: LoadData): Doc => {
    const head = [
      `LOAD ${kw(s.format)}`,
      s.priority === undefined ? "" : ` ${kw(s.priority)}`,
      s.local ? " LOCAL" : "",
      ` ${kw(s.source)} ${str(s.file)}`,
      s.count === undefined ? "" : ` COUNT ${s.count}`,
      s.primaryKeyOrder ? " IN PRIMARY KEY ORDER" : "",
    ].join("");
    const parts: Doc[] = [
      head,
      [
        s.duplicates === undefined ? "" : `${kw(s.duplicates)} `,
        "INTO TABLE ",
        qualified(s.table),
        s.partitions === undefined ? "" : [" PARTITION ", names(s.partitions)],
      ],
    ];
    if (s.charset !== undefined) parts.push(`CHARACTER SET ${base.charset(s.charset)}`);
    if (s.rowsIdentifiedBy !== undefined) parts.push(["ROWS IDENTIFIED BY ", expr(s.rowsIdentifiedBy)]);
    if (s.fields !== undefined) parts.push([kw(s.fields.keyword), " ", exportOptions(s.fields.options)]);
    if (s.lines !== undefined) parts.push(["LINES ", exportOptions(s.lines)]);
    if (s.ignore !== undefined) parts.push(`IGNORE ${s.ignore.count} ${kw(s.ignore.unit)}`);
    if (s.columns !== undefined) {
      parts.push(parenList(s.columns.map((c) => (c.kind === "column" ? qualified(c.name) : expr(c)))));
    }
    if (s.set !== undefined) parts.push(clause("SET", assignments(s.set)));
    if (s.parallel !== undefined) parts.push(`PARALLEL = ${s.parallel}`);
    if (s.memory !== undefined) {
      parts.push(`MEMORY = ${s.memory.name ? identSys(s.memory.value) : s.memory.value}`);
    }
    if (s.bulk) parts.push("ALGORITHM = BULK");
    return group([parts[0]!, indent([line, join(line, parts.slice(1))])]);
  };

  const family = defineFamily(
    "dml",
    {
      insert,
      update: (s) =>
        statement([
          ...(s.with === undefined ? [] : [base.withClause(s.with)]),
          group([
            "UPDATE",
            ...s.options.map((o) => ` ${kw(o)}`),
            indent([line, commaList(s.tables.map(base.tableRef))]),
          ]),
          clause("SET", assignments(s.set)),
          ...tail(s),
        ]),
      delete: del,
      loadData: load,
      do: (s) => group(["DO", indent([line, commaList(s.items.map(base.item))])]),
      callProcedure: (s) => [
        "CALL ",
        qualified(s.name),
        s.args === undefined ? "" : s.args.length === 0 ? "()" : parenList(s.args.map(expr)),
      ],
    },
    [],
  );
  return { family };
};
