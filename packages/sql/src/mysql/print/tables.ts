// The MySQL statement printer's `tables` family: CREATE TABLE, CREATE TABLE …
// LIKE and CREATE INDEX. Built per mode set, since its handlers print
// expressions with that mode set's expression printer.
//
// The spellings are the ones `SHOW CREATE TABLE` uses where it has one (`KEY`,
// `UNIQUE KEY`, `DEFAULT CHARSET=`, `ENGINE=`, `GENERATED ALWAYS AS`), so a
// dump and its printed form read alike; keywords are upper case and names
// always backticked, as the expression printer prints them.

import { type Doc, group, indent, join, line } from "@parser-kit/core/print";
import { parenList, parens } from "../../shared/print/docs";
import { NotPrintableError } from "../../shared/print/errors";
import { type DefineFamily, defineFamily as defineAnyFamily } from "../../shared/print/registry";
import type { Expr } from "../grammar";
import { KEYWORDS_ANY, NEVER_NAMES } from "../keywords";
import type { Query } from "../select";
import type {
  ColumnAttribute,
  ColumnDef,
  DataType,
  DefaultValue,
  IndexOption,
  KeyPart,
  Now,
  OptionValue,
  PartitionDef,
  Partitioning,
  PartitionValue,
  References,
  Stmt,
  Subpartitioning,
  TableItem,
  TableKey,
  TableOption,
  ValuesRow,
} from "../tables";
import { PLAIN } from "./names";

const defineFamily = defineAnyFamily as DefineFamily<Stmt>;

/** What the family needs from the mode set's expression printer. */
export interface TablePrintBase {
  /** An expression, at any level. */
  expr: (e: Expr) => Doc;
  /** An expression where MySQL's grammar takes a `bit_expr`: wrapped when it binds looser. */
  bitOperand: (e: Expr) => Doc;
  /** A string literal for the target mode. */
  str: (value: string) => string;
  /** A name, backticked. */
  name: (name: string) => string;
  /** HIGH_NOT_PRECEDENCE: the target can't read `NOT ENFORCED`. */
  highNot: boolean;
  /** A query (CREATE TABLE … AS), printed by the queries family. */
  query: (q: Query) => Doc;
}

