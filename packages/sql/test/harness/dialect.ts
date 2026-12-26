import type { Lexer, ParseError } from "@parser-kit/core";

// What the test runners in this folder need from a dialect: its methods, the
// lexer that keeps comments, and the one dialect rule a generic runner can't
// know. A dialect's tests build one of these (PostgreSQL's is
// `../postgres-adapter.ts`) and hand it to each runner.
export interface DialectUnderTest<Stmt, Item, Options, FormatOptions, TokenType extends string = string> {
  /** In messages only. */
  name: string;
  parse(sql: string): Stmt[];
  diagnose(sql: string): { ast: unknown; errors: ParseError[] };
  parseScript(sql: string): Item[];
  stringify(stmts: Stmt | readonly Stmt[], options?: Options): string;
  format(text: string, options?: FormatOptions): string;
  /** Tokens with comments kept. */
  lexer: Lexer<TokenType>;
  /** Token types whose span starts where the token does, so a comment may go right before one. */
  plain: ReadonlySet<TokenType>;
  /** A script item as `format` must keep it, where that differs from how `parseScript` reads it. */
  normaliseScriptItem?(item: Item): Item;
}

/** Any adapter, for runners that don't look at the types. */
export type AnyDialect = DialectUnderTest<any, any, any, any, any>;
/** An adapter whose `stringify` takes options `O`, so a runner's options are checked against it. */
export type PrintsWith<O> = DialectUnderTest<any, any, O, any, any>;
/** An adapter whose `format` takes options `F`. */
export type FormatsWith<F> = DialectUnderTest<any, any, any, F, any>;
