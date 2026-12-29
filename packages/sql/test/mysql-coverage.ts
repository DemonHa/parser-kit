// A MySQL coverage battery: realistic CREATE TABLE and CREATE INDEX statements,
// in the forms schema import meets (mysqldump output, ORM migrations, hand-written
// DDL), queries (ORM, reporting and hand-written), DML (ORM writes and
// upserts, mysqldump's INSERTs, hand-written joins, LOAD DATA, CALL) and session
// statements (mysqldump's preamble and locks, transactions, SET, SHOW, EXPLAIN),
// each recorded with which of the two parsers accepts it.
// `mysql-coverage.test.ts` re-runs every row through this package's MySQL
// statement grammar and node-sql-parser's MySQL mode, and fails when an outcome
// moves, as pg-coverage.ts does for PostgreSQL. Areas mirror pg-coverage's; the
// later MySQL slices add theirs (M7a added ALTER, DROP, TRUNCATE, RENAME, databases and
// views; M7b triggers, users, roles, GRANT, REVOKE and SET's account forms).
//
// "Accepts" only means "parses without throwing".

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
  ...section("queries", [
    // ORM query builders: backticks, qualified names, placeholders, LIMIT and OFFSET.
    ["orm", "both", "SELECT `users`.* FROM `users` WHERE `users`.`id` = ? LIMIT 1;"],
    [
      "orm",
      "both",
      "SELECT `posts`.`id`, `posts`.`title` FROM `posts` INNER JOIN `users` ON `users`.`id` = `posts`.`user_id` WHERE `users`.`active` = 1 ORDER BY `posts`.`created_at` DESC LIMIT 20 OFFSET 40;",
    ],
    ["orm", "both", "SELECT COUNT(*) AS `aggregate` FROM `orders` WHERE `status` IN ('paid', 'shipped');"],
    ["orm", "both", "SELECT * FROM `users` WHERE `email` = ? AND `deleted_at` IS NULL LIMIT 1 FOR UPDATE;"],
    ["orm", "both", "SELECT * FROM `posts` WHERE `id` IN (SELECT `post_id` FROM `comments` WHERE `approved` = 1);"],
    ["orm", "both", "SELECT EXISTS(SELECT 1 FROM `users` WHERE `email` = ?) AS `exists`;"],
    [
      "orm",
      "both",
      "SELECT `t0`.`id` AS `id_0` FROM `users` `t0` LEFT JOIN `profiles` `t1` ON `t0`.`id` = `t1`.`user_id`;",
    ],
    ["orm", "both", "SELECT * FROM `jobs` WHERE `queue` = ? ORDER BY `id` ASC LIMIT 1 FOR UPDATE SKIP LOCKED;"],
    ["orm", "both", "SELECT DISTINCT `category` FROM `products` ORDER BY `category`;"],
    ["orm", "both", "SELECT * FROM `t` LIMIT 10, 20;"],
    // Reporting: grouping, window functions, WITH, set operations, derived tables.
    [
      "reporting",
      "both",
      "SELECT DATE(created_at) AS day, COUNT(*) AS n, SUM(total) AS revenue FROM orders GROUP BY DATE(created_at) HAVING n > 10 ORDER BY day;",
    ],
    ["reporting", "sql-lite", "SELECT region, product, SUM(amount) FROM sales GROUP BY region, product WITH ROLLUP;"],
    [
      "reporting",
      "both",
      "SELECT id, amount, SUM(amount) OVER (PARTITION BY account_id ORDER BY created_at) AS running FROM payments;",
    ],
    [
      "reporting",
      "both",
      "SELECT name, RANK() OVER (ORDER BY score DESC) AS place, ROW_NUMBER() OVER w AS n FROM players WINDOW w AS (ORDER BY id);",
    ],
    [
      "reporting",
      "both",
      "WITH monthly AS (SELECT MONTH(created_at) AS m, SUM(total) AS t FROM orders GROUP BY MONTH(created_at)) SELECT m, t FROM monthly ORDER BY t DESC LIMIT 3;",
    ],
    [
      "reporting",
      "both",
      "WITH RECURSIVE seq (n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM seq WHERE n < 10) SELECT n FROM seq;",
    ],
    ["reporting", "both", "SELECT id FROM a UNION ALL SELECT id FROM b ORDER BY id;"],
    [
      "reporting",
      "both",
      "SELECT d.region, d.total FROM (SELECT region, SUM(amount) AS total FROM sales GROUP BY region) AS d WHERE d.total > 1000;",
    ],
    ["reporting", "both", "SELECT a, b FROM t ORDER BY a DESC, b ASC LIMIT 5;"],
    [
      "reporting",
      "both",
      "SELECT LAG(price, 1) OVER (ORDER BY day) AS prev, LEAD(price) OVER (ORDER BY day) AS next FROM prices;",
    ],
    // Hand-written MySQL: its own forms.
    ["handwritten", "both", "SELECT SQL_CALC_FOUND_ROWS * FROM t LIMIT 10;"],
    ["handwritten", "sql-lite", "SELECT * FROM t FORCE INDEX (idx_a) WHERE a > 1;"],
    ["handwritten", "sql-lite", "SELECT * FROM t STRAIGHT_JOIN u ON t.a = u.a;"],
    ["handwritten", "sql-lite", "SELECT * FROM t NATURAL LEFT JOIN u;"],
    ["handwritten", "both", "SELECT a INTO @x FROM t WHERE id = 1;"],
    ["handwritten", "sql-lite", "SELECT * FROM t PARTITION (p0, p1);"],
    ["handwritten", "both", "SELECT a FROM t LOCK IN SHARE MODE;"],
    ["handwritten", "sql-lite", "SELECT a FROM t FOR SHARE OF t NOWAIT;"],
    ["handwritten", "both", "SELECT * FROM t WHERE a > ALL (SELECT a FROM u);"],
    ["handwritten", "sql-lite", "TABLE t ORDER BY a LIMIT 3;"],
    ["handwritten", "sql-lite", "VALUES ROW(1, 'a'), ROW(2, 'b');"],
    ["handwritten", "both", "SELECT a FROM t INTERSECT SELECT a FROM u;"],
    ["handwritten", "sql-lite", "SELECT * FROM JSON_TABLE('[{\"a\":1}]', '$[*]' COLUMNS (a INT PATH '$.a')) AS j;"],
    ["handwritten", "sql-lite", "SELECT * FROM t, LATERAL (SELECT MAX(b) AS m FROM u WHERE u.a = t.a) AS d;"],
    [
      "handwritten",
      "sql-lite",
      "SELECT a INTO OUTFILE '/tmp/a.csv' FIELDS TERMINATED BY ',' ENCLOSED BY '\"' LINES TERMINATED BY '\\n' FROM t;",
    ],
    ["handwritten", "sql-lite", "SELECT * FROM { OJ t LEFT OUTER JOIN u ON t.a = u.a };"],
  ]),
  ...section("dml", [
    ["orm", "both", "INSERT INTO `users` (`email`, `name`, `created_at`) VALUES (?, ?, ?);"],
    ["orm", "both", "INSERT INTO `users` (`email`, `name`) VALUES ('a@example.com', 'Ann'), ('b@example.com', 'Bob');"],
    [
      "orm",
      "both",
      "INSERT INTO `users` (`id`, `email`) VALUES (1, 'a@example.com') ON DUPLICATE KEY UPDATE `email` = VALUES(`email`);",
    ],
    [
      "orm",
      "sql-lite",
      "INSERT INTO `users` (`id`, `email`) VALUES (1, 'a@example.com') AS `new` ON DUPLICATE KEY UPDATE `email` = `new`.`email`;",
    ],
    ["orm", "both", "INSERT IGNORE INTO `tags` (`name`) VALUES ('mysql'), ('sql');"],
    ["orm", "both", "UPDATE `users` SET `name` = ?, `updated_at` = NOW() WHERE `id` = ?;"],
    ["orm", "both", "DELETE FROM `sessions` WHERE `expires_at` < NOW();"],
    ["orm", "both", "DELETE FROM `jobs` WHERE `queue` = 'default' ORDER BY `id` LIMIT 100;"],
    ["orm", "both", "UPDATE `posts` SET `views` = `views` + 1 WHERE `id` = 42 LIMIT 1;"],
    ["orm", "both", "REPLACE INTO `cache` (`key`, `value`, `expiration`) VALUES ('k', 'v', 1700000000);"],
    ["orm", "both", "INSERT INTO `settings` SET `name` = 'theme', `value` = 'dark';"],
    [
      "mysqldump",
      "both",
      "INSERT INTO `users` VALUES (1,'a@example.com','Ann','2024-01-01 00:00:00'),(2,'b@example.com','Bob',NULL);",
    ],
    ["mysqldump", "both", "INSERT INTO `logs` VALUES (1,'line one\\nline two',0x89504E47),(2,'',NULL);"],
    ["hand", "both", "INSERT INTO archive (id, total) SELECT id, total FROM orders WHERE created_at < '2020-01-01';"],
    [
      "hand",
      "both",
      "INSERT INTO archive SELECT * FROM orders WHERE status = 'closed' ON DUPLICATE KEY UPDATE total = archive.total;",
    ],
    ["hand", "sql-lite", "INSERT INTO t (a, b) VALUES (1, 2), (3, DEFAULT);"],
    ["hand", "sql-lite", "INSERT LOW_PRIORITY INTO t VALUES (1);"],
    ["hand", "both", "INSERT INTO t VALUES ROW(1, 2), ROW(3, 4);"],
    ["hand", "sql-lite", "INSERT INTO t TABLE staging;"],
    ["hand", "both", "UPDATE orders o JOIN users u ON u.id = o.user_id SET o.email = u.email WHERE o.email IS NULL;"],
    ["hand", "both", "UPDATE orders, users SET orders.email = users.email WHERE orders.user_id = users.id;"],
    ["hand", "sql-lite", "UPDATE LOW_PRIORITY IGNORE t SET a = a + 1 ORDER BY a DESC;"],
    [
      "hand",
      "both",
      "WITH stale AS (SELECT id FROM sessions WHERE last_seen < NOW() - INTERVAL 1 DAY) DELETE FROM sessions WHERE id IN (SELECT id FROM stale);",
    ],
    ["hand", "both", "DELETE o FROM orders o LEFT JOIN users u ON u.id = o.user_id WHERE u.id IS NULL;"],
    [
      "hand",
      "both",
      "DELETE orders, items FROM orders JOIN items ON items.order_id = orders.id WHERE orders.status = 'void';",
    ],
    [
      "hand",
      "sql-lite",
      "DELETE FROM orders, items USING orders JOIN items ON items.order_id = orders.id WHERE orders.status = 'void';",
    ],
    ["hand", "sql-lite", "DELETE QUICK IGNORE FROM t WHERE a > 10;"],
    ["hand", "sql-lite", "DELETE FROM t PARTITION (p0) WHERE a = 1;"],
    [
      "hand",
      "sql-lite",
      "LOAD DATA LOCAL INFILE '/tmp/users.csv' INTO TABLE users FIELDS TERMINATED BY ',' ENCLOSED BY '\"' LINES TERMINATED BY '\\n' IGNORE 1 LINES (email, name);",
    ],
    [
      "hand",
      "sql-lite",
      "LOAD DATA INFILE '/var/lib/mysql-files/t.tsv' REPLACE INTO TABLE t (a, @b) SET b = NULLIF(@b, '');",
    ],
    ["hand", "sql-lite", "LOAD XML LOCAL INFILE 'people.xml' INTO TABLE people ROWS IDENTIFIED BY '<person>';"],
    ["hand", "sql-lite", "DO SLEEP(1);"],
    ["hand", "both", "CALL refresh_stats();"],
    ["hand", "both", "CALL app.add_user('a@example.com', @id);"],
  ]),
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
    ["handwritten", "both", "CREATE TABLE t AS SELECT * FROM u;"],
    ["handwritten", "both", "CREATE TABLE t (a INT) IGNORE SELECT a FROM u;"],
    ["handwritten", "both", "CREATE INDEX i ON t (a);"],
    ["handwritten", "both", "CREATE UNIQUE INDEX i ON t (a, b DESC) USING HASH;"],
    ["handwritten", "both", "CREATE FULLTEXT INDEX ft ON t (body);"],
    ["handwritten", "both", "CREATE INDEX i ON t (a) ALGORITHM=INPLACE LOCK=NONE;"],
    ["handwritten", "sql-lite", "CREATE TABLE t (a POINT NOT NULL SRID 4326, SPATIAL INDEX (a));"],
  ]),
  ...section("session", [
    ["mysqldump", "sql-lite", "SET NAMES utf8mb4;"],
    ["mysqldump", "both", "/*!40101 SET @OLD_CHARACTER_SET_CLIENT=@@CHARACTER_SET_CLIENT */;"],
    ["mysqldump", "both", "/*!40014 SET @OLD_UNIQUE_CHECKS=@@UNIQUE_CHECKS, UNIQUE_CHECKS=0 */;"],
    ["mysqldump", "both", "/*!40103 SET TIME_ZONE='+00:00' */;"],
    ["mysqldump", "both", "/*!40101 SET SQL_MODE=@OLD_SQL_MODE */;"],
    ["mysqldump", "both", "LOCK TABLES `users` WRITE;"],
    ["mysqldump", "both", "UNLOCK TABLES;"],
    ["orm", "both", "SET autocommit = 0;"],
    ["orm", "sql-lite", "START TRANSACTION;"],
    ["orm", "sql-lite", "COMMIT;"],
    ["orm", "sql-lite", "ROLLBACK;"],
    ["orm", "sql-lite", "SET SESSION TRANSACTION ISOLATION LEVEL READ COMMITTED;"],
    ["orm", "sql-lite", "SAVEPOINT sp1;"],
    ["orm", "sql-lite", "ROLLBACK TO SAVEPOINT sp1;"],
    ["orm", "sql-lite", "RELEASE SAVEPOINT sp1;"],
    ["hand", "both", "USE shop;"],
    ["hand", "both", "SET @total = 0;"],
    ["hand", "both", "SHOW TABLES;"],
    ["hand", "both", "SHOW CREATE TABLE `users`;"],
    ["hand", "sql-lite", "SHOW FULL COLUMNS FROM users LIKE 'e%';"],
    ["hand", "both", "SHOW INDEX FROM users;"],
    ["hand", "sql-lite", "SHOW VARIABLES LIKE 'max_connections';"],
    ["hand", "both", "SHOW GRANTS FOR 'app'@'%';"],
    ["hand", "both", "DESCRIBE users;"],
    ["hand", "sql-lite", "EXPLAIN SELECT * FROM users WHERE id = 1;"],
    ["hand", "sql-lite", "EXPLAIN FORMAT=JSON UPDATE users SET name = 'x' WHERE id = 1;"],
    ["hand", "sql-lite", "PREPARE stmt FROM 'SELECT * FROM users WHERE id = ?';"],
    ["hand", "sql-lite", "EXECUTE stmt USING @id;"],
    ["hand", "sql-lite", "DEALLOCATE PREPARE stmt;"],
    ["hand", "sql-lite", "XA START 'trx1';"],
  ]),
  // ALTER TABLE, DROP, TRUNCATE, RENAME, databases and views (M7a): ORM migrations, mysqldump's DDL and hand-written.
  ...section("ddl", [
    ["orm", "both", "ALTER TABLE `users` ADD COLUMN `last_login_at` DATETIME NULL AFTER `email`;"],
    ["orm", "sql-lite", "ALTER TABLE `users` ADD `phone` VARCHAR(32) NULL FIRST;"],
    ["orm", "both", "ALTER TABLE `users` MODIFY `name` VARCHAR(255) NOT NULL;"],
    ["orm", "both", "ALTER TABLE `users` CHANGE `name` `full_name` VARCHAR(255) NOT NULL;"],
    ["orm", "both", "ALTER TABLE `users` DROP COLUMN `legacy_flag`;"],
    ["orm", "both", "ALTER TABLE `users` RENAME COLUMN `email` TO `email_address`;"],
    ["orm", "both", "ALTER TABLE `users` RENAME TO `members`;"],
    ["orm", "both", "ALTER TABLE `users` ADD INDEX `users_email_index` (`email`);"],
    ["orm", "both", "ALTER TABLE `users` ADD UNIQUE `users_email_unique` (`email`);"],
    [
      "orm",
      "both",
      "ALTER TABLE `posts` ADD CONSTRAINT `posts_user_id_foreign` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE;",
    ],
    ["orm", "both", "ALTER TABLE `posts` DROP FOREIGN KEY `posts_user_id_foreign`;"],
    ["orm", "both", "ALTER TABLE `posts` DROP INDEX `posts_user_id_index`;"],
    ["orm", "sql-lite", "ALTER TABLE `users` ALTER COLUMN `status` SET DEFAULT 'active';"],
    ["orm", "sql-lite", "ALTER TABLE `users` RENAME INDEX `users_email_index` TO `users_mail_index`;"],
    ["orm", "both", "ALTER TABLE `users` ADD COLUMN `a` INT, ADD COLUMN `b` INT, ALGORITHM=INPLACE, LOCK=NONE;"],
    ["orm", "both", "DROP TABLE IF EXISTS `users`;"],
    ["orm", "both", "TRUNCATE TABLE `sessions`;"],
    ["orm", "both", "RENAME TABLE `users` TO `users_old`, `users_new` TO `users`;"],
    ["mysqldump", "both", "/*!40000 ALTER TABLE `users` DISABLE KEYS */;"],
    ["mysqldump", "both", "/*!40000 ALTER TABLE `users` ENABLE KEYS */;"],
    [
      "mysqldump",
      "sql-lite",
      "CREATE DATABASE /*!32312 IF NOT EXISTS*/ `shop` /*!40100 DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci */ /*!80016 DEFAULT ENCRYPTION='N' */;",
    ],
    ["mysqldump", "both", "/*!50001 DROP VIEW IF EXISTS `active_users`*/;"],
    [
      "mysqldump",
      "both",
      "/*!50001 CREATE ALGORITHM=UNDEFINED */ /*!50013 DEFINER=`root`@`localhost` SQL SECURITY DEFINER */ /*!50001 VIEW `active_users` AS select `users`.`id` AS `id` from `users` where (`users`.`active` = 1) */;",
    ],
    ["hand", "both", "CREATE DATABASE shop CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;"],
    ["hand", "sql-lite", "ALTER DATABASE shop CHARACTER SET utf8mb4;"],
    ["hand", "both", "DROP DATABASE IF EXISTS shop;"],
    ["hand", "both", "CREATE VIEW active_users AS SELECT id, email FROM users WHERE active = 1;"],
    [
      "hand",
      "both",
      "CREATE OR REPLACE VIEW order_totals (order_id, total) AS SELECT order_id, SUM(qty * price) FROM order_items GROUP BY order_id;",
    ],
    ["hand", "sql-lite", "ALTER VIEW active_users AS SELECT id FROM users;"],
    ["hand", "both", "DROP VIEW IF EXISTS active_users;"],
    ["hand", "both", "DROP INDEX users_email_index ON users;"],
    [
      "hand",
      "sql-lite",
      "ALTER TABLE events PARTITION BY RANGE (YEAR(created_at)) (PARTITION p2024 VALUES LESS THAN (2025), PARTITION pmax VALUES LESS THAN MAXVALUE);",
    ],
    ["hand", "sql-lite", "ALTER TABLE events DROP PARTITION p2024;"],
    ["hand", "both", "ALTER TABLE users ENGINE = InnoDB;"],
    ["hand", "sql-lite", "ALTER TABLE users CONVERT TO CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;"],
  ]),
  ...section("ddl", [
    // M7b: triggers, as mysqldump (--triggers), ORM migrations and hand-written scripts write them.
    [
      "mysqldump",
      "both",
      "/*!50003 CREATE*/ /*!50017 DEFINER=`root`@`localhost`*/ /*!50003 TRIGGER `orders_bi` BEFORE INSERT ON `orders` FOR EACH ROW BEGIN\n  IF NEW.total < 0 THEN\n    SET NEW.total = 0;\n  END IF;\nEND */;",
    ],
    [
      "orm",
      "both",
      "CREATE TRIGGER `users_updated_at` BEFORE UPDATE ON `users` FOR EACH ROW SET NEW.updated_at = NOW();",
    ],
    ["orm", "both", "DROP TRIGGER IF EXISTS `users_updated_at`;"],
    [
      "hand",
      "sql-lite",
      "CREATE TRIGGER audit_orders AFTER INSERT ON orders FOR EACH ROW INSERT INTO audit_log (table_name, row_id, created_at) VALUES ('orders', NEW.id, NOW());",
    ],
    [
      "hand",
      "sql-lite",
      "CREATE DEFINER = CURRENT_USER TRIGGER stock_check BEFORE UPDATE ON items FOR EACH ROW FOLLOWS audit_items BEGIN DECLARE msg VARCHAR(255); IF NEW.qty < 0 THEN SET NEW.qty = 0; END IF; END;",
    ],
  ]),
  ...section("accounts", [
    // M7b: users, roles, grants and SET's account forms, as provisioning scripts, ORMs and mysqldump (--users) write them.
    ["admin", "both", "CREATE USER 'app'@'%' IDENTIFIED BY 'placeholder';"],
    [
      "admin",
      "both",
      "CREATE USER IF NOT EXISTS 'app'@'localhost' IDENTIFIED WITH caching_sha2_password BY 'placeholder' REQUIRE SSL PASSWORD EXPIRE INTERVAL 90 DAY;",
    ],
    ["admin", "both", "GRANT SELECT, INSERT, UPDATE, DELETE ON `shop`.* TO 'app'@'%';"],
    ["admin", "sql-lite", "GRANT ALL PRIVILEGES ON *.* TO 'admin'@'localhost' WITH GRANT OPTION;"],
    ["admin", "sql-lite", "REVOKE INSERT, UPDATE ON shop.orders FROM 'app'@'%';"],
    ["admin", "sql-lite", "DROP USER IF EXISTS 'app'@'%';"],
    ["admin", "sql-lite", "ALTER USER 'app'@'%' IDENTIFIED BY 'placeholder';"],
    ["admin", "sql-lite", "RENAME USER 'app'@'%' TO 'service'@'%';"],
    ["roles", "sql-lite", "CREATE ROLE 'app_read', 'app_write';"],
    ["roles", "both", "GRANT SELECT ON shop.* TO 'app_read';"],
    ["roles", "both", "GRANT 'app_read', 'app_write' TO 'app'@'%';"],
    ["roles", "sql-lite", "SET DEFAULT ROLE ALL TO 'app'@'%';"],
    ["roles", "sql-lite", "SET ROLE 'app_read';"],
    ["roles", "sql-lite", "DROP ROLE 'app_read', 'app_write';"],
    ["admin", "sql-lite", "SET PASSWORD FOR 'app'@'%' = 'placeholder';"],
    ["mysqldump", "sql-lite", "GRANT USAGE ON *.* TO `replica`@`%`;"],
    ["mysqldump", "sql-lite", "GRANT REPLICATION SLAVE, REPLICATION CLIENT ON *.* TO `replica`@`%`;"],
  ]),
];
