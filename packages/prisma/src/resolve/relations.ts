// Relations, as the engine reads them (prisma-engines at d1b3f377):
//
// - `visitRelation`: `@relation`'s arguments (parser-database `attributes.rs` `visit_relation`), in step 3;
// - `inferRelations`: each relation field paired with its opposite, and the relation's kind (parser-database
//   `relations.rs` `infer_relations`), which the engine always runs;
// - `RelationChecks`: psl-core's relation validations, in step 4 (`validations.rs`, `relation_fields.rs`,
//   `relations.rs` and `relations/`): `ambiguity` and `fieldChecks` per relation field, inside the model loop,
//   and `relationChecks` per relation, after it;
// - the defaults of the referential actions (psl-core `walker_ext_traits.rs`, each connector's actions).
//
// The checks that depend on the connector's capabilities (the actions it allows, named foreign keys, the
// order of a compound reference, cascade cycles and paths, which many-to-many it has, MongoDB's native
// types) are left out, as P5 leaves out the others.

import type { Span } from "@parser-kit/core";
import type { Expression, Model, View } from "../ast";
import { type Attribute, type AttributeVisitor, asConstant, asList, asString, display } from "./attributes";
import type { Reporter } from "./errors";
import type { ReferentialAction, ResolvedRelation, ResolvedRelationEnd } from "./model";
import type { FieldState } from "./resolve";

const ACTIONS: readonly ReferentialAction[] = ["Cascade", "Restrict", "NoAction", "SetNull", "SetDefault"];

/** What a relation field's `@relation` says. */
export interface RelationArguments {
  attribute: Attribute | null;
  /** The explicit name. */
  name: string | null;
  /** `fields`, resolved to scalar fields of the field's model; [] when they don't resolve; null when absent. */
  fields: FieldState[] | null;
  references: FieldState[] | null;
  onDelete: { action: ReferentialAction; span: Span } | null;
  onUpdate: { action: ReferentialAction; span: Span } | null;
  map: string | null;
}

export const NO_ARGUMENTS: RelationArguments = {
  attribute: null,
  name: null,
  fields: null,
  references: null,
  onDelete: null,
  onUpdate: null,
  map: null,
};

/** Strings in the engine's order: Rust compares UTF-8 bytes, which is code point order. */
export const compareNames = (a: string, b: string): number => {
  const x = [...a];
  const y = [...b];
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const d = x[i]!.codePointAt(0)! - y[i]!.codePointAt(0)!;
    if (d !== 0) return d;
  }
  return x.length - y.length;
};

/** Prisma's default relation name: the two model names, sorted, joined by `To`. */
export const generatedName = (a: string, b: string): string => (compareNames(a, b) < 0 ? `${a}To${b}` : `${b}To${a}`);

/**
 * `@relation(name, fields, references, onDelete, onUpdate, map)` on a relation field, its visitor started on
 * it. `fieldOf` finds a field of a model by name.
 */
