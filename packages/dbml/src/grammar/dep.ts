import type { Position, Span } from "@parser-kit/core";
import {
  atNumber,
  type Ctx,
  colorSetting,
  defineElement,
  eatDot,
  expectLineEnd,
  fail,
  type Ident,
  identFrom,
  isBooleanWord,
  isName,
  isPunc,
  isString,
  isWord,
  lookAhead,
  lowerKey,
  noteSetting,
  peekPastNewlines,
  quoteOptions,
  readBody,
  readBoolean,
  readColor,
  readHeaderSettings,
  readIdent,
  readNumber,
  readOptionalSettings,
  type Setting,
  type SettingsSpec,
  skipNewlines,
  stringFrom,
  type Value,
} from "./common";
import { isNoteItem, type Note, noteItem } from "./note";

// Data lineage, `Dep`: what each table or column is derived from. Three forms,
// read the way `@dbml/core` reads them:
//
//   Dep name [settings]: upstream -> downstream [settings]   (short)
//   Dep name [settings] { a -> b [settings]  note: '…'  key: value }   (long)
//   Table t [dep: <- source] { c int [dep: -> target] }   (inline settings)
//
// The name and the header list are optional. `->` points from upstream to
// downstream and `<-` from downstream to upstream; each is one token. An
// endpoint is one to three dotted names, kept as written: `a.b` may be
// `schema.table` or `table.column`, which only name resolution can tell. Which
// edges a block may hold (one downstream table) and duplicate edges are
// semantic checks, not parse errors.

/** A Dep endpoint as written: one to three dotted names (`t`, `t.c`, `s.t`, `s.t.c`). */
export interface DepEndpoint {
  path: Ident[];
  span: Span;
}

/** One `from -> to` or `from <- to` edge, with its own settings list. */
export interface DepEdge {
  type: "edge";
  from: DepEndpoint;
  arrow: "->" | "<-";
  to: DepEndpoint;
  settings: Setting[];
  span: Span;
}

/**
 * A `key: value` line in a Dep body (`materialized: 'table'`). The known key
 * `color` is lowercased, like the other known keys stored as properties.
 */
export interface DepProperty {
  type: "property";
  key: Ident;
  value: Value;
  span: Span;
}

export type DepItem = DepEdge | Note | DepProperty;

export interface Dep {
  type: "dep";
  name: Ident | null;
  form: "short" | "long";
  /** The header list, before `:` or `{`. */
  settings: Setting[];
  /** The short form: its one edge; the long form: its body lines. */
  items: DepItem[];
  span: Span;
}

const ARROW_DISPLAY = '"->" or "<-"';
const isArrow = (ctx: Ctx): boolean => isPunc(ctx.peek(), "->") || isPunc(ctx.peek(), "<-");

const readArrow = (ctx: Ctx): DepEdge["arrow"] => {
  if (!isArrow(ctx)) fail(ctx, ARROW_DISPLAY);
  return ctx.next()!.value as DepEdge["arrow"];
};

/** One to three dotted names; line breaks may surround the dots. */
export const readDepEndpoint = (ctx: Ctx): DepEndpoint => {
  const path = [readIdent(ctx, "a table or column name")];
  while (path.length < 3 && eatDot(ctx)) path.push(readIdent(ctx, "a table or column name"));
  return { path, span: { start: path[0]!.span.start, end: path[path.length - 1]!.span.end } };
};

/**
 * A custom value in a Dep's settings or body: as elsewhere a string, a signed
 * number, a boolean or a color, and here also `null` or bare words
 * (`materialized: table`, `owner: data team`), which `@dbml/core` takes in a
 * Dep and nowhere else. Several words are one value, joined by single spaces,
 * as core keeps them; a line break ends a body value (inside a list it is a
 * space).
 */
