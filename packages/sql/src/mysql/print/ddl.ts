// The MySQL statement printer's `ddl` family: ALTER TABLE, DROP, TRUNCATE,
// RENAME TABLE, CREATE and ALTER DATABASE, CREATE and ALTER VIEW, and CREATE
// TRIGGER (whose body prints as written, and only for the mode set it was read
// under: elsewhere it throws `NotPrintableError("rawBody")`, until M10). Built
// per mode set; columns, keys, table options and partitioning print through
// the tables family, a view's query through the queries family.
//
// Spellings are printed as the tree keeps them, so a statement and its printed
// form digest alike; keywords are upper case, names always backticked.

import { type Doc, group, indent, join, line } from "@parser-kit/core/print";
import { commaList, parenList } from "../../shared/print/docs";
import { NotPrintableError } from "../../shared/print/errors";
import { type DefineFamily, defineFamily as defineAnyFamily } from "../../shared/print/registry";
import type { RawBody } from "../body";
import type {
  AlterItem,
  AlterModifier,
  ColumnPlace,
  CreateTrigger,
  DatabaseOption,
  PartitionNames,
  TablespaceOption,
} from "../ddl";
import type { Query } from "../select";
import type {
  ColumnDef,
  DefaultValue,
  PartitionDef,
  Partitioning,
  Stmt,
  TableItem,
  TableKey,
  TableOption,
} from "../tables";
import type { User } from "../tokens";
import { printUser } from "./names";

const defineFamily = defineAnyFamily as DefineFamily<Stmt>;

/** What the family needs from the other printers. */
export interface DdlPrintBase {
  str: (value: string) => string;
  name: (name: string) => string;
  query: (q: Query) => Doc;
  column: (c: ColumnDef) => Doc;
  item: (i: TableItem) => Doc;
  key: (k: TableKey) => Doc;
  option: (o: TableOption) => Doc;
  partitionDef: (d: PartitionDef) => Doc;
  partitioning: (p: Partitioning) => Doc;
  defaultValue: (v: DefaultValue) => Doc;
  /** A character set or collation name: bare when plain and no reserved word, else a string. */
  charset: (name: string) => string;
  /** `ENFORCED` or `NOT ENFORCED`; the latter throws where the target mode can't read it. */
  enforcement: (e: "enforced" | "not enforced") => string;
  /** A word an option takes (an engine), bare when plain and no reserved word, else backticked. */
  word: (text: string) => string;
  /** The printer's mode key (`modeKey`): a trigger's body prints only for the mode set it was read under. */
  modes: string;
}

const kw = (word: string) => word.toUpperCase();

