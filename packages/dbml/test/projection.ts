import { stripSpans } from "@parser-kit/core";
import type { DbmlDocument, RecordField, Value } from "../src/index";
import type { DbmlModel, ModelColumnType, ModelProperty, ModelRecordValue, ModelRef } from "../src/resolve/index";
import { resolve } from "../src/resolve/index";

// --- A common shape for a resolved DBML schema ---
//
// The differential tests parse each document with this package and with
// `@dbml/core`, map both models onto the shape below and compare them. The
// shape follows `@dbml/core`'s model, because that model is what consumers of
// DBML (diagram renderers, SQL exporters) are written against.
//
// `projectDocument` maps `resolve()`'s model onto it, so the tests exercise
// the shipped semantic pass: schema defaults, partial merging, inline refs,
// alias resolution, Deps and Metadata all come from `resolve()`, and this file
// only renames fields and flattens values into `@dbml/core`'s spelling
// (column types to its `type_name` / `args` strings, defaults to its
// `{ type, value }`). The `@dbml/core` side lives in `core-projection.ts`.
//
// What it leaves out, on purpose: anything syntactic that the model doesn't
// keep (spans, quoting, setting order, note forms, enum aliases, Project
// properties other than `database_type`); anything `@dbml/core` derives by
// validation rather than parsing (records values coerced to their column's
// type, the enum member a default names); and DiagramViews, which `@dbml/core`
// keeps outside its normalized model, with visibility rules of its own.

export interface ProjectedDocument {
  /** Front matter as `@dbml/core` keeps it: each key's last value; `null` with no entries. */
  frontMatter: Record<string, string> | null;
  /** The `Project` element's fields; all `null` when there is none, as in `@dbml/core`. */
  project: ProjectedProject;
  tables: ProjectedTable[];
  refs: ProjectedRef[];
  deps: ProjectedDep[];
  enums: ProjectedEnum[];
  tableGroups: ProjectedTableGroup[];
  notes: ProjectedStickyNote[];
  records: ProjectedRecords[];
}

export interface ProjectedProject {
  name: string | null;
  databaseType: string | null;
  note: string | null;
}

/** A custom property (`[owner: 'x']`), keyed by its lowercased name in `settings`. */
export interface ProjectedProperty {
  type: "string" | "number" | "bool" | "color";
  value: string | number | boolean;
}

export interface ProjectedTable {
  schema: string;
  name: string;
  alias: string | null;
  note: string | null;
  headerColor: string | null;
  settings: Record<string, ProjectedProperty>;
  columns: ProjectedColumn[];
  indexes: ProjectedIndex[];
  checks: ProjectedCheck[];
}

export interface ProjectedColumn {
  name: string;
  type: { schema: string | null; name: string; args: string | null };
  pk: boolean;
  unique: boolean;
  /** `true` for `not null`, `false` for `null`, `null` when neither is written. */
  notNull: boolean | null;
  increment: boolean;
  default: ProjectedDefault | null;
  note: string | null;
  checks: string[];
  settings: Record<string, ProjectedProperty>;
}

/** `@dbml/core`'s `dbdefault`: `true`, `false` and `null` are `boolean`-typed strings. */
export interface ProjectedDefault {
  type: "string" | "number" | "boolean" | "expression";
  value: string | number;
}

export interface ProjectedIndex {
  /** `sortOrder` is `desc` or `null`: the model keeps no `asc`, the default. */
  columns: { type: "column" | "expression"; value: string; sortOrder: "desc" | null }[];
  name: string | null;
  type: string | null;
  unique: boolean;
  pk: boolean;
  note: string | null;
}

export interface ProjectedCheck {
  name: string | null;
  expression: string;
}

/** `1` / `*`, prefixed with `0..` when that side is optional. */
export type Cardinality = "1" | "*" | "0..1" | "0..*";

export interface ProjectedEndpoint {
  /** Resolved: `public` when unqualified, the table's when an alias was written. */
  schema: string;
  table: string;
  columns: string[];
  relation: Cardinality;
}

export interface ProjectedRef {
  name: string | null;
  endpoints: [ProjectedEndpoint, ProjectedEndpoint];
  onDelete: string | null;
  onUpdate: string | null;
  color: string | null;
  inactive: boolean;
  note: string | null;
  settings: Record<string, ProjectedProperty>;
}

