import type { Span } from "@parser-kit/core";
import {
  type Argument,
  type Comment,
  type Ctx,
  fail,
  isComment,
  isName,
  isNewline,
  isPunc,
  readArguments,
  readLineEnd,
  readPath,
} from "./common";

// Attributes, read generically: any `@name(…)` or `@@name(…)` with any arguments, so the grammar knows
// no attribute names and a new Prisma attribute parses with no grammar change. What an attribute and
// its arguments mean is `resolve()`'s business.
//
// As in the engine's grammar, the name is a `path` (`@db.VarChar`, `@a.b.c`, `@a.`): words joined by
// touching dots. Space is allowed after the marker and before the arguments (`@ id`, `@default (1)`),
// never inside the path, and no space is needed between attributes (`@id@unique`). The arguments are
// an ordinary argument list, on one line.

/**
 * `@id`, `@default(now())`, `@db.VarChar(200)`: an attribute of a field or an enum value. `namespace` is
 * the path's first word when the path has a dot (`db` in `@db.VarChar`), and `name` the rest as written
 * (`VarChar`; `b.c` in `@a.b.c`; empty in `@a.`). `args` is null without parentheses and `[]` for `()`.
 */
export interface FieldAttribute {
  type: "fieldAttribute";
  namespace: string | null;
  name: string;
  args: Argument[] | null;
  /** From the `@` to the `)`, or to the end of the name. */
  span: Span;
}

/**
 * `@@id([a, b])`, `@@map("x")`: a member line of a model, view, composite type or enum. Its name and
 * arguments read as a field attribute's. It takes no documentation: a `///` above it stays a comment
 * member (the engine documents no attribute).
 */
export interface BlockAttribute {
  type: "blockAttribute";
  namespace: string | null;
  name: string;
  args: Argument[] | null;
  /** The comment that ends the line, if any. */
  comment: Comment | null;
  /** From the `@@` to the `)`, or to the end of the name. */
  span: Span;
}

type Read = Pick<FieldAttribute, "namespace" | "name" | "args" | "span">;

/** An attribute from its marker (`@` or `@@`, the next token). */
const readAttribute = (ctx: Ctx): Read => {
  const marker = ctx.next()!;
  const first = ctx.peek();
  if (!isName(first)) fail(ctx, "an attribute name", first);
  const path = readPath(ctx);
  const dot = path.text.indexOf(".");
  const args = isPunc(ctx.peek(), "(") ? readArguments(ctx) : null;
  return {
    namespace: dot < 0 ? null : path.text.slice(0, dot),
    name: dot < 0 ? path.text : path.text.slice(dot + 1),
    args,
    span: { start: marker.position.start, end: ctx.lastEnd() },
  };
};

/**
 * The `@` attributes that end a field's or an enum value's line, then the line's end: one comment, a
 * line break or the end of the input (the line break is left for the body's loop). Anything else is
 * `Expected an attribute or a new line but found …`.
 */
export const readAttributesToLineEnd = (ctx: Ctx): { attributes: FieldAttribute[]; comment: Comment | null } => {
  const attributes: FieldAttribute[] = [];
  while (isPunc(ctx.peek(), "@")) attributes.push({ type: "fieldAttribute", ...readAttribute(ctx) });
  const next = ctx.peek();
  if (next !== null && !isNewline(next) && !isComment(next)) fail(ctx, "an attribute or a new line", next);
  return { attributes, comment: readLineEnd(ctx) };
};

/** A block attribute line, from its `@@` (the next token) to the end of its line. */
export const readBlockAttribute = (ctx: Ctx): BlockAttribute => {
  const { namespace, name, args, span } = readAttribute(ctx);
  return { type: "blockAttribute", namespace, name, args, comment: readLineEnd(ctx), span };
};