export const visitRelation = (
  report: Reporter,
  visitor: AttributeVisitor,
  field: FieldState,
  target: Model | View,
  fieldOf: (model: Model | View, name: string) => FieldState | undefined,
): RelationArguments => {
  const attribute = visitor.attribute;
  const model = field.owner as Model | View;

  const resolveFields = (value: Expression, on: Model | View, what: "fields" | "references"): FieldState[] => {
    const names = asList(report, value, asConstant);
    if (names === null) return [];
    const found: FieldState[] = [];
    const unknown: string[] = [];
    const relations: string[] = [];
    for (const name of names) {
      const state = name.includes(".") ? undefined : fieldOf(on, name);
      if (state === undefined) unknown.push(name);
      else if (state.type === null || state.type.kind === "relation") relations.push(name);
      else if (found.includes(state)) {
        report.error(`${display(attribute)} names the field ${name} twice in ${what}`, attribute.span);
        return [];
      } else found.push(state);
    }
    // The engine puts `fields`' errors on its value, `references`' on the attribute.
    const span = what === "fields" ? value.span : attribute.span;
    if (unknown.length > 0)
      report.error(
        `The ${what} of ${display(attribute)} name unknown fields of ${on.name.value}: ${unknown.join(", ")}`,
        span,
      );
    if (relations.length > 0)
      report.error(
        `The ${what} of ${display(attribute)} can only name scalar fields; these are relation fields: ${relations.join(", ")}`,
        span,
      );
    return unknown.length > 0 || relations.length > 0 ? [] : found;
  };

  const out: RelationArguments = { ...NO_ARGUMENTS, attribute };
  const fields = visitor.optionalArg("fields");
  if (fields !== null) out.fields = resolveFields(fields, model, "fields");
  const references = visitor.optionalArg("references");
  if (references !== null) out.references = resolveFields(references, target, "references");

  const name = visitor.defaultArg("name", true);
  const nameValue = name === null ? null : asString(report, name);
  if (nameValue === "") report.error(`A relation's name can't be empty`, attribute.span);
  else out.name = nameValue;

  const action = (expression: Expression | null) => {
    if (expression === null) return null;
    const value = asConstant(report, expression);
    if (value === null) return null;
    if ((ACTIONS as readonly string[]).includes(value))
      return { action: value as ReferentialAction, span: expression.span };
    report.error(`Unknown referential action ${value}: expected one of ${ACTIONS.join(", ")}`, expression.span);
    return null;
  };
  out.onDelete = action(visitor.optionalArg("onDelete"));
  out.onUpdate = action(visitor.optionalArg("onUpdate"));

  const map = visitor.optionalArg("map");
  const mapValue = map === null ? null : asString(report, map);
  if (mapValue === "") report.error(`The map argument of ${display(attribute)} can't be empty`, attribute.span);
  else out.map = mapValue;
  return out;
};

// --- Inference ---

/** A relation as the engine infers it: `a` is model A's field (the forward one), `b` model B's. */
export interface Inferred {
  kind: "one-to-one" | "one-to-many" | "implicit" | "embedded";
  a: FieldState | null;
  b: FieldState | null;
  modelA: Model | View;
  modelB: Model | View;
  /** The explicit name of the field it was inferred from. */
  name: string | null;
}

const targetOf = (field: FieldState): Model | View => {
  if (field.type?.kind !== "relation") throw new Error("not a relation field");
  return field.type.target;
};
const argsOf = (field: FieldState): RelationArguments => field.relationArgs ?? NO_ARGUMENTS;
const arity = (field: FieldState): "list" | "optional" | "required" =>
  field.resolved.list ? "list" : field.resolved.optional ? "optional" : "required";
const pairAfter = (a: FieldState, b: FieldState): boolean => {
  const byModel = compareNames((a.owner as Model).name.value, (b.owner as Model).name.value);
  return byModel !== 0 ? byModel > 0 : compareNames(a.ast.name.value, b.ast.name.value) > 0;
};

/**
 * Every relation, in the order of the relation fields (`fields`, in source order); `relationFieldsOf` gives a
 * model's relation fields, `uniqueIndexesOf` the fields of a model's `@unique` and `@@unique` indexes.
 */
