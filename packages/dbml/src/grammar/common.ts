import {
  custom,
  describeFound,
  type ParseContext,
  type Position,
  quoteList,
  type Rule,
  type Span,
  type Token,
} from "@parser-kit/core";
import { type DbmlTokenType, dedentNote, isRestoredBreak, rawName } from "../lexer";
import type { DepEndpoint } from "./dep";
import {
  bodyCutShort,
  report,
  reportBodyEnd,
  skipLine,
  skipSetting,
  startsElementInBody,
  wasReported,
} from "./recovery";
import type { Endpoint, Relation } from "./ref";

// The rules every construct shares: names, values, the settings framework and
// the body combinator. They are plain functions over the parse context, called
// from the `custom()` rules of each construct; keyword-or-name decisions are
// made by looking at tokens, never by backtracking.

export type TT = DbmlTokenType;
export type Ctx = ParseContext<TT>;
type Tok = Token<TT>;

// --- AST: names and values ---

/** A name as written: an identifier keeps its case, a quoted one is decoded and flagged. */
export interface Ident {
  value: string;
  quoted?: true;
  span: Span;
}

/** `schema.name` or `name`. */
export interface QualifiedName {
  schema: Ident | null;
  name: Ident;
  span: Span;
}

/**
 * `'…'`, `'''…'''` (`multiline`) or, where `@dbml/core` takes one as a string,
 * double-quoted text (`doubleQuoted`); decoded.
 */
export interface StringValue {
  kind: "string";
  value: string;
  multiline?: true;
  doubleQuoted?: true;
  span: Span;
}

/**
 * A number, any sign folded in. `raw` is the sign (if any) followed by the
 * literal as written, without any space between them, whenever that isn't
 * exactly what `String(value)` gives back for a safe integer: `1.50`, `1e2`,
 * `5.`, `007`, `+1`, `-0`.
 */
export interface NumberValue {
  kind: "number";
  value: number;
  raw?: string;
  span: Span;
}

export interface BooleanValue {
  kind: "boolean";
  value: boolean;
  span: Span;
}

export interface NullValue {
  kind: "null";
  span: Span;
}

/** A backtick expression; `value` is the raw text between the backticks. */
export interface ExpressionValue {
  kind: "expression";
  value: string;
  span: Span;
}

/** A color literal, `#` included (`#3498DB`). Whether it is valid hex is not checked. */
export interface ColorValue {
  kind: "color";
  value: string;
  span: Span;
}

/** A bare or quoted name used as a value (`varchar(MAX)`). */
export interface IdentifierValue {
  kind: "identifier";
  value: Ident;
  span: Span;
}

/** A reference to an enum value, `enum.value` or `schema.enum.value`. */
export interface EnumConstant {
  kind: "enumConstant";
  path: Ident[];
  span: Span;
}

export type Value =
  | StringValue
  | NumberValue
  | BooleanValue
  | NullValue
  | ExpressionValue
  | ColorValue
  | IdentifierValue
  | EnumConstant;

// --- Token helpers ---

export const isPunc = (token: Tok | null, value: string): boolean =>
  token !== null && token.type === "punc" && token.value === value;

/** An identifier token spelling `word` in any case (the parse stream folds identifiers). */
export const isWord = (token: Tok | null, word: string): boolean =>
  token !== null && token.type === "ident" && token.value === word;

export const isName = (token: Tok | null): boolean =>
  token !== null && (token.type === "ident" || token.type === "qident");

export const isNewline = (token: Tok | null): boolean => isPunc(token, "\n");

/** True at a line break, the end of input or a body's `}`: where a line may end. */
export const atLineEnd = (ctx: Ctx): boolean => {
  // Through `lookAhead`, so that under `diagnose` a lexer error right after a
  // complete item is recorded and the item kept.
  const token = lookAhead(ctx, 0);
  return token === null || isNewline(token) || isPunc(token, "}");
};

/**
 * The token `n` past the cursor, like `ctx.peekAhead`. Lexing is lazy, so
 * looking ahead can raise a later token's lexer error; under `diagnose` that
 * error is recorded and the lookahead sees the end of the input there, so the
 * item being read can still end before it and be kept.
 */
export const lookAhead = (ctx: Ctx, n: number): Tok | null => {
  try {
    return ctx.peekAhead(n);
  } catch (error) {
    if (!report(ctx, error)) throw error;
    return null;
  }
};

