import { ParseError, type Span } from "@parser-kit/core";
import { type BlockAttribute, type FieldAttribute, readAttributesToLineEnd, readBlockAttribute } from "./attribute";
import {
  type Comment,
  type Ctx,
  expectPunc,
  fail,
  isName,
  isPunc,
  type Name,
  readBlock,
  readName,
  spanOf,
  touches,
} from "./common";

// `model`, `view` and `type` (composite type) blocks. The engine reads all three with one rule
// (`model_declaration`), and so does this module: a body of fields, block attributes and comments.
// Which attributes a view or a composite type may hold is `resolve()`'s business.
//
// A field is one line: a name, a type, `@` attributes, and an optional comment. The type is a name
// (an identifier, not a path; a digit-led one included) or `Unsupported("…")`, then `[]` and `?`, in
// that order, as the engine's grammar has them: a space may come before `[]` or `?`, never inside
// `[]`, and `Unsupported` must touch its `(`. `Type[]?` parses: the engine's validator rejects it
// ("Optional lists are not supported"), and so will `resolve()`. The engine's legacy forms (`a: Int`,
// `Int!`, `[Int]`) and a field with no type are syntax errors on the field's line, as in the engine.

/** `String`, `String?`, `String[]`, and `String[]?` (which parses; `resolve()` rejects it). */
export interface NamedType {
  kind: "named";
  /** The type's name as written: a scalar, model, enum or composite type (`resolve()` says which). */
  name: string;
  optional?: true;
  list?: true;
  /** From the name to the `?` or `]`, if any. */
  span: Span;
}

/** `Unsupported("circle")`, optional or a list. `value` is the string, decoded. */
export interface UnsupportedType {
  kind: "unsupported";
  value: string;
  optional?: true;
  list?: true;
  /** From `Unsupported` to the `)`, or to the `?` or `]` after it, if any. */
  span: Span;
}

export type FieldType = NamedType | UnsupportedType;

/** `name Type @attribute …`: a field of a model, view or composite type. */
export interface Field {
  type: "field";
  name: Name;
  fieldType: FieldType;
  attributes: FieldAttribute[];
  /** The `///` comments on the lines directly above. */
  documentation: Comment[];
  /** The comment that ends the line, if any (a `///` one is `doc`). */
  comment: Comment | null;
  /** From the name to the end of its last attribute, or of its type. */
  span: Span;
}

export type ModelMember = Field | BlockAttribute | Comment;

/** `model A { … }`, `view V { … }` or `type T { … }` (a composite type): the same shape, by `type`. */
export interface ModelBlock<K extends "model" | "view" | "type" = "model" | "view" | "type"> {
  type: K;
  name: Name;
  /** The `///` comments on the lines directly above. */
  documentation: Comment[];
  /** The comment after `{`, on its line. */
  comment: Comment | null;
  members: ModelMember[];
  /** From the keyword to the `}` (or the last member, or the `{`, when the `}` is missing). */
  span: Span;
}

export type Model = ModelBlock<"model">;
export type View = ModelBlock<"view">;
export type CompositeType = ModelBlock<"type">;

const readFieldType = (ctx: Ctx): FieldType => {
  const token = ctx.peek();
  if (!isName(token)) return fail(ctx, "a type", token);
  ctx.next();
  const open = ctx.peek();
  let type: FieldType;
  if (token.type === "ident" && token.value === "Unsupported" && isPunc(open, "(") && touches(token, open)) {
    ctx.next();
    const text = ctx.peek();
    if (text?.type !== "string") return fail(ctx, "a string", text);
    ctx.next();
    expectPunc(ctx, ")");
    type = { kind: "unsupported", value: text.value, span: spanOf(token) };
  } else type = { kind: "named", name: token.value, span: spanOf(token) };

  if (isPunc(ctx.peek(), "[")) {
    const bracket = ctx.next()!;
    const close = ctx.peek();
    if (close === null || !isPunc(close, "]")) return fail(ctx, '"]"', close);
    const at = close.position.start;
    if (!touches(bracket, close))
      throw new ParseError(`Expected "]" right after "[" but found a space`, bracket.position.end, at);
    ctx.next();
    type.list = true;
  }
  if (isPunc(ctx.peek(), "?")) {
    ctx.next();
    type.optional = true;
  }
  type.span = { start: token.position.start, end: ctx.lastEnd() };
  return type;
};

const readField = (ctx: Ctx, documentation: Comment[]): Field => {
  const name = readName(ctx, 'a field, a block attribute or "}"');
  const fieldType = readFieldType(ctx);
  const { attributes, comment } = readAttributesToLineEnd(ctx);
  const last = attributes[attributes.length - 1] ?? fieldType;
  return {
    type: "field",
    name,
    fieldType,
    attributes,
    documentation,
    comment,
    span: { start: name.span.start, end: last.span.end },
  };
};

const readModelMember = (ctx: Ctx, documentation: Comment[]): Field | BlockAttribute =>
  isPunc(ctx.peek(), "@@") ? readBlockAttribute(ctx) : readField(ctx, documentation);

/** Reads a `model`, `view` or `type` block from its keyword; the keyword is the next token. */
export const readModelBlock = (ctx: Ctx, documentation: Comment[]): ModelBlock => {
  const block = readBlock(ctx, readModelMember);
  return {
    type: block.keyword as "model" | "view" | "type",
    name: block.name,
    documentation,
    comment: block.comment,
    members: block.members,
    span: block.span,
  };
};
