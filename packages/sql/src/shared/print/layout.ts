import { type Doc, render } from "@parser-kit/core/print";
import { flat } from "./flat";

/**
 * Lays a doc out for a call's width and indent: one line through `flat` at
 * width Infinity (the default), else `render`.
 */
export const layoutFor = (
  options: { width?: number; indent?: number | string } | undefined,
): ((doc: Doc) => string) => {
  const width = options?.width ?? Number.POSITIVE_INFINITY;
  const indent = options?.indent ?? 2;
  return (doc) => (width === Number.POSITIVE_INFINITY ? flat(doc) : null) ?? render(doc, { width, indent });
};
