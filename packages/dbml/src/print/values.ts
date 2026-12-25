// Names, strings, numbers and the other values: how each is written, and the
// checks on the fields printed verbatim.
import { definePrinter } from "@parser-kit/core/print";
import type { EnumConstant, Ident, NumberValue, QualifiedName, StringValue, Value } from "../ast";
import { dedentNote, isBareWord, isIdPart } from "../text";
import { indentation, unprintable } from "./context";

// --- Names ---

const escapeQuoted = (text: string, quote: string): string =>
  text
    .replace(/[\\\n\r]/g, (c) => (c === "\\" ? "\\\\" : c === "\n" ? "\\n" : "\\r"))
    .split(quote)
    .join(`\\${quote}`);

/**
 * A name: quoted when the tree says so, bare when the lexer (and `@dbml/core`)
 * reads its text as one name, else quoted. An empty name is `""`.
 */
export const name = (ident: Ident): string =>
  ident.quoted === true || !isBareWord(ident.value) ? `"${escapeQuoted(ident.value, '"')}"` : ident.value;

/** `schema.name` or `name`. */
export const qualified = (q: QualifiedName): string =>
  q.schema === null ? name(q.name) : `${name(q.schema)}.${name(q.name)}`;

/**
 * A key read only as bare words (a settings or property key): it can't be
 * quoted, so a quoted one, or one that isn't bare words joined by single
 * spaces, throws. `words` is the most words it may have.
 */
export const bareKey = (key: Ident, words = Number.POSITIVE_INFINITY): string => {
  const parts = key.value.split(" ");
  if (key.quoted === true || parts.length > words || !parts.every(isBareWord)) {
    unprintable(
      "bad-key",
      `The key ${JSON.stringify(key.value)} can't be written: a key is ${words === 1 ? "one bare word" : "bare words separated by single spaces"}, never quoted`,
      key,
    );
  }
  return key.value;
};

// --- Strings ---

// Inside `'''…'''`: a backslash, and a `'` that would start a `'''` or touch
// the closing one, are escaped; line breaks stay raw.
const escapeBlock = (text: string): string => {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === "\\") out += "\\\\";
    else if (c === "'" && (i === text.length - 1 || text[i + 1] === "'")) out += "\\'";
    else out += c;
  }
  return out;
};

/**
 * A string, in the form its flags say: `'…'` on one line (a line break
 * escaped), `'''…'''` with `multiline`, `"…"` with `doubleQuoted`. A note's
 * value (`note: true`) must be one dedent gives back, and a multi-line one is
 * written as an indented block.
 */
export const string = (s: StringValue, opts: { note?: boolean; doubleQuotedOk?: boolean } = {}): string => {
  if (s.multiline === true && s.doubleQuoted === true) {
    unprintable("bad-string", "A string can't be both multi-line and double-quoted", s);
  }
  if (s.doubleQuoted === true && opts.doubleQuotedOk === false) {
    unprintable("bad-string", "A double-quoted string here reads back as a name", s);
  }
  if (opts.note === true && dedentNote(s.value) !== s.value) {
    unprintable(
      "note-dedent",
      `The note value ${JSON.stringify(s.value)} can't be written so that it reads back the same: the parser drops its leading blank lines and the indentation all its lines share`,
      s,
    );
  }
  if (s.doubleQuoted === true) return `"${escapeQuoted(s.value, '"')}"`;
  if (s.multiline !== true) return `'${escapeQuoted(s.value, "'")}'`;
  const hasContent = s.value.trim() !== "";
  if (opts.note !== true || !hasContent) return `'''${escapeBlock(s.value)}'''`;
  // A note's value is dedented on reading, so any prefix its lines share comes
  // back off: one level deeper than the note's line. Written as one text with
  // its own line breaks, since `render` would trim a line's trailing spaces.
  const lines = s.value.split("\n");
  const inner = indentation(1);
  const last = lines.length - 1;
  const body = lines.map((line, i) => (i === last && line === "" ? indentation() : inner + escapeBlock(line)));
  // A value ending in a line break closes on a line of its own, at the note's indentation.
  return `'''\n${body.join("\n")}'''`;
};

// --- Numbers ---

// A number literal as the lexer reads one, with an optional sign: digits, an
// optional `.` and more digits, an optional exponent.
const NUMBER = /^[+-]?[0-9]+(?:\.[0-9]*)?(?:[eE][+-]?[0-9]+)?$/;

/** A number: its `raw` text when it has one, else `String(value)`. `signed: false` where the grammar takes no sign. */
export const number = (n: NumberValue, signed = true): string => {
  if (Number.isNaN(n.value)) unprintable("bad-number", "NaN can't be written as a DBML number", n);
  let text: string;
  if (n.raw !== undefined) {
    if (!NUMBER.test(n.raw) || !Object.is(Number(n.raw), n.value)) {
      unprintable("bad-number", `The raw text ${JSON.stringify(n.raw)} isn't a number literal for ${n.value}`, n);
    }
    text = n.raw;
  } else if (!Number.isFinite(n.value)) {
    unprintable("bad-number", `${n.value} has no DBML literal without its raw text`, n);
  } else {
    text = Object.is(n.value, -0) ? "-0" : String(n.value);
  }
  if (!signed && (text.startsWith("-") || text.startsWith("+"))) {
    unprintable("bad-number", `A signed number (${text}) can't appear here`, n);
  }
  return text;
};

