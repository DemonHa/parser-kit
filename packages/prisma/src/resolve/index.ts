// The `@parser-kit/prisma/resolve` entry: the semantic pass, apart from the parser so that a bundle
// which only parses leaves it out.

import type { ParseError } from "@parser-kit/core";
import type { PrismaDocument } from "../ast";
import type { FileError, PrismaSchemaFiles } from "../files";
import { sorted } from "./errors";
import type { PrismaModel } from "./model";
import { resolveFiles } from "./resolve";

export type * from "./model";

/**
 * Resolves a parsed document: its model (the datasource, generators, models, views, composite types and
 * enums, with their attributes read), its semantic errors and its warnings (constructs behind preview
 * features), each sorted by position, and the relations between the models. A bad item is reported and left out.
 */
export function resolve(document: PrismaDocument): { model: PrismaModel; errors: ParseError[]; warnings: ParseError[] };
/**
 * Resolves a schema folder (`prismaSchema.parseFiles`): its files share one namespace, as Prisma merges
 * them. Each error and warning carries its file's path; they come in file order, then by position.
 */
export function resolve(files: PrismaSchemaFiles): { model: PrismaModel; errors: FileError[]; warnings: FileError[] };
export function resolve(input: PrismaDocument | PrismaSchemaFiles) {
  if ("type" in input) {
    const { model, report } = resolveFiles([{ path: null, document: input }]);
    return { model, errors: sorted(report.errors), warnings: sorted(report.warnings) };
  }
  const files = input.files.map((file) => ({ path: file.path, document: file.ast }));
  const { model, report } = resolveFiles(files);
  // File order, then position: by the file each error came from, not its path, which two files may share.
  const withPaths = (errors: ParseError[]): FileError[] =>
    sorted(errors)
      .map((error) => ({ error, file: report.files.get(error) ?? 0 }))
      .sort((a, b) => a.file - b.file)
      .map(({ error, file }) => ({ path: files[file]!.path, error }));
  return { model, errors: withPaths(report.errors), warnings: withPaths(report.warnings) };
}
