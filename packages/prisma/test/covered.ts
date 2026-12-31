// The corpus documents the grammar covers so far, which the acceptance differential and the parity
// harness read. The lexer and config slice covers the `hand` documents (all config blocks) and the
// prisma-engines tests that hold only config blocks; the models slice widens this to every
// single-file document.

import { CORPUS, type CorpusEntry } from "./corpus/corpus";

const CONFIG_ONLY_ENGINE_TESTS = new Set([
  "engine-tests/datasource/url_named_arg.prisma",
  "engine-tests/datasource/url_same_as_shadow.prisma",
  "engine-tests/generator/missing_property_value.prisma",
]);

export const isCovered = (entry: CorpusEntry): boolean =>
  entry.group === "hand" || CONFIG_ONLY_ENGINE_TESTS.has(entry.path);

export const COVERED: readonly CorpusEntry[] = CORPUS.filter(isCovered);