export const inferRelations = (
  fields: readonly FieldState[],
  relationFieldsOf: (model: Model | View) => readonly FieldState[],
  uniqueIndexesOf: (model: Model | View) => readonly (readonly FieldState[])[],
): Inferred[] => {
  const out: Inferred[] = [];
  for (const field of fields) {
    const model = field.owner as Model | View;
    const target = targetOf(field);
    const self = model === target;
    const own = argsOf(field);
    const opposite = relationFieldsOf(target).find(
      (o) => targetOf(o) === model && (!self || o !== field) && argsOf(o).name === own.name,
    );
    const at = (kind: Inferred["kind"], a: FieldState | null, b: FieldState | null, back = false) =>
      out.push({ kind, a, b, modelA: back ? target : model, modelB: back ? model : target, name: own.name });
    const mine = arity(field);
    if (opposite !== undefined) {
      const theirs = arity(opposite);
      if (mine === "list" && theirs === "list") {
        const byModel = compareNames(model.name.value, target.name.value);
        if (byModel > 0) continue;
        if (self && compareNames(field.ast.name.value, opposite.ast.name.value) > 0) continue;
        at(own.fields !== null || argsOf(opposite).fields !== null ? "embedded" : "implicit", field, opposite);
      } else if (mine === "required" && theirs === "optional") at("one-to-one", field, opposite);
      else if (mine === "required" && theirs === "required") {
        if (pairAfter(field, opposite)) continue;
        at("one-to-one", field, opposite);
      } else if (mine === "optional" && theirs === "required") continue;
      else if (mine === "optional" && theirs === "optional") {
        if (own.fields !== null) at("one-to-one", field, opposite);
        else if (argsOf(opposite).fields === null) {
          if (pairAfter(field, opposite)) continue;
          at("one-to-one", field, opposite);
        }
      } else if (mine === "list") continue;
      else at("one-to-many", field, opposite);
    } else if (mine === "list") at("one-to-many", null, field, true);
    else {
      const written = own.fields;
      const unique =
        written !== null &&
        uniqueIndexesOf(model).some(
          (index) => index.length === written.length && index.every((f, i) => f === written[i]),
        );
      at(unique ? "one-to-one" : "one-to-many", field, null);
    }
  }
  return out;
};

// --- Referential actions ---

export type RelationMode = "foreignKeys" | "prisma";

/** Whether the connector supports Restrict in this relation mode (else a required relation defaults to NoAction). */
const supportsRestrict = (provider: string | null, mode: RelationMode): boolean =>
  mode === "prisma" || (provider !== "sqlserver" && provider !== "mongodb");

/** Required, for its default `onDelete`: the relation field is, or any of its `fields` is. */
const referentiallyRequired = (forward: FieldState): boolean =>
  arity(forward) === "required" || (argsOf(forward).fields ?? []).some((f) => arity(f) === "required");

export const defaultActions = (
  forward: FieldState,
  provider: string | null,
  mode: RelationMode,
): { onDelete: ReferentialAction; onUpdate: ReferentialAction } => ({
  onDelete: !referentiallyRequired(forward) ? "SetNull" : supportsRestrict(provider, mode) ? "Restrict" : "NoAction",
  onUpdate: "Cascade",
});

// --- The model ---

const endOf = (field: FieldState): ResolvedRelationEnd => {
  const args = argsOf(field);
  return {
    model: (field.owner as Model).name.value,
    field: field.ast.name.value,
    list: field.resolved.list,
    optional: field.resolved.optional,
    fields: (args.fields ?? []).map((f) => f.ast.name.value),
    references: (args.references ?? []).map((f) => f.ast.name.value),
    onDelete: args.onDelete?.action ?? null,
    onUpdate: args.onUpdate?.action ?? null,
    source: field.resolved.source,
  };
};

/** The model's relation, for one with both ends. */
export const relationOf = (
  inferred: Inferred & { a: FieldState; b: FieldState },
  provider: string | null,
  mode: RelationMode,
): ResolvedRelation => {
  const { a, b } = inferred;
  const name = inferred.name ?? generatedName(inferred.modelA.name.value, inferred.modelB.name.value);
  const inline = inferred.kind === "one-to-one" || inferred.kind === "one-to-many";
  const defaults = inline ? defaultActions(a, provider, mode) : null;
  return {
    name,
    kind: inline ? (inferred.kind as "one-to-one" | "one-to-many") : "many-to-many",
    self: inferred.modelA === inferred.modelB,
    ends: [endOf(a), endOf(b)],
    onDelete: defaults === null ? null : (argsOf(a).onDelete?.action ?? defaults.onDelete),
    onUpdate: defaults === null ? null : (argsOf(a).onUpdate?.action ?? defaults.onUpdate),
    map: argsOf(a).map,
    joinTable: inferred.kind === "implicit" ? `_${name}` : null,
  };
};

