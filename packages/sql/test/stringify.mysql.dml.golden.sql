-- UPDATE t SET b = b + 1 WHERE a = 1
UPDATE `t` SET `b` = `b` + 1 WHERE `a` = 1;

-- INSERT INTO t VALUES (10, 1, 'x')
INSERT INTO `t` VALUES (10, 1, 'x');

-- INSERT t VALUES (10, 1, 'x')
INSERT `t` VALUES (10, 1, 'x');

-- INSERT INTO t VALUE (10, 1, 'x')
INSERT INTO `t` VALUE (10, 1, 'x');

-- INSERT INTO t VALUES (10, 1, 'x'), (11, 2, 'y')
INSERT INTO `t` VALUES (10, 1, 'x'), (11, 2, 'y');

-- INSERT INTO t (a, b) VALUE (10, 1), (11, 2)
INSERT INTO `t` (`a`, `b`) VALUE (10, 1), (11, 2);

-- INSERT INTO t (a, b) VALUES (10, 1)
INSERT INTO `t` (`a`, `b`) VALUES (10, 1);

-- INSERT INTO t (t.a, oracle_query.t.b) VALUES (10, 1)
INSERT INTO `t` (`t`.`a`, `oracle_query`.`t`.`b`) VALUES (10, 1);

-- INSERT INTO t () VALUES ()
INSERT INTO `t` () VALUES ();

-- INSERT INTO t VALUES ()
INSERT INTO `t` VALUES ();

-- INSERT INTO t () VALUE ()
INSERT INTO `t` () VALUE ();

-- INSERT INTO t (a) VALUES (10), ()
INSERT INTO `t` (`a`) VALUES (10), ();

-- INSERT INTO t VALUES (10, DEFAULT, DEFAULT)
INSERT INTO `t` VALUES (10, DEFAULT, DEFAULT);

-- INSERT INTO t VALUES (10, DEFAULT(b), 'x')
INSERT INTO `t` VALUES (10, DEFAULT(`b`), 'x');

-- INSERT INTO t VALUES (5 + 5, 1 = 2, CONCAT('a', 'b'))
INSERT INTO `t` VALUES (5 + 5, 1 = 2, CONCAT('a', 'b'));

-- INSERT INTO t VALUES ((SELECT MAX(a) + 10 FROM u), 1, 'x')
INSERT INTO `t` VALUES ((SELECT MAX(`a`) + 10 FROM `u`), 1, 'x');

-- INSERT INTO t VALUES (ROW(1, 2))
INSERT INTO `t` VALUES (ROW(1, 2));

-- INSERT INTO t VALUES (@v := 10, 1, 'x')
INSERT INTO `t` VALUES (@v := 10, 1, 'x');

-- INSERT INTO t VALUES (10)
INSERT INTO `t` VALUES (10);

-- INSERT INTO t (a, a) VALUES (10, 11)
INSERT INTO `t` (`a`, `a`) VALUES (10, 11);

-- INSERT INTO t (a) VALUES (10, 1)
INSERT INTO `t` (`a`) VALUES (10, 1);

-- INSERT INTO oracle_query.t VALUES (10, 1, 'x')
INSERT INTO `oracle_query`.`t` VALUES (10, 1, 'x');

-- INSERT INTO t VALUES (10, 1, 'x');
INSERT INTO `t` VALUES (10, 1, 'x');

-- INSERT LOW_PRIORITY INTO t VALUES (10, 1, 'x')
INSERT LOW_PRIORITY INTO `t` VALUES (10, 1, 'x');

-- INSERT DELAYED INTO t VALUES (10, 1, 'x')
INSERT DELAYED INTO `t` VALUES (10, 1, 'x');

-- INSERT HIGH_PRIORITY INTO t VALUES (10, 1, 'x')
INSERT HIGH_PRIORITY INTO `t` VALUES (10, 1, 'x');

-- INSERT IGNORE INTO t VALUES (1, 1, 'x')
INSERT IGNORE INTO `t` VALUES (1, 1, 'x');

-- INSERT HIGH_PRIORITY IGNORE INTO t VALUES (10, 1, 'x')
INSERT HIGH_PRIORITY IGNORE INTO `t` VALUES (10, 1, 'x');

-- INSERT LOW_PRIORITY IGNORE t VALUES (10, 1, 'x')
INSERT LOW_PRIORITY IGNORE `t` VALUES (10, 1, 'x');

-- INSERT INTO t PARTITION (p0) VALUES (10, 1, 'x')
INSERT INTO `t` PARTITION (`p0`) VALUES (10, 1, 'x');

-- INSERT INTO t PARTITION (p0, p1) (a) VALUES (10)
INSERT INTO `t` PARTITION (`p0`, `p1`) (`a`) VALUES (10);

-- INSERT INTO t PARTITION(p0) VALUES (10, 1, 'x')
INSERT INTO `t` PARTITION (`p0`) VALUES (10, 1, 'x');

-- INSERT INTO t PARTITION (p0) SET a = 10
INSERT INTO `t` PARTITION (`p0`) SET `a` = 10;

-- INSERT INTO t PARTITION (p0) SELECT 10, 1, 'x'
INSERT INTO `t` PARTITION (`p0`) SELECT 10, 1, 'x';

-- INSERT INTO t SET a = 10, b = 1
INSERT INTO `t` SET `a` = 10, `b` = 1;

-- INSERT INTO t SET a = 10, b = DEFAULT
INSERT INTO `t` SET `a` = 10, `b` = DEFAULT;

-- INSERT INTO t SET a = 10, t.b = 1
INSERT INTO `t` SET `a` = 10, `t`.`b` = 1;

-- INSERT INTO t SET a = 10, oracle_query.t.b = 1
INSERT INTO `t` SET `a` = 10, `oracle_query`.`t`.`b` = 1;

-- INSERT INTO t SET a := 10
INSERT INTO `t` SET `a` := 10;

-- INSERT INTO t SET a = 10, b = 1 = 2
INSERT INTO `t` SET `a` = 10, `b` = 1 = 2;

-- INSERT INTO t SET a = 10, b = 1 OR 0
INSERT INTO `t` SET `a` = 10, `b` = 1 OR 0;

-- INSERT INTO t SET a = (SELECT MAX(a) + 10 FROM u)
INSERT INTO `t` SET `a` = (SELECT MAX(`a`) + 10 FROM `u`);

-- INSERT INTO t SET a = @v := 10
INSERT INTO `t` SET `a` = @v := 10;

-- INSERT INTO t SET a = 1 ON DUPLICATE KEY UPDATE b = 2
INSERT INTO `t` SET `a` = 1 ON DUPLICATE KEY UPDATE `b` = 2;

-- INSERT INTO t SET a = ?
INSERT INTO `t` SET `a` = ?;

-- INSERT INTO t SELECT a + 10, b, c FROM u
INSERT INTO `t` SELECT `a` + 10, `b`, `c` FROM `u`;

-- INSERT INTO t (a, b) SELECT a + 10, b FROM u
INSERT INTO `t` (`a`, `b`) SELECT `a` + 10, `b` FROM `u`;

-- INSERT INTO t (SELECT a + 10, b, c FROM u)
INSERT INTO `t` (SELECT `a` + 10, `b`, `c` FROM `u`);

-- INSERT INTO t ((SELECT a + 10, b, c FROM u))
INSERT INTO `t` ((SELECT `a` + 10, `b`, `c` FROM `u`));

-- INSERT INTO t (a, b) (SELECT a + 10, b FROM u)
INSERT INTO `t` (`a`, `b`) (SELECT `a` + 10, `b` FROM `u`);

-- INSERT INTO t () SELECT 10, 1, 'x'
INSERT INTO `t` () SELECT 10, 1, 'x';

-- INSERT INTO t TABLE u
INSERT INTO `t` TABLE `u`;

-- INSERT INTO t (a, b, c) TABLE u
INSERT INTO `t` (`a`, `b`, `c`) TABLE `u`;

-- INSERT INTO t WITH c AS (SELECT 10, 1, 'x') SELECT * FROM c
INSERT INTO `t` WITH `c` AS (SELECT 10, 1, 'x') SELECT * FROM `c`;

