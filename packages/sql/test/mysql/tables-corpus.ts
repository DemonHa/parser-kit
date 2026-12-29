// CREATE TABLE and CREATE INDEX sources the statement printer's round trips
// (P1–P4), the parity goldens and the family golden share, by mode set. Each
// mode set reads the accepted `stmt` rows of the oracle corpus that parse under
// it (the keyword rows aside: they pin names, which the parser check covers),
// plus the cases below that pin the printer's layout and spellings.

import { createMysqlGrammar } from "../../src/mysql/grammar";
import { MODE_SETS, type ModeSetName } from "./expression-corpus";
import { TABLE_ROWS } from "./table-rows";

/** Statements for the printer's choices, beyond the oracle rows. */
export const TABLE_PRINTER_CASES: readonly string[] = [
  // A migration tool's table: long enough to break one element per line at width 80.
  "CREATE TABLE `users` (`id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT, `email` VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL, `name` VARCHAR(100) DEFAULT NULL, `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, `updated_at` TIMESTAMP NULL DEFAULT NULL ON UPDATE CURRENT_TIMESTAMP, PRIMARY KEY (`id`), UNIQUE KEY `users_email_unique` (`email`), KEY `users_name_index` (`name`)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
  // mysqldump's form: a foreign key, a CHECK, options and partitioning in a versioned comment.
  "CREATE TABLE `orders` (`id` int NOT NULL, `user_id` bigint unsigned NOT NULL, `total` decimal(10,2) NOT NULL DEFAULT '0.00', `status` enum('new','paid','shipped') NOT NULL DEFAULT 'new', PRIMARY KEY (`id`,`user_id`), KEY `orders_user_id_foreign` (`user_id`), CONSTRAINT `orders_total_check` CHECK ((`total` >= 0))) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 /*!50100 PARTITION BY HASH (`id`) PARTITIONS 4 */",
  "CREATE TABLE `items` (`order_id` int NOT NULL, CONSTRAINT `items_order_fk` FOREIGN KEY (`order_id`) REFERENCES `orders` (`id`) ON DELETE CASCADE ON UPDATE NO ACTION)",
  // Synonyms fold to one spelling.
  "CREATE TABLE t (a INTEGER, b CHAR(3) CHAR SET latin1, c INT, KEY k1 (a), INDEX k2 (c), UNIQUE INDEX u (a)) CHARACTER SET latin1, ENGINE InnoDB",
  "CREATE TABLE t (a INT, b INT AS (a + 1) STORED, c INT GENERATED ALWAYS AS (a * 2), d VARCHAR(5) COLLATE utf8mb4_bin AS ('x'))",
  "CREATE TABLE t (a DATETIME(3) DEFAULT NOW(3) ON UPDATE LOCALTIMESTAMP(3), b DATETIME DEFAULT LOCALTIME)",
  // Expressions where the grammar takes one, at the level it takes.
  "CREATE TABLE t (a INT DEFAULT (a + 1), b INT CHECK (a > 0 OR b < 1), KEY ((a = 1)), KEY (a, (a * 2) DESC))",
  "CREATE TABLE t (a INT, d DATE) PARTITION BY RANGE (YEAR(d)) (PARTITION p0 VALUES LESS THAN (2000), PARTITION p1 VALUES LESS THAN MAXVALUE)",
  "CREATE TABLE t (a INT, b INT) PARTITION BY LIST COLUMNS (a, b) (PARTITION p0 VALUES IN ((1, 2), (3, 4)), PARTITION p1 VALUES IN ((5, NULL)))",
  "CREATE TABLE t (a INT) PARTITION BY LINEAR KEY ALGORITHM=2 (a) PARTITIONS 8",
  "CREATE TABLE t (a INT) PARTITION BY RANGE (a) SUBPARTITION BY HASH (a + 1) SUBPARTITIONS 2 (PARTITION p0 VALUES LESS THAN (10) ENGINE=InnoDB COMMENT='first' (SUBPARTITION s0, SUBPARTITION s1 DATA DIRECTORY='/d'), PARTITION p1 VALUES LESS THAN MAXVALUE (SUBPARTITION s2, SUBPARTITION s3))",
  // Strings, defaults and order kept.
  "CREATE TABLE t (a VARCHAR(10) DEFAULT 'it''s' COMMENT 'a\\\\b', b INT DEFAULT -1, c BIT(8) DEFAULT b'101', d BLOB, e ENUM('x', X'79'))",
  "CREATE TABLE t (a INT ZEROFILL UNSIGNED NULL NOT NULL, b VARCHAR(3) BINARY CHARACTER SET latin1, c INT REFERENCES u (b) ON UPDATE CASCADE ON DELETE RESTRICT)",
  "CREATE TABLE t (a INT CONSTRAINT c CHECK (a > 0) NOT ENFORCED ENFORCED, CONSTRAINT CHECK (a < 100), CONSTRAINT PRIMARY KEY USING BTREE (a) USING HASH COMMENT 'pk')",
  "CREATE TABLE t (a INT) ROW_FORMAT=DYNAMIC STATS_PERSISTENT=DEFAULT UNION=(a, db.b) TABLESPACE ts STORAGE DISK START TRANSACTION",
  // CREATE INDEX and LIKE.
  "CREATE UNIQUE INDEX `idx_orders_user_status_created` USING BTREE ON `orders` (`user_id`, `status`(10) DESC, (`total` * 2)) COMMENT 'lookup' INVISIBLE ALGORITHM=INPLACE LOCK=NONE",
  "CREATE FULLTEXT INDEX ft ON t (body) WITH PARSER ngram",
  "CREATE TEMPORARY TABLE IF NOT EXISTS copy (LIKE db.orig)",
];

