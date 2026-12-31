// `@default(…)`: which values and functions fit which fields, as prisma-engines' parser-database checks
// them (attributes/default.rs). A value that fits is kept as a `DefaultValue`; one that doesn't is an
// error, and the field has no default.
//
// Functions: `autoincrement()` on Int and BigInt, `now()` on DateTime, `uuid()`, `uuid(4|7)`, `cuid()`,
// `cuid(1|2)`, `nanoid()`, `nanoid(n ≥ 2)` and `ulid()` on String, `auto()` and `dbgenerated()` (with no
// argument or one non-empty string) on anything. Any other function is kept here and reported later,
// in the validation pass, unless a connector knows it (`sequence()`, CockroachDB's), as in the engine.

import type { Expression } from "../ast";
import { type AttributeVisitor, integerOf, nonEmptyString } from "./attributes";
import { kindOf, type Reporter, show } from "./errors";
import type { DefaultValue } from "./model";

export const SCALARS = ["String", "Boolean", "Int", "BigInt", "Float", "Decimal", "DateTime", "Json", "Bytes"] as const;
export type Scalar = (typeof SCALARS)[number];

const KNOWN_FUNCTIONS = new Set(["autoincrement", "ulid", "cuid", "dbgenerated", "nanoid", "now", "uuid", "auto"]);

/** The type of the field a default is on, as far as defaults care. */
export type DefaultTarget =
  | { kind: "scalar"; scalar: Scalar; list: boolean }
  | { kind: "enum"; values: ReadonlySet<string>; list: boolean }
  | { kind: "composite"; name: string }
  | { kind: "unsupported" };

/** A default value as written, for the model. */
export const defaultValueOf = (expression: Expression, target: DefaultTarget): DefaultValue => {
  switch (expression.kind) {
    case "string":
      return { kind: "string", value: expression.value };
    case "number": {
      const value: DefaultValue = { kind: "number", value: expression.value };
      if (expression.raw !== undefined) value.raw = expression.raw;
      return value;
    }
    case "constant":
      if (target.kind === "scalar" && target.scalar === "Boolean")
        return { kind: "boolean", value: expression.value === "true" };
      return { kind: "enum", value: expression.value };
    case "array":
      return { kind: "list", items: expression.items.map((item) => defaultValueOf(item, target)) };
    case "function":
      return {
        kind: "function",
        name: expression.name,
        args: expression.args.flatMap((a) => (a.value === null ? [] : [defaultValueOf(a.value, target)])),
      };
    case "object":
      return { kind: "string", value: show(expression) };
  }
};

interface Checked {
  value: Expression;
  map: string | null;
  /** A function no default rule knows: the validation pass reports it, unless a connector knows it. */
  unknownFunction: boolean;
}

/**
 * Visits `@default` (the current attribute) on a model's field, or on a composite type's (`composite`).
 * Returns the value when it fits the field, null after reporting why not.
 */