-- INSERT INTO t (a) WITH c AS (SELECT 10) SELECT * FROM c
INSERT INTO `t` (`a`) WITH `c` AS (SELECT 10) SELECT * FROM `c`;

-- INSERT INTO t VALUES ROW(10, 1, 'x')
INSERT INTO `t` VALUES ROW(10, 1, 'x');

-- INSERT INTO t (a, b) VALUES ROW(10, 1), ROW(11, 2)
INSERT INTO `t` (`a`, `b`) VALUES ROW(10, 1), ROW(11, 2);

-- INSERT INTO t VALUES ROW(10, 1, 'x') ORDER BY 1
INSERT INTO `t` VALUES ROW(10, 1, 'x') ORDER BY 1;

-- INSERT INTO t VALUES ROW(10, 1, 'x') UNION SELECT 11, 2, 'y'
INSERT INTO `t` VALUES ROW(10, 1, 'x') UNION SELECT 11, 2, 'y';

-- INSERT INTO t VALUES ROW()
INSERT INTO `t` VALUES ROW();

-- INSERT INTO t (b) VALUES ROW(DEFAULT)
INSERT INTO `t` (`b`) VALUES ROW(DEFAULT);

-- INSERT INTO t SELECT 10, 1, 'x' UNION SELECT 11, 2, 'y'
INSERT INTO `t` SELECT 10, 1, 'x' UNION SELECT 11, 2, 'y';

-- INSERT INTO t (SELECT 10, 1, 'x') UNION SELECT 11, 2, 'y'
INSERT INTO `t` (SELECT 10, 1, 'x') UNION SELECT 11, 2, 'y';

-- INSERT INTO t (a) (SELECT 10) UNION SELECT 11
INSERT INTO `t` (`a`) (SELECT 10) UNION SELECT 11;

-- INSERT INTO t (SELECT 10, 1, 'x') ORDER BY 1
INSERT INTO `t` (SELECT 10, 1, 'x') ORDER BY 1;

-- INSERT INTO t SELECT a + 10, b, c FROM u ORDER BY a LIMIT 2
INSERT INTO `t` SELECT `a` + 10, `b`, `c` FROM `u` ORDER BY `a` LIMIT 2;

-- INSERT INTO t SELECT a + 10, b, c FROM u FOR UPDATE
INSERT INTO `t` SELECT `a` + 10, `b`, `c` FROM `u` FOR UPDATE;

-- INSERT INTO t SELECT a + 10, b, c FROM u LOCK IN SHARE MODE
INSERT INTO `t` SELECT `a` + 10, `b`, `c` FROM `u` LOCK IN SHARE MODE;

-- INSERT INTO t SELECT 10 INTO @x
INSERT INTO `t` SELECT 10 INTO @x;

-- INSERT INTO t SELECT 10 n, 1, 'x'
INSERT INTO `t` SELECT 10 `n`, 1, 'x';

-- INSERT INTO t VALUES (1, 10, 'x') ON DUPLICATE KEY UPDATE b = 99
INSERT INTO `t` VALUES (1, 10, 'x') ON DUPLICATE KEY UPDATE `b` = 99;

-- INSERT INTO t VALUES (1, 10, 'x') ON DUPLICATE KEY UPDATE b = 99, c = 'z'
INSERT INTO `t` VALUES (1, 10, 'x') ON DUPLICATE KEY UPDATE `b` = 99, `c` = 'z';

-- INSERT INTO t VALUES (1, 10, 'q') ON DUPLICATE KEY UPDATE c = VALUES(c)
INSERT INTO `t` VALUES (1, 10, 'q') ON DUPLICATE KEY UPDATE `c` = VALUES(`c`);

-- INSERT INTO t VALUES (1, 10, 'q') ON DUPLICATE KEY UPDATE b = VALUES(b) + 1
INSERT INTO `t`
VALUES (1, 10, 'q')
ON DUPLICATE KEY UPDATE `b` = VALUES(`b`) + 1;

-- INSERT INTO t VALUES (1, 10, 'x') ON DUPLICATE KEY UPDATE t.b = 99
INSERT INTO `t` VALUES (1, 10, 'x') ON DUPLICATE KEY UPDATE `t`.`b` = 99;

-- INSERT INTO t VALUES (1, 10, 'x') ON DUPLICATE KEY UPDATE oracle_query.t.b = 99
INSERT INTO `t`
VALUES (1, 10, 'x')
ON DUPLICATE KEY UPDATE `oracle_query`.`t`.`b` = 99;

-- INSERT INTO t VALUES (1, 10, 'x') ON DUPLICATE KEY UPDATE b = DEFAULT
INSERT INTO `t` VALUES (1, 10, 'x') ON DUPLICATE KEY UPDATE `b` = DEFAULT;

-- INSERT INTO t VALUES (1, 10, 'x') ON DUPLICATE KEY UPDATE b := 99
INSERT INTO `t` VALUES (1, 10, 'x') ON DUPLICATE KEY UPDATE `b` := 99;

-- INSERT INTO t VALUES (1, 10, 'x') ON DUPLICATE KEY UPDATE b = (SELECT MAX(b) FROM u)
INSERT INTO `t`
VALUES (1, 10, 'x')
ON DUPLICATE KEY UPDATE `b` = (SELECT MAX(`b`) FROM `u`);

-- INSERT INTO t SELECT a, b, c FROM u ON DUPLICATE KEY UPDATE b = 99
INSERT INTO `t` SELECT `a`, `b`, `c` FROM `u` ON DUPLICATE KEY UPDATE `b` = 99;

-- INSERT INTO t SELECT a, b, c FROM u ORDER BY a ON DUPLICATE KEY UPDATE b = u.b
INSERT INTO `t`
SELECT `a`, `b`, `c` FROM `u` ORDER BY `a`
ON DUPLICATE KEY UPDATE `b` = `u`.`b`;

-- INSERT INTO t (SELECT a, b, c FROM u) ON DUPLICATE KEY UPDATE b = 99
INSERT INTO `t`
(SELECT `a`, `b`, `c` FROM `u`)
ON DUPLICATE KEY UPDATE `b` = 99;

-- INSERT INTO t TABLE u ON DUPLICATE KEY UPDATE b = 99
INSERT INTO `t` TABLE `u` ON DUPLICATE KEY UPDATE `b` = 99;

-- INSERT INTO t SELECT * FROM u n ON DUPLICATE KEY UPDATE b = 99
INSERT INTO `t` SELECT * FROM `u` `n` ON DUPLICATE KEY UPDATE `b` = 99;

-- INSERT INTO t SELECT t.* FROM t JOIN u ON t.a = u.a ON DUPLICATE KEY UPDATE b = 1
INSERT INTO `t`
SELECT `t`.* FROM `t` JOIN `u` ON `t`.`a` = `u`.`a`
ON DUPLICATE KEY UPDATE `b` = 1;

-- INSERT INTO t SELECT t.* FROM t, u ON DUPLICATE KEY UPDATE b = 1
INSERT INTO `t` SELECT `t`.* FROM `t`, `u` ON DUPLICATE KEY UPDATE `b` = 1;

-- INSERT INTO t VALUES (1, 10, 'x') /* c */ ON DUPLICATE KEY UPDATE b = 99
INSERT INTO `t` VALUES (1, 10, 'x') ON DUPLICATE KEY UPDATE `b` = 99;

-- INSERT INTO t VALUES (1, 10, 'x') ON DUPLICATE KEY UPDATE b = ?
INSERT INTO `t` VALUES (1, 10, 'x') ON DUPLICATE KEY UPDATE `b` = ?;

-- INSERT INTO t VALUES (1, 10, 'q') AS n ON DUPLICATE KEY UPDATE c = n.c
INSERT INTO `t`
VALUES (1, 10, 'q')
AS `n`
ON DUPLICATE KEY UPDATE `c` = `n`.`c`;

-- INSERT INTO t VALUES (1, 10, 'q') AS n (x, y, z) ON DUPLICATE KEY UPDATE c = z
INSERT INTO `t`
VALUES (1, 10, 'q')
AS `n` (`x`, `y`, `z`)
ON DUPLICATE KEY UPDATE `c` = `z`;