// --- Validations (step 4) ---

export interface ModelFacts {
  ignored: (model: Model | View) => boolean;
  /** The primary key's fields, or null. */
  primaryKey: (model: Model | View) => readonly FieldState[] | null;
  /** The primary key's fields, then each unique index's. */
  uniqueCriteria: (model: Model | View) => readonly (readonly FieldState[])[];
}

const fieldName = (f: FieldState) => f.ast.name.value;
const modelName = (f: FieldState) => (f.owner as Model).name.value;
const where = (f: FieldState) => `${modelName(f)}.${fieldName(f)}`;
const isView = (m: Model | View) => m.type === "view";

/** `a`, `a and b`, `a, b and c`. */
const listed = (names: readonly string[]): string =>
  names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

export class RelationChecks {
  /** The fields a relation check reported on: their relations are left out of the model. */
  readonly faulted = new Set<FieldState>();
  private readonly groups = new Map<string, FieldState[]>();

  constructor(
    private readonly report: Reporter,
    private readonly facts: ModelFacts,
    private readonly provider: string | null,
    private readonly mode: RelationMode,
    /** Every relation field, models then views, as the engine walks them. */
    relationFields: readonly FieldState[],
  ) {
    for (const field of relationFields) {
      const key = this.groupKey(field);
      const group = this.groups.get(key);
      if (group === undefined) this.groups.set(key, [field]);
      else group.push(field);
    }
  }

  private groupKey(field: FieldState): string {
    const model = field.owner as Model;
    const target = targetOf(field);
    // A name is compared as a string: an explicit AToB is the generated one.
    const name = argsOf(field).name ?? generatedName(model.name.value, target.name.value);
    return `${this.id(model)}\u0000${this.id(target)}\u0000${name}`;
  }

  private readonly ids = new Map<object, number>();
  private id(model: object): number {
    let id = this.ids.get(model);
    if (id === undefined) this.ids.set(model, (id = this.ids.size));
    return id;
  }

  private fail(fields: readonly FieldState[], message: string, span: Span): void {
    this.report.error(message, span);
    for (const field of fields) this.faulted.add(field);
  }

  /** True when the field is ambiguous: reported, and the engine stops validating. */
  ambiguity(field: FieldState): boolean {
    const group = this.groups.get(this.groupKey(field))!;
    if (group.length < 2) return false;
    const model = field.owner as Model;
    const target = targetOf(field);
    const self = model === target;
    const explicit = argsOf(field).name !== null;
    const names = listed(group.map(fieldName));
    let message: string;
    if (!explicit && self && group.length === 2)
      message = `The self-relation fields ${names} of ${model.name.value} are ambiguous: if they are one relation, give both the same name with @relation("name")`;
    else if (!explicit && self)
      message = `The self-relation fields ${names} of ${model.name.value} have no relation name: name them with @relation("name")`;
    else if (explicit && self && group.length > 2)
      message = `The self-relation fields ${names} of ${model.name.value} share one relation name; a relation has at most two fields`;
    else if (explicit && self) return false;
    else if (!explicit)
      message = `The relation fields ${names} of ${model.name.value} all point to ${target.name.value}: give them different names with @relation("name")`;
    else
      message = `The relation fields ${names} of ${model.name.value} share one relation name: give them different names with @relation("name")`;
    this.fail(group, message, field.ast.span);
    return true;
  }

  /** The per-field checks after `ambiguity` (and the client name, which `resolve.ts` checks). */
  fieldChecks(field: FieldState): void {
    const target = targetOf(field);
    const model = field.owner as Model | View;
    if (this.facts.ignored(target) && !field.resolved.ignored && !this.facts.ignored(model))
      this.fail(
        [field],
        `${where(field)} needs @ignore: the model ${target.name.value} it points to is ignored`,
        field.ast.span,
      );
  }

