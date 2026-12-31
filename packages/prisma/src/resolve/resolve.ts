// The semantic pass over one document, in the engine's order (prisma-engines' parser-database, then
// psl-core's validations):
//
// 1. names: top-level names (models, views, enums and types share one namespace; generators and
//    datasources have their own), field and value names, identifiers, reserved names;
// 2. types: each field's type (a scalar, an enum, a composite type, a model or view, Unsupported);
// 3. attributes: each attribute set visited (attributes.ts), defaults checked (defaults.ts);
// 4. validations, only when nothing above reported an error (the engine returns early): unique
//    criteria, database-name clashes, composite types outside MongoDB, unknown default functions…
//
// Preview warnings are made in step 4's place but never stop anything. A bad item is reported and left
// out of the model (or out of what it would have added), and resolution goes on.

import type { Span } from "@parser-kit/core";
import type {
  BlockAttribute,
  Comment,
  CompositeType,
  ConfigBlock,
  Enum,
  EnumValue,
  Expression,
  Field,
  Model,
  PrismaDocument,
  View,
} from "../ast";
import {
  type Attribute,
  AttributeVisitor,
  asConstant,
  asString,
  clusteredArgument,
  display,
  fullName,
  integerOf,
  lengthArgument,
  nonEmptyString,
  sortArgument,
} from "./attributes";
import { type DefaultTarget, defaultValueOf, SCALARS, type Scalar, visitDefault } from "./defaults";
import { bodyDocumentation, topDocumentation } from "./documentation";
import { Reporter, show } from "./errors";
import type {
  PrismaModel,
  ResolvedCompositeType,
  ResolvedDatasource,
  ResolvedEnum,
  ResolvedField,
  ResolvedGenerator,
  ResolvedIndex,
  ResolvedIndexField,
  ResolvedModel,
  ResolvedPrimaryKey,
  ResolvedRelation,
  ResolvedSource,
} from "./model";
import {
  inferRelations,
  NO_ARGUMENTS,
  type RelationArguments,
  RelationChecks,
  type RelationMode,
  relationOf,
  visitRelation,
} from "./relations";
import { RESERVED_NAMES } from "./reserved";

type Top = Model | View | CompositeType | Enum;
type FieldOwner = Model | View | CompositeType;

/** What step 2 made of a field's type. */
export type FieldKind =
  | { kind: "scalar"; scalar: Scalar }
  | { kind: "enum"; target: Enum }
  | { kind: "composite"; target: CompositeType }
  | { kind: "relation"; target: Model | View }
  | { kind: "unsupported" };

export interface FieldState {
  ast: Field;
  owner: FieldOwner;
  type: FieldKind | null;
  resolved: ResolvedField;
  /** A default whose function no rule knows: step 4 reports it unless the connector knows it. */
  unknownFunction: Expression | null;
  /** `@db.X(…)`, for step 4's prefix check. */
  nativeAttribute: Attribute | null;
  /** A relation field's `@relation` (relations.ts); absent elsewhere. */
  relationArgs?: RelationArguments;
}

/** A field index (`@unique`, `@@index` …) as read, with what step 4 needs. */
interface IndexState {
  resolved: ResolvedIndex;
  attribute: Attribute;
  fields: FieldState[];
}

interface ModelState {
  ast: Model | View;
  resolved: ResolvedModel;
  fields: FieldState[];
  primaryKey: {
    resolved: ResolvedPrimaryKey;
    attribute: Attribute;
    fields: FieldState[];
    field: FieldState | null;
  } | null;
  indexes: IndexState[];
  mapAttribute: Attribute | null;
}

const PREVIEW = { views: "views", partialIndexes: "partialIndexes", shardKeys: "shardKeys" } as const;

const isScalar = (name: string): name is Scalar => (SCALARS as readonly string[]).includes(name);

const fieldsOf = (block: { members: readonly { type: string }[] }): Field[] =>
  block.members.filter((m): m is Field => m.type === "field");
const blockAttributesOf = (block: { members: readonly { type: string }[] }): BlockAttribute[] =>
  block.members.filter((m): m is BlockAttribute => m.type === "blockAttribute");
const commentsOf = (block: { members: readonly { type: string }[] }): Comment[] =>
  block.members.filter((m): m is Comment => m.type === "comment");
const valuesOf = (block: Enum): EnumValue[] => block.members.filter((m): m is EnumValue => m.type === "enumValue");

/** A property's value in a config block. */
const property = (block: ConfigBlock, name: string): Expression | null => {
  for (const member of block.members) if (member.type === "property" && member.name.value === name) return member.value;
  return null;
};

const stringsOf = (expression: Expression | null): string[] =>
  expression?.kind === "array"
    ? expression.items.flatMap((item) => (item.kind === "string" ? [item.value] : []))
    : expression?.kind === "string"
      ? [expression.value]
      : [];

/** `Model`, `Field`, `Enum Value`: how messages name what an identifier names. */
const validateIdentifier = (report: Reporter, value: string, span: Span, what: string): void => {
  if (value === "") report.error(`The name of ${what} can't be empty`, span);
  else if (/^\p{N}/u.test(value)) report.error(`The name of ${what} can't start with a digit: ${value}`, span);
  else if (value.includes("-")) report.error(`The name of ${what} can't hold "-": ${value}`, span);
};

/** Required, as the engine's arity has it: neither optional nor a list. */
const isRequired = (field: FieldState): boolean => !field.resolved.optional && !field.resolved.list;

/** A key's client name (`@@id(…, name:)`, `@@unique(…, name:)`) becomes part of Prisma Client's API. */
const checkClientName = (report: Reporter, name: string | null, attribute: Attribute): void => {
  if (name !== null && !/^[_a-zA-Z0-9]*$/.test(name))
    report.error(
      `The name of a ${display(attribute)} can only hold the characters _, a-z, A-Z and 0-9`,
      attribute.span,
    );
};

