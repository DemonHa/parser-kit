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
 * features), each sorted by position. A bad item is reported and left out; relations come later.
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
  const order = new Map(files.map((file, i) => [file.path, i]));
  const withPaths = (errors: ParseError[]): FileError[] => {
    const byFile = sorted(errors).map((error) => ({ path: report.paths.get(error) ?? "", error }));
    return byFile.sort((a, b) => (order.get(a.path) ?? 0) - (order.get(b.path) ?? 0));
  };
  return { model, errors: withPaths(report.errors), warnings: withPaths(report.warnings) };
}
