// The parse-only entry of @parser-kit/prisma. The lexer is public for highlighters; the grammar's
// rules are internals and stay out. The package is private until its first release (see AGENTS.md).

import { defineGrammar, type Grammar, type ParseError } from "@parser-kit/core";
import type { PrismaDocument } from "./ast";
import { diagnoseFiles, type FileError, type PrismaSchemaFiles, type PrismaSourceFile, parseFiles } from "./files";
import { document } from "./grammar/root";
import { type PrismaTokenType, prismaLexer } from "./lexer";

export type * from "./ast";
export type { FileError, PrismaFile, PrismaSchemaFiles, PrismaSourceFile } from "./files";
export { type PrismaTokenType, prismaLexer } from "./lexer";

let grammar: Grammar<PrismaDocument, PrismaTokenType> | undefined;

/** The grammar, built on first use, so that importing the package builds nothing. */
const built = () => {
  grammar ??= defineGrammar({
    lexer: prismaLexer,
    root: document,
    errorReporting: { propagateLexerErrors: true },
  });
  return grammar;
};

const diagnose = (text: string) => built().diagnose(text);

/**
 * The Prisma Schema Language parser. `parse` throws the first syntax error; `diagnose` collects them
 * instead, with the tree it recovered. `parseFiles` and `diagnoseFiles` read a schema folder
 * (`prismaSchemaFolder`): the files given, in their order, each parsed on its own; `parseFiles` throws
 * the first file with an error's first error. The methods are plain functions, so they can be detached.
 */
export const prismaSchema: {
  readonly parse: (text: string) => PrismaDocument;
  readonly diagnose: (text: string) => { ast: PrismaDocument; errors: ParseError[] };
  readonly parseFiles: (files: readonly PrismaSourceFile[]) => PrismaSchemaFiles;
  readonly diagnoseFiles: (files: readonly PrismaSourceFile[]) => { schema: PrismaSchemaFiles; errors: FileError[] };
} = /* @__PURE__ */ Object.freeze({
  parse: (text: string): PrismaDocument => built().parse(text),
  diagnose,
  parseFiles: (files: readonly PrismaSourceFile[]) => parseFiles(files, diagnose),
  diagnoseFiles: (files: readonly PrismaSourceFile[]) => diagnoseFiles(files, diagnose),
});
