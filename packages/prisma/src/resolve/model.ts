// The resolved model `resolve()` returns: the schema's declarations with their attributes read, as
// plain data. It keeps no AST nodes; each entity has a `source` (its path, and its span in the text).
// The names are prefixed (`Resolved…`) so that they don't clash with the AST's (`Model`, `Field`, `Enum`).
//
// Relations (pairing, names, referential actions, the join tables) come with the relations slice: until
// then a field whose type is a model or a view is `kind: "relation"` and carries only its type.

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

/** What `resolve()` makes of a schema. Each list is in source order. */
export interface PrismaModel {
  datasource: ResolvedDatasource | null;
  generators: ResolvedGenerator[];
  models: ResolvedModel[];
  views: ResolvedModel[];
  types: ResolvedCompositeType[];
  enums: ResolvedEnum[];
}
