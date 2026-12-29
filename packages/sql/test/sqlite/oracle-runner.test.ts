// scripts/sqlite-oracle.mjs's report checks, which the sql-oracles workflow's sqlite job
// relies on: --snapshot-only-failure decides whether it regenerates and
// uploads the goldens (only when every failure was a golden's snapshot
// mismatch: an unlisted message or a deferral failure must never be "fixed" by
// a regenerated golden), and --tests-ran fails a run where the oracle was
// skipped. The script dispatches on argv and exits, so it is run; these two
// modes load no engine, so they run on every Node version CI tests. --dumps
// checks its arguments before Node and the engines, so a bad one is refused on
// every Node too (its writing needs the engine: the oracle covers that).

import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const script = fileURLToPath(new URL("../../../../scripts/sqlite-oracle.mjs", import.meta.url));
const run = (mode: string, fixture: string) =>
  spawnSync(process.execPath, [script, mode, fileURLToPath(new URL(`./fixtures/${fixture}`, import.meta.url))]).status;

describe("the SQLite oracle workflow's report checks", () => {
  it("regenerates only when every failure is a snapshot mismatch", () => {
    expect(run("--snapshot-only-failure", "report-snapshot.json")).toBe(0);
    expect(run("--snapshot-only-failure", "report-unlisted.json")).toBe(1);
    expect(run("--snapshot-only-failure", "report-defer.json")).toBe(1);
    expect(run("--snapshot-only-failure", "report-mixed.json")).toBe(1);
    expect(run("--snapshot-only-failure", "report-import.json")).toBe(1);
  });

  it("fails a run where no test ran, so a skipped oracle never goes green", () => {
    expect(run("--tests-ran", "report-skipped.json")).toBe(1);
    expect(run("--tests-ran", "report-import.json")).toBe(1);
    expect(run("--tests-ran", "report-snapshot.json")).toBe(0);
    expect(run("--tests-ran", "report-defer.json")).toBe(0);
  });
});

describe("the SQLite oracle's --dumps mode", () => {
  it("refuses an argument before checking Node or loading an engine", () => {
    const result = spawnSync(process.execPath, [script, "--dumps", "extra"], { encoding: "utf8" });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("sqlite-oracle: --dumps takes no argument (got extra)");
  });
});
