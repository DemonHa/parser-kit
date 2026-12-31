import type { Span } from "@parser-kit/core";
import { type BlockAttribute, type FieldAttribute, readAttributesToLineEnd, readBlockAttribute } from "./attribute";
import { type Comment, type Ctx, isPunc, type Name, readBlock, readName } from "./common";

// `enum` blocks: a body of values, block attributes and comments. A value is one line: a name, `@`
// attributes (`@map("x")`), and an optional comment; anything else on the line is an error, as the
// engine reports "This line is not an enum value definition".

/** `A @map("a")`: one value of an enum. */
export interface EnumValue {
  type: "enumValue";
  name: Name;
  attributes: FieldAttribute[];
  /** The `///` comments on the lines directly above. */
  documentation: Comment[];
  /** The comment that ends the line, if any (a `///` one is `doc`). */
  comment: Comment | null;
  /** From the name to the end of its last attribute. */
  span: Span;
}

export type EnumMember = EnumValue | BlockAttribute | Comment;

/** `enum E { … }`. */
export interface Enum {
  type: "enum";
  name: Name;
  /** The `///` comments on the lines directly above. */
  documentation: Comment[];
  /** The comment after `{`, on its line. */
  comment: Comment | null;
  members: EnumMember[];
  /** From the keyword to the `}` (or the last member, or the `{`, when the `}` is missing). */
  span: Span;
}

const readEnumValue = (ctx: Ctx, documentation: Comment[]): EnumValue => {
  const name = readName(ctx, 'a value, a block attribute or "}"');
  const { attributes, comment } = readAttributesToLineEnd(ctx);
  const end = (attributes[attributes.length - 1] ?? name).span.end;
  return { type: "enumValue", name, attributes, documentation, comment, span: { start: name.span.start, end } };
};

const readEnumMember = (ctx: Ctx, documentation: Comment[]): EnumValue | BlockAttribute =>
  isPunc(ctx.peek(), "@@") ? readBlockAttribute(ctx) : readEnumValue(ctx, documentation);

/** Reads an `enum` block from its keyword; the keyword is the next token. */
export const readEnum = (ctx: Ctx, documentation: Comment[]): Enum => {
  const block = readBlock(ctx, readEnumMember);
  return {
    type: "enum",
    name: block.name,
    documentation,
    comment: block.comment,
    members: block.members,
    span: block.span,
  };
};