const KIND_NAMES: Record<Top["type"], string> = { model: "model", view: "view", type: "composite type", enum: "enum" };

/** One file of a schema: a single document has the path null. */
export interface SchemaDocument {
  path: string | null;
  document: PrismaDocument;
}

/** Every span in a tree, mapped to its file's index: what reports and sources take their file from. */
const indexSpans = (files: readonly SchemaDocument[]): ((span: Span) => number) => {
  // Every span of a single document is in its one file: nothing to walk.
  if (files.length <= 1) return () => 0;
  const indexes = new WeakMap<object, number>();
  const walk = (node: unknown, index: number): void => {
    if (node === null || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item, index);
      return;
    }
    for (const key in node) {
      const value = (node as Record<string, unknown>)[key];
      if (key === "span" && value !== null && typeof value === "object") indexes.set(value, index);
      else walk(value, index);
    }
  };
  files.forEach(({ document }, index) => walk(document, index));
  return (span) => indexes.get(span) ?? 0;
};

/**
 * Resolves a schema: one document, or a folder's files, which share one namespace (as the engine
 * merges them). Errors and warnings come in no particular order; `report.files` gives each one's file.
 */
export const resolveFiles = (files: readonly SchemaDocument[]): { model: PrismaModel; report: Reporter } => {
  const fileOf = indexSpans(files);
  const report = new Reporter(fileOf);
  const source = (span: Span): ResolvedSource => ({ path: files[fileOf(span)]?.path ?? null, span });
  const blocks = files.flatMap(({ document }) => document.members.filter((m) => m.type !== "comment"));
  const docs = new Map<object, string | null>();
  for (const { document } of files) for (const [block, text] of topDocumentation(document)) docs.set(block, text);

  // --- The datasource and the generators ---

  const datasources = blocks.filter((b): b is ConfigBlock<"datasource"> => b.type === "datasource");
  const generators = blocks.filter((b): b is ConfigBlock<"generator"> => b.type === "generator");
  // One datasource per file, as the engine counts them (it loads each file's configuration on its own).
  for (const { document } of files) {
    const own = document.members.filter((b) => b.type === "datasource");
    if (own.length > 1)
      for (const block of own) report.error(`A schema has one datasource; this is one of ${own.length}`, block.span);
  }
  const first = datasources[0];
  let datasource: ResolvedDatasource | null = null;
  if (first !== undefined) {
    const provider = property(first, "provider");
    // The engine still reads the deprecated `referentialIntegrity` as `relationMode`'s alias.
    const mode = property(first, "relationMode") ?? property(first, "referentialIntegrity");
    const relationMode =
      mode?.kind === "string" && (mode.value === "foreignKeys" || mode.value === "prisma") ? mode.value : null;
    datasource = {
      name: first.name.value,
      provider: provider?.kind === "string" ? provider.value : null,
      schemas: stringsOf(property(first, "schemas")),
      relationMode,
      source: source(first.span),
    };
  }
  const provider = datasource?.provider ?? null;
  const resolvedGenerators: ResolvedGenerator[] = generators.map((block) => {
    const p = property(block, "provider");
    return {
      name: block.name.value,
      provider: p?.kind === "string" ? p.value : null,
      previewFeatures: stringsOf(property(block, "previewFeatures")),
      source: source(block.span),
    };
  });
  const features = new Set(resolvedGenerators.flatMap((g) => g.previewFeatures.map((f) => f.toLowerCase())));
  const hasFeature = (name: string): boolean => features.has(name.toLowerCase());

  // --- Step 1: names ---

  const tops = new Map<string, Top>();
  const generatorNames = new Map<string, ConfigBlock>();
  const datasourceNames = new Map<string, ConfigBlock>();
  const validateAttributeNames = (attributes: readonly Attribute[]) => {
    for (const attribute of attributes) validateIdentifier(report, fullName(attribute), attribute.span, "an attribute");
  };
  for (const block of blocks) {
    if (isScalar(block.name.value))
      report.error(
        `${block.name.value} is a built-in type and can't name a ${block.type === "datasource" || block.type === "generator" ? block.type : KIND_NAMES[block.type]}`,
        block.name.span,
      );
    if (block.type === "datasource" || block.type === "generator") {
      const names = block.type === "datasource" ? datasourceNames : generatorNames;
      if (names.has(block.name.value))
        report.error(`The ${block.type} ${block.name.value} is declared twice`, block.name.span);
      else names.set(block.name.value, block);
      continue;
    }
    const name = block.name.value;
    if (block.type === "enum") {
      validateIdentifier(report, name, block.name.span, "an enum");
      if (RESERVED_NAMES.has(name)) report.error(`The enum name ${name} is reserved`, block.name.span);
      validateAttributeNames(blockAttributesOf(block));
      const seen = new Set<string>();
      for (const value of valuesOf(block)) {
        validateIdentifier(report, value.name.value, value.name.span, "an enum value");
        validateAttributeNames(value.attributes);
        if (seen.has(value.name.value))
          report.error(`The enum ${name} has the value ${value.name.value} twice`, value.span);
        seen.add(value.name.value);
      }
    } else if (block.type === "type") {
      validateIdentifier(report, name, block.name.span, "a composite type");
      const seen = new Set<string>();
      for (const field of fieldsOf(block)) {
        if (seen.has(field.name.value))
          report.error(`The composite type ${name} has the field ${field.name.value} twice`, field.name.span);
        seen.add(field.name.value);
      }
    } else {
      const kind = block.type === "view" ? "a view" : "a model";
      validateIdentifier(report, name, block.name.span, kind);
      if (RESERVED_NAMES.has(name)) report.error(`The ${block.type} name ${name} is reserved`, block.name.span);
      validateAttributeNames(blockAttributesOf(block));
      const seen = new Set<string>();
      for (const field of fieldsOf(block)) {
        validateIdentifier(report, field.name.value, field.name.span, "a field");
        validateAttributeNames(field.attributes);
        if (seen.has(field.name.value))
          report.error(`The ${block.type} ${name} has the field ${field.name.value} twice`, field.name.span);
        seen.add(field.name.value);
      }
    }
    const existing = tops.get(name);
    if (existing !== undefined)
      report.error(
        `The ${KIND_NAMES[block.type]} ${name} can't be declared: ${KIND_NAMES[existing.type]} ${name} already is`,
        block.name.span,
      );
    else tops.set(name, block);
  }

  // Composite types: block attributes and some field attributes are the engine's parse errors.
  for (const block of blocks) {
    if (block.type !== "type") continue;
    for (const attribute of blockAttributesOf(block)) {
      const why =
        {
          map: "a composite type isn't stored on its own, so it has no database name",
          unique: "a unique constraint belongs in the model that embeds the type",
          index: "an index belongs in the model that embeds the type",
          fulltext: "a fulltext index belongs in the model that embeds the type",
          id: "a composite type has no id",
        }[fullName(attribute)] ?? "a composite type takes no block attributes";
      report.error(`${display(attribute)} can't be used here: ${why}`, attribute.span);
    }
    for (const field of fieldsOf(block))
      for (const attribute of field.attributes)
        if (["relation", "unique", "id"].includes(fullName(attribute)))
          report.error(`A composite type's field can't take ${display(attribute)}`, field.span);
  }

  // --- Step 2: types ---

  const states = new Map<Field, FieldState>();
  const fieldDocs = (block: FieldOwner): Map<Field, string | null> => {
    const fields = fieldsOf(block);
    const texts = bodyDocumentation(
      commentsOf(block),
      fields.map((f) => ({ row: f.span.start.row, documentation: f.documentation, comment: f.comment })),
    );
    return new Map(fields.map((f, i) => [f, texts[i] ?? null]));
  };
  const lowerTops = [...blocks]
    .filter((b): b is Top => b.type !== "datasource" && b.type !== "generator")
    .map((b) => b.name.value);

  for (const block of blocks) {
    if (block.type !== "model" && block.type !== "view" && block.type !== "type") continue;
    const documentation = fieldDocs(block);
    for (const field of fieldsOf(block)) {
      const fieldType = field.fieldType;
      let type: FieldKind | null = null;
      if (fieldType.kind === "unsupported") type = { kind: "unsupported" };
      else if (isScalar(fieldType.name)) type = { kind: "scalar", scalar: fieldType.name };
      else {
        const target = tops.get(fieldType.name);
        if (target?.type === "enum") type = { kind: "enum", target };
        else if (target?.type === "type") type = { kind: "composite", target };
        else if (target !== undefined) {
          if (block.type === "type")
            report.error(
              `${fieldType.name} is a ${target.type}, so this would be a relation field, which a composite type can't have`,
              fieldType.span,
            );
          else type = { kind: "relation", target };
        } else {
          const lower = fieldType.name.toLowerCase();
          const near =
            block.type === "type"
              ? undefined
              : (lowerTops.find((n) => n.toLowerCase() === lower) ?? SCALARS.find((s) => s.toLowerCase() === lower));
          report.error(
            near === undefined
              ? `Unknown type ${fieldType.name}`
              : `Unknown type ${fieldType.name}; did you mean ${near}?`,
            fieldType.span,
          );
        }
      }
      if (fieldType.list === true && fieldType.optional === true)
        report.error("A list can't be optional: write Type[] or Type?", fieldType.span);
      states.set(field, {
        ast: field,
        owner: block,
        type,
        unknownFunction: null,
        nativeAttribute: null,
        resolved: {
          name: field.name.value,
          dbName: null,
          kind: type === null ? "scalar" : type.kind,
          type: fieldType.kind === "unsupported" ? fieldType.value : fieldType.name,
          list: fieldType.list === true,
          optional: fieldType.optional === true && fieldType.list !== true,
          id: false,
          unique: false,
          updatedAt: false,
          ignored: false,
          default: null,
          nativeType: null,
          relation: null,
          documentation: documentation.get(field) ?? null,
          source: source(field.span),
        },
      });
    }
  }
  for (const block of blocks)
    if (block.type === "enum" && valuesOf(block).length === 0)
      report.error(`The enum ${block.name.value} has no values`, block.span);

  // --- Step 3: attributes ---

  const modelStates = new Map<Model | View, ModelState>();
  const enumStates: ResolvedEnum[] = [];
  const typeStates: ResolvedCompositeType[] = [];

  const defaultTarget = (state: FieldState): DefaultTarget => {
    const type = state.type!;
    switch (type.kind) {
      case "scalar":
        return { kind: "scalar", scalar: type.scalar, list: state.resolved.list };
      case "enum":
        return {
          kind: "enum",
          values: new Set(valuesOf(type.target).map((v) => v.name.value)),
          list: state.resolved.list,
        };
      case "composite":
        return { kind: "composite", name: type.target.name.value };
      default:
        return { kind: "unsupported" };
    }
  };

  const visitNative = (visitor: AttributeVisitor, state: FieldState) => {
    const attribute = visitor.scoped();
    if (attribute === null) return;
    state.nativeAttribute = attribute;
    state.resolved.nativeType = {
      name: attribute.name,
      args: (attribute.args ?? []).flatMap((a) => (a.value === null ? [] : [nativeArg(a.value)])),
    };
  };

  const visitDefaultOn = (visitor: AttributeVisitor, state: FieldState, composite: boolean) => {
    const checked = visitDefault(report, visitor, defaultTarget(state), composite);
    visitor.done();
    if (checked === null) return;
    state.resolved.default = { value: defaultValueOf(checked.value, defaultTarget(state)), map: checked.map };
    if (checked.unknownFunction) state.unknownFunction = checked.value;
  };

  // Relation fields first, as the engine visits them.
  const fieldOf = (model: Model | View, name: string): FieldState | undefined => {
    const field = fieldsOf(model).find((f) => f.name.value === name);
    return field === undefined ? undefined : states.get(field);
  };
  /** Relation fields whose `@relation` had an error: their relations are left out of the model. */
  const brokenRelations = new Set<FieldState>();
  for (const block of blocks) {
    if (block.type !== "model" && block.type !== "view") continue;
    for (const field of fieldsOf(block)) {
      const state = states.get(field)!;
      if (state.type?.kind !== "relation") continue;
      state.relationArgs = NO_ARGUMENTS;
      const visitor = new AttributeVisitor(report, field.attributes);
      const before = report.errors.length;
      if (visitor.single("relation")) {
        state.relationArgs = visitRelation(report, visitor, state, state.type.target, fieldOf);
        visitor.done();
      }
      if (report.errors.length > before) brokenRelations.add(state);
      if (visitor.single("id")) {
        report.error(`${field.name.value} is a relation field, so it can't be an id`, visitor.attribute.span);
        visitor.discard();
      }
      if (visitor.single("ignore")) {
        state.resolved.ignored = true;
        visitor.done();
      }
      if (visitor.single("default")) {
        report.error(`${field.name.value} is a relation field, so it can't have a default`, visitor.attribute.span);
        visitor.discard();
      }
      if (visitor.single("map")) {
        report.error(`${field.name.value} is a relation field, so it can't take @map`, visitor.attribute.span);
        visitor.defaultArg("name");
        visitor.discard();
      }
      if (visitor.single("unique")) {
        report.error(
          `${field.name.value} is a relation field, so it can't be unique: make its scalar fields unique`,
          visitor.attribute.span,
        );
        visitor.discard();
      }
      visitor.finish();
    }
  }

  const visitMap = (visitor: AttributeVisitor): string | null => {
    const value = visitor.defaultArg("name");
    return value === null ? null : asString(report, value);
  };

  /** An attribute's field list (`[a, b(sort: Desc)]`), resolved on the model. */
  const indexFields = (
    visitor: AttributeVisitor,
    state: ModelState,
    what: "id" | "unique" | "index" | "fulltext",
  ): { fields: ResolvedIndexField[]; states: FieldState[] } | null => {
    const attribute = visitor.attribute;
    const value = visitor.defaultArg("fields");
    if (value === null) return null;
    const items = value.kind === "array" ? value.items : [value];
    const read: { path: string; sort: "Asc" | "Desc" | null; length: number | null; ops: string | null; span: Span }[] =
      [];
    let ok = true;
    for (const item of items) {
      if (item.kind === "constant")
        read.push({ path: item.value, sort: null, length: null, ops: null, span: item.span });
      else if (item.kind === "function") {
        let sort: "Asc" | "Desc" | null = null;
        let length: number | null = null;
        let ops: string | null = null;
        const arg = (name: string) => item.args.find((a) => a.name?.value === name)?.value ?? null;
        const s = arg("sort");
        if (s !== null) {
          const c = asConstant(report, s);
          if (c === "Asc" || c === "Desc") sort = c;
          else if (c !== null) report.error(`Expected Asc or Desc but found ${c}`, s.span);
        }
        const l = arg("length");
        if (l !== null) {
          const n = integerOf(l);
          if (n === null) report.error(`Expected an integer but found ${show(l)}`, l.span);
          else if (n >= 0) length = n;
        }
        const o = arg("ops");
        if (o !== null) {
          if (o.kind === "constant") ops = o.value;
          else if (o.kind === "function" && o.name === "raw") {
            const text = o.args[0]?.value;
            if (text?.kind === "string") ops = text.value;
            else report.error(`raw() takes one string`, o.span);
          } else report.error(`Expected an operator class but found ${show(o)}`, o.span);
        }
        read.push({ path: item.name, sort, length, ops, span: item.span });
      } else {
        report.error(`Expected a field name but found ${show(item)}`, item.span);
        ok = false;
      }
    }
    if (!ok) return null;

    const unknown: string[] = [];
    const relations: string[] = [];
    const found: FieldState[] = [];
    const fieldNamed = (name: string) => state.fields.find((f) => f.ast.name.value === name);
    const seen = new Set<string>();
    for (const item of read) {
      let root: FieldState | undefined;
      let leaf: FieldState | undefined;
      if (item.path.includes(".")) {
        const parts = item.path.split(".");
        root = fieldNamed(parts[0]!);
        if (what === "id" || root === undefined) {
          unknown.push(what === "id" ? item.path : parts[0]!);
          continue;
        }
        if (root.type === null || root.type.kind === "relation") {
          relations.push(root.ast.name.value);
          continue;
        }
        if (root.type.kind !== "composite") {
          unknown.push(item.path);
          continue;
        }
        let type: CompositeType = root.type.target;
        let bad: string | null = null;
        leaf = root;
        for (let i = 1; i < parts.length; i++) {
          const next = fieldsOf(type).find((f) => f.name.value === parts[i]);
          if (next === undefined) {
            bad = `${parts[i]} in type ${type.name.value}`;
            break;
          }
          leaf = states.get(next);
          const nextType = leaf?.type;
          if (nextType?.kind === "composite") type = nextType.target;
          else if (i < parts.length - 1) {
            bad = item.path;
            break;
          }
        }
        if (bad !== null) {
          unknown.push(bad);
          continue;
        }
      } else {
        root = fieldNamed(item.path);
        if (root === undefined) {
          unknown.push(item.path);
          continue;
        }
        if (root.type === null || root.type.kind === "relation") {
          relations.push(root.ast.name.value);
          continue;
        }
      }
      if (seen.has(item.path)) {
        report.error(`${display(attribute)} names the field ${item.path} twice`, attribute.span);
        return null;
      }
      seen.add(item.path);
      // A composite path counts by its last field, as the engine's unique criteria do.
      found.push(leaf ?? root);
    }
    if (unknown.length > 0)
      report.error(
        what === "id"
          ? `@@id names unknown fields: ${unknown.join(", ")}`
          : `${display(attribute)} names unknown fields: ${unknown.join(", ")}`,
        what === "id" ? value.span : attribute.span,
      );
    if (relations.length > 0)
      report.error(
        `${display(attribute)} names relation fields, which it can't: ${relations.join(", ")}`,
        attribute.span,
      );
    if (unknown.length > 0 || relations.length > 0) return null;
    return {
      fields: read.map(({ path, sort, length, ops }) => ({ path, sort, length, ops })),
      states: found,
    };
  };

  const whereArgument = (visitor: AttributeVisitor) => {
    const where = visitor.optionalArg("where");
    if (where === null) return;
    report.warn(
      hasFeature(PREVIEW.partialIndexes)
        ? `Partial indexes (where:) are a preview feature that resolve() keeps out of its model`
        : `Partial indexes (where:) are a preview feature (${PREVIEW.partialIndexes}) that resolve() keeps out of its model`,
      visitor.attribute.span,
    );
  };

  for (const block of blocks) {
    if (block.type === "model" || block.type === "view") {
      const state: ModelState = {
        ast: block,
        fields: fieldsOf(block).map((f) => states.get(f)!),
        primaryKey: null,
        indexes: [],
        mapAttribute: null,
        resolved: {
          kind: block.type,
          name: block.name.value,
          dbName: null,
          schema: null,
          documentation: docs.get(block) ?? null,
          ignored: false,
          fields: [],
          primaryKey: null,
          indexes: [],
          source: source(block.span),
        },
      };
      modelStates.set(block, state);
      const mappedNames = new Map<string, FieldState>();

      for (const field of state.fields) {
        const type = field.type;
        if (type === null || type.kind === "relation") continue;
        const visitor = new AttributeVisitor(report, field.ast.attributes);
        const name = field.ast.name.value;
        if (visitor.single("map")) {
          const mapped = visitMap(visitor);
          visitor.done();
          if (mapped !== null) {
            field.resolved.dbName = mapped;
            const clash = () =>
              report.error(
                `The ${block.type} ${block.name.value} has two fields named ${mapped} in the database`,
                field.ast.span,
              );
            if (mappedNames.has(mapped)) clash();
            mappedNames.set(mapped, field);
            const other = state.fields.find((f) => f.ast.name.value === mapped);
            if (other !== undefined && other !== field && other.type !== null && other.type.kind !== "relation") {
              if (other.resolved.dbName === null || other.resolved.dbName === mapped) clash();
            }
          }
        }
        if (visitor.single("ignore")) {
          if (type.kind === "unsupported")
            report.error(
              `${name} is Unsupported, so it is ignored already and can't take @ignore`,
              visitor.attribute.span,
            );
          else field.resolved.ignored = true;
          visitor.done();
        }
        if (visitor.single("relation")) {
          report.error(`${name} isn't a relation field, so it can't take @relation`, visitor.attribute.span);
          visitor.done();
        }
        if (visitor.single("id")) {
          if (state.primaryKey !== null) {
            report.error(`The model ${block.name.value} marks more than one field with @id`, block.span);
          } else {
            const map = nonEmptyString(report, visitor, "map");
            const length = lengthArgument(report, visitor);
            const sort = sortArgument(report, visitor);
            const clustered = clusteredArgument(report, visitor);
            field.resolved.id = true;
            state.primaryKey = {
              attribute: visitor.attribute,
              fields: [field],
              field,
              resolved: {
                name: null,
                map,
                fields: [{ path: name, sort, length, ops: null }],
                clustered,
                definedOnField: true,
                source: source(visitor.attribute.span),
              },
            };
          }
          visitor.done();
        }
        if (visitor.single("updatedAt")) {
          if (!(type.kind === "scalar" && type.scalar === "DateTime"))
            report.error(`@updatedAt is for DateTime fields; ${name} isn't one`, visitor.attribute.span);
          if (field.resolved.list) report.error(`@updatedAt can't be on a list`, visitor.attribute.span);
          field.resolved.updatedAt = true;
          visitor.done();
        }
        if (visitor.single("default")) visitDefaultOn(visitor, field, false);
        if (type.kind === "scalar") visitNative(visitor, field);
        if (visitor.single("unique")) {
          const map = nonEmptyString(report, visitor, "map");
          const length = lengthArgument(report, visitor);
          const sort = sortArgument(report, visitor);
          const clustered = clusteredArgument(report, visitor);
          whereArgument(visitor);
          field.resolved.unique = true;
          state.indexes.push({
            attribute: visitor.attribute,
            fields: [field],
            resolved: {
              kind: "unique",
              fields: [{ path: name, sort, length, ops: null }],
              name: null,
              map,
              type: null,
              clustered,
              definedOnField: true,
              source: source(visitor.attribute.span),
            },
          });
          visitor.done();
        }
        if (visitor.single("shardKey")) {
          report.warn(shardKeyWarning(), visitor.attribute.span);
          visitor.discard();
        }
        visitor.finish();
      }

      const visitor = new AttributeVisitor(report, blockAttributesOf(block));
      if (visitor.single("ignore")) {
        for (const field of state.fields)
          if (field.type !== null && field.type.kind !== "relation" && field.resolved.ignored)
            report.error(`${field.ast.name.value} needs no @ignore: its model is ignored`, field.ast.span);
        state.resolved.ignored = true;
        visitor.done();
      }
      if (visitor.single("id")) {
        const attribute = visitor.attribute;
        const read = indexFields(visitor, state, "id");
        if (read !== null) {
          const optional = read.states.filter((f) => !isRequired(f));
          if (optional.length > 0 && !state.resolved.ignored)
            report.error(
              `@@id can only name required fields: ${optional.map((f) => f.ast.name.value).join(", ")} is optional or a list`,
              attribute.span,
            );
          if (state.primaryKey !== null)
            report.error(`The model ${block.name.value} has both @id and @@id`, block.span);
          const map = nonEmptyString(report, visitor, "map");
          const name = nonEmptyString(report, visitor, "name");
          checkClientName(report, name, attribute);
          const clustered = clusteredArgument(report, visitor);
          state.primaryKey = {
            attribute,
            fields: read.states,
            field: null,
            resolved: {
              name,
              map,
              fields: read.fields,
              clustered,
              definedOnField: false,
              source: source(attribute.span),
            },
          };
        }
        visitor.done();
      }
      if (visitor.single("map")) {
        state.mapAttribute = visitor.attribute;
        state.resolved.dbName = visitMap(visitor);
        visitor.done();
      }
      if (visitor.single("schema")) {
        const value = visitor.defaultArg("map");
        state.resolved.schema = value === null ? null : asString(report, value);
        visitor.done();
      }
      while (visitor.repeated("index")) {
        const attribute = visitor.attribute;
        const read = indexFields(visitor, state, "index");
        const name = nonEmptyString(report, visitor, "name");
        let map = nonEmptyString(report, visitor, "map");
        if (name !== null && map !== null) {
          report.error(`@@index takes map, or name (its old spelling), not both`, attribute.span);
          map = null;
        } else map ??= name;
        let type: string | null = null;
        const t = visitor.optionalArg("type");
        if (t !== null) {
          const c = asConstant(report, t);
          if (c !== null && ["BTree", "Hash", "Gist", "Gin", "SpGist", "Brin"].includes(c)) type = c;
          else if (c !== null) report.error(`Unknown index type ${c}`, attribute.span);
        }
        const clustered = clusteredArgument(report, visitor);
        whereArgument(visitor);
        if (read !== null)
          state.indexes.push({
            attribute,
            fields: read.states,
            resolved: {
              kind: "normal",
              fields: read.fields,
              name: null,
              map,
              type,
              clustered,
              definedOnField: false,
              source: source(attribute.span),
            },
          });
        visitor.done();
      }
      while (visitor.repeated("unique")) {
        const attribute = visitor.attribute;
        const read = indexFields(visitor, state, "unique");
        const name = nonEmptyString(report, visitor, "name");
        checkClientName(report, name, attribute);
        const map = nonEmptyString(report, visitor, "map");
        const clustered = clusteredArgument(report, visitor);
        whereArgument(visitor);
        if (read !== null)
          state.indexes.push({
            attribute,
            fields: read.states,
            resolved: {
              kind: "unique",
              fields: read.fields,
              name,
              map,
              type: null,
              clustered,
              definedOnField: false,
              source: source(attribute.span),
            },
          });
        visitor.done();
      }
      while (visitor.repeated("fulltext")) {
        const attribute = visitor.attribute;
        const read = indexFields(visitor, state, "fulltext");
        const map = nonEmptyString(report, visitor, "map");
        if (read !== null)
          state.indexes.push({
            attribute,
            fields: read.states,
            resolved: {
              kind: "fulltext",
              fields: read.fields,
              name: null,
              map,
              type: null,
              clustered: null,
              definedOnField: false,
              source: source(attribute.span),
            },
          });
        visitor.done();
      }
      if (visitor.single("shardKey")) {
        report.warn(shardKeyWarning(), visitor.attribute.span);
        visitor.discard();
      }
      // An optional @id field, unless the model is ignored.
      const pk = state.primaryKey;
      if (pk?.field != null && !isRequired(pk.field) && !state.resolved.ignored)
        report.error(
          `${pk.field.ast.name.value} isn't required (it is optional or a list), so it can't be the id`,
          pk.attribute.span,
        );
      visitor.finish();
    } else if (block.type === "enum") {
      const values = valuesOf(block);
      const texts = bodyDocumentation(
        commentsOf(block),
        values.map((v) => ({ row: v.span.start.row, documentation: v.documentation, comment: v.comment })),
      );
      const resolved: ResolvedEnum = {
        name: block.name.value,
        dbName: null,
        schema: null,
        documentation: docs.get(block) ?? null,
        values: [],
        source: source(block.span),
      };
      values.forEach((value, i) => {
        const visitor = new AttributeVisitor(report, value.attributes);
        let dbName: string | null = null;
        if (visitor.single("map")) {
          dbName = visitMap(visitor);
          visitor.done();
        }
        visitor.finish();
        resolved.values.push({
          name: value.name.value,
          dbName,
          documentation: texts[i] ?? null,
          source: source(value.span),
        });
      });
      const visitor = new AttributeVisitor(report, blockAttributesOf(block));
      if (visitor.single("map")) {
        resolved.dbName = visitMap(visitor);
        visitor.done();
      }
      if (visitor.single("schema")) {
        const value = visitor.defaultArg("map");
        resolved.schema = value === null ? null : asString(report, value);
        visitor.done();
      }
      visitor.finish();
      enumStates.push(resolved);
    } else if (block.type === "type") {
      const fields: ResolvedField[] = [];
      const mappedNames = new Map<string, Field>();
      for (const field of fieldsOf(block)) {
        const state = states.get(field)!;
        fields.push(state.resolved);
        if (state.type === null) continue;
        const visitor = new AttributeVisitor(report, field.attributes);
        if (state.type.kind === "scalar") visitNative(visitor, state);
        if (visitor.single("map")) {
          const mapped = visitMap(visitor);
          visitor.done();
          if (mapped !== null) {
            state.resolved.dbName = mapped;
            const clash = () =>
              report.error(`The composite type ${block.name.value} has two fields named ${mapped}`, field.span);
            if (mappedNames.has(mapped)) clash();
            mappedNames.set(mapped, field);
            const other = fieldsOf(block).find((f) => f.name.value === mapped);
            if (other !== undefined && states.get(other)?.resolved.dbName === null && other !== field) clash();
          }
        }
        if (visitor.single("default")) visitDefaultOn(visitor, state, true);
        visitor.finish();
      }
      typeStates.push({
        name: block.name.value,
        documentation: docs.get(block) ?? null,
        fields,
        source: source(block.span),
      });
    }
  }

  function shardKeyWarning(): string {
    return hasFeature(PREVIEW.shardKeys)
      ? `Shard keys are a preview feature that resolve() keeps out of its model`
      : `Shard keys are a preview feature (${PREVIEW.shardKeys}) that resolve() keeps out of its model`;
  }

  // --- Step 4: validations, only when nothing above failed; preview warnings always ---

  const models = [...modelStates.values()];
  if (datasources[0] !== undefined && property(datasources[0], "extensions") !== null) {
    const extensions = datasources[0].members.find((m) => m.type === "property" && m.name.value === "extensions")!;
    report.warn(
      hasFeature("postgresqlExtensions")
        ? `Database extensions are a preview feature that resolve() keeps out of its model`
        : `Database extensions are a preview feature (postgresqlExtensions) that resolve() keeps out of its model`,
      extensions.span,
    );
  }
  for (const state of models)
    if (state.ast.type === "view" && !hasFeature(PREVIEW.views))
      report.warn(`Views are a preview feature (${PREVIEW.views})`, state.ast.span);

  // Relations: inferred whatever the errors, as the engine always infers them (relations.ts).
  const modelBlocks = blocks.filter((b): b is Model | View => b.type === "model" || b.type === "view");
  const relationFieldsOf = (model: Model | View): FieldState[] =>
    fieldsOf(model)
      .map((f) => states.get(f)!)
      .filter((f) => f.type?.kind === "relation");
  const uniqueIndexesOf = (model: Model | View) =>
    (modelStates.get(model)?.indexes ?? []).filter((i) => i.resolved.kind === "unique").map((i) => i.fields);
  const inferred = inferRelations(modelBlocks.flatMap(relationFieldsOf), relationFieldsOf, uniqueIndexesOf);
  const relationMode: RelationMode = datasource?.relationMode ?? (provider === "mongodb" ? "prisma" : "foreignKeys");
  // The engine walks models, then views.
  const walked = [...models.filter((m) => m.ast.type === "model"), ...models.filter((m) => m.ast.type === "view")];
  const checks = new RelationChecks(
    report,
    {
      ignored: (model) => modelStates.get(model)?.resolved.ignored ?? false,
      primaryKey: (model) => modelStates.get(model)?.primaryKey?.fields ?? null,
      uniqueCriteria: (model) => {
        const state = modelStates.get(model);
        if (state === undefined) return [];
        return [
          ...(state.primaryKey === null ? [] : [state.primaryKey.fields]),
          ...state.indexes.filter((i) => i.resolved.kind === "unique").map((i) => i.fields),
        ];
      },
    },
    provider,
    relationMode,
    walked.flatMap((m) => relationFieldsOf(m.ast)),
  );

  if (!report.hasErrors) validate();

  /** Step 4, in the engine's order (psl-core `validations.rs`); it ends early at an ambiguous relation. */
  function validate(): void {
    const compositeTypes = blocks.filter((b): b is CompositeType => b.type === "type");
    checkCompositeCycles(report, compositeTypes, states);
    for (const type of compositeTypes) {
      if (provider !== "mongodb")
        report.error(
          `Composite types are only supported on MongoDB; the provider is ${provider ?? "not set"}`,
          type.span,
        );
      if (!report.hasErrors) for (const field of fieldsOf(type)) checkNativePrefix(states.get(field)!);
    }

    for (const state of models)
      for (const field of state.fields)
        if (field.unknownFunction?.kind === "function") {
          const name = field.unknownFunction.name;
          if (!(name === "sequence" && provider === "cockroachdb"))
            report.error(`Unknown default function ${name}()`, field.unknownFunction.span);
        }

    // Database names: models first, then views, per schema.
    const byDbName = new Map<string, ModelState>();
    for (const state of walked) {
      const dbName = state.resolved.dbName ?? state.resolved.name;
      const key = `${state.resolved.schema ?? ""}\u0000${dbName}`;
      const existing = byDbName.get(key);
      if (existing === undefined) byDbName.set(key, state);
      else {
        const at = state.mapAttribute ?? existing.mapAttribute;
        const other = state.mapAttribute !== null ? existing.resolved.name : state.resolved.name;
        report.error(`The database name ${dbName} is taken: ${other} has it too`, (at ?? state.ast).span);
      }
    }

    for (const state of walked) {
      const table = state.ast.type === "model";
      // Client names: a key's custom name is unique on its model (tables), and no field's (models and views).
      const keys = [
        ...(state.primaryKey?.resolved.name != null
          ? [{ name: state.primaryKey.resolved.name, attribute: state.primaryKey.attribute, what: "@@id" }]
          : []),
        ...state.indexes.flatMap((i) =>
          i.resolved.kind === "unique" && i.resolved.name !== null
            ? [{ name: i.resolved.name, attribute: i.attribute, what: "@@unique" }]
            : [],
        ),
      ];
      const keyNameClash = (key: (typeof keys)[number]) => {
        if (keys.filter((k) => k.name === key.name).length < 2) return;
        const argument = key.attribute.args?.find((a) => a.name?.value === "name");
        report.error(
          `The name ${key.name} is given to more than one key of ${state.resolved.name}`,
          (argument ?? key.attribute).span,
        );
      };
      const fieldNameClash = (field: FieldState) => {
        for (const what of ["@@unique", "@@id"])
          if (keys.some((k) => k.what === what && k.name === field.ast.name.value))
            report.error(
              `The name ${field.ast.name.value} of a ${what} is already a field's name in ${state.resolved.name}`,
              state.ast.span,
            );
      };

      if (table) {
        if (!state.resolved.ignored) {
          const criteria = [
            ...(state.primaryKey === null ? [] : [state.primaryKey.fields]),
            ...state.indexes.filter((i) => i.resolved.kind === "unique").map((i) => i.fields),
          ];
          const strict = criteria.some(
            (fields) =>
              fields.every((f) => !f.resolved.optional) && fields.every((f) => f.type?.kind !== "unsupported"),
          );
          if (!strict)
            report.error(
              `The model ${state.resolved.name} needs a unique criterion on required fields: @id, @unique, @@id or @@unique`,
              state.ast.span,
            );
        }
        const pk = keys.find((k) => k.what === "@@id");
        if (pk !== undefined) keyNameClash(pk);
        if (
          state.primaryKey !== null &&
          !state.primaryKey.resolved.definedOnField &&
          state.primaryKey.fields.length === 0
        )
          report.error(`@@id needs at least one field`, state.primaryKey.attribute.span);
      }

      for (const field of state.fields) {
        if (field.type === null || field.type.kind === "relation") continue;
        fieldNameClash(field);
        checkNativePrefix(field);
      }

      for (const field of state.fields) {
        if (field.type?.kind !== "relation") continue;
        // An ambiguous relation ends the validations, as the engine returns there.
        if (checks.ambiguity(field)) return;
        fieldNameClash(field);
        checks.fieldChecks(field);
      }

      if (table)
        for (const index of state.indexes) {
          if (!index.resolved.definedOnField && index.fields.length === 0)
            report.error(`${display(index.attribute)} needs at least one field`, index.attribute.span);
          const key = keys.find((k) => k.attribute === index.attribute);
          if (key !== undefined) keyNameClash(key);
        }
    }

    // Enums with the same database name, where the connector has enums.
    if (provider !== null && ["postgresql", "postgres", "cockroachdb", "mysql", "mongodb"].includes(provider)) {
      const seen = new Set<string>();
      const enumBlocks = blocks.filter((b): b is Enum => b.type === "enum");
      enumStates.forEach((e, i) => {
        const key = `${e.schema ?? ""}\u0000${e.dbName ?? e.name}`;
        if (seen.has(key))
          report.error(`The database name ${e.dbName ?? e.name} is taken by another enum`, enumBlocks[i]!.span);
        seen.add(key);
      });
    }

    for (const relation of inferred) checks.relationChecks(relation);
  }

  /** The native type's prefix is the datasource's name. */
  function checkNativePrefix(field: FieldState): void {
    if (datasource !== null && field.nativeAttribute !== null && field.nativeAttribute.namespace !== datasource.name)
      report.error(
        `A native type is written @${datasource.name}.${field.nativeAttribute.name}, after the datasource's name`,
        field.nativeAttribute.span,
      );
  }

  // --- The model ---

  for (const state of models) {
    state.resolved.fields = state.fields.map((f) => f.resolved);
    state.resolved.primaryKey = state.primaryKey?.resolved ?? null;
    // The engine's order: field `@unique`s, then `@@index`, `@@unique` and `@@fulltext`, as visited.
    state.resolved.indexes = state.indexes.map((i) => i.resolved);
  }
  // A relation is kept when it has both ends, its fields' `@relation`s read cleanly, no check reported on
  // it, and neither field is in a relation kept already (the engine can infer one twice).
  const relations: ResolvedRelation[] = [];
  for (const relation of inferred) {
    const { a, b } = relation;
    if (a === null || b === null) continue;
    if ([a, b].some((f) => brokenRelations.has(f) || checks.faulted.has(f) || f.resolved.relation !== null)) continue;
    a.resolved.relation = b.resolved.relation = relations.length;
    relations.push(relationOf({ ...relation, a, b }, provider, relationMode));
  }
  const model: PrismaModel = {
    datasource,
    generators: resolvedGenerators,
    models: models.filter((m) => m.ast.type === "model").map((m) => m.resolved),
    views: models.filter((m) => m.ast.type === "view").map((m) => m.resolved),
    types: typeStates,
    enums: enumStates,
    relations,
  };
  return { model, report };
};

