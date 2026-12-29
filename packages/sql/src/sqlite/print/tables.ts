// The SQLite DDL printer: CREATE TABLE, CREATE INDEX, CREATE VIRTUAL TABLE,
// ALTER TABLE and DROP TABLE / INDEX. Unexported until the dialect ships.
//
// Keywords print upper case and spellings as written (TEMP or TEMPORARY, the
// COLUMN keyword, ASC / DESC, a table constraint's missing comma); names keep
// their quotes, and a name with none prints bare where its position takes the
// word on both engines (names.ts), double-quoted elsewhere. Module arguments
// print as written. A table's elements go one per line when the statement
// doesn't fit the width.

import { type Doc, group, indent, join, line, softline } from "@parser-kit/core/print";
import { parenList } from "../../shared/print/docs";
import { NotPrintableError } from "../../shared/print/errors";
import type { Expr, OrderItem, QualifiedName, TypeName } from "../grammar";
import type { NamePosition } from "../keywords";
import type { Query } from "../select";
import type {
  ColumnConstraint,
  ColumnDef,
  ConflictAction,
  Deferrable,
  Name,
  References,
  TableConstraint,
  TableStmt,
} from "../tables";
import { nameIn } from "./names";

/** What the expression printer lends: an expression, a type and an ORDER BY item as docs. */
export interface ExprDocs {
  expr(e: Expr): Doc;
  typeName(t: TypeName, quoteLast?: boolean): string;
  orderItem(item: OrderItem): Doc;
  /** A query (print/query.ts). */
  query(q: Query): Doc;
}

const name = (n: Name, position: NamePosition = "column"): string => nameIn(n.name, n.quote, position);

/** An object name of one or two parts; the first part in `first` (`head` right after CREATE TABLE and the like). */
const objectName = (q: QualifiedName, first: NamePosition): string => {
  if (q.parts.length === 0 || q.parts.length > 2)
    throw new NotPrintableError(`an object name of ${q.parts.length} parts`);
  return q.parts.map((part, i) => nameIn(part, q.quotes?.[i], i === 0 ? first : "column")).join(".");
};

const conflict = (action: ConflictAction | undefined): string =>
  action === undefined ? "" : ` ON CONFLICT ${action.toUpperCase()}`;

const deferrable = (d: Deferrable): string =>
  `${d.not ? "NOT " : ""}DEFERRABLE${d.initially === undefined ? "" : ` INITIALLY ${d.initially.toUpperCase()}`}`;

const references = (r: References): string =>
  [
    `REFERENCES ${name(r.table)}`,
    r.columns === undefined ? "" : `(${r.columns.map((c) => name(c)).join(", ")})`,
    ...r.args.map((arg) =>
      arg.kind === "match" ? ` MATCH ${name(arg.name)}` : ` ON ${arg.event.toUpperCase()} ${arg.action.toUpperCase()}`,
    ),
  ].join("");

/** A DEFAULT that may go without parentheses: a literal, a sign and a literal, or a one-part word. */
const bareDefault = (e: Expr): boolean => {
  switch (e.kind) {
    case "number":
    case "string":
    case "blob":
    case "null":
    case "currentTime":
      return true;
    case "unary":
      return (
        (e.op === "+" || e.op === "-") && ["number", "string", "blob", "null", "currentTime"].includes(e.operand.kind)
      );
    case "name":
      return e.parts.length === 1;
    default:
      return false;
  }
};

