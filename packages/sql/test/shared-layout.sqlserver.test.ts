// `layoutFor`'s one-line shortcut against `render`, through the SQL Server
// printer (unshipped; it lays out through the same `layoutFor`), over its
// print corpora, in the default mode (see shared-layout-check.ts).
import { vi } from "vitest";
import { describeLayoutEquality, stringsOf, viaAdapter } from "./shared-layout-check";
import * as expressions from "./sqlserver/expression-corpus";
import { FIXTURES } from "./sqlserver/fixture-corpus";
import * as modules from "./sqlserver/module-corpus";
import * as parity from "./sqlserver/parity-corpus";
import * as scripts from "./sqlserver/script-corpus";
import * as select from "./sqlserver/select-corpus";
import * as tables from "./sqlserver/tables-corpus";
import { sqlserverExpressions, sqlserverScripts, sqlserverStatements } from "./sqlserver-adapter";
import { SQLSERVER_BATTERY } from "./sqlserver-coverage";

vi.mock("../src/shared/print/layout", async (importOriginal) =>
  (await import("./shared-layout-check")).checkedLayout(await importOriginal()),
);

describeLayoutEquality(
  "SQL Server statements and expressions",
  stringsOf(SQLSERVER_BATTERY, expressions, modules, parity, scripts, select, tables),
  [viaAdapter(sqlserverStatements()), viaAdapter(sqlserverExpressions())],
  300,
);

describeLayoutEquality(
  "SQL Server scripts",
  stringsOf(scripts, [...FIXTURES.values()]),
  [viaAdapter(sqlserverScripts())],
  3,
);
