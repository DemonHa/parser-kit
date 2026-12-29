// DDL sources the DDL printer's round trips (P1–P4), the parity goldens and the
// family golden share, by mode set (M7b's triggers last). Each mode set reads the accepted hand-written
// DDL rows of the oracle corpus that parse under it, plus the cases below that
// pin the printer's layout and spellings. The generated keyword rows stay out:
// nine shapes, already held to the servers.

import { createMysqlGrammar } from "../../src/mysql/grammar";
import { DDL_ROWS, TRIGGER_ROWS } from "./ddl-rows";
import { MODE_SETS, type ModeSetName } from "./expression-corpus";

/** Statements for the printer's choices, beyond the oracle rows. */
export const DDL_PRINTER_CASES: readonly string[] = [
  // An ORM migration and a mysqldump-style ALTER: long enough to break one item per line at width 80.
  "ALTER TABLE orders ADD COLUMN shipped_at DATETIME NULL AFTER created_at, ADD INDEX orders_shipped_at (shipped_at), ALGORITHM = INPLACE, LOCK = NONE",
  "ALTER TABLE `order_items` ADD CONSTRAINT `order_items_order_id_foreign` FOREIGN KEY (`order_id`) REFERENCES `orders` (`id`) ON DELETE CASCADE ON UPDATE CASCADE",
  "ALTER TABLE users CHANGE COLUMN name full_name VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '' FIRST, DROP COLUMN legacy_flag, RENAME INDEX users_name_index TO users_full_name_index",
  "ALTER TABLE events ENGINE = InnoDB ROW_FORMAT = DYNAMIC COMMENT = 'event log', AUTO_INCREMENT = 1000 PARTITION BY RANGE (YEAR(created_at)) (PARTITION p2023 VALUES LESS THAN (2024), PARTITION p2024 VALUES LESS THAN (2025), PARTITION pmax VALUES LESS THAN MAXVALUE)",
  "ALTER TABLE events REORGANIZE PARTITION pmax INTO (PARTITION p2025 VALUES LESS THAN (2026), PARTITION pmax VALUES LESS THAN MAXVALUE)",
  "ALTER TABLE t ORDER BY created_at DESC, id ASC, shop.t.other_column, yet_another_column_name, and_one_more",
  "DROP TEMPORARY TABLE IF EXISTS session_scratch_orders, session_scratch_order_items, session_scratch_customers CASCADE",
  "RENAME TABLE orders TO orders_old, orders_new TO orders, order_items TO order_items_old, order_items_new TO order_items",
  "CREATE DATABASE IF NOT EXISTS shop DEFAULT CHARACTER SET utf8mb4 DEFAULT COLLATE utf8mb4_0900_ai_ci DEFAULT ENCRYPTION 'N'",
  "CREATE OR REPLACE ALGORITHM = MERGE DEFINER = 'app'@'%' SQL SECURITY INVOKER VIEW active_customers (id, email, orders) AS SELECT c.id, c.email, COUNT(o.id) FROM customers AS c JOIN orders AS o ON o.customer_id = c.id WHERE c.active GROUP BY c.id, c.email WITH CASCADED CHECK OPTION",
];

/** Triggers for the printer's choices: a migration's and mysqldump's, long enough to break at width 80. */
export const TRIGGER_PRINTER_CASES: readonly string[] = [
  "CREATE DEFINER = 'app'@'%' TRIGGER IF NOT EXISTS shop.orders_before_insert BEFORE INSERT ON shop.orders FOR EACH ROW FOLLOWS orders_audit BEGIN\n  IF NEW.total < 0 THEN\n    SET NEW.total = 0;\n  END IF;\nEND",
  "CREATE TRIGGER order_items_after_delete AFTER DELETE ON order_items FOR EACH ROW UPDATE orders SET item_count = item_count - 1 WHERE id = OLD.order_id",
];

/**
 * Malformed DDL for the diagnostics golden: errors after the dispatch (a missing name, a bad option,
 * a standalone command after an item). A text whose message is a dispatch list (DROP's, ALTER's,
 * RENAME's, CREATE's) is a `fails` case in ddl.test.ts instead, because later slices grow those lists.
 */
