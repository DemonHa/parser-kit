// scripts/mysql-oracle.mjs's --snapshot-only-failure check, which decides
// whether the sql-oracles workflow's mysql job regenerates and uploads the goldens: only
// when every failure was a golden's snapshot mismatch. An evaluation, digest or
// execution mismatch (the printer and the servers disagree) must never be
// "fixed" by a regenerated golden. The script dispatches on argv and exits, so it is run.

import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const script = fileURLToPath(new URL("../../../../scripts/mysql-oracle.mjs", import.meta.url));
const check = (fixture: string) =>
  spawnSync(process.execPath, [
    script,
    "--snapshot-only-failure",
    fileURLToPath(new URL(`./fixtures/${fixture}`, import.meta.url)),
  ]).status;

describe("the oracle workflow's regenerate check", () => {
  it("passes a report whose only failure is a snapshot mismatch", () => {
    expect(check("report-snapshot.json")).toBe(0);
  });

  it("refuses an evaluation failure, alone or beside a snapshot mismatch", () => {
    expect(check("report-evaluation.json")).toBe(1);
    expect(check("report-mixed.json")).toBe(1);
  });

  it("passes a run that only added a row: the later checks read this run's answers, so only the snapshot fails", () => {
    expect(check("report-new-row.json")).toBe(0);
  });

  it("refuses a digest or execution failure, alone or beside a snapshot mismatch", () => {
    expect(check("report-digest.json")).toBe(1);
    expect(check("report-execution.json")).toBe(1);
  });
});