  /** The per-relation checks, after every model's. */
  relationChecks(relation: Inferred): void {
    if (relation.kind === "implicit") this.implicit(relation.a!, relation.b!);
    else if (relation.kind === "embedded") this.embedded(relation.a!, relation.b!);
    else this.inline(relation);
  }

  private inline(relation: Inferred): void {
    const { a: forward, b: back } = relation;
    const report = (fields: readonly (FieldState | null)[], message: string, span: Span) =>
      this.fail(
        fields.filter((f): f is FieldState => f !== null),
        message,
        span,
      );
    if (forward !== null) {
      const args = argsOf(forward);
      const fields = args.fields;
      const references = args.references;
      const target = targetOf(forward);
      // `references` that aren't a unique criterion of the related model (by their sorted names).
      if (references !== null && references.length > 0) {
        const wanted = references.map(fieldName).sort(compareNames).join("\u0000");
        const unique = this.facts
          .uniqueCriteria(target)
          .some((c) => c.map(fieldName).sort(compareNames).join("\u0000") === wanted);
        if (!unique)
          report(
            [forward, back],
            `The references of ${where(forward)} must be a unique criterion of ${target.name.value}: ${
              references.length === 1
                ? `make ${references[0]!.ast.name.value} @unique`
                : `add @@unique([${references.map(fieldName).join(", ")}])`
            }`,
            forward.ast.span,
          );
      }
      if (fields !== null && references !== null && fields.length !== references.length)
        report(
          [forward, back],
          `${display(args.attribute!)} needs as many fields as references: ${fields.length} and ${references.length}`,
          args.attribute!.span,
        );
      if (arity(forward) === "required" && fields !== null && fields.some((f) => f.resolved.optional))
        report(
          [forward, back],
          `${where(forward)} is required, but its fields ${fields.map(fieldName).join(", ")} aren't all: make it optional`,
          forward.ast.span,
        );
      // The scalar types of `fields` against `references`, or the related model's first strict unique criterion.
      if (fields !== null) {
        const referenced =
          references ??
          this.facts
            .uniqueCriteria(target)
            .find((c) => c.every((f) => !f.resolved.optional && f.type?.kind !== "unsupported")) ??
          [];
        fields.forEach((f, i) => {
          const r = referenced[i];
          if (r !== undefined && !sameType(f, r))
            report(
              [forward, back],
              `The type of ${where(f)} doesn't match the type of ${where(r)}, which it references`,
              forward.ast.span,
            );
        });
      }
      // SetNull on required `fields`: PostgreSQL with foreign keys only warns.
      const allOptional = fields?.every((f) => arity(f) !== "required");
      const warnsOnly = (this.provider === "postgresql" || this.provider === "postgres") && this.mode === "foreignKeys";
      if (!allOptional && !warnsOnly)
        for (const [name, written] of [
          ["onDelete", args.onDelete],
          ["onUpdate", args.onUpdate],
        ] as const)
          if (written?.action === "SetNull")
            report(
              [forward, back],
              `${name}: SetNull can't be used on ${where(forward)}: a field of it is required`,
              forward.ast.span,
            );
    }

    if (relation.kind === "one-to-one") this.oneToOne(forward!, back);
    else this.oneToMany(forward, back);
  }

  private missing(field: FieldState): void {
    this.fail(
      [field],
      `${where(field)} has no opposite relation field on ${targetOf(field).name.value}: add one (prisma format does)`,
      field.ast.span,
    );
  }

