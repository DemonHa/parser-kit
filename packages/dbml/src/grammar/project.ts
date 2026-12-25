import type { Span } from "@parser-kit/core";
import {
  type Ctx,
  defineElement,
  describeToken,
  expectPunc,
  fail,
  type Ident,
  identFrom,
  isName,
  isPunc,
  readBody,
  readIdent,
  readString,
  type StringValue,
  skipNewlines,
} from "./common";
import { isNoteItem, type Note, noteItem } from "./note";

// `Project name { key: '…'  Note: '…' }`. The name is optional; a project
// takes no settings list, a property's key is a bare word and its value is a
// string.

export interface ProjectProperty {
  type: "property";
  key: Ident;
  value: StringValue;
  span: Span;
}

export interface Project {
  type: "project";
  name: Ident | null;
  items: (ProjectProperty | Note)[];
  span: Span;
}

// Keys `@dbml/core` reads as a nested element (`table: 'x'` is a Table with a
// simple body, which may not appear in a project): every element keyword but
// `note`, in any case.
export const ELEMENT_KEYS = new Set([
  "table",
  "ref",
  "dep",
  "project",
  "enum",
  "tablegroup",
  "tablepartial",
  "records",
  "diagramview",
  "metadata",
  "checks",
  "indexes",
]);

const readProjectItem = (ctx: Ctx): ProjectProperty | Note => {
  if (isNoteItem(ctx)) return ctx.parse(noteItem);
  const start = ctx.position();
  // The key is a bare word; a line break may come before the `:`.
  const token = ctx.peek();
  if (token?.type !== "ident") fail(ctx, "a property or a note");
  if (ELEMENT_KEYS.has(token.value)) {
    ctx.croak(`Expected a property or a note but found the element keyword ${describeToken(token)}`);
  }
  const key = identFrom(ctx.next()!);
  skipNewlines(ctx);
  expectPunc(ctx, ":");
  skipNewlines(ctx);
  const value = readString(ctx);
  return { type: "property", key, value, span: ctx.spanFrom(start) };
};

export const projectElement = defineElement(
  "project",
  "Project",
  (ctx, start): Project => {
    skipNewlines(ctx);
    const name = isName(ctx.peek()) ? readIdent(ctx) : null;
    skipNewlines(ctx);
    if (!isPunc(ctx.peek(), "{")) fail(ctx, name === null ? 'a name or "{"' : '"{"');
    const items = readBody(ctx, readProjectItem, false, true);
    return { type: "project", name, items, span: ctx.spanFrom(start) };
  },
  { nameOptional: true },
);
