import { Parser } from "@dbml/core";
import { describe, expect, it } from "vitest";
import { dbml, type RecordField, type Value } from "../src/index";
import type { DbmlModel, ModelColumnType, ModelProperty, ModelRef } from "../src/resolve/index";
import { resolve } from "../src/resolve/index";
import { type CoreModel, projectCoreModel } from "./core-projection";
import { CORPUS, PROJECTION_DEFERRED, type Sample, SEMANTIC } from "./corpus";
import type {
  ProjectedDocument,
  ProjectedEndpoint,
  ProjectedField,
  ProjectedProperty,
  ProjectedRef,
} from "./projection";

// --- resolve() against @dbml/core's validator and model ---
//
// `dbml.parse` + `resolve` accepts a document exactly when `@dbml/core`'s
// `Parser.parse` (parser, validator and model) does:
//
//   - every `CORPUS` document is valid for `@dbml/core`, so `resolve()`
//     reports nothing on it, and its model, mapped onto the common shape in
//     `projection.ts`, equals `@dbml/core`'s;
//   - every `SEMANTIC` document parses but is invalid for `@dbml/core`, which
//     reports the code the entry is tagged with; `resolve()` reports an error
//     on it too.
//
// Codes `resolve()` doesn't check yet are listed in `DEFERRED_CODES`; no
// `SEMANTIC` entry may be tagged with one.

const coreParser = new Parser();

/** Codes whose checks come later: the record field count and value types. */
const DEFERRED_CODES = new Set([
  3085, // INVALID_RECORDS_FIELD: a row with the wrong number of fields
]);

/** The codes `@dbml/core` reports for `source`, `[]` when it accepts it; `-1` for a model error, which has none. */
const coreCodes = (source: string): number[] => {
  try {
    coreParser.parse(source, "dbmlv2");
    return [];
  } catch (error) {
    const diags = (error as { diags?: { code?: unknown }[] }).diags;
    if (!diags) throw error;
    return diags.map((diag) => (typeof diag.code === "number" ? diag.code : -1));
  }
};

const resolved = (sample: Pick<Sample, "dbml">) => resolve(dbml.parse(sample.dbml));

// `@dbml/core` 13.1.1 merges table partials with `Array#toReversed`, which
// Node 18 lacks (see `differential.test.ts`).
const coreMergesPartials = typeof (Array.prototype as { toReversed?: unknown }).toReversed === "function";
const injectsPartial = (source: string) =>
  dbml
    .parse(source)
    .elements.some(
      (element) => element.type === "table" && element.items.some((item) => item.type === "partialInjection"),
    );

// --- The model → the common shape ---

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
        // `none`, which `@dbml/core` files as a color.
        result[name] = { type: "color", value: value.value.value };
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

const field = (value: RecordField): ProjectedField => {
  switch (value.kind) {
    case "string":
    case "boolean":
      return value.value;
    case "null":
    case "empty":
      return null;
    case "number":
      return { number: value.value };
    case "expression":
      return { expression: value.value };
    case "enumConstant":
      return { enumValue: true };
  }
};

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

/** The model on the common shape. Ref endpoints are compared as a set (see `canonical`). */
const projectModel = (model: DbmlModel): ProjectedDocument => {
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
    notes: model.stickyNotes.map((note) => ({ name: note.name, content: note.content, color: note.color })),
    records: tables.flatMap((table) =>
      table.records && table.records.columns.length > 0
        ? [
            {
              schema: table.schema,
              table: table.name,
              columns: table.records.columns,
              rows: table.records.rows.map((row) => row.fields.map(field)),
            },
          ]
        : [],
    ),
  };
};

/**
 * Sorts the top-level lists by content, and each ref's endpoints, since the
 * two models order them differently. An endpoint's schema is defaulted:
 * `@dbml/core` keeps it as written, the model resolves it. A records block's
 * table is named the same way.
 */
const canonical = (doc: ProjectedDocument): ProjectedDocument => {
  const sorted = <T>(items: T[]) =>
    items
      .map((item) => [JSON.stringify(item), item] as const)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([, item]) => item);
  const end = (endpoint: ProjectedEndpoint): ProjectedEndpoint => ({
    ...endpoint,
    schema: endpoint.schema ?? "public",
  });
  return {
    ...doc,
    tables: sorted(doc.tables),
    refs: sorted(
      doc.refs.map((ref) => ({ ...ref, endpoints: sorted(ref.endpoints.map(end)) as ProjectedRef["endpoints"] })),
    ),
    enums: sorted(doc.enums),
    tableGroups: sorted(doc.tableGroups),
    notes: sorted(doc.notes),
    records: sorted(doc.records.map((records) => ({ ...records, schema: records.schema ?? "public" }))),
  };
};

const coreProjection = (source: string): ProjectedDocument =>
  projectCoreModel(coreParser.parse(source, "dbmlv2").normalize() as unknown as CoreModel);

/**
 * `@dbml/core` keeps a records block's table as written, alias included; the
 * model resolves it. So an alias in a records target reads as the table here.
 */
