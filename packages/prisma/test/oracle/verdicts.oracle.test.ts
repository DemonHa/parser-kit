// The Prisma oracle proper: asks both engines about every mutant of the corpus and holds their answers
// to verdicts.golden.json. It runs only under `pnpm oracle:prisma` (PRISMA_ORACLE=1), which also
// checks that it ran; `pnpm oracle:prisma --update` (PRISMA_ORACLE_UPDATE=1 as well) rewrites the
// golden instead of comparing. In `pnpm test` it is skipped: mutants.test.ts checks there, with no
// engine, that every mutant has an up-to-date row.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import config from "../../../../scripts/prisma-oracle.json";
import { classify } from "./classes";
import { ENGINE_VERSIONS, loadEngines } from "./engines";
import { allMutants } from "./mutants";
import {
  formatGolden,
  GOLDEN_PATH,
  type GoldenRow,
  ORACLE_TEST,
  readGolden,
  verdictRow,
  writeGolden,
} from "./verdicts";

const ORACLE = process.env.PRISMA_ORACLE === "1";
const UPDATE = process.env.PRISMA_ORACLE_UPDATE === "1";

it("PRISMA_ORACLE_UPDATE is only set with PRISMA_ORACLE", () => {
  expect(UPDATE && !ORACLE, "PRISMA_ORACLE_UPDATE=1 without PRISMA_ORACLE=1 would update nothing").toBe(false);
});

describe.skipIf(!ORACLE)("the Prisma oracle (PRISMA_ORACLE=1: run it with pnpm oracle:prisma)", () => {
  it(ORACLE_TEST, { timeout: 30 * 60_000 }, async () => {
    const loaded = loadEngines();
    if (!loaded.ok) throw new Error(loaded.reason);
    for (const version of ENGINE_VERSIONS)
      expect(loaded.engines[version].packageVersion, `engine ${version}`).toBe(config.engines[version].version);

    const mutants = allMutants();
    expect(mutants.length).toBeLessThanOrEqual(config.mutantCap);
    const rows: [string, GoldenRow][] = [];
    for (const [k, mutant] of mutants.entries()) {
      rows.push([mutant.id, verdictRow(loaded.engines, mutant)]);
      // Yield now and then, so vitest's worker RPC isn't starved (CONTRIBUTING.md).
      if (k % 25 === 24) await new Promise((resolve) => setImmediate(resolve));
    }
    const unclassified = new Set<string>();
    for (const [, row] of rows)
      for (const [, message] of [...row["6"], ...row["7"]]) {
        try {
          classify(message);
        } catch {
          unclassified.add(message);
        }
      }
    expect([...unclassified], "engine messages no rule in classes.ts covers").toEqual([]);

    const text = formatGolden(rows);
    if (UPDATE) {
      writeGolden(text);
      return;
    }
    const golden = readGolden();
    const stale = rows.filter(([id, row]) => JSON.stringify(golden[id]) !== JSON.stringify(row)).map(([id]) => id);
    const extra = Object.keys(golden).filter((id) => !rows.some(([rowId]) => rowId === id));
    expect([...stale, ...extra], "rows that differ from the engines' answers: run pnpm oracle:prisma --update").toEqual(
      [],
    );
    expect(readFileSync(GOLDEN_PATH, "utf8"), "the golden's layout: run pnpm oracle:prisma --update").toBe(text);
  });
});