-- INSERT INTO t VALUES (1, 10, 'q') AS n(x, y, z) ON DUPLICATE KEY UPDATE c = z
INSERT INTO `t`
VALUES (1, 10, 'q')
AS `n` (`x`, `y`, `z`)
ON DUPLICATE KEY UPDATE `c` = `z`;

-- INSERT INTO t VALUES (10, 1, 'x') AS n
INSERT INTO `t` VALUES (10, 1, 'x') AS `n`;

-- INSERT INTO t VALUES (10, 1, 'x') AS n (x, y)
INSERT INTO `t` VALUES (10, 1, 'x') AS `n` (`x`, `y`);

-- INSERT INTO t SET a = 1, b = 10 AS n ON DUPLICATE KEY UPDATE b = n.b + 1
INSERT INTO `t`
SET `a` = 1, `b` = 10
AS `n`
ON DUPLICATE KEY UPDATE `b` = `n`.`b` + 1;

-- INSERT INTO t SET a = 1 AS n (x) ON DUPLICATE KEY UPDATE b = 2
INSERT INTO `t` SET `a` = 1 AS `n` (`x`) ON DUPLICATE KEY UPDATE `b` = 2;

-- INSERT INTO t VALUE (1, 10, 'q') AS n ON DUPLICATE KEY UPDATE c = n.c
INSERT INTO `t` VALUE (1, 10, 'q') AS `n` ON DUPLICATE KEY UPDATE `c` = `n`.`c`;

-- INSERT INTO t VALUES (1, 10, 'q') AS n (x, y, z) ON DUPLICATE KEY UPDATE b = n.y, c = VALUES(c)
INSERT INTO `t`
VALUES (1, 10, 'q')
AS `n` (`x`, `y`, `z`)
ON DUPLICATE KEY UPDATE `b` = `n`.`y`, `c` = VALUES(`c`);

-- INSERT INTO t VALUES (10, 1, 'x') AS `select`
INSERT INTO `t` VALUES (10, 1, 'x') AS `select`;

-- INSERT INTO t VALUES (10, 1, 'x') AS n (`select`, b, c)
INSERT INTO `t` VALUES (10, 1, 'x') AS `n` (`select`, `b`, `c`);

-- INSERT INTO t VALUES (10, 1, 'x') AS qualify
INSERT INTO `t` VALUES (10, 1, 'x') AS `qualify`;

-- INSERT INTO t VALUES (10, 1, 'x') AS full
INSERT INTO `t` VALUES (10, 1, 'x') AS `full`;

-- INSERT INTO t VALUES (10, 1, 'x') AS rollup
INSERT INTO `t` VALUES (10, 1, 'x') AS `rollup`;

-- INSERT INTO t VALUES (10, 1, 'x') AS duplicate
INSERT INTO `t` VALUES (10, 1, 'x') AS `duplicate`;

-- INSERT INTO t VALUES (10, 1, 'x') AS status
INSERT INTO `t` VALUES (10, 1, 'x') AS `status`;

-- INSERT INTO t VALUES (10, 1, 'x') AS n (status, 1x, c)
INSERT INTO `t` VALUES (10, 1, 'x') AS `n` (`status`, `1x`, `c`);

-- INSERT INTO t VALUES (10, 1, 'x') AS 1n
INSERT INTO `t` VALUES (10, 1, 'x') AS `1n`;

-- REPLACE INTO t VALUES (1, 77, 'r')
REPLACE INTO `t` VALUES (1, 77, 'r');

-- REPLACE t VALUES (1, 77, 'r')
REPLACE `t` VALUES (1, 77, 'r');

-- REPLACE INTO t VALUE (1, 77, 'r')
REPLACE INTO `t` VALUE (1, 77, 'r');

-- REPLACE LOW_PRIORITY INTO t VALUES (1, 77, 'r')
REPLACE LOW_PRIORITY INTO `t` VALUES (1, 77, 'r');

-- REPLACE DELAYED INTO t VALUES (1, 77, 'r')
REPLACE DELAYED INTO `t` VALUES (1, 77, 'r');

-- REPLACE INTO t SET a = 1, b = 77
REPLACE INTO `t` SET `a` = 1, `b` = 77;

-- REPLACE INTO t SELECT a, b + 1, c FROM u ORDER BY 1, 2, 3
REPLACE INTO `t` SELECT `a`, `b` + 1, `c` FROM `u` ORDER BY 1, 2, 3;

-- REPLACE INTO t (SELECT a, b, c FROM u ORDER BY 1, 2, 3)
REPLACE INTO `t` (SELECT `a`, `b`, `c` FROM `u` ORDER BY 1, 2, 3);

-- REPLACE INTO t TABLE u
REPLACE INTO `t` TABLE `u`;

-- REPLACE INTO t PARTITION (p0) (a) VALUES (10)
REPLACE INTO `t` PARTITION (`p0`) (`a`) VALUES (10);

-- REPLACE INTO t (a, b) VALUES (1, 77)
REPLACE INTO `t` (`a`, `b`) VALUES (1, 77);

-- UPDATE t SET b = 1
UPDATE `t` SET `b` = 1;

-- UPDATE t SET b = 1, c = DEFAULT WHERE a > 1 ORDER BY a DESC LIMIT 2
UPDATE `t` SET `b` = 1, `c` = DEFAULT WHERE `a` > 1 ORDER BY `a` DESC LIMIT 2;

-- UPDATE LOW_PRIORITY IGNORE t SET b = 1
UPDATE LOW_PRIORITY IGNORE `t` SET `b` = 1;

-- UPDATE IGNORE t SET a = 1 WHERE a = 2
UPDATE IGNORE `t` SET `a` = 1 WHERE `a` = 2;

-- UPDATE t AS x SET x.b = 1
UPDATE `t` AS `x` SET `x`.`b` = 1;

-- UPDATE t x SET x.b = 1
UPDATE `t` `x` SET `x`.`b` = 1;

-- UPDATE t SET t.b = 1
UPDATE `t` SET `t`.`b` = 1;

-- UPDATE t SET oracle_query.t.b = 1
UPDATE `t` SET `oracle_query`.`t`.`b` = 1;

-- UPDATE t SET b := 1
UPDATE `t` SET `b` := 1;

-- UPDATE t SET b = a = 1
UPDATE `t` SET `b` = `a` = 1;

-- UPDATE t SET b = (SELECT MAX(b) FROM u)
UPDATE `t` SET `b` = (SELECT MAX(`b`) FROM `u`);

-- UPDATE t SET b = 1 WHERE a IN (SELECT a FROM u)
UPDATE `t` SET `b` = 1 WHERE `a` IN (SELECT `a` FROM `u`);

-- UPDATE t SET b = 1 LIMIT ?
UPDATE `t` SET `b` = 1 LIMIT ?;

-- UPDATE t SET b = 1 LIMIT a
UPDATE `t` SET `b` = 1 LIMIT `a`;

-- UPDATE t SET b = 1 ORDER BY a LIMIT 18446744073709551615
UPDATE `t` SET `b` = 1 ORDER BY `a` LIMIT 18446744073709551615;

-- UPDATE t PARTITION (p0) SET b = 1
UPDATE `t` PARTITION (`p0`) SET `b` = 1;

-- UPDATE t PARTITION (p0) AS x SET b = 1
UPDATE `t` PARTITION (`p0`) AS `x` SET `b` = 1;

-- UPDATE t USE INDEX (PRIMARY) SET b = 1
UPDATE `t` USE INDEX (PRIMARY) SET `b` = 1;

-- UPDATE t x FORCE INDEX (PRIMARY) SET b = 1
UPDATE `t` `x` FORCE INDEX (PRIMARY) SET `b` = 1;

-- UPDATE t, u SET t.b = 1 WHERE t.a = u.a
UPDATE `t`, `u` SET `t`.`b` = 1 WHERE `t`.`a` = `u`.`a`;

-- UPDATE t JOIN u ON t.a = u.a SET t.b = u.b
UPDATE `t` JOIN `u` ON `t`.`a` = `u`.`a` SET `t`.`b` = `u`.`b`;

