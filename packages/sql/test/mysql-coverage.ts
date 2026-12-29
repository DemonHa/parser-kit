// A MySQL coverage battery: realistic CREATE TABLE and CREATE INDEX statements,
// in the forms schema import meets (mysqldump output, ORM migrations, hand-written
// DDL), each recorded with which of the two parsers accepts it.
// `mysql-coverage.test.ts` re-runs every row through this package's MySQL
// statement grammar and node-sql-parser's MySQL mode, and fails when an outcome
// moves, as pg-coverage.ts does for PostgreSQL. Areas mirror pg-coverage's; the
// later MySQL slices add theirs (queries, DML, ALTER and other DDL).
//
// "Accepts" only means "parses without throwing". CREATE TABLE … AS SELECT is
// pinned in its bucket until this package parses SELECT.

import type { Bucket } from "./harness/coverage";

export type BatteryRow = {
  /** Coarse area, as pg-coverage.ts groups them. */
  area: string;
  /** Where the statement's style comes from. */
  tag: string;
  expect: Bucket;
  sql: string;
};

type Row = [tag: string, expect: Bucket, sql: string];

const section = (area: string, rows: Row[]): BatteryRow[] =>
  rows.map(([tag, expect, sql]) => ({ area, tag, expect, sql }));

export const MYSQL_BATTERY: BatteryRow[] = [
  ...section("tables and indexes", [
    [
      "mysqldump",
      "both",
      "CREATE TABLE `users` (\n  `id` bigint unsigned NOT NULL AUTO_INCREMENT,\n  `email` varchar(255) COLLATE utf8mb4_unicode_ci NOT NULL,\n  `created_at` timestamp NULL DEFAULT NULL,\n  PRIMARY KEY (`id`),\n  UNIQUE KEY `users_email_unique` (`email`)\n) ENGINE=InnoDB AUTO_INCREMENT=42 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;",
    ],
    [
      "mysqldump",
      "both",
      "CREATE TABLE `orders` (\n  `id` int NOT NULL,\n  `user_id` bigint unsigned NOT NULL,\n  `total` decimal(10,2) NOT NULL DEFAULT '0.00',\n  `status` enum('new','paid','shipped') NOT NULL DEFAULT 'new',\n  PRIMARY KEY (`id`),\n  KEY `orders_user_id_foreign` (`user_id`),\n  CONSTRAINT `orders_user_id_foreign` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE\n) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;",
    ],
    [
      "mysqldump",
      "both",
      "CREATE TABLE `events` (\n  `id` int NOT NULL,\n  `at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),\n  PRIMARY KEY (`id`,`at`)\n) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4\n/*!50100 PARTITION BY RANGE (year(`at`))\n(PARTITION p2023 VALUES LESS THAN (2024) ENGINE = InnoDB,\n PARTITION pmax VALUES LESS THAN MAXVALUE ENGINE = InnoDB) */;",
    ],
    [
      "mysqldump",
      "sql-lite",
      "CREATE TABLE `docs` (\n  `id` int NOT NULL,\n  `body` text,\n  `meta` json DEFAULT NULL,\n  `title` varchar(200) GENERATED ALWAYS AS (json_unquote(json_extract(`meta`,_utf8mb4'$.title'))) VIRTUAL,\n  PRIMARY KEY (`id`),\n  FULLTEXT KEY `docs_body` (`body`) /*!50100 WITH PARSER `ngram` */ \n) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;",
    ],
    [
      "mysqldump",
      "both",
      "CREATE TABLE `places` (\n  `id` int NOT NULL,\n  `pos` point NOT NULL /*!80003 SRID 4326 */,\n  PRIMARY KEY (`id`),\n  SPATIAL KEY `places_pos` (`pos`)\n) ENGINE=InnoDB;",
    ],
    [
      "mysqldump",
      "both",
      "CREATE TABLE `checked` (\n  `qty` int DEFAULT NULL,\n  CONSTRAINT `checked_chk_1` CHECK ((`qty` > 0))\n) ENGINE=InnoDB;",
    ],
    [
      "laravel",
      "sql-lite",
      "create table `password_resets` (`email` varchar(255) not null, `token` varchar(255) not null, `created_at` timestamp null) default character set utf8mb4 collate 'utf8mb4_unicode_ci';",
    ],
    ["laravel", "both", "create index `jobs_queue_index` on `jobs` (`queue`);"],
    [
      "rails",
      "both",
      "CREATE TABLE `posts` (`id` bigint NOT NULL AUTO_INCREMENT PRIMARY KEY, `title` varchar(255), `user_id` bigint, `created_at` datetime(6) NOT NULL, `updated_at` datetime(6) NOT NULL, INDEX `index_posts_on_user_id` (`user_id`), CONSTRAINT `fk_rails_5b5ddfd518` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`));",
    ],
    [
      "prisma",
      "both",
      "CREATE TABLE `Post` (\n    `id` INTEGER NOT NULL AUTO_INCREMENT,\n    `title` VARCHAR(191) NOT NULL,\n    `published` BOOLEAN NOT NULL DEFAULT false,\n    `authorId` INTEGER NULL,\n\n    PRIMARY KEY (`id`)\n) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;",
    ],
    ["prisma", "both", "CREATE UNIQUE INDEX `User_email_key` ON `User`(`email`);"],
    [
      "django",
      "both",
      "CREATE TABLE `polls_choice` (`id` bigint AUTO_INCREMENT NOT NULL PRIMARY KEY, `choice_text` varchar(200) NOT NULL, `votes` integer NOT NULL, `question_id` bigint NOT NULL);",
    ],
    ["handwritten", "both", "CREATE TABLE t (id INT PRIMARY KEY, name VARCHAR(100) NOT NULL);"],
    ["handwritten", "both", "CREATE TABLE IF NOT EXISTS t (id INT);"],
    ["handwritten", "both", "CREATE TEMPORARY TABLE tmp (a INT);"],
    ["handwritten", "both", "CREATE TABLE t (a INT UNSIGNED ZEROFILL, b TINYINT(1), c BIT(8));"],
    ["handwritten", "both", "CREATE TABLE t (a ENUM('x','y') DEFAULT 'x', b SET('a','b'));"],
    ["handwritten", "both", "CREATE TABLE t (a VARCHAR(10) CHARACTER SET latin1 COLLATE latin1_bin);"],
    ["handwritten", "both", "CREATE TABLE t (a INT, b INT AS (a * 2) STORED);"],
    ["handwritten", "both", "CREATE TABLE t (a INT, KEY k (a(10) DESC) USING BTREE COMMENT 'prefix');"],
    ["handwritten", "sql-lite", "CREATE TABLE t (a INT, KEY ((a + 1)));"],
    [
      "handwritten",
      "both",
      "CREATE TABLE t (a INT, FOREIGN KEY (a) REFERENCES u (b) ON DELETE SET NULL ON UPDATE CASCADE);",
    ],
    ["handwritten", "sql-lite", "CREATE TABLE t (a INT CHECK (a > 0), CONSTRAINT c CHECK (a < 100) NOT ENFORCED);"],
    ["handwritten", "both", "CREATE TABLE t (a DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP);"],
    ["handwritten", "both", "CREATE TABLE t (a JSON DEFAULT ('{}'));"],
    ["handwritten", "both", "CREATE TABLE t (a INT) ENGINE=MyISAM ROW_FORMAT=DYNAMIC COMMENT='legacy';"],
    ["handwritten", "sql-lite", "CREATE TABLE t (a INT) PARTITION BY HASH (a) PARTITIONS 4;"],
    [
      "handwritten",
      "sql-lite",
      "CREATE TABLE t (a INT) PARTITION BY LIST (a) (PARTITION p0 VALUES IN (1, 2), PARTITION p1 VALUES IN (3));",
    ],
    ["handwritten", "sql-lite", "CREATE TABLE t (a INT) PARTITION BY KEY () PARTITIONS 2;"],
    ["handwritten", "both", "CREATE TABLE t LIKE u;"],
    ["handwritten", "both", "CREATE TABLE t (LIKE u);"],
    ["handwritten", "node", "CREATE TABLE t AS SELECT * FROM u;"],
    ["handwritten", "node", "CREATE TABLE t (a INT) IGNORE SELECT a FROM u;"],
    ["handwritten", "both", "CREATE INDEX i ON t (a);"],
    ["handwritten", "both", "CREATE UNIQUE INDEX i ON t (a, b DESC) USING HASH;"],
    ["handwritten", "both", "CREATE FULLTEXT INDEX ft ON t (body);"],
    ["handwritten", "both", "CREATE INDEX i ON t (a) ALGORITHM=INPLACE LOCK=NONE;"],
    ["handwritten", "sql-lite", "CREATE TABLE t (a POINT NOT NULL SRID 4326, SPATIAL INDEX (a));"],
  ]),
];
