// The SSMS-style fixtures (T6b, test/fixtures/sqlserver/), and what may run of
// them on the oracle: fixtures.test.ts checks them with no server, the oracle's
// fixture check (oracle.test.ts) runs them in a scratch database, and
// script-rows.ts sends each through sqlcmd.

import { readdirSync, readFileSync } from "node:fs";
import type { Stmt } from "../../src/sqlserver/grammar";
import type { TriggerTarget } from "../../src/sqlserver/modules";
import type { Batch } from "../../src/sqlserver/script";

export const FIXTURE_DIR = new URL("../fixtures/sqlserver/", import.meta.url);
/** The fixtures, by file name. */
export const FIXTURES: ReadonlyMap<string, string> = new Map(
  readdirSync(FIXTURE_DIR)
    .filter((f) => f.endsWith(".sql"))
    .sort()
    .map((f) => [f, readFileSync(new URL(f, FIXTURE_DIR), "utf8")]),
);

/** The procedures a fixture may run, by their last name part. */
export const FIXTURE_PROCEDURES: ReadonlySet<string> = new Set(["sp_addextendedproperty", "sp_executesql"]);

/** What in a parsed script would reach beyond the scratch database, or undefined. */
export const outsideScratch = (batches: readonly Batch<Stmt>[]): string | undefined => {
  const walk = (value: unknown): string | undefined => {
    if (Array.isArray(value)) {
      for (const v of value) {
        const found = walk(v);
        if (found !== undefined) return found;
      }
      return undefined;
    }
    if (value === null || typeof value !== "object") return undefined;
    const node = value as { kind?: string; target?: TriggerTarget; procedure?: string[] | { variable: string } };
    if (node.kind?.endsWith("Trigger") && node.target !== undefined) {
      if (node.target === "allServer") return "an ALL SERVER trigger";
      if (node.target !== "database" && node.target.name.length > 2) return "a trigger target in another database";
    }
    if (node.kind === "exec") {
      const name = Array.isArray(node.procedure) ? node.procedure.at(-1)!.toLowerCase() : undefined;
      if (name === undefined || !FIXTURE_PROCEDURES.has(name)) return `an EXEC of ${JSON.stringify(node.procedure)}`;
      if (Array.isArray(node.procedure) && node.procedure.length > 2) return "an EXEC in another database";
    }
    if (node.kind === "execString" || node.kind === "use") return `a ${node.kind}`;
    for (const v of Object.values(value)) {
      const found = walk(v);
      if (found !== undefined) return found;
    }
    return undefined;
  };
  return walk(batches);
};
