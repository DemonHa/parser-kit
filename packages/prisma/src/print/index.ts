// `@parser-kit/prisma/print`: a Prisma schema's syntax tree back to PSL text, laid out as `prisma
// format` lays it out. A separate entry, so a bundle that only parses leaves the printer out; it
// imports nothing from the lexer or the grammar at run time, only `../text` and
// `@parser-kit/core/print`.
//
// The printer prints the tree it is given and never edits it: unlike `format`, it doesn't sort
// attributes, move block attributes, drop the comment after a `{`, rewrite a block comment or add a
// back-relation. A parsed tree prints to text that parses back to the same tree (spans aside), and
// prints the same text again. Blank lines aren't nodes: the printer reads them from a parsed tree's
// spans, and a hand-built tree, whose spans are optional, prints without them. A hand-built value no
// PSL text could give throws `NotPrintableError`.
import type { Printable } from "@parser-kit/core/print";
import type { PrismaDocument } from "../ast";
import { document } from "./blocks";
import { NotPrintableError } from "./context";

export { NotPrintableError };

/** `stringify`'s options. They change only whitespace, never a token. */
export interface StringifyOptions {
  /** One indentation level: a number of spaces, or a string of spaces and tabs (`"\t"`). Default 2, as `format`'s. */
  indent?: number | string;
  /** Line a body's columns up, as `format` does (default), or write one space between them. */
  align?: boolean;
}

const unitOf = (indent: number | string | undefined): string => {
  if (indent === undefined) return "  ";
  if (typeof indent === "number") {
    if (!Number.isInteger(indent) || indent < 0)
      throw new TypeError("stringify: indent must be a whole number of spaces, 0 or more");
    return " ".repeat(indent);
  }
  if (typeof indent !== "string" || !/^[ \t]*$/.test(indent)) {
    throw new TypeError("stringify: indent must be a number or a string of spaces and tabs");
  }
  return indent;
};

/**
 * Prints a Prisma schema's syntax tree as PSL text, ending in a line break. With the default options
 * the text is what `prisma format` writes for the same tree, where `format` only re-lays the schema
 * out (see the README's "Differences from `prisma format`"). Throws `NotPrintableError` for a
 * hand-built tree no PSL text gives, and `TypeError` for bad options.
 */
export const stringify = (doc: Printable<PrismaDocument>, options?: StringifyOptions): string => {
  const unit = unitOf(options?.indent);
  const align = options?.align ?? true;
  if (typeof align !== "boolean") throw new TypeError("stringify: align must be a boolean");
  return document(doc as PrismaDocument, { unit, align });
};
