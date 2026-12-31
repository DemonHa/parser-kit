// The resolved model, projected onto the shape of the engine's DMMF `datamodel` (`get_dmmf`), so the
// resolve differential can compare the two. What it leaves out, on both sides (`dmmfOf` drops the same
// from the engine's answer):
//
// - relation fields (the relations slice adds them): DMMF's fields with a `relationName`;
// - `isReadOnly` on every field: DMMF sets it on the scalar fields a relation's `fields` name;
// - DMMF drops on its own what Prisma Client can't use: ignored models (and their indexes), ignored
//   fields and `Unsupported` fields; the projection drops them too.
//
// Numbers are compared by value: DMMF drops a number's text (`1.50` is `1.5`).

import type {
  DefaultValue,
  PrismaModel,
  ResolvedField,
  ResolvedIndexField,
  ResolvedModel,
} from "../../src/resolve/index";

type Json = any;

/** DMMF writes the version `uuid()` and `cuid()` default to. */
const VERSIONED: Record<string, number> = { uuid: 4, cuid: 1 };

const defaultOf = (value: DefaultValue, type: string): Json => {
  switch (value.kind) {
    case "list":
      return value.items.map((item) => defaultOf(item, type));
    case "function": {
      const args = value.args.map((arg) => defaultOf(arg, type));
      const version = VERSIONED[value.name];
      return { name: value.name, args: args.length === 0 && version !== undefined ? [version] : args };
    }
    case "number":
      // DMMF writes a BigInt default as a string.
      return type === "BigInt" ? String(value.value) : value.value;
    default:
      return value.value;
  }
};

const withDoc = (object: Record<string, Json>, documentation: string | null) => {
  if (documentation !== null) object.documentation = documentation;
  return object;
};

const fieldOf = (field: ResolvedField, composite: boolean, singleUniques: ReadonlySet<string>): Json => {
  const out: Record<string, Json> = { name: field.name };
  if (field.dbName !== null) out.dbName = field.dbName;
  Object.assign(out, {
    kind: field.kind === "enum" ? "enum" : field.kind === "composite" ? "object" : "scalar",
    isList: field.list,
    isRequired: !field.optional,
    // DMMF's isUnique: a one-field unique index on it, `@unique` or `@@unique`, unless it is the id.
    isUnique: !field.id && singleUniques.has(field.name),
    isId: field.id,
    hasDefaultValue: field.default !== null,
    type: field.type,
    nativeType: field.nativeType === null ? null : [field.nativeType.name, field.nativeType.args],
  });
  if (field.default !== null) out.default = defaultOf(field.default.value, field.type);
  if (!composite) Object.assign(out, { isGenerated: false, isUpdatedAt: field.updatedAt });
  return withDoc(out, field.documentation);
};

const kept = (field: ResolvedField) => !field.ignored && field.kind !== "unsupported" && field.kind !== "relation";

const indexFieldOf = (field: ResolvedIndexField): Json => {
  const out: Record<string, Json> = { name: field.path };
  if (field.sort !== null) out.sortOrder = field.sort.toLowerCase();
  if (field.length !== null) out.length = field.length;
  if (field.ops !== null) out.operatorClass = field.ops;
  return out;
};

const leaf = (path: string): string => path.slice(path.lastIndexOf(".") + 1);

const singleUniques = (model: ResolvedModel): Set<string> =>
  new Set(model.indexes.filter((i) => i.kind === "unique" && i.fields.length === 1).map((i) => i.fields[0]!.path));

const modelOf = (model: ResolvedModel): Json => {
  const blockUniques = model.indexes.filter((i) => i.kind === "unique" && !i.definedOnField);
  const pk = model.primaryKey;
  return withDoc(
    {
      name: model.name,
      dbName: model.dbName,
      schema: model.schema,
      fields: model.fields.filter(kept).map((f) => fieldOf(f, false, singleUniques(model))),
      primaryKey: pk === null || pk.definedOnField ? null : { name: pk.name, fields: pk.fields.map((f) => f.path) },
      // A composite path is named by its last field here (the index list has the whole path).
      uniqueFields: blockUniques.map((i) => i.fields.map((f) => leaf(f.path))),
      uniqueIndexes: blockUniques.map((i) => ({ name: i.name, fields: i.fields.map((f) => leaf(f.path)) })),
      isGenerated: false,
    },
    model.documentation,
  );
};

const indexesOf = (model: ResolvedModel): Json[] => {
  const out: Json[] = [];
  const pk = model.primaryKey;
  if (pk !== null) {
    const index: Record<string, Json> = { model: model.name, type: "id", isDefinedOnField: pk.definedOnField };
    if (pk.name !== null) index.name = pk.name;
    if (pk.map !== null) index.dbName = pk.map;
    if (pk.clustered !== null) index.clustered = pk.clustered;
    index.fields = pk.fields.map(indexFieldOf);
    out.push(index);
  }
  for (const i of model.indexes) {
    const index: Record<string, Json> = { model: model.name, type: i.kind, isDefinedOnField: i.definedOnField };
    if (i.name !== null) index.name = i.name;
    if (i.map !== null) index.dbName = i.map;
    if (i.type !== null) index.algorithm = i.type;
    if (i.clustered !== null) index.clustered = i.clustered;
    index.fields = i.fields.map(indexFieldOf);
    out.push(index);
  }
  return out;
};

/** The resolved model in DMMF's `datamodel` shape. */
export const project = (model: PrismaModel): Json => {
  // Models, then views.
  const tables = [...model.models, ...model.views].filter((m) => !m.ignored);
  return {
    enums: model.enums.map((e) =>
      withDoc(
        {
          name: e.name,
          values: e.values.map((v) => withDoc({ name: v.name, dbName: v.dbName }, v.documentation)),
          dbName: e.dbName,
        },
        e.documentation,
      ),
    ),
    models: tables.map(modelOf),
    types: model.types.map((t) =>
      withDoc(
        {
          name: t.name,
          dbName: null,
          schema: null,
          fields: t.fields.filter(kept).map((f) => fieldOf(f, true, new Set())),
          primaryKey: null,
          uniqueFields: [],
          uniqueIndexes: [],
        },
        t.documentation,
      ),
    ),
    indexes: tables.flatMap(indexesOf),
  };
};

/** The engine's `datamodel`, with what the projection leaves out dropped. */
export const dmmfOf = (datamodel: Json): Json => {
  const fields = (list: Json[]) =>
    list.filter((f) => !("relationName" in f)).map(({ isReadOnly: _, ...rest }: Json) => rest);
  return {
    enums: datamodel.enums,
    models: datamodel.models.map((m: Json) => ({ ...m, fields: fields(m.fields) })),
    types: datamodel.types.map((t: Json) => ({ ...t, fields: fields(t.fields) })),
    indexes: datamodel.indexes,
  };
};
