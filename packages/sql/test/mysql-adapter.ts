import { ParseError } from "@parser-kit/core";
import { createMysqlGrammar, type Expr } from "../src/mysql/grammar";
import type { MysqlTokenType } from "../src/mysql/lexer";
import { createMysqlLexer } from "../src/mysql/lexer";
import { lexFlags } from "../src/mysql/modes";
import { createMysqlPrinter, type MysqlPrintOptions } from "../src/mysql/print";
import type { Stmt } from "../src/mysql/tables";
import type { DialectUnderTest } from "./harness/dialect";

// MySQL as the runners in `harness/` see it, one adapter per mode set: one
// whose `parse` reads one expression, and one whose `parse` reads statements
// (queries, CREATE TABLE and CREATE INDEX, DML and session statements so far). `parseScript` and `format` come with
// scripts; no runner these adapters serve calls them.

/** Token types whose span starts where the token does, so a comment may go right before one. */
export const PLAIN: ReadonlySet<MysqlTokenType> = new Set([
  "ident",
  "qident",
  "number",
  "op",
  "punc",
  "param",
  "uservar",
  "sysvar",
  "qsysvar",
]);

const notYet = (what: string) => () => {
  throw new Error(`${what} is not available until the MySQL grammar reads scripts`);
};

export const mysqlExpressions = (
  modes: readonly string[],
): DialectUnderTest<Expr, never, MysqlPrintOptions, never, MysqlTokenType> => {
  const grammar = createMysqlGrammar(modes);
  const printer = createMysqlPrinter(modes);
  return {
    name: `MySQL expressions (${modes.length === 0 ? "default mode" : modes.join(",")})`,
    parse: (text) => [grammar.expression.parse(text)],
    // One expression has no sync point to recover at: its error ends the parse.
    diagnose: (text) => {
      try {
        return grammar.expression.diagnose(text);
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
    lexer: createMysqlLexer(lexFlags(modes)).lexer,
    plain: PLAIN,
  };
};

export const mysqlStatements = (
  modes: readonly string[],
): DialectUnderTest<Stmt, never, MysqlPrintOptions, never, MysqlTokenType> => {
  const grammar = createMysqlGrammar(modes);
  const printer = createMysqlPrinter(modes);
  return {
    name: `MySQL statements (${modes.length === 0 ? "default mode" : modes.join(",")})`,
    parse: (text) => grammar.statements.parse(text),
    diagnose: (text) => grammar.statements.diagnose(text),
    parseScript: notYet("parseScript"),
    stringify: (stmts, options) => printer.statements(Array.isArray(stmts) ? stmts : [stmts as Stmt], options),
    format: notYet("format"),
    lexer: createMysqlLexer(lexFlags(modes)).lexer,
    plain: PLAIN,
  };
};
