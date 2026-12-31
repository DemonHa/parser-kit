// Reading attributes the way the engine does (prisma-engines' parser-database `Context`): a set of
// attributes is visited by name, each known attribute at most once (or repeatedly, for `@@index` and
// its kin); its arguments are taken by name (or, for an attribute's default argument, positionally);
// what is left over is an error: an argument no one asked for is "not an argument of …", an attribute
// no one visited is unknown. So an attribute's meaning lives in the code that visits it, and the rules
// for what is known follow from which visits each position makes.

import type { Argument, BlockAttribute, Expression, FieldAttribute } from "../ast";
import { mismatch, type Reporter } from "./errors";

export type Attribute = FieldAttribute | BlockAttribute;

/** The attribute's name as written after its marker: `id`, `db.VarChar`. */
export const fullName = (attribute: Attribute): string =>
  attribute.namespace === null ? attribute.name : `${attribute.namespace}.${attribute.name}`;

/** `@id`, `@@index`, `@db.VarChar`: how messages name an attribute. */
export const display = (attribute: Attribute): string =>
  `${attribute.type === "blockAttribute" ? "@@" : "@"}${fullName(attribute)}`;

/** The arguments of an attribute and of the calls among its arguments, as the engine checks them. */
const argumentLists = (attribute: Attribute): Argument[][] => {
  const own = attribute.args ?? [];
  const calls = own.flatMap((a) => (a.value?.kind === "function" ? [a.value.args] : []));
  return [own, ...calls];
};

export class AttributeVisitor {
  private readonly unused: Set<Attribute>;
  private current: Attribute | null = null;
  /** The current attribute's arguments not yet taken, by name (null: unnamed). */
  private args = new Map<string | null, Argument>();

  constructor(
    private readonly report: Reporter,
    private readonly attributes: readonly Attribute[],
  ) {
    this.unused = new Set(attributes);
  }

  get attribute(): Attribute {
    if (this.current === null) throw new Error("no attribute is being visited");
    return this.current;
  }

  /** An attribute that may appear once. True when it is there, alone, and usable. */
  single(name: string): boolean {
    const found = this.attributes.filter((a) => fullName(a) === name);
    if (found.length === 0) return false;
    if (found.length > 1) {
      for (const attribute of found) {
        this.report.error(`The attribute ${display(attribute)} can only appear once`, attribute.span);
        this.unused.delete(attribute);
      }
      return false;
    }
    this.unused.delete(found[0]!);
    return this.start(found[0]!);
  }

  /** The next usable attribute of a repeatable kind (`@@index`), or false when none is left. */
  repeated(name: string): boolean {
    for (;;) {
      const next = this.attributes.find((a) => fullName(a) === name && this.unused.has(a));
      if (next === undefined) return false;
      this.unused.delete(next);
      if (this.start(next)) return true;
    }
  }

  /**
   * The native type attribute (`@db.VarChar(200)`): any attribute with a namespace. Every such attribute
   * is taken; more than one is an error on each but the first. Its arguments are positional and aren't
   * visited.
   */
  scoped(): Attribute | null {
    let found: Attribute | null = null;
    for (const attribute of this.attributes) {
      if (attribute.namespace === null) continue;
      this.unused.delete(attribute);
      if (found !== null)
        this.report.error(`The native type attribute @${attribute.namespace}.… can only appear once`, attribute.span);
      found = attribute;
    }
    return found;
  }

  /** Starts on an attribute's arguments. False when it is too broken to read (an argument with no value). */
  private start(attribute: Attribute): boolean {
    let usable = true;
    for (const list of argumentLists(attribute))
      for (const argument of list)
        if (argument.value === null) {
          this.report.error(
            `The argument ${argument.name!.value} of ${display(attribute)} has no value`,
            argument.name!.span,
          );
          usable = false;
        }
    // In arrays of calls (`[a(sort: )]`): an error, but the attribute stays usable.
    for (const argument of attribute.args ?? [])
      if (argument.value?.kind === "array")
        for (const item of argument.value.items)
          if (item.kind === "function")
            for (const inner of item.args)
              if (inner.value === null)
                this.report.error(
                  `The argument ${inner.name!.value} of ${display(attribute)} has no value`,
                  inner.name!.span,
                );
    if (!usable) return false;

    this.current = attribute;
    this.args = new Map();
    const unnamed: Argument[] = [];
    for (const argument of attribute.args ?? []) {
      const key = argument.name?.value ?? null;
      const existing = this.args.get(key);
      this.args.set(key, argument);
      if (existing === undefined) continue;
      if (key === null) {
        if (unnamed.length === 0) unnamed.push(existing);
        unnamed.push(argument);
      } else this.report.error(`The argument ${key} of ${display(attribute)} is given twice`, argument.span);
    }
    if (unnamed.length > 0)
      this.report.error(
        `${display(attribute)} takes one unnamed argument but has ${unnamed.length}; did you mean a list?`,
        attribute.span,
      );
    return true;
  }