export const buildTablesPrinter = (docs: ExprDocs): ((s: TableStmt) => Doc) => {
  const defaultDoc = (value: Expr, parens: boolean): Doc => {
    if (parens || !bareDefault(value)) return ["DEFAULT (", docs.expr(value), ")"];
    if (value.kind === "name") return `DEFAULT ${nameIn(value.parts[0]!, value.quotes?.[0], "default")}`;
    return ["DEFAULT ", docs.expr(value)];
  };

  const columnConstraint = (c: ColumnConstraint): Doc => {
    switch (c.kind) {
      case "constraintName":
        return `CONSTRAINT ${name(c.name)}`;
      case "default":
        return defaultDoc(c.value, c.parens === true);
      case "null":
        return `NULL${conflict(c.onConflict)}`;
      case "notNull":
        return `NOT NULL${conflict(c.onConflict)}`;
      case "primaryKey":
        return [
          "PRIMARY KEY",
          c.direction === undefined ? "" : ` ${c.direction.toUpperCase()}`,
          conflict(c.onConflict),
          c.autoincrement ? " AUTOINCREMENT" : "",
        ].join("");
      case "unique":
        return `UNIQUE${conflict(c.onConflict)}`;
      case "check":
        return ["CHECK (", docs.expr(c.expr), ")"];
      case "references":
        return references(c.references);
      case "deferrable":
        return deferrable(c.deferrable);
      case "collate":
        return `COLLATE ${name(c.collation, "collation")}`;
      case "generated":
        return [
          c.always ? "GENERATED ALWAYS AS (" : "AS (",
          docs.expr(c.expr),
          ")",
          c.storage === undefined ? "" : ` ${c.storage.toUpperCase()}`,
        ];
      default: {
        const never: never = c;
        throw new NotPrintableError((never as { kind: string }).kind);
      }
    }
  };

  /**
   * SQLite's tokenizer reads a bare WINDOW as the keyword when a name-like
   * token and AS follow it. In a column, that is a name or type word `window`
   * before one more type word and a generated column's bare AS: only a built
   * tree can hold it (the text would have failed), and its word is quoted.
   */
  const windowBeforeAs = (def: ColumnDef): number | null => {
    const generated = def.constraints[0];
    if (generated?.kind !== "generated" || generated.always || def.type === undefined) return null;
    const t = def.type;
    if (t.size !== undefined) return null;
    const words = [
      def.name.quote === undefined ? def.name.name : null,
      ...t.words.map((w, i) => (t.quotes?.[i] == null ? w : null)),
    ];
    const at = words.length - 2;
    return words[at]?.toLowerCase() === "window" ? at : null;
  };

  const columnDef = (def: ColumnDef, first: NamePosition = "column"): Doc => {
    const window = windowBeforeAs(def);
    if (window !== null) {
      if (window === 0) def = { ...def, name: { name: def.name.name, quote: '"' } };
      else {
        const t = def.type!;
        const quotes = t.words.map((_, i) => (i === window - 1 ? ('"' as const) : (t.quotes?.[i] ?? null)));
        def = { ...def, type: { ...t, quotes } };
      }
    }
    // A type ending in a bare GENERATED ALWAYS before a generated column's AS would read as the constraint's.
    const last = def.type?.words.length ?? 0;
    const quoteLast =
      def.type !== undefined &&
      def.type.size === undefined &&
      last >= 2 &&
      /^generated$/i.test(def.type.words[last - 2]!) &&
      /^always$/i.test(def.type.words[last - 1]!) &&
      def.type.quotes?.[last - 2] == null &&
      def.type.quotes?.[last - 1] == null &&
      def.constraints[0]?.kind === "generated" &&
      !def.constraints[0].always;
    return join(" ", [
      name(def.name, first),
      ...(def.type === undefined ? [] : [docs.typeName(def.type, quoteLast)]),
      ...def.constraints.map(columnConstraint),
    ]);
  };

  const tableConstraint = (c: TableConstraint): Doc => {
    switch (c.kind) {
      case "constraintName":
        return `CONSTRAINT ${name(c.name)}`;
      case "primaryKey":
        return [
          "PRIMARY KEY (",
          join(", ", c.columns.map(docs.orderItem)),
          c.autoincrement ? " AUTOINCREMENT" : "",
          ")",
          conflict(c.onConflict),
        ];
      case "unique":
        return ["UNIQUE (", join(", ", c.columns.map(docs.orderItem)), ")", conflict(c.onConflict)];
      case "check":
        return ["CHECK (", docs.expr(c.expr), ")", conflict(c.onConflict)];
      case "foreignKey":
        return [
          `FOREIGN KEY (${c.columns.map((col) => name(col)).join(", ")}) `,
          references(c.references),
          c.deferrable === undefined ? "" : ` ${deferrable(c.deferrable)}`,
        ];
      default: {
        const never: never = c;
        throw new NotPrintableError((never as { kind: string }).kind);
      }
    }
  };

  /** A table's columns and constraints, one per line when they don't fit; a constraint without its comma stays on its line. */
  const elements = (columns: readonly ColumnDef[], constraints: readonly TableConstraint[]): Doc => {
    if (columns.length === 0) throw new NotPrintableError("a table with no columns");
    if (constraints[0]?.noComma) throw new NotPrintableError("a first table constraint without a comma");
    const items: Doc[] = [];
    columns.forEach((c, i) => items.push(i === 0 ? columnDef(c) : [",", line, columnDef(c)]));
    for (const c of constraints) items.push(c.noComma ? [" ", tableConstraint(c)] : [",", line, tableConstraint(c)]);
    return group(["(", indent([softline, items]), softline, ")"]);
  };

  return (s: TableStmt): Doc => {
    switch (s.kind) {
      case "createTable":
        if (s.optionsComma && s.options.length === 0) throw new NotPrintableError("a comma with no table option");
        return group([
          "CREATE ",
          s.temp === undefined ? "" : `${s.temp.toUpperCase()} `,
          "TABLE ",
          s.ifNotExists ? `IF NOT EXISTS ${objectName(s.name, "column")}` : objectName(s.name, "head"),
          " ",
          elements(s.columns, s.constraints),
          s.optionsComma ? "," : "",
          s.options.length === 0 ? "" : ` ${s.options.map((o) => o.toUpperCase()).join(", ")}`,
        ]);
      case "createIndex":
        return group([
          `CREATE ${s.unique ? "UNIQUE " : ""}INDEX `,
          s.ifNotExists ? `IF NOT EXISTS ${objectName(s.name, "column")}` : objectName(s.name, "head"),
          ` ON ${name(s.table)} `,
          parenList(s.columns.map(docs.orderItem)),
          s.where === undefined ? "" : indent([line, "WHERE ", docs.expr(s.where)]),
        ]);
      case "createVirtualTable":
        return [
          "CREATE VIRTUAL TABLE ",
          s.ifNotExists ? `IF NOT EXISTS ${objectName(s.name, "column")}` : objectName(s.name, "head"),
          ` USING ${name(s.module)}`,
          s.args === undefined ? "" : `(${s.args.join(", ")})`,
        ];
      case "alterTable": {
        const head = `ALTER TABLE ${objectName(s.table, "column")} `;
        const a = s.action;
        // Without COLUMN, the name right after ADD / DROP / RENAME / ALTER is the `altered` position.
        const col = (column: true | undefined) => (column ? "COLUMN " : "");
        const target = (n: Name, column: true | undefined) => name(n, column ? "column" : "altered");
        switch (a.kind) {
          case "renameTable":
            return `${head}RENAME TO ${name(a.to)}`;
          case "renameColumn":
            return `${head}RENAME ${col(a.column)}${target(a.from, a.column)} TO ${name(a.to)}`;
          case "addColumn":
            return [head, "ADD ", col(a.column), columnDef(a.def, a.column ? "column" : "altered")];
          case "addCheck":
            return [
              head,
              "ADD ",
              a.name === undefined ? "" : `CONSTRAINT ${name(a.name)} `,
              "CHECK (",
              docs.expr(a.expr),
              ")",
              conflict(a.onConflict),
            ];
          case "dropColumn":
            return `${head}DROP ${col(a.column)}${target(a.name, a.column)}`;
          case "dropConstraint":
            return `${head}DROP CONSTRAINT ${name(a.name)}`;
          case "dropNotNull":
            return `${head}ALTER ${col(a.column)}${target(a.name, a.column)} DROP NOT NULL`;
          case "setNotNull":
            return `${head}ALTER ${col(a.column)}${target(a.name, a.column)} SET NOT NULL${conflict(a.onConflict)}`;
          default: {
            const never: never = a;
            throw new NotPrintableError((never as { kind: string }).kind);
          }
        }
      }
      case "select":
        return docs.query(s.query);
      case "createView":
        if (s.columns !== undefined && s.columns.length === 0) throw new NotPrintableError("a view with no columns");
        return group([
          "CREATE ",
          s.temp === undefined ? "" : `${s.temp.toUpperCase()} `,
          "VIEW ",
          s.ifNotExists ? `IF NOT EXISTS ${objectName(s.name, "column")}` : objectName(s.name, "head"),
          s.columns === undefined ? "" : ` (${s.columns.map((c) => name(c)).join(", ")})`,
          " AS",
          indent([line, docs.query(s.query)]),
        ]);
      case "createTableAs":
        return group([
          "CREATE ",
          s.temp === undefined ? "" : `${s.temp.toUpperCase()} `,
          "TABLE ",
          s.ifNotExists ? `IF NOT EXISTS ${objectName(s.name, "column")}` : objectName(s.name, "head"),
          " AS",
          indent([line, docs.query(s.query)]),
        ]);
      case "dropTrigger":
        return ["DROP TRIGGER ", s.ifExists ? `IF EXISTS ${objectName(s.name, "column")}` : objectName(s.name, "head")];
      case "dropView":
        return ["DROP VIEW ", s.ifExists ? `IF EXISTS ${objectName(s.name, "column")}` : objectName(s.name, "head")];
      case "dropTable":
      case "dropIndex":
        return [
          s.kind === "dropTable" ? "DROP TABLE " : "DROP INDEX ",
          s.ifExists ? `IF EXISTS ${objectName(s.name, "column")}` : objectName(s.name, "head"),
        ];
      default: {
        const never: never = s;
        throw new NotPrintableError((never as { kind: string }).kind);
      }
    }
  };
};
