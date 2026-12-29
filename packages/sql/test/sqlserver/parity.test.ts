// The SQL Server parity goldens: every corpus AST, spans included
// (parity.sqlserver.ast.golden.json), and every malformed source's diagnostics
// (parity.sqlserver.diagnostics.golden.json), each through its root. Regenerate
// with this file alone: `pnpm exec vitest run packages/sql/test/sqlserver/parity.test.ts -u`.

import { describe, expect, it } from "vitest";
import { parityAst, parityDiagnostics, serialise } from "../harness/parity";
import { sqlserverConditions, sqlserverExpressions, sqlserverScripts, sqlserverStatements } from "../sqlserver-adapter";
import { PARITY, PARITY_MALFORMED } from "./parity-corpus";

const ROOTS = {
  scalars: sqlserverExpressions(),
  conditions: sqlserverConditions(),
  statements: sqlserverStatements(),
  scripts: sqlserverScripts(),
} as const;
const NAMES = Object.keys(ROOTS) as (keyof typeof ROOTS)[];

describe("the SQL Server parity goldens", () => {
  it("pins every AST, spans included", async () => {
    const runs = NAMES.map((name) => parityAst(ROOTS[name], PARITY[name]));
    expect(runs.flatMap((run) => run.failures)).toEqual([]);
    await expect(serialise(runs.flatMap((run) => JSON.parse(run.text)))).toMatchFileSnapshot(
      "../parity.sqlserver.ast.golden.json",
    );
  });

  it("pins every diagnostic", async () => {
    const runs = NAMES.map((name) => parityDiagnostics(ROOTS[name], PARITY_MALFORMED[name]));
    expect(runs.flatMap((run) => run.failures)).toEqual([]);
    await expect(serialise(runs.flatMap((run) => JSON.parse(run.text)))).toMatchFileSnapshot(
      "../parity.sqlserver.diagnostics.golden.json",
    );
  });

  it("refuses every malformed source", () => {
    const parsed = NAMES.flatMap((name) =>
      PARITY_MALFORMED[name].filter((source) => {
        try {
          ROOTS[name].parse(source);
          return true;
        } catch {
          return false;
        }
      }),
    );
    expect(parsed).toEqual([]);
  });
});