export const visitDefault = (
  report: Reporter,
  visitor: AttributeVisitor,
  target: DefaultTarget,
  composite: boolean,
): Checked | null => {
  const value = visitor.defaultArg("value");
  if (value === null) return null;
  const attribute = visitor.attribute;
  const fail = (message: string): null => {
    report.error(message, attribute.span);
    return null;
  };

  let map: string | null = null;
  if (composite) {
    if (visitor.optionalArg("map") !== null) fail(`A composite type's field can't name its default (map)`);
  } else map = nonEmptyString(report, visitor, "map");

  const accept = (unknownFunction = false): Checked => ({ value, map, unknownFunction });

  if (value.kind === "function" && value.name === "dbgenerated") {
    if (composite) return fail(`A composite type's field can't default to dbgenerated()`);
    const args = value.args;
    if (args.length > 1) return fail(`dbgenerated() takes at most one string`);
    const first = args[0]?.value ?? null;
    if (first === null) return accept();
    if (first.kind !== "string") return fail(`dbgenerated() takes at most one string`);
    if (first.value === "") return fail(`dbgenerated() takes no argument or a non-empty string`);
    return accept();
  }

  switch (target.kind) {
    case "composite":
      return fail(`A field of composite type ${target.name} can't have a default`);
    case "unsupported":
      return fail(
        composite
          ? `A composite type's field of type Unsupported can't have a default`
          : `A field of type Unsupported can only default to dbgenerated("…")`,
      );
    case "enum":
      return enumDefault(value, target, fail) ? accept() : null;
  }

  const { scalar, list } = target;
  if (value.kind === "function") {
    const name = value.name;
    const args = value.args;
    if (name === "autoincrement" && map !== null) return fail(`An autoincrement() default can't be named (map)`);
    if (composite) {
      if (scalar === "String" && name === "ulid") return emptyArgs(name, args.length, fail) ? accept() : null;
      if (scalar === "String" && name === "cuid") return uidArgs(name, value, [1, 2], fail) ? accept() : null;
      if (scalar === "String" && name === "uuid") return uidArgs(name, value, [4, 7], fail) ? accept() : null;
      if (scalar === "DateTime" && name === "now") return emptyArgs(name, args.length, fail) ? accept() : null;
      if (name === "autoincrement" || name === "auto")
        return fail(`${name}() can't be the default of a composite type's field`);
      if (!KNOWN_FUNCTIONS.has(name)) return fail(`Unknown default function ${name}()`);
      return fail(`${name}() can't be the default of a ${scalar} field`);
    }
    if ((scalar === "Int" || scalar === "BigInt") && name === "autoincrement")
      return emptyArgs(name, args.length, fail) ? accept() : null;
    if (scalar === "String" && name === "ulid") return emptyArgs(name, args.length, fail) ? accept() : null;
    if (scalar === "String" && name === "cuid") return uidArgs(name, value, [1, 2], fail) ? accept() : null;
    if (scalar === "String" && name === "uuid") return uidArgs(name, value, [4, 7], fail) ? accept() : null;
    if (scalar === "String" && name === "nanoid") return nanoidArgs(value, fail) ? accept() : null;
    if (scalar === "DateTime" && name === "now") return emptyArgs(name, args.length, fail) ? accept() : null;
    if (name === "auto") return args.length === 0 ? accept() : fail(`auto() takes no arguments`);
    if (!KNOWN_FUNCTIONS.has(name)) return accept(true);
    return fail(`${name}() can't be the default of a ${scalar} field`);
  }

  if (list) {
    if (value.kind !== "array") return fail(`The default of a list field must be a list`);
    for (const item of value.items) if (!literal(scalar, item, report, attribute.span)) return null;
    return accept();
  }
  if (value.kind === "array") return fail(`The default of a field that isn't a list can't be a list`);
  return literal(scalar, value, report, attribute.span) ? accept() : null;
};

const literal = (
  scalar: Scalar,
  value: Expression,
  report: Reporter,
  span: import("@parser-kit/core").Span,
): boolean => {
  switch (value.kind) {
    case "string":
      if (["String", "Json", "Bytes", "DateTime", "Decimal"].includes(scalar)) return true;
      break;
    case "number":
      if (["Int", "BigInt", "Float", "Decimal"].includes(scalar)) return true;
      break;
    case "constant":
      if (scalar === "Boolean") {
        if (value.value === "true" || value.value === "false") return true;
        report.error(`A Boolean default is true or false, not ${value.value}`, value.span);
        return false;
      }
  }
  report.error(`Expected a ${scalar} default but found ${kindOf(value)} (${show(value)})`, span);
  return false;
};

const enumDefault = (
  value: Expression,
  target: Extract<DefaultTarget, { kind: "enum" }>,
  fail: (message: string) => null,
): boolean => {
  const one = (item: Expression): boolean => {
    if (item.kind !== "constant") {
      fail(`Expected an enum value but found ${kindOf(item)} (${show(item)})`);
      return false;
    }
    if (!target.values.has(item.value)) {
      fail(`${item.value} is not a value of the field's enum`);
      return false;
    }
    return true;
  };
  if (!target.list) return one(value);
  if (value.kind !== "array") {
    fail(`Expected an enum value but found ${kindOf(value)} (${show(value)})`);
    return false;
  }
  for (const item of value.items) if (!one(item)) return false;
  return true;
};

const emptyArgs = (name: string, count: number, fail: (message: string) => null): boolean =>
  count === 0 || fail(`${name}() takes no arguments`) !== null;

const uidArgs = (
  name: string,
  value: Extract<Expression, { kind: "function" }>,
  versions: readonly number[],
  fail: (message: string) => null,
): boolean => {
  const bad = () => fail(`${name}() takes one integer`) !== null;
  if (value.args.length > 1) bad();
  const first = value.args[0]?.value ?? null;
  if (first === null) return value.args.length <= 1;
  if (first.kind !== "number") return bad();
  const version = integerOf(first);
  if (version !== null && versions.includes(version)) return value.args.length <= 1;
  return fail(`${name}() takes no argument, or ${versions.join(" or ")}`) !== null;
};

const nanoidArgs = (value: Extract<Expression, { kind: "function" }>, fail: (message: string) => null): boolean => {
  const bad = () => fail(`nanoid() takes one integer`) !== null;
  if (value.args.length > 1) bad();
  const first = value.args[0]?.value ?? null;
  if (first === null) return value.args.length <= 1;
  if (first.kind !== "number") return bad();
  const length = integerOf(first);
  if (length !== null && length >= 2 && length <= 255) return value.args.length <= 1;
  return fail(`nanoid() takes no argument, or a length from 2 to 255`) !== null;
};
