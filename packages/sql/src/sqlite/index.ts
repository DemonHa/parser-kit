import type { Printable } from "@parser-kit/core/print";
import type { ScriptItem } from "./ast";
import { sqlite as parser, type SqliteParser } from "./parser";
import { format as formatScript, type SqliteFormatOptions } from "./print/format";
import {
  createSqlitePrinter,
  type SqlitePrintOptions,
  type SqliteScriptPrintOptions,
  type SqliteStringifyInput,
} from "./print/index";

// The `@parser-kit/sql/sqlite` entry point: the SQLite dialect object and every
// type its results are made of, unqualified. SQLite is published on its own
// subpaths only; the package root (`@parser-kit/sql`) carries PostgreSQL alone.
// The object's methods can't be tree-shaken apart, so bundles that only parse
// import `@parser-kit/sql/sqlite/parser` instead, which leaves the printer out.
// Nothing is built until a method is first called.

export type { Diagnosis } from "../dialect";
export { NotPrintableError } from "../shared/print/errors";
export type * from "./ast";
export type { SqliteParser, SqliteTokenType } from "./parser";
export type { SqliteFormatOptions, SqliteScriptPrintOptions };

/** What `stringify` takes: statements (one or a list) or an expression, parsed or built by hand. */
export type StringifyInput = SqliteStringifyInput;
/** What `stringifyScript` takes: `parseScript`'s items, statements and dot-commands. */
export type StringifyScriptInput = readonly Printable<ScriptItem>[];
/** `stringify`'s options: `width` (default Infinity, one line), `indent` (default 2) and `semicolons`. */
export type StringifyOptions = SqlitePrintOptions;
/** `stringifyScript`'s options: `stringify`'s, less `semicolons` (every statement in a script ends in `;`). */
export type StringifyScriptOptions = SqliteScriptPrintOptions;
/** `format`'s options: `width` and `indent`. */
export type FormatOptions = SqliteFormatOptions;

/**
 * The SQLite dialect: parse SQL or whole sqlite3 CLI scripts into a typed AST,
 * and print an AST back as SQL. The methods are plain functions (no `this`),
 * so they can be detached.
 */
export interface SqliteDialect extends SqliteParser {
  /**
   * Print statements (one or a list) or an expression as SQL. The output is
   * canonical and parses back to the same tree; comments are not kept
   * (`format` keeps them). Statements end in `;` by default, one per line.
   * Names keep the quotes they were written with. An unaliased result column
   * is named by its text in SQLite, so printing can rename it.
   */
  readonly stringify: (node: StringifyInput, options?: StringifyOptions) => string;
  /**
   * Print `parseScript`'s items back as a sqlite3 CLI script: one item per
   * line, every statement ending in `;`, each dot-command as written.
   */
  readonly stringifyScript: (items: StringifyScriptInput, options?: StringifyScriptOptions) => string;
  /**
   * Format a sqlite3 CLI script, text to text: parse it as `parseScript` does
   * and print it as `stringifyScript` does, keeping every comment. Comments
   * outside statements stay where they were; comments inside a statement move
   * to just before it. Throws the first `ParseError`.
   */
  readonly format: (text: string, options?: FormatOptions) => string;
}

/** SQLite 3.55 (and what 3.39 accepts). */
export const sqlite: SqliteDialect = /* @__PURE__ */ Object.freeze({
  ...parser,
  stringify: (node: StringifyInput, options?: StringifyOptions) => createSqlitePrinter().stringify(node, options),
  stringifyScript: (items: StringifyScriptInput, options?: StringifyScriptOptions) =>
    createSqlitePrinter().script(items as readonly ScriptItem[], options),
  format: (text: string, options?: FormatOptions) => formatScript(text, options),
});