  private oneToOne(forward: FieldState, back: FieldState | null): void {
    if (back === null) {
      this.missing(forward);
      this.fieldsUnique(forward);
      return;
    }
    const f = argsOf(forward);
    const b = argsOf(back);
    const empty = (list: readonly FieldState[] | null) => list === null || list.length === 0;
    const both = [forward, back];
    for (const what of ["fields", "references"] as const)
      if (empty(f[what]) && empty(b[what])) {
        this.fail(
          both,
          `Neither ${where(forward)} nor ${where(back)} gives ${what}: give them on one side`,
          forward.ast.span,
        );
        this.fail(
          both,
          `Neither ${where(back)} nor ${where(forward)} gives ${what}: give them on one side`,
          back.ast.span,
        );
      }
    for (const what of ["references", "fields"] as const)
      if (!empty(f[what]) && !empty(b[what])) {
        const message = `Both ${where(forward)} and ${where(back)} give ${what}: give them on one side only`;
        this.fail(both, message, forward.ast.span);
        this.fail(both, message, back.ast.span);
      }
    const acts = (a: RelationArguments) => a.onDelete !== null || a.onUpdate !== null;
    if (acts(f) && acts(b)) {
      this.fail(
        both,
        `Both ${where(back)} and ${where(forward)} give onDelete or onUpdate: give them on one side only`,
        back.ast.span,
      );
      this.fail(
        both,
        `Both ${where(forward)} and ${where(back)} give onDelete or onUpdate: give them on one side only`,
        forward.ast.span,
      );
    } else if (acts(b))
      this.fail(both, `${where(back)} can't give onDelete or onUpdate: give them on ${where(forward)}`, back.ast.span);
    this.fieldsUnique(forward);
    // The next three run only while no error at all has been reported, as in the engine.
    if (!this.report.hasErrors) {
      if (!empty(f.fields) && !empty(b.references)) {
        const message = `${where(forward)} gives fields and ${where(back)} gives references: give both on one side`;
        this.fail(both, message, forward.ast.span);
        this.fail(both, message, back.ast.span);
      }
      if (!empty(f.references) && !empty(b.fields))
        this.fail(
          both,
          `${where(forward)} gives references and ${where(back)} gives fields: give both on one side`,
          forward.ast.span,
        );
    }
    if (!this.report.hasErrors && arity(back) === "required")
      this.fail(
        both,
        `${where(back)} can't be required: the database can't enforce it; make it ${modelName(forward)}?`,
        back.ast.span,
      );
    if (!this.report.hasErrors && arity(forward) === "required" && (b.fields !== null || b.references !== null))
      this.fail(
        both,
        `${where(back)} gives fields or references, but the required side is ${where(forward)}: give them there`,
        back.ast.span,
      );
  }

  /** A one-to-one's `fields` must be one of its model's unique criteria, in order. */
  private fieldsUnique(forward: FieldState): void {
    const fields = argsOf(forward).fields;
    if (fields === null) return;
    const model = forward.owner as Model;
    const unique = this.facts
      .uniqueCriteria(model)
      .some((c) => c.length === fields.length && c.every((f, i) => f === fields[i]));
    if (!unique)
      this.fail(
        [forward],
        `A one-to-one relation's fields must be unique: ${
          fields.length === 1
            ? `make ${fieldName(fields[0]!)} @unique`
            : `add @@unique([${fields.map(fieldName).join(", ")}])`
        }, or make it one-to-many`,
        forward.ast.span,
      );
  }

  private oneToMany(forward: FieldState | null, back: FieldState | null): void {
    if (forward === null || back === null) {
      this.missing((forward ?? back)!);
      return;
    }
    const f = argsOf(forward);
    const b = argsOf(back);
    const empty = (list: readonly FieldState[] | null) => list === null || list.length === 0;
    const both = [forward, back];
    if (empty(f.fields)) this.fail(both, `${where(forward)} needs fields in @relation`, forward.ast.span);
    if (empty(f.references)) this.fail(both, `${where(forward)} needs references in @relation`, forward.ast.span);
    if (!empty(b.fields) || !empty(b.references))
      this.fail(both, `${where(back)} can't give fields or references: give them on ${where(forward)}`, back.ast.span);
    if (b.onDelete !== null || b.onUpdate !== null)
      this.fail(both, `${where(back)} can't give onDelete or onUpdate: give them on ${where(forward)}`, back.ast.span);
  }

