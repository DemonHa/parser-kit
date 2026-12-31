// Values: expressions, arguments, attributes and field types, written as `format` writes them
// (`reformat.rs`): `(a, b: c)` with a trailing comma dropped and `name: ` for a name with no value,
// `[a, b]`, `{ a: 1 }` (`{  }` when empty), paths and numbers as written. Strings are re-encoded from
// their decoded value: the tree doesn't keep their escapes.
import { definePrinter } from "@parser-kit/core/print";
import type { BlockAttribute, FieldAttribute } from "../grammar/attribute";
import type { Argument, Expression, NumberValue, StringValue } from "../grammar/common";
import type { FieldType } from "../grammar/model";
import { name, path, unprintable } from "./context";

// A number literal as the lexer reads one: digits, an optional fraction, an optional `-`.
const NUMBER = /^-?[0-9]+(\.[0-9]+)?$/;

/** A number: its `raw` text when it has one (it must be a literal for its value), else its value. */
export const number = (n: NumberValue): string => {
  const { value, raw } = n;
  if (raw !== undefined) {
    if (typeof raw !== "string" || !NUMBER.test(raw) || !Object.is(Number(raw), value)) {
      unprintable("bad-number", `The raw text ${JSON.stringify(raw)} isn't a PSL number literal for ${value}`, n);
    }
    return raw;
  }
  if (!Number.isSafeInteger(value) || Object.is(value, -0)) {
    unprintable("bad-number", `${value} has no PSL literal without its raw text`, n);
  }
  return String(value);
};

const ESCAPE: Readonly<Record<string, string>> = {
  '"': '\\"',
  "\\": "\\\\",
  "\b": "\\b",
  "\f": "\\f",
  "\n": "\\n",
  "\r": "\\r",
  "\t": "\\t",
};

/**
 * A string, quoted: `"` and `\` escaped, the control characters as `\n`-style or `\u00XX` escapes
 * (the engine reads a string as JSON does, and rejects a raw control character), everything else as
 * is. A lone surrogate has no escape the engine reads.
 */
export const quote = (value: string, node: StringValue | unknown): string => {
  if (typeof value !== "string") unprintable("bad-string", "A string value must be a string", node);
  let out = '"';
  for (let i = 0; i < value.length; i++) {
    const char = value[i]!;
    const code = char.charCodeAt(0);
    if (code >= 0xd800 && code <= 0xdfff) {
      const next = value.charCodeAt(i + 1);
      if (code <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) {
        out += char + value[++i];
        continue;
      }
      unprintable("bad-string", "A string with a lone surrogate can't be written in PSL", node);
    }
    out += ESCAPE[char] ?? (code < 0x20 ? `\\u${code.toString(16).padStart(4, "0")}` : char);
  }
  return `${out}"`;
};

/** An argument list: `(a, b: c, d: )`. */
export const args = (list: readonly Argument[]): string => `(${list.map(argument).join(", ")})`;

const argument = (a: Argument): string => {
  if (a.name === null) {
    if (a.value === null) unprintable("bad-argument", "An argument needs a name or a value", a);
    return expression(a.value);
  }
  const label = `${name(a.name.value, a.name)}: `;
  return a.value === null ? label : label + expression(a.value);
};

const printExpression = /* @__PURE__ */ definePrinter<Expression>()("kind", {
  string: (s) => quote(s.value, s),
  number: (n) => number(n),
  constant: (c) => path(c.value, c, true),
  function: (f) => path(f.name, f, true) + args(f.args),
  array: (a, print) => `[${a.items.map((item) => print(item) as string).join(", ")}]`,
  object: (o, print) =>
    `{ ${o.members.map((m) => `${name(m.name.value, m.name)}: ${print(m.value) as string}`).join(", ")} }`,
});

export const expression = (e: Expression): string => printExpression(e) as string;

/** `@name(args)` or `@@name(args)`: the marker, the path as written, the arguments if any. */
export const attribute = (a: FieldAttribute | BlockAttribute, marker: "@" | "@@"): string => {
  const text = a.namespace === null ? a.name : `${a.namespace}.${a.name}`;
  // The namespace is the path's first word when it has a dot, so it holds none, and without one the
  // name is that first word.
  const split = a.namespace === null ? a.name.includes(".") : a.namespace.includes(".");
  if (split) unprintable("bad-path", `${JSON.stringify(text)} doesn't read back as this namespace and name`, a);
  return marker + path(text, a, false) + (a.args === null ? "" : args(a.args));
};

const printType = /* @__PURE__ */ definePrinter<FieldType>()("kind", {
  named: (t) => name(t.name, t),
  unsupported: (t) => `Unsupported(${quote(t.value, t)})`,
});

/** A field's type: the name or `Unsupported("…")`, then `[]` and `?`. */
export const fieldType = (t: FieldType): string =>
  (printType(t) as string) + (t.list === true ? "[]" : "") + (t.optional === true ? "?" : "");
