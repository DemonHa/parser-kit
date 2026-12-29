// R1 for MySQL expressions, CREATE TABLE statements, queries and DML: generated text
// (arbitraries.ts, table-arbitraries.ts, query-arbitraries.ts, dml-arbitraries.ts) parses, prints back to the same tree
// and prints the same again, at every width, under each mode set in the matrix. Seeded and capped as the PostgreSQL property tests are
// (harness/property.ts).

import fc from "fast-check";
import { describe, it } from "vitest";
import { roundTrips, run, TIMEOUT } from "../harness/property";
import { WIDTHS } from "../harness/round-trip";
import { mysqlExpressions, mysqlStatements } from "../mysql-adapter";
import { accounts } from "./accounts-arbitraries";
import { expression } from "./arbitraries";
import { ddl, trigger } from "./ddl-arbitraries";
import { dml } from "./dml-arbitraries";
import { MODE_SETS, type ModeSetName } from "./expression-corpus";
import { query } from "./query-arbitraries";
import { session } from "./session-arbitraries";
import { createTable } from "./table-arbitraries";

const OPTION_SETS = WIDTHS.map((width) => ({ width }));

describe("MySQL expressions, generated", () => {
  for (const set of Object.keys(MODE_SETS) as ModeSetName[]) {
    const modes = MODE_SETS[set];
    const d = mysqlExpressions(modes);
    it(
      `R1: print back to the same tree, ${set}`,
      () => {
        fc.assert(
          fc.property(expression({ modes }), (text) => {
            const failures = roundTrips(d, text, OPTION_SETS);
            if (failures.length > 0) throw new Error(failures.join("\n"));
          }),
          run(150),
        );
      },
      TIMEOUT,
    );
  }
});

describe("MySQL CREATE TABLE statements, generated", () => {
  for (const set of Object.keys(MODE_SETS) as ModeSetName[]) {
    const d = mysqlStatements(MODE_SETS[set]);
    it(
      `R1: print back to the same tree, ${set}`,
      () => {
        fc.assert(
          fc.property(createTable({ highNot: MODE_SETS[set].includes("HIGH_NOT_PRECEDENCE" as never) }), (text) => {
            const failures = roundTrips(d, text, OPTION_SETS);
            if (failures.length > 0) throw new Error(failures.join("\n"));
          }),
          run(100),
        );
      },
      TIMEOUT,
    );
  }
});

describe("MySQL queries, generated", () => {
  for (const set of Object.keys(MODE_SETS) as ModeSetName[]) {
    const d = mysqlStatements(MODE_SETS[set]);
    it(
      `R1: print back to the same tree, ${set}`,
      () => {
        fc.assert(
          fc.property(query(), (text) => {
            const failures = roundTrips(d, text, OPTION_SETS);
            if (failures.length > 0) throw new Error(failures.join("\n"));
          }),
          run(100),
        );
      },
      TIMEOUT,
    );
  }
});

describe("MySQL session statements, generated", () => {
  for (const set of Object.keys(MODE_SETS) as ModeSetName[]) {
    const d = mysqlStatements(MODE_SETS[set]);
    it(
      `R1: print back to the same tree, ${set}`,
      () => {
        fc.assert(
          fc.property(session(), (text) => {
            const failures = roundTrips(d, text, OPTION_SETS);
            if (failures.length > 0) throw new Error(failures.join("\n"));
          }),
          run(100),
        );
      },
      TIMEOUT,
    );
  }
});

describe("MySQL DML statements, generated", () => {
  for (const set of Object.keys(MODE_SETS) as ModeSetName[]) {
    const d = mysqlStatements(MODE_SETS[set]);
    it(
      `R1: print back to the same tree, ${set}`,
      () => {
        fc.assert(
          fc.property(dml(), (text) => {
            const failures = roundTrips(d, text, OPTION_SETS);
            if (failures.length > 0) throw new Error(failures.join("\n"));
          }),
          run(100),
        );
      },
      TIMEOUT,
    );
  }
});

describe("MySQL DDL statements, generated", () => {
  for (const set of Object.keys(MODE_SETS) as ModeSetName[]) {
    const d = mysqlStatements(MODE_SETS[set]);
    const highNot = MODE_SETS[set].includes("HIGH_NOT_PRECEDENCE" as never);
    it(
      `R1: print back to the same tree, ${set}`,
      () => {
        fc.assert(
          fc.property(ddl({ highNot }), (text) => {
            const failures = roundTrips(d, text, OPTION_SETS);
            if (failures.length > 0) throw new Error(failures.join("\n"));
          }),
          run(100),
        );
      },
      TIMEOUT,
    );
  }
});

describe("MySQL triggers and account statements, generated", () => {
  for (const set of Object.keys(MODE_SETS) as ModeSetName[]) {
    const d = mysqlStatements(MODE_SETS[set]);
    it(
      `R1: print back to the same tree, ${set}`,
      () => {
        fc.assert(
          fc.property(fc.oneof(trigger, accounts()), (text) => {
            const failures = roundTrips(d, text, OPTION_SETS);
            if (failures.length > 0) throw new Error(failures.join("\n"));
          }),
          run(100),
        );
      },
      TIMEOUT,
    );
  }
});