/** The first token after any line breaks `from` tokens past the cursor, without consuming anything. */
export const peekPastNewlines = (ctx: Ctx, from = 0): Tok | null => {
  let n = from;
  while (isNewline(lookAhead(ctx, n))) n++;
  return lookAhead(ctx, n);
};

/**
 * `record[key]`, but only for the record's own keys: a word from the input
 * such as `constructor` or `__proto__` must not find `Object.prototype`'s
 * members in a lookup table.
 */
export const ownEntry = <T>(record: Readonly<Record<string, T>>, key: string): T | undefined =>
  Object.hasOwn(record, key) ? record[key] : undefined;

/** Join already-rendered options: `"a"`, `"a" or "b"`, `"a", "b" or "c"`. */
export const quoteOptions = (options: readonly string[]): string =>
  options.length <= 1 ? (options[0] ?? "") : `${options.slice(0, -1).join(", ")} or ${options[options.length - 1]}`;

export const skipNewlines = (ctx: Ctx): void => {
  while (isNewline(ctx.peek())) ctx.next();
};

/**
 * Consume the `.` of a dotted name if one comes next. Line breaks may sit on
 * either side of it, as in `@dbml/core` (`s\n.t` is `s.t`).
 */
export const eatDot = (ctx: Ctx): boolean => {
  if (!isPunc(peekPastNewlines(ctx), ".")) return false;
  skipNewlines(ctx);
  ctx.next();
  skipNewlines(ctx);
  return true;
};

/**
 * Fail unless whitespace separates the next token from the last one:
 * `@dbml/core` rejects `"id"int`, `int(1)pk` and a settings list glued to a
 * name (`Table a[note: 'x']`).
 */
export const expectSpace = (ctx: Ctx): void => {
  // A line break token ends at column 0 of the next line, where only a token
  // after the break can start: that is not a glued token.
  const end = ctx.lastEnd();
  if (end.col !== 0 && touches(end, ctx.peek())) fail(ctx, "a space");
};

/**
 * What turned up, for an error message: like core's `describeFound`, but an
 * identifier is shown as written, and a string, a quoted identifier or an
 * expression by its kind (its decoded text could pass for something else).
 */
export const describeToken = (token: Tok | null): string => {
  if (token === null) return describeFound(token);
  switch (token.type) {
    case "ident":
      return `"${rawName(token)}"`;
    case "string":
    case "blockString":
      return "a string";
    case "expression":
      return "an expression";
    case "qident":
      return "a quoted identifier";
    default:
      return describeFound(token);
  }
};

/** Fail with the core-style `Expected X but found Y`, pointing at the next token. */
export function fail(ctx: Ctx, expected: string): never {
  return ctx.croak(`Expected ${expected} but found ${describeToken(ctx.peek())}`);
}

export const expectPunc = (ctx: Ctx, value: string, expected = quoteList(value)): Tok => {
  if (!isPunc(ctx.peek(), value)) fail(ctx, expected);
  return ctx.next()!;
};

export const expectWord = (ctx: Ctx, word: string, expected = quoteList(word)): Tok => {
  if (!isWord(ctx.peek(), word)) fail(ctx, expected);
  return ctx.next()!;
};

/** Two tokens touch when nothing, not even a space, separates them. */
export const touches = (end: Position, token: Tok | null): boolean =>
  token !== null && token.position.start.row === end.row && token.position.start.col === end.col;

/**
 * True when a line break directly follows the last token (nothing, not even a
 * space, between them) and the next line, past any blank ones, opens with
 * `[`: `@dbml/core` then binds that `[` to the token before the break (a
 * column type's array suffix, an index column's sort order). Two cases differ
 * from `@dbml/core`, which also binds across a `\r` (CRLF) or a comment glued
 * to the token (`id// c`, or a block comment): the parse stream has dropped
 * both, so their break no longer touches the token.
 */
export const bracketOnLaterLine = (ctx: Ctx): boolean =>
  isNewline(ctx.peek()) && touches(ctx.lastEnd(), ctx.peek()) && isPunc(peekPastNewlines(ctx), "[");

/**
 * `fail`, except that under `diagnose` the error is only recorded and the
 * caller carries on. For junk after a complete item: the item is kept, and the
 * enclosing body or the top level skips the junk, whose error there starts at
 * the same token and so isn't recorded again.
 */
export const failAfterItem = (ctx: Ctx, expected: string): void => {
  try {
    fail(ctx, expected);
  } catch (error) {
    if (!report(ctx, error)) throw error;
  }
};

