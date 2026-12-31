// The `@parser-kit/prisma/resolve` entry: the semantic pass, apart from the parser so that a bundle
// which only parses leaves it out.

import type { ParseError } from "@parser-kit/core";
import type { PrismaDocument } from "../ast";
import { sorted } from "./errors";
import type { PrismaModel } from "./model";
import { resolveDocument } from "./resolve";

export type * from "./model";

/**
 * Resolves a parsed document: its model (the datasource, generators, models, views, composite types and
 * enums, with their attributes read), its semantic errors and its warnings (constructs behind preview
 * features), each sorted by position. A bad item is reported and left out; relations come later.
 */
export function resolve(document: PrismaDocument): {
  model: PrismaModel;
  errors: ParseError[];
  warnings: ParseError[];
} {
  const { model, errors, warnings } = resolveDocument(document);
  return { model, errors: sorted(errors), warnings: sorted(warnings) };
}