-- UPDATE t, u SET t.b = 1 WHERE t.a = u.a ORDER BY t.a
UPDATE `t`, `u` SET `t`.`b` = 1 WHERE `t`.`a` = `u`.`a` ORDER BY `t`.`a`;

-- UPDATE t JOIN u ON t.a = u.a SET t.b = 1 LIMIT 1
UPDATE `t` JOIN `u` ON `t`.`a` = `u`.`a` SET `t`.`b` = 1 LIMIT 1;

-- UPDATE t LEFT JOIN u USING (a) SET t.b = 1
UPDATE `t` LEFT JOIN `u` USING (`a`) SET `t`.`b` = 1;

-- UPDATE t NATURAL JOIN u SET t.c = 'n'
UPDATE `t` NATURAL JOIN `u` SET `t`.`c` = 'n';

-- UPDATE t STRAIGHT_JOIN u ON t.a = u.a SET t.b = 2
UPDATE `t` STRAIGHT_JOIN `u` ON `t`.`a` = `u`.`a` SET `t`.`b` = 2;

-- UPDATE {OJ t LEFT JOIN u ON t.a = u.a} SET t.b = 3
UPDATE { OJ `t` LEFT JOIN `u` ON `t`.`a` = `u`.`a` } SET `t`.`b` = 3;

-- UPDATE (SELECT 1 AS k) d, t SET t.b = d.k WHERE t.a = 1
UPDATE (SELECT 1 AS `k`) `d`, `t` SET `t`.`b` = `d`.`k` WHERE `t`.`a` = 1;

-- UPDATE t, LATERAL (SELECT t.a AS k) d SET t.b = d.k
UPDATE `t`, LATERAL (SELECT `t`.`a` AS `k`) `d` SET `t`.`b` = `d`.`k`;

-- UPDATE (t, u) SET t.b = 1 WHERE t.a = u.a
UPDATE (`t`, `u`) SET `t`.`b` = 1 WHERE `t`.`a` = `u`.`a`;

-- UPDATE JSON_TABLE('[1]', '$[*]' COLUMNS (x INT PATH '$')) j, t SET t.b = j.x WHERE t.a = j.x
UPDATE JSON_TABLE('[1]', '$[*]' COLUMNS (`x` INT PATH '$')) `j`, `t`
SET `t`.`b` = `j`.`x`
WHERE `t`.`a` = `j`.`x`;

-- UPDATE t TABLESAMPLE SYSTEM (10) SET b = 1
UPDATE `t` TABLESAMPLE SYSTEM (10) SET `b` = 1;

-- UPDATE t SET b = ? WHERE a = 1
UPDATE `t` SET `b` = ? WHERE `a` = 1;

-- WITH c AS (SELECT 1 AS k) UPDATE t SET b = (SELECT k FROM c)
WITH `c` AS (SELECT 1 AS `k`) UPDATE `t` SET `b` = (SELECT `k` FROM `c`);

-- WITH RECURSIVE c AS (SELECT 1 AS k) UPDATE t, c SET t.b = c.k WHERE t.a = c.k
WITH RECURSIVE `c` AS (SELECT 1 AS `k`)
UPDATE `t`, `c`
SET `t`.`b` = `c`.`k`
WHERE `t`.`a` = `c`.`k`;

-- DELETE FROM t
DELETE FROM `t`;

-- DELETE FROM t WHERE a > 1 ORDER BY a LIMIT 1
DELETE FROM `t` WHERE `a` > 1 ORDER BY `a` LIMIT 1;

-- DELETE LOW_PRIORITY QUICK IGNORE FROM t WHERE a = 1
DELETE LOW_PRIORITY QUICK IGNORE FROM `t` WHERE `a` = 1;

-- DELETE IGNORE QUICK LOW_PRIORITY FROM t WHERE a = 1
DELETE IGNORE QUICK LOW_PRIORITY FROM `t` WHERE `a` = 1;

-- DELETE QUICK FROM t WHERE a = 1
DELETE QUICK FROM `t` WHERE `a` = 1;

-- DELETE QUICK QUICK FROM t WHERE a = 1
DELETE QUICK QUICK FROM `t` WHERE `a` = 1;

-- DELETE FROM t AS x WHERE x.a = 1
DELETE FROM `t` AS `x` WHERE `x`.`a` = 1;

-- DELETE FROM t x WHERE x.a = 1
DELETE FROM `t` `x` WHERE `x`.`a` = 1;

-- DELETE FROM t PARTITION (p0)
DELETE FROM `t` PARTITION (`p0`);

-- DELETE FROM t AS x PARTITION (p0)
DELETE FROM `t` AS `x` PARTITION (`p0`);

-- DELETE FROM t LIMIT a
DELETE FROM `t` LIMIT `a`;

-- DELETE FROM t ORDER BY a LIMIT ?
DELETE FROM `t` ORDER BY `a` LIMIT ?;

-- DELETE FROM t WHERE a = ?
DELETE FROM `t` WHERE `a` = ?;

-- DELETE FROM t ORDER BY b ASC, a DESC LIMIT 1
DELETE FROM `t` ORDER BY `b` ASC, `a` DESC LIMIT 1;

-- DELETE FROM oracle_query.t WHERE a = 1
DELETE FROM `oracle_query`.`t` WHERE `a` = 1;

-- DELETE t FROM t JOIN u ON t.a = u.a
DELETE `t` FROM `t` JOIN `u` ON `t`.`a` = `u`.`a`;

-- DELETE t, u FROM t JOIN u ON t.a = u.a
DELETE `t`, `u` FROM `t` JOIN `u` ON `t`.`a` = `u`.`a`;

-- DELETE t.* FROM t WHERE a = 1
DELETE `t`.* FROM `t` WHERE `a` = 1;

-- DELETE oracle_query.t.* FROM t WHERE a = 1
DELETE `oracle_query`.`t`.* FROM `t` WHERE `a` = 1;

-- DELETE t.*, u FROM t, u WHERE t.a = u.a
DELETE `t`.*, `u` FROM `t`, `u` WHERE `t`.`a` = `u`.`a`;

-- DELETE FROM a.b.* USING t
DELETE FROM `a`.`b`.* USING `t`;

-- DELETE FROM t USING t JOIN u ON t.a = u.a
DELETE FROM `t` USING `t` JOIN `u` ON `t`.`a` = `u`.`a`;

-- DELETE FROM t, u USING t JOIN u ON t.a = u.a
DELETE FROM `t`, `u` USING `t` JOIN `u` ON `t`.`a` = `u`.`a`;

-- DELETE FROM t.* USING t WHERE a = 1
DELETE FROM `t`.* USING `t` WHERE `a` = 1;

-- DELETE x FROM t AS x WHERE x.a = 1
DELETE `x` FROM `t` AS `x` WHERE `x`.`a` = 1;

-- DELETE x.* FROM t AS x WHERE x.a = 1
DELETE `x`.* FROM `t` AS `x` WHERE `x`.`a` = 1;

-- DELETE FROM x USING t AS x WHERE x.a = 1
DELETE FROM `x` USING `t` AS `x` WHERE `x`.`a` = 1;

-- DELETE t FROM t AS x
DELETE `t` FROM `t` AS `x`;

-- DELETE t FROM (SELECT 1 AS k) d, t WHERE t.a = d.k
DELETE `t` FROM (SELECT 1 AS `k`) `d`, `t` WHERE `t`.`a` = `d`.`k`;

-- WITH c AS (SELECT 1 AS k) DELETE FROM t WHERE a IN (SELECT k FROM c)
WITH `c` AS (SELECT 1 AS `k`)
DELETE FROM `t`
WHERE `a` IN (SELECT `k` FROM `c`);

-- WITH c AS (SELECT 1 AS k) DELETE t FROM t, c WHERE t.a = c.k
WITH `c` AS (SELECT 1 AS `k`) DELETE `t` FROM `t`, `c` WHERE `t`.`a` = `c`.`k`;

-- LOAD DATA INFILE 'f' INTO TABLE t
LOAD DATA INFILE 'f' INTO TABLE `t`;

