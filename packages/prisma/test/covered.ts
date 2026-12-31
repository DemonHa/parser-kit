// The corpus documents the grammar covers, which the acceptance differential and the parity harness
// read: since the models slice, every single-file document of the corpus, and each file of each schema
// folder (`multi`) read as a single-file document, until the schema-folder slice checks the sets whole.
//
// `syntaxValid` is false for the documents both engines reject with a syntax error: parity keeps them
// out of the AST golden (they are in the diagnostics golden), and `parity.test.ts` pins that list
// against what `diagnose` reports.

import { CORPUS, type CorpusEntry, schemaFiles } from "./corpus/corpus";

export interface CoveredDocument {
  /** The file's path in the corpus. */
  name: string;
  entry: CorpusEntry;
  text: string;
  syntaxValid: boolean;
}

/** The covered documents with a syntax error, which both engines report too. */
export const SYNTAX_INVALID: ReadonlySet<string> = new Set(["engine-tests/views/garbage_field_definition.prisma"]);

export const COVERED: readonly CoveredDocument[] = CORPUS.flatMap((entry) =>
  schemaFiles(entry).map(([name, text]) => ({ name, entry, text, syntaxValid: !SYNTAX_INVALID.has(name) })),
);