export const MALFORMED_DDL: readonly string[] = [
  "ALTER TABLE",
  "ALTER TABLE t ADD",
  "ALTER TABLE t ADD b INT,",
  "ALTER TABLE t ADD b INT ALGORITHM = INPLACE",
  "ALTER TABLE t ADD (b INT) FIRST",
  "ALTER TABLE t ADD COLUMN IF NOT EXISTS b INT",
  "ALTER TABLE t CHANGE a b INT REFERENCES u (b)",
  "ALTER TABLE t DROP COLUMN IF EXISTS a",
  "ALTER TABLE t ALTER KEY k INVISIBLE",
  "ALTER TABLE t ALTER COLUMN a SET DEFAULT a",
  "ALTER TABLE t ALTER COLUMN a SET DEFAULT CURRENT_TIMESTAMP",
  "ALTER TABLE t RENAME COLUMN a b",
  "ALTER TABLE t ORDER BY a + 1",
  "ALTER TABLE t ORDER BY a, ADD c INT",
  "ALTER TABLE t ADD b INT, DISCARD TABLESPACE",
  "ALTER TABLE t DISCARD TABLESPACE, ADD b INT",
  "ALTER TABLE t ALGORITHM = COPY, DISCARD TABLESPACE PARTITION BY HASH (a)",
  "ALTER TABLE t ADD b INT, PARTITION BY HASH (a)",
  "ALTER TABLE t CHECK PARTITION LOCAL p0",
  "ALTER TABLE t SECONDARY_LOAD PARTITION (ALL)",
  "ALTER TABLE t COALESCE PARTITION 1.5",
  "ALTER TABLE t ADD PARTITION (PARTITION p1 VALUES LESS THAN (1), PARTITION p2)",
  "ALTER TABLE t ADD PARTITION (PARTITION p1 VALUES IN ((1), (2)))",
  "ALTER TABLE t ADD PARTITION (PARTITION p1 VALUES IN (1), PARTITION p2 VALUES IN (MAXVALUE))",
  "ALTER TABLE t ADD PARTITION (PARTITION p1 (SUBPARTITION s1), PARTITION p2)",
  "ALTER TABLE t ADD PARTITION (PARTITION p1 VALUES LESS THAN (10, 20), PARTITION p2 VALUES LESS THAN (RAND()))",
  "ALTER TABLE count(a) ADD b INT",
  "DROP TABLE t,",
  "DROP TEMPORARY VIEW v",
  "DROP INDEX k ON t ALGORITHM = INPLACE, LOCK = NONE",
  "DROP INDEX IF EXISTS k ON t",
  "DROP DATABASE d.e",
  "DROP FUNCTION f.g.h",
  "DROP TABLESPACE IF EXISTS ts",
  "DROP UNDO TABLESPACE ts WAIT",
  "DROP SPATIAL REFERENCE SYSTEM 18446744073709551616",
  "TRUNCATE TABLE t, u",
  "RENAME TABLE t AS u",
  "CREATE DATABASE d CHARACTER SET DEFAULT",
  "CREATE DATABASE d, CHARSET utf8mb4",
  "CREATE DATABASE d READ ONLY = 1",
  "ALTER DATABASE d",
  "ALTER DATABASE d READ ONLY = 2",
  "ALTER DATABASE CHARSET utf8mb4",
  "CREATE VIEW v",
  "CREATE VIEW v () AS SELECT 1",
  "CREATE VIEW count(a) AS SELECT 1",
  "CREATE ALGORITHM MERGE VIEW v AS SELECT 1",
  "CREATE ALGORITHM = DEFAULT VIEW v AS SELECT 1",
  "CREATE VIEW v AS SELECT 1 FROM t INTO @a",
  "CREATE VIEW v AS SELECT 1 WITH CASCADED OPTION",
  "ALTER VIEW v SELECT 1",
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

const accepted = DDL_ROWS.filter((row) => row.expect === "accepted");

/** Each mode set's DDL statements: the default rows and printer cases that parse under it, and its own rows. */
export const DDL: Readonly<Record<ModeSetName, readonly string[]>> = Object.fromEntries(
  (Object.keys(MODE_SETS) as ModeSetName[]).map((set) => {
    const modes = MODE_SETS[set];
    const own = accepted.filter((row) => SET_OF_ROW[rowModes(row)] === set);
    const shared = accepted.filter((row) => rowModes(row) === "DEFAULT");
    // M7b's trigger rows and printer cases come last, so the goldens' earlier entries keep their places.
    const triggers = TRIGGER_ROWS.filter((row) => row.expect === "accepted").map((row) => row.stmt);
    const sources = [
      ...shared.map((row) => row.stmt),
      ...DDL_PRINTER_CASES,
      ...own.map((row) => row.stmt),
      ...triggers,
      ...TRIGGER_PRINTER_CASES,
    ];
    return [set, [...new Set(sources)].filter((source) => parses(source, modes))];
  }),
) as unknown as Record<ModeSetName, readonly string[]>;
