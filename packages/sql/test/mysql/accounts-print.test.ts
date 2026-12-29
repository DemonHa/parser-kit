// The MySQL accounts printer through the shared runners (harness/): P1 (parses
// back to the same tree) and P2 (idempotent) at every width under each mode set
// in the matrix, P3 (the width-80 family golden) and P4 (every variant and field
// read). The parity goldens are pinned with the expressions' in
// expression-print.test.ts, one test per file.

import { describe, expect, it } from "vitest";
import type {
  AccountOption,
  AccountStmt,
  AlterAuth,
  Auth,
  Privilege,
  Require,
  Resource,
} from "../../src/mysql/accounts";
import { createMysqlGrammar } from "../../src/mysql/grammar";
import { createMysqlPrinter } from "../../src/mysql/print";
import type { User } from "../../src/mysql/tokens";
import { familyGolden, idempotent, parsesBack, printedCoverage, WIDTHS } from "../harness/round-trip";
import { mysqlStatements } from "../mysql-adapter";
import { ACCOUNT_PRINTER_CASES, ACCOUNTS, MALFORMED_ACCOUNTS } from "./accounts-corpus";
import { MODE_SETS, type ModeSetName } from "./expression-corpus";

type AccountKind =
  | AccountStmt["kind"]
  | Auth["kind"]
  | Require["kind"]
  | Extract<Require, { kind: "items" }>["items"][number]["kind"]
  | Resource["kind"]
  | AccountOption["kind"]
  | AlterAuth["kind"]
  | Privilege["kind"]
  | User["kind"];

/** Every account-tree variant; the type checker keeps the list complete. */
const KINDS: Record<AccountKind, true> = {
  createUser: true,
  alterUser: true,
  alterCurrentUser: true,
  alterUserDefaultRole: true,
  alterUserRegistration: true,
  dropUser: true,
  renameUser: true,
  createRole: true,
  dropRole: true,
  grant: true,
  grantRoles: true,
  grantProxy: true,
  revoke: true,
  revokeAll: true,
  revokeRoles: true,
  revokeProxy: true,
  password: true,
  randomPassword: true,
  plugin: true,
  hash: true,
  none: true,
  ssl: true,
  x509: true,
  items: true,
  subject: true,
  issuer: true,
  cipher: true,
  max_queries_per_hour: true,
  max_updates_per_hour: true,
  max_connections_per_hour: true,
  max_user_connections: true,
  account: true,
  passwordExpire: true,
  passwordHistory: true,
  passwordReuse: true,
  passwordRequireCurrent: true,
  failedLoginAttempts: true,
  passwordLockTime: true,
  identify: true,
  discardOldPassword: true,
  factors: true,
  dropFactors: true,
  privilege: true,
  dynamicPrivilege: true,
  user: true,
  currentUser: true,
};

const casesOf = (set: ModeSetName) => {
  const d = mysqlStatements(MODE_SETS[set]);
  return { d, cases: ACCOUNTS[set].map((source) => ({ source, stmt: d.parse(source)[0]! })) };
};

const print = (text: string, modes: string[] = []) =>
  createMysqlPrinter(modes).stmt(createMysqlGrammar(modes).statement.parse(text));

for (const set of Object.keys(MODE_SETS) as ModeSetName[]) {
  describe(`the MySQL accounts printer, ${set}`, () => {
    const { d, cases } = casesOf(set);

    it("has cases", () => {
      expect(cases.length).toBeGreaterThan(200);
    });

    for (const width of WIDTHS) {
      it(`P1: parses back to the same tree at width ${width}`, () => {
        expect(parsesBack(d, cases, { width })).toEqual([]);
      });
    }

    it("P2: printing what it printed gives the same text", () => {
      expect(idempotent(d, cases, WIDTHS)).toEqual([]);
    });
  });
}

describe("the MySQL accounts printer, default mode", () => {
  const { d, cases } = casesOf("default");

  it("P4: reads every variant and field of the trees it prints", () => {
    expect(printedCoverage(d, cases, Object.keys(KINDS))).toEqual({ kinds: [], fields: [] });
  });

  it("P3: pins the width-80 output of the account statements", async () => {
    await expect(familyGolden(d, cases)).toMatchFileSnapshot("../stringify.mysql.accounts.golden.sql");
  });

  it("refuses every malformed statement", () => {
    const parsed = MALFORMED_ACCOUNTS.filter((source) => {
      try {
        createMysqlGrammar().statements.parse(source);
        return true;
      } catch {
        return false;
      }
    });
    expect(parsed).toEqual([]);
  });

  it("prints every printer case", () => {
    expect(ACCOUNT_PRINTER_CASES.filter((source) => !ACCOUNTS.default.includes(source))).toEqual([]);
  });

  it("keeps the spellings the digest keeps", () => {
    expect(print("GRANT ALL ON *.* TO u")).toBe("GRANT ALL ON *.* TO `u`");
    expect(print("GRANT ALL PRIVILEGES ON *.* TO u")).toBe("GRANT ALL PRIVILEGES ON *.* TO `u`");
    expect(print("REVOKE ALL, GRANT OPTION FROM u")).toBe("REVOKE ALL, GRANT OPTION FROM `u`");
    expect(print("CREATE USER u REQUIRE SUBJECT 's' AND ISSUER 'i' CIPHER 'c'")).toBe(
      "CREATE USER `u` REQUIRE SUBJECT 's' AND ISSUER 'i' CIPHER 'c'",
    );
    expect(print("GRANT 'backup_admin', BACKUP_ADMIN ON *.* TO u")).toBe(
      "GRANT 'backup_admin', `BACKUP_ADMIN` ON *.* TO `u`",
    );
    expect(print("CREATE USER u IDENTIFIED WITH 'p' AS X'41'")).toBe("CREATE USER `u` IDENTIFIED WITH 'p' AS X'41'");
    expect(print("CREATE USER u WITH MAX_QUERIES_PER_HOUR 0x10")).toBe(
      "CREATE USER `u` WITH MAX_QUERIES_PER_HOUR 0x10",
    );
  });

  it("prints accounts as names or strings, hosts as strings, and a backticked role keyword", () => {
    expect(print("CREATE ROLE `event`@h, 'r'@`h`")).toBe("CREATE ROLE `event`@'h', 'r'@'h'");
    expect(print("DROP USER CURRENT_USER(), CURRENT_USER")).toBe("DROP USER CURRENT_USER(), CURRENT_USER");
    expect(print("GRANT SELECT ON `*`.* TO u")).toBe("GRANT SELECT ON `*`.* TO `u`");
    expect(print("ALTER USER user() 2 FACTOR UNREGISTER")).toBe("ALTER USER USER() 2 FACTOR UNREGISTER");
  });
});
