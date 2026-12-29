import { createInputStream, ParseError } from "@parser-kit/core";
import { createSqlserverGrammar, type Expr, type Stmt } from "../src/sqlserver/grammar";
import { createSqlserverLexer, type SqlserverTokenType } from "../src/sqlserver/lexer";
import { lexFlags } from "../src/sqlserver/modes";
import { createSqlserverPrinter, type SqlserverPrintOptions } from "../src/sqlserver/print";
import { format } from "../src/sqlserver/print/format";
import { type Batch, LineTable } from "../src/sqlserver/script";
import type { DialectUnderTest } from "./harness/dialect";

// SQL Server as the runners in `harness/` see it: per mode list, an adapter
// that reads one scalar expression, one that reads one search condition, one
// that reads statements (one batch), and one that reads scripts (`GO`-separated
// batches, T6), whose `parse` and `diagnose` are `parseScript` and
// `diagnoseScript` and whose `stringify` prints batches. Every adapter's
// `parseScript` and `format` read scripts.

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

const label = (modes: readonly string[]) => (modes.length === 0 ? "default mode" : modes.join(","));

const oneOf =
  (root: "expression" | "condition", modes: readonly string[]) =>
  (): DialectUnderTest<Expr, Batch<Stmt>, SqlserverPrintOptions, SqlserverPrintOptions, SqlserverTokenType> => {
    const grammars = createSqlserverGrammar(modes);
    const grammar = grammars[root];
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
      parseScript: (text) => grammars.script.parse(text),
      stringify: (exprs, options) => {
        const list: readonly Expr[] = Array.isArray(exprs) ? exprs : [exprs as Expr];
        if (list.length !== 1) throw new Error("an expression adapter prints one expression");
        return printer.expr(list[0]!, options);
      },
      format: (text, options) => format(text, options, modes),
      lexer: createSqlserverLexer(lexFlags(modes)).lexer,
      plain: PLAIN,
    };
  };

/** One scalar expression per parse. */
export const sqlserverExpressions = (modes: readonly string[] = []) => oneOf("expression", modes)();
/** One search condition per parse. */
export const sqlserverConditions = (modes: readonly string[] = []) => oneOf("condition", modes)();

/**
 * A batch as `format` must keep it: each module body's text without its
 * comments, its tokens' raw text joined by one space (what a comment inserted
 * into it can't change). Lexed with the QUOTED_IDENTIFIER OFF lexer whatever
 * the batch's setting, which can't be known here: `"…"` has the same bounds
 * under both, and OFF raises no error ON wouldn't.
 */
export const bodiesWithoutComments = (batch: Batch<Stmt>): Batch<Stmt> => {
  if (!batch.statements.some((s) => "body" in s)) return batch;
  const strip = (text: string): string => {
    const lines = new LineTable(text);
    const stream = createSqlserverLexer({ quotedIdentifier: false }).lexer.tokenize(createInputStream(text));
    const words: string[] = [];
    for (let token = stream.next(); token !== null; token = stream.next()) {
      if (token.type !== "comment") {
        words.push(text.slice(lines.offset(token.position.start), lines.offset(token.position.end)));
      }
    }
    return words.join(" ");
  };
  return {
    ...batch,
    statements: batch.statements.map((s) =>
      "body" in s && s.body.kind === "opaqueBody"
        ? ({ ...s, body: { ...s.body, text: strip(s.body.text) } } as Stmt)
        : s,
    ),
  };
};

/** Statements, through the `statements` root. */
export const sqlserverStatements = (
  modes: readonly string[] = [],
): DialectUnderTest<Stmt, Batch<Stmt>, SqlserverPrintOptions, SqlserverPrintOptions, SqlserverTokenType> => {
  const grammar = createSqlserverGrammar(modes);
  const printer = createSqlserverPrinter();
  return {
    name: `SQL Server statements (${label(modes)})`,
    parse: (text) => grammar.statements.parse(text),
    diagnose: (text) => grammar.statements.diagnose(text),
    parseScript: (text) => grammar.script.parse(text),
    stringify: (stmts, options) => printer.statements(Array.isArray(stmts) ? stmts : [stmts as Stmt], options),
    format: (text, options) => format(text, options, modes),
    lexer: createSqlserverLexer(lexFlags(modes)).lexer,
    plain: PLAIN,
    normaliseScriptItem: bodiesWithoutComments,
  };
};

/** Scripts: `parse` and `diagnose` are `parseScript` and `diagnoseScript`; `stringify` prints batches. */
export const sqlserverScripts = (
  modes: readonly string[] = [],
): DialectUnderTest<Batch<Stmt>, Batch<Stmt>, SqlserverPrintOptions, SqlserverPrintOptions, SqlserverTokenType> => {
  const grammar = createSqlserverGrammar(modes);
  const printer = createSqlserverPrinter();
  return {
    name: `SQL Server scripts (${label(modes)})`,
    parse: (text) => grammar.script.parse(text),
    diagnose: (text) => grammar.script.diagnose(text),
    parseScript: (text) => grammar.script.parse(text),
    stringify: (batches, options) =>
      printer.script(Array.isArray(batches) ? batches : [batches as Batch<Stmt>], options),
    format: (text, options) => format(text, options, modes),
    lexer: createSqlserverLexer(lexFlags(modes)).scriptLexer,
    plain: PLAIN,
    normaliseScriptItem: bodiesWithoutComments,
  };
};

/** The mode lists every SQL Server suite runs under. */
export const MODE_SETS = { default: [], QUOTED_IDENTIFIER_OFF: ["QUOTED_IDENTIFIER_OFF"] } as const satisfies Record<
  string,
  readonly string[]
>;
export type ModeSetName = keyof typeof MODE_SETS;
