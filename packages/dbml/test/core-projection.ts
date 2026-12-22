import type {
  Cardinality,
  ProjectedColumn,
  ProjectedDefault,
  ProjectedDocument,
  ProjectedEndpoint,
  ProjectedField,
  ProjectedIndex,
  ProjectedProperty,
  ProjectedRef,
} from "./projection";

// `@dbml/core`'s normalized model → the common shape in `projection.ts`.
//
// `normalize()` returns flat id maps; this walks them back into a tree. The
// model leaves an unset flag out rather than writing `false`, and its
// published types don't match what 13.1.1 returns in places (a column type's
// `args`, an index's `pk`, a record value's `type`), so the parts read here
// are typed locally from what it actually returns.

type Ids<T> = Record<number, T>;
type Metadata = Record<string, { value: string | number | boolean; type: string }>;

/** The parts of `Database#normalize()` that the projection reads. */
export interface CoreModel {
  database: Ids<{
    name?: string | null;
    databaseType?: string | null;
    note?: string | null;
    frontMatter?: Record<string, string> | null;
  }>;
  schemas: Ids<{ name: string }>;
  tables: Ids<{
    name: string;
    alias?: string | null;
    note?: string | null;
    headerColor?: string | null;
    metadata?: Metadata;
    schemaId: number;
    fieldIds: number[];
    indexIds: number[];
    checkIds: number[];
  }>;
  fields: Ids<{
    name: string;
    type: { schemaName: string | null; type_name: string; args?: string | null };
    pk?: boolean;
    unique?: boolean;
    not_null?: boolean;
    increment?: boolean;
    note?: string | null;
    dbdefault?: { type: ProjectedDefault["type"]; value: string | number };
    checkIds: number[];
    metadata?: Metadata;
  }>;
  indexes: Ids<{
    name?: string;
    type?: string;
    unique?: boolean;
    pk?: boolean;
    note?: string | null;
    columnIds: number[];
  }>;
  indexColumns: Ids<{ type: "column" | "expression"; value: string; sortOrder?: "desc" }>;
  checks: Ids<{ name?: string | null; expression: string; columnId: number | null }>;
  refs: Ids<{
    name?: string | null;
    color?: string;
    onDelete?: string;
    onUpdate?: string;
    inactive?: boolean;
    note?: string | null;
    metadata?: Metadata;
    endpointIds: number[];
  }>;
  endpoints: Ids<{ schemaName?: string | null; tableName: string; fieldNames: string[]; relation: Cardinality }>;
  enums: Ids<{ name: string; schemaId: number; valueIds: number[] }>;
  enumValues: Ids<{ name: string; note?: string | null }>;
  tableGroups: Ids<{
    name: string;
    note?: string | null;
    color?: string | null;
    metadata?: Metadata;
    schemaId: number;
    tableIds: number[];
  }>;
  notes: Ids<{ name: string; content: string; color?: string; metadata?: Metadata }>;
  deps: Ids<{
    name?: string | null;
    note?: string | null;
    color?: string | null;
    metadata?: Metadata;
    edgeIds: number[];
  }>;
  depEdges: Ids<{ upstream: DepEnd; downstream: DepEnd }>;
  records: Ids<{
    schemaName?: string | null;
    tableName: string;
    columns: string[];
    values: { value?: unknown; type: string }[][];
  }>;
}

type DepEnd = { schemaName?: string | null; tableName: string; fieldNames: string[] };

