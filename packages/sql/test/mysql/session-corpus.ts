// Session-statement sources the session printer's round trips (P1–P4), the
// parity goldens and the family golden share, by mode set. Each mode set reads
// the accepted hand-written session rows of the oracle corpus that parse under it
// (the name-position rows included: they are the round trip for every name
// position and spelling), plus the cases below that pin the printer's layout and
// spellings. The generated keyword rows (`SET <word> = 1`) stay out: one shape,
// already held to the servers.

import { createMysqlGrammar } from "../../src/mysql/grammar";
import { ACCOUNT_ROWS } from "./account-rows";
import { MODE_SETS, type ModeSetName } from "./expression-corpus";
import { SESSION_ROWS } from "./session-rows";

/** Statements for the printer's choices, beyond the oracle rows. */
export const SESSION_PRINTER_CASES: readonly string[] = [
  // mysqldump's preamble and an ORM's session setup: long enough to break one item per line at width 80.
  "SET @OLD_CHARACTER_SET_CLIENT = @@CHARACTER_SET_CLIENT, @OLD_CHARACTER_SET_RESULTS = @@CHARACTER_SET_RESULTS, NAMES utf8mb4",
  "SET SESSION sql_mode = 'STRICT_TRANS_TABLES,NO_ZERO_DATE,NO_ZERO_IN_DATE,ERROR_FOR_DIVISION_BY_ZERO', @@session.time_zone := '+00:00', autocommit = ON",
  "SET GLOBAL TRANSACTION ISOLATION LEVEL READ COMMITTED, READ ONLY",
  "SET @@global.`a.b` = 1, @@`persist`.x = 2, `default`.key_buffer_size = DEFAULT",
  "LOCK TABLES orders AS o READ LOCAL, order_items WRITE, customers AS c READ, inventory LOW_PRIORITY WRITE",
  "START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY",
  "COMMIT WORK AND NO CHAIN NO RELEASE",
  "ROLLBACK WORK TO SAVEPOINT before_import",
  "XA START X'7472616e73616374696f6e', 'branch', 1 RESUME",
  "PREPARE fetch_user FROM 'SELECT id, email FROM users WHERE id = ? AND status = ?'",
  "EXECUTE fetch_user USING @user_id, @`status`, @'other variable', @first_value, @second_value",
  "SHOW EXTENDED FULL COLUMNS FROM orders FROM shop WHERE `Field` LIKE 'created%' OR `Type` = 'datetime'",
  "SHOW GRANTS FOR 'app'@'%' USING 'reader'@'localhost', 'writer'@'localhost', CURRENT_USER()",
  "SHOW PROFILE BLOCK IO, CONTEXT SWITCHES, PAGE FAULTS FOR QUERY 7 LIMIT 10 OFFSET 20",
  "SHOW RELAYLOG EVENTS IN 'relay-bin.000003' FROM 4 LIMIT 10, 20 FOR CHANNEL 'source_1'",
  "EXPLAIN ANALYZE FORMAT = TREE SELECT o.id, SUM(i.qty) FROM orders AS o JOIN order_items AS i ON i.order_id = o.id GROUP BY o.id",
  "DESC FORMAT = 'json' WITH c AS (SELECT 1 AS k) UPDATE t JOIN c ON c.k = t.a SET t.b = t.b + 1",
];

/** SET's account forms for the printer's choices, long enough to break at width 80. */
export const SET_FORM_PRINTER_CASES: readonly string[] = [
  "SET PASSWORD FOR 'application_user'@'%' = 'placeholder' REPLACE 'previous_placeholder' RETAIN CURRENT PASSWORD",
  "SET DEFAULT ROLE reporting_reader, reporting_writer TO 'analyst'@'%', 'auditor'@'10.0.0.%', 'support'@'localhost'",
  "SET RESOURCE GROUP batch_jobs FOR 101, 102 103, 104",
];

