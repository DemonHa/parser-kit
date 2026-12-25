// What every printer module shares: the typed error, the call's layout state
// (indentation unit and nesting depth) and the layout helpers built on
// `@parser-kit/core/print`.
import { type Doc, hardline, indent, join, list } from "@parser-kit/core/print";

/**
 * Thrown for a tree the printer can't write so that it reads back the same: a
 * shape the parser can't produce (a hand-built value that no DBML text gives),
 * or, until the printer covers it, a kind it doesn't print yet. `node` is the
 * offending node; `reason` is a short, stable code (`bad-number`,
 * `note-dedent`, `bad-setting`, `not-yet-printable`, …) to match on.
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

/** Throw `NotPrintableError` for a kind the printer doesn't print yet. */
export function notYet(what: string, node: unknown): never {
  return unprintable("not-yet-printable", `${what} is not yet printable`, node);
}

interface State {
  /** One indentation level, as `render` writes it. */
  unit: string;
  /** The nesting depth of the line being printed: 0 at the top level. */
  depth: number;
}

const state: State = { unit: "  ", depth: 0 };

/** Runs `run` with the call's indentation unit, the depth starting at 0. */
export const withUnit = <T>(unit: string, run: () => T): T => {
  const saved = { ...state };
  state.unit = unit;
  state.depth = 0;
  try {
    return run();
  } finally {
    Object.assign(state, saved);
  }
};

/** Runs `run` one level deeper: for what a body or block holds. */
export const nested = <T>(run: () => T): T => {
  state.depth++;
  try {
    return run();
  } finally {
    state.depth--;
  }
};

/** The indentation of the line being printed, or of one `extra` levels deeper. */
export const indentation = (extra = 0): string => state.unit.repeat(state.depth + extra);

/**
 * A header and a `{ … }` body, one item per line. `items` is a function so
 * that it prints one level deeper. `separators[i]`, when given, replaces the
 * line break between item `i` and item `i + 1` (a raw `" \n"` plus the
 * indentation, which `render` would otherwise trim).
 */
export const body = (header: Doc, items: () => Doc[], separators?: () => (Doc | null)[]): Doc => {
  const docs = nested(items);
  const seps = separators === undefined ? [] : nested(separators);
  const head: Doc = header === "" ? "{" : [header, " {"];
  if (docs.length === 0) return [head, "}"];
  const parts: Doc[] = [docs[0]!];
  for (let i = 1; i < docs.length; i++) parts.push(seps[i - 1] ?? hardline, docs[i]!);
  return [head, indent([hardline, ...parts]), hardline, "}"];
};

/** A settings list after a space, ` [a, b]`, or nothing when empty. Breaks under `width`. */
export const settingsList = (items: readonly Doc[], keepEmpty = false): Doc =>
  items.length === 0 ? (keepEmpty ? " []" : "") : list(" [", items, "]");

/** `( … )`, breaking under `width` (line breaks are spaces inside parentheses). */
export const parenList = (items: readonly Doc[]): Doc => list("(", items, ")");

export { join };
