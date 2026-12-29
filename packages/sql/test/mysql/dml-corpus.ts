// DML sources the DML printer's round trips (P1–P4), the parity goldens and the
// family golden share, by mode set. Each mode set reads the accepted DML rows
// of the oracle corpus that parse under it (the sweep's name-position rows
// included: they are the round trip for every name position and spelling),
// plus the cases below that pin the printer's layout and spellings.

import { createMysqlGrammar } from "../../src/mysql/grammar";
import { DML_ROWS } from "./dml-rows";
import { MODE_SETS, type ModeSetName } from "./expression-corpus";

/** Statements for the printer's choices, beyond the oracle rows. */
export const DML_PRINTER_CASES: readonly string[] = [
  // An ORM's upsert: long enough to break one clause per line at width 80.
  "INSERT INTO `users` (`id`, `email`, `name`, `created_at`) VALUES (1, 'a@example.com', 'Ann', '2024-01-01 00:00:00'), (2, 'b@example.com', 'Bob', '2024-01-02 00:00:00') AS `new` ON DUPLICATE KEY UPDATE `email` = `new`.`email`, `name` = `new`.`name`",
  "INSERT IGNORE INTO orders_archive (id, user_id, total) SELECT id, user_id, total FROM orders WHERE created_at < '2020-01-01' ORDER BY id LIMIT 1000",
  "REPLACE DELAYED INTO t PARTITION (p0) SET a = 1, b := DEFAULT",
  "INSERT INTO t VALUE (1, 2), () ON DUPLICATE KEY UPDATE b = VALUES(b) + 1, c := DEFAULT",
  // Multi-table UPDATE and DELETE, WITH-led.
  "WITH RECURSIVE ids (n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM ids WHERE n < 5) UPDATE LOW_PRIORITY IGNORE orders AS o JOIN ids ON ids.n = o.id LEFT JOIN users AS u ON u.id = o.user_id SET o.status = 'closed', o.closed_by = u.name WHERE o.status <> 'closed'",
  "UPDATE t SET b = b + 1 WHERE a > 1 ORDER BY a DESC LIMIT 10",
  "DELETE LOW_PRIORITY QUICK IGNORE FROM t AS x PARTITION (p0, p1) WHERE x.a IN (SELECT a FROM u) ORDER BY x.a LIMIT 5",
  "DELETE t.*, u FROM t JOIN u ON t.a = u.a WHERE u.b IS NULL",
  "DELETE QUICK FROM t, u.* USING t JOIN u ON t.a = u.a WHERE t.b = u.b",
  // LOAD DATA with every clause, and the bulk load.
  "LOAD DATA LOW_PRIORITY LOCAL INFILE '/tmp/users.csv' REPLACE INTO TABLE users PARTITION (p0) CHARSET utf8mb4 COLUMNS TERMINATED BY ',' OPTIONALLY ENCLOSED BY '\"' ESCAPED BY '\\\\' LINES STARTING BY '>' TERMINATED BY '\\r\\n' IGNORE 1 ROWS (id, @email, name) SET email = LOWER(@email)",
  "LOAD XML FROM URL 'https://example.com/rows.xml' COUNT 2 IN PRIMARY KEY ORDER IGNORE INTO TABLE t ROWS IDENTIFIED BY '<row>' (a, b) ALGORITHM = BULK",
  "LOAD DATA INFILE 'f' INTO TABLE t PARALLEL = 4 MEMORY = 1G ALGORITHM = bulk",
  // DO and CALL.
  "DO SLEEP(0), @x := 1 AS x, 'a' 'b'",
  "CALL db.refresh_stats(1, 'a', @out)",
];

/** Malformed DML for the diagnostics golden: the errors each part of the DML grammar reports. */
export const MALFORMED_DML: readonly string[] = [
  "INSERT IGNORE LOW_PRIORITY INTO t VALUES (1)",
  "INSERT INTO t AS x VALUES (1)",
  "INSERT INTO t (a) SET a = 1",
  "INSERT INTO t",
  "INSERT INTO t VALUES (1) n",
  "INSERT INTO t VALUES ROW(1) AS n ON DUPLICATE KEY UPDATE a = 1",
  "INSERT INTO t SELECT 1 FROM DUAL INTO @x",
  "INSERT INTO t VALUES (1) ON DUPLICATE KEY UPDATE (a) = 1",
  "INSERT INTO count(a) VALUES (1)",
  "INSERT INTO t VALUES (1) AS max(x)",
  "INSERT INTO t SELECT * FROM t JOIN u ON DUPLICATE KEY UPDATE b = 1",
  "REPLACE INTO t VALUES (1) ON DUPLICATE KEY UPDATE a = 1",
  "UPDATE t SET (a, b) = (1, 2)",
  "UPDATE t SET a = 1 LIMIT 1, 2",
  "UPDATE DUAL SET a = 1",
  "UPDATE t SET a = 1 FROM u",
  "DELETE FROM t PARTITION (p) AS x",
  "DELETE FROM t USE INDEX (i)",
  "DELETE t FROM t ORDER BY a",
  "DELETE t AS x FROM t",
  "DELETE quick.* FROM quick",
  "DELETE a.b.c FROM t",
  "LOAD DATA LOCAL FROM S3 'f' INTO TABLE t",
  "LOAD DATA INFILE 'f' INTO t",
  "LOAD DATA INFILE 'f' INTO TABLE t LINES TERMINATED BY '\\n' FIELDS TERMINATED BY ','",
  "LOAD DATA INFILE 'f' INTO TABLE t IGNORE ? LINES",
  "LOAD DATA INFILE 'f' INTO TABLE t ALGORITHM = INPLACE",
  "DO",
  "DO 1 FROM DUAL",
  "CALL now()",
  "CALL p.q.r()",
  "WITH c AS (SELECT 1) INSERT INTO t SELECT 1",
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

const accepted = DML_ROWS.filter((row) => row.expect === "accepted");

/** Each mode set's DML: the default rows and printer cases that parse under it, and its own rows. */
export const DML: Readonly<Record<ModeSetName, readonly string[]>> = Object.fromEntries(
  (Object.keys(MODE_SETS) as ModeSetName[]).map((set) => {
    const modes = MODE_SETS[set];
    const own = accepted.filter((row) => SET_OF_ROW[rowModes(row)] === set);
    const shared = accepted.filter((row) => rowModes(row) === "DEFAULT");
    const sources = [...shared.map((row) => row.stmt), ...DML_PRINTER_CASES, ...own.map((row) => row.stmt)];
    return [set, [...new Set(sources)].filter((source) => parses(source, modes))];
  }),
) as unknown as Record<ModeSetName, readonly string[]>;
