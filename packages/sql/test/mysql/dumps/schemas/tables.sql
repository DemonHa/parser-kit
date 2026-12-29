-- Scripted schema for the `tables` mysqldump fixture: tables of every type
-- family, keys, constraints, generated and invisible columns, partitioning,
-- table options, views over views, and data that stresses quoting. Every
-- binary or spatial value dumps as ASCII bytes (see the oracle test).
CREATE TABLE parent (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  code CHAR(4) NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_code (code)
) ENGINE=InnoDB COMMENT='parents; with a semicolon';

CREATE TABLE kinds (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  parent_id INT UNSIGNED,
  tiny TINYINT(1) DEFAULT 0,
  small SMALLINT UNSIGNED ZEROFILL,
  dec_value DECIMAL(10,2) NOT NULL DEFAULT '0.00',
  real_value DOUBLE,
  flag BIT(8) DEFAULT b'01000010',
  name VARCHAR(40) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin DEFAULT 'it''s',
  note TEXT,
  raw VARBINARY(16),
  blob_value BLOB,
  doc JSON,
  shape ENUM('round','square') DEFAULT 'round',
  tags SET('a','b','c'),
  born DATE,
  seen DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  at_time TIME,
  yr YEAR,
  spot POINT SRID 0,
  name_length INT GENERATED ALWAYS AS (CHAR_LENGTH(name)) VIRTUAL,
  upper_name VARCHAR(40) AS (UPPER(name)) STORED,
  secret INT INVISIBLE,
  KEY idx_name (name(10)),
  KEY idx_parent (parent_id),
  FULLTEXT KEY ft_note (note),
  CONSTRAINT fk_parent FOREIGN KEY (parent_id) REFERENCES parent (id) ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT chk_dec CHECK (dec_value >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci ROW_FORMAT=DYNAMIC;

CREATE TABLE log (
  id INT NOT NULL,
  made DATE NOT NULL,
  line VARCHAR(100),
  PRIMARY KEY (id, made)
) PARTITION BY RANGE (YEAR(made)) (
  PARTITION p2020 VALUES LESS THAN (2021),
  PARTITION p2021 VALUES LESS THAN (2022),
  PARTITION pmax VALUES LESS THAN MAXVALUE
);

CREATE TABLE hashed (id INT PRIMARY KEY, v INT) PARTITION BY HASH (id) PARTITIONS 3;

INSERT INTO parent (code) VALUES ('A;1'), ('B\'2'), ('C"3');
INSERT INTO kinds (parent_id, tiny, small, dec_value, real_value, flag, name, note, raw, blob_value, doc, shape, tags,
  born, seen, at_time, yr, spot, secret) VALUES
  (1, 1, 7, 12.50, 1.5e10, b'01000001', 'back\\slash', 'line one\nline two\ttab; /* not a comment */ -- nor this',
   'a;b\\c', 'ab*/cd', '{"k": "v;w", "n": [1, 2]}', 'square', 'a,c', '2024-02-29', '2024-02-29 12:34:56.789',
   '23:59:59', 2024, ST_GeomFromText('POINT(0 0)'), 7),
  (2, 0, NULL, 0, NULL, NULL, 'émoji 🎉 ünïcode', NULL, NULL, NULL, NULL, 'round', '', NULL, '2000-01-01 00:00:00.000',
   NULL, NULL, NULL, NULL),
  (NULL, NULL, 1, 3.14, -0.5, b'01011010', '', '', '', '', '[]', NULL, 'b', '1999-12-31', '1999-12-31 23:59:59.000',
   '-838:59:59', 1901, NULL, NULL);
INSERT INTO log VALUES (1, '2020-05-01', 'first'), (2, '2021-06-01', 'second'), (3, '2030-01-01', 'third');
INSERT INTO hashed VALUES (1, 10), (2, 20), (3, 30);

CREATE VIEW named AS SELECT k.id, k.name, p.code FROM kinds AS k LEFT JOIN parent AS p ON p.id = k.parent_id;
CREATE ALGORITHM=MERGE SQL SECURITY INVOKER VIEW named_upper AS
  SELECT id, UPPER(name) AS name FROM named WHERE code IS NOT NULL;
CREATE VIEW positive AS SELECT id, dec_value FROM kinds WHERE dec_value > 0 WITH CASCADED CHECK OPTION;
