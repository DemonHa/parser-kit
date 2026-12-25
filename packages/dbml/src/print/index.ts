// `@parser-kit/dbml/print`: a DBML syntax tree back to DBML text. A separate
// entry, so a bundle that only parses leaves the printer out; it imports
// nothing from the lexer or the grammar at run time, only `../text` and
// `@parser-kit/core/print`.
//
// The tree's flags decide every spelling (`quoted`, `multiline`,
// `doubleQuoted`, a number's `raw`, a Ref's or Note's `form`, a `pk`'s
// spelling, a column's bare `pk` / `unique`); the options decide only layout.
// A parsed tree prints to text that parses back to the same tree (spans
// aside); a hand-built one is checked first, and a value no DBML text could
// give throws `NotPrintableError`. Comments aren't in the tree, so they aren't
// printed.
import { type Doc, type Printable, render } from "@parser-kit/core/print";
import type { DbmlDocument, Element, TableItem } from "../ast";
import { NotPrintableError, withUnit } from "./context";
import { documentDoc, element } from "./elements";
import { tableItem } from "./table";

export { NotPrintableError };

/** What `stringify` prints: a document, one element, or one table-body item. Spans are optional. */
export type StringifyInput = Printable<DbmlDocument> | Printable<Element> | Printable<TableItem>;

/** `stringify`'s options. They change only whitespace and line breaks, never a token. */
export interface StringifyOptions {
  /** One indentation level: a number of spaces, or a string of spaces and tabs (`"\t"`). Default 2. */
  indent?: number | string;
  /**
   * The line width settings lists and `( … )` column lists break at, one item
   * per line. Default `Infinity`: they never break.
   */
  width?: number;
}

// The table-item types an input may have, besides `records` (also an element).
// A table item the grammar adds is a compile error here until it is listed.
const ITEM_TYPES: Record<Exclude<TableItem["type"], "records">, true> = {
  column: true,
  note: true,
  indexes: true,
  checks: true,
  partialInjection: true,
};
const TABLE_ITEMS: ReadonlySet<string> = new Set(Object.keys(ITEM_TYPES));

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
 * Prints a DBML syntax tree as DBML text: a whole document (ending in a line
 * break), one element, or one table-body item (a table item printed alone
 * takes anything a table's or a table partial's body takes). The output
 * parses back to the same tree, spans aside. Throws `NotPrintableError` for a
 * hand-built tree no DBML text gives, and `TypeError` for bad options.
 */
export const stringify = (node: StringifyInput, options?: StringifyOptions): string => {
  const unit = unitOf(options?.indent);
  const width = options?.width ?? Number.POSITIVE_INFINITY;
  if (typeof width !== "number" || Number.isNaN(width) || width <= 0) {
    throw new TypeError("stringify: width must be a positive number");
  }
  return withUnit(unit, () => {
    const n = node as DbmlDocument | Element | TableItem;
    let doc: Doc;
    let end = "";
    if (n.type === "document") {
      doc = documentDoc(n);
      end = n.elements.length > 0 || n.frontMatter !== undefined ? "\n" : "";
    } else if (TABLE_ITEMS.has(n.type) || (n.type === "records" && n.table === null)) {
      doc = tableItem(n as TableItem, "any");
    } else {
      doc = element(n as Element);
    }
    return render(doc, { width, indent: unit }) + end;
  });
};
