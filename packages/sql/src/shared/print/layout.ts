import { type Doc, render } from "@parser-kit/core/print";
import { flat } from "./flat";

/**
 * Lays a doc out for a call's width and indent: one line through `flat` when
 * the doc fits the width (at width Infinity, the default, whenever `flat` can),
 * else `render`, which gives the same text for a doc that fits (see `flat`).
 */
export const layoutFor = (
  options: { width?: number; indent?: number | string } | undefined,
): ((doc: Doc) => string) => {
  const width = options?.width ?? Number.POSITIVE_INFINITY;
  const indent = options?.indent ?? 2;
  // At a finite width every doc used to reach `render`, which throws a
  // RangeError for a negative or infinite indent; a one-line doc still does.
  const check = width !== Number.POSITIVE_INFINITY && typeof indent === "number";
  return (doc) => {
    const one = flat(doc, width);
    if (one === null) return render(doc, { width, indent });
    if (check) " ".repeat(indent as number);
    return one;
  };
};
