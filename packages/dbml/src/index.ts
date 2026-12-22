// The package entry: `@parser-kit/dbml` resolves here. The lexer is public for
// highlighters; the parse stream, the raw-name lookup and the grammar rules
// are internals and stay out.

import { defineGrammar, type ParseError } from "@parser-kit/core";
import type { DbmlDocument } from "./ast";
import { document } from "./grammar/root";
import { dbmlParseLexer } from "./lexer";
import {
  type AsyncWorkspaceHost,
  type DbmlWorkspace,
  type FileError,
  loadAsync,
  loadSync,
  type WorkspaceHost,
} from "./workspace";

export type * from "./ast";
export { type DbmlTokenType, dbmlLexer } from "./lexer";
export type { AsyncWorkspaceHost, DbmlFile, DbmlWorkspace, FileError, FileImport, WorkspaceHost } from "./workspace";

const grammar = defineGrammar({
  lexer: dbmlParseLexer,
  root: document,
  strictDelimited: true,
  errorReporting: { propagateLexerErrors: true },
});

const diagnose = (text: string) => grammar.diagnose(text);

// `parse…` throws `diagnose…`'s first error: the first file with errors, in
// load order, and that file's first error, the one `dbml.parse` would throw.
const orThrow = ({ workspace, errors }: { workspace: DbmlWorkspace; errors: FileError[] }): DbmlWorkspace => {
  if (errors[0] !== undefined) throw errors[0].error;
  return workspace;
};

/**
 * The DBML parser. `parse` throws at the first error; `diagnose` collects
 * errors instead of throwing. The `…Workspace` methods load an entry file and
 * every file its `use` / `reuse` statements reach, through `host.read`.
 */
export const dbml: {
  parse(text: string): DbmlDocument;
  diagnose(text: string): { ast: DbmlDocument; errors: ParseError[] };
  parseWorkspace(entry: string, host: WorkspaceHost): DbmlWorkspace;
  diagnoseWorkspace(entry: string, host: WorkspaceHost): { workspace: DbmlWorkspace; errors: FileError[] };
  parseWorkspaceAsync(entry: string, host: AsyncWorkspaceHost): Promise<DbmlWorkspace>;
  diagnoseWorkspaceAsync(
    entry: string,
    host: AsyncWorkspaceHost,
  ): Promise<{ workspace: DbmlWorkspace; errors: FileError[] }>;
} = Object.freeze({
  parse: (text: string): DbmlDocument => grammar.parse(text),
  diagnose,
  parseWorkspace: (entry: string, host: WorkspaceHost) => orThrow(loadSync(entry, host, diagnose)),
  diagnoseWorkspace: (entry: string, host: WorkspaceHost) => loadSync(entry, host, diagnose),
  parseWorkspaceAsync: async (entry: string, host: AsyncWorkspaceHost) =>
    orThrow(await loadAsync(entry, host, diagnose)),
  diagnoseWorkspaceAsync: (entry: string, host: AsyncWorkspaceHost) => loadAsync(entry, host, diagnose),
});