/** A native type argument as written: `200`, `"x"`. */
const nativeArg = (expression: Expression): string =>
  expression.kind === "number" ? (expression.raw ?? String(expression.value)) : show(expression);

/**
 * A composite type that holds itself through required fields, as the engine walks them: each type's
 * required fields, depth first, from the last; an error on the field that closes the cycle. The walk
 * enters each type once per root, so it ends on any schema.
 */
const checkCompositeCycles = (
  report: Reporter,
  types: readonly CompositeType[],
  states: ReadonlyMap<Field, FieldState>,
): void => {
  const required = (type: CompositeType) =>
    fieldsOf(type).filter((f) => {
      const state = states.get(f);
      return state !== undefined && isRequired(state);
    });
  const errors: { type: CompositeType; field: Field }[] = [];
  let visited: CompositeType[] = [];
  const stack: { field: Field; owner: CompositeType; root: boolean }[] = types.flatMap((type) =>
    required(type).map((field) => ({ field, owner: type, root: true })),
  );
  while (stack.length > 0) {
    const { field, owner, root } = stack.pop()!;
    if (root) visited = [];
    const type = states.get(field)?.type;
    if (type?.kind !== "composite") continue;
    if (type.target === owner || visited[0] === type.target) errors.push({ type: type.target, field });
    // Unlike the engine's walk, never enter a type twice from one root: a cycle that doesn't pass
    // through the first type would otherwise be walked forever. It is still reported from its own types' roots.
    else if (!visited.includes(type.target)) {
      visited.push(type.target);
      for (const next of required(type.target)) stack.push({ field: next, owner: type.target, root: false });
    }
  }
  errors.sort((a, b) => types.indexOf(a.type) - types.indexOf(b.type));
  for (const { type, field } of errors)
    report.error(
      `The composite type ${type.name.value} holds itself through a required field: make one optional or a list`,
      field.span,
    );
};
