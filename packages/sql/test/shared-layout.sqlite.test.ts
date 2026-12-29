// `layoutFor`'s one-line shortcut against `render`, through the SQLite
// printer, over every SQLite print corpus (see shared-layout-check.ts).
import { vi } from "vitest";
import { sqlite } from "../src/sqlite/index";
import { describeLayoutEquality, stringsOf, viaAdapter } from "./shared-layout-check";
import * as dml from "./sqlite/dml-corpus";
import * as expressions from "./sqlite/expression-corpus";
import * as query from "./sqlite/query-corpus";
import * as scripts from "./sqlite/script-corpus";
import * as session from "./sqlite/session-corpus";
import * as tables from "./sqlite/tables-corpus";
import { sqliteExpressions, sqliteStatements } from "./sqlite-adapter";
import { SQLITE_BATTERY } from "./sqlite-coverage";

vi.mock("../src/shared/print/layout", async (importOriginal) =>
  (await import("./shared-layout-check")).checkedLayout(await importOriginal()),
);

describeLayoutEquality(
  "SQLite statements and expressions",
  stringsOf(SQLITE_BATTERY, dml, expressions, query, session, tables),
  [viaAdapter(sqliteStatements()), viaAdapter(sqliteExpressions())],
  400,
);

// The script corpus, the sqlite3 `.dump` fixtures among them.
describeLayoutEquality(
  "SQLite scripts (.dump fixtures included)",
  stringsOf(scripts),
  [
    (text) => {
      const items = sqlite.parseScript(text);
      return (options) => sqlite.stringifyScript(items, options);
    },
  ],
  10,
);
