// Schema folders (`prismaSchemaFolder`): Prisma reads every `.prisma` file of a folder as one schema,
// with no imports between them. Each file parses on its own, as in the engine: a block left open at
// the end of one file doesn't run into the next, and spans count from each file's own first row. The
// package never reads a file system, so the caller passes the files; they keep the order given, and
// errors come in that order, as the engine reports them. Which names the files share is `resolve()`'s.

import type { ParseError } from "@parser-kit/core";
import type { PrismaDocument } from "./ast";

/** A schema file to read: its path (kept as given, as the engine reports it) and its text. */
export interface PrismaSourceFile {
  path: string;
  text: string;
}

/** A read file: its path and its tree. */
export interface PrismaFile {
  path: string;
  ast: PrismaDocument;
}

/** A schema folder's files, in the order given. */
export interface PrismaSchemaFiles {
  files: PrismaFile[];
}

/** A syntax error in one file of a schema folder. */
export interface FileError {
  path: string;
  error: ParseError;
}

type Diagnose = (text: string) => { ast: PrismaDocument; errors: ParseError[] };

/** Every file's tree and errors: in file order, then each file's own order. */
export const diagnoseFiles = (
  files: readonly PrismaSourceFile[],
  diagnose: Diagnose,
): { schema: PrismaSchemaFiles; errors: FileError[] } => {
  const read: PrismaFile[] = [];
  const errors: FileError[] = [];
  for (const { path, text } of files) {
    const { ast, errors: own } = diagnose(text);
    read.push({ path, ast });
    for (const error of own) errors.push({ path, error });
  }
  return { schema: { files: read }, errors };
};

/** The files' trees; throws the first file with an error's first error, the one `parse` throws for it. */
export const parseFiles = (files: readonly PrismaSourceFile[], diagnose: Diagnose): PrismaSchemaFiles => {
  const { schema, errors } = diagnoseFiles(files, diagnose);
  if (errors[0] !== undefined) throw errors[0].error;
  return schema;
};