  /**
   * The argument `name`, given by name or as the unnamed argument; reports it missing, or given both ways
   * (unless `quiet`).
   */
  defaultArg(name: string, quiet = false): Expression | null {
    const named = this.args.get(name);
    const unnamed = this.args.get(null);
    this.args.delete(name);
    this.args.delete(null);
    if (quiet) return named !== undefined && unnamed !== undefined ? null : ((named ?? unnamed)?.value ?? null);
    if (named !== undefined && unnamed !== undefined) {
      this.report.error(
        `The argument ${name} of ${display(this.attribute)} is given twice, by name and unnamed`,
        named.span,
      );
      return null;
    }
    const argument = named ?? unnamed;
    if (argument === undefined) {
      this.report.error(`${display(this.attribute)} needs the argument ${name}`, this.attribute.span);
      return null;
    }
    return argument.value;
  }

  /** The argument `name`, given by name, if it is there. */
  optionalArg(name: string): Expression | null {
    const argument = this.args.get(name);
    if (argument === undefined) return null;
    this.args.delete(name);
    return argument.value;
  }

  /** Ends the current attribute: what wasn't taken is an error. */
  done(): void {
    for (const argument of this.args.values())
      this.report.error(
        argument.name === null
          ? `${display(this.attribute)} takes no unnamed argument here`
          : `${argument.name.value} is not an argument of ${display(this.attribute)}`,
        argument.span,
      );
    this.discard();
  }

  /** Ends the current attribute, its other arguments ignored. */
  discard(): void {
    this.current = null;
    this.args = new Map();
  }

  /** Ends the set: an attribute no one visited is unknown here. */
  finish(): void {
    for (const attribute of this.unused) this.report.error(`Unknown attribute ${display(attribute)}`, attribute.span);
    this.unused.clear();
  }
}

// --- Coercions: an expression as a kind of value, or an error on it ---

export const asString = (report: Reporter, expression: Expression): string | null => {
  if (expression.kind === "string") return expression.value;
  report.error(mismatch("a string", expression), expression.span);
  return null;
};

export const asConstant = (report: Reporter, expression: Expression): string | null => {
  if (expression.kind === "constant") return expression.value;
  report.error(mismatch("a constant", expression), expression.span);
  return null;
};

/** An integer as the engine reads one: digits, an optional sign, no fraction. */
export const integerOf = (expression: Expression): number | null =>
  expression.kind === "number" && /^-?[0-9]+$/.test(expression.raw ?? String(expression.value))
    ? expression.value
    : null;

export const asInteger = (report: Reporter, expression: Expression): number | null => {
  const value = integerOf(expression);
  if (value === null) report.error(mismatch("an integer", expression), expression.span);
  return value;
};

export const asBoolean = (report: Reporter, expression: Expression): boolean | null => {
  if (expression.kind === "constant" && (expression.value === "true" || expression.value === "false"))
    return expression.value === "true";
  report.error(mismatch("true or false", expression), expression.span);
  return null;
};

/** A list of values, each coerced; a single value is a list of one. Null when any item fails. */
export const asList = <T>(
  report: Reporter,
  expression: Expression,
  item: (report: Reporter, expression: Expression) => T | null,
): T[] | null => {
  const items = expression.kind === "array" ? expression.items : [expression];
  const out: T[] = [];
  let ok = true;
  for (const each of items) {
    const value = item(report, each);
    if (value === null) ok = false;
    else out.push(value);
  }
  return ok ? out : null;
};

/** A string argument that may not be empty (`map:`, `name:`). */
export const nonEmptyString = (report: Reporter, visitor: AttributeVisitor, name: string): string | null => {
  const expression = visitor.optionalArg(name);
  if (expression === null) return null;
  const value = asString(report, expression);
  if (value === "") {
    report.error(`The ${name} argument of ${display(visitor.attribute)} can't be empty`, visitor.attribute.span);
    return null;
  }
  return value;
};

/** `sort: Asc` or `sort: Desc` on `@id` and `@unique`. */
export const sortArgument = (report: Reporter, visitor: AttributeVisitor): "Asc" | "Desc" | null => {
  const expression = visitor.optionalArg("sort");
  if (expression === null) return null;
  const value = asConstant(report, expression);
  if (value === null) return null;
  if (value === "Asc" || value === "Desc") return value;
  report.error(
    `The sort argument of ${display(visitor.attribute)} is Asc or Desc, not ${value}`,
    visitor.attribute.span,
  );
  return null;
};

export const lengthArgument = (report: Reporter, visitor: AttributeVisitor): number | null => {
  const expression = visitor.optionalArg("length");
  return expression === null ? null : asInteger(report, expression);
};

export const clusteredArgument = (report: Reporter, visitor: AttributeVisitor): boolean | null => {
  const expression = visitor.optionalArg("clustered");
  return expression === null ? null : asBoolean(report, expression);
};