/**
 * A line's content is over: the next token must end it (a line break, `}` or
 * the end of input). Under `diagnose`, what was read is kept (`failAfterItem`).
 */
export const expectLineEnd = (ctx: Ctx, expected = "a new line"): void => {
  if (!atLineEnd(ctx)) failAfterItem(ctx, expected);
};

// --- Names ---

export const identFrom = (token: Tok): Ident =>
  token.type === "qident"
    ? { value: token.value, quoted: true, span: { ...token.position } }
    : { value: rawName(token), span: { ...token.position } };

/** An identifier or a quoted identifier. */
export const readIdent = (ctx: Ctx, expected = "a name"): Ident => {
  if (!isName(ctx.peek())) fail(ctx, expected);
  return identFrom(ctx.next()!);
};

/** `name` or `schema.name`. */
export const readQualifiedName = (ctx: Ctx, expected = "a name"): QualifiedName => {
  const first = readIdent(ctx, expected);
  if (!eatDot(ctx)) return { schema: null, name: first, span: first.span };
  const name = readIdent(ctx);
  return { schema: first, name, span: { start: first.span.start, end: name.span.end } };
};

/** An optional `as alias` after a table or enum name. */
export const readAlias = (ctx: Ctx): Ident | null => {
  if (!isWord(ctx.peek(), "as")) return null;
  ctx.next();
  skipNewlines(ctx);
  return readIdent(ctx, "an alias");
};

// --- Values ---

export const stringFrom = (token: Tok): StringValue => ({
  kind: "string",
  value: token.value,
  ...(token.type === "blockString" && { multiline: true as const }),
  ...(token.type === "qident" && { doubleQuoted: true as const }),
  span: { ...token.position },
});

/**
 * A string token. `@dbml/core` also reads double-quoted text as a string
 * wherever a string value is expected, so a `qident` counts here too.
 */
export const isString = (token: Tok | null): boolean =>
  token !== null && (token.type === "string" || token.type === "blockString" || token.type === "qident");

/** A backtick expression. */
export const readExpression = (ctx: Ctx): ExpressionValue => {
  const token = ctx.peek();
  if (token?.type !== "expression") return fail(ctx, "an expression");
  ctx.next();
  return { kind: "expression", value: token.value, span: { ...token.position } };
};

export const readString = (ctx: Ctx, expected = "a string"): StringValue => {
  if (!isString(ctx.peek())) fail(ctx, expected);
  return stringFrom(ctx.next()!);
};

/** A note's text: a string, dedented the way `@dbml/core` dedents notes. */
export const readNoteString = (ctx: Ctx): StringValue => {
  const value = readString(ctx);
  return { ...value, value: dedentNote(value.value) };
};

/** True when a number, or a sign that a number may follow, is next. */
export const atNumber = (ctx: Ctx): boolean => {
  const token = ctx.peek();
  return token !== null && (token.type === "number" || isPunc(token, "-") || isPunc(token, "+"));
};

/**
 * A number with an optional leading `-` or `+` (spaces may separate the sign,
 * and line breaks too with `breaksAfterSign`).
 */
export const readNumber = (ctx: Ctx, breaksAfterSign = false): NumberValue => {
  const start = ctx.position();
  let sign = "";
  if (isPunc(ctx.peek(), "-") || isPunc(ctx.peek(), "+")) {
    sign = ctx.next()!.value;
    if (breaksAfterSign) skipNewlines(ctx);
  }
  if (ctx.peek()?.type !== "number") fail(ctx, "a number");
  const text = ctx.next()!.value;
  const magnitude = Number(text);
  const value = sign === "-" ? -magnitude : magnitude;
  const written = sign + text;
  const exact = Number.isSafeInteger(value) && written === String(value);
  return { kind: "number", value, ...(!exact && { raw: written }), span: ctx.spanFrom(start) };
};

/** True when an enum value (`enum.value`, `schema.enum.value`) comes next: a name, then a dot. */
export const atEnumConstant = (ctx: Ctx): boolean => isName(ctx.peek()) && isPunc(peekPastNewlines(ctx, 1), ".");

/** An enum value, `enum.value` or `schema.enum.value`; line breaks may surround the dots. */
export const readEnumConstant = (ctx: Ctx): EnumConstant => {
  const path = [readIdent(ctx)];
  while (path.length < 3 && eatDot(ctx)) {
    path.push(readIdent(ctx, "an enum value"));
  }
  return { kind: "enumConstant", path, span: ctx.spanFrom(path[0]!.span.start) };
};