const readDepValue = (ctx: Ctx): Value => {
  const token = ctx.peek();
  if (isString(token)) return stringFrom(ctx.next()!);
  if (atNumber(ctx)) return readNumber(ctx);
  if (token?.type === "color") return readColor(ctx);
  // `true`, `false` or `null` alone is a literal; followed by a word, it starts a run of words.
  const alone = lookAhead(ctx, 1)?.type !== "ident";
  if (alone && isBooleanWord(token)) return readBoolean(ctx);
  if (alone && isWord(token, "null")) return { kind: "null", span: { ...ctx.next()!.position } };
  if (token?.type === "ident") {
    const words = [identFrom(ctx.next()!)];
    while (ctx.peek()?.type === "ident") words.push(identFrom(ctx.next()!));
    const span = { start: words[0]!.span.start, end: words[words.length - 1]!.span.end };
    const value: Ident = { value: words.map((word) => word.value).join(" "), span };
    return { kind: "identifier", value, span };
  }
  return fail(ctx, 'a string, a number, a boolean, a color, "null" or a name');
};

/** What a Dep's settings lists accept, in the header and after an edge. */
export const DEP_SETTINGS: SettingsSpec = {
  display: "a Dep setting",
  flags: {},
  values: { note: noteSetting, color: colorSetting },
  custom: true,
  customValue: readDepValue,
};

/** The `dep: <- source` / `dep: -> target` table and column setting; the key and `:` are already read. */
export const depSetting = (ctx: Ctx, _key: Ident, start: Position): Setting => {
  const arrow = readArrow(ctx);
  const target = readDepEndpoint(ctx);
  return { kind: "dep", arrow, target, span: ctx.spanFrom(start) };
};

// `from arrow to [settings]`. The short form lets the arrow sit on either side
// of a line break; inside a body only a break after it is allowed, as in
// `@dbml/core`. The settings start on the `to` endpoint's line.
const readEdge = (ctx: Ctx, form: Dep["form"]): { edge: DepEdge; hasSettings: boolean } => {
  const start = ctx.position();
  const from = readDepEndpoint(ctx);
  if (form === "short") skipNewlines(ctx);
  const arrow = readArrow(ctx);
  skipNewlines(ctx);
  const to = readDepEndpoint(ctx);
  const hasSettings = isPunc(ctx.peek(), "[");
  const settings = readOptionalSettings(ctx, DEP_SETTINGS);
  return { edge: { type: "edge", from, arrow, to, settings, span: ctx.spanFrom(start) }, hasSettings };
};

// One body line: a note, a `key: value` property (a one-word key), or an edge.
const readDepItem = (ctx: Ctx): DepItem => {
  if (isNoteItem(ctx)) return ctx.parse(noteItem);
  // A one-word key; line breaks may come before and after its `:`.
  if (ctx.peek()?.type === "ident" && isPunc(peekPastNewlines(ctx, 1), ":")) {
    const start = ctx.position();
    const word = identFrom(ctx.next()!);
    skipNewlines(ctx);
    ctx.next();
    skipNewlines(ctx);
    const color = word.value.toLowerCase() === "color";
    const key = color ? lowerKey(word) : word;
    const value = color ? readColor(ctx) : readDepValue(ctx);
    return { type: "property", key, value, span: ctx.spanFrom(start) };
  }
  if (!isName(ctx.peek())) fail(ctx, "an edge, a note or a property");
  const { edge, hasSettings } = readEdge(ctx, "long");
  if (!hasSettings) expectLineEnd(ctx, '"[", a new line or "}"');
  return edge;
};

export const depElement = defineElement(
  "dep",
  "Dep",
  (ctx, start): Dep => {
    skipNewlines(ctx);
    const name = isName(ctx.peek()) ? readIdent(ctx) : null;
    const { settings, hasSettings, settingsAllowed, openSwallowed } = readHeaderSettings(ctx, DEP_SETTINGS);
    if (!openSwallowed && isPunc(ctx.peek(), ":")) {
      ctx.next();
      skipNewlines(ctx);
      const { edge, hasSettings: edgeSettings } = readEdge(ctx, "short");
      expectLineEnd(ctx, edgeSettings ? "a new line" : '"[" or a new line');
      return { type: "dep", name, form: "short", settings, items: [edge], span: ctx.spanFrom(start) };
    }
    if (!openSwallowed && !isPunc(ctx.peek(), "{")) {
      const options = [name === null && !hasSettings && "a name", settingsAllowed && '"["', '":"', '"{"'];
      fail(ctx, quoteOptions(options.filter((option): option is string => option !== false)));
    }
    const items = readBody(ctx, readDepItem, openSwallowed, true);
    return { type: "dep", name, form: "long", settings, items, span: ctx.spanFrom(start) };
  },
  { colonHeader: true, nameOptional: true },
);