export interface ProjectedEnum {
  schema: string;
  name: string;
  values: { name: string; note: string | null }[];
}

export interface ProjectedTableGroup {
  schema: string;
  name: string;
  note: string | null;
  color: string | null;
  settings: Record<string, ProjectedProperty>;
  tables: { schema: string; name: string }[];
}

export interface ProjectedStickyNote {
  /** The last part of the name: `@dbml/core` drops a sticky note's schema. */
  name: string;
  content: string;
  color: string | null;
  settings: Record<string, ProjectedProperty>;
}

/** A records block. A block that lists no columns is dropped, as `@dbml/core` drops it. */
export interface ProjectedRecords {
  /** Resolved, as for an endpoint. */
  schema: string;
  table: string;
  columns: string[];
  rows: ProjectedField[][];
}

/** A Dep endpoint: a table, and its columns for a column-level edge. */
export interface ProjectedDepEnd {
  schema: string;
  table: string;
  columns: string[];
}

export interface ProjectedDep {
  name: string | null;
  note: string | null;
  color: string | null;
  settings: Record<string, ProjectedProperty>;
  edges: { upstream: ProjectedDepEnd; downstream: ProjectedDepEnd }[];
}

/**
 * A record field as `@dbml/core`'s model types it against its column
 * (`integer`, `real`, `bool`, `string`, `datetime`, `expression`, …). An enum
 * value's member is `"<enum>"`: core's model keeps no value for it.
 */
export type ProjectedField = { type: string; value: string | number | boolean | null };

export const DEFAULT_SCHEMA = "public";

// --- The model → the common shape ---

/** Custom properties keyed by name. A bare word is a string, except `none`, which `@dbml/core` files as a colour. */
const properties = (list: readonly ModelProperty[]): Record<string, ProjectedProperty> => {
  const result: Record<string, ProjectedProperty> = {};
  for (const { name, value } of list) {
    switch (value.kind) {
      case "string":
        result[name] = { type: "string", value: value.value };
        break;
      case "number":
        result[name] = { type: "number", value: value.value };
        break;
      case "boolean":
        result[name] = { type: "bool", value: value.value };
        break;
      case "color":
        result[name] = { type: "color", value: value.value };
        break;
      case "identifier":
        result[name] = { type: value.value.value === "none" ? "color" : "string", value: value.value.value };
        break;
      case "null":
        // A Dep's bare `null`.
        result[name] = { type: "string", value: "null" };
        break;
      default:
        throw new Error(`unexpected custom property value: ${value.kind}`);
    }
  }
  return result;
};

/**
 * `@dbml/core`'s column type, spelled from the model's: the name with its
 * arguments and array suffixes; an enum alias replaced by the enum (its
 * schema dropped when `public`); a schema kept apart only for a bare type
 * naming an enum. See `projectType` in `projection.ts`.
 */
const coreType = (type: ModelColumnType) => {
  const args = type.args === null ? null : type.args.join(",");
  const arrays = type.arraySizes.map((size) => `[${size ?? ""}]`).join("");
  const viaAlias =
    type.enum !== null && (type.schema === null || type.schema === "public") && type.name !== type.enum.name;
  const name = viaAlias ? type.enum!.name : type.name;
  const schema = viaAlias ? (type.enum!.schema === "public" ? null : type.enum!.schema) : type.schema;
  const bare = args === null && arrays === "";
  const prefix = schema === null || (bare && type.enum !== null) ? "" : `${schema}.`;
  return {
    schema,
    name: `${prefix}${name}${args === null ? "" : `(${args})`}${arrays}`,
    args: arrays === "" ? args : null,
  };
};

/** A typed records value; an enum member's name becomes `"<enum>"`, as `@dbml/core` keeps none. */
/**
 * A typed records value. `@dbml/core` keeps no value for an enum member, nor
 * for a number in a column typed with an enum, where the model has the
 * member's name or the number's text: both become `"<enum>"`.
 */
const field = (fieldAst: RecordField, value: ModelRecordValue, enumColumn: boolean): ProjectedField =>
  (fieldAst.kind === "enumConstant" && value.type !== "expression") || (enumColumn && fieldAst.kind === "number")
    ? { type: value.type, value: "<enum>" }
    : value;

