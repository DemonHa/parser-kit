// The MySQL oracle's CREATE TABLE and CREATE INDEX rows: `stmt` rows, sent to
// the servers exactly as written. `expect` is what the parser does: it parses
// exactly when either server's grammar takes the text. A row both servers
// refuse with a check MySQL makes while building its tree (a default its type
// doesn't allow, a length over the limit, an unknown collation) is `invalid`
// on the servers and parses here; its note starts with `check:`.

import { NOT_NAMES, RESERVED_80, RESERVED_84 } from "../../src/mysql/keywords";
import { KEYWORDS_80, KEYWORDS_84 } from "../../src/mysql/server-lists";
import type { StmtRow } from "./oracle-corpus";

const ok = (stmt: string, note: string, more: Partial<StmtRow> = {}): StmtRow => ({
  stmt,
  expect: "accepted",
  note,
  ...more,
});
const no = (stmt: string, note: string, more: Partial<StmtRow> = {}): StmtRow => ({
  stmt,
  expect: "rejected",
  note,
  ...more,
});
/** Refused by a check MySQL makes while building its tree: the parser leaves it to the server. */
const check = (stmt: string, what: string, more: Partial<StmtRow> = {}): StmtRow => ({
  stmt,
  expect: "accepted",
  note: `check: ${what}`,
  ...more,
});
const ANSI = { modes: ["ANSI_QUOTES"] };
const NO_BACKSLASH = { modes: ["NO_BACKSLASH_ESCAPES"] };