/** Malformed session statements for the diagnostics golden: the errors each part of the grammar reports. */
export const MALFORMED_SESSION: readonly string[] = [
  "SET",
  "SET @a = DEFAULT",
  "SET @a 1",
  "SET GLOBAL @a = 1",
  "SET global = 1",
  "SET names = 1",
  "SET character = 1",
  "SET a.b.c = 1",
  "SET global.x = 1",
  "SET @@global = 1",
  "SET @@x.y.z = 1",
  "SET sql_mode = ON + 1",
  "SET NAMES DEFAULT COLLATE x",
  "SET CHARACTER SET utf8mb4 COLLATE x",
  "SET TRANSACTION",
  "SET TRANSACTION READ ONLY, READ WRITE",
  "SET @a = 1, TRANSACTION READ ONLY",
  "USE db.t",
  "USE 'db'",
  "LOCK TABLES t",
  "LOCK TABLES t READ WRITE",
  "LOCK INSTANCE",
  "UNLOCK TABLES t",
  "START TRANSACTION ISOLATION LEVEL SERIALIZABLE",
  "START TRANSACTION READ ONLY, READ WRITE",
  "BEGIN TRANSACTION",
  "COMMIT AND CHAIN RELEASE",
  "ROLLBACK TO savepoint",
  "ROLLBACK TO SAVEPOINT s AND CHAIN",
  "RELEASE s",
  "SAVEPOINT 's'",
  "XA START x",
  "XA START 'x', 'b', 0b1",
  "XA END 'x' JOIN",
  "PREPARE s FROM @@v",
  "PREPARE s FROM 'a' 'b'",
  "EXECUTE s USING 1",
  "DEALLOCATE s",
  "DROP TABLE",
  "SHOW",
  "SHOW FULL DATABASES",
  "SHOW TABLES FROM db.x",
  "SHOW TABLES LIKE 'a' WHERE 1",
  "SHOW DATABASES LIKE CONCAT('a')",
  "SHOW COLUMNS",
  "SHOW FULL INDEX FROM t",
  "SHOW INDEX FROM t LIKE 'a'",
  "SHOW CREATE INDEX i",
  "SHOW CREATE USER u, v",
  "SHOW PERSIST VARIABLES",
  "SHOW COUNT (*) WARNINGS",
  "SHOW COUNT(1) WARNINGS",
  "SHOW ENGINE innodb",
  "SHOW GRANTS USING r",
  "SHOW PROFILE BLOCK",
  "SHOW BINLOG EVENTS FOR CHANNEL 'c'",
  "SHOW PROCEDURE p",
  "DESCRIBE t a.b",
  "EXPLAIN",
  "EXPLAIN FORMAT JSON SELECT 1",
  "EXPLAIN ANALYZE t",
  "EXPLAIN load",
  "EXPLAIN DO 1",
  "EXPLAIN FOR CONNECTION 1.5",
  "EXPLAIN ANALYZE FORMAT = JSON INTO @x SELECT 1",
  "EXPLAIN FOR SCHEMA oracle FOR CONNECTION 1",
  "EXPLAIN FORMAT = JSON INTO @@x SELECT 1",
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

const accepted = SESSION_ROWS.filter((row) => row.expect === "accepted");

/** Each mode set's session statements: the default rows and printer cases that parse under it, and its own rows. */
export const SESSION: Readonly<Record<ModeSetName, readonly string[]>> = Object.fromEntries(
  (Object.keys(MODE_SETS) as ModeSetName[]).map((set) => {
    const modes = MODE_SETS[set];
    const own = accepted.filter((row) => SET_OF_ROW[rowModes(row)] === set);
    const shared = accepted.filter((row) => rowModes(row) === "DEFAULT");
    // M7b's SET forms (PASSWORD, ROLE, DEFAULT ROLE, RESOURCE GROUP) come last, so earlier entries keep their places.
    const setForms = ACCOUNT_ROWS.filter((row) => row.expect === "accepted" && /^SET\b/i.test(row.stmt));
    const sources = [
      ...shared.map((row) => row.stmt),
      ...SESSION_PRINTER_CASES,
      ...own.map((row) => row.stmt),
      ...setForms.map((row) => row.stmt),
      ...SET_FORM_PRINTER_CASES,
    ];
    return [set, [...new Set(sources)].filter((source) => parses(source, modes))];
  }),
) as unknown as Record<ModeSetName, readonly string[]>;
