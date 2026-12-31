// The corpus documents the grammar covers, which the acceptance differential and the parity harness
// read: since the models slice, every single-file document of the corpus, and each file of each schema
// folder (`multi`), which parses on its own, as in the engine (parity's per-file trees). Since the
// schema-folder slice, the acceptance differential asks the engines about the folders whole
// (`COVERED_SETS`) and about the single-file documents alone (`SINGLE_DOCUMENTS`).
//
// `syntaxValid` is false for the documents both engines reject with a syntax error: parity keeps them
// out of the AST golden (they are in the diagnostics golden), and `parity.test.ts` pins that list
// against what `diagnose` reports.

import { CORPUS, type CorpusEntry, schemaFiles } from "./corpus/corpus";
import type { SchemaFile } from "./oracle/engines";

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

/** The covered documents that aren't a schema folder's files. */
export const SINGLE_DOCUMENTS: readonly CoveredDocument[] = COVERED.filter(
  (document) => document.entry.files === undefined,
);

/** A covered schema folder: its path in the corpus and its files, in the order the engines get them. */
export interface CoveredSet {
  name: string;
  entry: CorpusEntry;
  files: readonly SchemaFile[];
}

export const COVERED_SETS: readonly CoveredSet[] = CORPUS.filter((entry) => entry.files !== undefined).map((entry) => ({
  name: entry.path,
  entry,
  files: schemaFiles(entry),
}));
