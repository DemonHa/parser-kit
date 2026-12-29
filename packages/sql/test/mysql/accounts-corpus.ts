// Account-statement sources the accounts printer's round trips (P1–P4), the
// parity goldens and the family golden share, by mode set. Each mode set reads
// the accepted hand-written account rows of the oracle corpus that parse under
// it (SET's account forms go to the session corpus), plus the cases below that
// pin the printer's layout and spellings. The generated keyword rows stay out:
// eight shapes, already held to the servers.

import { createMysqlGrammar } from "../../src/mysql/grammar";
import { ACCOUNT_ROWS } from "./account-rows";
import { MODE_SETS, type ModeSetName } from "./expression-corpus";

/** Statements for the printer's choices, beyond the oracle rows. */
export const ACCOUNT_PRINTER_CASES: readonly string[] = [
  // An application's provisioning script and a DBA's grants: long enough to break one clause per line at width 80.
  "CREATE USER IF NOT EXISTS 'app'@'%' IDENTIFIED WITH caching_sha2_password BY 'placeholder', 'app_ro'@'10.0.0.%' IDENTIFIED BY RANDOM PASSWORD DEFAULT ROLE app_reader, app_writer REQUIRE SSL WITH MAX_USER_CONNECTIONS 20 MAX_QUERIES_PER_HOUR 10000 PASSWORD EXPIRE INTERVAL 90 DAY FAILED_LOGIN_ATTEMPTS 5 PASSWORD_LOCK_TIME 2 ATTRIBUTE '{\"team\": \"payments\"}'",
  "ALTER USER 'app'@'%' IDENTIFIED BY 'placeholder' REPLACE 'previous_placeholder' RETAIN CURRENT PASSWORD, 'app_ro'@'10.0.0.%' DISCARD OLD PASSWORD REQUIRE SUBJECT '/CN=app' AND ISSUER '/CN=ca' ACCOUNT UNLOCK",
  "GRANT SELECT (id, email, created_at), INSERT (email), UPDATE (email), REFERENCES (id) ON TABLE shop.customers TO 'app'@'%', 'app_ro'@'10.0.0.%' WITH GRANT OPTION",
  "GRANT ALL PRIVILEGES ON shop.* TO 'admin'@'localhost' WITH GRANT OPTION AS 'root'@'localhost' WITH ROLE ALL EXCEPT auditor",
  "REVOKE IF EXISTS SELECT, INSERT, UPDATE, DELETE, CREATE TEMPORARY TABLES, LOCK TABLES ON shop.* FROM 'app'@'%', 'app_ro'@'10.0.0.%' IGNORE UNKNOWN USER",
  "GRANT app_reader, app_writer, 'reporting'@'%' TO 'analyst'@'%', 'auditor'@'localhost', 'support'@'10.0.0.%' WITH ADMIN OPTION",
  "RENAME USER 'old_application_user'@'%' TO 'new_application_user'@'%', 'old_reporting'@'localhost' TO 'new_reporting'@'localhost'",
];

/**
 * Malformed account statements for the diagnostics golden: errors after the dispatch (a missing
 * account, a clause out of order, a privilege in the wrong form). Dispatch-list messages are
 * `fails` cases in ddl.test.ts instead.
 */
export const MALFORMED_ACCOUNTS: readonly string[] = [
  "CREATE USER",
  "CREATE USER u IDENTIFIED",
  "CREATE USER u IDENTIFIED BY x",
  "CREATE USER u REQUIRE SSL DEFAULT ROLE r",
  "CREATE USER u WITH MAX_QUERIES_PER_HOUR",
  "CREATE USER u PASSWORD",
  "CREATE ROLE event",
  "ALTER USER u, v DEFAULT ROLE r",
  "ALTER USER USER()",
  "ALTER USER u ADD 0x2 FACTOR IDENTIFIED BY 'x'",
  "DROP ROLE",
  "RENAME USER u v",
  "GRANT SELECT TO u",
  "GRANT r(a) TO u",
  "GRANT r@h ON t TO u",
  "GRANT SELECT ON *.t TO u",
  "GRANT SHOW ON *.* TO u",
  "REVOKE ALL PRIVILEGES FROM u",
  "REVOKE SELECT ON t TO u",
];

const parses = (source: string, modes: readonly string[]) => {
  try {
    return createMysqlGrammar(modes).statements.parse(source).length === 1;
  } catch {
    return false;
  }
};

const rowModes = (row: { modes?: string[] }) => row.modes?.[0] ?? "DEFAULT";
const SET_OF_ROW: Readonly<Record<string, ModeSetName>> = {
  ANSI_QUOTES: "ANSI_QUOTES,PIPES_AS_CONCAT",
  PIPES_AS_CONCAT: "ANSI_QUOTES,PIPES_AS_CONCAT",
  NO_BACKSLASH_ESCAPES: "NO_BACKSLASH_ESCAPES",
  HIGH_NOT_PRECEDENCE: "HIGH_NOT_PRECEDENCE",
  IGNORE_SPACE: "IGNORE_SPACE",
};

const accepted = ACCOUNT_ROWS.filter((row) => row.expect === "accepted" && !/^SET\b/i.test(row.stmt));

/** Each mode set's account statements: the default rows and printer cases that parse under it, and its own rows. */
export const ACCOUNTS: Readonly<Record<ModeSetName, readonly string[]>> = Object.fromEntries(
  (Object.keys(MODE_SETS) as ModeSetName[]).map((set) => {
    const modes = MODE_SETS[set];
    const own = accepted.filter((row) => SET_OF_ROW[rowModes(row)] === set);
    const shared = accepted.filter((row) => rowModes(row) === "DEFAULT");
    const sources = [...shared.map((row) => row.stmt), ...ACCOUNT_PRINTER_CASES, ...own.map((row) => row.stmt)];
    return [set, [...new Set(sources)].filter((source) => parses(source, modes))];
  }),
) as unknown as Record<ModeSetName, readonly string[]>;