/** Maps `new Parser().parse(source, "dbmlv2").normalize()` onto the common shape. */
export const projectCoreModel = (model: CoreModel): ProjectedDocument => {
  const schemaName = (id: number) => model.schemas[id]!.name;
  const database = Object.values(model.database)[0]!;
  // `@dbml/core` keeps an endpoint's and a records block's table as written:
  // its schema `null` when unqualified, and a records block's alias unresolved.
  // The model resolves both.
  const tables = Object.values(model.tables);
  const resolveName = (schema: string | null | undefined, table: string) => {
    const aliased =
      (schema ?? "public") === "public" ? tables.find((candidate) => candidate.alias === table) : undefined;
    return aliased
      ? { schema: schemaName(aliased.schemaId), table: aliased.name }
      : { schema: schema ?? "public", table };
  };
  const depEnd = (end: DepEnd) => ({ ...resolveName(end.schemaName, end.tableName), columns: [...end.fieldNames] });

  return {
    frontMatter: database.frontMatter ?? null,
    project: { name: database.name ?? null, databaseType: database.databaseType ?? null, note: database.note ?? null },
    tables: Object.values(model.tables).map((table) => ({
      schema: schemaName(table.schemaId),
      name: table.name,
      alias: table.alias ?? null,
      note: table.note ?? null,
      headerColor: table.headerColor ?? null,
      settings: properties(table.metadata),
      columns: table.fieldIds.map((id): ProjectedColumn => {
        const field = model.fields[id]!;
        return {
          name: field.name,
          type: { schema: field.type.schemaName, name: field.type.type_name, args: field.type.args ?? null },
          pk: field.pk ?? false,
          unique: field.unique ?? false,
          notNull: field.not_null ?? null,
          increment: field.increment ?? false,
          default: field.dbdefault ? { type: field.dbdefault.type, value: field.dbdefault.value } : null,
          note: field.note ?? null,
          checks: field.checkIds.map((checkId) => model.checks[checkId]!.expression),
          settings: properties(field.metadata),
        };
      }),
      indexes: table.indexIds.map((id): ProjectedIndex => {
        const index = model.indexes[id]!;
        return {
          columns: index.columnIds.map((columnId) => {
            const column = model.indexColumns[columnId]!;
            return { type: column.type, value: column.value, sortOrder: column.sortOrder ?? null };
          }),
          name: index.name ?? null,
          type: index.type ?? null,
          unique: index.unique ?? false,
          pk: index.pk ?? false,
          note: index.note ?? null,
        };
      }),
      checks: table.checkIds
        .map((id) => model.checks[id]!)
        .filter((check) => check.columnId === null)
        .map((check) => ({ name: check.name ?? null, expression: check.expression })),
    })),
    refs: Object.values(model.refs).map(
      (ref): ProjectedRef => ({
        name: ref.name ?? null,
        endpoints: endpointPair(
          ref.endpointIds.map((id) => {
            const end = model.endpoints[id]!;
            return {
              schema: end.schemaName ?? "public",
              table: end.tableName,
              columns: [...end.fieldNames],
              relation: end.relation,
            };
          }),
        ),
        // The model keeps an action as written (`CASCADE`); the AST lowercases it.
        onDelete: ref.onDelete?.toLowerCase() ?? null,
        onUpdate: ref.onUpdate?.toLowerCase() ?? null,
        color: ref.color ?? null,
        inactive: ref.inactive ?? false,
        note: ref.note ?? null,
        settings: properties(ref.metadata),
      }),
    ),
    enums: Object.values(model.enums).map((element) => ({
      schema: schemaName(element.schemaId),
      name: element.name,
      values: element.valueIds.map((id) => {
        const value = model.enumValues[id]!;
        return { name: value.name, note: value.note ?? null };
      }),
    })),
    tableGroups: Object.values(model.tableGroups).map((group) => ({
      schema: schemaName(group.schemaId),
      name: group.name,
      note: group.note ?? null,
      color: group.color ?? null,
      settings: properties(group.metadata),
      tables: group.tableIds.map((id) => {
        const table = model.tables[id]!;
        return { schema: schemaName(table.schemaId), name: table.name };
      }),
    })),
    notes: Object.values(model.notes).map((note) => ({
      name: note.name,
      content: note.content,
      color: note.color ?? null,
      settings: properties(note.metadata),
    })),
    deps: Object.values(model.deps).map((dep) => ({
      name: dep.name ?? null,
      note: dep.note ?? null,
      color: dep.color ?? null,
      settings: properties(dep.metadata),
      edges: dep.edgeIds.map((id) => {
        const edge = model.depEdges[id]!;
        return { upstream: depEnd(edge.upstream), downstream: depEnd(edge.downstream) };
      }),
    })),
    records: Object.values(model.records).map((records) => ({
      ...resolveName(records.schemaName, records.tableName),
      columns: [...records.columns],
      rows: records.values.map((row) => row.map(field)),
    })),
  };
};

const endpointPair = (endpoints: ProjectedEndpoint[]): ProjectedRef["endpoints"] => {
  const [left, right, ...rest] = endpoints;
  if (!left || !right || rest.length > 0) throw new Error(`a ref with ${endpoints.length} endpoints`);
  return [left, right];
};

const PROPERTY_TYPES: Record<string, ProjectedProperty["type"]> = {
  string: "string",
  number: "number",
  bool: "bool",
  color: "color",
};

const properties = (metadata: Metadata | undefined): Record<string, ProjectedProperty> => {
  const result: Record<string, ProjectedProperty> = {};
  for (const [key, { value, type }] of Object.entries(metadata ?? {})) {
    const known = PROPERTY_TYPES[type];
    if (!known) throw new Error(`unexpected custom property type: ${type}`);
    result[key] = { type: known, value };
  }
  return result;
};

/**
 * A record value as `ProjectedField` describes it. The model types each value
 * by its column (`integer`, `real`, `string`, `datetime`, `bool`,
 * `expression`, …). It keeps no value for an enum member: in a column of that
 * enum's type the value is left out, in any other column it is an empty
 * expression. (So an empty backtick expression, which the corpus doesn't
 * hold, would read as an enum member here.)
 */
const field = ({ value, type }: { value?: unknown; type: string }): ProjectedField => {
  if (value === undefined || (type === "expression" && value === "")) return { enumValue: true };
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "number") return { number: value };
  if (type === "expression") return { expression: String(value) };
  return String(value);
};