const kw = (word: string) => word.toUpperCase();
export const tablesFamily = (base: TablePrintBase) => {
  const { expr, bitOperand, str, name } = base;
  /** `ENFORCED` or `NOT ENFORCED`; the latter has no spelling a HIGH_NOT_PRECEDENCE target reads. */
  const enforcement = (e: "enforced" | "not enforced"): string => {
    if (e === "not enforced" && base.highNot) throw new NotPrintableError("check");
    return ` ${kw(e)}`;
  };
  const qualified = (parts: readonly string[]) => parts.map(name).join(".");
  /** A word an option takes, bare when plain and no reserved word, else backticked. */
  const word = (text: string) => (PLAIN.test(text) && !NEVER_NAMES.has(text.toUpperCase()) ? text : name(text));
  /** MySQL's IDENT_sys: bare when plain and a keyword in neither version, else backticked. */
  const identSys = (text: string) => (PLAIN.test(text) && !KEYWORDS_ANY.has(text.toUpperCase()) ? text : name(text));
  /** A table option's character set or collation, kept a name: bare as `charset` prints it, else backticked. */
  const charsetOption = (text: string) => (charset(text) === text ? text : name(text));
  /** A character set or collation name: bare when plain and no reserved word (BINARY is one), else a string. */
  const charset = (text: string) =>
    PLAIN.test(text) && (!NEVER_NAMES.has(text.toUpperCase()) || text.toUpperCase() === "BINARY") ? text : str(text);

  // --- types ---

  const dataType = (t: DataType): Doc => {
    if (t.kind !== "dataType") throw new NotPrintableError((t as { kind: string }).kind);
    let out = kw(t.name);
    if (t.args !== undefined) out += `(${t.args.join(", ")})`;
    const parts: Doc[] = [out];
    if (t.values !== undefined) parts[0] = [out, parenList(t.values.map(expr))];
    for (const option of t.numberOptions ?? []) parts.push(kw(option));
    const set: string[] = [];
    if (t.charsetShorthand !== undefined) set.push(kw(t.charsetShorthand));
    if (t.charset !== undefined) set.push(`CHARACTER SET ${charset(t.charset)}`);
    if (t.binary) {
      if (t.binaryFirst) set.unshift("BINARY");
      else set.push("BINARY");
    }
    parts.push(...set);
    return join(" ", parts);
  };

  // --- columns ---

  const now = (n: Now): string => `CURRENT_TIMESTAMP${n.parens ? `(${n.fsp ?? ""})` : ""}`;
  const defaultValue = (v: DefaultValue): Doc => {
    if (v.kind === "now") return now(v);
    if (v.kind === "exprDefault") return parens(expr(v.expr));
    return expr(v as Expr);
  };
  const constraintName = (c: string | null | undefined): Doc =>
    c === undefined ? "" : c === null ? "CONSTRAINT " : `CONSTRAINT ${name(c)} `;

  const attribute = (a: ColumnAttribute): Doc => {
    switch (a.kind) {
      case "null":
        return "NULL";
      case "notNull":
        return "NOT NULL";
      case "notSecondary":
        return "NOT SECONDARY";
      case "default":
        return ["DEFAULT ", defaultValue(a.value)];
      case "onUpdate":
        return `ON UPDATE ${now(a.now)}`;
      case "autoIncrement":
        return "AUTO_INCREMENT";
      case "serialDefaultValue":
        return "SERIAL DEFAULT VALUE";
      case "primaryKey":
        return "PRIMARY KEY";
      case "unique":
        return "UNIQUE KEY";
      case "comment":
        return `COMMENT ${str(a.text)}`;
      case "collate":
        return `COLLATE ${charset(a.collation)}`;
      case "columnFormat":
        return `COLUMN_FORMAT ${kw(a.format)}`;
      case "storage":
        return `STORAGE ${kw(a.storage)}`;
      case "srid":
        return `SRID ${a.srid}`;
      case "visible":
        return "VISIBLE";
      case "invisible":
        return "INVISIBLE";
      case "engineAttribute":
        return `ENGINE_ATTRIBUTE=${str(a.value)}`;
      case "secondaryEngineAttribute":
        return `SECONDARY_ENGINE_ATTRIBUTE=${str(a.value)}`;
      case "check":
        return [
          constraintName(a.constraint),
          "CHECK ",
          parens(expr(a.expr)),
          ...(a.enforcement ?? []).map(enforcement),
        ];
      default: {
        const never: never = a;
        throw new Error(`Unknown column attribute ${(never as { kind: string }).kind}`);
      }
    }
  };

  const references = (r: References): Doc =>
    join(" ", [
      `REFERENCES ${qualified(r.table)}`,
      ...(r.columns === null ? [] : [parenList(r.columns.map(name))]),
      ...(r.match === undefined ? [] : [`MATCH ${kw(r.match)}`]),
      ...r.actions.map((a) => `ON ${kw(a.on)} ${kw(a.action)}`),
    ]);

  const column = (c: ColumnDef): Doc => {
    const parts: Doc[] = [name(c.name), dataType(c.dataType)];
    if (c.generated !== undefined) {
      const g = c.generated;
      if (g.collate !== undefined) parts.push(`COLLATE ${charset(g.collate)}`);
      parts.push(["GENERATED ALWAYS AS ", parens(expr(g.expr))]);
      if (g.storage !== undefined) parts.push(kw(g.storage));
    }
    parts.push(...c.attributes.map(attribute));
    if (c.references !== undefined) parts.push(references(c.references));
    return group(join(" ", parts));
  };

  // --- keys ---

  const keyPart = (p: KeyPart): Doc => {
    const dir = p.dir === undefined ? "" : ` ${kw(p.dir)}`;
    if ("expr" in p) return [parens(expr(p.expr)), dir];
    return [name(p.column), p.length === undefined ? "" : `(${p.length})`, dir];
  };
  const keyParts = (parts: readonly KeyPart[]): Doc => parenList(parts.map(keyPart));
  const indexOption = (o: IndexOption): Doc => {
    switch (o.kind) {
      case "using":
        return `USING ${kw(o.type)}`;
      case "keyBlockSize":
        return `KEY_BLOCK_SIZE=${o.value}`;
      case "comment":
        return `COMMENT ${str(o.text)}`;
      case "visible":
        return "VISIBLE";
      case "invisible":
        return "INVISIBLE";
      case "withParser":
        return `WITH PARSER ${name(o.parser)}`;
      case "engineAttribute":
        return `ENGINE_ATTRIBUTE=${str(o.value)}`;
      case "secondaryEngineAttribute":
        return `SECONDARY_ENGINE_ATTRIBUTE=${str(o.value)}`;
      default: {
        const never: never = o;
        throw new Error(`Unknown index option ${(never as { kind: string }).kind}`);
      }
    }
  };
  /** `[name] [USING t] (parts) [options]`. */
  const indexBody = (k: {
    name?: string;
    using?: string;
    parts: readonly KeyPart[];
    options: readonly IndexOption[];
  }) =>
    join(" ", [
      ...(k.name === undefined ? [] : [name(k.name)]),
      ...(k.using === undefined ? [] : [`USING ${kw(k.using)}`]),
      keyParts(k.parts),
      ...k.options.map(indexOption),
    ]);

  const key = (k: TableKey): Doc => {
    switch (k.kind) {
      case "primaryKey":
        return [constraintName(k.constraint), "PRIMARY KEY ", indexBody(k)];
      case "unique":
        return [constraintName(k.constraint), "UNIQUE KEY ", indexBody(k)];
      case "index":
        return ["KEY ", indexBody(k)];
      case "fulltext":
        return ["FULLTEXT KEY ", indexBody(k)];
      case "spatial":
        return ["SPATIAL KEY ", indexBody(k)];
      case "foreignKey":
        return [
          constraintName(k.constraint),
          "FOREIGN KEY ",
          k.name === undefined ? "" : `${name(k.name)} `,
          keyParts(k.parts),
          " ",
          references(k.references),
        ];
      case "check":
        return [
          constraintName(k.constraint),
          "CHECK ",
          parens(expr(k.expr)),
          k.enforced === undefined ? "" : enforcement(k.enforced ? "enforced" : "not enforced"),
        ];
      default: {
        const never: never = k;
        throw new Error(`Unknown table key ${(never as { kind: string }).kind}`);
      }
    }
  };
  const item = (i: TableItem): Doc => (i.kind === "column" ? column(i) : group(key(i)));

  // --- options ---

  const optionValue = (v: OptionValue, upper: boolean): Doc => {
    switch (v.type) {
      case "name":
        return upper ? kw(v.text) : word(v.text);
      case "string":
        return str(v.text);
      case "number":
        return v.text;
      case "default":
        return "DEFAULT";
      case "null":
        return "NULL";
      case "tables":
        return ["(", v.tables.map(qualified).join(", "), ")"];
      case "none":
        return "";
    }
  };
  /** Options whose value is one of a fixed list of words, printed upper case. */
  const WORD_VALUED = new Set(["row_format", "insert_method", "storage"]);
  const option = (o: TableOption): Doc => {
    const upper = WORD_VALUED.has(o.name);
    switch (o.name) {
      case "charset":
        return [
          "DEFAULT CHARSET=",
          o.value.type === "name" ? charsetOption(o.value.text) : optionValue(o.value, false),
        ];
      case "collate":
        return ["COLLATE=", o.value.type === "name" ? charsetOption(o.value.text) : optionValue(o.value, false)];
      case "start transaction":
        return "START TRANSACTION";
      case "tablespace":
        return ["TABLESPACE ", optionValue(o.value, false)];
      case "storage":
        return ["STORAGE ", optionValue(o.value, true)];
      case "autoextend_size":
        return ["AUTOEXTEND_SIZE=", o.value.type === "name" ? identSys(o.value.text) : optionValue(o.value, false)];
      default:
        return [kw(o.name), "=", optionValue(o.value, upper)];
    }
  };
  const options = (list: readonly TableOption[]): Doc => join(line, list.map(option));

  // --- partitioning ---

  const hashOrKey = (p: Omit<Partitioning, "span" | "by"> & { by: string }): Doc => {
    const head = `${p.linear ? "LINEAR " : ""}${kw(p.by)}`;
    if (p.by === "key") {
      return [
        head,
        p.algorithm === undefined ? "" : ` ALGORITHM=${p.algorithm}`,
        " ",
        parenList((p.columns ?? []).map(name)),
      ];
    }
    return [head, " ", parens(bitOperand(p.expr!))];
  };
  const partitionValue = (v: PartitionValue): Doc => (v.kind === "maxvalue" ? "MAXVALUE" : bitOperand(v as Expr));
  const partitionDef = (d: PartitionDef): Doc => {
    const parts: Doc[] = [`PARTITION ${name(d.name)}`];
    if (d.values !== undefined) {
      if ("in" in d.values) {
        const item = (v: PartitionValue | ValuesRow): Doc =>
          v.kind === "valuesRow" ? parenList(v.items.map(partitionValue)) : partitionValue(v);
        parts.push(["VALUES IN ", parenList(d.values.in.map(item))]);
      } else if (d.values.lessThan === "maxvalue") parts.push("VALUES LESS THAN MAXVALUE");
      else parts.push(["VALUES LESS THAN ", parenList(d.values.lessThan.map(partitionValue))]);
    }
    parts.push(...d.options.map(option));
    if (d.subpartitions !== undefined) {
      parts.push(
        parenList(
          d.subpartitions.map((s) =>
            join(" ", [`SUBPARTITION ${s.string ? str(s.name) : name(s.name)}`, ...s.options.map(option)]),
          ),
        ),
      );
    }
    return group(join(" ", parts));
  };
  const partitioning = (p: Partitioning): Doc => {
    const parts: Doc[] = ["PARTITION BY "];
    if (p.by === "range" || p.by === "list") {
      parts.push(
        p.columns !== undefined
          ? [kw(p.by), " COLUMNS", parenList(p.columns.map(name))]
          : [kw(p.by), " ", parens(bitOperand(p.expr!))],
      );
    } else {
      parts.push(hashOrKey(p));
    }
    if (p.partitions !== undefined) parts.push(line, `PARTITIONS ${p.partitions}`);
    if (p.sub !== undefined) {
      const sub: Subpartitioning = p.sub;
      parts.push(line, "SUBPARTITION BY ", hashOrKey(sub));
      if (sub.partitions !== undefined) parts.push(line, `SUBPARTITIONS ${sub.partitions}`);
    }
    if (p.definitions !== undefined) parts.push(line, parenList(p.definitions.map(partitionDef)));
    return group(parts);
  };

  // --- statements ---

  const createHead = (s: { temporary: boolean; ifNotExists: boolean; name: readonly string[] }) =>
    `CREATE ${s.temporary ? "TEMPORARY " : ""}TABLE ${s.ifNotExists ? "IF NOT EXISTS " : ""}${qualified(s.name)}`;

  const family = defineFamily(
    "tables",
    {
      createTable: (s) => {
        const parts: Doc[] = [createHead(s)];
        if (s.items !== null) parts.push(" ", parenList(s.items.map(item)));
        // Options follow `)` on its line, as SHOW CREATE TABLE prints them, breaking among themselves.
        if (s.options.length > 0) parts.push(" ", group(indent(options(s.options))));
        if (s.partition !== undefined) parts.push(indent([line, partitioning(s.partition)]));
        if (s.select !== undefined) {
          const { mode, as } = s.select;
          parts.push(
            indent([line, mode === undefined ? "" : `${kw(mode)} `, as ? "AS " : "", base.query(s.select.query)]),
          );
        }
        return group(parts);
      },
      createTableLike: (s) => `${createHead(s)} LIKE ${qualified(s.like)}`,
      createIndex: (s) =>
        group([
          "CREATE ",
          s.type === null ? "" : `${kw(s.type)} `,
          `INDEX ${name(s.name)}`,
          s.using === undefined ? "" : ` USING ${kw(s.using)}`,
          ` ON ${qualified(s.table)} `,
          keyParts(s.parts),
          ...s.options.map((o) => [" ", indexOption(o)]),
          ...s.tail.map((t) => ` ${kw(t.kind)}=${t.quoted ? name(t.value) : kw(t.value)}`),
        ]),
    },
    [],
  );
  return {
    family,
    dataType,
    charset,
    charsetOption,
    column,
    item,
    key,
    option,
    options,
    partitionDef,
    partitioning,
    defaultValue,
    enforcement,
    identSys,
    word,
  };
};
