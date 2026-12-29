// `layoutFor`'s one-line shortcut against `render`, through the PostgreSQL
// printer, over every PostgreSQL print corpus (see shared-layout-check.ts).
import { vi } from "vitest";
import { postgres } from "../src/postgres/index";
import * as corpus from "./corpus";
import * as parity from "./parity-corpus";
import { PG_BATTERY } from "./pg-coverage";
import { describeLayoutEquality, sqlFiles, stringsOf } from "./shared-layout-check";
import * as dml from "./stringify-cases/dml";
import * as objects from "./stringify-cases/objects";
import * as query from "./stringify-cases/query";
import * as roles from "./stringify-cases/roles";
import * as tables from "./stringify-cases/tables";

vi.mock("../src/shared/print/layout", async (importOriginal) =>
  (await import("./shared-layout-check")).checkedLayout(await importOriginal()),
);

describeLayoutEquality(
  "PostgreSQL statements",
  stringsOf(corpus, parity.SUPPLEMENTAL, parity.MULTI_LINE, PG_BATTERY, dml, objects, query, roles, tables),
  [
    (text) => {
      const stmts = postgres.parse(text);
      return (options) => postgres.stringify(stmts, options);
    },
  ],
  800,
);

describeLayoutEquality(
  "PostgreSQL scripts (pg_dump)",
  sqlFiles(new URL("./fixtures/pg-dump/", import.meta.url)),
  [
    (text) => {
      const items = postgres.parseScript(text);
      return (options) => postgres.stringifyScript(items, options);
    },
  ],
  1,
);