export const isBooleanWord = (token: Tok | null): boolean => isWord(token, "true") || isWord(token, "false");

export const readBoolean = (ctx: Ctx): BooleanValue => {
  const token = ctx.next()!;
  return { kind: "boolean", value: token.value === "true", span: { ...token.position } };
};

export const readColor = (ctx: Ctx): ColorValue => {
  if (ctx.peek()?.type !== "color") fail(ctx, "a color");
  const token = ctx.next()!;
  return { kind: "color", value: token.value, span: { ...token.position } };
};

/** The word `none` (any case): `@dbml/core` takes it as a custom property value and as a sticky note's `color`. */
export const readNone = (ctx: Ctx): IdentifierValue => {
  const value = identFrom(ctx.next()!);
  return { kind: "identifier", value, span: value.span };
};

/** What a custom property may hold: a string, a number, a boolean, a color or `none`. */
export const readPropertyValue = (ctx: Ctx): Value => {
  const token = ctx.peek();
  if (isString(token)) return stringFrom(ctx.next()!);
  if (atNumber(ctx)) return readNumber(ctx);
  if (isBooleanWord(token)) return readBoolean(ctx);
  if (token?.type === "color") return readColor(ctx);
  if (isWord(token, "none")) return readNone(ctx);
  return fail(ctx, 'a string, a number, a boolean, a color or "none"');
};

// --- Settings ---

/** `[ … ]` items, in source order, duplicates kept. */
export type Setting =
  | { kind: "pk"; spelling: "pk" | "primary key"; bare?: true; span: Span }
  | { kind: "null"; not: boolean; span: Span }
  | { kind: "unique"; bare?: true; span: Span }
  | { kind: "increment" | "inactive"; span: Span }
  | { kind: "example"; span: Span }
  | { kind: "default"; value: Value; span: Span }
  | { kind: "note"; value: StringValue; span: Span }
  | { kind: "ref"; relation: Relation; target: Endpoint; span: Span }
  | { kind: "dep"; arrow: "->" | "<-"; target: DepEndpoint; span: Span }
  | {
      kind: "action";
      on: "delete" | "update";
      action: "cascade" | "restrict" | "set null" | "set default" | "no action";
      span: Span;
    }
  | { kind: "property"; key: Ident; value: Value; span: Span }
  | { kind: "check"; expression: ExpressionValue; span: Span };

/**
 * What one context accepts inside `[ … ]`. `flags` are settings without a
 * value, keyed by their lowercase words (`"primary key"`); `values` are
 * `key: value` settings keyed by their lowercase key. With `custom`, any other
 * `key: value` is a `property` (custom properties: a key of one or more words
 * and a string, number, boolean, color or `none` value).
 */
export interface SettingsSpec {
  /** What one setting of this context is called in error messages (`a column setting`). */
  display: string;
  flags: Readonly<Record<string, (span: Span) => Setting>>;
  values: Readonly<Record<string, (ctx: Ctx, key: Ident, start: Position) => Setting>>;
  custom: boolean;
  /** How a custom property's value is read; `readPropertyValue` unless a context takes more. */
  customValue?: (ctx: Ctx) => Value;
}

/** The key of a known `key: value` setting stored as a property, lowercased like the other known keys. */
export const lowerKey = (key: Ident): Ident => ({ ...key, value: key.value.toLowerCase() });

/** A known `key: color` setting (`headercolor`, `color`): a property with a lowercase key. */
export const colorSetting = (ctx: Ctx, key: Ident, start: Position): Setting => {
  const value = readColor(ctx);
  return { kind: "property", key: lowerKey(key), value, span: ctx.spanFrom(start) };
};

export const noteSetting = (ctx: Ctx, _key: Ident, start: Position): Setting => {
  const value = readNoteString(ctx);
  return { kind: "note", value, span: ctx.spanFrom(start) };
};