-- LOAD DATA LOCAL INFILE 'f' INTO TABLE t
LOAD DATA LOCAL INFILE 'f' INTO TABLE `t`;

-- LOAD DATA LOW_PRIORITY LOCAL INFILE 'f' INTO TABLE t
LOAD DATA LOW_PRIORITY LOCAL INFILE 'f' INTO TABLE `t`;

-- LOAD DATA CONCURRENT INFILE 'f' INTO TABLE t
LOAD DATA CONCURRENT INFILE 'f' INTO TABLE `t`;

-- LOAD DATA INFILE 'f' REPLACE INTO TABLE t
LOAD DATA INFILE 'f' REPLACE INTO TABLE `t`;

-- LOAD DATA INFILE 'f' IGNORE INTO TABLE t
LOAD DATA INFILE 'f' IGNORE INTO TABLE `t`;

-- LOAD DATA INFILE "f" INTO TABLE t
LOAD DATA INFILE 'f' INTO TABLE `t`;

-- LOAD DATA INFILE '' INTO TABLE t
LOAD DATA INFILE '' INTO TABLE `t`;

-- LOAD DATA INFILE 'f' INTO TABLE t;
LOAD DATA INFILE 'f' INTO TABLE `t`;

-- LOAD DATA INFILE 'f' INTO TABLE oracle_query.t
LOAD DATA INFILE 'f' INTO TABLE `oracle_query`.`t`;

-- LOAD DATA INFILE 'f' INTO TABLE t PARTITION (p0)
LOAD DATA INFILE 'f' INTO TABLE `t` PARTITION (`p0`);

-- LOAD DATA INFILE 'f' INTO TABLE t PARTITION (p0) CHARACTER SET latin1
LOAD DATA INFILE 'f' INTO TABLE `t` PARTITION (`p0`) CHARACTER SET latin1;

-- LOAD DATA INFILE 'f' INTO TABLE t CHARACTER SET utf8mb4
LOAD DATA INFILE 'f' INTO TABLE `t` CHARACTER SET utf8mb4;

-- LOAD DATA INFILE 'f' INTO TABLE t CHARSET utf8mb4
LOAD DATA INFILE 'f' INTO TABLE `t` CHARACTER SET utf8mb4;

-- LOAD DATA INFILE 'f' INTO TABLE t CHARACTER SET 'utf8mb4'
LOAD DATA INFILE 'f' INTO TABLE `t` CHARACTER SET utf8mb4;

-- LOAD DATA INFILE 'f' INTO TABLE t CHARACTER SET binary
LOAD DATA INFILE 'f' INTO TABLE `t` CHARACTER SET binary;

-- LOAD DATA INFILE 'f' INTO TABLE t CHARACTER SET nosuch
LOAD DATA INFILE 'f' INTO TABLE `t` CHARACTER SET nosuch;

-- LOAD DATA INFILE 'f' INTO TABLE t CHARACTER SET latin1 FIELDS TERMINATED BY ','
LOAD DATA INFILE 'f'
  INTO TABLE `t`
  CHARACTER SET latin1
  FIELDS TERMINATED BY ',';

-- LOAD DATA INFILE 'f' INTO TABLE t FIELDS TERMINATED BY ',' ENCLOSED BY '"' ESCAPED BY '\\'
LOAD DATA INFILE 'f'
  INTO TABLE `t`
  FIELDS TERMINATED BY ',' ENCLOSED BY '"' ESCAPED BY '\\';

-- LOAD DATA INFILE 'f' INTO TABLE t COLUMNS TERMINATED BY ','
LOAD DATA INFILE 'f' INTO TABLE `t` COLUMNS TERMINATED BY ',';

-- LOAD DATA INFILE 'f' INTO TABLE t FIELDS OPTIONALLY ENCLOSED BY '"' TERMINATED BY ','
LOAD DATA INFILE 'f'
  INTO TABLE `t`
  FIELDS OPTIONALLY ENCLOSED BY '"' TERMINATED BY ',';

