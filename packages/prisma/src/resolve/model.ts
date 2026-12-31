// The resolved model `resolve()` returns: the schema's declarations with their attributes read, and the
// relations between its models, as plain data. It keeps no AST nodes; each entity has a `source` (its path,
// and its span in the text), a relation through its ends. The names are prefixed (`Resolved…`) so that they
// don't clash with the AST's (`Model`, `Field`, `Enum`).
//
// The model is only guaranteed consistent when `resolve()` reports no errors: a relation the engine's
// validations never reached (an earlier error skips them; an ambiguous relation stops them) is kept unless a
// check reported on it, so its `fields` and `references` may not match.

import type { Span } from "@parser-kit/core";

/** Where an entity was declared: its file (null for a single document) and its span. */
export interface ResolvedSource {
  path: string | null;
  span: Span;
}

/** The first `datasource` block. */
export interface ResolvedDatasource {
  name: string;
  /** `provider = "postgresql"`; null when absent or not a string. */
  provider: string | null;
  /** `schemas = ["a", "b"]`; empty when absent. */
  schemas: string[];
  /** `relationMode = "prisma"`, or the deprecated `referentialIntegrity`, which the engine still reads as its alias. */
  relationMode: "foreignKeys" | "prisma" | null;
  source: ResolvedSource;
}

export interface ResolvedGenerator {
  name: string;
  /** `provider = "prisma-client-js"`; null when absent or not a string (`env("…")`). */
  provider: string | null;
  /** `previewFeatures = ["views"]`, as written; empty when absent. */
  previewFeatures: string[];
  source: ResolvedSource;
}

/** A default value as written: literals, an enum value, a list, or a function such as `uuid(7)`. */
export type DefaultValue =
  | { kind: "string"; value: string }
  /** `raw` follows the AST's rule: the literal as written, when `String(value)` doesn't give it back. */
  | { kind: "number"; value: number; raw?: string }
  | { kind: "boolean"; value: boolean }
  | { kind: "enum"; value: string }
  | { kind: "list"; items: DefaultValue[] }
  /** `now()`, `uuid(7)`, `dbgenerated("…")`, `sequence(start: 1)`: the arguments' values, in order. */
  | { kind: "function"; name: string; args: DefaultValue[] };

export interface ResolvedDefault {
  value: DefaultValue;
  /** `@default(…, map: "name")`: the default constraint's name. */
  map: string | null;
}

/** `@db.VarChar(200)`: `{ name: "VarChar", args: ["200"] }`, the arguments as written. */
export interface ResolvedNativeType {
  name: string;
  args: string[];
}

export interface ResolvedField {
  name: string;
  /** `@map("x")`. */
  dbName: string | null;
  kind: "scalar" | "enum" | "relation" | "composite" | "unsupported";
  /** The scalar, enum, model, view or composite type's name; for `Unsupported("x")`, `x`. */
  type: string;
  list: boolean;
  optional: boolean;
  /** `@id` on this field. */
  id: boolean;
  /** `@unique` on this field. */
  unique: boolean;
  updatedAt: boolean;
  /** `@ignore`. */
  ignored: boolean;
  default: ResolvedDefault | null;
  nativeType: ResolvedNativeType | null;
  /** On a relation field: its relation's index in `PrismaModel.relations`; null elsewhere, or when it is left out. */
  relation: number | null;
  /** The engine's documentation (its DMMF `documentation`): see `packages/prisma/AGENTS.md`. */
  documentation: string | null;
  source: ResolvedSource;
}

/** One field of an id or an index: a field name, or a composite path as written (`address.city`). */
export interface ResolvedIndexField {
  path: string;
  sort: "Asc" | "Desc" | null;
  length: number | null;
  /** `ops: JsonbPathOps`, or the text of `ops: raw("…")`. */
  ops: string | null;
}

export interface ResolvedPrimaryKey {
  /** `@@id(…, name: "x")`: the client name. */
  name: string | null;
  /** `map: "x"`: the constraint's name. */
  map: string | null;
  fields: ResolvedIndexField[];
  clustered: boolean | null;
  /** `@id` on a field, rather than `@@id`. */
  definedOnField: boolean;
  source: ResolvedSource;
}

