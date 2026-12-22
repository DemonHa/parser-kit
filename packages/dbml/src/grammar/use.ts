import type { Position, Span } from "@parser-kit/core";
import {
  type Ctx,
  defineElement,
  type ElementEntry,
  expectWord,
  fail,
  type Ident,
  isPunc,
  isWord,
  ownEntry,
  peekPastNewlines,
  type QualifiedName,
  quoteOptions,
  readBody,
  readIdent,
  readQualifiedName,
  type StringValue,
  skipNewlines,
  stringFrom,
} from "./common";

// Imports from another file, as `@dbml/core` reads them:
//
//   use * from './base'
//   use { table users as u  enum status } from './base'
//   reuse * from './base'
//
// `use` makes the imported elements visible in this file; `reuse` also passes
// them on to files that import this one. A list holds one specifier per line:
// a kind (any case), a name (`users`, `auth.users`) and an optional alias. The
// path is a single-quoted string (`'…'` or `'''…'''`), kept as written:
// finding the file, and whether it defines what the list names, belong to
// loading and resolving, not to parsing. Line breaks may separate every part.

export type UseImportKind = "table" | "enum" | "tablePartial" | "note" | "schema" | "tableGroup";

export interface UseSpecifier {
  type: "specifier";
  importKind: UseImportKind;
  name: QualifiedName;
  alias: Ident | null;
  span: Span;
}

export interface Use {
  type: "use";
  /** `reuse`: the imports are passed on to files that import this one. */
  reexport: boolean;
  /** The listed imports, or `null` for `*`. */
  imports: UseSpecifier[] | null;
  path: StringValue;
  span: Span;
}

const KINDS: Readonly<Record<string, UseImportKind>> = {
  table: "table",
  enum: "enum",
  tablepartial: "tablePartial",
  note: "note",
  schema: "schema",
  tablegroup: "tableGroup",
};
const EXPECTED_KIND = quoteOptions(['"table"', '"enum"', '"tablepartial"', '"note"', '"schema"', '"tablegroup"']);

const readSpecifier = (ctx: Ctx): UseSpecifier => {
  const start = ctx.position();
  const word = ctx.peek();
  const importKind = word?.type === "ident" ? ownEntry(KINDS, word.value) : undefined;
  if (importKind === undefined) return fail(ctx, EXPECTED_KIND);
  ctx.next();
  skipNewlines(ctx);
  const name = readQualifiedName(ctx, "a name");
  let alias: Ident | null = null;
  // A line break may come before `as` too: no specifier starts with it.
  if (isWord(peekPastNewlines(ctx), "as")) {
    skipNewlines(ctx);
    ctx.next();
    skipNewlines(ctx);
    alias = readIdent(ctx, "an alias");
  }
  return { type: "specifier", importKind, name, alias, span: ctx.spanFrom(start) };
};

// A single-quoted string; a double-quoted one is a name, not a path.
const readPath = (ctx: Ctx): StringValue => {
  const token = ctx.peek();
  if (token?.type !== "string" && token?.type !== "blockString") return fail(ctx, "a path ('…')");
  return stringFrom(ctx.next()!);
};

const readUse =
  (reexport: boolean) =>
  (ctx: Ctx, start: Position): Use => {
    skipNewlines(ctx);
    let imports: UseSpecifier[] | null = null;
    if (isPunc(ctx.peek(), "*")) ctx.next();
    else if (isPunc(ctx.peek(), "{")) imports = readBody(ctx, readSpecifier);
    else fail(ctx, '"*" or "{"');
    skipNewlines(ctx);
    expectWord(ctx, "from", '"from"');
    skipNewlines(ctx);
    const path = readPath(ctx);
    return { type: "use", reexport, imports, path, span: ctx.spanFrom(start) };
  };

const SHAPE: Pick<ElementEntry<Use>, "nameOptional" | "importHeader"> = { nameOptional: true, importHeader: true };

export const useElement = defineElement("use", "use", readUse(false), SHAPE);
export const reuseElement = defineElement("reuse", "reuse", readUse(true), SHAPE);