/** Malformed statements for the diagnostics golden: the errors each part of the grammar reports. */
export const MALFORMED_STATEMENTS: readonly string[] = [
  "INSERT INTO t VALUES (1) AS n ()",
  "CREATE VIEW v AS SELECT 1",
  "CREATE TABLE t ()",
  "CREATE TABLE t (a INT,)",
  "CREATE TABLE t (a NOPE)",
  "CREATE TABLE t (a VARCHAR)",
  "CREATE TABLE t (a DOUBLE(7))",
  "CREATE TABLE t (a TIME(3.5))",
  "CREATE TABLE t (a ENUM(1))",
  "CREATE TABLE t (a INT DEFAULT @v)",
  "CREATE TABLE t (a INT DEFAULT +NULL)",
  "CREATE TABLE t (a DATETIME ON UPDATE 1)",
  "CREATE TABLE t (a INT CONSTRAINT c NOT NULL)",
  "CREATE TABLE t (a INT COLLATE x COLLATE y)",
  "CREATE TABLE t (a INT REFERENCES u (b) ON DELETE CASCADE ON DELETE CASCADE)",
  "CREATE TABLE t (a INT GENERATED AS (1))",
  "CREATE TABLE t (a INT, CONSTRAINT c KEY (a))",
  "CREATE TABLE t (a INT, KEY (a + 1))",
  "CREATE TABLE t (a INT) ROW_FORMAT='DYNAMIC'",
  "CREATE TABLE t (a INT) PACK_KEYS=2",
  "CREATE TABLE t (a INT) STATS_SAMPLE_PAGES=0",
  "CREATE TABLE t (a INT) ENGINE=InnoDB,,CHARSET=latin1",
  "CREATE TABLE t (a INT) PARTITION BY KEY ALGORITHM=3 (a)",
  "CREATE TABLE t (a INT) PARTITION BY RANGE (a) (PARTITION p0)",
  "CREATE TABLE t (a INT) PARTITION BY HASH (a = 1)",
  "CREATE INDEX ON t (a)",
  "CREATE INDEX i ON t (a) ALGORITHM=INPLACE ALGORITHM=COPY",
  "CREATE TABLE t AS SELECT 1 UNION",
  "CREATE TABLE t (a INT); CREATE TABLE u (",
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
  NO_BACKSLASH_ESCAPES: "NO_BACKSLASH_ESCAPES",
  IGNORE_SPACE: "IGNORE_SPACE",
};

const accepted = TABLE_ROWS.filter((row) => row.expect === "accepted");

/** Each mode set's statements: the default rows and printer cases that parse under it, and its own rows. */
export const STATEMENTS: Readonly<Record<ModeSetName, readonly string[]>> = Object.fromEntries(
  (Object.keys(MODE_SETS) as ModeSetName[]).map((set) => {
    const modes = MODE_SETS[set];
    const own = accepted.filter((row) => SET_OF_ROW[rowModes(row)] === set);
    const shared = accepted.filter((row) => rowModes(row) === "DEFAULT");
    const sources = [...shared.map((row) => row.stmt), ...TABLE_PRINTER_CASES, ...own.map((row) => row.stmt)];
    return [set, [...new Set(sources)].filter((source) => parses(source, modes))];
  }),
) as unknown as Record<ModeSetName, readonly string[]>;
