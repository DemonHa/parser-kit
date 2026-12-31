// verdicts.golden.json: both engines' answers on every mutant (mutants.ts), so `pnpm test` never asks
// the engines about thousands of mutants. Per mutant id: the hash of its text (of its whole folder, for
// a schema folder file's mutant) and, per engine, every error as `[line, message]` (the message's first
// line, ANSI-free; lines in the mutant's own text), or `[line, message, path]` for an error in another
// file of its folder.
// Classes are computed at test time by classes.ts, so a classifier change needs no regeneration.
//
// Only `pnpm oracle:prisma --update` rewrites it (verdicts.oracle.test.ts); `pnpm test` fails, naming
// that command, when a mutant has no row or its hash differs (mutants.test.ts).

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ask, ENGINE_VERSIONS, type Engine, type EngineVersion } from "./engines";
import type { Mutant } from "./mutants";

export type GoldenError = [line: number, message: string, path?: string];
export type GoldenRow = { hash: string } & Record<EngineVersion, GoldenError[]>;
export type Golden = Record<string, GoldenRow>;

/** The oracle test's title (verdicts.oracle.test.ts); scripts/prisma-oracle.mjs looks for it in vitest's report. */
export const ORACLE_TEST = "asks both engines about every mutant";

export const GOLDEN_PATH = join(import.meta.dirname, "verdicts.golden.json");

export const readGolden = (): Golden => JSON.parse(readFileSync(GOLDEN_PATH, "utf8"));

/**
 * Asks both engines about a mutant (with its whole folder, for a folder file's): normalised for each,
 * unless it is exempt, when every file goes as it is (each corpus folder has its datasource in one file).
 */
export const verdictRow = (engines: Record<EngineVersion, Engine>, mutant: Mutant): GoldenRow => {
  const row = { hash: mutant.hash } as GoldenRow;
  for (const version of ENGINE_VERSIONS)
    row[version] = ask(engines[version], mutant.files ?? [[mutant.source, mutant.text]], {
      normalise: !mutant.exempt,
    }).map(
      (error): GoldenError =>
        error.path === mutant.source ? [error.line, error.message] : [error.line, error.message, error.path],
    );
  return row;
};

/** The golden's text: one row per line, in the order given, so a diff shows which mutants moved. */
export const formatGolden = (rows: readonly (readonly [string, GoldenRow])[]): string => {
  const body = rows.map(
    ([id, row]) =>
      `  ${JSON.stringify(id)}: {"hash":${JSON.stringify(row.hash)},"6":${JSON.stringify(row["6"])},"7":${JSON.stringify(row["7"])}}`,
  );
  return `{\n${body.join(",\n")}\n}\n`;
};

export const writeGolden = (text: string): void => writeFileSync(GOLDEN_PATH, text);
