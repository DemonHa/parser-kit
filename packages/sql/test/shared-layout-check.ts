// Holds `layoutFor`'s one-line shortcut to `render`, byte for byte, through
// each dialect's own printer. A test file mocks `src/shared/print/layout` with
// `checkedLayout`, so every layout a printer asks for is also rendered in full
// and any difference recorded; `describeLayoutEquality` then prints every
// corpus text at a sweep of widths, and random ones at random widths and
// indents (fast-check), and expects no difference. Each dialect has its own
// file (`shared-layout.<dialect>.test.ts`), so no worker runs them all.
import { readdirSync, readFileSync } from "node:fs";
import { type Doc, render } from "@parser-kit/core/print";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { flat } from "../src/shared/print/flat";

type LayoutModule = typeof import("../src/shared/print/layout");
type Options = { width?: number; indent?: number | string };

const mismatches: string[] = [];
let shortcuts = 0;

/** The mock's body: the real `layoutFor`, with each layout checked against `render`. */
export const checkedLayout = (actual: LayoutModule): LayoutModule => ({
  ...actual,
  layoutFor: (options?: Options) => {
    const layout = actual.layoutFor(options);
    const width = options?.width ?? Number.POSITIVE_INFINITY;
    const indent = options?.indent ?? 2;
    return (doc: Doc) => {
      const out = layout(doc);
      const full = render(doc, { width, indent });
      if (width !== Number.POSITIVE_INFINITY && flat(doc, width) !== null) shortcuts++;
      if (out !== full) {
        mismatches.push(
          `width ${width}, indent ${JSON.stringify(indent)}:\n${JSON.stringify(out)}\n!==\n${JSON.stringify(full)}`,
        );
      }
      return out;
    };
  },
});

/** Prints a parsed text at the given options. */
export type Print = (options: { width: number; indent: number | string }) => string;
/** Parses a text and returns its printer, or throws when the reading doesn't apply. */
export type Reader = (text: string) => Print;

/** A reader through a test adapter's `parse` and `stringify`. */
export const viaAdapter =
  <S>(dialect: {
    parse(text: string): S[];
    stringify(stmts: readonly S[], options?: { width?: number; indent?: number | string }): string;
  }): Reader =>
  (text) => {
    const parsed = dialect.parse(text);
    return (options) => dialect.stringify(parsed, options);
  };

/** The `.sql` files of a directory, as text. */
export const sqlFiles = (dir: URL): string[] =>
  readdirSync(dir)
    .filter((file) => file.endsWith(".sql"))
    .sort()
    .map((file) => readFileSync(new URL(file, dir), "utf8"));

/** Every string in a module's exports: arrays, records, maps and sets are searched. */
export const stringsOf = (...values: unknown[]): string[] => {
  const out = new Set<string>();
  const seen = new Set<unknown>();
  const todo = [...values];
  while (todo.length > 0) {
    const v = todo.pop();
    if (typeof v === "string") out.add(v);
    else if (v !== null && typeof v === "object" && !seen.has(v)) {
      seen.add(v);
      if (v instanceof Map) todo.push(...v.keys(), ...v.values());
      else if (v instanceof Set || Array.isArray(v)) todo.push(...v);
      else todo.push(...Object.values(v));
    }
  }
  return [...out];
};

// Each reading of each text that parses and prints (at width 80, indent 2);
// the others are left out, as are texts no reader takes.
const printable = (texts: readonly string[], readers: readonly Reader[]): Print[] => {
  const out: Print[] = [];
  for (const text of texts) {
    for (const read of readers) {
      try {
        const print = read(text);
        print({ width: 80, indent: 2 });
        out.push(print);
      } catch {
        // Not this reading, or not printable yet.
      }
    }
  }
  return out;
};

const SWEEP = [40, 60, 80, 120];
const TIMEOUT = 60_000;

const check = (print: Print, width: number, indent: number | string): void => {
  mismatches.length = 0;
  print({ width, indent });
  if (mismatches.length > 0) throw new Error(mismatches.join("\n\n"));
};

/**
 * Every printable reading of `texts`, at widths 40, 60, 80 and 120 (indent 2),
 * and random ones at random widths and indents: `layoutFor`'s output equals
 * `render`'s. `min` is a floor on the readings found, so a corpus that stops
 * parsing doesn't pass empty.
 */
export const describeLayoutEquality = (
  dialect: string,
  texts: readonly string[],
  readers: readonly Reader[],
  min: number,
): void => {
  describe(`${dialect}: layoutFor's one-line shortcut equals render`, () => {
    const prints = printable(texts, readers);

    it(
      "on every corpus text at widths 40, 60, 80 and 120",
      () => {
        expect(prints.length).toBeGreaterThanOrEqual(min);
        shortcuts = 0;
        for (const print of prints) for (const width of SWEEP) check(print, width, 2);
        // The sweep takes the shortcut, so it tests something.
        expect(shortcuts).toBeGreaterThan(0);
      },
      TIMEOUT,
    );

    it(
      "on random corpus texts at random widths and indents",
      () => {
        fc.assert(
          fc.property(
            fc.nat({ max: prints.length - 1 }),
            fc.oneof(fc.integer({ min: 0, max: 160 }), fc.constant(80), fc.constant(Number.POSITIVE_INFINITY)),
            fc.constantFrom<number | string>(2, 4, "\t"),
            (i, width, indent) => check(prints[i]!, width, indent),
          ),
          { numRuns: 200, seed: 20261229 },
        );
      },
      TIMEOUT,
    );
  });
};
