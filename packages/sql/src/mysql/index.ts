import type { Printable } from "@parser-kit/core/print";
import type { ScriptItem } from "./ast";
import { type MysqlParser, parserFor } from "./dialect";
import type { MysqlSqlMode } from "./modes";
import {
  createMysqlPrinter,
  type MysqlPrinter,
  type MysqlPrintOptions,
  type MysqlScriptPrintOptions,
  type MysqlStringifyInput,
} from "./print/index";

// The `@parser-kit/sql/mysql` entry point: the MySQL dialect object and every
// type its results are made of, unqualified. MySQL is published on its own
// subpaths only; the package root (`@parser-kit/sql`) carries PostgreSQL alone.
// The object's methods can't be tree-shaken apart, so bundles that only parse
// import `@parser-kit/sql/mysql/parser` instead, which leaves the printer out.
// Nothing is built until a method is first called.

export type { Diagnosis } from "../dialect";
export { NotPrintableError } from "../shared/print/errors";
export type * from "./ast";
export type { MysqlParser } from "./dialect";
export type { MysqlTokenType } from "./lexer";
export type { MysqlSqlMode } from "./modes";
export type { MysqlScriptPrintOptions };

/** What `stringify` takes: statements (one or a list) or an expression, parsed or built by hand. */
export type StringifyInput = MysqlStringifyInput;
/** What `stringifyScript` takes: `parseScript`'s items, statements and client commands. */
export type StringifyScriptInput = readonly Printable<ScriptItem>[];
/** `stringify`'s options: `width` (default Infinity, one line), `indent` (default 2) and `semicolons`. */
export type StringifyOptions = MysqlPrintOptions;
/** `stringifyScript`'s options: `stringify`'s, less `semicolons` (every statement ends as the script needs). */
export type StringifyScriptOptions = MysqlScriptPrintOptions;
/** `format`'s options: `width` and `indent`. */
export type FormatOptions = MysqlScriptPrintOptions;

/**
 * The MySQL dialect: parse SQL or whole mysql client scripts into a typed AST,
 * and print an AST back as SQL, for one sql_mode. The methods are plain
 * functions (no `this`), so they can be detached.
 */
export interface MysqlDialect extends MysqlParser {
  /**
   * Print statements (one or a list) or an expression as SQL for this
   * dialect's sql_mode. The output is canonical and parses back to the same
   * tree under the same mode; comments are not kept (`format` keeps them).
   * Statements end in `;` by default, one per line.
   */
  readonly stringify: (node: StringifyInput, options?: StringifyOptions) => string;
  /**
   * Print `parseScript`'s items back as a script the mysql client runs the
   * same way: each statement ended by the current delimiter (or `\g` / `\G`),
   * each client command on its own line.
   */
  readonly stringifyScript: (items: StringifyScriptInput, options?: StringifyScriptOptions) => string;
  /**
   * Format a script, text to text: parse it as `parseScript` does and print it
   * as `stringifyScript` does, keeping its comments. A versioned comment
   * around a whole statement is kept; partial ones are dropped where every
   * server the dialect targets runs their content, and otherwise the
   * statement is left as written. Throws the first `ParseError`.
   */
  readonly format: (text: string, options?: FormatOptions) => string;
  /** This dialect for another sql_mode (see `MysqlParser.withMode`), with its printer. */
  readonly withMode: (modes: readonly MysqlSqlMode[]) => MysqlDialect;
}

const dialects = new Map<MysqlParser, MysqlDialect>();

/** The full object over a parse-only one, built once per mode set; its printer is built on first use. */
const dialectFor = (names: readonly string[]): MysqlDialect => {
  const parser = parserFor(names);
  let dialect = dialects.get(parser);
  if (dialect === undefined) {
    let built: MysqlPrinter | undefined;
    const printer = (): MysqlPrinter => {
      built ??= createMysqlPrinter(names);
      return built;
    };
    dialect = Object.freeze({
      ...parser,
      stringify: (node: StringifyInput, options?: StringifyOptions) => printer().stringify(node, options),
      stringifyScript: (items: StringifyScriptInput, options?: StringifyScriptOptions) =>
        printer().stringifyScript(items as readonly ScriptItem[], options),
      format: (text: string, options?: FormatOptions) => printer().format(text, options),
      withMode: (next: readonly MysqlSqlMode[]) => dialectFor(next),
    });
    dialects.set(parser, dialect);
  }
  return dialect;
};

/** MySQL 8.4 (and what 8.0 accepts) in the default sql_mode. `mysql.withMode(…)` gives the others. */
export const mysql: MysqlDialect = /* @__PURE__ */ dialectFor([]);
