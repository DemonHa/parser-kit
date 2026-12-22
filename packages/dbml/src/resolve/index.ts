// The `@parser-kit/dbml/resolve` entry: the semantic pass, apart from the
// parser so that a bundle which only parses leaves it out.

import type { ParseError } from "@parser-kit/core";
import type { DbmlDocument } from "../ast";
import type { DbmlWorkspace, FileError } from "../workspace";
import type { DbmlModel } from "./model";
import { resolveDocument } from "./resolve";
import { resolveWorkspace } from "./workspace";

export type * from "./model";

/** Resolves a parsed document: its model, and its semantic errors in source order. Its imports aren't loaded. */
export function resolve(doc: DbmlDocument): { model: DbmlModel; errors: ParseError[] };
/** Resolves a loaded workspace: the entry file's model, and every file's semantic errors, each with its file's path. */
export function resolve(workspace: DbmlWorkspace): { model: DbmlModel; errors: FileError[] };
export function resolve(input: DbmlDocument | DbmlWorkspace) {
  return input.type === "workspace" ? resolveWorkspace(input) : resolveDocument(input);
}
