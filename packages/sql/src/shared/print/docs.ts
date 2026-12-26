// Doc helpers every dialect's printer builds layouts from. They depend on
// core's doc builders only, never on a dialect's options or lexical rules.
import { type Doc, group, indent, join, line, softline } from "@parser-kit/core/print";

/** `a, b, c`, breaking after each comma when the enclosing group breaks. */
export const commaList = (items: readonly Doc[]): Doc => join([",", line], items);

/** `( … )` around `inner`, which moves to its own indented lines when it doesn't fit. */
export const parens = (inner: Doc): Doc => group(["(", indent([softline, inner]), softline, ")"]);

/** `(a, b, c)`. */
export const parenList = (items: readonly Doc[]): Doc => parens(commaList(items));

/** A clause: its keyword, then its body indented on the next line when it doesn't fit. */
export const clause = (keyword: Doc, body: Doc): Doc => group([keyword, indent([line, body])]);

/**
 * The first character a doc prints, or "" when it prints nothing. Follows the
 * leftmost path only (and the flat branch of an `ifBreak`), so it is cheap.
 */
export const firstChar = (doc: Doc): string => firstText(doc)[0] ?? "";

/**
 * Whether a doc may print `(` first, in either layout: unlike `firstChar`, this
 * follows both branches of an `ifBreak`.
 */
export const mayOpenWithParen = (doc: Doc): boolean => {
  const todo: Doc[] = [doc];
  while (todo.length > 0) {
    const d = todo.pop()!;
    if (typeof d === "string") {
      // Another branch may still be pending.
      if (d[0] === "(") return true;
      continue;
    }
    if (Array.isArray(d)) {
      // Only the leftmost element that prints anything counts.
      const firstNonEmpty = d.find((c) => !(typeof c === "string" && c === ""));
      if (firstNonEmpty !== undefined) todo.push(firstNonEmpty);
      continue;
    }
    const c = d as Exclude<Doc, string | readonly Doc[]>;
    if (c.type === "line") continue;
    if (c.type === "ifBreak") todo.push(c.breakContents, c.flatContents);
    else todo.push(c.contents);
  }
  return false;
};

/** Docs joined by spaces, the empty ones (and null, false, undefined) left out. */
export const words = (...parts: (Doc | null | false | undefined)[]): Doc =>
  join(
    " ",
    parts.filter((p): p is Doc => p !== null && p !== false && p !== undefined && p !== ""),
  );

/** The last non-empty text a doc prints (" " for a line), or "". */
export const lastText = (doc: Doc): string => {
  const todo: Doc[] = [doc];
  while (todo.length > 0) {
    const d = todo.pop()!;
    if (typeof d === "string") {
      if (d !== "") return d;
    } else if (Array.isArray(d)) {
      for (const c of d) todo.push(c);
    } else {
      const c = d as Exclude<Doc, string | readonly Doc[]>;
      if (c.type === "line") return " ";
      todo.push(c.type === "ifBreak" ? c.flatContents : c.contents);
    }
  }
  return "";
};

/** The first non-empty text a doc prints (" " for a line), or "". */
export const firstText = (doc: Doc): string => {
  const todo: Doc[] = [doc];
  while (todo.length > 0) {
    const d = todo.pop()!;
    if (typeof d === "string") {
      if (d !== "") return d;
    } else if (Array.isArray(d)) {
      for (let i = d.length - 1; i >= 0; i--) todo.push(d[i]!);
    } else {
      const c = d as Exclude<Doc, string | readonly Doc[]>;
      if (c.type === "line") return " ";
      todo.push(c.type === "ifBreak" ? c.flatContents : c.contents);
    }
  }
  return "";
};