export const ddlFamily = (base: DdlPrintBase) => {
  const { name, str } = base;
  const qualified = (parts: readonly string[]) => parts.map(name).join(".");
  const user = (u: User) => printUser(u, str);
  const ifExists = (on: true | undefined) => (on ? "IF EXISTS " : "");
  const names = (list: readonly (readonly string[])[]) => commaList(list.map(qualified));
  const partitionNames = (p: PartitionNames): Doc => (p === "all" ? "ALL" : commaList(p.map(name)));
  const local = (l: string | undefined) => (l === undefined ? "" : ` ${kw(l)}`);
  const place = (p: ColumnPlace | undefined) =>
    p === undefined ? "" : (p as { first?: true }).first ? " FIRST" : ` AFTER ${name((p as { after: string }).after)}`;
  const column = (c: true | undefined) => (c ? "COLUMN " : "");
  const modifier = (m: AlterModifier) => `${kw(m.kind)}=${m.quoted ? name(m.value) : kw(m.value)}`;
  const definitions = (list: readonly PartitionDef[]) => parenList(list.map(base.partitionDef));

  const alterItem = (i: AlterItem): Doc => {
    switch (i.kind) {
      case "algorithm":
      case "lock":
        return modifier(i);
      case "addColumn":
        return group(["ADD ", column(i.column), base.column(i.def), place(i.place)]);
      case "addColumns":
        return group(["ADD ", column(i.column), parenList(i.items.map(base.item))]);
      case "addKey":
        return group(["ADD ", base.key(i.key)]);
      case "changeColumn":
        return group(["CHANGE ", column(i.column), name(i.old), " ", base.column(i.def), place(i.place)]);
      case "modifyColumn":
        return group(["MODIFY ", column(i.column), base.column(i.def), place(i.place)]);
      case "dropColumn":
        return `DROP ${column(i.column)}${name(i.name)}${i.behavior === undefined ? "" : ` ${kw(i.behavior)}`}`;
      case "dropKey":
        return `DROP ${kw(i.what)}${i.name === undefined ? "" : ` ${name(i.name)}`}`;
      case "keys":
        return i.enable ? "ENABLE KEYS" : "DISABLE KEYS";
      case "alterColumn": {
        const head = `ALTER ${column(i.column)}${name(i.name)} `;
        const action = i.action as { set?: DefaultValue; drop?: true; visible?: boolean };
        if (action.drop) return `${head}DROP DEFAULT`;
        if (action.visible !== undefined) return `${head}SET ${action.visible ? "VISIBLE" : "INVISIBLE"}`;
        return [head, "SET DEFAULT ", base.defaultValue(action.set!)];
      }
      case "alterIndex":
        return `ALTER INDEX ${name(i.name)} ${i.visible ? "VISIBLE" : "INVISIBLE"}`;
      case "alterCheck":
        return `ALTER ${kw(i.what)} ${name(i.name)}${base.enforcement(i.enforced ? "enforced" : "not enforced")}`;
      case "rename":
        return `RENAME ${i.keyword === undefined ? "" : `${kw(i.keyword)} `}${qualified(i.name)}`;
      case "renameKey":
        return `RENAME ${kw(i.what)} ${name(i.from)} TO ${name(i.to)}`;
      case "renameColumn":
        return `RENAME COLUMN ${name(i.from)} TO ${name(i.to)}`;
      case "convertCharset":
        return `CONVERT TO CHARACTER SET ${i.charset === null ? "DEFAULT" : base.charset(i.charset)}${
          i.collate === undefined ? "" : ` COLLATE ${base.charset(i.collate)}`
        }`;
      case "force":
        return "FORCE";
      case "orderBy":
        return group([
          "ORDER BY ",
          indent(
            join(
              [",", line],
              i.items.map((o) => `${qualified(o.name)}${o.dir === undefined ? "" : ` ${kw(o.dir)}`}`),
            ),
          ),
        ]);
      case "tableOptions":
        return group(join(line, i.options.map(base.option)));
      case "validation":
        return `${i.with ? "WITH" : "WITHOUT"} VALIDATION`;
      case "tablespace":
        return i.partitions === undefined
          ? `${kw(i.action)} TABLESPACE`
          : [kw(i.action), " PARTITION ", partitionNames(i.partitions), " TABLESPACE"];
      case "addPartition":
        return group([
          "ADD PARTITION",
          local(i.local),
          i.definitions === undefined ? "" : [" ", definitions(i.definitions)],
          i.count === undefined ? "" : ` PARTITIONS ${i.count}`,
        ]);
      case "dropPartition":
        return ["DROP PARTITION ", commaList(i.names.map(name))];
      case "partitionOp":
        return [
          kw(i.op),
          " PARTITION",
          local(i.local),
          " ",
          partitionNames(i.partitions),
          ...(i.options ?? []).map((o) => ` ${kw(o)}`),
        ];
      case "coalescePartition":
        return `COALESCE PARTITION${local(i.local)} ${i.count}`;
      case "reorganizePartition":
        return group([
          "REORGANIZE PARTITION",
          local(i.local),
          i.into === undefined
            ? ""
            : [" ", commaList(i.into.names.map(name)), " INTO ", definitions(i.into.definitions)],
        ]);
      case "exchangePartition":
        return `EXCHANGE PARTITION ${name(i.name)} WITH TABLE ${qualified(i.table)}${
          i.validation === undefined ? "" : i.validation ? " WITH VALIDATION" : " WITHOUT VALIDATION"
        }`;
      case "secondaryLoad":
        return [
          i.unload ? "SECONDARY_UNLOAD" : "SECONDARY_LOAD",
          i.partitions === undefined ? "" : [" PARTITION ", parenList(i.partitions.map(name))],
        ];
      default: {
        const never: never = i;
        throw new Error(`Unknown ALTER TABLE item ${(never as { kind: string }).kind}`);
      }
    }
  };

  const tablespaceOption = (o: TablespaceOption): string =>
    o.kind === "engine"
      ? `${o.storage ? "STORAGE " : ""}ENGINE=${o.string ? str(o.value) : base.word(o.value)}`
      : kw(o.kind);
  const databaseOption = (o: DatabaseOption): string => {
    if (o.kind === "readOnly") return `READ ONLY=${o.value ?? "DEFAULT"}`;
    const head = o.default ? "DEFAULT " : "";
    switch (o.kind) {
      case "charset":
        return `${head}CHARACTER SET ${base.charset(o.value)}`;
      case "collate":
        return `${head}COLLATE ${base.charset(o.value)}`;
      case "encryption":
        return `${head}ENCRYPTION ${str(o.value)}`;
    }
  };
  const databaseOptions = (list: readonly DatabaseOption[]): Doc =>
    list.length === 0 ? "" : indent([line, join(line, list.map(databaseOption))]);

  const view = (s: Extract<Stmt, { kind: "createView" | "alterView" }>): Doc => {
    const head: string[] = [s.kind === "createView" ? (s.orReplace ? "CREATE OR REPLACE" : "CREATE") : "ALTER"];
    if (s.algorithm !== undefined) head.push(`ALGORITHM=${kw(s.algorithm)}`);
    if (s.definer !== undefined) head.push(`DEFINER=${user(s.definer)}`);
    if (s.security !== undefined) head.push(`SQL SECURITY ${kw(s.security)}`);
    head.push(`VIEW ${qualified(s.name)}`);
    return group([
      head.join(" "),
      s.columns === undefined ? "" : [" ", parenList(s.columns.map(name))],
      " AS",
      indent([line, base.query(s.query)]),
      s.check === undefined ? "" : indent([line, `WITH ${s.check === true ? "" : `${kw(s.check)} `}CHECK OPTION`]),
    ]);
  };

  /** A trigger's body as written; for another mode set it could mean something else, so it isn't printed. */
  const rawBody = (b: RawBody): string => {
    if (b.kind !== "rawBody" || b.modes !== base.modes) throw new NotPrintableError("rawBody");
    return b.text;
  };
  const trigger = (s: CreateTrigger): Doc => {
    const head = [`CREATE${s.definer === undefined ? "" : ` DEFINER=${user(s.definer)}`} TRIGGER`];
    if (s.ifNotExists) head.push("IF NOT EXISTS");
    head.push(qualified(s.name), kw(s.timing), kw(s.event), "ON", qualified(s.table));
    const row = ["FOR EACH ROW"];
    if (s.order !== undefined) row.push(kw(s.order.kind), s.order.string ? str(s.order.name) : name(s.order.name));
    return group([head.join(" "), indent([line, row.join(" ")]), indent([line, rawBody(s.body)])]);
  };

  const family = defineFamily(
    "ddl",
    {
      alterTable: (s) => {
        const parts: Doc[] = [`ALTER TABLE ${qualified(s.name)}`];
        if (s.items.length > 0) parts.push(indent([line, join([",", line], s.items.map(alterItem))]));
        if (s.partition !== undefined) {
          parts.push(
            indent([
              line,
              (s.partition as { kind?: string }).kind === "removePartitioning"
                ? "REMOVE PARTITIONING"
                : base.partitioning(s.partition as Partitioning),
            ]),
          );
        }
        return group(parts);
      },
      dropTable: (s) =>
        group([
          `DROP ${s.temporary ? "TEMPORARY " : ""}${s.tables ? "TABLES" : "TABLE"} ${ifExists(s.ifExists)}`,
          names(s.names),
          s.behavior === undefined ? "" : ` ${kw(s.behavior)}`,
        ]),
      dropIndex: (s) =>
        `DROP INDEX ${name(s.name)} ON ${qualified(s.table)}${s.tail.map((m) => ` ${modifier(m)}`).join("")}`,
      dropView: (s) =>
        group([
          `DROP VIEW ${ifExists(s.ifExists)}`,
          names(s.names),
          s.behavior === undefined ? "" : ` ${kw(s.behavior)}`,
        ]),
      dropDatabase: (s) => `DROP DATABASE ${ifExists(s.ifExists)}${name(s.name)}`,
      dropRoutine: (s) => `DROP ${kw(s.object)} ${ifExists(s.ifExists)}${qualified(s.name)}`,
      dropTablespace: (s) =>
        `DROP ${s.undo ? "UNDO " : ""}TABLESPACE ${name(s.name)}${s.options.map((o) => ` ${tablespaceOption(o)}`).join("")}`,
      dropLogfileGroup: (s) =>
        `DROP LOGFILE GROUP ${name(s.name)}${s.options.map((o) => ` ${tablespaceOption(o)}`).join("")}`,
      dropServer: (s) => `DROP SERVER ${ifExists(s.ifExists)}${s.string ? str(s.name) : name(s.name)}`,
      dropSpatialReferenceSystem: (s) => `DROP SPATIAL REFERENCE SYSTEM ${ifExists(s.ifExists)}${s.id}`,
      dropResourceGroup: (s) => `DROP RESOURCE GROUP ${name(s.name)}${s.force ? " FORCE" : ""}`,
      truncate: (s) => `TRUNCATE ${s.table ? "TABLE " : ""}${qualified(s.name)}`,
      renameTable: (s) =>
        group([
          s.tables ? "RENAME TABLES" : "RENAME TABLE",
          indent([
            line,
            join(
              [",", line],
              s.pairs.map((p) => `${qualified(p.from)} TO ${qualified(p.to)}`),
            ),
          ]),
        ]),
      createDatabase: (s) =>
        group([`CREATE DATABASE ${s.ifNotExists ? "IF NOT EXISTS " : ""}${name(s.name)}`, databaseOptions(s.options)]),
      alterDatabase: (s) =>
        group([`ALTER DATABASE${s.name === undefined ? "" : ` ${name(s.name)}`}`, databaseOptions(s.options)]),
      createView: view,
      alterView: view,
      createTrigger: trigger,
    },
    [],
  );
  return { family };
};
