// scripts/prisma-oracle.mjs's argument handling and its report check, which the Prisma oracle
// workflow relies on: --tests-ran fails a run whose oracle test was skipped, so the oracle never goes
// green having checked nothing. Neither loads an engine, so this runs on every Node CI tests.

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { ORACLE_TEST } from "./verdicts";

const script = fileURLToPath(new URL("../../../../scripts/prisma-oracle.mjs", import.meta.url));
const run = (...args: string[]) => spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });

const dir = mkdtempSync(join(tmpdir(), "prisma-oracle-runner-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** A vitest JSON report with one file whose tests have these titles and statuses. */
const report = (name: string, tests: [title: string, status: string][]) => {
  const path = join(dir, `${name}.json`);
  const assertionResults = tests.map(([title, status]) => ({ title, status, failureMessages: [] }));
  writeFileSync(
    path,
    JSON.stringify({ testResults: [{ name: "verdicts.oracle.test.ts", status: "passed", assertionResults }] }),
  );
  return path;
};

describe("the Prisma oracle runner", () => {
  it("accepts a report where the oracle test passed or failed", () => {
    expect(run("--tests-ran", report("passed", [[ORACLE_TEST, "passed"]])).status).toBe(0);
    expect(run("--tests-ran", report("failed", [[ORACLE_TEST, "failed"]])).status).toBe(0);
  });

  it("refuses a report where the oracle test was skipped, or only another test ran", () => {
    const skipped = report("skipped", [
      ["PRISMA_ORACLE_UPDATE is only set with PRISMA_ORACLE", "passed"],
      [ORACLE_TEST, "skipped"],
    ]);
    const result = run("--tests-ran", skipped);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("prisma-oracle: the oracle test didn't run");
    expect(run("--tests-ran", report("none", [])).status).toBe(1);
  });

  it("refuses unknown arguments before loading anything", () => {
    const result = run("--bogus");
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("prisma-oracle: unknown arguments: --bogus");
    expect(run("--update", "extra").status).toBe(2);
    expect(run("--tests-ran").status).toBe(1);
  });

  it("takes `-- --tests-ran`, as pnpm may pass it", () => {
    expect(run("--", "--tests-ran", report("dashes", [[ORACLE_TEST, "passed"]])).status).toBe(0);
  });
});