const projectedDefault = (value: Value) => {
  switch (value.kind) {
    case "string":
    case "color":
      return { type: "string" as const, value: value.value };
    case "number":
      return { type: "number" as const, value: value.value };
    case "boolean":
      return { type: "boolean" as const, value: String(value.value) };
    case "null":
      return { type: "boolean" as const, value: "null" };
    case "expression":
      return { type: "expression" as const, value: value.value };
    case "enumConstant":
      return { type: "string" as const, value: value.path[value.path.length - 1]!.value };
    case "identifier":
      return { type: "string" as const, value: value.value.value };
  }
};

/** The model on the common shape. */
export const projectModel = (model: DbmlModel): ProjectedDocument => {
  const tables = model.schemas.flatMap((schema) => schema.tables);
  return {
    frontMatter: model.frontMatter,
    project: {
      name: model.project?.name ?? null,
      databaseType: model.project?.databaseType ?? null,
      note: model.project?.note ?? null,
    },
    tables: tables.map((table) => ({
      schema: table.schema,
      name: table.name,
      alias: table.alias,
      note: table.note,
      headerColor: table.headerColor,
      settings: properties(table.properties),
      columns: table.columns.map((column) => ({
        name: column.name,
        type: coreType(column.type),
        pk: column.pk,
        unique: column.unique,
        notNull: column.notNull,
        increment: column.increment,
        default: column.default === null ? null : projectedDefault(column.default),
        note: column.note,
        checks: column.checks.map((check) => check.expression),
        settings: properties(column.properties),
      })),
      indexes: table.indexes.map((index) => ({
        columns: index.columns.map((column) => ({
          type: column.kind,
          value: column.value,
          sortOrder: column.order === "desc" ? "desc" : null,
        })),
        name: index.name,
        type: index.type,
        unique: index.unique,
        pk: index.pk,
        note: index.note,
      })),
      checks: table.checks.map((check) => ({ name: check.name, expression: check.expression })),
    })),
    refs: model.refs.map(
      (ref: ModelRef): ProjectedRef => ({
        name: ref.name,
        endpoints: ref.endpoints.map((end) => ({ ...end })) as [ProjectedEndpoint, ProjectedEndpoint],
        onDelete: ref.onDelete,
        onUpdate: ref.onUpdate,
        color: ref.color,
        inactive: ref.inactive,
        note: ref.note,
        settings: properties(ref.properties),
      }),
    ),
    enums: model.schemas.flatMap((schema) =>
      schema.enums.map((element) => ({
        schema: element.schema,
        name: element.name,
        values: element.values.map((value) => ({ name: value.name, note: value.note })),
      })),
    ),
    tableGroups: model.tableGroups.map((group) => ({
      schema: "public",
      name: group.name,
      note: group.note,
      color: group.color,
      settings: properties(group.properties),
      tables: group.tables,
    })),
    notes: model.stickyNotes.map((note) => ({
      name: note.name,
      content: note.content,
      color: note.color,
      settings: properties(note.properties),
    })),
    deps: model.deps.map((dep) => ({
      name: dep.name,
      note: dep.note,
      color: dep.color,
      settings: properties(dep.properties),
      edges: dep.edges.map(({ upstream, downstream }) => ({ upstream, downstream })),
    })),
    records: tables.flatMap((table) =>
      table.records && table.records.columns.length > 0
        ? [
            {
              schema: table.schema,
              table: table.name,
              columns: table.records.columns,
              rows: table.records.rows.map((row) =>
                row.fields.map((ast, index) => {
                  const column = table.columns.find((entry) => entry.name === table.records!.columns[index]);
                  const enumColumn = column?.type.enum != null && column.type.schema === null;
                  return field(ast, row.values[index]!, enumColumn);
                }),
              ),
            },
          ]
        : [],
    ),
  };
};

/**
 * `dbml.parse` + `resolve()`, on the common shape. Throws when `resolve()`
 * reports an error: the documents the differential tests project are valid.
 */
export const projectDocument = (doc: DbmlDocument): ProjectedDocument => {
  const { model, errors } = resolve(doc);
  if (errors.length > 0) throw new Error(`resolve() reported: ${errors.map((error) => error.message).join("; ")}`);
  // The model keeps AST values; projected, they have no spans.
  return stripSpans(projectModel(model));
};
