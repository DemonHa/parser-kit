// CREATE TABLE, ALTER TABLE and CREATE INDEX as SQL Server text. Keywords
// upper case, names bracketed only where they need it (`dotted`), option names
// and word values as written; a table's items one per line when the statement
// doesn't fit the width.

import { type Doc, group, indent, line, softline } from "@parser-kit/core/print";
import { commaList, parenList } from "../../shared/print/docs";
import { NotPrintableError } from "../../shared/print/errors";
import type {
  AlterAction,
  ColumnAttribute,
  Constraint,
  DropItem,
  IndexColumn,
  InlineIndex,
  Option,
  OptionValue,
  Storage,
  TableItem,
  TableStmt,
} from "../tables";
import { dataType, dotted, namePart, print, str } from "./expr";

const name = (n: string): string => namePart(n);
/** A column name list: short, so it never breaks. */
const names = (list: readonly string[]): string => `(${list.map(name).join(", ")})`;

type Part = Doc | undefined | false | null;
const kept = (parts: Part[]): Doc[] =>
  parts.filter((p): p is Doc => p !== undefined && p !== false && p !== null && p !== "");

/** Parts joined by single spaces, the empty ones dropped: only their own parenthesised lists break. */
const words = (...parts: Part[]): Doc => {
  const out: Doc[] = [];
  for (const [i, p] of kept(parts).entries()) out.push(i > 0 ? " " : "", p);
  return out;
};

/** A statement's head, then its clauses, each on a line of its own when the whole doesn't fit. */
const clauses = (head: Doc, ...rest: Part[]): Doc => group([head, indent(kept(rest).map((c) => [line, c]))]);

const storage = (s: Storage): string => {
  if (s.kind !== "storage") throw new NotPrintableError((s as { kind: string }).kind);
  return `${name(s.name)}${s.column !== undefined ? `(${name(s.column)})` : ""}`;
};

const indexColumns = (columns: readonly IndexColumn[]): string =>
  `(${columns.map((c) => (c.order !== undefined ? `${name(c.name)} ${c.order.toUpperCase()}` : name(c.name))).join(", ")})`;

const optionValue = (v: OptionValue): string => {
  if ("word" in v) return v.word;
  if ("number" in v) return v.unit !== undefined ? `${v.number} ${v.unit}` : v.number;
  if ("string" in v) return str(v.string, v.national);
  if ("name" in v) return dotted(v.name);
  if ("filegroup" in v) return name(v.filegroup);
  return storage(v.storage);
};

const option = (o: Option): Doc => {
  if (o.kind !== "option") throw new NotPrintableError((o as { kind: string }).kind);
  if (o.value !== undefined && "storage" in o.value) return `${o.name} TO ${storage(o.value.storage)}`;
  if (o.value !== undefined && "filegroup" in o.value) return `${o.name} ${name(o.value.filegroup)}`;
  const parts: Doc[] = [o.name];
  if (o.value !== undefined) parts.push(` = ${optionValue(o.value)}`);
  if (o.options !== undefined) parts.push(" ", options(o.options));
  if (o.partitions !== undefined) {
    const ranges = o.partitions.map(
      (r): Doc => (r.to !== undefined ? [print(r.from), " TO ", print(r.to)] : print(r.from)),
    );
    parts.push(" ON PARTITIONS ", parenList(ranges));
  }
  return parts;
};

const options = (list: readonly Option[]): Doc => parenList(list.map(option));
export const withOptions = (list: readonly Option[]): Doc | undefined =>
  list.length > 0 ? ["WITH ", options(list)] : undefined;

const named = (c: { name?: string }): string | undefined =>
  c.name !== undefined ? `CONSTRAINT ${name(c.name)}` : undefined;

const constraint = (c: Constraint): Doc => {
  switch (c.kind) {
    case "primaryKey":
    case "unique":
      return words(
        named(c),
        c.kind === "primaryKey" ? "PRIMARY KEY" : "UNIQUE",
        c.clustered?.toUpperCase(),
        c.hash && "HASH",
        c.columns !== undefined && indexColumns(c.columns),
        withOptions(c.options),
        c.on !== undefined && `ON ${storage(c.on)}`,
      );
    case "foreignKey":
      return words(
        named(c),
        c.keyWords && "FOREIGN KEY",
        c.columns !== undefined && names(c.columns),
        `REFERENCES ${dotted(c.table)}`,
        c.refColumns !== undefined && names(c.refColumns),
        ...c.actions.map((a) => `ON ${a.on.toUpperCase()} ${a.action.toUpperCase()}`),
        c.notForReplication && "NOT FOR REPLICATION",
      );
    case "check":
      return words(named(c), "CHECK", c.notForReplication && "NOT FOR REPLICATION", ["(", print(c.condition), ")"]);
    case "default":
      return words(
        named(c),
        ["DEFAULT ", print(c.expr)],
        c.for !== undefined && `FOR ${name(c.for)}`,
        c.withValues && "WITH VALUES",
      );
    default:
      throw new NotPrintableError((c as { kind: string }).kind);
  }
};

const inlineIndex = (i: InlineIndex): Doc =>
  words(
    `INDEX ${name(i.name)}`,
    i.unique && "UNIQUE",
    i.clustered?.toUpperCase(),
    i.hash && "HASH",
    i.columnstore && "COLUMNSTORE",
    i.columns !== undefined && indexColumns(i.columns),
    i.include !== undefined && ["INCLUDE ", names(i.include)],
    i.order !== undefined && ["ORDER ", names(i.order)],
    i.where !== undefined && ["WHERE ", print(i.where)],
    withOptions(i.options),
    i.on !== undefined && `ON ${storage(i.on)}`,
    i.filestreamOn !== undefined && `FILESTREAM_ON ${name(i.filestreamOn)}`,
  );

