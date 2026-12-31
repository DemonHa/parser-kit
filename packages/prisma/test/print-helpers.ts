import { stripSpans } from "@parser-kit/core";
import type { PrismaDocument } from "../src/index";
import { prismaSchema } from "../src/index";
import { NotPrintableError, type StringifyOptions, stringify } from "../src/print/index";

// What the printer tests share: the option matrix and the round-trip check.

/** Every round trip runs under each of these. */
export const OPTIONS: readonly StringifyOptions[] = [{}, { indent: "\t" }, { indent: 0 }, { indent: 4, align: false }];

/** `stripSpans` as JSON, for an exact comparison that reports nicely. */
export const shape = (tree: unknown): string => JSON.stringify(stripSpans(tree as object));

/**
 * The guarantee for one tree under one option: the text parses back to the same tree (spans aside) and
 * prints to the same text again. Returns what went wrong, or null.
 */
export const roundTrip = (tree: PrismaDocument, options: StringifyOptions): string | null => {
  const text = stringify(tree, options);
  let back: PrismaDocument;
  try {
    back = prismaSchema.parse(text);
  } catch (error) {
    return `doesn't parse back: ${String(error)}\n${text}`;
  }
  if (shape(back) !== shape(tree)) return `parses back to a different tree:\n${text}`;
  const again = stringify(back, options);
  if (again !== text) return `isn't idempotent:\n${text}\n---\n${again}`;
  return null;
};

/** The `NotPrintableError` reason `run` throws, or null when it doesn't throw one. */
export const reasonOf = (run: () => unknown): string | null => {
  try {
    run();
    return null;
  } catch (error) {
    if (error instanceof NotPrintableError) return error.reason;
    throw error;
  }
};
