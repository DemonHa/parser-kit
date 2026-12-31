import type { Span } from "@parser-kit/core";
import {
  type Comment,
  type Ctx,
  type Expression,
  expectPunc,
  isComment,
  isNewline,
  type Name,
  readBody,
  readExpression,
  readLineEnd,
  readName,
} from "./common";

// `datasource` and `generator` blocks: a name, then `key = value` lines. The engine reads both with
// one rule (`config_block`), and so does this module; what each block's keys mean is `resolve()`'s
// business, and only partly (the plan leaves datasource and generator configuration unchecked).

/** `key = value`. `value` is null for `key =` with nothing after it, which the engine's grammar allows. */
export interface Property {
  type: "property";
  name: Name;
  value: Expression | null;
  /** The `///` comments on the lines directly above. */
  documentation: Comment[];
  /** The comment that ends the line, if any (a `///` one is `doc`). */
  comment: Comment | null;
  span: Span;
}

/** `datasource db { … }` or `generator client { … }`. */
export interface ConfigBlock<K extends "datasource" | "generator" = "datasource" | "generator"> {
  type: K;
  name: Name;
  /** The `///` comments on the lines directly above. */
  documentation: Comment[];
  /** The comment after `{`, on its line. */
  comment: Comment | null;
  members: (Property | Comment)[];
  /** From the keyword to the `}` (or the last member, when the `}` is missing). */
  span: Span;
}

export type Datasource = ConfigBlock<"datasource">;
export type Generator = ConfigBlock<"generator">;

const readProperty = (ctx: Ctx, documentation: Comment[]): Property => {
  const name = readName(ctx, 'a property or "}"');
  const equals = expectPunc(ctx, "=");
  const next = ctx.peek();
  const value = next === null || isNewline(next) || isComment(next) ? null : readExpression(ctx);
  const comment = readLineEnd(ctx);
  const end = value?.span.end ?? equals.position.end;
  return { type: "property", name, value, documentation, comment, span: { start: name.span.start, end } };
};

/** Reads a config block from its keyword; the keyword is the next token. */
export const readConfigBlock = (ctx: Ctx, documentation: Comment[]): Datasource | Generator => {
  const keyword = ctx.next()!;
  const name = readName(ctx, "a name");
  const open = expectPunc(ctx, "{");
  const body = readBody(ctx, open, readProperty);
  const last = body.close ?? body.members[body.members.length - 1] ?? open;
  const end = "position" in last ? last.position.end : last.span.end;
  return {
    type: keyword.value as "datasource" | "generator",
    name,
    documentation,
    comment: body.comment,
    members: body.members,
    span: { start: keyword.position.start, end },
  };
};
