// The parse-only entry of @parser-kit/prisma. The lexer is public for highlighters; the grammar's
// rules are internals and stay out. The package is private until its first release (see AGENTS.md).

import { defineGrammar, type Grammar, type ParseError } from "@parser-kit/core";
import type { PrismaDocument } from "./ast";
import { document } from "./grammar/root";
import { prismaLexer } from "./lexer";

export type * from "./ast";
export { type PrismaTokenType, prismaLexer } from "./lexer";

let grammar:
  | Grammar<PrismaDocument, "ident" | "number" | "string" | "punc" | "comment" | "docComment" | "blockComment">
  | undefined;

/** The grammar, built on first use, so that importing the package builds nothing. */
const built = () => {
  grammar ??= defineGrammar({
    lexer: prismaLexer,
    root: document,
    errorReporting: { propagateLexerErrors: true },
  });
  return grammar;
};

/**
 * The Prisma Schema Language parser. `parse` throws the first syntax error; `diagnose` collects them
 * instead, with the tree it recovered. The methods are plain functions, so they can be detached.
 */
export const prismaSchema: {
  readonly parse: (text: string) => PrismaDocument;
  readonly diagnose: (text: string) => { ast: PrismaDocument; errors: ParseError[] };
} = /* @__PURE__ */ Object.freeze({
  parse: (text: string): PrismaDocument => built().parse(text),
  diagnose: (text: string) => built().diagnose(text),
});