-- LOAD DATA INFILE 'f' INTO TABLE t FIELDS ENCLOSED BY '"' OPTIONALLY ENCLOSED BY "'"
LOAD DATA INFILE 'f'
  INTO TABLE `t`
  FIELDS ENCLOSED BY '"' OPTIONALLY ENCLOSED BY '''';

-- LOAD DATA INFILE 'f' INTO TABLE t FIELDS TERMINATED BY ',' TERMINATED BY ';'
LOAD DATA INFILE 'f' INTO TABLE `t` FIELDS TERMINATED BY ',' TERMINATED BY ';';

-- LOAD DATA INFILE 'f' INTO TABLE t FIELDS TERMINATED BY 0x2c
LOAD DATA INFILE 'f' INTO TABLE `t` FIELDS TERMINATED BY 0x2c;

-- LOAD DATA INFILE 'f' INTO TABLE t FIELDS TERMINATED BY X'2c'
LOAD DATA INFILE 'f' INTO TABLE `t` FIELDS TERMINATED BY X'2c';

-- LOAD DATA INFILE 'f' INTO TABLE t FIELDS TERMINATED BY ',' ENCLOSED BY b'1'
LOAD DATA INFILE 'f' INTO TABLE `t` FIELDS TERMINATED BY ',' ENCLOSED BY b'1';

-- LOAD DATA INFILE 'f' INTO TABLE t FIELDS TERMINATED BY '' LINES TERMINATED BY ''
LOAD DATA INFILE 'f'
  INTO TABLE `t`
  FIELDS TERMINATED BY ''
  LINES TERMINATED BY '';

-- LOAD DATA INFILE 'f' INTO TABLE t FIELDS ESCAPED BY '' ENCLOSED BY ''
LOAD DATA INFILE 'f' INTO TABLE `t` FIELDS ESCAPED BY '' ENCLOSED BY '';

-- LOAD DATA INFILE 'f' INTO TABLE t LINES STARTING BY 'x' TERMINATED BY '\n'
LOAD DATA INFILE 'f' INTO TABLE `t` LINES STARTING BY 'x' TERMINATED BY '\n';

-- LOAD DATA INFILE 'f' INTO TABLE t LINES TERMINATED BY '\n' STARTING BY 'x'
LOAD DATA INFILE 'f' INTO TABLE `t` LINES TERMINATED BY '\n' STARTING BY 'x';

-- LOAD DATA INFILE 'f' INTO TABLE t LINES STARTING BY 'a' STARTING BY 'b'
LOAD DATA INFILE 'f' INTO TABLE `t` LINES STARTING BY 'a' STARTING BY 'b';

-- LOAD DATA INFILE 'f' INTO TABLE t ROWS IDENTIFIED BY '<r>'
LOAD DATA INFILE 'f' INTO TABLE `t` ROWS IDENTIFIED BY '<r>';

-- LOAD DATA INFILE 'f' INTO TABLE t ROWS IDENTIFIED BY 0x41
LOAD DATA INFILE 'f' INTO TABLE `t` ROWS IDENTIFIED BY 0x41;

-- LOAD DATA INFILE 'f' INTO TABLE t ROWS IDENTIFIED BY '<r>' FIELDS TERMINATED BY ','
LOAD DATA INFILE 'f'
  INTO TABLE `t`
  ROWS IDENTIFIED BY '<r>'
  FIELDS TERMINATED BY ',';

-- LOAD DATA INFILE 'f' INTO TABLE t IGNORE 1 LINES
LOAD DATA INFILE 'f' INTO TABLE `t` IGNORE 1 LINES;

-- LOAD DATA INFILE 'f' INTO TABLE t IGNORE 1 ROWS
LOAD DATA INFILE 'f' INTO TABLE `t` IGNORE 1 ROWS;

-- LOAD DATA INFILE 'f' INTO TABLE t (a, @b, c)
LOAD DATA INFILE 'f' INTO TABLE `t` (`a`, @b, `c`);

-- LOAD DATA INFILE 'f' INTO TABLE t (a, t.b, oracle_query.t.c)
LOAD DATA INFILE 'f' INTO TABLE `t` (`a`, `t`.`b`, `oracle_query`.`t`.`c`);

-- LOAD DATA INFILE 'f' INTO TABLE t ()
LOAD DATA INFILE 'f' INTO TABLE `t` ();

-- LOAD DATA INFILE 'f' INTO TABLE t (a, @`b`, @'c')
LOAD DATA INFILE 'f' INTO TABLE `t` (`a`, @b, @c);

-- LOAD DATA INFILE 'f' INTO TABLE t (`select`)
LOAD DATA INFILE 'f' INTO TABLE `t` (`select`);

-- LOAD DATA INFILE 'f' INTO TABLE t (a, @b) SET c = @b, b = DEFAULT
LOAD DATA INFILE 'f' INTO TABLE `t` (`a`, @b) SET `c` = @b, `b` = DEFAULT;

-- LOAD DATA INFILE 'f' INTO TABLE t SET b = 1
LOAD DATA INFILE 'f' INTO TABLE `t` SET `b` = 1;

-- LOAD DATA INFILE 'f' INTO TABLE t SET b := 1
LOAD DATA INFILE 'f' INTO TABLE `t` SET `b` := 1;

-- LOAD DATA INFILE 'f' INTO TABLE t SET t.b = 1
LOAD DATA INFILE 'f' INTO TABLE `t` SET `t`.`b` = 1;

-- LOAD DATA INFILE 'f' INTO TABLE t FIELDS TERMINATED BY ',' LINES TERMINATED BY '\n' IGNORE 1 LINES (a, b) SET c = 'x'
LOAD DATA INFILE 'f'
  INTO TABLE `t`
  FIELDS TERMINATED BY ','
  LINES TERMINATED BY '\n'
  IGNORE 1 LINES
  (`a`, `b`)
  SET `c` = 'x';

-- LOAD XML INFILE 'f' INTO TABLE t
LOAD XML INFILE 'f' INTO TABLE `t`;

-- LOAD XML INFILE 'f' INTO TABLE t ROWS IDENTIFIED BY '<r>'
LOAD XML INFILE 'f' INTO TABLE `t` ROWS IDENTIFIED BY '<r>';

-- LOAD XML LOCAL INFILE 'f' INTO TABLE t IGNORE 1 ROWS
LOAD XML LOCAL INFILE 'f' INTO TABLE `t` IGNORE 1 ROWS;

-- LOAD XML INFILE 'f' INTO TABLE t FIELDS TERMINATED BY ','
LOAD XML INFILE 'f' INTO TABLE `t` FIELDS TERMINATED BY ',';

-- LOAD XML INFILE 'f' INTO TABLE t CHARACTER SET latin1 ROWS IDENTIFIED BY '<r>' IGNORE 1 ROWS (a) SET b = 1
LOAD XML INFILE 'f'
  INTO TABLE `t`
  CHARACTER SET latin1
  ROWS IDENTIFIED BY '<r>'
  IGNORE 1 ROWS
  (`a`)
  SET `b` = 1;

-- LOAD DATA FROM INFILE 'f' INTO TABLE t
LOAD DATA FROM INFILE 'f' INTO TABLE `t`;

-- LOAD DATA FROM URL 'f' INTO TABLE t
LOAD DATA FROM URL 'f' INTO TABLE `t`;

-- LOAD DATA FROM S3 'f' INTO TABLE t
LOAD DATA FROM S3 'f' INTO TABLE `t`;

-- LOAD DATA LOW_PRIORITY FROM URL 'f' INTO TABLE t
LOAD DATA LOW_PRIORITY FROM URL 'f' INTO TABLE `t`;

-- LOAD DATA CONCURRENT FROM S3 'f' INTO TABLE t
LOAD DATA CONCURRENT FROM S3 'f' INTO TABLE `t`;

-- LOAD XML FROM URL 'f' INTO TABLE t
LOAD XML FROM URL 'f' INTO TABLE `t`;

-- LOAD XML FROM S3 'f' INTO TABLE t
LOAD XML FROM S3 'f' INTO TABLE `t`;

-- LOAD DATA INFILE 'f' COUNT 2 INTO TABLE t
LOAD DATA INFILE 'f' COUNT 2 INTO TABLE `t`;

-- LOAD DATA LOCAL INFILE 'f' COUNT 2 INTO TABLE t
LOAD DATA LOCAL INFILE 'f' COUNT 2 INTO TABLE `t`;

-- LOAD DATA FROM URL 'f' COUNT 2 INTO TABLE t
LOAD DATA FROM URL 'f' COUNT 2 INTO TABLE `t`;

-- LOAD DATA FROM INFILE 'f' COUNT 2 INTO TABLE t
LOAD DATA FROM INFILE 'f' COUNT 2 INTO TABLE `t`;

-- LOAD DATA FROM S3 'f' COUNT 2 INTO TABLE t
LOAD DATA FROM S3 'f' COUNT 2 INTO TABLE `t`;

-- LOAD XML INFILE 'f' COUNT 2 INTO TABLE t
LOAD XML INFILE 'f' COUNT 2 INTO TABLE `t`;

-- LOAD DATA INFILE 'f' IN PRIMARY KEY ORDER INTO TABLE t
LOAD DATA INFILE 'f' IN PRIMARY KEY ORDER INTO TABLE `t`;

-- LOAD DATA INFILE 'f' COUNT 2 IN PRIMARY KEY ORDER REPLACE INTO TABLE t
LOAD DATA INFILE 'f' COUNT 2 IN PRIMARY KEY ORDER REPLACE INTO TABLE `t`;

-- LOAD DATA INFILE 'f' INTO TABLE t ALGORITHM = BULK
LOAD DATA INFILE 'f' INTO TABLE `t` ALGORITHM = BULK;

-- LOAD DATA INFILE 'f' INTO TABLE t ALGORITHM = bulk
LOAD DATA INFILE 'f' INTO TABLE `t` ALGORITHM = BULK;

-- LOAD XML INFILE 'f' INTO TABLE t ALGORITHM = BULK
LOAD XML INFILE 'f' INTO TABLE `t` ALGORITHM = BULK;

-- LOAD DATA INFILE 'f' INTO TABLE t PARALLEL = 4
LOAD DATA INFILE 'f' INTO TABLE `t` PARALLEL = 4;

-- LOAD DATA INFILE 'f' INTO TABLE t PARALLEL = 0
LOAD DATA INFILE 'f' INTO TABLE `t` PARALLEL = 0;

-- LOAD DATA INFILE 'f' INTO TABLE t MEMORY = 1024
LOAD DATA INFILE 'f' INTO TABLE `t` MEMORY = 1024;

-- LOAD DATA INFILE 'f' INTO TABLE t MEMORY = 1M
LOAD DATA INFILE 'f' INTO TABLE `t` MEMORY = 1M;

-- LOAD DATA INFILE 'f' INTO TABLE t MEMORY = 10K
LOAD DATA INFILE 'f' INTO TABLE `t` MEMORY = 10K;

-- LOAD DATA INFILE 'f' INTO TABLE t MEMORY = abc
LOAD DATA INFILE 'f' INTO TABLE `t` MEMORY = abc;

-- LOAD DATA INFILE 'f' INTO TABLE t MEMORY = `1G`
LOAD DATA INFILE 'f' INTO TABLE `t` MEMORY = 1G;

-- LOAD DATA INFILE 'f' INTO TABLE t MEMORY = `data`
LOAD DATA INFILE 'f' INTO TABLE `t` MEMORY = `data`;

-- LOAD DATA INFILE 'f' INTO TABLE t IGNORE 1 LINES PARALLEL = 2 MEMORY = 10 ALGORITHM = BULK
LOAD DATA INFILE 'f'
  INTO TABLE `t`
  IGNORE 1 LINES
  PARALLEL = 2
  MEMORY = 10
  ALGORITHM = BULK;

-- LOAD DATA INFILE 'f' INTO TABLE t SET b = 1 PARALLEL = 2 MEMORY = 1G ALGORITHM = BULK
LOAD DATA INFILE 'f'
  INTO TABLE `t`
  SET `b` = 1
  PARALLEL = 2
  MEMORY = 1G
  ALGORITHM = BULK;

-- DO 1
DO 1;

-- DO 1, 2
DO 1, 2;

-- DO SLEEP(0)
DO SLEEP(0);

-- DO (SELECT 1)
DO (SELECT 1);

-- DO @a := 1
DO @a := 1;

-- DO 1 AS x
DO 1 AS `x`;

-- DO 1 x
DO 1 `x`;

-- DO 1 AS 'x'
DO 1 AS 'x';

-- DO 1 'x'
DO 1 'x';

-- DO 1 x, 2 y
DO 1 `x`, 2 `y`;

-- DO *
DO *;

-- DO t.*
DO `t`.*;

-- DO ?
DO ?;

-- DO 1;
DO 1;

-- CALL p
CALL `p`;

-- CALL p()
CALL `p`();

-- CALL p(1, 'a', 1 + 2)
CALL `p`(1, 'a', 1 + 2);

-- CALL oracle.p(1)
CALL `oracle`.`p`(1);

-- CALL p(@x)
CALL `p`(@x);

-- CALL p(?)
CALL `p`(?);

-- CALL `select`()
CALL `select`();

-- CALL t.select()
CALL `t`.`select`();

-- CALL 1p()
CALL `1p`();

-- CALL status
CALL `status`;

-- CALL status()
CALL `status`();

-- CALL p (1)
CALL `p`(1);

-- CALL p((SELECT 1))
CALL `p`((SELECT 1));

-- CALL p();
CALL `p`();

-- INSERT INTO value VALUES (1)
INSERT INTO `value` VALUES (1);

-- INSERT INTO value value (1)
INSERT INTO `value` VALUE (1);

-- INSERT INTO status (status) VALUES (1)
INSERT INTO `status` (`status`) VALUES (1);

-- INSERT INTO t (value) VALUES (1)
INSERT INTO `t` (`value`) VALUES (1);

-- INSERT INTO 1t VALUES (1)
INSERT INTO `1t` VALUES (1);

-- INSERT INTO t (1a) VALUES (1)
INSERT INTO `t` (`1a`) VALUES (1);

-- INSERT INTO t.1a VALUES (1)
INSERT INTO `t`.`1a` VALUES (1);

-- INSERT INTO t.select VALUES (1)
INSERT INTO `t`.`select` VALUES (1);

-- INSERT INTO t (t.select) VALUES (1)
INSERT INTO `t` (`t`.`select`) VALUES (1);

-- INSERT INTO `select` VALUES (1)
INSERT INTO `select` VALUES (1);

-- INSERT INTO t (`a`, `select`) VALUES (1, 2)
INSERT INTO `t` (`a`, `select`) VALUES (1, 2);

-- INSERT INTO t SET status = 1
INSERT INTO `t` SET `status` = 1;

-- INSERT INTO t SET t.select = 1
INSERT INTO `t` SET `t`.`select` = 1;

-- INSERT INTO t PARTITION (status) VALUES (1)
INSERT INTO `t` PARTITION (`status`) VALUES (1);

-- INSERT INTO t PARTITION (`p`, 1p) VALUES (1)
INSERT INTO `t` PARTITION (`p`, `1p`) VALUES (1);

-- INSERT INTO t VALUES (1) ON DUPLICATE KEY UPDATE status = 1
INSERT INTO `t` VALUES (1) ON DUPLICATE KEY UPDATE `status` = 1;

-- INSERT INTO t VALUES (1) ON DUPLICATE KEY UPDATE value = 1
INSERT INTO `t` VALUES (1) ON DUPLICATE KEY UPDATE `value` = 1;

-- INSERT INTO t VALUES (1) ON DUPLICATE KEY UPDATE t.select = 1
INSERT INTO `t` VALUES (1) ON DUPLICATE KEY UPDATE `t`.`select` = 1;

-- INSERT INTO duplicate VALUES (1)
INSERT INTO `duplicate` VALUES (1);

-- INSERT ignore INTO t VALUES (10, 1, 'x')
INSERT IGNORE INTO `t` VALUES (10, 1, 'x');

-- REPLACE INTO value VALUE (1)
REPLACE INTO `value` VALUE (1);

-- UPDATE status SET a = 1
UPDATE `status` SET `a` = 1;

-- UPDATE t status SET b = 1
UPDATE `t` `status` SET `b` = 1;

-- UPDATE t AS status SET b = 1
UPDATE `t` AS `status` SET `b` = 1;

-- UPDATE t quick SET b = 1
UPDATE `t` `quick` SET `b` = 1;

-- UPDATE quick SET a = 1
UPDATE `quick` SET `a` = 1;

-- UPDATE t SET value = 1
UPDATE `t` SET `value` = 1;

-- UPDATE t SET `select` = 1
UPDATE `t` SET `select` = 1;

-- UPDATE t SET b = 1 LIMIT status
UPDATE `t` SET `b` = 1 LIMIT `status`;

-- DELETE quick FROM t WHERE a = 1
DELETE QUICK FROM `t` WHERE `a` = 1;

-- DELETE QUICK quick FROM quick
DELETE QUICK QUICK FROM `quick`;

-- DELETE FROM quick
DELETE FROM `quick`;

-- DELETE FROM t quick
DELETE FROM `t` `quick`;

-- DELETE FROM t AS quick
DELETE FROM `t` AS `quick`;

-- DELETE FROM t status WHERE 1
DELETE FROM `t` `status` WHERE 1;

-- DELETE status FROM status
DELETE `status` FROM `status`;

-- DELETE FROM 1t
DELETE FROM `1t`;

-- DELETE FROM t.1a
DELETE FROM `t`.`1a`;

-- DELETE FROM `select`
DELETE FROM `select`;

-- LOAD DATA INFILE 'f' INTO TABLE data
LOAD DATA INFILE 'f' INTO TABLE `data`;

-- LOAD DATA INFILE 'f' INTO TABLE local
LOAD DATA INFILE 'f' INTO TABLE `local`;

-- LOAD DATA INFILE 'f' INTO TABLE t (status, value)
LOAD DATA INFILE 'f' INTO TABLE `t` (`status`, `value`);

-- LOAD DATA INFILE 'f' INTO TABLE t SET status = 1
LOAD DATA INFILE 'f' INTO TABLE `t` SET `status` = 1;

-- LOAD DATA INFILE 'f' INTO TABLE t PARTITION (status)
LOAD DATA INFILE 'f' INTO TABLE `t` PARTITION (`status`);

-- LOAD DATA INFILE 'f' INTO TABLE t CHARACTER SET status
LOAD DATA INFILE 'f' INTO TABLE `t` CHARACTER SET status;

-- CALL mid ()
CALL `mid`();

-- CALL bit_and ()
CALL `bit_and`();

-- CALL bit_or ()
CALL `bit_or`();

-- CALL bit_xor ()
CALL `bit_xor`();

-- CALL cast ()
CALL `cast`();

-- CALL count ()
CALL `count`();

-- CALL curdate ()
CALL `curdate`();

-- CALL curtime ()
CALL `curtime`();

-- CALL date_add ()
CALL `date_add`();

-- CALL date_sub ()
CALL `date_sub`();

-- CALL extract ()
CALL `extract`();

-- CALL group_concat ()
CALL `group_concat`();

-- CALL json_arrayagg ()
CALL `json_arrayagg`();

-- CALL json_objectagg ()
CALL `json_objectagg`();

-- CALL max ()
CALL `max`();

-- CALL min ()
CALL `min`();

-- CALL now ()
CALL `now`();

-- CALL position ()
CALL `position`();

-- CALL std ()
CALL `std`();

-- CALL stddev ()
CALL `stddev`();

-- CALL stddev_pop ()
CALL `stddev_pop`();

-- CALL stddev_samp ()
CALL `stddev_samp`();

-- CALL substr ()
CALL `substr`();

-- CALL substring ()
CALL `substring`();

-- CALL sum ()
CALL `sum`();

-- CALL sysdate ()
CALL `sysdate`();

-- CALL trim ()
CALL `trim`();

-- CALL var_pop ()
CALL `var_pop`();

-- CALL var_samp ()
CALL `var_samp`();

-- CALL variance ()
CALL `variance`();

-- CALL adddate()
CALL `adddate`();

-- CALL subdate()
CALL `subdate`();

-- CALL session_user()
CALL `session_user`();

-- CALL system_user()
CALL `system_user`();

-- CALL st_collect()
CALL `st_collect`();

-- CALL avg()
CALL `avg`();

-- INSERT INTO count (a) VALUES (1)
INSERT INTO `count` (`a`) VALUES (1);

-- INSERT INTO now (a) VALUES (1)
INSERT INTO `now` (`a`) VALUES (1);

-- INSERT INTO sum (a) VALUES (1)
INSERT INTO `sum` (`a`) VALUES (1);

-- INSERT INTO max (a) VALUES (1)
INSERT INTO `max` (`a`) VALUES (1);

-- INSERT INTO trim (a) VALUES (1)
INSERT INTO `trim` (`a`) VALUES (1);

-- CALL now/**/()
CALL `now`();

-- INSERT INTO count/**/(a) VALUES (1)
INSERT INTO `count` (`a`) VALUES (1);

-- INSERT INTO db.count(a) VALUES (1)
INSERT INTO `db`.`count` (`a`) VALUES (1);

-- CALL db.now()
CALL `db`.`now`();

-- LOAD DATA INFILE 'f' INTO TABLE db.sum(a)
LOAD DATA INFILE 'f' INTO TABLE `db`.`sum` (`a`);

-- LOAD DATA INFILE 'f' INTO TABLE sum (a)
LOAD DATA INFILE 'f' INTO TABLE `sum` (`a`);

-- INSERT INTO t VALUES (10, 1, 'x') AS max (x, y, z)
INSERT INTO `t` VALUES (10, 1, 'x') AS `max` (`x`, `y`, `z`);

-- INSERT INTO t VALUES (10, 1, 'x') AS max
INSERT INTO `t` VALUES (10, 1, 'x') AS `max`;

-- UPDATE count SET a = 1
UPDATE `count` SET `a` = 1;

-- INSERT INTO select.t VALUES (1)
INSERT INTO `select`.`t` VALUES (1);

-- WITH max (x) AS (SELECT 1) UPDATE t SET a = 1
WITH `max` (`x`) AS (SELECT 1) UPDATE `t` SET `a` = 1;

-- UPDATE t, (SELECT 1) AS max (x) SET t.a = 1
UPDATE `t`, (SELECT 1) AS `max` (`x`) SET `t`.`a` = 1;

-- INSERT INTO `users` (`id`, `email`, `name`, `created_at`) VALUES (1, 'a@example.com', 'Ann', '2024-01-01 00:00:00'), (2, 'b@example.com', 'Bob', '2024-01-02 00:00:00') AS `new` ON DUPLICATE KEY UPDATE `email` = `new`.`email`, `name` = `new`.`name`
INSERT INTO `users` (`id`, `email`, `name`, `created_at`)
VALUES
  (1, 'a@example.com', 'Ann', '2024-01-01 00:00:00'),
  (2, 'b@example.com', 'Bob', '2024-01-02 00:00:00')
AS `new`
ON DUPLICATE KEY UPDATE `email` = `new`.`email`, `name` = `new`.`name`;

-- INSERT IGNORE INTO orders_archive (id, user_id, total) SELECT id, user_id, total FROM orders WHERE created_at < '2020-01-01' ORDER BY id LIMIT 1000
INSERT IGNORE INTO `orders_archive` (`id`, `user_id`, `total`)
SELECT `id`, `user_id`, `total` FROM `orders` WHERE `created_at` < '2020-01-01'
ORDER BY `id`
LIMIT 1000;

-- REPLACE DELAYED INTO t PARTITION (p0) SET a = 1, b := DEFAULT
REPLACE DELAYED INTO `t` PARTITION (`p0`) SET `a` = 1, `b` := DEFAULT;

-- INSERT INTO t VALUE (1, 2), () ON DUPLICATE KEY UPDATE b = VALUES(b) + 1, c := DEFAULT
INSERT INTO `t`
VALUE (1, 2), ()
ON DUPLICATE KEY UPDATE `b` = VALUES(`b`) + 1, `c` := DEFAULT;

-- WITH RECURSIVE ids (n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM ids WHERE n < 5) UPDATE LOW_PRIORITY IGNORE orders AS o JOIN ids ON ids.n = o.id LEFT JOIN users AS u ON u.id = o.user_id SET o.status = 'closed', o.closed_by = u.name WHERE o.status <> 'closed'
WITH RECURSIVE
  `ids` (`n`) AS (SELECT 1 UNION ALL SELECT `n` + 1 FROM `ids` WHERE `n` < 5)
UPDATE LOW_PRIORITY IGNORE
  `orders` AS `o` JOIN `ids` ON `ids`.`n` = `o`.`id`
    LEFT JOIN `users` AS `u` ON `u`.`id` = `o`.`user_id`
SET `o`.`status` = 'closed', `o`.`closed_by` = `u`.`name`
WHERE `o`.`status` <> 'closed';

-- UPDATE t SET b = b + 1 WHERE a > 1 ORDER BY a DESC LIMIT 10
UPDATE `t` SET `b` = `b` + 1 WHERE `a` > 1 ORDER BY `a` DESC LIMIT 10;

-- DELETE LOW_PRIORITY QUICK IGNORE FROM t AS x PARTITION (p0, p1) WHERE x.a IN (SELECT a FROM u) ORDER BY x.a LIMIT 5
DELETE LOW_PRIORITY QUICK IGNORE FROM `t` AS `x` PARTITION (`p0`, `p1`)
WHERE `x`.`a` IN (SELECT `a` FROM `u`)
ORDER BY `x`.`a`
LIMIT 5;

-- DELETE t.*, u FROM t JOIN u ON t.a = u.a WHERE u.b IS NULL
DELETE `t`.*, `u` FROM `t` JOIN `u` ON `t`.`a` = `u`.`a` WHERE `u`.`b` IS NULL;

-- DELETE QUICK FROM t, u.* USING t JOIN u ON t.a = u.a WHERE t.b = u.b
DELETE QUICK FROM `t`,
`u`.*
USING `t` JOIN `u` ON `t`.`a` = `u`.`a`
WHERE `t`.`b` = `u`.`b`;

-- LOAD DATA LOW_PRIORITY LOCAL INFILE '/tmp/users.csv' REPLACE INTO TABLE users PARTITION (p0) CHARSET utf8mb4 COLUMNS TERMINATED BY ',' OPTIONALLY ENCLOSED BY '"' ESCAPED BY '\\' LINES STARTING BY '>' TERMINATED BY '\r\n' IGNORE 1 ROWS (id, @email, name) SET email = LOWER(@email)
LOAD DATA LOW_PRIORITY LOCAL INFILE '/tmp/users.csv'
  REPLACE INTO TABLE `users` PARTITION (`p0`)
  CHARACTER SET utf8mb4
  COLUMNS TERMINATED BY ',' OPTIONALLY ENCLOSED BY '"' ESCAPED BY '\\'
  LINES STARTING BY '>' TERMINATED BY '\r\n'
  IGNORE 1 ROWS
  (`id`, @email, `name`)
  SET `email` = LOWER(@email);

-- LOAD XML FROM URL 'https://example.com/rows.xml' COUNT 2 IN PRIMARY KEY ORDER IGNORE INTO TABLE t ROWS IDENTIFIED BY '<row>' (a, b) ALGORITHM = BULK
LOAD XML FROM URL 'https://example.com/rows.xml' COUNT 2 IN PRIMARY KEY ORDER
  IGNORE INTO TABLE `t`
  ROWS IDENTIFIED BY '<row>'
  (`a`, `b`)
  ALGORITHM = BULK;

-- LOAD DATA INFILE 'f' INTO TABLE t PARALLEL = 4 MEMORY = 1G ALGORITHM = bulk
LOAD DATA INFILE 'f' INTO TABLE `t` PARALLEL = 4 MEMORY = 1G ALGORITHM = BULK;

-- DO SLEEP(0), @x := 1 AS x, 'a' 'b'
DO SLEEP(0), @x := 1 AS `x`, 'ab';

-- CALL db.refresh_stats(1, 'a', @out)
CALL `db`.`refresh_stats`(1, 'a', @out);
