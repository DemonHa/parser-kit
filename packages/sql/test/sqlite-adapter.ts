import { createInputStream, ParseError } from "@parser-kit/core";
import { createSqliteGrammar, type Expr, type ScriptItem, type Statement } from "../src/sqlite/grammar";
import { createSqliteLexer, type SqliteTokenType } from "../src/sqlite/lexer";
import { createSqlitePrinter, type SqlitePrintOptions, type SqliteScriptPrintOptions } from "../src/sqlite/print";
import { format, type SqliteFormatOptions } from "../src/sqlite/print/format";
import type { DialectUnderTest } from "./harness/dialect";

// SQLite as the runners in `harness/` see it: `sqliteExpressions()` reads one
// expression, `sqliteStatements()` the statements parsed so far (L4: DDL; L5:
// queries, views and CREATE TABLE … AS; L7: session statements; L6: DML and
// triggers).
// `sqliteScripts()` reads sqlite3 CLI scripts (L8): statements and
// dot-commands, printed by the printer's `script` and formatted by `format`.

/** Token types whose span starts where the token does, so a comment may go right before one. */
export const PLAIN: ReadonlySet<SqliteTokenType> = new Set([
  "ident",
  "qident",
  "string",
  "blob",
  "number",
  "param",
  "op",
  "punc",
]);

const notYet = (what: string) => () => {
  throw new Error(`${what} is not available while the SQLite grammar reads expressions only`);
};

export const sqliteExpressions = (): DialectUnderTest<Expr, never, SqlitePrintOptions, never, SqliteTokenType> => {
  const grammar = createSqliteGrammar();
  const printer = createSqlitePrinter();
  return {
    name: "SQLite expressions",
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
    lexer: createSqliteLexer().lexer,
    plain: PLAIN,
  };
};

export const sqliteStatements = (): DialectUnderTest<Statement, never, SqlitePrintOptions, never, SqliteTokenType> => {
  const grammar = createSqliteGrammar();
  const printer = createSqlitePrinter();
  return {
    name: "SQLite statements",
    parse: (text) => grammar.statements.parse(text),
    // No recovery yet (L8's scripts): the first error ends the parse.
    diagnose: (text) => {
      try {
        return grammar.statements.diagnose(text);
      } catch (error) {
        if (error instanceof ParseError) return { ast: null, errors: [error] };
        throw error;
      }
    },
    parseScript: notYet("parseScript"),
    stringify: (stmts, options) => printer.statements(Array.isArray(stmts) ? stmts : [stmts as Statement], options),
    format: notYet("format"),
    lexer: createSqliteLexer().lexer,
    plain: PLAIN,
  };
};

export const sqliteScripts = (): DialectUnderTest<
  ScriptItem,
  ScriptItem,
  SqliteScriptPrintOptions,
  SqliteFormatOptions,
  SqliteTokenType
> => {
  const grammar = createSqliteGrammar();
  const printer = createSqlitePrinter();
  return {
    name: "SQLite scripts",
    parse: (text) => grammar.script.parse(text),
    diagnose: (text) => grammar.script.diagnose(text),
    parseScript: (text) => grammar.script.parse(text),
    stringify: (items, options) => printer.script(Array.isArray(items) ? items : [items as ScriptItem], options),
    format,
    // A dot-command or `#` line is no `plain` type: a comment put before one would make it SQL.
    lexer: createSqliteLexer().scriptLexer,
    plain: PLAIN,
    normaliseScriptItem: withoutArgComments,
  };
};

/**
 * A virtual table's module arguments keep their comments (the tree holds them
 * as written): compared without them, each argument's tokens joined by one
 * space, so a comment put inside one reads as the same script.
 */
const withoutArgComments = (item: ScriptItem): ScriptItem => {
  const args = (s: Statement): Statement => {
    if (s.kind !== "createVirtualTable" || s.args === undefined) return s;
    const plain = s.args.map((arg) => {
      const words: string[] = [];
      const stream = createSqliteLexer().lexer.tokenize(createInputStream(arg));
      for (let token = stream.next(); token !== null; token = stream.next()) {
        if (token.type !== "comment") words.push(token.value);
      }
      return words.join(" ");
    });
    return { ...s, args: plain };
  };
  if (item.kind === "dotCommand") return item;
  return item.kind === "explain" ? { ...item, stmt: args(item.stmt) as typeof item.stmt } : args(item);
};