// One setting: the words of its key, then either nothing (a flag) or `:` and a
// value. The key's words decide which it is.
const readSetting = (ctx: Ctx, spec: SettingsSpec): Setting => {
  const start = ctx.position();
  if (ctx.peek()?.type !== "ident") fail(ctx, spec.display);
  const words: Tok[] = [];
  while (ctx.peek()?.type === "ident") words.push(ctx.next()!);
  const folded = words.map((word) => word.value).join(" ");
  const key: Ident = {
    value: words.map(rawName).join(" "),
    span: { start: words[0]!.position.start, end: words[words.length - 1]!.position.end },
  };
  const unknownKey = (): never => {
    const names = [...Object.keys(spec.flags), ...Object.keys(spec.values)];
    return ctx.croak(`Expected ${quoteList(names)} but found "${key.value}"`, key.span.start, key.span.end);
  };
  if (!isPunc(ctx.peek(), ":")) {
    const flag = ownEntry(spec.flags, folded);
    if (flag !== undefined) return flag(ctx.spanFrom(start));
    if (spec.custom) return fail(ctx, '":"');
    // Without custom keys, words after a known key can only be a missing
    // comma (after a flag, `pk unique`) or colon (after a valued key, `note x`):
    // point at the first word after it.
    for (let n = words.length - 1; n > 0; n--) {
      const prefix = words
        .slice(0, n)
        .map((word) => word.value)
        .join(" ");
      const missing =
        ownEntry(spec.flags, prefix) !== undefined
          ? '"," or "]"'
          : ownEntry(spec.values, prefix) !== undefined
            ? '":"'
            : null;
      if (missing !== null) {
        const next = words[n]!;
        return ctx.croak(
          `Expected ${missing} but found ${describeToken(next)}`,
          next.position.start,
          next.position.end,
        );
      }
    }
    return ownEntry(spec.values, folded) !== undefined ? fail(ctx, '":"') : unknownKey();
  }
  if (ownEntry(spec.flags, folded) !== undefined) fail(ctx, '"," or "]"');
  ctx.next();
  const known = ownEntry(spec.values, folded);
  if (known !== undefined) return known(ctx, key, start);
  if (!spec.custom) return unknownKey();
  const value = (spec.customValue ?? readPropertyValue)(ctx);
  return { kind: "property", key, value, span: ctx.spanFrom(start) };
};

/**
 * A settings list, `[a, b: c]`. It may be empty and may span lines (the lexer
 * drops newlines inside brackets), but takes no stray or trailing comma. Under
 * `diagnose`, a bad setting is dropped and the list resumes at its next `,` or
 * `]`; a list left open ends where the skip stopped.
 */
export const readSettings = (ctx: Ctx, spec: SettingsSpec): Setting[] => {
  expectPunc(ctx, "[");
  const settings: Setting[] = [];
  if (isPunc(ctx.peek(), "]")) {
    ctx.next();
    return settings;
  }
  for (;;) {
    try {
      settings.push(readSetting(ctx, spec));
      if (isPunc(ctx.peek(), "]")) {
        ctx.next();
        return settings;
      }
      expectPunc(ctx, ",", '"," or "]"');
    } catch (error) {
      if (!report(ctx, error)) throw error;
      const stop = skipSetting(ctx);
      if (stop === null) return settings;
      ctx.next();
      if (stop === "]") return settings;
    }
  }
};

/** A settings list if one comes next, else `[]`. */
export const readOptionalSettings = (ctx: Ctx, spec: SettingsSpec): Setting[] => {
  if (!isPunc(ctx.peek(), "[")) return [];
  expectSpace(ctx);
  return readSettings(ctx, spec);
};

/**
 * The settings list of an element header, if one comes next, and the line
 * breaks before its `{`. `@dbml/core` reads a `[` after a line break that
 * directly follows the name as part of that name, so the list may start on a
 * later line only when a space or a comment ends the name's line. (The lexer
 * drops a `\r` like a space, so a CRLF line ending counts as one here;
 * `@dbml/core` does not count it.) `settingsAllowed` says whether a `[` could
 * still have come where the cursor stops, for the caller's error message.
 * `openSwallowed` is for `diagnose`: a string left open in the list ran to
 * the line's end, taking any `{` with it, so the body is read as if opened.
 */
export const readHeaderSettings = (
  ctx: Ctx,
  spec: SettingsSpec,
): { settings: Setting[]; hasSettings: boolean; settingsAllowed: boolean; openSwallowed: boolean } => {
  const spacedBreak = isNewline(ctx.peek()) && !touches(ctx.lastEnd(), ctx.peek());
  if (spacedBreak && isPunc(peekPastNewlines(ctx), "[")) skipNewlines(ctx);
  const hasSettings = isPunc(ctx.peek(), "[");
  const settings = readOptionalSettings(ctx, spec);
  const settingsAllowed = !hasSettings && (spacedBreak || !isNewline(ctx.peek()));
  const restored = isRestoredBreak(ctx.peek());
  skipNewlines(ctx);
  // Only this header's own list can have taken its `{`; a restored break may
  // also come from a list left open in an earlier element.
  const openSwallowed = hasSettings && restored && !isPunc(ctx.peek(), "{");
  return { settings, hasSettings, settingsAllowed, openSwallowed };
};

