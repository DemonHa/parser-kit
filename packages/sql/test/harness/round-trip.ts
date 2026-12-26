import { stripSpans } from "@parser-kit/core";
import { fieldCoverage } from "@parser-kit/core/print/testing";
import { expect } from "vitest";
import type { AnyDialect, PrintsWith } from "./dialect";

// The printer's round-trip runners (P1, P2, P4) and the P3 golden text, over
// the statements a dialect parses from its sources and can print. Each returns
// what failed; the test file asserts it is empty, and takes P3's snapshot.

/** The widths every round trip runs at: one line, the default, narrow, and a break at every chance. */
export const WIDTHS = [Number.POSITIVE_INFINITY, 80, 40, 1];

export type Case<Stmt> = { source: string; stmt: Stmt };

/**
 * Every statement of `sources` the printer prints, and a count by kind of
 * those it doesn't print yet. `notPrintable` names the kind an error reports
 * when it is the dialect's not-yet-printable error, and is undefined for any
 * other error, which is rethrown.
 */
export const collectPrintable = <Stmt>(
  d: AnyDialect,
  sources: readonly string[],
  notPrintable: (error: unknown) => string | undefined,
): { printable: Case<Stmt>[]; skipped: Map<string, number> } => {
  const printable: Case<Stmt>[] = [];
  const skipped = new Map<string, number>();
  for (const source of sources) {
    for (const stmt of d.parse(source) as Stmt[]) {
      try {
        d.stringify(stmt);
        printable.push({ source, stmt });
      } catch (error) {
        const kind = notPrintable(error);
        if (kind === undefined) throw error;
        // A statement nested in another counts under its own kind.
        skipped.set(kind, (skipped.get(kind) ?? 0) + 1);
      }
    }
  }
  return { printable, skipped };
};

// A failure line: the source, what was printed, and the first line of the error.
const failure = <Stmt>(d: AnyDialect, source: string, stmt: Stmt, options: unknown, error: unknown): string => {
  let out: string;
  try {
    out = d.stringify(stmt, options);
  } catch (e) {
    out = `(threw ${String(e)})`;
  }
  return `${JSON.stringify(options)}: ${source}\n  printed: ${out}\n  ${String(error).split("\n")[0]}`;
};

/** P1: each statement printed with `options` parses back to the same tree. */
export const parsesBack = <Stmt, O>(d: PrintsWith<O>, printable: readonly Case<Stmt>[], options: O): string[] => {
  const failures: string[] = [];
  for (const { source, stmt } of printable) {
    try {
      expect(stripSpans(d.parse(d.stringify(stmt, options)))).toStrictEqual(stripSpans([stmt]));
    } catch (error) {
      failures.push(failure(d, source, stmt, options, error));
    }
  }
  return failures;
};

/** P2: printing what was printed gives the same text, at each width. */
export const idempotent = <Stmt, O extends { width?: number }>(
  d: PrintsWith<O>,
  printable: readonly Case<Stmt>[],
  widths: readonly number[] = WIDTHS,
): string[] => {
  const failures: string[] = [];
  for (const { source, stmt } of printable) {
    for (const width of widths) {
      const once = d.stringify(stmt, { width } as O);
      const twice = d.stringify(d.parse(once), { width } as O);
      if (twice !== once) failures.push(`width ${width}: ${source}\n  once:  ${once}\n  twice: ${twice}`);
    }
  }
  return failures;
};

/** P3: a family's golden text, each source as a `-- ` comment followed by its width-80 output. */
export const familyGolden = <Stmt>(d: AnyDialect, cases: readonly Case<Stmt>[]): string =>
  cases
    .map(({ source, stmt }) => `-- ${source.replace(/\n/g, "\n-- ")}\n${d.stringify(stmt, { width: 80 })}\n`)
    .join("\n");

/**
 * P4: the variants and fields of the printed trees the printer never read.
 * `kinds` lists every variant the trees may hold, so one no tree reaches is
 * reported too.
 */
export const printedCoverage = <Stmt extends object>(
  d: AnyDialect,
  printable: readonly Case<Stmt>[],
  kinds: readonly string[],
): ReturnType<ReturnType<typeof fieldCoverage>["report"]> => {
  const coverage = fieldCoverage({ key: "kind", kinds: [...kinds] });
  for (const { stmt } of printable) d.stringify(coverage.track(stmt));
  return coverage.report();
};
