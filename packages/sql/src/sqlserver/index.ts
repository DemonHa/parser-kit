import type { Printable } from "@parser-kit/core/print";
import { parserFor, type SqlServerParser } from "./dialect";
import type { SqlserverMode } from "./modes";
import { format as formatScript } from "./print/format";
import { createSqlserverPrinter, type SqlserverPrintOptions, type SqlserverStringifyInput } from "./print/index";
import type { ScriptItem } from "./script";

// The `@parser-kit/sql/sqlserver` entry point: the SQL Server dialect object
// and every type its results are made of, unqualified. SQL Server is published
// on its own subpaths only; the package root (`@parser-kit/sql`) carries
// PostgreSQL alone. The object's methods can't be tree-shaken apart, so bundles
// that only parse import `@parser-kit/sql/sqlserver/parser` instead, which
// leaves the printer out. Nothing is built until a method is first called.

export type { Diagnosis } from "../dialect";
export { NotPrintableError } from "../shared/print/errors";
export type * from "./ast";
export type { SqlServerParser } from "./dialect";
export type { SqlserverTokenType as SqlServerTokenType } from "./lexer";
export type { SqlserverMode as SqlServerMode } from "./modes";

/** What `stringify` takes: statements (one or a list) or an expression, parsed or built by hand. */
export type StringifyInput = SqlserverStringifyInput;
/** What `stringifyScript` takes: `parseScript`'s batches. */
export type StringifyScriptInput = readonly Printable<ScriptItem>[];
/**
 * `stringify`'s options: `width` (default Infinity, one line), `indent`
 * (default 2) and `semicolons` (`"always"`, the default, or `"between"`; a
 * MERGE always ends with its `;`).
 */
export type StringifyOptions = SqlserverPrintOptions;
/** `stringifyScript`'s options: `stringify`'s, less `semicolons` (every statement in a script ends in `;`). */
export type StringifyScriptOptions = Omit<SqlserverPrintOptions, "semicolons">;
/** `format`'s options: `width` and `indent`. */
export type FormatOptions = StringifyScriptOptions;

/**
 * The SQL Server dialect: parse T-SQL or whole sqlcmd scripts into a typed AST,
 * and print an AST back as T-SQL, for one QUOTED_IDENTIFIER setting. The
 * methods are plain functions (no `this`), so they can be detached.
 */
export interface SqlServerDialect extends SqlServerParser {
  /**
   * Print statements (one or a list) or an expression as T-SQL. The output is
   * canonical and parses back to the same tree under either QUOTED_IDENTIFIER
   * setting (names are bracketed where they need quoting); comments are not
   * kept (`format` keeps them). Statements end in `;` by default, one per line.
   * A procedure, function or trigger must be its list's only statement, as it
   * must be its batch's (`NotPrintableError` otherwise). A view or schema must
   * come first in its list too, as in a batch; the printer doesn't check that,
   * and text with one after another statement doesn't parse back.
   */
  readonly stringify: (node: StringifyInput, options?: StringifyOptions) => string;
  /**
   * Print `parseScript`'s batches back as a script: each batch's statements,
   * every one ending in `;`, then its `GO` line (`GO n` with its count) when it
   * has one.
   */
  readonly stringifyScript: (items: StringifyScriptInput, options?: StringifyScriptOptions) => string;
  /**
   * Format a script, text to text: parse it as `parseScript` does and print it
   * as `stringifyScript` does, keeping every comment. No comment crosses a
   * `GO` line; comments inside a statement move to just before it (inside a
   * procedure's or trigger's body, before its body statement). Throws the
   * first `ParseError`.
   */
  readonly format: (text: string, options?: FormatOptions) => string;
  /** This dialect for another QUOTED_IDENTIFIER setting (see `SqlServerParser.withMode`), with its printer. */
  readonly withMode: (modes: readonly SqlserverMode[]) => SqlServerDialect;
}

const dialects = new Map<SqlServerParser, SqlServerDialect>();

/** Only `width` and `indent` reach the script printer: every statement in a script ends in `;`. */
const scriptOptions = (options: StringifyScriptOptions | undefined): SqlserverPrintOptions | undefined =>
  options === undefined ? undefined : { width: options.width, indent: options.indent };

/**
 * The full object over a parse-only one, built once per QUOTED_IDENTIFIER
 * setting. The printer is one for every setting (its output reads the same
 * under both) and is reached on first use.
 */
const dialectFor = (names: readonly string[]): SqlServerDialect => {
  const parser = parserFor(names);
  let dialect = dialects.get(parser);
  if (dialect === undefined) {
    dialect = Object.freeze({
      ...parser,
      stringify: (node: StringifyInput, options?: StringifyOptions) =>
        createSqlserverPrinter().stringify(node, options),
      stringifyScript: (items: StringifyScriptInput, options?: StringifyScriptOptions) =>
        createSqlserverPrinter().script(items as readonly ScriptItem[], scriptOptions(options)),
      format: (text: string, options?: FormatOptions) => formatScript(text, scriptOptions(options), names),
      withMode: (next: readonly SqlserverMode[]) => dialectFor(next),
    });
    dialects.set(parser, dialect);
  }
  return dialect;
};

/** SQL Server 2022 (and what 2019 accepts) with QUOTED_IDENTIFIER ON. `sqlserver.withMode(…)` gives OFF. */
export const sqlserver: SqlServerDialect = /* @__PURE__ */ dialectFor([]);