// --- Other values ---

/** A color: `#` followed by word characters, as the lexer reads one. */
const color = (value: string, node: unknown): string => {
  if (!value.startsWith("#") || !Array.from(value.slice(1)).every((c) => c.length === 1 && isIdPart(c))) {
    unprintable("bad-color", `${JSON.stringify(value)} isn't a color: "#" followed by word characters`, node);
  }
  return value;
};

const enumConstant = (e: EnumConstant): string => {
  if (e.path.length < 2 || e.path.length > 3) {
    unprintable("bad-value", "An enum value reference has two or three parts", e);
  }
  return e.path.map(name).join(".");
};

/** Which value kinds a position reads. */
export type ValueKind = Value["kind"];

export interface ValuePosition {
  /** What the position is called in messages (`a default`). */
  display: string;
  kinds: readonly ValueKind[];
  /** An identifier value here may only be the word `none`, unquoted. */
  noneOnly?: true;
  /**
   * An identifier value here is a run of bare words joined by single spaces,
   * written as is (a Dep's custom values: `owner: data team`).
   */
  words?: true;
  /** A string value here is a note's (dedented on reading). */
  note?: true;
  /** A double-quoted string here reads back as a name. */
  noDoubleQuoted?: true;
}

export const POSITIONS = {
  default: { display: "a default", kinds: ["enumConstant", "string", "number", "expression", "boolean", "null"] },
  custom: {
    display: "a custom property value",
    kinds: ["string", "number", "boolean", "color", "identifier"],
    noneOnly: true,
  },
  typeArg: { display: "a type argument", kinds: ["identifier", "string", "number"], noDoubleQuoted: true },
  color: { display: "a color setting", kinds: ["color"] },
  colorOrNone: { display: "a sticky note's color", kinds: ["color", "identifier"], noneOnly: true },
  string: { display: "this setting", kinds: ["string"] },
  identifier: { display: "an index type", kinds: ["identifier"] },
  depValue: {
    display: "a Dep's custom value",
    kinds: ["string", "number", "boolean", "null", "color", "identifier"],
    words: true,
  },
  path: { display: "a use path", kinds: ["string"], noDoubleQuoted: true },
} as const satisfies Record<string, ValuePosition>;

let position: ValuePosition = POSITIONS.default;

const printValue = definePrinter<Value>()("kind", {
  string: (s) => string(s, { note: position.note === true, doubleQuotedOk: position.noDoubleQuoted !== true }),
  number: (n) => number(n),
  boolean: (b) => (b.value ? "true" : "false"),
  null: () => "null",
  expression: (e) => expression(e.value, e),
  color: (c) => color(c.value, c),
  identifier: (v) => {
    if (position.words === true) return words(v.value);
    if (position.noneOnly === true && (v.value.quoted === true || v.value.value.toLowerCase() !== "none")) {
      unprintable("bad-value", `Only the word none can stand as ${position.display}`, v);
    }
    return name(v.value);
  },
  enumConstant,
});

/**
 * A Dep's bare-word value: words joined by single spaces, never quoted, and
 * not `true`, `false` or `null` alone (those read back as literals).
 */
const words = (ident: Ident): string => {
  const parts = ident.value.split(" ");
  const literal = parts.length === 1 && ["true", "false", "null"].includes(ident.value.toLowerCase());
  if (ident.quoted === true || literal || !parts.every(isBareWord)) {
    unprintable(
      "bad-value",
      `${JSON.stringify(ident.value)} can't be written as a Dep value: bare words joined by single spaces, not true, false or null alone`,
      ident,
    );
  }
  return ident.value;
};

/** A Dep endpoint or a Metadata name: one to three dotted names. */
export const dottedPath = (path: readonly Ident[], node: unknown, what: string): string => {
  if (path.length < 1 || path.length > 3) unprintable("bad-name", `${what} has one to three dotted parts`, node);
  return path.map(name).join(".");
};

/** A Dep's arrow, `->` or `<-`. */
export const arrow = (a: string, node: unknown): string => {
  if (a !== "->" && a !== "<-") unprintable("bad-dep", `${JSON.stringify(a)} isn't a Dep arrow: -> or <-`, node);
  return a;
};

/** A backtick expression; it has no escapes, so a backtick inside can't be written. */
export const expression = (value: string, node: unknown): string => {
  if (value.includes("`")) unprintable("bad-expression", "An expression can't contain a backtick", node);
  return `\`${value}\``;
};

/** A value in a position: its kind must be one the position reads. */
export const value = (v: Value, at: ValuePosition): string => {
  if (!(at.kinds as readonly string[]).includes(v.kind)) {
    unprintable("bad-value", `A ${v.kind} value can't stand as ${at.display}`, v);
  }
  const saved = position;
  position = at;
  try {
    return printValue(v) as string;
  } finally {
    position = saved;
  }
};
