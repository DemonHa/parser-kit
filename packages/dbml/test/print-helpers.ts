import { stripSpans } from "@parser-kit/core";
import type { DbmlDocument, Element, Setting, TableItem } from "../src/ast";
import { dbml } from "../src/index";
import { NotPrintableError, type StringifyOptions, stringify } from "../src/print/index";

// What the printer tests share: the option matrix, the round-trip check, and
// which trees use a kind the printer doesn't print yet.

/** Every round trip runs under each of these. */
export const OPTIONS: readonly StringifyOptions[] = [
  {},
  { indent: "\t" },
  { indent: 0 },
  { indent: 4, width: 40 },
  { indent: "\t", width: 1 },
];

const STUB_ELEMENTS = new Set(["dep", "diagramView", "metadata", "use"]);

const hasDepSetting = (settings: readonly Setting[] | undefined): boolean =>
  settings?.some((s) => s.kind === "dep") === true;

/**
 * True when the tree uses a kind M1a doesn't print yet: a Dep, DiagramView,
 * Metadata or `use` / `reuse` element, front matter, or a `dep:` setting.
 */
export const usesStub = (tree: DbmlDocument): boolean =>
  tree.frontMatter !== undefined ||
  tree.elements.some(
    (e) =>
      STUB_ELEMENTS.has(e.type) ||
      (e.type === "table" &&
        (hasDepSetting(e.settings) || e.items.some((i) => i.type === "column" && hasDepSetting(i.settings)))),
  );

/** `stripSpans` as JSON, for an exact comparison that reports nicely. */
export const shape = (tree: unknown): string => JSON.stringify(stripSpans(tree as object));

/**
 * The guarantee for one tree under one option: the text parses back to the
 * same tree (spans aside) and prints to the same text again. Returns what went
 * wrong, or null.
 */
export const roundTrip = (tree: DbmlDocument, options: StringifyOptions): string | null => {
  const text = stringify(tree, options);
  let back: DbmlDocument;
  try {
    back = dbml.parse(text);
  } catch (error) {
    return `doesn't parse back: ${String(error)}\n${text}`;
  }
  if (shape(back) !== shape(tree)) return `parses back to a different tree:\n${text}`;
  const again = stringify(back, options);
  if (again !== text) return `isn't idempotent:\n${text}\n---\n${again}`;
  return null;
};

/** An element printed alone parses as a one-element document holding it. */
export const elementRoundTrip = (element: Element, options: StringifyOptions): string | null => {
  const text = stringify(element, options);
  try {
    const back = dbml.parse(text).elements;
    return back.length === 1 && shape(back[0]) === shape(element) ? null : `reads back differently:\n${text}`;
  } catch (error) {
    return `doesn't parse back: ${String(error)}\n${text}`;
  }
};

/** A table item printed alone reads back the same inside the body it came from. */
export const itemRoundTrip = (
  item: TableItem,
  body: "Table t" | "TablePartial p",
  options: StringifyOptions,
): string | null => {
  const text = `${body} {\n${stringify(item, options)}\n}\n`;
  try {
    const parent = dbml.parse(text).elements[0] as { items: TableItem[] };
    return parent.items.length === 1 && shape(parent.items[0]) === shape(item)
      ? null
      : `reads back differently:\n${text}`;
  } catch (error) {
    return `doesn't parse back: ${String(error)}\n${text}`;
  }
};

/** The `reason` of the `NotPrintableError` `run` throws, or null when it doesn't throw one. */
export const reasonOf = (run: () => unknown): string | null => {
  try {
    run();
    return null;
  } catch (error) {
    if (error instanceof NotPrintableError) return error.reason;
    throw error;
  }
};

/**
 * Documents that use a kind M1a doesn't print yet (Dep, DiagramView,
 * Metadata, `use` / `reuse`, front matter, the `dep:` setting). M1b prints
 * them and removes this list. A test in print-roundtrip.test.ts holds it to exactly the documents
 * whose `stringify` throws `not-yet-printable`.
 */
export const PRINT_PENDING: ReadonlySet<string> = new Set([
  "architecture file",
  "dep across schemas",
  "dep block",
  "dep body value an expression",
  "dep inline settings",
  "dep named note in a body",
  "dep short forms",
  "dep with two edges on a line",
  "diagram view comma-separated names",
  "diagram view layout",
  "diagram view two names on a line",
  "diagram view unknown block",
  "diagram views",
  "empty front matter",
  "front matter before a schema",
  "front matter only",
  "front matter with CRLF",
  "front matter with odd lines",
  "metadata bare word value",
  "metadata blocks",
  "metadata known key of the wrong type",
  "metadata layout",
  "metadata note color of the wrong type",
  "metadata two fields on a line",
  "second front matter",
  "use a list",
  "use everything",
  "use layout",
  "use with an unknown kind",
  "use with two specifiers on a line",
]);

// --- Names ---

const KEYWORDS = [
  "table",
  "ref",
  "enum",
  "project",
  "note",
  "indexes",
  "checks",
  "records",
  "pk",
  "null",
  "not",
  "default",
  "unique",
  "increment",
  "as",
  "tablegroup",
  "tablepartial",
  "dep",
  "diagramview",
  "metadata",
  "use",
  "reuse",
  "true",
  "false",
  "none",
  "primary",
  "key",
  "asc",
  "desc",
  "type",
  "name",
  "color",
  "headercolor",
  "check",
  "example",
  "inactive",
  "delete",
  "update",
  "cascade",
  "from",
];
const caseVariants = (word: string) => [word, word.toUpperCase(), word[0]!.toUpperCase() + word.slice(1)];

/** Names to try in every position: keywords, digit-led words, Unicode, and names that need quotes. */
export const NAMES = [
  ...KEYWORDS.flatMap(caseVariants),
  "2fa",
  "2fa_code",
  "1e5x",
  "1e-5x",
  "1E+5_a",
  "1e+5x",
  "123",
  "1e5",
  "1.5",
  "_x",
  "x1",
  "bảng",
  "日本",
  "café",
  "x\u0301",
  "ß",
  "𝑥",
  "𠀀",
  "x٣",
  "a b",
  "a-b",
  "a.b",
  'a"b',
  "a'b",
  "a\\b",
  "a\nb",
  "a\tb",
  " x",
  "x ",
  "",
];
