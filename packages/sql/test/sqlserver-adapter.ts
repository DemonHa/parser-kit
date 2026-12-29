import { ParseError } from "@parser-kit/core";
import { createSqlserverGrammar, type Expr, type Stmt } from "../src/sqlserver/grammar";
import { createSqlserverLexer, type SqlserverTokenType } from "../src/sqlserver/lexer";
import { lexFlags } from "../src/sqlserver/modes";
import { createSqlserverPrinter, type SqlserverPrintOptions } from "../src/sqlserver/print";
import type { DialectUnderTest } from "./harness/dialect";

// SQL Server as the runners in `harness/` see it, while it parses expressions,
// a list-only SELECT, and CREATE TABLE, ALTER TABLE and CREATE INDEX: per mode
// list, an adapter that reads one scalar expression, one that reads one search
// condition, and one that reads statements. `parseScript` and `format` come
// with scripts (T6); no runner these slices use calls them.

/** Token types whose span starts where the token does, so a comment may go right before one. */
export const PLAIN: ReadonlySet<SqlserverTokenType> = new Set([
  "ident",
  "qident",
  "string",
  "nstring",
  "number",
  "money",
  "binary",
  "variable",
  "sysvar",
  "dollar",
  "op",
  "punc",
]);

const notYet = (what: string) => () => {
  throw new Error(`${what} is not available until the SQL Server grammar reads scripts (T6)`);
};

const label = (modes: readonly string[]) => (modes.length === 0 ? "default mode" : modes.join(","));

const oneOf =
  (root: "expression" | "condition", modes: readonly string[]) =>
  (): DialectUnderTest<Expr, never, SqlserverPrintOptions, never, SqlserverTokenType> => {
    const grammar = createSqlserverGrammar(modes)[root];
    const printer = createSqlserverPrinter();
    return {
      name: `SQL Server ${root === "expression" ? "expressions" : "conditions"} (${label(modes)})`,
      parse: (text) => [grammar.parse(text)],
      // One expression has no sync point to recover at: its error ends the parse.
      diagnose: (text) => {
        try {
          return grammar.diagnose(text);
        } catch (error) {
          if (error instanceof ParseError) return { ast: null, errors: [error] };
          throw error;
        }
      },
      parseScript: notYet("parseScript"),
      stringify: (exprs, options) => {
        const list: readonly Expr[] = Array.isArray(exprs) ? exprs : [exprs as Expr];
        if (list.length !== 1) throw new Error("an expression adapter prints one expression");
        return printer.expr(list[0]!, options);
      },
      format: notYet("format"),
      lexer: createSqlserverLexer(lexFlags(modes)).lexer,
      plain: PLAIN,
    };
  };

/** One scalar expression per parse. */
export const sqlserverExpressions = (modes: readonly string[] = []) => oneOf("expression", modes)();
/** One search condition per parse. */
export const sqlserverConditions = (modes: readonly string[] = []) => oneOf("condition", modes)();

/** Statements, through the `statements` root. */
export const sqlserverStatements = (
  modes: readonly string[] = [],
): DialectUnderTest<Stmt, never, SqlserverPrintOptions, never, SqlserverTokenType> => {
  const grammar = createSqlserverGrammar(modes);
  const printer = createSqlserverPrinter();
  return {
    name: `SQL Server statements (${label(modes)})`,
    parse: (text) => grammar.statements.parse(text),
    diagnose: (text) => grammar.statements.diagnose(text),
    parseScript: notYet("parseScript"),
    stringify: (stmts, options) => printer.statements(Array.isArray(stmts) ? stmts : [stmts as Stmt], options),
    format: notYet("format"),
    lexer: createSqlserverLexer(lexFlags(modes)).lexer,
    plain: PLAIN,
  };
};

/** The mode lists every SQL Server suite runs under. */
export const MODE_SETS = { default: [], QUOTED_IDENTIFIER_OFF: ["QUOTED_IDENTIFIER_OFF"] } as const satisfies Record<
  string,
  readonly string[]
>;
export type ModeSetName = keyof typeof MODE_SETS;