/**
 * The cursor is at the start of a line (past a line break an inner body
 * skipped) that starts an element.
 */
const endedAtElement = (ctx: Ctx, keyed: boolean): boolean => {
  const token = ctx.peek();
  const end = ctx.lastEnd();
  return (
    token !== null && (end.col === 0 || token.position.start.row > end.row) && startsElementInBody(ctx, token, keyed)
  );
};

// --- Bodies ---

/**
 * A `{ … }` body of line items: blank lines may appear anywhere, each item
 * ends at a line break, and the close may follow the last item on its line,
 * so a whole body may sit on one line (`Table a { id int }`). Reaching the end
 * of input before `}` fails. `item` reads one item and leaves the cursor at its
 * line's end. Under `diagnose`, a bad line is dropped and the body resumes on
 * the next one, and a body still open at the end of the input ends there;
 * with `openSwallowed` (see `readHeaderSettings`) there is no `{` to read.
 * A line that starts an element ends the body with a missing-`}` error (see
 * `startsElementInBody`); `keyed` is for bodies of `key: value` lines, where
 * only a `{` header counts.
 */
export const readBody = <T>(ctx: Ctx, item: (ctx: Ctx) => T, openSwallowed = false, keyed = false): T[] => {
  const open = ctx.position();
  if (!openSwallowed) expectPunc(ctx, "{");
  const items: T[] = [];
  // Where the last item started.
  let itemStart: Position | null = null;
  for (;;) {
    try {
      skipNewlines(ctx);
      if (isPunc(ctx.peek(), "}")) {
        ctx.next();
        return items;
      }
      if (ctx.eof()) fail(ctx, '"}"');
      if (bodyCutShort(ctx, open, itemStart, openSwallowed)) return items;
      // A line that starts an element: the body's `}` is missing, and it ends
      // here, before that element, which the top level then reads.
      if (startsElementInBody(ctx, ctx.peek()!, keyed)) {
        try {
          fail(ctx, '"}"');
        } catch (error) {
          if (!reportBodyEnd(ctx, error)) throw error;
        }
        return items;
      }
      itemStart = ctx.position();
      items.push(item(ctx));
      // An inner body that ended before an element's line leaves the cursor
      // there: the next turn ends this body too.
      if (!atLineEnd(ctx) && !endedAtElement(ctx, keyed)) fail(ctx, 'a new line or "}"');
    } catch (error) {
      // An item that resynchronised past its own `}` leaves only what follows
      // that `}` on its line, which is junk like any after a complete item.
      const resynchronised = wasReported(ctx, error);
      if (!report(ctx, error)) throw error;
      if (resynchronised && !ctx.eof() && !atLineEnd(ctx)) failAfterItem(ctx, 'a new line or "}"');
      if (!skipLine(ctx)) return items;
    }
  }
};

// --- Elements ---

/** A top-level element kind: its keyword (lowercase), its display and its rule. */
export interface ElementEntry<T> {
  keyword: string;
  display: string;
  rule: Rule<T, TT>;
  /** Its header may end in `:` (a short form, as `Ref: a.b > c.d`) as well as `{`. */
  colonHeader?: true;
  /** It may have no name after its keyword (`Project {`, `Ref:`). */
  nameOptional?: true;
  /** Its header is `*` or `{` on the keyword's line (`use * from …`, `use { … } from …`), as the top-level recovery reads it. */
  importHeader?: true;
}

/**
 * A keyword-led element. `parse` runs after the keyword is consumed and gets
 * the element's start for its span.
 */
export const defineElement = <T extends { type: string }>(
  keyword: string,
  display: string,
  parse: (ctx: Ctx, start: Position) => T,
  shape: Pick<ElementEntry<T>, "colonHeader" | "nameOptional" | "importHeader"> = {},
): ElementEntry<T> => ({
  keyword,
  display,
  ...shape,
  rule: custom<T, TT>(
    (ctx) => {
      const start = ctx.position();
      expectWord(ctx, keyword, `"${display}"`);
      return parse(ctx, start);
    },
    { expected: `"${display}"`, first: [{ type: "ident", value: keyword }] },
  ),
});
