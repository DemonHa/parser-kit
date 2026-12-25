import type { Span } from "@parser-kit/core";
import {
  type Ctx,
  defineElement,
  expectLineEnd,
  expectSpace,
  fail,
  type Ident,
  isPunc,
  ownEntry,
  type QualifiedName,
  quoteOptions,
  readBody,
  readIdent,
  readQualifiedName,
  skipNewlines,
} from "./common";

// `DiagramView name { Tables { … }  Notes { … }  TableGroups { … }  Schemas { … } }`:
// a named view of the diagram. Each block lists what the view shows, one name
// per line, or `*` for everything in that category; a `*` line in the view's
// own body shows everything; a view may be empty (`DiagramView v {}`). Block
// keywords are case-insensitive. Whether the names exist, and a name listed
// twice, are semantic checks; a block given twice is allowed, as in
// `@dbml/core`.

export type DiagramViewCategory = "tables" | "notes" | "tableGroups" | "schemas";

/** `*` (everything in the category), or one name. */
export type DiagramViewEntry = { type: "all"; span: Span } | { type: "name"; name: QualifiedName; span: Span };

export interface DiagramViewBlock {
  type: "block";
  category: DiagramViewCategory;
  /** `[]` for an empty block (`Tables { }`). */
  entries: DiagramViewEntry[];
  span: Span;
}

export interface DiagramView {
  type: "diagramView";
  name: Ident;
  /** The view's body lines: its blocks, and `{ type: "all" }` for a `*` line, which shows everything. */
  blocks: (DiagramViewBlock | Extract<DiagramViewEntry, { type: "all" }>)[];
  span: Span;
}

export const CATEGORIES: Readonly<Record<string, DiagramViewCategory>> = {
  tables: "tables",
  notes: "notes",
  tablegroups: "tableGroups",
  schemas: "schemas",
};
const EXPECTED_BLOCK = quoteOptions(['"Tables"', '"Notes"', '"TableGroups"', '"Schemas"', '"*"']);

// One line of a block: `*` or a name (`t`, `s.t`).
const readEntry = (ctx: Ctx): DiagramViewEntry => {
  if (isPunc(ctx.peek(), "*")) return { type: "all", span: { ...ctx.next()!.position } };
  const name = readQualifiedName(ctx, 'a name or "*"');
  expectLineEnd(ctx, 'a new line or "}"');
  return { type: "name", name, span: name.span };
};

// One line of the view's body: `*`, or a category keyword and its block, whose
// `{` is on the keyword's line, as in `@dbml/core`.
const readBlock = (ctx: Ctx): DiagramView["blocks"][number] => {
  if (isPunc(ctx.peek(), "*")) return { type: "all", span: { ...ctx.next()!.position } };
  const token = ctx.peek();
  const category = token?.type === "ident" ? ownEntry(CATEGORIES, token.value) : undefined;
  if (category === undefined) return fail(ctx, EXPECTED_BLOCK);
  const start = ctx.position();
  ctx.next();
  if (!isPunc(ctx.peek(), "{")) fail(ctx, '"{"');
  expectSpace(ctx);
  const entries = readBody(ctx, readEntry);
  return { type: "block", category, entries, span: ctx.spanFrom(start) };
};

export const diagramViewElement = defineElement("diagramview", "DiagramView", (ctx, start): DiagramView => {
  skipNewlines(ctx);
  const name = readIdent(ctx, "a DiagramView name");
  skipNewlines(ctx);
  if (!isPunc(ctx.peek(), "{")) fail(ctx, '"{"');
  const blocks = readBody(ctx, readBlock);
  return { type: "diagramView", name, blocks, span: ctx.spanFrom(start) };
});
