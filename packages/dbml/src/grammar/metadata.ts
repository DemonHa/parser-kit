import type { Span } from "@parser-kit/core";
import {
  type Ctx,
  defineElement,
  eatDot,
  expectLineEnd,
  fail,
  type Ident,
  identFrom,
  isPunc,
  peekPastNewlines,
  quoteOptions,
  readBody,
  readIdent,
  readPropertyValue,
  skipNewlines,
  type Value,
} from "./common";

// `Metadata <Table|Column|TableGroup|Note|Ref|Dep> <name> { key: value … }`:
// custom properties for an element defined elsewhere, read the way
// `@dbml/core` reads them. The target kind is case-insensitive; the name is
// one to three dotted parts (`users`, `users.id`, `auth.users.id`), kept as
// written. Each body line is a one-word key and a value: a string, a signed
// number, a boolean, a color or `none`, as for a custom property. Whether the
// target exists (a `Ref` or `Dep` target must be a named one), how many parts
// its kind takes, and a key given twice are semantic checks.

export type MetadataTarget = "table" | "column" | "tableGroup" | "note" | "ref" | "dep";

export interface MetadataProperty {
  type: "property";
  key: Ident;
  value: Value;
  span: Span;
}

export interface Metadata {
  type: "metadata";
  target: MetadataTarget;
  /** The target's name, as written: one to three dotted parts. */
  name: Ident[];
  /** `[]` for an empty body. */
  items: MetadataProperty[];
  span: Span;
}

const TARGETS: Readonly<Record<string, MetadataTarget>> = {
  table: "table",
  column: "column",
  tablegroup: "tableGroup",
  note: "note",
  ref: "ref",
  dep: "dep",
};
const EXPECTED_TARGET = quoteOptions(['"Table"', '"Column"', '"TableGroup"', '"Note"', '"Ref"', '"Dep"']);

// One body line: a one-word key, `:` and a value; line breaks may come before
// and after the `:`.
const readProperty = (ctx: Ctx): MetadataProperty => {
  const start = ctx.position();
  if (ctx.peek()?.type !== "ident") fail(ctx, "a property");
  const key = identFrom(ctx.next()!);
  if (isPunc(peekPastNewlines(ctx), ":")) skipNewlines(ctx);
  if (!isPunc(ctx.peek(), ":")) fail(ctx, '":"');
  ctx.next();
  skipNewlines(ctx);
  const value = readPropertyValue(ctx);
  expectLineEnd(ctx, 'a new line or "}"');
  return { type: "property", key, value, span: ctx.spanFrom(start) };
};

export const metadataElement = defineElement("metadata", "Metadata", (ctx, start): Metadata => {
  skipNewlines(ctx);
  const word = ctx.peek();
  const target = word?.type === "ident" ? TARGETS[word.value] : undefined;
  if (target === undefined) return fail(ctx, EXPECTED_TARGET);
  ctx.next();
  skipNewlines(ctx);
  const name = [readIdent(ctx, "a name")];
  while (name.length < 3 && eatDot(ctx)) name.push(readIdent(ctx, "a name"));
  skipNewlines(ctx);
  if (!isPunc(ctx.peek(), "{")) fail(ctx, name.length < 3 ? '"." or "{"' : '"{"');
  const items = readBody(ctx, readProperty);
  return { type: "metadata", target, name, items, span: ctx.spanFrom(start) };
});