  private implicit(a: FieldState, b: FieldState): void {
    const both = [a, b];
    if (isView(a.owner as Model) || isView(b.owner as Model)) {
      for (const field of both)
        this.fail(both, `A view can't be in an implicit many-to-many relation: ${where(field)}`, field.ast.span);
    }
    for (const field of both) {
      const target = targetOf(field);
      const pk = this.facts.primaryKey(target);
      if (pk === null || pk.length !== 1) {
        this.fail(
          both,
          `${where(field)} is in a many-to-many relation, but ${target.name.value} has no single @id field: use an explicit join model`,
          field.ast.span,
        );
        continue;
      }
      const refs = argsOf(field).references;
      if (refs !== null && !(refs.length === 1 && refs[0] === pk[0]))
        this.fail(
          both,
          `An implicit many-to-many relation references the id of ${target.name.value}; ${where(field)} references ${refs.map(fieldName).join(", ")}`,
          field.ast.span,
        );
    }
    for (const field of both)
      for (const written of [argsOf(field).onDelete, argsOf(field).onUpdate])
        if (written !== null)
          this.fail(both, `An implicit many-to-many relation takes no referential actions`, written.span);
    for (const field of both)
      if (argsOf(field).references !== null)
        this.fail(
          both,
          `${where(field)} is an implicit many-to-many relation, which takes no references: drop them, or make it one-to-many`,
          field.ast.span,
        );
  }

  /** MongoDB's many-to-many: lists of ids on both sides. Only MongoDB has it; elsewhere it is a connector error. */
  private embedded(a: FieldState, b: FieldState): void {
    if (this.provider !== "mongodb") return;
    const both = [a, b];
    for (const what of ["references", "fields"] as const)
      for (const field of both) {
        const list = argsOf(field)[what];
        if (list === null || list.length !== 1)
          this.fail(both, `${where(field)} needs ${what} naming exactly one field`, field.ast.span);
      }
    for (const field of both) {
      const referenced = argsOf(field).references?.[0];
      const pk = this.facts.primaryKey(targetOf(field));
      if (referenced !== undefined && !(pk !== null && pk.length === 1 && pk[0] === referenced))
        this.fail(both, `${where(field)} must reference the id of ${targetOf(field).name.value}`, field.ast.span);
    }
    for (const field of both) {
      const referencing = argsOf(field).fields?.[0];
      const referenced = argsOf(field).references?.[0];
      if (referencing === undefined || referenced === undefined) continue;
      const ok =
        referencing.resolved.list &&
        sameType(referencing, referenced) &&
        (referencing.resolved.nativeType?.name ?? null) === (referenced.resolved.nativeType?.name ?? null) &&
        !referenced.resolved.list;
      if (!ok)
        this.fail(
          both,
          `${where(referencing)} must be a list of the type of ${where(referenced)}, which it references`,
          field.ast.span,
        );
    }
    for (const field of both)
      for (const written of [argsOf(field).onDelete, argsOf(field).onUpdate])
        if (written !== null)
          this.fail(both, `A MongoDB many-to-many relation takes no referential actions`, written.span);
  }
}

/** The engine's scalar field types match: the same scalar, enum, composite type, or Unsupported text. */
const sameType = (a: FieldState, b: FieldState): boolean => {
  const x = a.type;
  const y = b.type;
  if (x === null || y === null || x.kind !== y.kind) return false;
  switch (x.kind) {
    case "scalar":
      return y.kind === "scalar" && x.scalar === y.scalar;
    case "enum":
    case "composite":
      return (y as { target: unknown }).target === x.target;
    case "unsupported":
      return a.resolved.type === b.resolved.type;
    default:
      return false;
  }
};
