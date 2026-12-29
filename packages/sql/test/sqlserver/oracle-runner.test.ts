// scripts/sqlserver-oracle.mjs without a server: its --snapshot-only-failure
// check, which decides whether the sql-oracles workflow's sqlserver job regenerates and
// uploads the goldens (only when every failure was a golden's snapshot
// mismatch: a setup check that fails must never be "fixed" by a regenerated
// golden), and its licence gate (no image starts unless
// SQLSERVER_ORACLE_ACCEPT_EULA=1). The script dispatches on argv and exits, so it is run.

import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { startedEnv } from "../../../../scripts/sqlserver-oracle-env.mjs";
import { batchOutcome } from "./oracle-session";

const script = fileURLToPath(new URL("../../../../scripts/sqlserver-oracle.mjs", import.meta.url));
const check = (fixture: string) =>
  spawnSync(process.execPath, [
    script,
    "--snapshot-only-failure",
    fileURLToPath(new URL(`./fixtures/${fixture}`, import.meta.url)),
  ]).status;

describe("the oracle workflow's regenerate check", () => {
  it("passes a report whose only failures are snapshot mismatches", () => {
    expect(check("report-snapshot.json")).toBe(0);
  });

  it("passes a run that only added a row: only the acceptance snapshot fails", () => {
    expect(check("report-new-row.json")).toBe(0);
  });

  it("refuses a setup-check failure, alone or beside a snapshot mismatch", () => {
    expect(check("report-setup.json")).toBe(1);
    expect(check("report-mixed.json")).toBe(1);
  });

  it("refuses a catalog-snapshot failure beside a golden mismatch: it writes no golden, so no regenerate fixes it", () => {
    expect(check("report-catalog.json")).toBe(1);
  });

  it("refuses a file that failed outside its tests, and a run with no failure", () => {
    expect(check("report-import.json")).toBe(1);
    expect(check("report-passed.json")).toBe(1);
  });
});

describe("the licence gate", () => {
  // A `docker` on PATH that only records that it was called.
  const bin = mkdtempSync(join(tmpdir(), "sqlserver-oracle-"));
  const called = join(bin, "called");
  writeFileSync(join(bin, "docker"), `#!/bin/sh\necho "$@" >> "${called}"\nexit 1\n`);
  chmodSync(join(bin, "docker"), 0o755);
  afterAll(() => rmSync(bin, { recursive: true, force: true }));

  const run = (...args: string[]) => {
    const env: Record<string, string> = { PATH: `${bin}:${process.env.PATH ?? ""}` };
    const result = spawnSync(process.execPath, [script, ...args], { env, encoding: "utf8" });
    return { status: result.status, stderr: result.stderr };
  };

  it.each([[[] as string[]], [["--start-only"]]])("refuses to start an image without the opt-in (%j)", (args) => {
    const { status, stderr } = run(...args);
    expect(status).toBe(2);
    expect(stderr).toContain("accepts Microsoft's SQL Server Developer edition licence");
    expect(stderr).toContain("SQLSERVER_ORACLE_ACCEPT_EULA=1");
    expect(existsSync(called)).toBe(false);
  });
});

describe("a batch's outcome", () => {
  it("is the server's error numbers, none when it was accepted", () => {
    expect(batchOutcome(undefined, [])).toEqual([]);
    // A server error also fails the request: its numbers are the answer.
    expect(batchOutcome(new Error("Incorrect syntax near '1'."), [102])).toEqual([102]);
  });

  it("throws when the request failed without a server error (a timeout, a dropped connection)", () => {
    // Otherwise the row, and every row after a dropped connection, would be recorded as accepted.
    expect(() => batchOutcome(new Error("Timeout: Request failed to complete in 30000ms"), [])).toThrow(
      "the request failed without a server error: Timeout: Request failed to complete in 30000ms",
    );
  });
});

describe("the environment scripts/sqlserver-oracle.mjs gives the containers it started", () => {
  it("holds each server's URL and SQLSERVER_ORACLE_SECURITY=1, which lets the objects check run there", () => {
    expect(startedEnv({ SQLSERVER_ORACLE_2022: "mssql://a", SQLSERVER_ORACLE_2019: "mssql://b" })).toEqual([
      "SQLSERVER_ORACLE_2022=mssql://a",
      "SQLSERVER_ORACLE_2019=mssql://b",
      "SQLSERVER_ORACLE_SECURITY=1",
    ]);
  });
});
