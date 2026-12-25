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
  isWord,
  lowerKey,
  ownEntry,
  peekPastNewlines,
  quoteOptions,
  readBody,
  readColor,
  readIdent,
  readNone,
  readPropertyValue,
  readString,
  skipNewlines,
  type Value,
} from "./common";

// `Metadata <Table|Column|TableGroup|Note|Ref|Dep> <name> { key: value … }`:
// custom properties for an element defined elsewhere, read the way
// `@dbml/core` reads them. The target kind is case-insensitive; the name is
// one to three dotted parts (`users`, `users.id`, `auth.users.id`), kept as
// written. Each body line is a one-word key and a value: a string, a signed
// number, a boolean, a color or `none`, as for a custom property, except that
// a kind's known keys take one type, as in `@dbml/core` (see `KNOWN_KEYS`;
// their key is lowercased, like other known keys stored as properties).
// Whether the target exists (a `Ref` or `Dep` target must be a named one),
// how many parts its kind takes, a key given twice, and whether a color is
// valid hex are semantic checks.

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

export const TARGETS: Readonly<Record<string, MetadataTarget>> = {
  table: "table",
  column: "column",
  tablegroup: "tableGroup",
  note: "note",
  ref: "ref",
  dep: "dep",
};
type KnownValue = "string" | "color" | "color or none";

/** Each kind's known keys and the one type each takes; any other key is free. */
export const KNOWN_KEYS: Readonly<Record<MetadataTarget, Readonly<Record<string, KnownValue>>>> = {
  table: { note: "string", headercolor: "color" },
  column: { note: "string" },
  tableGroup: { note: "string", color: "color" },
  note: { color: "color or none" },
  ref: { note: "string", color: "color" },
  dep: { note: "string", color: "color" },
};

const readKnownValue = (ctx: Ctx, type: KnownValue): Value => {
  if (type === "string") return readString(ctx);
  if (type === "color or none" && isWord(ctx.peek(), "none")) return readNone(ctx);
  if (ctx.peek()?.type !== "color") fail(ctx, type === "color" ? "a color" : 'a color or "none"');
  return readColor(ctx);
};

const EXPECTED_TARGET = quoteOptions(['"Table"', '"Column"', '"TableGroup"', '"Note"', '"Ref"', '"Dep"']);

// One body line: a one-word key, `:` and a value; line breaks may come before
// and after the `:`.
const readProperty = (ctx: Ctx, target: MetadataTarget): MetadataProperty => {
  const start = ctx.position();
  if (ctx.peek()?.type !== "ident") fail(ctx, "a property");
  const word = identFrom(ctx.next()!);
  const known = ownEntry(KNOWN_KEYS[target], word.value.toLowerCase());
  const key = known === undefined ? word : lowerKey(word);
  if (isPunc(peekPastNewlines(ctx), ":")) skipNewlines(ctx);
  if (!isPunc(ctx.peek(), ":")) fail(ctx, '":"');
  ctx.next();
  skipNewlines(ctx);
  const value = known === undefined ? readPropertyValue(ctx) : readKnownValue(ctx, known);
  expectLineEnd(ctx, 'a new line or "}"');
  return { type: "property", key, value, span: ctx.spanFrom(start) };
};

export const metadataElement = defineElement("metadata", "Metadata", (ctx, start): Metadata => {
  skipNewlines(ctx);
  const word = ctx.peek();
  const target = word?.type === "ident" ? ownEntry(TARGETS, word.value) : undefined;
  if (target === undefined) return fail(ctx, EXPECTED_TARGET);
  ctx.next();
  skipNewlines(ctx);
  const name = [readIdent(ctx, "a name")];
  while (name.length < 3 && eatDot(ctx)) name.push(readIdent(ctx, "a name"));
  skipNewlines(ctx);
  if (!isPunc(ctx.peek(), "{")) fail(ctx, name.length < 3 ? '"." or "{"' : '"{"');
  const items = readBody(ctx, (body) => readProperty(body, target), false, true);
  return { type: "metadata", target, name, items, span: ctx.spanFrom(start) };
});