const aliasesResolved = (doc: ProjectedDocument, model: DbmlModel): ProjectedDocument => {
  const tables = model.schemas.flatMap((schema) => schema.tables);
  return {
    ...doc,
    records: doc.records.map((records) => {
      const table = tables.find(
        (candidate) => candidate.alias === records.table && (records.schema ?? "public") === "public",
      );
      return table ? { ...records, schema: table.schema, table: table.name } : records;
    }),
  };
};

const named = <T extends { name: string }>(items: readonly T[]) => items.map((item) => [item.name, item] as const);

/**
 * Valid documents beyond the corpus that exercise the model's rules where they
 * are easy to get wrong: primary key indexes across partials, aliases, refs a
 * partial injects. Kept out of `CORPUS` so the parity goldens and benchmarks
 * don't move.
 */
const RESOLVE_CASES: { name: string; dbml: string }[] = [
  {
    name: "a pk column in each of two partials stays a pk column",
    dbml: "TablePartial p {\n  a int [pk]\n}\n\nTablePartial q {\n  b int [pk]\n}\n\nTable t {\n  x int\n  ~p\n  ~q\n}\n",
  },
  {
    name: "a partial's two pk columns make its index, even when the table shadows one",
    dbml: "TablePartial p {\n  a int [pk]\n  b int [pk]\n}\n\nTable t {\n  a int\n  ~p\n}\n",
  },
  {
    name: "a pk column of the table and one of a partial stay pk columns",
    dbml: "TablePartial p {\n  a int [pk]\n}\n\nTable t {\n  x int [pk]\n  ~p\n}\n",
  },
  {
    name: "a partial's primary key index follows its indexes, before the table's",
    dbml: "TablePartial p {\n  a int [pk]\n  b int [pk]\n  indexes {\n    a\n  }\n}\n\nTable t {\n  x int [pk]\n  y int [pk]\n  ~p\n  indexes {\n    x\n  }\n}\n",
  },
  {
    name: "an alias equal to its own name",
    dbml: "Table a as a {\n  id int\n}\n\nTable b {\n  id int [ref: > a.id]\n}\n\nenum e as e {\n  x\n}\n\nTable c {\n  v e\n}\n",
  },
  {
    name: "an alias written with the public schema",
    dbml: "enum e as E {\n  a\n}\n\nTable s.users as U {\n  id int\n}\n\nTable p {\n  uid int [ref: > public.U.id]\n  kind public.E [default: public.E.a]\n  other int\n}\n\nRef: p.other - public.U.id\n\nrecords public.U(id) {\n  1\n}\n",
  },
  {
    name: "a ref a partial injects is dropped when another ref has its endpoints",
    dbml: "Ref: t.a > u.id\n\nTablePartial p {\n  a int [ref: > u.id]\n}\n\nTable u {\n  id int\n}\n\nTable t {\n  ~p\n}\n",
  },
  {
    name: "a partial's enum default is not checked",
    dbml: "enum e {\n  y\n}\n\nTablePartial p {\n  a int [default: e.x]\n  b int [default: f.x]\n}\n\nTable t {\n  ~p\n}\n",
  },
];

const compareModels = (sample: Pick<Sample, "dbml" | "name">, skip: (note?: string) => void) => {
  const { model, errors } = resolved(sample);
  expect(errors.map((error) => error.message)).toEqual([]);
  if (PROJECTION_DEFERRED.has(sample.name)) {
    expect(coreCodes(sample.dbml)).toEqual([]);
    return;
  }
  if (!coreMergesPartials && injectsPartial(sample.dbml)) skip("@dbml/core 13.1.1 needs Node 20+ to merge partials");
  expect(canonical(projectModel(model))).toEqual(canonical(aliasesResolved(coreProjection(sample.dbml), model)));
};

describe("resolve differential: CORPUS resolves with no errors, to @dbml/core's model", () => {
  it.for(named(CORPUS))("%s", ([, sample], { skip }) => compareModels(sample, skip));
});

describe("resolve differential: more documents resolve with no errors, to @dbml/core's model", () => {
  it.for(named(RESOLVE_CASES))("%s", ([, sample], { skip }) => compareModels(sample, skip));
});

describe("resolve differential: SEMANTIC is rejected by @dbml/core and by resolve()", () => {
  it("names every entry uniquely, apart from CORPUS", () => {
    const names = [...CORPUS, ...SEMANTIC].map((sample) => sample.name);
    expect(names.filter((name, index) => names.indexOf(name) !== index)).toEqual([]);
  });

  it("tags no entry with a code resolve() doesn't check yet", () => {
    expect(SEMANTIC.filter((sample) => DEFERRED_CODES.has(sample.code))).toEqual([]);
  });

  it.for(named(SEMANTIC))("%s", ([, sample], { skip }) => {
    // Each entry parses: its error is semantic.
    const { errors } = resolved(sample);
    expect(errors.length).toBeGreaterThan(0);
    if (!coreMergesPartials && injectsPartial(sample.dbml)) skip("@dbml/core 13.1.1 needs Node 20+ to merge partials");
    expect(coreCodes(sample.dbml)).toContain(sample.code);
  });
});
