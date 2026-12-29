// Statement sources the SQLite session printer's round trips (P1–P4), the
// parity goldens and the family golden share: the accepted rows of
// session-rows.ts, plus the cases below that pin the printer's own choices
// (spellings kept, quotes, DATABASE parenthesised). MALFORMED_SESSION feeds
// the diagnostics golden: the rows the parser refuses, with their messages.

import { SESSION_ROWS } from "./session-rows";

/** Cases for the printer's choices, beyond the oracle rows; every session kind is among them. */
export const PRINTER_CASES: readonly string[] = [
  // PRAGMA: every form, a sign kept, a schema, quotes.
  "pragma foreign_keys",
  "pragma main.user_version = -7",
  "pragma x == +0x10",
  "pragma main.'table_info'(t)",
  "pragma x = 'a''b'",
  "pragma x(on)",
  'pragma "user_version" = "13"',
  // Transactions: every optional word.
  "begin",
  "begin immediate transaction tx",
  "begin transaction deferred",
  "end",
  "commit transaction tx",
  "rollback transaction tx to savepoint s",
  "rollback to s",
  // Savepoints: SAVEPOINT as a name, quoted where it must be.
  "savepoint savepoint",
  "release savepoint savepoint",
  'release "savepoint"',
  "release [a]",
  // ATTACH and DETACH: DATABASE kept, KEY, a leading `database` parenthesised.
  "attach database 'f' || 'g' as x key 'k'",
  "attach (database) as x",
  "attach (database || 'f') as x",
  "detach database aux",
  "detach (database)",
  // VACUUM, ANALYZE, REINDEX.
  "vacuum",
  "vacuum main into 'f'",
  "analyze",
  'analyze "main".[t]',
  "reindex nocase",
  // EXPLAIN over every family.
  "explain query plan begin",
  "explain create table z(a)",
  "explain pragma table_info(t)",
];

const ROW_STATEMENTS = SESSION_ROWS.filter((row) => row.expect === "accepted").map((row) => row.stmt);

/** Every statement source the printer is held to. */
export const STATEMENTS: readonly string[] = [...new Set([...ROW_STATEMENTS, ...PRINTER_CASES])];

/** Statements the parser refuses, for the diagnostics golden. */
export const MALFORMED_SESSION: readonly string[] = SESSION_ROWS.filter((row) => row.expect === "rejected").map(
  (row) => row.stmt,
);
