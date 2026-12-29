// `layoutFor`'s one-line shortcut against `render`, through the MySQL printer,
// over every MySQL print corpus, in the default mode (see shared-layout-check.ts).
import { vi } from "vitest";
import { mysql } from "../src/mysql/index";
import * as accounts from "./mysql/accounts-corpus";
import * as ddl from "./mysql/ddl-corpus";
import * as dml from "./mysql/dml-corpus";
import * as expressions from "./mysql/expression-corpus";
import * as select from "./mysql/select-corpus";
import * as session from "./mysql/session-corpus";
import * as tables from "./mysql/tables-corpus";
import { mysqlExpressions, mysqlStatements } from "./mysql-adapter";
import { MYSQL_BATTERY } from "./mysql-coverage";
import { describeLayoutEquality, sqlFiles, stringsOf, viaAdapter } from "./shared-layout-check";

vi.mock("../src/shared/print/layout", async (importOriginal) =>
  (await import("./shared-layout-check")).checkedLayout(await importOriginal()),
);

describeLayoutEquality(
  "MySQL statements and expressions",
  stringsOf(MYSQL_BATTERY, accounts, ddl, dml, expressions, select, session, tables),
  [viaAdapter(mysqlStatements([])), viaAdapter(mysqlExpressions([]))],
  500,
);

describeLayoutEquality(
  "MySQL scripts (mysqldump)",
  [
    ...sqlFiles(new URL("./mysql/dumps/", import.meta.url)),
    ...sqlFiles(new URL("./mysql/dumps/schemas/", import.meta.url)),
  ],
  [
    (text) => {
      const items = mysql.parseScript(text);
      return (options) => mysql.stringifyScript(items, options);
    },
  ],
  1,
);