const attribute = (a: ColumnAttribute): Doc => {
  switch (a.kind) {
    case "nullability":
      return words(named(a), a.notNull ? "NOT NULL" : "NULL");
    case "collation":
      return `COLLATE ${a.collation}`;
    case "identity":
      return words(
        a.seed !== undefined ? `IDENTITY(${a.seed}, ${a.increment})` : "IDENTITY",
        a.notForReplication && "NOT FOR REPLICATION",
      );
    case "rowguidcol":
    case "sparse":
    case "filestream":
      return a.kind.toUpperCase();
    case "masked":
      return `MASKED WITH (FUNCTION = ${str(a.function, a.national)})`;
    case "generated":
      return words(`GENERATED ALWAYS AS ${a.as.toUpperCase()} ${a.end.toUpperCase()}`, a.hidden && "HIDDEN");
    case "encrypted":
      return ["ENCRYPTED WITH ", options(a.options)];
    case "index":
      return inlineIndex(a);
    default:
      return constraint(a);
  }
};

const tableItem = (item: TableItem): Doc => {
  switch (item.kind) {
    case "column":
      return words(name(item.name), item.type !== undefined && dataType(item.type), ...item.attributes.map(attribute));
    case "computedColumn":
      return words(
        name(item.name),
        ["AS ", print(item.expr)],
        item.persisted && "PERSISTED",
        ...item.attributes.map(attribute),
      );
    case "period":
      return `PERIOD FOR SYSTEM_TIME (${name(item.start)}, ${name(item.end)})`;
    case "index":
      return inlineIndex(item);
    default:
      return constraint(item);
  }
};

/** A table's (or a table type's) item list in parentheses. */
export const items = (list: readonly TableItem[]): Doc =>
  group(["(", indent([softline, commaList(list.map(tableItem))]), softline, ")"]);

const namesOrAll = (list: readonly string[] | "all"): string => (list === "all" ? "ALL" : list.map(name).join(", "));

const dropItem = (d: DropItem): Doc => {
  switch (d.kind) {
    case "dropPeriod":
      return "PERIOD FOR SYSTEM_TIME";
    case "dropConstraint":
      return words("CONSTRAINT", d.ifExists && "IF EXISTS", d.names.map(name).join(", "), withOptions(d.options));
    case "dropColumn":
      return words("COLUMN", d.ifExists && "IF EXISTS", d.names.map(name).join(", "));
    case "dropName":
      return words(name(d.name), withOptions(d.options));
    default:
      throw new NotPrintableError((d as { kind: string }).kind);
  }
};

const action = (a: AlterAction): Doc => {
  switch (a.kind) {
    case "add":
      return words(
        a.with !== undefined && `WITH ${a.with.toUpperCase()}`,
        group(["ADD", indent([line, commaList(a.items.map(tableItem))])]),
      );
    case "checkConstraints":
      return words(
        a.with !== undefined && `WITH ${a.with.toUpperCase()}`,
        `${a.enable ? "CHECK" : "NOCHECK"} CONSTRAINT ${namesOrAll(a.names)}`,
      );
    case "alterColumn":
      return words(
        `ALTER COLUMN ${name(a.name)}`,
        dataType(a.type),
        ...a.attributes.map(attribute),
        withOptions(a.options),
      );
    case "alterColumnProperty":
      return words(
        `ALTER COLUMN ${name(a.name)}`,
        a.add ? "ADD" : "DROP",
        a.property.toUpperCase(),
        a.function !== undefined && `WITH (FUNCTION = ${str(a.function, a.national)})`,
      );
    case "drop":
      return group(["DROP", indent([line, commaList(a.items.map(dropItem))])]);
    case "triggers":
      return `${a.enable ? "ENABLE" : "DISABLE"} TRIGGER ${namesOrAll(a.names)}`;
    case "changeTracking":
      return words(`${a.enable ? "ENABLE" : "DISABLE"} CHANGE_TRACKING`, withOptions(a.options));
    case "set":
      return ["SET ", options(a.options)];
    default:
      throw new NotPrintableError((a as { kind: string }).kind);
  }
};

/** One table statement. */
export const printTableStatement = (s: TableStmt): Doc => {
  switch (s.kind) {
    case "createTable":
      return clauses(
        [`CREATE TABLE ${dotted(s.name)} `, items(s.items)],
        s.on !== undefined && `ON ${storage(s.on)}`,
        s.textImageOn !== undefined && `TEXTIMAGE_ON ${name(s.textImageOn)}`,
        s.filestreamOn !== undefined && `FILESTREAM_ON ${name(s.filestreamOn)}`,
        withOptions(s.options),
      );
    case "alterTable":
      return clauses(`ALTER TABLE ${dotted(s.name)}`, action(s.action));
    case "createIndex":
      return clauses(
        words(
          "CREATE",
          s.unique && "UNIQUE",
          s.clustered?.toUpperCase(),
          s.columnstore && "COLUMNSTORE",
          "INDEX",
          name(s.name),
        ),
        words(`ON ${dotted(s.table)}`, s.columns !== undefined && indexColumns(s.columns)),
        s.orderFirst && ["ORDER ", names(s.order!)],
        s.include !== undefined && ["INCLUDE ", names(s.include)],
        !s.orderFirst && s.order !== undefined && ["ORDER ", names(s.order)],
        s.where !== undefined && ["WHERE ", print(s.where)],
        withOptions(s.options),
        s.on !== undefined && `ON ${storage(s.on)}`,
        s.filestreamOn !== undefined && `FILESTREAM_ON ${name(s.filestreamOn)}`,
      );
    default:
      throw new NotPrintableError((s as { kind: string }).kind);
  }
};