export interface ResolvedIndex {
  /** `@unique` and `@@unique`, `@@index`, `@@fulltext`. */
  kind: "unique" | "normal" | "fulltext";
  fields: ResolvedIndexField[];
  /** `@@unique(…, name: "x")`: the client name (unique indexes only). */
  name: string | null;
  /** `map: "x"`, or `@@index`'s legacy `name:`: the index's database name. */
  map: string | null;
  /** `type: Hash`, as written. */
  type: string | null;
  clustered: boolean | null;
  /** `@unique` on a field, rather than a block attribute. */
  definedOnField: boolean;
  source: ResolvedSource;
}

/** A `model` or a `view`. */
export interface ResolvedModel {
  kind: "model" | "view";
  name: string;
  /** `@@map("x")`. */
  dbName: string | null;
  /** `@@schema("x")`. */
  schema: string | null;
  documentation: string | null;
  /** `@@ignore`. */
  ignored: boolean;
  fields: ResolvedField[];
  primaryKey: ResolvedPrimaryKey | null;
  /** In the engine's order: field `@unique`s in field order, then `@@index`, `@@unique` and `@@fulltext`, each in source order. */
  indexes: ResolvedIndex[];
  source: ResolvedSource;
}

/** A composite `type`. */
export interface ResolvedCompositeType {
  name: string;
  documentation: string | null;
  fields: ResolvedField[];
  source: ResolvedSource;
}

export interface ResolvedEnumValue {
  name: string;
  /** `@map("x")`. */
  dbName: string | null;
  documentation: string | null;
  source: ResolvedSource;
}

export interface ResolvedEnum {
  name: string;
  /** `@@map("x")`. */
  dbName: string | null;
  /** `@@schema("x")`. */
  schema: string | null;
  documentation: string | null;
  values: ResolvedEnumValue[];
  source: ResolvedSource;
}

export type ReferentialAction = "Cascade" | "Restrict" | "NoAction" | "SetNull" | "SetDefault";

/** One relation field: its model, its arity and what its `@relation` wrote. */
export interface ResolvedRelationEnd {
  /** A model's or a view's name. */
  model: string;
  field: string;
  list: boolean;
  optional: boolean;
  /** `fields: [a, b]`, as written; empty when absent. */
  fields: string[];
  /** `references: [id]`, as written; empty when absent. */
  references: string[];
  /** `onDelete:` as written on this end. */
  onDelete: ReferentialAction | null;
  /** `onUpdate:` as written on this end. */
  onUpdate: ReferentialAction | null;
  /** The relation field's. */
  source: ResolvedSource;
}

/**
 * A relation between two models (or a model and a view, or a model and itself): its two relation fields.
 * An explicit many-to-many is two one-to-many relations to the join model, as in Prisma.
 */
export interface ResolvedRelation {
  /** `@relation("x")`, or Prisma's default: the two model names, sorted, joined by `To` (`PostToUser`). */
  name: string;
  kind: "one-to-one" | "one-to-many" | "many-to-many";
  self: boolean;
  /**
   * `ends[0]` is a one-to-one's or one-to-many's referencing side (the one that writes `fields` and
   * `references`), `ends[1]` the other; for a many-to-many, `ends[0]` is the first by model name (then by
   * field name, for a self-relation): its model is the join table's column A.
   */
  ends: [ResolvedRelationEnd, ResolvedRelationEnd];
  /**
   * In effect on the referencing side: written, else Prisma's default. `onUpdate` is Cascade; `onDelete` is
   * SetNull, or Restrict when the relation is required (its field, or any of its `fields`), NoAction where the
   * connector doesn't support Restrict (SQL Server with foreign keys). Null for a many-to-many.
   */
  onDelete: ReferentialAction | null;
  onUpdate: ReferentialAction | null;
  /** `map: "x"` on the referencing side (`ends[0]`): the foreign key's name. */
  map: string | null;
  /**
   * An implicit many-to-many's table: `_` and the name (`_PostToTag`), with column A referencing `ends[0]`'s
   * model's id and B `ends[1]`'s. Null otherwise, and for MongoDB's many-to-many, which writes lists of ids. An
   * implicit many-to-many on MongoDB, which the engine rejects (a connector check `resolve()` leaves out), keeps it.
   */
  joinTable: string | null;
}

/** What `resolve()` makes of a schema. Each list is in source order, apart from `relations`. */
export interface PrismaModel {
  datasource: ResolvedDatasource | null;
  generators: ResolvedGenerator[];
  models: ResolvedModel[];
  views: ResolvedModel[];
  types: ResolvedCompositeType[];
  enums: ResolvedEnum[];
  /** In the engine's order: by relation field, in source order, each relation where it is first inferred. */
  relations: ResolvedRelation[];
}