export const TABLE_ROWS: StmtRow[] = [
  // The classifier's sentinel: the digest fails, PREPARE reports the check's errno (1074).
  check("CREATE TABLE t (a CHAR(256))", "column length limit (1074)", {
    note: "sentinel: check: column length limit (1074)",
  }),

  // --- Statements ---
  ok("CREATE TABLE t (a INT)", "statements: a plain table"),
  ok("CREATE TEMPORARY TABLE IF NOT EXISTS db.t (a INT)", "statements: TEMPORARY, IF NOT EXISTS, a qualified name"),
  ok("CREATE TABLE t", "statements: no element list"),
  ok("CREATE TABLE t ENGINE=InnoDB", "statements: options without an element list"),
  ok("CREATE TABLE t (a INT);", "statements: a trailing semicolon"),
  ok("CREATE TABLE t (a INT) ;", "statements: a spaced trailing semicolon"),
  no("CREATE TABLE t (a INT); SELECT 1", "statements: a second statement"),
  no("CREATE TABLE t (a INT);;", "statements: an empty statement after"),
  no(";CREATE TABLE t (a INT)", "statements: an empty statement before"),
  no("CREATE TABLE t.u.v (a INT)", "statements: three name parts"),
  no("CREATE TABLE t ()", "statements: an empty element list"),
  no("CREATE TABLE t (a INT,)", "statements: a trailing comma"),
  ok("CREATE TABLE t (KEY (a), a INT)", "statements: elements in any order"),
  ok("CREATE TABLE t (CHECK (1), a INT)", "statements: a CHECK first"),
  ok('CREATE TABLE "t" ("a" INT)', "statements: ANSI_QUOTES names", ANSI),
  no('CREATE TABLE "t" ("a" INT)', "statements: double quotes are strings by default"),
  ok("CREATE TABLE t (a INT, KEY `k` (`a`)) /*!40101 ENGINE=InnoDB */", "statements: options in a versioned comment"),

  // --- LIKE ---
  ok("CREATE TABLE t LIKE u", "like: LIKE"),
  ok("CREATE TABLE t LIKE db.u", "like: a qualified source"),
  ok("CREATE TABLE IF NOT EXISTS t LIKE u", "like: IF NOT EXISTS"),
  ok("CREATE TEMPORARY TABLE t (LIKE u)", "like: in parentheses"),
  no("CREATE TABLE t LIKE u ENGINE=InnoDB", "like: no options"),
  no("CREATE TABLE t (LIKE u) ENGINE=InnoDB", "like: no options after parentheses"),
  no("CREATE TABLE t (LIKE u, a INT)", "like: no other elements"),

  // --- Numeric types ---
  ok("CREATE TABLE t (a BIT, b BIT(8))", "types: BIT"),
  ok("CREATE TABLE t (a TINYINT(3) UNSIGNED ZEROFILL)", "types: width, UNSIGNED, ZEROFILL"),
  ok("CREATE TABLE t (a INT SIGNED)", "types: SIGNED"),
  ok("CREATE TABLE t (a INT UNSIGNED SIGNED)", "types: UNSIGNED then SIGNED"),
  ok("CREATE TABLE t (a INT ZEROFILL UNSIGNED)", "types: ZEROFILL then UNSIGNED"),
  ok("CREATE TABLE t (a SMALLINT, b MEDIUMINT, c BIGINT, d INTEGER, e MIDDLEINT)", "types: integer spellings"),
  ok("CREATE TABLE t (a INT1, b INT2, c INT3, d INT4, e INT8)", "types: INT1 to INT8"),
  ok(
    "CREATE TABLE t (a DECIMAL, b DECIMAL(10), c DECIMAL(10,2), d DEC(5,1), e NUMERIC(4), f FIXED(3,1))",
    "types: DECIMAL spellings",
  ),
  ok("CREATE TABLE t (a DECIMAL(10,2) UNSIGNED)", "types: DECIMAL UNSIGNED"),
  ok(
    "CREATE TABLE t (a FLOAT, b FLOAT(7), c FLOAT(7,3), d DOUBLE, e DOUBLE(7,3), f REAL(7,3))",
    "types: FLOAT, DOUBLE, REAL",
  ),
  ok("CREATE TABLE t (a DOUBLE PRECISION(7,3))", "types: DOUBLE PRECISION"),
  ok("CREATE TABLE t (a FLOAT4, b FLOAT8)", "types: FLOAT4, FLOAT8"),
  ok("CREATE TABLE t (a FLOAT(7,3) UNSIGNED ZEROFILL)", "types: FLOAT UNSIGNED ZEROFILL"),
  ok("CREATE TABLE t (a REAL UNSIGNED)", "types: REAL UNSIGNED"),
  no("CREATE TABLE t (a DOUBLE(7))", "types: DOUBLE takes no single precision"),
  no("CREATE TABLE t (a BIT UNSIGNED)", "types: no UNSIGNED on BIT"),
  no("CREATE TABLE t (a SERIAL UNSIGNED)", "types: no UNSIGNED on SERIAL"),
  no("CREATE TABLE t (a SIGNED INT)", "types: SIGNED comes after the type"),
  no("CREATE TABLE t (a UNSIGNED)", "types: UNSIGNED alone"),
  no("CREATE TABLE t (a INT(1e2))", "types: a width is not a float"),
  no("CREATE TABLE t (a INT(0x10))", "types: a width is not hex"),
  ok("CREATE TABLE t (a INT(0), b CHAR(0), c VARCHAR(0))", "types: zero lengths"),
  ok("CREATE TABLE t (a DECIMAL(65,30))", "types: DECIMAL at its limits"),
  check("CREATE TABLE t (a DECIMAL(66,2))", "DECIMAL precision over 65"),
  check("CREATE TABLE t (a DECIMAL(5,6))", "DECIMAL scale over its precision"),
  check("CREATE TABLE t (a FLOAT(54))", "FLOAT precision over 53"),
  check("CREATE TABLE t (a BIT(65))", "BIT width over 64"),
  check("CREATE TABLE t (a INT(256))", "display width over 255"),

  // --- Date types ---
  ok(
    "CREATE TABLE t (a DATE, b TIME, c TIME(3), d DATETIME(6), e TIMESTAMP(0), f YEAR, g YEAR(4))",
    "types: date and time",
  ),
  no("CREATE TABLE t (a DATE(3))", "types: DATE takes no precision"),
  no("CREATE TABLE t (a DATETIME UNSIGNED)", "types: no UNSIGNED on a date"),
  check("CREATE TABLE t (a YEAR(2))", "YEAR width other than 4"),
  check("CREATE TABLE t (a DATETIME(7))", "fractional precision over 6"),

  // --- String types ---
  ok(
    "CREATE TABLE t (a CHAR, b CHAR(10), c CHARACTER(3), d NCHAR(3), e NATIONAL CHAR(3), f NATIONAL CHARACTER(3))",
    "types: CHAR spellings",
  ),
  ok(
    "CREATE TABLE t (a VARCHAR(10), b CHAR VARYING(10), c CHARACTER VARYING(10), d NVARCHAR(10), e NATIONAL VARCHAR(10), f NCHAR VARCHAR(10), g NATIONAL CHAR VARYING(10), h NCHAR VARYING(10))",
    "types: VARCHAR spellings",
  ),
  ok("CREATE TABLE t (a VARCHARACTER(10))", "types: VARCHARACTER"),
  no("CREATE TABLE t (a VARCHAR)", "types: VARCHAR needs a length"),
  ok("CREATE TABLE t (a LONG VARCHAR, b LONG, c LONG VARBINARY, d LONG CHAR VARYING)", "types: LONG"),
  ok("CREATE TABLE t (a BINARY, b BINARY(3), c VARBINARY(3))", "types: BINARY, VARBINARY"),
  ok("CREATE TABLE t (a TINYBLOB, b BLOB, c BLOB(100), d MEDIUMBLOB, e LONGBLOB)", "types: BLOBs"),
  ok("CREATE TABLE t (a TINYTEXT, b TEXT, c TEXT(100), d MEDIUMTEXT, e LONGTEXT)", "types: TEXTs"),
  ok("CREATE TABLE t (a CHAR(1.5))", "types: a decimal length"),
  no("CREATE TABLE t (a CHAR(3) UNSIGNED)", "types: no UNSIGNED on a string"),
  ok(
    "CREATE TABLE t (a TEXT CHARACTER SET latin1 COLLATE latin1_bin, b TEXT BINARY, c TEXT ASCII, d TEXT UNICODE, e TEXT BYTE)",
    "types: string options",
  ),
  ok("CREATE TABLE t (a VARCHAR(10) BINARY CHARACTER SET latin1)", "types: BINARY before the character set"),
  ok("CREATE TABLE t (a VARCHAR(10) CHARACTER SET latin1 BINARY)", "types: BINARY after the character set"),
  ok("CREATE TABLE t (a VARCHAR(10) CHARACTER SET binary)", "types: CHARACTER SET binary"),
  ok("CREATE TABLE t (a VARCHAR(10) CHAR SET latin1)", "types: CHAR SET"),
  ok("CREATE TABLE t (a VARCHAR(10) CHARSET utf8mb4)", "types: CHARSET"),
  ok("CREATE TABLE t (a CHAR(3) ASCII BINARY)", "types: ASCII BINARY"),
  no(
    "CREATE TABLE t (a VARCHAR(10) COLLATE latin1_bin CHARACTER SET latin1)",
    "types: COLLATE is not part of the type",
  ),
  ok("CREATE TABLE t (a INT COLLATE latin1_bin)", "attributes: COLLATE on a number"),
  no("CREATE TABLE t (a NCHAR(3) CHARACTER SET latin1)", "types: no character set on a national type"),
  no("CREATE TABLE t (a BLOB CHARACTER SET latin1)", "types: no character set on a BLOB"),
  no("CREATE TABLE t (a BINARY(3) CHARACTER SET latin1)", "types: no character set on BINARY"),
  no("CREATE TABLE t (a INT BINARY)", "types: no BINARY on a number"),
  check("CREATE TABLE t (a VARCHAR(10) CHARACTER SET nosuch)", "unknown character set"),
  check("CREATE TABLE t (a VARCHAR(10) COLLATE nosuch)", "unknown collation"),
  check("CREATE TABLE t (a VARCHAR(10) CHARACTER SET latin1 COLLATE utf8mb4_bin)", "collation of another set"),

  // --- ENUM and SET ---
  ok("CREATE TABLE t (a ENUM('x', 'y') DEFAULT 'x')", "types: ENUM"),
  ok("CREATE TABLE t (a SET('a', 'b'))", "types: SET"),
  ok("CREATE TABLE t (a ENUM('a', 'b') CHARACTER SET latin1 COLLATE latin1_bin)", "types: ENUM with a character set"),
  no("CREATE TABLE t (a ENUM())", "types: ENUM needs a value"),
  no("CREATE TABLE t (a ENUM(1))", "types: ENUM takes strings"),
  no("CREATE TABLE t (a ENUM(_utf8mb4'a'))", "types: ENUM takes plain strings"),
  ok("CREATE TABLE t (a ENUM(X'61'))", "types: ENUM takes a hex string"),
  no("CREATE TABLE t (a ENUM('x' 'y'))", "types: ENUM takes one string per value"),

  // --- Other types ---
  ok(
    "CREATE TABLE t (a JSON, b GEOMETRY, c POINT, d LINESTRING, e POLYGON, f MULTIPOINT, g MULTILINESTRING, h MULTIPOLYGON, i GEOMETRYCOLLECTION, j GEOMCOLLECTION)",
    "types: JSON and spatial types",
  ),
  ok("CREATE TABLE t (a SERIAL, b BOOL, c BOOLEAN)", "types: SERIAL, BOOL, BOOLEAN"),
  no("CREATE TABLE t (a BOOL(1))", "types: BOOL takes no width"),
  no("CREATE TABLE t (a VECTOR(3))", "types: no VECTOR before 9.x"),

  // --- Column attributes ---
  ok("CREATE TABLE t (a INT NOT NULL DEFAULT 1 NULL COMMENT 'x' NOT NULL)", "attributes: any order, repeated"),
  ok("CREATE TABLE t (a INT DEFAULT 1 DEFAULT 2)", "attributes: two DEFAULTs"),
  ok("CREATE TABLE t (a INT AUTO_INCREMENT AUTO_INCREMENT)", "attributes: two AUTO_INCREMENTs"),
  ok("CREATE TABLE t (a INT UNIQUE UNIQUE)", "attributes: two UNIQUEs"),
  ok("CREATE TABLE t (a INT VISIBLE INVISIBLE)", "attributes: VISIBLE then INVISIBLE"),
  ok("CREATE TABLE t (a INT COMMENT 'x' COMMENT 'y')", "attributes: two COMMENTs"),
  ok("CREATE TABLE t (a INT NOT NULL AUTO_INCREMENT PRIMARY KEY)", "attributes: AUTO_INCREMENT PRIMARY KEY"),
  ok("CREATE TABLE t (a INT AUTO_INCREMENT UNIQUE KEY)", "attributes: UNIQUE KEY"),
  ok("CREATE TABLE t (a INT UNIQUE, b INT UNIQUE KEY, c INT KEY, d INT PRIMARY KEY)", "attributes: the key attributes"),
  no("CREATE TABLE t (a INT UNIQUE INDEX)", "attributes: no UNIQUE INDEX"),
  no("CREATE TABLE t (a INT PRIMARY)", "attributes: PRIMARY needs KEY"),
  ok("CREATE TABLE t (a INT SERIAL DEFAULT VALUE)", "attributes: SERIAL DEFAULT VALUE"),
  ok(
    "CREATE TABLE t (a INT COLUMN_FORMAT FIXED STORAGE DISK, b INT COLUMN_FORMAT DYNAMIC STORAGE MEMORY, c INT COLUMN_FORMAT DEFAULT STORAGE DEFAULT)",
    "attributes: COLUMN_FORMAT and STORAGE",
  ),
  ok("CREATE TABLE t (a INT VISIBLE, b INT INVISIBLE)", "attributes: VISIBLE, INVISIBLE"),
  ok("CREATE TABLE t (a INT ENGINE_ATTRIBUTE = '{}' SECONDARY_ENGINE_ATTRIBUTE '{}')", "attributes: engine attributes"),
  ok("CREATE TABLE t (a INT NOT SECONDARY)", "attributes: NOT SECONDARY"),
  ok("CREATE TABLE t (a POINT SRID 4326)", "attributes: SRID"),
  ok("CREATE TABLE t (a POINT SRID 99999)", "attributes: any SRID number"),
  check("CREATE TABLE t (a INT SRID 0)", "SRID on a non-geometry column"),
  no("CREATE TABLE t (a INT COMMENT 'a' 'b')", "attributes: a comment is one string"),
  no("CREATE TABLE t (a INT COMMENT N'x')", "attributes: a comment takes no N prefix"),
  no("CREATE TABLE t (a INT COMMENT _latin1'x')", "attributes: a comment takes no introducer"),
  // Refused in a grammar action, with the syntax errno (1064).
  no("CREATE TABLE t (a INT COLLATE latin1_bin COLLATE utf8mb4_bin)", "attributes: one COLLATE"),
  check("CREATE TABLE t (a VARCHAR(3) AUTO_INCREMENT)", "AUTO_INCREMENT on a string"),
  ok("CREATE TABLE t (a INT DEFAULT NULL AUTO_INCREMENT)", "attributes: DEFAULT NULL with AUTO_INCREMENT"),
  check("CREATE TABLE t (a INT DEFAULT 1 AUTO_INCREMENT)", "a DEFAULT with AUTO_INCREMENT"),
  check("CREATE TABLE t (a INT NOT NULL DEFAULT NULL)", "DEFAULT NULL on NOT NULL"),

  // --- CHECK and REFERENCES on a column ---
  ok(
    "CREATE TABLE t (a INT CHECK (a > 0), b INT CONSTRAINT c CHECK (b > 0) ENFORCED)",
    "attributes: CHECK, named and enforced",
  ),
  ok("CREATE TABLE t (a INT CONSTRAINT CHECK (a > 0))", "attributes: CONSTRAINT without a name"),
  ok("CREATE TABLE t (a INT CHECK (a > 0) NOT ENFORCED NOT NULL)", "attributes: NOT ENFORCED then more"),
  no("CREATE TABLE t (a INT CONSTRAINT c NOT NULL)", "attributes: CONSTRAINT leads only a CHECK"),
  no("CREATE TABLE t (a INT CONSTRAINT c UNIQUE)", "attributes: no named UNIQUE on a column"),
  no("CREATE TABLE t (a INT CONSTRAINT c PRIMARY KEY)", "attributes: no named PRIMARY KEY on a column"),
  ok("CREATE TABLE t (a INT REFERENCES u (b))", "attributes: REFERENCES"),
  ok("CREATE TABLE t (a INT REFERENCES u)", "attributes: REFERENCES without columns"),
  ok(
    "CREATE TABLE t (a INT REFERENCES u (b) MATCH FULL ON UPDATE SET DEFAULT ON DELETE NO ACTION)",
    "attributes: REFERENCES with MATCH and actions",
  ),
  ok("CREATE TABLE t (a INT REFERENCES u (b) ON UPDATE CASCADE ON DELETE RESTRICT)", "attributes: ON UPDATE first"),
  no("CREATE TABLE t (a INT REFERENCES u (b) NOT NULL)", "attributes: REFERENCES comes last"),
  no("CREATE TABLE t (a INT CONSTRAINT c REFERENCES u (b))", "attributes: no named REFERENCES"),
  no("CREATE TABLE t (a INT REFERENCES u (b(10) DESC))", "attributes: referenced columns take no length"),

  // --- Generated columns ---
  ok("CREATE TABLE t (a INT AS (1) STORED)", "generated: AS STORED"),
  ok("CREATE TABLE t (a INT GENERATED ALWAYS AS (1) VIRTUAL)", "generated: GENERATED ALWAYS VIRTUAL"),
  ok("CREATE TABLE t (a INT AS (1))", "generated: no storage"),
  ok("CREATE TABLE t (a INT AS (1) NOT NULL COMMENT 'x' UNIQUE)", "generated: attributes after"),
  ok("CREATE TABLE t (a INT, b INT AS (a + 1) STORED NOT NULL)", "generated: an expression over a column"),
  ok("CREATE TABLE t (a INT AS (1) COLLATE utf8mb4_bin)", "generated: COLLATE after"),
  ok("CREATE TABLE t (a VARCHAR(10) COLLATE utf8mb4_bin AS ('x'))", "generated: COLLATE before AS"),
  ok("CREATE TABLE t (a INT AS (1) CHECK (a > 0) REFERENCES u (b))", "generated: CHECK and REFERENCES after"),
  ok("CREATE TABLE t (a INT AS (1) SECONDARY_ENGINE_ATTRIBUTE '{}')", "generated: an engine attribute after"),
  no("CREATE TABLE t (a INT NOT NULL AS (1))", "generated: no attribute before AS"),
  no("CREATE TABLE t (a INT GENERATED AS (1))", "generated: GENERATED needs ALWAYS"),
  no("CREATE TABLE t (a INT AS 1)", "generated: AS needs parentheses"),
  no("CREATE TABLE t (a INT AS (1) VIRTUAL STORED)", "generated: one storage"),
  check("CREATE TABLE t (a INT GENERATED ALWAYS AS (1) STORED DEFAULT 1)", "DEFAULT on a generated column"),
  check("CREATE TABLE t (a INT AS (1) AUTO_INCREMENT)", "AUTO_INCREMENT on a generated column"),
  check("CREATE TABLE t (a INT AS (1) ON UPDATE NOW())", "ON UPDATE on a generated column"),
  check("CREATE TABLE t (a INT AS (1) SRID 0)", "SRID on a generated number"),
  no(
    "CREATE TABLE t (a VARCHAR(10) COLLATE utf8mb4_bin GENERATED ALWAYS AS ('x') STORED COLLATE utf8mb4_bin)",
    "generated: one COLLATE, before or after AS",
  ),

  // --- DEFAULT values ---
  ok("CREATE TABLE t (a INT DEFAULT +1, b INT DEFAULT -1.5, c INT DEFAULT - 1)", "defaults: signed numbers"),
  ok("CREATE TABLE t (a INT DEFAULT TRUE, b INT DEFAULT FALSE)", "defaults: TRUE and FALSE"),
  ok("CREATE TABLE t (a INT DEFAULT NULL)", "defaults: NULL"),
  ok("CREATE TABLE t (a BIT DEFAULT b'1')", "defaults: a bit literal"),
  ok("CREATE TABLE t (a INT DEFAULT 1e3, b INT DEFAULT 0x1F)", "defaults: float and hex"),
  ok("CREATE TABLE t (a INT DEFAULT b'1', b CHAR(2) DEFAULT 0x41)", "defaults: bits and hex on other types"),
  ok("CREATE TABLE t (a VARCHAR(5) DEFAULT 'a' 'b')", "defaults: adjacent strings"),
  ok("CREATE TABLE t (a VARCHAR(5) DEFAULT _latin1'a')", "defaults: an introducer"),
  ok("CREATE TABLE t (a VARCHAR(5) DEFAULT N'a')", "defaults: an N string"),
  ok("CREATE TABLE t (a INT DEFAULT ((1)))", "defaults: an expression in parentheses"),
  ok("CREATE TABLE t (a DATETIME DEFAULT (CURRENT_DATE))", "defaults: CURRENT_DATE in parentheses"),
  ok("CREATE TABLE t (a JSON DEFAULT ('{}'))", "defaults: an expression on JSON"),
  ok("CREATE TABLE t (a INT DEFAULT ('a' 'b'))", "defaults: adjacent strings in an expression"),
  ok("CREATE TABLE t (a INT DEFAULT 'abc')", "defaults: a value the type can't hold"),
  ok("CREATE TABLE t (a DATE DEFAULT '2020-13-01')", "defaults: an invalid date"),
  ok("CREATE TABLE t (a TINYINT DEFAULT 1000)", "defaults: out of range"),
  ok("CREATE TABLE t (a ENUM('x') DEFAULT 'y')", "defaults: not a member"),
  ok("CREATE TABLE t (a VARCHAR(2) DEFAULT 'abcdef')", "defaults: too long"),
  ok("CREATE TABLE t (a GEOMETRY DEFAULT NULL, b TEXT DEFAULT NULL)", "defaults: NULL on TEXT and GEOMETRY"),
  no("CREATE TABLE t (a INT DEFAULT +NULL)", "defaults: no sign on NULL"),
  no("CREATE TABLE t (a INT DEFAULT -TRUE)", "defaults: no sign on TRUE"),
  no("CREATE TABLE t (a INT DEFAULT @v)", "defaults: no variable"),
  no("CREATE TABLE t (a INT DEFAULT ident)", "defaults: no name"),
  no("CREATE TABLE t (a INT DEFAULT 1 + 1)", "defaults: an expression needs parentheses"),
  no("CREATE TABLE t (a DATETIME DEFAULT CURRENT_DATE)", "defaults: CURRENT_DATE needs parentheses"),
  no("CREATE TABLE t (a SERIAL DEFAULT VALUE DEFAULT 1)", "defaults: SERIAL DEFAULT VALUE is not a default"),
  check("CREATE TABLE t (a DATE DEFAULT DATE '2020-01-01')", "a typed literal as a default"),
  check("CREATE TABLE t (a TEXT DEFAULT '')", "a literal default on TEXT"),
  check("CREATE TABLE t (a BLOB DEFAULT x'00')", "a literal default on BLOB"),
  check("CREATE TABLE t (a TEXT DEFAULT 'a' 'b')", "adjacent strings as a TEXT default"),

  // --- NOW defaults ---
  ok("CREATE TABLE t (a DATETIME DEFAULT NOW())", "now: NOW()"),
  ok("CREATE TABLE t (a DATETIME DEFAULT CURRENT_TIMESTAMP())", "now: CURRENT_TIMESTAMP()"),
  ok(
    "CREATE TABLE t (a DATETIME DEFAULT LOCALTIME, b DATETIME DEFAULT LOCALTIMESTAMP(), c DATETIME DEFAULT LOCALTIME())",
    "now: LOCALTIME and LOCALTIMESTAMP",
  ),
  ok("CREATE TABLE t (a DATETIME DEFAULT CURRENT_TIMESTAMP(0))", "now: precision 0"),
  ok(
    "CREATE TABLE t (a TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3))",
    "now: DEFAULT and ON UPDATE with precision",
  ),
  ok("CREATE TABLE t (a TIMESTAMP DEFAULT NOW() ON UPDATE NOW())", "now: DEFAULT and ON UPDATE"),
  ok("CREATE TABLE t (a DATETIME ON UPDATE NOW(), b DATETIME ON UPDATE LOCALTIMESTAMP)", "now: ON UPDATE alone"),
  no("CREATE TABLE t (a DATETIME ON UPDATE 1)", "now: ON UPDATE takes NOW only"),
  no("CREATE TABLE t (a DATETIME DEFAULT NOW ())", "now: a space before ( makes a stored function"),
  ok("CREATE TABLE t (a DATETIME DEFAULT NOW ())", "now: a space before ( under IGNORE_SPACE", {
    modes: ["IGNORE_SPACE"],
  }),
  check("CREATE TABLE t (a INT DEFAULT NOW())", "NOW default on a number"),
  check("CREATE TABLE t (a VARCHAR(10) DEFAULT NOW())", "NOW default on a string"),
  check("CREATE TABLE t (a DATETIME DEFAULT NOW(3))", "NOW precision above the column's"),
  check("CREATE TABLE t (a DATETIME(3) DEFAULT NOW())", "NOW precision below the column's"),
  check("CREATE TABLE t (a DATETIME ON UPDATE NOW(3))", "ON UPDATE precision above the column's"),
  check(
    "CREATE TABLE t (a TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP)",
    "ON UPDATE precision below the column's",
  ),

  // --- Keys ---
  ok("CREATE TABLE t (a INT, PRIMARY KEY USING BTREE (a))", "keys: USING before the parts"),
  ok("CREATE TABLE t (a INT, PRIMARY KEY (a) USING HASH)", "keys: USING after the parts"),
  ok("CREATE TABLE t (a INT, PRIMARY KEY p (a))", "keys: a named PRIMARY KEY"),
  ok("CREATE TABLE t (a INT, CONSTRAINT p PRIMARY KEY (a))", "keys: CONSTRAINT PRIMARY KEY"),
  ok("CREATE TABLE t (a INT, CONSTRAINT PRIMARY KEY (a))", "keys: CONSTRAINT without a name"),
  ok("CREATE TABLE t (a INT, KEY USING BTREE (a))", "keys: KEY USING without a name"),
  ok("CREATE TABLE t (a INT, KEY k USING BTREE (a) USING HASH)", "keys: USING on both sides"),
  ok("CREATE TABLE t (a INT, INDEX k (a) KEY_BLOCK_SIZE = 8 COMMENT 'x' VISIBLE)", "keys: index options"),
  ok(
    "CREATE TABLE t (a INT, INDEX k (a) KEY_BLOCK_SIZE 8 INVISIBLE ENGINE_ATTRIBUTE '{}' SECONDARY_ENGINE_ATTRIBUTE = '{}')",
    "keys: more index options",
  ),
  ok("CREATE TABLE t (a INT, INDEX k (a) COMMENT 'x' COMMENT 'y')", "keys: repeated options"),
  ok("CREATE TABLE t (a INT, KEY k (a) INVISIBLE VISIBLE)", "keys: VISIBLE after INVISIBLE"),
  ok("CREATE TABLE t (a INT, INDEX (a))", "keys: INDEX without a name"),
  ok("CREATE TABLE t (a INT, INDEX `primary` (a))", "keys: an index named primary"),
  ok("CREATE TABLE t (a TEXT, FULLTEXT KEY k (a) WITH PARSER ngram)", "keys: FULLTEXT WITH PARSER"),
  ok("CREATE TABLE t (a TEXT, FULLTEXT INDEX (a))", "keys: FULLTEXT INDEX"),
  ok("CREATE TABLE t (a TEXT, FULLTEXT (a))", "keys: FULLTEXT alone"),
  ok("CREATE TABLE t (a POINT NOT NULL, SPATIAL INDEX (a))", "keys: SPATIAL INDEX"),
  ok("CREATE TABLE t (a POINT NOT NULL, SPATIAL k (a))", "keys: SPATIAL with a name"),
  ok("CREATE TABLE t (a INT, SPATIAL (a) KEY_BLOCK_SIZE 1)", "keys: SPATIAL with an option"),
  ok("CREATE TABLE t (a INT, UNIQUE (a))", "keys: UNIQUE"),
  ok("CREATE TABLE t (a INT, UNIQUE KEY u (a))", "keys: UNIQUE KEY"),
  ok("CREATE TABLE t (a INT, UNIQUE INDEX u USING HASH (a))", "keys: UNIQUE INDEX USING"),
  ok("CREATE TABLE t (a INT, CONSTRAINT c UNIQUE u (a))", "keys: CONSTRAINT UNIQUE with an index name"),
  ok("CREATE TABLE t (a INT, CONSTRAINT c UNIQUE (a))", "keys: CONSTRAINT UNIQUE"),
  ok("CREATE TABLE t (a INT, KEY ((a + 1)))", "keys: an expression part"),
  ok("CREATE TABLE t (a INT, KEY (a, (a * 2) DESC))", "keys: a column and an expression"),
  ok("CREATE TABLE t (a INT, KEY (a(10) ASC, b DESC))", "keys: a length and orders"),
  no("CREATE TABLE t (a INT, INDEX k (a) WITH PARSER ngram)", "keys: WITH PARSER only on FULLTEXT"),
  no("CREATE TABLE t (a INT, PRIMARY KEY (a) WITH PARSER ngram)", "keys: no WITH PARSER on a primary key"),
  no("CREATE TABLE t (a TEXT, FULLTEXT k USING BTREE (a))", "keys: no USING on FULLTEXT"),
  no("CREATE TABLE t (a INT, FULLTEXT (a) USING BTREE)", "keys: no USING after FULLTEXT parts"),
  no("CREATE TABLE t (a INT, CONSTRAINT c KEY (a))", "keys: no CONSTRAINT before KEY"),
  no("CREATE TABLE t (a INT, CONSTRAINT c INDEX (a))", "keys: no CONSTRAINT before INDEX"),
  no("CREATE TABLE t (a INT, KEY (a + 1))", "keys: an expression needs parentheses"),
  no("CREATE TABLE t (a INT, KEY (t.a))", "keys: a part is one name"),
  no("CREATE TABLE t (a INT, KEY ())", "keys: a key needs parts"),
  no("CREATE TABLE t (a INT, KEY k)", "keys: a key needs a part list"),
  no("CREATE TABLE t (a INT, PRIMARY KEY (a) COMMENT 'a' 'b')", "keys: a comment is one string"),

  // --- Foreign keys and CHECK ---
  ok("CREATE TABLE t (a INT, FOREIGN KEY (a) REFERENCES u (b))", "foreign keys: plain"),
  ok("CREATE TABLE t (a INT, FOREIGN KEY fk (a) REFERENCES u (b))", "foreign keys: an index name"),
  ok(
    "CREATE TABLE t (a INT, CONSTRAINT c FOREIGN KEY fk (a) REFERENCES db.u (b) MATCH SIMPLE ON DELETE RESTRICT ON UPDATE NO ACTION)",
    "foreign keys: everything",
  ),
  ok("CREATE TABLE t (a INT, CONSTRAINT FOREIGN KEY (a) REFERENCES u (b))", "foreign keys: CONSTRAINT without a name"),
  ok("CREATE TABLE t (a INT, FOREIGN KEY (a) REFERENCES u)", "foreign keys: no referenced columns"),
  ok(
    "CREATE TABLE t (a INT, FOREIGN KEY (a) REFERENCES u (b) ON UPDATE CASCADE ON DELETE SET NULL)",
    "foreign keys: ON UPDATE first",
  ),
  ok("CREATE TABLE t (a INT, FOREIGN KEY (a) REFERENCES u (b) MATCH PARTIAL)", "foreign keys: MATCH PARTIAL"),
  ok("CREATE TABLE t (a INT, FOREIGN KEY (a(10)) REFERENCES u (b))", "foreign keys: a part length"),
  ok("CREATE TABLE t (a INT, FOREIGN KEY (a DESC) REFERENCES u (b))", "foreign keys: a part order"),
  no(
    "CREATE TABLE t (a INT, FOREIGN KEY (a) REFERENCES u (b) ON DELETE CASCADE ON DELETE CASCADE)",
    "foreign keys: one ON DELETE",
  ),
  no(
    "CREATE TABLE t (a INT, FOREIGN KEY (a) REFERENCES u (b) ON DELETE CASCADE MATCH FULL)",
    "foreign keys: MATCH before the actions",
  ),
  no("CREATE TABLE t (a INT, FOREIGN KEY USING BTREE (a) REFERENCES u (b))", "foreign keys: no USING"),
  ok("CREATE TABLE t (a INT, CHECK (a > 0))", "checks: a table CHECK"),
  ok("CREATE TABLE t (a INT, CONSTRAINT c CHECK (a > 0) NOT ENFORCED)", "checks: named, not enforced"),
  ok("CREATE TABLE t (a INT, CONSTRAINT CHECK (a > 0))", "checks: CONSTRAINT without a name"),
  ok("CREATE TABLE t (a INT CHECK (a IN ('a' 'b', 'c')))", "checks: adjacent strings in a list"),
  ok("CREATE TABLE t (a INT CHECK (a > 0 && a MOD 2 = 0 || a RLIKE 'x'))", "checks: expression spellings"),
  no("CREATE TABLE t (a INT, CHECK (a > 0) ENFORCED ENFORCED)", "checks: one ENFORCED"),
  no("CREATE TABLE t (a INT, CHECK a > 0)", "checks: CHECK needs parentheses"),

  // --- Table options ---
  ok(
    "CREATE TABLE t (a INT) ENGINE=InnoDB AUTO_INCREMENT=5 AVG_ROW_LENGTH=1 DEFAULT CHARACTER SET=utf8mb4 CHECKSUM=1 DEFAULT COLLATE=utf8mb4_bin COMMENT='x' COMPRESSION='zlib' CONNECTION='c' DATA DIRECTORY='/d' INDEX DIRECTORY='/i' DELAY_KEY_WRITE=1 ENCRYPTION='N' INSERT_METHOD=LAST KEY_BLOCK_SIZE=8 MAX_ROWS=10 MIN_ROWS=1 PACK_KEYS=DEFAULT PASSWORD='p' ROW_FORMAT=DYNAMIC STATS_AUTO_RECALC=DEFAULT STATS_PERSISTENT=0 STATS_SAMPLE_PAGES=DEFAULT TABLESPACE ts STORAGE DISK UNION=(a,b) AUTOEXTEND_SIZE=4M",
    "options: every option",
  ),
  ok("CREATE TABLE t (a INT, PRIMARY KEY (a)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4", "options: a mysqldump tail"),
  ok("CREATE TABLE t (a INT, PRIMARY KEY (a)) ENGINE InnoDB, CHARSET utf8mb4", "options: no =, a comma"),
  ok(
    "CREATE TABLE t (a INT) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci",
    "options: CHARSET and COLLATE",
  ),
  ok("CREATE TABLE t (a INT) ENGINE='InnoDB'", "options: an engine as a string"),
  ok('CREATE TABLE t (a INT) ENGINE="InnoDB"', "options: an engine in double quotes"),
  ok("CREATE TABLE t (a INT) CHARSET utf8mb4 COLLATE utf8mb4_bin", "options: CHARSET without ="),
  ok("CREATE TABLE t (a INT) CHARACTER SET = binary", "options: CHARACTER SET binary"),
  ok("CREATE TABLE t (a INT) CHARSET 'utf8mb4'", "options: a character set as a string"),
  ok("CREATE TABLE t (a INT) ENGINE InnoDB ENGINE MyISAM", "options: a repeated option"),
  ok("CREATE TABLE t (a INT) ROW_FORMAT=COMPACT", "options: ROW_FORMAT"),
  ok("CREATE TABLE t (a INT) PACK_KEYS=1 CHECKSUM 0 DELAY_KEY_WRITE 0", "options: numbers without ="),
  ok("CREATE TABLE t (a INT) STATS_AUTO_RECALC=1", "options: STATS_AUTO_RECALC"),
  ok("CREATE TABLE t (a INT) INSERT_METHOD=NO", "options: INSERT_METHOD NO"),
  ok("CREATE TABLE t (a INT) INSERT_METHOD=FIRST", "options: INSERT_METHOD FIRST"),
  ok("CREATE TABLE t (a INT) UNION=()", "options: an empty UNION"),
  ok("CREATE TABLE t (a INT) UNION (db.a)", "options: a qualified UNION"),
  ok("CREATE TABLE t (a INT) TABLESPACE=ts", "options: TABLESPACE ="),
  ok("CREATE TABLE t (a INT) TABLESPACE ts STORAGE MEMORY", "options: TABLESPACE STORAGE"),
  ok("CREATE TABLE t (a INT) STORAGE DISK", "options: STORAGE alone"),
  ok("CREATE TABLE t (a INT) AUTO_INCREMENT=1.5", "options: a decimal AUTO_INCREMENT"),
  ok("CREATE TABLE t (a INT) MAX_ROWS=18446744073709551615", "options: MAX_ROWS at its limit"),
  ok("CREATE TABLE t (a INT) AUTOEXTEND_SIZE=64", "options: AUTOEXTEND_SIZE as a number"),
  ok("CREATE TABLE t (a INT) AUTOEXTEND_SIZE=4M ENCRYPTION 'Y'", "options: a size and ENCRYPTION"),
  ok("CREATE TABLE t (a INT) START TRANSACTION", "options: START TRANSACTION"),
  ok(
    "CREATE TABLE t (a INT) ENGINE_ATTRIBUTE='{}' SECONDARY_ENGINE=rapid SECONDARY_ENGINE_ATTRIBUTE='{}'",
    "options: secondary engine",
  ),
  ok("CREATE TABLE t (a INT) SECONDARY_ENGINE=NULL", "options: SECONDARY_ENGINE NULL"),
  ok("CREATE TABLE t (a INT) PASSWORD 'x'", "options: PASSWORD"),
  ok("CREATE TABLE t (a INT) DATA DIRECTORY '/d'", "options: DATA DIRECTORY without ="),
  ok("CREATE TABLE t (a INT) ENGINE=InnoDB, INDEX DIRECTORY='/i'", "options: INDEX DIRECTORY after a comma"),
  ok('CREATE TABLE t (a INT) CONNECTION="c"', "options: a double-quoted string"),
  ok("CREATE TABLE t (a INT) COMMENT 'a\\\\b'", "options: a backslash in a comment"),
  ok("CREATE TABLE t (a INT) COMMENT 'a\\b'", "options: a backslash kept under NO_BACKSLASH_ESCAPES", NO_BACKSLASH),
  ok(
    "CREATE TABLE t (a VARCHAR(5) DEFAULT 'a\\b' COMMENT 'c\\d')",
    "attributes: backslashes in a default and a comment under NO_BACKSLASH_ESCAPES",
    NO_BACKSLASH,
  ),
  no("CREATE TABLE t (a INT) TYPE=InnoDB", "options: no TYPE"),
  no("CREATE TABLE t (a INT) DEFAULT CHARSET DEFAULT", "options: CHARSET takes no DEFAULT"),
  no("CREATE TABLE t (a INT) COLLATE DEFAULT", "options: COLLATE takes no DEFAULT"),
  no("CREATE TABLE t (a INT), ENGINE=InnoDB", "options: no comma before the first"),
  no("CREATE TABLE t (a INT) ENGINE=InnoDB,,CHARSET=latin1", "options: no doubled comma"),
  no("CREATE TABLE t (a INT) ENGINE=InnoDB, CHARSET=latin1,", "options: no trailing comma"),
  no("CREATE TABLE t (a INT) ROW_FORMAT='DYNAMIC'", "options: ROW_FORMAT takes no string"),
  no("CREATE TABLE t (a INT) ROW_FORMAT=NOSUCH", "options: ROW_FORMAT takes a known word"),
  no("CREATE TABLE t (a INT) PACK_KEYS=2", "options: PACK_KEYS takes 0, 1 or DEFAULT"),
  no("CREATE TABLE t (a INT) STATS_PERSISTENT=2", "options: STATS_PERSISTENT takes 0, 1 or DEFAULT"),
  no("CREATE TABLE t (a INT) INSERT_METHOD=MIDDLE", "options: INSERT_METHOD takes a known word"),
  no("CREATE TABLE t (a INT) AUTO_INCREMENT=0x10", "options: AUTO_INCREMENT takes no hex"),
  no("CREATE TABLE t (a INT) AUTO_INCREMENT=-1", "options: AUTO_INCREMENT takes no sign"),
  no("CREATE TABLE t (a INT) KEY_BLOCK_SIZE=1K", "options: KEY_BLOCK_SIZE takes no unit"),
  no("CREATE TABLE t (a INT) AUTOEXTEND_SIZE '4M'", "options: AUTOEXTEND_SIZE takes no string"),
  no("CREATE TABLE t (a INT) COMMENT 'a' 'b'", "options: a comment is one string"),
  no("CREATE TABLE t (a INT) COMMENT=_latin1'x'", "options: a comment takes no introducer"),
  no("CREATE TABLE t (a INT) SECONDARY_LOAD='1'", "options: no SECONDARY_LOAD"),
  no("CREATE TABLE t (a INT) DEFAULT ENGINE=InnoDB", "options: no DEFAULT before ENGINE"),
  no("CREATE TABLE t (a INT) DEFAULT COMMENT='x'", "options: no DEFAULT before COMMENT"),
  no("CREATE TABLE t (a INT) DATA DIRECTORY = 'a' 'b'", "options: a directory is one string"),
  no("CREATE TABLE t (a INT) ENCRYPTION=N", "options: ENCRYPTION takes a string"),
  no("CREATE TABLE t (a INT) COMPRESSION=NONE", "options: COMPRESSION takes a string"),
  check("CREATE TABLE t (a VARCHAR(10)) ENGINE=NoSuch", "unknown storage engine"),
  check("CREATE TABLE t (a VARCHAR(10)) CHARSET=nosuch", "unknown table character set"),
  // Refused in a grammar action, with the syntax errno (1064).
  no("CREATE TABLE t (a INT) STATS_SAMPLE_PAGES=0", "options: STATS_SAMPLE_PAGES from 1"),

  // --- Partitioning ---
  ok("CREATE TABLE t (a INT) PARTITION BY HASH(a) PARTITIONS 4", "partitions: HASH"),
  ok("CREATE TABLE t (a INT) PARTITION BY LINEAR HASH (a) PARTITIONS 4", "partitions: LINEAR HASH"),
  ok("CREATE TABLE t (a INT) PARTITION BY KEY (a) PARTITIONS 4", "partitions: KEY"),
  ok("CREATE TABLE t (a INT) PARTITION BY LINEAR KEY ALGORITHM=2 (a)", "partitions: LINEAR KEY ALGORITHM"),
  ok("CREATE TABLE t (a INT) PARTITION BY KEY ()", "partitions: KEY without columns"),
  ok("CREATE TABLE t (a INT) PARTITION BY HASH (a + 1)", "partitions: HASH of an expression"),
  ok(
    "CREATE TABLE t (a INT) PARTITION BY RANGE (a) (PARTITION p0 VALUES LESS THAN (10), PARTITION p1 VALUES LESS THAN MAXVALUE)",
    "partitions: RANGE",
  ),
  ok(
    "CREATE TABLE t (a INT) PARTITION BY RANGE (a) (PARTITION p0 VALUES LESS THAN (MAXVALUE))",
    "partitions: MAXVALUE in parentheses",
  ),
  ok(
    "CREATE TABLE t (a INT) PARTITION BY RANGE COLUMNS (a, b) (PARTITION p0 VALUES LESS THAN (1, MAXVALUE))",
    "partitions: RANGE COLUMNS",
  ),
  ok(
    "CREATE TABLE t (a INT) PARTITION BY RANGE COLUMNS (a) (PARTITION p0 VALUES LESS THAN ('a'))",
    "partitions: RANGE COLUMNS with a string",
  ),
  ok("CREATE TABLE t (a INT) PARTITION BY LIST (a) (PARTITION p0 VALUES IN (1, 2, NULL))", "partitions: LIST"),
  ok(
    "CREATE TABLE t (a INT) PARTITION BY LIST COLUMNS (a, b) (PARTITION p0 VALUES IN ((1, 2), (3, 4)))",
    "partitions: LIST COLUMNS",
  ),
  ok(
    "CREATE TABLE t (a INT) PARTITION BY LIST (a) (PARTITION p0 VALUES IN (1 + 1))",
    "partitions: an expression value",
  ),
  ok(
    "CREATE TABLE t (a INT) PARTITION BY LIST (a) (PARTITION p VALUES IN ('a' 'b', 'c'))",
    "partitions: adjacent strings in a list",
  ),
  ok(
    "CREATE TABLE t (a INT) PARTITION BY RANGE (a) PARTITIONS 2 (PARTITION p0 VALUES LESS THAN (1), PARTITION p1 VALUES LESS THAN (2))",
    "partitions: PARTITIONS and definitions",
  ),
  ok(
    "CREATE TABLE t (a INT) PARTITION BY RANGE (a) SUBPARTITION BY HASH (a) SUBPARTITIONS 2 (PARTITION p0 VALUES LESS THAN (1))",
    "partitions: SUBPARTITION BY HASH",
  ),
  ok(
    "CREATE TABLE t (a INT) PARTITION BY RANGE (a) SUBPARTITION BY LINEAR KEY ALGORITHM=1 (a) (PARTITION p0 VALUES LESS THAN (1) (SUBPARTITION s0, SUBPARTITION s1))",
    "partitions: subpartition definitions",
  ),
  ok(
    "CREATE TABLE t (a INT) PARTITION BY HASH (a) (PARTITION p0 ENGINE=InnoDB COMMENT='c' DATA DIRECTORY='/d' INDEX DIRECTORY='/i' MAX_ROWS=1 MIN_ROWS=0 TABLESPACE=ts NODEGROUP=0, PARTITION p1 STORAGE ENGINE InnoDB)",
    "partitions: partition options",
  ),
  ok(
    "CREATE TABLE t (a INT) PARTITION BY HASH (a) (PARTITION p0 ENGINE InnoDB COMMENT 'c')",
    "partitions: options without =",
  ),
  ok("CREATE TABLE t (a INT) PARTITION BY HASH (a) (PARTITION p0, PARTITION p1)", "partitions: bare definitions"),
  ok(
    "CREATE TABLE t (a INT) PARTITION BY RANGE (a) (PARTITION p0 VALUES LESS THAN (1) (SUBPARTITION s0 ENGINE=InnoDB))",
    "partitions: subpartition options",
  ),
  ok(
    "CREATE TABLE t (a INT) PARTITION BY RANGE (a) (PARTITION `p 0` VALUES LESS THAN (1))",
    "partitions: a quoted name",
  ),
  ok("CREATE TABLE t (a INT) ENGINE=InnoDB PARTITION BY HASH (a)", "partitions: after options"),
  ok(
    "CREATE TABLE t (a INT) /*!50100 PARTITION BY RANGE (a) (PARTITION p0 VALUES LESS THAN (10) ENGINE = InnoDB) */",
    "partitions: in a versioned comment",
  ),
  no("CREATE TABLE t (a INT) PARTITION BY KEY ALGORITHM=3 (a)", "partitions: ALGORITHM 1 or 2"),
  no("CREATE TABLE t (a INT) PARTITION BY HASH ()", "partitions: HASH needs an expression"),
  no(
    "CREATE TABLE t (a INT) PARTITION BY RANGE (a) SUBPARTITION BY RANGE (a) (PARTITION p0 VALUES LESS THAN (1))",
    "partitions: no RANGE subpartitions",
  ),
  no("CREATE TABLE t (a INT) PARTITION BY HASH (a) PARTITIONS 4 ENGINE=InnoDB", "partitions: no options after"),
  no("CREATE TABLE t (a INT) PARTITION BY SYSTEM_TIME", "partitions: no SYSTEM_TIME"),
  no(
    "CREATE TABLE t (a INT) PARTITION BY RANGE COLUMNS () (PARTITION p0 VALUES LESS THAN ())",
    "partitions: RANGE COLUMNS needs columns",
  ),
  no("CREATE TABLE t (a INT) PARTITION BY LIST (a) (PARTITION p0 VALUES IN ())", "partitions: VALUES IN needs values"),
  no(
    "CREATE TABLE t (a INT) PARTITION BY LIST (a) (PARTITION p0 VALUES IN ((1),(2)))",
    "partitions: rows in VALUES IN need LIST COLUMNS over several columns",
  ),
  no("CREATE TABLE t (a INT) PARTITION BY LIST (a) (PARTITION p0 VALUES IN ((1)))", "partitions: one row in VALUES IN"),
  no(
    "CREATE TABLE t (a INT) PARTITION BY LIST (a) (PARTITION p0 VALUES IN ((1)+1, 2))",
    "partitions: VALUES IN can't start with a parenthesised operand",
  ),
  no(
    "CREATE TABLE t (a INT) PARTITION BY LIST COLUMNS (a) (PARTITION p0 VALUES IN ((1),(2)))",
    "partitions: a row in VALUES IN over one column",
  ),
  no(
    "CREATE TABLE t (a INT, b INT) PARTITION BY LIST COLUMNS (a, b) (PARTITION p0 VALUES IN ((1,2), 3))",
    "partitions: VALUES IN starting with a row takes only rows",
  ),
  no(
    "CREATE TABLE t (a INT, b INT) PARTITION BY LIST COLUMNS (a, b) (PARTITION p0 VALUES IN ((1,2) + 1))",
    "partitions: a row is not an operand in VALUES IN",
  ),
  no(
    "CREATE TABLE t (a INT, b INT) PARTITION BY LIST COLUMNS (a, b) (PARTITION p0 VALUES IN (1, 2))",
    "partitions: LIST COLUMNS over several columns needs rows",
  ),
  ok(
    "CREATE TABLE t (a INT) PARTITION BY LIST (a) (PARTITION p0 VALUES IN (1, (2)))",
    "partitions: a parenthesised value after the first",
  ),
  check(
    "CREATE TABLE t (a INT) PARTITION BY RANGE (a) (PARTITION p0 VALUES IN ((1),(2)))",
    "rows in VALUES IN under RANGE",
  ),
  check(
    "CREATE TABLE t (a INT, b INT) PARTITION BY RANGE COLUMNS (a,b) (PARTITION p0 VALUES IN ((1,2)))",
    "rows in VALUES IN under RANGE COLUMNS",
  ),
  check(
    "CREATE TABLE t (a INT) PARTITION BY HASH (a) (PARTITION p0 VALUES IN ((1),(2)))",
    "rows in VALUES IN under HASH",
  ),
  check(
    "CREATE TABLE t (a INT) PARTITION BY RANGE (a) (PARTITION p0 VALUES IN (MAXVALUE))",
    "MAXVALUE in VALUES IN under RANGE",
  ),
  check(
    "CREATE TABLE t (a INT) PARTITION BY RANGE (a) (PARTITION p0 VALUES IN ((1, MAXVALUE)))",
    "MAXVALUE in a VALUES IN row under RANGE",
  ),
  no(
    "CREATE TABLE t (a INT) PARTITION BY LIST (a) (PARTITION p0 VALUES IN (MAXVALUE))",
    "partitions: no MAXVALUE in VALUES IN under LIST",
  ),
  no(
    "CREATE TABLE t (a INT, b INT) PARTITION BY RANGE (a) (PARTITION p0 VALUES IN ((1),2))",
    "partitions: VALUES IN mixing a row and a value outside LIST",
  ),
  check(
    "CREATE TABLE t (a INT, b INT) PARTITION BY LIST COLUMNS (a, b) (PARTITION p0 VALUES IN ((1,2), (3,4,5)))",
    "a VALUES IN row of another width than the columns",
  ),
  ok(
    "CREATE TABLE t (a INT) PARTITION BY RANGE (a) (PARTITION p0 VALUES LESS THAN ((1)+1))",
    "partitions: a parenthesised LESS THAN operand",
  ),
  no("CREATE TABLE t (a INT) PARTITION BY LIST (a) (PARTITION p0 DEFAULT)", "partitions: no DEFAULT partition"),
  no(
    "CREATE TABLE t (a INT) PARTITION BY KEY (a) PARTITIONS 2 SUBPARTITIONS 2",
    "partitions: SUBPARTITIONS needs SUBPARTITION BY",
  ),
  no(
    "CREATE TABLE t (a INT) PARTITION BY RANGE (a) (PARTITION p0 VALUES LESS THAN (1) ENGINE=InnoDB, PARTITION p1 VALUES LESS THAN (2) COMMENT 'a' 'b')",
    "partitions: a comment is one string",
  ),
  check("CREATE TABLE t (a INT) PARTITION BY HASH(a) PARTITIONS 0", "zero partitions"),
  no("CREATE TABLE t (a INT) PARTITION BY HASH (a) PARTITIONS 1.5", "partitions: a whole partition count"),
  check(
    "CREATE TABLE t (a INT) PARTITION BY HASH (a) (PARTITION p0 VALUES LESS THAN (1))",
    "VALUES LESS THAN outside RANGE",
  ),
  check(
    "CREATE TABLE t (a INT) PARTITION BY LIST (a) (PARTITION p0 VALUES LESS THAN (1))",
    "VALUES LESS THAN in a LIST table",
  ),
  check("CREATE TABLE t (a INT) PARTITION BY RANGE (a) (PARTITION p VALUES IN (1))", "VALUES IN outside LIST"),
  no("CREATE TABLE t (a INT) PARTITION BY RANGE (a) (PARTITION p0)", "partitions: a RANGE partition needs values"),
  check("CREATE TABLE t (a INT) PARTITION BY RANGE (a)", "a RANGE table without definitions"),

  // --- CREATE INDEX ---
  ok("CREATE INDEX i ON t (a)", "create index: plain"),
  ok("CREATE INDEX i ON t (a) USING BTREE", "create index: USING after"),
  ok("CREATE INDEX i USING BTREE ON t (a) USING HASH", "create index: USING on both sides"),
  ok("CREATE INDEX i ON db.t (a(10) DESC, (a + 1))", "create index: parts"),
  ok("CREATE INDEX i ON t (a) COMMENT 'x' INVISIBLE KEY_BLOCK_SIZE 4", "create index: options"),
  ok("CREATE INDEX i ON t (a) ALGORITHM DEFAULT LOCK DEFAULT", "create index: ALGORITHM and LOCK without ="),
  ok("CREATE INDEX i ON t (a) ALGORITHM = DEFAULT LOCK DEFAULT", "create index: ALGORITHM ="),
  ok("CREATE INDEX i ON t (a) LOCK=SHARED ALGORITHM=COPY", "create index: LOCK first"),
  ok("CREATE INDEX i ON t (a) LOCK=NONE ALGORITHM=INPLACE", "create index: LOCK NONE first"),
  ok("CREATE INDEX i ON t (a) ALGORITHM=INSTANT", "create index: INSTANT"),
  ok("CREATE UNIQUE INDEX i USING HASH ON t (a) ALGORITHM=INPLACE LOCK=NONE", "create index: UNIQUE with a tail"),
  ok("CREATE FULLTEXT INDEX i ON t (a) WITH PARSER ngram", "create index: FULLTEXT"),
  ok("CREATE SPATIAL INDEX i ON t (a)", "create index: SPATIAL"),
  ok("CREATE UNIQUE INDEX i ON t (a)", "create index: UNIQUE"),
  ok("CREATE INDEX `primary` ON t (a)", "create index: named primary"),
  no("CREATE INDEX i ON t (a) ALGORITHM=INPLACE ALGORITHM=COPY", "create index: one ALGORITHM"),
  no("CREATE INDEX i ON t (a) LOCK=EXCLUSIVE COMMENT 'x'", "create index: options before the tail"),
  no("CREATE INDEX i ON t (a) VISIBLE ALGORITHM=INPLACE COMMENT 'x'", "create index: no option after ALGORITHM"),
  no("CREATE FULLTEXT INDEX i USING BTREE ON t (a)", "create index: no USING on FULLTEXT"),
  no("CREATE INDEX IF NOT EXISTS i ON t (a)", "create index: no IF NOT EXISTS"),
  no("CREATE INDEX ON t (a)", "create index: a name is needed"),
  no("CREATE INDEX db.i ON t (a)", "create index: one name part"),
  no("CREATE INDEX i ON t ()", "create index: parts are needed"),
  no("CREATE INDEX i ON t (a) WHERE a > 0", "create index: no WHERE"),
  no("CREATE ONLINE INDEX i ON t (a)", "create index: no ONLINE"),
  check("CREATE INDEX i ON t (a) ALGORITHM=NOSUCH", "unknown ALGORITHM"),
  check("CREATE INDEX i ON t (a) LOCK=NOSUCH", "unknown LOCK"),

  // --- More forms, from probing the grammar ---
  ok("CREATE TABLE t (a INT, KEY k TYPE BTREE (a))", "keys: TYPE for USING"),
  ok("CREATE TABLE t (a INT, KEY k (a) TYPE BTREE)", "keys: TYPE after the parts"),
  ok("CREATE INDEX i TYPE BTREE ON t (a)", "create index: TYPE for USING"),
  ok("CREATE TABLE t (a INT, KEY ((a = 1)))", "keys: a comparison in an expression part"),
  no("CREATE TABLE t (a INT) PARTITION BY HASH (a = 1)", "partitions: HASH takes no comparison"),
  no(
    "CREATE TABLE t (a INT) PARTITION BY LIST (a) (PARTITION p VALUES IN (a = 1))",
    "partitions: values take no comparison",
  ),
  ok("CREATE TABLE t (a INT DEFAULT 'a' COLLATE utf8mb4_bin)", "attributes: COLLATE after a string default"),
  ok(
    "CREATE TABLE t (a INT DEFAULT X'41', b INT DEFAULT _utf8mb4 X'41', c INT DEFAULT _utf8mb4 0x41)",
    "defaults: hex with and without an introducer",
  ),
  ok("CREATE TABLE t (a INT DEFAULT -1e3)", "defaults: a signed float"),
  no("CREATE TABLE t (a INT DEFAULT - 0x1)", "defaults: no sign on hex"),
  no("CREATE TABLE t (a INT DEFAULT +'1')", "defaults: no sign on a string"),
  no("CREATE TABLE t (a INT DEFAULT {d '2020-01-01'})", "defaults: no ODBC literal"),
  check("CREATE TABLE t (a DATETIME DEFAULT TIMESTAMP '2020-01-01 00:00:00')", "a TIMESTAMP literal as a default"),
  ok("CREATE TABLE t (a DATETIME DEFAULT CURRENT_TIMESTAMP ())", "now: CURRENT_TIMESTAMP is not space-sensitive"),
  ok("CREATE TABLE t (a DATETIME DEFAULT LOCALTIME ())", "now: LOCALTIME is not space-sensitive"),
  no("CREATE TABLE t (a DATETIME DEFAULT NOW/**/())", "now: a comment before ( makes a stored function"),
  ok("CREATE TABLE t (a DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE NOW(3))", "now: NOW(3) on update"),
  ok('CREATE TABLE t (a INT COMMENT "x")', "attributes: a double-quoted comment"),
  ok("CREATE TABLE t (a VARCHAR(3) CHARACTER SET 'latin1')", "types: a character set as a string"),
  ok("CREATE TABLE t (a VARCHAR(3) CHARSET binary BINARY)", "types: CHARSET binary BINARY"),
  no("CREATE TABLE t (a VARCHAR(3) BINARY BINARY)", "types: one BINARY"),
  no("CREATE TABLE t (a VARCHAR(3) ASCII ASCII)", "types: one ASCII"),
  no("CREATE TABLE t (a VARCHAR(3) BYTE BINARY)", "types: no BINARY with BYTE"),
  ok("CREATE TABLE t (a VARCHAR(3) BINARY UNICODE)", "types: BINARY before UNICODE"),
  ok("CREATE TABLE t (a NCHAR(3) BINARY)", "types: BINARY on NCHAR"),
  ok("CREATE TABLE t (a NVARCHAR(3) BINARY)", "types: BINARY on NVARCHAR"),
  ok("CREATE TABLE t (a LONG VARCHAR CHARSET latin1)", "types: a character set on LONG VARCHAR"),
  ok("CREATE TABLE t (a LONG CHARSET latin1 BINARY)", "types: a character set on LONG"),
  ok("CREATE TABLE t (a TEXT(10) CHARSET latin1)", "types: a character set on TEXT(n)"),
  ok("CREATE TABLE t (a TINYTEXT BINARY)", "types: BINARY on TINYTEXT"),
  ok("CREATE TABLE t (a SET('a') BINARY)", "types: BINARY on SET"),
  ok("CREATE TABLE t (a ENUM('a') ASCII)", "types: ASCII on ENUM"),
  ok("CREATE TABLE t (a INT UNSIGNED UNSIGNED)", "types: two UNSIGNEDs"),
  ok("CREATE TABLE t (a DECIMAL ZEROFILL)", "types: DECIMAL ZEROFILL"),
  ok("CREATE TABLE t (a FLOAT(7) UNSIGNED)", "types: FLOAT(p) UNSIGNED"),
  ok("CREATE TABLE t (a YEAR UNSIGNED)", "types: YEAR UNSIGNED"),
  ok("CREATE TABLE t (a YEAR(4) ZEROFILL)", "types: YEAR(4) ZEROFILL"),
  ok("CREATE TABLE t (a DOUBLE PRECISION UNSIGNED)", "types: DOUBLE PRECISION UNSIGNED"),
  no("CREATE TABLE t (a BINARY(3) BINARY)", "types: no BINARY on BINARY(n)"),
  ok("CREATE TABLE t (a CHAR BYTE)", "types: CHAR BYTE"),
  no("CREATE TABLE t (a VARBINARY)", "types: VARBINARY needs a length"),
  no("CREATE TABLE t (a NATIONAL VARCHAR)", "types: NATIONAL VARCHAR needs a length"),
  no("CREATE TABLE t (a TIME(3.5))", "types: fractional seconds are whole"),
  no("CREATE TABLE t (a DECIMAL(5.5,2))", "types: a DECIMAL precision is whole"),
  ok("CREATE TABLE t (a FLOAT(7.5))", "types: a decimal FLOAT precision"),
  ok("CREATE TABLE t (a INT(11.0))", "types: a decimal width"),
  ok("CREATE TABLE t (a BIT(1.5))", "types: a decimal BIT width"),
  ok("CREATE TABLE t (a INT SERIAL DEFAULT VALUE SERIAL DEFAULT VALUE)", "attributes: two SERIAL DEFAULT VALUEs"),
  ok("CREATE TABLE t (a INT PRIMARY KEY KEY)", "attributes: PRIMARY KEY then KEY"),
  ok("CREATE TABLE t (a INT NOT NULL NOT SECONDARY)", "attributes: NOT NULL then NOT SECONDARY"),
  no("CREATE TABLE t (a INT COLUMN_FORMAT NOSUCH)", "attributes: COLUMN_FORMAT takes a known word"),
  no("CREATE TABLE t (a INT ENGINE_ATTRIBUTE = '{}' '{}')", "attributes: an engine attribute is one string"),
  no("CREATE TABLE t (a INT ENGINE_ATTRIBUTE = N'x')", "attributes: an engine attribute takes no N prefix"),
  no("CREATE TABLE t (a POINT SRID -1)", "attributes: SRID takes no sign"),
  ok("CREATE TABLE t (a POINT SRID 0x10)", "attributes: SRID in hex"),
  ok("CREATE TABLE t (a INT CHECK (a > 0) CHECK (a < 9))", "attributes: two CHECKs"),
  ok(
    "CREATE TABLE t (a INT CONSTRAINT `c` CHECK (a > 0) NOT ENFORCED ENFORCED)",
    "attributes: enforcement repeated after a CHECK",
  ),
  no("CREATE TABLE t (a INT ENFORCED)", "attributes: ENFORCED needs a CHECK"),
  no("CREATE TABLE t (a INT NOT NULL NOT ENFORCED)", "attributes: NOT ENFORCED needs a CHECK"),
  no("CREATE TABLE t (a INT CHECK (a > 0) NOT NULL ENFORCED)", "attributes: ENFORCED right after its CHECK"),
  ok("CREATE TABLE t (a INT REFERENCES db.u (b))", "attributes: a qualified reference"),
  no("CREATE TABLE t (a INT REFERENCES u ())", "attributes: referenced columns can't be empty"),
  ok(
    "CREATE TABLE t (a INT REFERENCES u (b) ON DELETE SET DEFAULT ON UPDATE SET NULL)",
    "attributes: SET DEFAULT and SET NULL",
  ),
  no("CREATE TABLE t (a INT REFERENCES u (b) MATCH FULL MATCH FULL)", "attributes: one MATCH"),
  no("CREATE TABLE t (a INT REFERENCES u (b) ON UPDATE CASCADE ON UPDATE CASCADE)", "attributes: one ON UPDATE"),
  no("CREATE TABLE t (a INT REFERENCES u (b) REFERENCES v (c))", "attributes: one REFERENCES"),
  ok("CREATE TABLE t (a INT AS (1) STORED REFERENCES u (b))", "generated: REFERENCES after STORED"),
  ok(
    "CREATE TABLE t (a INT GENERATED ALWAYS AS (1) VIRTUAL NOT NULL REFERENCES u (b))",
    "generated: attributes then REFERENCES",
  ),

  no("CREATE TABLE t (a DATETIME DEFAULT NOW)", "now: NOW needs parentheses"),
  no("CREATE TABLE t (a INT) PARTITION BY KEY ALGORITHM 2 (a)", "partitions: ALGORITHM needs ="),
  no("CREATE SPATIAL INDEX i USING BTREE ON t (a)", "create index: no USING on SPATIAL"),
  no("CREATE TABLE t (a INT, KEY (a(1.5)))", "keys: a part length is whole"),
  ok("CREATE TABLE t (a INT) TABLE_CHECKSUM=1", "options: TABLE_CHECKSUM"),
  ok("CREATE TABLE t (a INT, KEY k USING RTREE (a))", "keys: RTREE"),
  ok("CREATE TABLE t (a INT) PARTITION BY KEY (a) (PARTITION p STORAGE ENGINE=InnoDB)", "partitions: STORAGE ENGINE ="),
  no("CREATE TABLE t (a INT) PARTITION BY LIST (a) (PARTITION p0)", "partitions: a LIST partition needs values"),

  no("CREATE TABLE t (a INT, CHECK (a > 0) NOT ENFORCED)", "checks: NOT ENFORCED under HIGH_NOT_PRECEDENCE", {
    modes: ["HIGH_NOT_PRECEDENCE"],
  }),
  no("CREATE TABLE t (a INT CHECK (a > 0) NOT ENFORCED)", "attributes: NOT ENFORCED under HIGH_NOT_PRECEDENCE", {
    modes: ["HIGH_NOT_PRECEDENCE"],
  }),
  ok(
    "CREATE TABLE IF NOT EXISTS t (a INT NOT NULL NOT SECONDARY CHECK (a > 0) ENFORCED)",
    "attributes: NOT NULL and NOT SECONDARY under HIGH_NOT_PRECEDENCE",
    { modes: ["HIGH_NOT_PRECEDENCE"] },
  ),

  // --- Partitioning and numbers, against MySQL's grammar in detail ---
  no(
    "CREATE TABLE t (a INT, b INT) PARTITION BY LIST COLUMNS (a, b) (PARTITION p0 VALUES IN ((1)))",
    "partitions: a VALUES IN row narrower than the columns",
  ),
  no(
    "CREATE TABLE t (a INT, b INT) PARTITION BY LIST COLUMNS (a, b) (PARTITION p0 VALUES IN ((1, 2), (3)))",
    "partitions: a later VALUES IN row narrower than the columns",
  ),
  no(
    "CREATE TABLE t (a INT, b INT) PARTITION BY RANGE COLUMNS (a, b) (PARTITION p0 VALUES LESS THAN (1))",
    "partitions: a VALUES LESS THAN list narrower than the columns",
  ),
  no(
    "CREATE TABLE t (a INT, b INT) PARTITION BY RANGE COLUMNS (a, b) (PARTITION p0 VALUES LESS THAN (MAXVALUE))",
    "partitions: one MAXVALUE for several COLUMNS",
  ),
  no(
    "CREATE TABLE t (a INT, b INT) PARTITION BY RANGE COLUMNS (a, b) (PARTITION p0 VALUES LESS THAN MAXVALUE)",
    "partitions: bare MAXVALUE over several COLUMNS",
  ),
  check(
    "CREATE TABLE t (a INT, b INT) PARTITION BY RANGE COLUMNS (a, b) (PARTITION p0 VALUES LESS THAN (1, 2, 3))",
    "a VALUES LESS THAN list wider than the columns",
  ),
  ok(
    "CREATE TABLE t (a INT) PARTITION BY RANGE (a) SUBPARTITION BY HASH (a) (PARTITION p0 VALUES LESS THAN (1) (SUBPARTITION 's0', SUBPARTITION \"s1\"))",
    "partitions: a subpartition named by a string",
  ),
  no(
    "CREATE TABLE t (a INT) PARTITION BY RANGE (a) (PARTITION 'p0' VALUES LESS THAN (1))",
    "partitions: a partition name is no string",
  ),
  no(
    "CREATE TABLE t (a INT) PARTITION BY RANGE (a) SUBPARTITION BY KEY () (PARTITION p0 VALUES LESS THAN (1))",
    "partitions: SUBPARTITION BY KEY needs columns",
  ),
  no("CREATE TABLE t (a INT) PARTITION BY HASH (RAND())", "partitions: no RAND() in a partition expression"),
  no("CREATE TABLE t (a INT) PARTITION BY HASH (a + @x)", "partitions: no user variable in a partition expression"),
  no(
    "CREATE TABLE t (a INT) PARTITION BY HASH (@@sql_mode)",
    "partitions: no system variable in a partition expression",
  ),
  no("CREATE TABLE t (a INT) PARTITION BY HASH (CURRENT_TIMESTAMP)", "partitions: no CURRENT_TIMESTAMP"),
  no("CREATE TABLE t (a INT) PARTITION BY HASH (NOW(3))", "partitions: no NOW()"),
  no("CREATE TABLE t (a INT) PARTITION BY HASH (CONNECTION_ID())", "partitions: no CONNECTION_ID()"),
  no("CREATE TABLE t (a INT) PARTITION BY HASH (UUID_SHORT())", "partitions: no UUID_SHORT()"),
  no(
    "CREATE TABLE t (a INT) PARTITION BY RANGE (a) SUBPARTITION BY HASH (LAST_INSERT_ID()) (PARTITION p0 VALUES LESS THAN (1))",
    "partitions: no LAST_INSERT_ID() in a subpartition expression",
  ),
  no(
    "CREATE TABLE t (a INT) PARTITION BY RANGE (a) (PARTITION p0 VALUES LESS THAN (UNIX_TIMESTAMP()))",
    "partitions: no UNIX_TIMESTAMP() in a partition value",
  ),
  ok("CREATE TABLE t (a INT) PARTITION BY HASH (UNIX_TIMESTAMP(a))", "partitions: UNIX_TIMESTAMP of a column"),
  ok("CREATE TABLE t (a INT) PARTITION BY HASH (VERSION() + a)", "partitions: a deterministic function"),
  ok("CREATE TABLE t (a INT) PARTITION BY KEY ALGORITHM=0x1 (a) PARTITIONS 0x2", "partitions: hex numbers"),
  ok("CREATE TABLE t (a INT) PARTITION BY KEY ALGORITHM=01 (a)", "partitions: ALGORITHM with a leading zero"),
  ok(
    "CREATE TABLE t (a INT) PARTITION BY HASH (a) (PARTITION p0 NODEGROUP=0x1 MIN_ROWS=0x1 MAX_ROWS=0x10)",
    "partitions: hex partition options",
  ),
  no(
    "CREATE TABLE t (a INT) PARTITION BY HASH (a) (PARTITION p0 MAX_ROWS=1.5)",
    "partitions: MAX_ROWS is a whole number",
  ),
  no(
    "CREATE TABLE t (a INT) PARTITION BY HASH (a) (PARTITION p0 MAX_ROWS=18446744073709551616)",
    "partitions: MAX_ROWS over 64 bits",
  ),
  ok(
    "CREATE TABLE t (a INT) CHECKSUM=0x1 DELAY_KEY_WRITE=1.5 MAX_ROWS=1e3 PACK_KEYS=0x1 STATS_SAMPLE_PAGES=0x10",
    "options: numbers in hex, decimals and floats",
  ),
  ok(
    "CREATE TABLE t (a INT) KEY_BLOCK_SIZE=1.5 AUTO_INCREMENT=1e3 STATS_PERSISTENT=1.0 STATS_SAMPLE_PAGES=1e1 AUTOEXTEND_SIZE=0x10",
    "options: more number forms",
  ),
  ok("CREATE INDEX i ON t (a) KEY_BLOCK_SIZE=0x10", "create index: KEY_BLOCK_SIZE in hex"),
  ok("CREATE TABLE t (a INT, KEY k (a) KEY_BLOCK_SIZE=1.5)", "keys: KEY_BLOCK_SIZE as a decimal"),
  // MySQL checks the definitions in order and stops at its first refusal: after a later check, a
  // refusal that would be a syntax error goes unmade.
  check(
    "CREATE TABLE t (a INT, b INT) PARTITION BY RANGE COLUMNS (a, b) (PARTITION p0 VALUES LESS THAN (1,2,3), PARTITION p1 VALUES LESS THAN (1))",
    "a wide VALUES LESS THAN list before a narrow one",
  ),
  check(
    "CREATE TABLE t (a INT, b INT) PARTITION BY LIST COLUMNS (a, b) (PARTITION p0 VALUES IN ((1,2,3)), PARTITION p1 VALUES IN (1, 2))",
    "a wide VALUES IN row before a value list",
  ),
  check(
    "CREATE TABLE t (a INT) PARTITION BY RANGE (a) (PARTITION p0 VALUES IN (1), PARTITION p1)",
    "VALUES IN under RANGE before a partition without VALUES",
  ),
  check(
    "CREATE TABLE t (a INT) PARTITION BY LIST (a) (PARTITION p0 VALUES LESS THAN (1), PARTITION p1 VALUES IN (MAXVALUE))",
    "VALUES LESS THAN under LIST before MAXVALUE in VALUES IN",
  ),
  check(
    "CREATE TABLE t (a INT) PARTITION BY RANGE (a) (PARTITION p0 VALUES IN (1), PARTITION p1 VALUES LESS THAN (RAND()))",
    "VALUES IN under RANGE before RAND() in a value",
  ),
  no("CREATE TABLE t (a INT) PARTITION BY HASH (`now`())", "partitions: a stored function named NOW"),
  no(
    "CREATE TABLE t (a INT) PARTITION BY HASH (a) PARTITIONS 2 (PARTITION p0)",
    "partitions: PARTITIONS counts the definitions",
  ),
  no(
    "CREATE TABLE t (a INT) PARTITION BY HASH (a) PARTITIONS 0x1 (PARTITION p0, PARTITION p1)",
    "partitions: PARTITIONS in hex counts the definitions",
  ),
  check("CREATE TABLE t (a INT) PARTITION BY HASH (a) PARTITIONS 0 (PARTITION p0)", "no PARTITIONS 0"),
  check(
    "CREATE TABLE t (a INT) PARTITION BY HASH (a) PARTITIONS 2 (PARTITION p0 VALUES IN (1))",
    "VALUES IN under HASH before a PARTITIONS mismatch",
  ),
  no(
    "CREATE TABLE t (a INT) PARTITION BY RANGE (a) SUBPARTITION BY HASH (a) SUBPARTITIONS 2 (PARTITION p0 VALUES LESS THAN (1) (SUBPARTITION s0))",
    "partitions: SUBPARTITIONS counts each list",
  ),
  no(
    "CREATE TABLE t (a INT) PARTITION BY RANGE (a) SUBPARTITION BY HASH (a) (PARTITION p0 VALUES LESS THAN (1) (SUBPARTITION s0), PARTITION p1 VALUES LESS THAN (2))",
    "partitions: a definition without the first's subpartitions",
  ),
  no(
    "CREATE TABLE t (a INT) PARTITION BY RANGE (a) SUBPARTITION BY HASH (a) (PARTITION p0 VALUES LESS THAN (1), PARTITION p1 VALUES LESS THAN (2) (SUBPARTITION s0))",
    "partitions: subpartitions after a definition without them",
  ),
  no(
    "CREATE TABLE t (a INT) PARTITION BY RANGE (a) SUBPARTITION BY HASH (a) (PARTITION p0 VALUES LESS THAN (1) (SUBPARTITION s0), PARTITION p1 VALUES LESS THAN (2) (SUBPARTITION s1, SUBPARTITION s2))",
    "partitions: definitions with different subpartition counts",
  ),
  check(
    "CREATE TABLE t (a INT) PARTITION BY RANGE (a) SUBPARTITION BY HASH (a) SUBPARTITIONS 2 (PARTITION p1 VALUES IN (1), PARTITION p0 VALUES LESS THAN (1) (SUBPARTITION s0))",
    "VALUES IN under RANGE before a SUBPARTITIONS mismatch",
  ),
  check(
    "CREATE TABLE t (a INT, b INT) PARTITION BY RANGE COLUMNS (a, b) (PARTITION p0 VALUES LESS THAN ((1,2)))",
    "a row as a partition value",
  ),
  check(
    "CREATE TABLE t (a INT, b INT) PARTITION BY RANGE COLUMNS (a, b) (PARTITION p0 VALUES LESS THAN (ROW(1,2) + 1))",
    "a ROW() inside a partition value",
  ),
  check(
    "CREATE TABLE t (a INT) PARTITION BY RANGE (a) (PARTITION p0 VALUES LESS THAN ((1,2)), PARTITION p1 VALUES LESS THAN (RAND()))",
    "a row value before RAND() in a value",
  ),
  check(
    "CREATE TABLE t (a INT, b INT) PARTITION BY LIST COLUMNS (a, b) (PARTITION p0 VALUES IN (((1,2))), PARTITION p1 VALUES IN (1))",
    "a row inside a VALUES IN row before a value list",
  ),
  ok(
    "CREATE TABLE t (a INT) PARTITION BY HASH (a) PARTITIONS 4294967297 (PARTITION p0)",
    "partitions: PARTITIONS counts in 32 bits",
  ),
  ok(
    "CREATE TABLE t (a INT) PARTITION BY RANGE (a) SUBPARTITION BY HASH (a) SUBPARTITIONS 4294967296 (PARTITION p0 VALUES LESS THAN (1) (SUBPARTITION s0))",
    "partitions: SUBPARTITIONS 2^32 is 0, which skips the count",
  ),
  no(
    "CREATE TABLE t (a INT) PARTITION BY HASH (RAND()) PARTITIONS 4294967296",
    "partitions: RAND() after PARTITIONS 2^32",
  ),
  check(
    "CREATE TABLE t (a INT) PARTITION BY HASH (RAND()) PARTITIONS 0",
    "PARTITIONS 0 before RAND() in the expression",
  ),
  check(
    "CREATE TABLE t (a INT) PARTITION BY RANGE (a) SUBPARTITION BY HASH (a) SUBPARTITIONS 0 (PARTITION p0 VALUES LESS THAN (RAND()))",
    "SUBPARTITIONS 0 before RAND() in a value",
  ),
  check(
    "CREATE TABLE t (a INT) PARTITION BY RANGE (a) SUBPARTITION BY HASH (a) SUBPARTITIONS 0 (PARTITION p0 VALUES LESS THAN (1), PARTITION p1)",
    "SUBPARTITIONS 0 before a partition without VALUES",
  ),
  no(
    "CREATE TABLE t (a INT) PARTITION BY HASH (RAND()) (PARTITION p0 VALUES IN (1))",
    "partitions: the expression is checked before the definitions",
  ),
  check(
    "CREATE TABLE t (a INT) PARTITION BY RANGE (a) (PARTITION p0 VALUES LESS THAN (a), PARTITION p1 VALUES LESS THAN (RAND()))",
    "a column as a partition value before RAND()",
  ),
  check(
    "CREATE TABLE t (a INT) PARTITION BY LIST (a) (PARTITION p0 VALUES IN (DEFAULT(a)), PARTITION p1 VALUES IN (RAND()))",
    "DEFAULT(a) in VALUES IN before RAND()",
  ),
  check(
    "CREATE TABLE t (a INT) PARTITION BY RANGE (a) (PARTITION p0 VALUES LESS THAN (?), PARTITION p1)",
    "a ? as a partition value before a partition without VALUES",
  ),
  check(
    "CREATE TABLE t (a INT) PARTITION BY HASH (a) PARTITIONS 3 (PARTITION p0 VALUES LESS THAN (t.a))",
    "a qualified column as a partition value before a PARTITIONS mismatch",
  ),
  no(
    "CREATE TABLE t (a INT) PARTITION BY RANGE (a) (PARTITION p0 VALUES LESS THAN (a + RAND()))",
    "partitions: RAND() beside a column",
  ),
  check(
    "CREATE TABLE t (a INT) PARTITION BY RANGE (a) PARTITIONS 2 (PARTITION p0 VALUES LESS THAN (1 / 2))",
    "a / in a partition value before a PARTITIONS mismatch",
  ),
  check(
    "CREATE TABLE t (a INT) PARTITION BY LIST (a) (PARTITION p0 VALUES IN (CONCAT('1')), PARTITION p1)",
    "CONCAT() in a partition value before a partition without VALUES",
  ),
  check(
    "CREATE TABLE t (a INT) PARTITION BY RANGE (a) (PARTITION p0 VALUES LESS THAN (TRUE), PARTITION p1 VALUES LESS THAN (RAND()))",
    "TRUE as a partition value before RAND()",
  ),
  no(
    "CREATE TABLE t (a INT) PARTITION BY RANGE (a) (PARTITION p0 VALUES LESS THAN (TO_DAYS('2020-01-01') + 5 DIV 2 - 1 % 2), PARTITION p1)",
    "partitions: allowed operators and functions don't stop the checks",
  ),
  no(
    "CREATE TABLE t (a INT) PARTITION BY RANGE (a) (PARTITION p0 VALUES LESS THAN (-ABS(1) * CEILING(1.5) + EXTRACT(YEAR FROM '2020-01-01') MOD 2), PARTITION p1)",
    "partitions: more allowed functions",
  ),
  no(
    "CREATE TABLE t (a INT) PARTITION BY RANGE (a) (PARTITION p0 VALUES LESS THAN (X'01' + b'1' + _utf8mb4'1' + DATE '2020-01-01'), PARTITION p1)",
    "partitions: literals don't stop the checks",
  ),
  ok("CREATE INDEX i ON t (a) ALGORITHM = `INPLACE` LOCK = `NONE`", "create index: ALGORITHM and LOCK backticked"),
  no("CREATE TABLE t (a INT) CHARSET select", "options: no reserved word as a character set"),
  no("CREATE TABLE t (a INT) COLLATE select", "options: no reserved word as a collation"),
  no("CREATE TABLE t (a VARCHAR(3) CHARACTER SET select)", "string types: no reserved word as a character set"),
  no("CREATE TABLE t (a VARCHAR(3) COLLATE select)", "column attributes: no reserved word as a collation"),
  no("CREATE TABLE t (a VARCHAR(3) CHARACTER SET cube)", "string types: CUBE is no character set name"),
  check("CREATE TABLE t (a VARCHAR(3) CHARACTER SET `select`)", "an unknown character set, backticked"),
  check("CREATE TABLE t (a VARCHAR(3) CHARACTER SET `123`)", "an unknown character set shaped like a number"),
  no("CREATE TABLE _latin1 (a INT)", "names: an introducer is no table name"),
  no("CREATE TABLE t (_latin1 INT)", "names: an introducer is no column name"),
  no("CREATE INDEX _latin1 ON t (a)", "names: an introducer is no index name"),
  no("CREATE TABLE t (a INT) ENGINE=_latin1", "options: an introducer is no engine"),
  no("CREATE TABLE t (a VARCHAR(3) CHARACTER SET _latin1)", "string types: an introducer is no character set"),
  no("CREATE TABLE t (a INT) AUTOEXTEND_SIZE=_latin1", "options: an introducer is no size"),
  check(
    "CREATE TABLE t (a INT) ENGINE=`_latin1` CHARSET=`_utf8mb4`",
    "an unknown engine and character set shaped like introducers",
  ),
  check("CREATE TABLE t (a VARCHAR(3) CHARACTER SET `_latin1`)", "an unknown character set shaped like an introducer"),
  ok("CREATE TABLE t (_foo INT)", "names: an underscore name that is no introducer"),
  check(
    "CREATE TABLE t (a INT) ENGINE `123` CHARSET `0x41`",
    "an unknown engine and character set shaped like numbers",
  ),
  check(
    "CREATE TABLE t (a INT, b CHAR(3) AS (CAST(a AS CHAR CHARACTER SET `1e5`)))",
    "an unknown character set shaped like a number, in CAST",
  ),
  check(
    "CREATE TABLE t (a INT, b CHAR(3) AS (CAST(a AS CHAR CHARACTER SET `select`)))",
    "an unknown character set, backticked, in CAST",
  ),
  check(
    "CREATE TABLE t (a VARCHAR(3), CHECK (a COLLATE `select` = 'x'))",
    "an unknown collation, backticked, in an expression",
  ),
  ok(
    "CREATE TABLE t (a VARCHAR(3) CHARACTER SET binary COLLATE binary) CHARSET binary",
    "string types: BINARY as a character set and collation",
  ),
  no("CREATE TABLE t (a INT) STORAGE = DISK", "options: STORAGE takes no ="),
  ok("CREATE INDEX i ON t (a) ALGORITHM=DEFAULT LOCK=DEFAULT", "create index: ALGORITHM and LOCK DEFAULT"),
  check("CREATE INDEX i ON t (a) ALGORITHM = `select`", "an unknown ALGORITHM"),
  no("CREATE INDEX i ON t (a) LOCK = select", "create index: LOCK takes no reserved word"),
  ok("CREATE TABLE t (a INT) AUTOEXTEND_SIZE=`4M`", "options: AUTOEXTEND_SIZE backticked"),
  check("CREATE TABLE t (a INT) AUTOEXTEND_SIZE=abc", "an AUTOEXTEND_SIZE that is no size"),
  no("CREATE TABLE t (a INT) AUTOEXTEND_SIZE=comment", "options: AUTOEXTEND_SIZE takes no keyword"),
  ok("CREATE TABLE t (a TEXT, FULLTEXT (a) WITH PARSER ngram)", "keys: WITH PARSER ngram"),
  check("CREATE TABLE t (a TEXT, FULLTEXT (a) WITH PARSER `comment`)", "an unknown full-text parser"),
  no("CREATE TABLE t (a TEXT, FULLTEXT (a) WITH PARSER comment)", "keys: WITH PARSER takes no keyword"),
  no(
    "CREATE TABLE t (a INT) PARTITION BY RANGE (a) (PARTITION p0 VALUES LESS THAN (FROM_DAYS(1) + PI()), PARTITION p1)",
    "partitions: FROM_DAYS() and PI() don't stop the checks",
  ),
  no(
    "CREATE TABLE t (a INT, b INT) PARTITION BY RANGE COLUMNS (a, b) (PARTITION p0 VALUES LESS THAN (RAND(), (1,2)))",
    "partitions: RAND() before a row value",
  ),
  no("CREATE TABLE t (a INT) PARTITION BY HASH (db.f(a))", "partitions: a qualified stored function"),
  no("CREATE TABLE t (a INT) PARTITION BY KEY ALGORITHM=0x03 (a)", "partitions: ALGORITHM in hex out of range"),
  no("CREATE TABLE t (a INT) PARTITION BY KEY ALGORITHM=2.0 (a)", "partitions: ALGORITHM as a decimal"),
  ok("CREATE TABLE t (a INT) PARTITION BY HASH (a) PARTITIONS X'02'", "partitions: PARTITIONS as X''"),
  ok("CREATE TABLE t (a INT) PARTITION BY HASH (a) (PARTITION p0 MAX_ROWS=X'10')", "partitions: MAX_ROWS as X''"),
  ok("CREATE TABLE t (a INT) PACK_KEYS=1.9 STATS_PERSISTENT=0.1", "options: a ternary's decimal is its whole part"),
  no("CREATE TABLE t (a INT) PACK_KEYS=0x2", "options: a ternary in hex out of range"),
  ok("CREATE TABLE t (a INT) STATS_SAMPLE_PAGES=1e9", "options: STATS_SAMPLE_PAGES=1e9 is 1"),
  no("CREATE TABLE t (a INT) STATS_SAMPLE_PAGES=0.5", "options: STATS_SAMPLE_PAGES=0.5 is 0"),
  no("CREATE TABLE t (a INT) KEY_BLOCK_SIZE=0x10", "options: a table's KEY_BLOCK_SIZE takes no hex"),
  no("CREATE TABLE t (a INT) AUTOEXTEND_SIZE=1.5", "options: AUTOEXTEND_SIZE is a whole number"),
  ok("CREATE TABLE t (a INT) AUTOEXTEND_SIZE=X'10' AUTO_INCREMENT=18446744073709551616", "options: more number edges"),

  // --- Names ---
  ok(
    "CREATE TABLE status (comment INT, data INT, key_block_size INT, engine INT, `primary` INT)",
    "names: option words are names",
  ),
  ok("CREATE TABLE `select` (`from` INT, `key` INT)", "names: reserved words backticked"),
  // A word directly before a dot is a name to MySQL's scanner.
  ok("CREATE TABLE select.t (a INT)", "dots: a reserved word before a touching dot in CREATE TABLE"),
  // --- a function word touching `(` is MySQL's function token, never a name ---
  no("CREATE TABLE count(a INT)", "function words: CREATE TABLE's name touching ("),
  ok("CREATE TABLE count (a INT)", "function words: CREATE TABLE's name before a space and ("),
  no("CREATE TABLE count (a INT)", "function words: CREATE TABLE's name before a space under IGNORE_SPACE", {
    modes: ["IGNORE_SPACE"],
  }),
  ok("CREATE TABLE `count`(a INT)", "function words: CREATE TABLE's backticked name"),
  ok("CREATE TABLE db.count(a INT)", "function words: CREATE TABLE's qualified name"),
  no("CREATE INDEX i ON count(a)", "function words: CREATE INDEX's table touching ("),
  ok("CREATE INDEX i ON count (a)", "function words: CREATE INDEX's table before a space and ("),
  no("CREATE INDEX i ON count (a)", "function words: CREATE INDEX's table before a space under IGNORE_SPACE", {
    modes: ["IGNORE_SPACE"],
  }),
  no("CREATE INDEX i ON t (count(10))", "function words: CREATE INDEX's key part touching its length"),
  ok("CREATE INDEX i ON t (count (10))", "function words: CREATE INDEX's key part before a space and its length"),
  no("CREATE TABLE t (count CHAR(20), KEY (count(10)))", "function words: a key part touching its length"),
  ok("CREATE TABLE t (count CHAR(20), KEY (count (10)))", "function words: a key part before a space and its length"),
  ok("CREATE TABLE t (count CHAR(20), KEY (`count`(10)))", "function words: a backticked key part touching its length"),
  no(
    "CREATE TABLE t (count CHAR(20), KEY (count (10)))",
    "function words: a key part before a space under IGNORE_SPACE",
    { modes: ["IGNORE_SPACE"] },
  ),
  no("CREATE TABLE t (a INT, KEY count(a))", "function words: a key name touching ( (KEY)"),
  no("CREATE TABLE t (a INT, INDEX sum(a))", "function words: a key name touching ( (INDEX)"),
  no("CREATE TABLE t (a INT, UNIQUE now(a))", "function words: a key name touching ( (UNIQUE)"),
  no("CREATE TABLE t (a INT, UNIQUE KEY now(a))", "function words: a key name touching ( (UNIQUE KEY)"),
  no("CREATE TABLE t (a INT, UNIQUE INDEX now(a))", "function words: a key name touching ( (UNIQUE INDEX)"),
  no("CREATE TABLE t (a INT, PRIMARY KEY count(a))", "function words: a key name touching ( (PRIMARY KEY)"),
  no("CREATE TABLE t (a INT, FULLTEXT now(a))", "function words: a key name touching ( (FULLTEXT)"),
  no("CREATE TABLE t (a INT, FULLTEXT KEY now(a))", "function words: a key name touching ( (FULLTEXT KEY)"),
  no("CREATE TABLE t (a INT, SPATIAL now(a))", "function words: a key name touching ( (SPATIAL)"),
  no(
    "CREATE TABLE t (a INT, FOREIGN KEY max(a) REFERENCES u(a))",
    "function words: a key name touching ( (FOREIGN KEY)",
  ),
  no(
    "CREATE TABLE t (a INT, CONSTRAINT c FOREIGN KEY max(a) REFERENCES u(a))",
    "function words: a key name touching ( (CONSTRAINT … FOREIGN KEY)",
  ),
  ok("CREATE TABLE t (a INT, KEY count (a))", "function words: a key name before a space and ("),
  ok("CREATE TABLE t (a INT, SPATIAL now (a))", "function words: a SPATIAL key name before a space and ("),
  ok(
    "CREATE TABLE t (a INT, FOREIGN KEY max (a) REFERENCES u(a))",
    "function words: a FOREIGN KEY name before a space",
  ),
  ok("CREATE TABLE t (a INT, KEY `count`(a))", "function words: a backticked key name touching ("),
  no("CREATE TABLE t (a INT, KEY count (a))", "function words: a key name before a space under IGNORE_SPACE", {
    modes: ["IGNORE_SPACE"],
  }),
  ok("CREATE TABLE t (a INT, CONSTRAINT count CHECK (a > 0))", "function words: a CHECK constraint's name"),
  no("CREATE TABLE t (a INT, FOREIGN KEY (a) REFERENCES max(a))", "function words: REFERENCES's table touching ("),
  no("CREATE TABLE t (a INT REFERENCES count(a))", "function words: an inline REFERENCES's table touching ("),
  ok(
    "CREATE TABLE max (a INT PRIMARY KEY, b INT, FOREIGN KEY (b) REFERENCES max (a))",
    "function words: REFERENCES's table before a space and (",
  ),
  ok("CREATE TABLE t (a INT REFERENCES count (a))", "function words: an inline REFERENCES's table before a space"),
  ok("CREATE TABLE t (a INT, FOREIGN KEY (a) REFERENCES db.max(a))", "function words: REFERENCES's qualified table"),
  no(
    "CREATE TABLE t (a INT, FOREIGN KEY (a) REFERENCES max (a))",
    "function words: REFERENCES's table before a space under IGNORE_SPACE",
    { modes: ["IGNORE_SPACE"] },
  ),
];

/**
 * Every word in either server's keyword list as a column name, `CREATE TABLE t
 * (<word> INT)`: the DDL column-name rule, held to both servers. `expect`
 * follows the expression grammar's name rule (a name unless every version refuses it), and `only`
 * where the versions differ; the union rule then checks it.
 */
export const columnKeywordRows = (): StmtRow[] => {
  const words = [...new Set([...KEYWORDS_84, ...KEYWORDS_80].map(([word]) => word))].sort();
  const notName = (word: string, version: "8.4" | "8.0") =>
    NOT_NAMES.some((entry) => entry.word === word && entry.refusedBy.includes(version));
  return words.map((word) => {
    const refused84 = RESERVED_84.has(word) || notName(word, "8.4");
    const refused80 = RESERVED_80.has(word) || notName(word, "8.0");
    const row: StmtRow = {
      stmt: `CREATE TABLE t (${word} INT)`,
      expect: refused84 && refused80 ? "rejected" : "accepted",
      note: `keyword (column): ${word}`,
    };
    if (refused84 !== refused80) row.only = refused84 ? "8.0" : "8.4";
    return row;
  });
};
