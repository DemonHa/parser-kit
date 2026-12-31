// What every printer module shares: the typed error, the call's settings and the checks that a
// hand-built name or path reads back as one.
import { isBareName, isDigit } from "../text";

/**
 * Thrown for a tree the printer can't write so that it reads back the same: a shape the parser can't
 * produce (a hand-built value no PSL text gives). `node` is the offending node; `reason` is a short,
 * stable code to match on: `bad-name`, `bad-path`, `bad-number`, `bad-string`, `bad-comment`,
 * `bad-documentation` or `bad-argument`.
 */
export class NotPrintableError extends Error {
  readonly node: unknown;
  readonly reason: string;
  constructor(reason: string, message: string, node: unknown) {
    super(message);
    this.name = "NotPrintableError";
    this.reason = reason;
    this.node = node;
  }
}

/** Throw `NotPrintableError`. */
export function unprintable(reason: string, message: string, node: unknown): never {
  throw new NotPrintableError(reason, message, node);
}

/** One call's settings. */
export interface Settings {
  /** One indentation level. */
  unit: string;
  /** Pad columns to line up (`format`'s table), or write one space between them. */
  align: boolean;
}

/** A name, which PSL writes bare (it has no quoted names). */
export const name = (value: string, node: unknown): string => {
  if (typeof value !== "string" || !isBareName(value)) {
    unprintable("bad-name", `${JSON.stringify(value)} can't be written as a PSL name`, node);
  }
  return value;
};

/**
 * A path as written (`a.b`, `a.`, `a..b`): words joined by dots, each after the first optional, as the
 * grammar's `readPath` reads them. `value: true` is a value's path (a constant or a call's name),
 * which can't start with a digit: the lexer reads that as a number.
 */
export const path = (text: string, node: unknown, value: boolean): string => {
  const parts = typeof text === "string" ? text.split(".") : [];
  const [first] = parts;
  const ok =
    first !== undefined &&
    isBareName(first) &&
    parts.slice(1).every((part) => part === "" || isBareName(part)) &&
    !(value && isDigit(first[0]!)) &&
    // `1.5` lexes as one number, which no path starts with.
    !(/^[0-9]+$/.test(first) && parts.length > 1 && /^[0-9]/.test(parts[1]!));
  if (!ok) unprintable("bad-path", `${JSON.stringify(text)} can't be written as a PSL path`, node);
  return text;
};
