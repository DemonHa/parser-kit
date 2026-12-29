import { createInputStream, ParseError } from "@parser-kit/core";
import { createMysqlGrammar, type Expr } from "../src/mysql/grammar";
import type { MysqlTokenType } from "../src/mysql/lexer";
import { createMysqlLexer } from "../src/mysql/lexer";
import { lexFlags } from "../src/mysql/modes";
import { createMysqlPrinter, type MysqlPrintOptions, type MysqlScriptPrintOptions } from "../src/mysql/print";
import { createMysqlScript, createMysqlScriptLexer, type ScriptItem } from "../src/mysql/script";
import type { Stmt } from "../src/mysql/tables";
import type { DialectUnderTest } from "./harness/dialect";

// MySQL as the runners in `harness/` see it, one adapter per mode set: one
// whose `parse` reads one expression, and one whose `parse` reads statements
// and whose `parseScript` and `format` read whole scripts. The statements
// adapter's `lexer` is the script lexer, so `withComments` never puts a comment
// inside a client command's line or before a delimiter (neither type is
// `PLAIN`), and a trigger body's comments don't count as a change of its tree
// (`normaliseScriptItem`): `format` keeps them in the body, as written.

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

/** A trigger body's text without its comments, spacing collapsed: what a comment inserted into it can't change. */
const bodyWithoutComments = (item: ScriptItem, modes: readonly string[]): ScriptItem => {
  if (item.kind !== "createTrigger" || item.body.kind !== "rawBody") return item;
  const stream = createMysqlLexer(lexFlags(modes)).lexer.tokenize(createInputStream(item.body.text));
  const words: string[] = [];
  for (let token = stream.next(); token !== null; token = stream.next()) {
    if (token.type !== "comment" && token.type !== "vopen" && token.type !== "vnest" && token.type !== "vclose") {
      words.push(token.value);
    }
  }
  return { ...item, body: { ...item.body, text: words.join(" ") } };
};

export const mysqlStatements = (
  modes: readonly string[],
): DialectUnderTest<Stmt, ScriptItem, MysqlPrintOptions, MysqlScriptPrintOptions, MysqlTokenType> => {
  const grammar = createMysqlGrammar(modes);
  const printer = createMysqlPrinter(modes);
  const script = createMysqlScript(modes);
  return {
    name: `MySQL statements (${modes.length === 0 ? "default mode" : modes.join(",")})`,
    parse: (text) => grammar.statements.parse(text),
    diagnose: (text) => grammar.statements.diagnose(text),
    parseScript: (text) => script.parseScript(text),
    stringify: (stmts, options) => printer.statements(Array.isArray(stmts) ? stmts : [stmts as Stmt], options),
    format: (text, options) => printer.format(text, options),
    lexer: createMysqlScriptLexer(lexFlags(modes)),
    plain: PLAIN,
    normaliseScriptItem: (item) => bodyWithoutComments(item, modes),
  };
};
