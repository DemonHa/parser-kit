// What a table body holds: columns, notes, partial injections, records,
// `indexes` and `checks`. Shared by tables, table partials and table items
// printed alone.
import { type Doc, definePrinter, join, list } from "@parser-kit/core/print";
import type {
  CheckEntry,
  Column,
  DataType,
  IndexColumn,
  IndexEntry,
  IndexField,
  Note,
  RecordField,
  RecordRow,
  Records,
  TableItem,
} from "../ast";
import { body, indentation, parenList, unprintable } from "./context";
import { ANY_COLUMN, CONTEXTS, columnSettings, type SettingsContext, settingItems, settings } from "./settings";
import { expression, name, number, POSITIONS, qualified, string, value } from "./values";

/** The body a table item sits in: a table's, a table partial's, or none (printed alone). */
export type ItemBody = "table" | "partial" | "any";

let where: ItemBody = "table";

const columnContext = (): SettingsContext =>
  where === "table" ? CONTEXTS.column : where === "partial" ? CONTEXTS.partialColumn : ANY_COLUMN;

// --- Columns ---

const dataType = (t: DataType): string => {
  let text = qualified(t.name);
  if (t.args !== null) {
    const args = t.args.map((arg) => value(arg, POSITIONS.typeArg));
    text += `(${args.join(", ")})`;
  }
  for (const size of t.arraySizes) text += size === null ? "[]" : `[${number(size, false)}]`;
  return text;
};

const column = (c: Column): Doc => [
  name(c.name),
  " ",
  dataType(c.dataType),
  columnSettings(c.settings, columnContext()),
];

// --- Notes ---

/** A note item: `Note: '…'` or `Note {` its text `}`. */
export const noteItem = (n: Note): Doc => {
  if (n.form === "block") return body("Note", () => [string(n.value, { note: true })]);
  if (n.form !== "inline") unprintable("bad-note", "A note's form is inline or block", n);
  return ["Note: ", string(n.value, { note: true })];
};

// --- Indexes and checks ---

const order = (o: IndexColumn["order"]): string => (o === null ? "" : `[${o}]`);

const indexColumn = (c: IndexColumn, inParens: boolean): string => {
  const text = c.kind === "column" ? name(c.name) : expression(c.expression.value, c.expression);
  if (c.order === null) return text;
  if (c.order !== "asc" && c.order !== "desc") unprintable("bad-index", "A sort order is asc or desc", c);
  // Outside parentheses a sort order touches its column (a spaced `[` starts the settings).
  return inParens ? `${text} ${order(c.order)}` : text + order(c.order);
};

const indexField = (f: IndexField): Doc =>
  f.kind === "composite" ? parenList(f.columns.map((c) => indexColumn(c, true))) : indexColumn(f, false);

const indexEntry = (e: IndexEntry): Doc => {
  // A line of settings alone is an entry with no fields: its list is always written.
  if (e.fields.length === 0) {
    const items = settingItems(e.settings, CONTEXTS.index);
    return items.length === 0 ? "[]" : list("[", items, "]");
  }
  return [join(" ", e.fields.map(indexField)), settings(e.settings, CONTEXTS.index)];
};

/**
 * `@dbml/core` binds a `[` opening the line right after a token the line
 * break touches to that token, so an entry before a field-less one ends with
 * a space: a raw `" \n"` plus the next line's indentation, which `render`
 * would otherwise trim.
 */
const indexSeparators = (entries: readonly IndexEntry[]): (Doc | null)[] =>
  entries.slice(1).map((next) => (next.fields.length === 0 ? ` \n${indentation()}` : null));

const indexes = (entries: readonly IndexEntry[]): Doc =>
  body(
    "indexes",
    () => entries.map(indexEntry),
    () => indexSeparators(entries),
  );

const checkEntry = (e: CheckEntry): Doc => [
  expression(e.expression.value, e.expression),
  settings(e.settings, CONTEXTS.check),
];

// --- Records ---

const FIELD = {
  display: "a records field",
  kinds: ["string", "number", "boolean", "null", "expression", "enumConstant"],
} as const;

const field = (f: RecordField): Doc => (f.kind === "empty" ? "" : value(f, FIELD));

const row = (r: RecordRow, previous: RecordRow | undefined): Doc => {
  if (r.fields.length === 0 || (r.fields.length === 1 && r.fields[0]!.kind === "empty")) {
    unprintable("bad-records", "A records row with no fields would print as a blank line", r);
  }
  // A row of one field continues on a later line that starts with a comma.
  if (previous !== undefined && previous.fields.length === 1 && r.fields[0]!.kind === "empty") {
    unprintable("bad-records", "A row starting with an empty field after a one-field row reads back as part of it", r);
  }
  return join(", ", r.fields.map(field));
};

/** A records block's header, after `records`: the table (top level) and the columns, then the settings. */
export const records = (r: Records, topLevel: boolean): Doc => {
  if (topLevel !== (r.table !== null)) {
    unprintable(
      "bad-records",
      topLevel ? "A top-level records block names its table" : "A records block inside a table names no table",
      r,
    );
  }
  if (topLevel && r.columns === null) unprintable("bad-records", "A top-level records block lists its columns", r);
  const columns = r.columns === null ? "" : parenList(r.columns.map(name));
  const header: Doc = topLevel
    ? ["records ", qualified(r.table!), columns]
    : ["records", r.columns === null ? "" : " ", columns];
  return body([header, settings(r.settings, CONTEXTS.records)], () => r.rows.map((x, i) => row(x, r.rows[i - 1])));
};

// --- Table items ---

const printItem = definePrinter<TableItem>()("type", {
  column,
  note: noteItem,
  partialInjection: (p) => {
    if (where === "partial") unprintable("bad-item", "A table partial can't inject another partial", p);
    return `~${name(p.name)}`;
  },
  records: (r) => {
    if (where === "partial") unprintable("bad-item", "A table partial holds no records", r);
    return records(r, false);
  },
  indexes: (i) => indexes(i.entries),
  checks: (c) => body("checks", () => c.entries.map(checkEntry)),
});

/** One table-body item, in the body it sits in. */
export const tableItem = (item: TableItem, at: ItemBody): Doc => {
  const saved = where;
  where = at;
  try {
    return printItem(item);
  } finally {
    where = saved;
  }
};
