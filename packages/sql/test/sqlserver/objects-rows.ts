// The SQL Server oracle's object rows: `stmt` rows, sent as written, whose
// `expect` is what the parser does, held to SQL Server 2022 and 2019 by the
// union rule (acceptance.test.ts). A row with an `invalid` answer names the
// check in its note (`check: …`).
//
// - DROP_ROWS (T6a: DROP TABLE, VIEW, PROCEDURE, FUNCTION, TRIGGER, INDEX)
//   run under PARSEONLY only: they are never executed.
// - T8_ROWS hold all of T8's rows (schemas, types, sequences, synonyms,
//   databases, users, roles, logins, GRANT / DENY / REVOKE, and DROP of
//   those kinds). Besides PARSEONLY, the objects check (oracle.test.ts) runs
//   each one without a `parseOnly` reason as a non-sysadmin runner in a
//   scratch database, through the allowlist in oracle-security.ts: principals,
//   schemas and databases are the scratch names (t8_l1, t8_u1, t8_r1, t8_s1,
//   t8_d1 and kin), and passwords are the placeholder 'pw', replaced at run
//   time. Every row here, run or not, names no built-in principal
//   (oracle-security.test.ts).

import type { StmtRow } from "./oracle-corpus";

type More = Partial<StmtRow>;
const ok = (stmt: string, note: string, more: More = {}): StmtRow => ({ stmt, expect: "accepted", note, ...more });
const no = (stmt: string, note: string, more: More = {}): StmtRow => ({ stmt, expect: "rejected", note, ...more });
/** Refused by a check the servers make while parsing: the parser leaves it to them. */
const check = (stmt: string, what: string, more: More = {}): StmtRow => ({
  stmt,
  expect: "accepted",
  note: `check: ${what}`,
  ...more,
});
/** Refused by a check the servers make, which the parser makes too (`parserCheck`). */
const refused = (stmt: string, what: string, errors: number[], more: More = {}): StmtRow => ({
  stmt,
  expect: "rejected",
  parserCheck: true,
  errors,
  note: `check: ${what}`,
  ...more,
});

const DROP_ROWS: readonly StmtRow[] = [
  // --- DROP TABLE ---
  ok("DROP TABLE t", "drop table: one table"),
  ok("DROP TABLE IF EXISTS t", "drop table: IF EXISTS"),
  ok("DROP TABLE t, u", "drop table: a list"),
  ok("DROP TABLE IF EXISTS t, dbo.u, db.dbo.v", "drop table: IF EXISTS before a list of qualified names"),
  ok("DROP TABLE a..c", "drop table: an empty middle part"),
  ok("DROP TABLE .t", "drop table: an empty leading part"),
  ok("DROP TABLE #t", "drop table: a local temp table"),
  ok("DROP TABLE ##t", "drop table: a global temp table"),
  ok("DROP TABLE [select]", "drop table: a bracketed reserved word"),
  ok("DROP TABLE [if]", "drop table: a table named if"),
  ok("DROP TABLE t;DROP TABLE u", "drop table: two statements with `;`"),
  ok("DROP TABLE t DROP TABLE u", "drop table: two statements with no `;`"),
  ok("DROP TABLE t SELECT 1", "drop table: a statement after it"),
  refused("DROP TABLE a.b.c.d", "drop table: a table name has at most three parts (117)", [117]),
  no(`DROP TABLE #${"t".repeat(116)}`, "drop table: a local temp table name of 117 characters", { errors: [193] }),
  no("DROP TABLE @t", "drop table: never a table variable", { errors: [102] }),
  no("DROP TABLE select", "drop table: a bare reserved word", { errors: [156] }),
  no("DROP TABLE t,", "drop table: a trailing comma", { errors: [102] }),
  no("DROP TABLE", "drop table: no name", { errors: [102] }),
  no("DROP TABLE IF t", "drop table: IF without EXISTS", { errors: [102] }),
  no("DROP TABLE IF EXISTS", "drop table: IF EXISTS and no name", { errors: [102] }),
  no("DROP TABLE exists", "drop table: a table named exists, bare", { errors: [156] }),
  no("DROP TABLE t CASCADE", "drop table: no CASCADE", { errors: [156] }),
  refused(
    "DROP TABLE t WITH (ONLINE = ON)",
    "drop table: takes no options; WITH starts a statement there (319)",
    [319],
  ),
  no("DROP TABLE IF EXISTS t, IF EXISTS u", "drop table: IF EXISTS once, before the list", { errors: [156] }),
  // --- DROP VIEW, PROCEDURE, FUNCTION, TRIGGER ---
  ok("DROP VIEW v", "drop view: one view"),
  ok("DROP VIEW IF EXISTS v, dbo.w", "drop view: IF EXISTS and a list"),
  ok("DROP VIEW .v", "drop view: an empty schema"),
  ok("DROP VIEW #v", "drop view: a name starting with #"),
  ok("DROP VIEW v;", "drop view: a `;` after it"),
  refused("DROP VIEW a.b.c", "drop view: no database part (166)", [166]),
  ok("DROP PROCEDURE p", "drop procedure: one procedure"),
  ok("DROP PROC p", "drop procedure: PROC"),
  ok("DROP PROC IF EXISTS p, q", "drop procedure: PROC IF EXISTS and a list"),
  ok("DROP PROCEDURE ..p", "drop procedure: two empty parts"),
  ok("DROP PROCEDURE p, #q", "drop procedure: a temp procedure in a list"),
  refused("DROP PROCEDURE a.b.c", "drop procedure: no database part (166)", [166]),
  no("DROP PROCEDURE p;1", "drop procedure: no group number", { errors: [102] }),
  no("DROP PROCEDURE p 1", "drop procedure: a number after the name", { errors: [102] }),
  ok("DROP FUNCTION f", "drop function: one function"),
  ok("DROP FUNCTION IF EXISTS f, dbo.g", "drop function: IF EXISTS and a list"),
  ok("DROP FUNCTION .f", "drop function: an empty schema"),
  ok("DROP FUNCTION IF EXISTS f;", "drop function: a `;` after it"),
  refused("DROP FUNCTION a.b.c", "drop function: no database part (166)", [166]),
  ok("DROP TRIGGER tr", "drop trigger: one trigger"),
  ok("DROP TRIGGER IF EXISTS tr, dbo.tr2", "drop trigger: IF EXISTS and a list"),
  ok("DROP TRIGGER .tr", "drop trigger: an empty schema"),
  ok("DROP TRIGGER tr ON DATABASE", "drop trigger: a database trigger"),
  ok("DROP TRIGGER tr ON ALL SERVER", "drop trigger: a server trigger"),
  ok("DROP TRIGGER IF EXISTS tr, tr2 ON DATABASE", "drop trigger: a list of database triggers"),
  check("DROP TRIGGER dbo.tr ON DATABASE", "drop trigger: a database trigger has no schema (1094)"),
  refused("DROP TRIGGER a.b.c", "drop trigger: no database part (166)", [166]),
  no("DROP TRIGGER tr ON DATABASE, tr2", "drop trigger: ON ends the list", { errors: [102] }),
  no("DROP TRIGGER tr ON t", "drop trigger: ON names a scope, not a table", { errors: [102] }),
  // --- DROP INDEX ---
  ok("DROP INDEX ix ON t", "drop index: ON a table"),
  ok("DROP INDEX IF EXISTS ix ON t", "drop index: IF EXISTS"),
  ok("DROP INDEX ix ON t, ix2 ON u", "drop index: a list"),
  ok("DROP INDEX t.ix", "drop index: the legacy table.index"),
  ok("DROP INDEX dbo.t.ix", "drop index: the legacy schema.table.index"),
  ok("DROP INDEX .t.ix", "drop index: the legacy form with an empty schema"),
  ok("DROP INDEX [t].[ix]", "drop index: the legacy form bracketed"),
  ok("DROP INDEX #t.ix", "drop index: the legacy form on a temp table"),
  ok("DROP INDEX t.ix, u.ix2", "drop index: a list of legacy items"),
  ok("DROP INDEX ix ON t, u.ix2", "drop index: both forms in one list"),
  ok("DROP INDEX IF EXISTS t.ix", "drop index: IF EXISTS before the legacy form"),
  ok("DROP INDEX ix ON .t", "drop index: ON a table with an empty schema"),
  ok("DROP INDEX ix ON #t", "drop index: ON a temp table"),
  ok("DROP INDEX ix ON t.ix2", "drop index: ON a two-part table name"),
  ok("DROP INDEX [ix] ON [t]", "drop index: bracketed names"),
  ok("DROP INDEX ix ON dbo.t WITH (ONLINE = ON)", "drop index: ONLINE"),
  ok("DROP INDEX ix ON t WITH (MAXDOP = 2, ONLINE = OFF)", "drop index: MAXDOP and ONLINE"),
  ok("DROP INDEX ix ON t WITH (MOVE TO [PRIMARY])", "drop index: MOVE TO a filegroup"),
  ok("DROP INDEX ix ON t WITH (MOVE TO 'fg')", "drop index: MOVE TO a string"),
  ok("DROP INDEX ix ON t WITH (ONLINE = ON, MOVE TO ps(a))", "drop index: MOVE TO a partition scheme"),
  ok("DROP INDEX ix ON t WITH (FILESTREAM_ON [PRIMARY])", "drop index: FILESTREAM_ON, no `=`"),
  ok("DROP INDEX ix ON t WITH (FILESTREAM_ON 'default')", "drop index: FILESTREAM_ON a string"),
  ok("DROP INDEX ix ON t WITH (DATA_COMPRESSION = PAGE)", "drop index: DATA_COMPRESSION"),
  ok(
    "DROP INDEX ix ON t WITH (WAIT_AT_LOW_PRIORITY (MAX_DURATION = 1 MINUTES, ABORT_AFTER_WAIT = NONE))",
    "drop index: WAIT_AT_LOW_PRIORITY on its own",
  ),
  ok("DROP INDEX ix ON t WITH (ONLINE = ON) , ix2 ON u WITH (ONLINE = ON)", "drop index: options per item"),
  check("DROP INDEX ix ON t WITH (MOVE TO fg, MOVE TO fg)", "drop index: an option written twice (153)"),
  check("DROP INDEX ix ON t WITH (ONLINE = ON, ONLINE = OFF)", "drop index: ONLINE written twice (153)"),
  check("DROP INDEX ix ON t WITH (RESUMABLE = ON)", "drop index: RESUMABLE is no DROP INDEX option (155, 11438)"),
  refused("DROP INDEX ix", "drop index: a one-part name needs ON (159)", [159]),
  refused("DROP INDEX t..ix", "drop index: the legacy form names its table (159)", [159]),
  refused("DROP INDEX db.dbo.t.ix", "drop index: the legacy form has at most three parts (166)", [166]),
  refused("DROP INDEX ix ON a.b.c.d", "drop index: a table name has at most three parts (117)", [117]),
  no("DROP INDEX ix ON t WITH ONLINE = ON", "drop index: options need parentheses", { errors: [102] }),
  no("DROP INDEX ix ON t WITH ()", "drop index: an empty option list", { errors: [102] }),
  no("DROP INDEX ix ON t WITH (FOO = 1)", "drop index: an unknown option", { errors: [155, 102] }),
  no(
    "DROP INDEX ix ON t WITH (ONLINE = ON (WAIT_AT_LOW_PRIORITY (MAX_DURATION = 1 MINUTES, ABORT_AFTER_WAIT = NONE)))",
    "drop index: no list after ONLINE = ON",
    { errors: [102] },
  ),
  no("DROP INDEX ix ON t WITH (FILESTREAM_ON = x)", "drop index: FILESTREAM_ON takes no `=`", { errors: [102] }),
  no("DROP INDEX ix ON t WITH (MAXDOP = -1)", "drop index: MAXDOP takes no sign", { errors: [102] }),
  no("DROP INDEX ix ON t WITH (MAXDOP = 1.5)", "drop index: MAXDOP takes a whole number", { errors: [102] }),
  no("DROP INDEX ix ON t WITH (MAXDOP = @x)", "drop index: MAXDOP takes no variable", {
    errors: [102],
    declare: "@x int",
  }),
  no("DROP INDEX ix ON t WITH (ONLINE = 1)", "drop index: ONLINE takes ON or OFF", { errors: [102] }),
  no("DROP INDEX ix ON t WITH (MAXDOP 1)", "drop index: an option needs `=`", { errors: [102] }),
  no("DROP INDEX IF EXISTS ix ON t, IF EXISTS ix2 ON u", "drop index: IF EXISTS once", { errors: [156] }),
  no("DROP INDEX ix ON t ON u", "drop index: one ON per item", { errors: [156] }),
  no("DROP INDEX t.ix ON u", "drop index: the legacy form takes no ON", { errors: [156] }),
  no("DROP INDEX t.ix WITH (ONLINE = ON)", "drop index: the legacy form takes no options", { errors: [102] }),
];

// Setup batches for T8's rows (run as the runner, never under PARSEONLY; the
// allowlist reads them too): the scratch principals, schemas and objects a row
// names but doesn't create. Passwords are the placeholder, replaced at run time.
const U1 = "CREATE USER t8_u1 WITHOUT LOGIN";
const U2 = "CREATE USER t8_u2 WITHOUT LOGIN";
const U3 = "CREATE USER t8_u3 WITHOUT LOGIN";
const R1 = "CREATE ROLE t8_r1";
const L1 = "CREATE LOGIN t8_l1 WITH PASSWORD = 'pw'";
const L2 = "CREATE LOGIN t8_l2 WITH PASSWORD = 'pw'";
const S1 = "CREATE SCHEMA t8_s1";
const T = "CREATE TABLE t (a int, b int, c int)";
const TY = "CREATE TYPE t8_t FROM int";
const Q = "CREATE SEQUENCE q";
const SY = "CREATE SYNONYM sy FOR t";
const D1 = "CREATE DATABASE t8_d1";
const D2 = "CREATE DATABASE t8_d2";

/** T8's rows. */
export const T8_ROWS: readonly StmtRow[] = [
  // --- create schema ---
  ok("CREATE SCHEMA t8_s1", "create schema: a name"),
  ok("CREATE SCHEMA t8_s1 AUTHORIZATION t8_u1", "create schema: a name and an owner", { setup: [U1] }),
  ok("CREATE SCHEMA AUTHORIZATION t8_u1", "create schema: an owner alone", { setup: [U1] }),
  ok("CREATE SCHEMA t8_s1 AUTHORIZATION dbo", "create schema: owned by dbo", {
    parseOnly: "names dbo or public as a principal: the oracle never runs a statement on a built-in principal",
  }),
  ok("CREATE SCHEMA t8_s1 CREATE TABLE t (a int)", "create schema: a table element"),
  ok("CREATE SCHEMA t8_s1 CREATE TABLE t8_s1.t (a int) CREATE TABLE u (b int)", "create schema: two table elements"),
  ok("CREATE SCHEMA t8_s1 CREATE VIEW v AS SELECT 1 AS a", "create schema: a view element"),
  ok("CREATE SCHEMA t8_s1 CREATE OR ALTER VIEW v AS SELECT 1 AS a", "create schema: a CREATE OR ALTER VIEW element"),
  ok(
    "CREATE SCHEMA t8_s1 CREATE VIEW v AS SELECT 1 AS a CREATE TABLE t (a int)",
    "create schema: a view's body ends at the next element",
  ),
  ok("CREATE SCHEMA t8_s1 CREATE TABLE t (a int) GRANT SELECT ON t TO t8_u1", "create schema: a table, then a GRANT", {
    setup: [U1],
  }),
  ok(
    "CREATE SCHEMA t8_s1 GRANT SELECT TO t8_u1 DENY INSERT TO t8_u1 REVOKE UPDATE FROM t8_u1",
    "create schema: GRANT, DENY and REVOKE elements",
    { setup: [U1] },
  ),
  ok("CREATE SCHEMA t8_s1 CREATE TABLE t (a int);", "create schema: a `;` after its elements"),
  ok("CREATE SCHEMA t8_s1;;", "create schema: `;;` after it"),
  ok("CREATE SCHEMA [select]", "create schema: a bracketed reserved word", {
    parseOnly:
      "an unusual name in a principal, schema or database position: the allowlist admits only the scratch names there",
  }),
  ok("CREATE SCHEMA #s", "create schema: a name starting with #", {
    parseOnly:
      "an unusual name in a principal, schema or database position: the allowlist admits only the scratch names there",
  }),
  ok("CREATE SCHEMA [a.b]", "create schema: a bracketed name holding a dot", {
    parseOnly:
      "an unusual name in a principal, schema or database position: the allowlist admits only the scratch names there",
  }),
  no("CREATE SCHEMA select", "create schema: a bare reserved word", { errors: [156] }),
  no("CREATE SCHEMA t8_s1.x", "create schema: one name part", { errors: [102] }),
  no("CREATE SCHEMA @s", "create schema: never a variable", { errors: [102] }),
  refused("CREATE SCHEMA", "create schema: no name (4111)", [4111]),
  no("CREATE SCHEMA t8_s1 AUTHORIZATION t8_u1 AUTHORIZATION t8_u2", "create schema: AUTHORIZATION once", {
    errors: [156],
  }),
  no("CREATE SCHEMA t8_s1 AUTHORIZATION public", "create schema: public bare as the owner", { errors: [156] }),
  no("CREATE SCHEMA t8_s1 SELECT 1", "create schema: a SELECT after it", { errors: [156] }),
  no("CREATE SCHEMA t8_s1; SELECT 1", "create schema: a statement after its `;`", { errors: [156] }),
  no("CREATE SCHEMA t8_s1 CREATE TABLE t (a int); CREATE TABLE u (a int)", "create schema: an element after a `;`", {
    errors: [156],
  }),
  no("CREATE SCHEMA t8_s1 CREATE SEQUENCE q", "create schema: no sequence element", { errors: [102] }),
  refused("CREATE SCHEMA t8_s1 CREATE INDEX ix ON t (a)", "create schema: no index element (1018)", [1018]),
  no("CREATE SCHEMA t8_s1 CREATE TABLE t (a int) ALTER TABLE t ADD b int", "create schema: no ALTER TABLE element", {
    errors: [156],
  }),
  refused("SELECT 1 CREATE SCHEMA t8_s1", "create schema: first in its batch (111)", [111]),
  refused("SELECT 1; CREATE SCHEMA t8_s1", "create schema: first in its batch, after a `;` (111)", [111]),
  // --- alter schema ---
  ok("ALTER SCHEMA t8_s1 TRANSFER t", "alter schema: an object", { setup: [S1, T] }),
  ok("ALTER SCHEMA t8_s1 TRANSFER dbo.t", "alter schema: a qualified object", { setup: [S1, T] }),
  ok("ALTER SCHEMA t8_s1 TRANSFER OBJECT::dbo.t", "alter schema: OBJECT::", { setup: [S1, T] }),
  ok("ALTER SCHEMA t8_s1 TRANSFER TYPE::dbo.t", "alter schema: TYPE::", { setup: [S1, "CREATE TYPE dbo.t FROM int"] }),
  ok("ALTER SCHEMA t8_s1 TRANSFER XML SCHEMA COLLECTION::x", "alter schema: XML SCHEMA COLLECTION::", {
    parseOnly:
      "its securable is an XML schema collection, which no setup can make until this parser reads CREATE XML SCHEMA COLLECTION",
  }),
  ok("ALTER SCHEMA t8_s1 TRANSFER OBJECT :: t", "alter schema: blanks around ::", { setup: [S1, T] }),
  refused("ALTER SCHEMA t8_s1 TRANSFER a.b.c", "alter schema: at most two parts (117)", [117]),
  no("ALTER SCHEMA t8_s1 TRANSFER SCHEMA::x", "alter schema: no SCHEMA::", { errors: [102] }),
  no("ALTER SCHEMA t8_s1 TRANSFER", "alter schema: a name to transfer", { errors: [102] }),
  no("ALTER SCHEMA t8_s1 TRANSFER t, u", "alter schema: one name", { errors: [102] }),
  no("ALTER SCHEMA t8_s1.x TRANSFER t", "alter schema: a one-part schema name", { errors: [102] }),
  no("ALTER SCHEMA t8_s1 TRANSFER [OBJECT]::t", "alter schema: the class bare", { errors: [102] }),
  // --- drop schema ---
  ok("DROP SCHEMA t8_s1", "drop schema: one schema", { setup: [S1] }),
  ok("DROP SCHEMA IF EXISTS t8_s1", "drop schema: IF EXISTS", { setup: [S1] }),
  ok("DROP SCHEMA [select]", "drop schema: a bracketed reserved word", {
    parseOnly:
      "an unusual name in a principal, schema or database position: the allowlist admits only the scratch names there",
  }),
  ok("DROP SCHEMA t8_s1;", "drop schema: a `;` after it", { setup: [S1] }),
  no("DROP SCHEMA t8_s1, t8_s2", "drop schema: one name", { errors: [102] }),
  no("DROP SCHEMA db.t8_s1", "drop schema: one name part", { errors: [102] }),
  // --- create type ---
  ok("CREATE TYPE t8_t FROM int", "create type: FROM a type"),
  ok("CREATE TYPE t8_t FROM varchar(10) NOT NULL", "create type: NOT NULL"),
  ok("CREATE TYPE dbo.t8_t FROM int NULL", "create type: a qualified name and NULL"),
  ok("CREATE TYPE t8_t FROM decimal(5, 2)", "create type: a precision and scale"),
  ok("CREATE TYPE t8_t FROM nvarchar(max)", "create type: (max)"),
  ok("CREATE TYPE t8_t FROM xml", "create type: xml", { snapshot: "15226: an alias type can't be based on xml" }),
  ok("CREATE TYPE t8_t FROM int(5)", "create type: a length on int", { snapshot: "2716 and 225: int takes no length" }),
  ok("CREATE TYPE t8_t FROM dbo.other", "create type: FROM a user type", {
    setup: ["CREATE TYPE dbo.other FROM int"],
    snapshot: "222: an alias type's base is a system type",
  }),
  ok("CREATE TYPE #t FROM int", "create type: a name starting with #"),
  ok("CREATE TYPE [select] FROM int", "create type: a bracketed reserved word"),
  ok("CREATE TYPE [1a] FROM int", "create type: a number-shaped name"),
  ok("CREATE TYPE [a]]b] FROM int", "create type: a name holding ]"),
  refused("CREATE TYPE db.s.t FROM int", "create type: at most two parts (117)", [117]),
  no("CREATE TYPE t8_t FROM int NOT NULL NULL", "create type: one nullability", { errors: [156] }),
  no("CREATE TYPE t8_t FROM int IDENTITY", "create type: no IDENTITY", { errors: [156] }),
  no("CREATE TYPE t8_t FROM int DEFAULT 1", "create type: no DEFAULT", { errors: [156] }),
  no("CREATE TYPE t8_t FROM varchar(5) COLLATE Latin1_General_CI_AS", "create type: no COLLATE", { errors: [156] }),
  no("CREATE TYPE t8_t", "create type: FROM or AS TABLE", { errors: [102] }),
  {
    stmt: "CREATE TYPE t8_t EXTERNAL NAME a.b",
    expect: "rejected",
    note: "create type: EXTERNAL NAME (CLR)",
    strict: "CREATE TYPE … EXTERNAL NAME (CLR types) is not supported yet (a post-ship slice)",
  },
  ok("CREATE TYPE t8_t AS TABLE (a int)", "create type: a table type"),
  ok("CREATE TYPE t8_t AS TABLE (a int PRIMARY KEY, b int, INDEX ix (b))", "create type: a key and an index"),
  ok(
    "CREATE TYPE t8_t AS TABLE (a int IDENTITY(1, 1), b AS a + 1, c int DEFAULT 0 CHECK (c > 0), UNIQUE (b))",
    "create type: identity, computed, default, check and unique",
  ),
  ok(
    "CREATE TYPE t8_t AS TABLE (a int, PRIMARY KEY NONCLUSTERED HASH (a) WITH (BUCKET_COUNT = 8))",
    "create type: a hash key",
    { snapshot: "10791 and 1750: a hash index needs a memory-optimized table type" },
  ),
  ok(
    "CREATE TYPE t8_t AS TABLE (a int PRIMARY KEY CLUSTERED WITH (IGNORE_DUP_KEY = ON))",
    "create type: a key's options",
  ),
  ok("CREATE TYPE t8_t AS TABLE (a int COLLATE Latin1_General_CI_AS NOT NULL)", "create type: a column's collation", {
    snapshot: "447: an int column takes no collation",
  }),
  ok("CREATE TYPE t8_t AS TABLE (a uniqueidentifier ROWGUIDCOL)", "create type: ROWGUIDCOL"),
  ok("CREATE TYPE t8_t AS TABLE (a int MASKED WITH (FUNCTION = 'default()'))", "create type: MASKED"),
  ok("CREATE TYPE t8_t AS TABLE (INDEX ix (a), a int)", "create type: an index before the column"),
  ok("CREATE TYPE t8_t AS TABLE (a int INDEX ix)", "create type: a column's inline index"),
  ok("CREATE TYPE t8_t AS TABLE (a int, INDEX ix NONCLUSTERED (a) INCLUDE (a))", "create type: an index's INCLUDE", {
    snapshot: "1909 and 1750: a key column can't also be included",
  }),
  ok("CREATE TYPE t8_t AS TABLE (a int, INDEX ix (a) WHERE a > 0)", "create type: a filtered index"),
  ok("CREATE TYPE t8_t AS TABLE (a int, b int, PRIMARY KEY (a DESC, b))", "create type: a key's column order"),
  ok("CREATE TYPE t8_t AS TABLE (timestamp)", "create type: a column named timestamp"),
  ok("CREATE TYPE t8_t AS TABLE (a int, CHECK (a > 0))", "create type: a table check"),
  ok("CREATE TYPE t8_t AS TABLE (a int) WITH (MEMORY_OPTIMIZED = ON)", "create type: MEMORY_OPTIMIZED", {
    snapshot: "41327 and 1750: a memory-optimized table type needs an index",
  }),
  ok("CREATE TYPE t8_t AS TABLE (a int) WITH (MEMORY_OPTIMIZED = OFF)", "create type: MEMORY_OPTIMIZED OFF"),
  check("CREATE TYPE t8_t AS TABLE (a int) WITH (DATA_COMPRESSION = PAGE)", "create type: DATA_COMPRESSION (10788)", {
    snapshot: "10788: a table type takes no DATA_COMPRESSION",
    errors: [10788],
  }),
  check("CREATE TYPE t8_t AS TABLE (a int) WITH (DURABILITY = SCHEMA_ONLY)", "create type: DURABILITY (10788)", {
    snapshot: "10788: a table type takes no DURABILITY",
    errors: [10788],
  }),
  ok("CREATE TYPE t8_t AS TABLE (a int, b int, PERIOD FOR SYSTEM_TIME (a, b))", "create type: a period", {
    snapshot: "13504: a table type has no system-time period",
  }),
  ok("CREATE TYPE t8_t AS TABLE (a int GENERATED ALWAYS AS ROW START)", "create type: GENERATED ALWAYS", {
    snapshot: "13501: a table type has no generated-always columns",
  }),
  check(
    "CREATE TYPE t8_t AS TABLE (a int, INDEX ix CLUSTERED COLUMNSTORE)",
    "create type: a columnstore index (35310)",
    { snapshot: "35310: a table type takes no columnstore index", errors: [35310] },
  ),
  check(
    "CREATE TYPE t8_t AS TABLE (a int, INDEX ix (a) WITH (FILLFACTOR = 80))",
    "create type: an index's options (155)",
    { snapshot: "155: a table type's index takes no FILLFACTOR", errors: [155] },
  ),
  no("CREATE TYPE t8_t AS TABLE (a int REFERENCES x (a))", "create type: no foreign key", { errors: [156] }),
  no("CREATE TYPE t8_t AS TABLE (a int, FOREIGN KEY (a) REFERENCES x (a))", "create type: no table foreign key", {
    errors: [156],
  }),
  no("CREATE TYPE t8_t AS TABLE (a int CONSTRAINT pk PRIMARY KEY)", "create type: no named constraint", {
    errors: [156],
  }),
  no("CREATE TYPE t8_t AS TABLE (a int, CONSTRAINT c CHECK (a > 0))", "create type: no named table constraint", {
    errors: [156],
  }),
  no("CREATE TYPE t8_t AS TABLE (a int CONSTRAINT d DEFAULT 1)", "create type: no named default", { errors: [156] }),
  no("CREATE TYPE t8_t AS TABLE (a int NULL CONSTRAINT x NOT NULL)", "create type: no named nullability", {
    errors: [156],
  }),
  no(
    "CREATE TYPE t8_t AS TABLE (a int IDENTITY NOT FOR REPLICATION)",
    "create type: no NOT FOR REPLICATION on IDENTITY",
    { errors: [102] },
  ),
  no(
    "CREATE TYPE t8_t AS TABLE (a int CHECK NOT FOR REPLICATION (a > 0))",
    "create type: no NOT FOR REPLICATION on CHECK",
    { errors: [102] },
  ),
  no("CREATE TYPE t8_t AS TABLE (a varbinary(max) FILESTREAM)", "create type: no FILESTREAM", { errors: [102] }),
  no("CREATE TYPE t8_t AS TABLE (a int SPARSE NULL)", "create type: no SPARSE", { errors: [102] }),
  no(
    "CREATE TYPE t8_t AS TABLE (a int ENCRYPTED WITH (COLUMN_ENCRYPTION_KEY = k, ENCRYPTION_TYPE = DETERMINISTIC, ALGORITHM = 'AEAD_AES_256_CBC_HMAC_SHA_256'))",
    "create type: no ENCRYPTED",
    { errors: [102] },
  ),
  no("CREATE TYPE t8_t AS TABLE (a int, INDEX ix (a) ON [PRIMARY])", "create type: no index ON", { errors: [156] }),
  no("CREATE TYPE t8_t AS TABLE (a int) ON [PRIMARY]", "create type: no ON", { errors: [156] }),
  no("CREATE TYPE t8_t AS TABLE (a int,)", "create type: no trailing comma", { errors: [102] }),
  no("CREATE TYPE t8_t AS TABLE ()", "create type: an empty table", { errors: [102] }),
  no("CREATE TYPE t8_t AS TABLE (b AS 1)", "create type: a computed column alone", { errors: [102] }),
  no("CREATE TYPE t8_t AS TABLE (a int) WITH (FOO = ON)", "create type: an unknown option", { errors: [102] }),
  no("CREATE TYPE t8_t AS TABLE (a int) WITH (MEMORY_OPTIMIZED = 1)", "create type: MEMORY_OPTIMIZED takes ON or OFF", {
    errors: [102],
  }),
  no(
    "CREATE TYPE t8_t AS TABLE (a int) WITH (MEMORY_OPTIMIZED = OFF, MEMORY_OPTIMIZED = ON)",
    "create type: MEMORY_OPTIMIZED once",
    { errors: [102, 102] },
  ),
  // --- drop type ---
  ok("DROP TYPE t8_t", "drop type: one type", { setup: [TY] }),
  ok("DROP TYPE IF EXISTS dbo.t8_t", "drop type: IF EXISTS and a schema"),
  no("DROP TYPE t8_t, u", "drop type: one name", { errors: [102] }),
  refused("DROP TYPE a.b.c", "drop type: at most two parts (117)", [117]),
  ok("DROP TYPE [select]", "drop type: a bracketed reserved word", { setup: ["CREATE TYPE [select] FROM int"] }),
  // --- create sequence ---
  ok("CREATE SEQUENCE q", "create sequence: no options"),
  ok(
    "CREATE SEQUENCE dbo.q AS bigint START WITH 1 INCREMENT BY 1 MINVALUE 1 MAXVALUE 10 CYCLE CACHE 5",
    "create sequence: every option",
  ),
  ok(
    "CREATE SEQUENCE q CACHE 5 CYCLE MAXVALUE 10 MINVALUE 1 INCREMENT BY 2 START WITH 3 AS int",
    "create sequence: options in another order",
  ),
  ok("CREATE SEQUENCE q NO MINVALUE NO MAXVALUE NO CYCLE NO CACHE", "create sequence: the NO forms"),
  ok("CREATE SEQUENCE q CACHE", "create sequence: CACHE with no size"),
  ok("CREATE SEQUENCE q CACHE 0", "create sequence: CACHE 0", { snapshot: "11706: CACHE takes a positive size" }),
  ok("CREATE SEQUENCE q START WITH -5", "create sequence: a negative start"),
  ok("CREATE SEQUENCE q START WITH - 5", "create sequence: a sign apart from its number"),
  ok("CREATE SEQUENCE q MINVALUE -1 MAXVALUE +5", "create sequence: signed bounds"),
  ok("CREATE SEQUENCE q START WITH 1.5", "create sequence: a decimal start", {
    snapshot: "11708: an int sequence takes whole numbers",
  }),
  ok("CREATE SEQUENCE q INCREMENT BY 1.5", "create sequence: a decimal increment", {
    snapshot: "11708: an int sequence takes whole numbers",
  }),
  ok("CREATE SEQUENCE q AS dbo.mytype", "create sequence: AS a user type", {
    setup: ["CREATE TYPE dbo.mytype FROM int"],
  }),
  ok("CREATE SEQUENCE q AS decimal(10, 0)", "create sequence: AS decimal"),
  ok("CREATE SEQUENCE [select]", "create sequence: a bracketed reserved word"),
  check("CREATE SEQUENCE #q", "create sequence: no temp sequence (11714)", {
    snapshot: "11714: no temp sequence",
    errors: [11714],
  }),
  refused("CREATE SEQUENCE a.b.c", "create sequence: no database part (166)", [166]),
  refused("CREATE SEQUENCE q START WITH 1 START WITH 2", "create sequence: an option twice (11712)", [11712]),
  refused("CREATE SEQUENCE q CYCLE NO CYCLE", "create sequence: CYCLE and NO CYCLE (11712)", [11712]),
  no("CREATE SEQUENCE q START 1", "create sequence: START WITH", { errors: [102] }),
  no("CREATE SEQUENCE q INCREMENT 1", "create sequence: INCREMENT BY", { errors: [102] }),
  no("CREATE SEQUENCE q START WITH (1)", "create sequence: no parentheses", { errors: [102] }),
  no("CREATE SEQUENCE q START WITH @v", "create sequence: no variable", { errors: [102] }),
  no("CREATE SEQUENCE q START WITH 0x10", "create sequence: no binary", { errors: [102] }),
  no("CREATE SEQUENCE q START WITH $5", "create sequence: no money", { errors: [102] }),
  no("CREATE SEQUENCE q START WITH 1e3", "create sequence: no float", { errors: [102] }),
  no("CREATE SEQUENCE q CACHE -1", "create sequence: CACHE takes no sign", { errors: [102] }),
  refused("CREATE SEQUENCE q RESTART WITH 1", "create sequence: no RESTART (11709)", [11709]),
  ok("CREATE SEQUENCE q SELECT 1", "create sequence: a statement after it", {
    parseOnly: "a SELECT, which the objects check's allowlist doesn't read",
  }),
  // --- alter sequence ---
  ok("ALTER SEQUENCE q RESTART", "alter sequence: RESTART", { setup: [Q] }),
  ok("ALTER SEQUENCE q RESTART WITH 5 INCREMENT BY 2", "alter sequence: RESTART WITH and INCREMENT", { setup: [Q] }),
  ok("ALTER SEQUENCE q RESTART WITH -1 NO CACHE", "alter sequence: a negative restart and NO CACHE", { setup: [Q] }),
  ok("ALTER SEQUENCE q NO MAXVALUE CYCLE", "alter sequence: NO MAXVALUE and CYCLE", { setup: [Q] }),
  refused("ALTER SEQUENCE q", "alter sequence: an option (11715)", [11715]),
  refused("ALTER SEQUENCE q AS int", "alter sequence: no AS (11711)", [11711]),
  refused("ALTER SEQUENCE q START WITH 1", "alter sequence: no START (11710)", [11710]),
  refused("ALTER SEQUENCE q RESTART RESTART", "alter sequence: RESTART once (11712)", [11712]),
  // --- drop sequence ---
  ok("DROP SEQUENCE q", "drop sequence: one sequence", { setup: [Q] }),
  ok("DROP SEQUENCE IF EXISTS q, dbo.r", "drop sequence: IF EXISTS and a list"),
  refused("DROP SEQUENCE a.b.c", "drop sequence: no database part (166)", [166]),
  // --- create synonym ---
  ok("CREATE SYNONYM sy FOR t", "create synonym: a one-part target"),
  ok("CREATE SYNONYM dbo.sy FOR srv.db.sch.t", "create synonym: a four-part target"),
  ok("CREATE SYNONYM sy FOR a..t", "create synonym: an empty middle part"),
  ok("CREATE SYNONYM sy FOR .t", "create synonym: an empty leading part"),
  ok("CREATE SYNONYM sy FOR #t", "create synonym: a temp table"),
  ok("CREATE SYNONYM #sy FOR t", "create synonym: a name starting with #", { snapshot: "208: no temp synonym" }),
  ok("CREATE SYNONYM [select] FOR [from]", "create synonym: bracketed reserved words"),
  ok("CREATE SYNONYM sy FOR t;", "create synonym: a `;` after it"),
  refused("CREATE SYNONYM db.s.sy FOR t", "create synonym: no database part (166)", [166]),
  refused("CREATE SYNONYM sy FOR a.b.c.d.e", "create synonym: a target of at most four parts (117)", [117]),
  no("CREATE SYNONYM sy FOR @t", "create synonym: no variable", { errors: [102] }),
  no("CREATE SYNONYM sy t", "create synonym: FOR", { errors: [102] }),
  // --- drop synonym ---
  ok("DROP SYNONYM sy", "drop synonym: one synonym", { setup: [SY] }),
  ok("DROP SYNONYM IF EXISTS sy, dbo.sz", "drop synonym: IF EXISTS and a list"),
  refused("DROP SYNONYM a.b.c", "drop synonym: no database part (166)", [166]),
  // --- create database ---
  ok("CREATE DATABASE t8_d1", "create database: a name"),
  ok("CREATE DATABASE t8_d1 COLLATE Latin1_General_CI_AS", "create database: COLLATE"),
  ok("CREATE DATABASE [t8 d1]", "create database: a bracketed name with a space", {
    parseOnly:
      "an unusual name in a principal, schema or database position: the allowlist admits only the scratch names there",
  }),
  ok("CREATE DATABASE #d", "create database: a name starting with #", {
    parseOnly:
      "an unusual name in a principal, schema or database position: the allowlist admits only the scratch names there",
  }),
  ok("CREATE DATABASE audit", "create database: a database named audit", {
    parseOnly:
      "an unusual name in a principal, schema or database position: the allowlist admits only the scratch names there",
  }),
  no("CREATE DATABASE a.b", "create database: one name part", { errors: [102] }),
  no("CREATE DATABASE t8_d1 COLLATE x COLLATE y", "create database: COLLATE once", { errors: [156] }),
  {
    stmt: "CREATE DATABASE t8_d1 CONTAINMENT = PARTIAL",
    expect: "rejected",
    note: "create database: CONTAINMENT",
    strict: "CREATE DATABASE … CONTAINMENT is not supported yet (a post-ship slice)",
  },
  {
    stmt: "CREATE DATABASE t8_d1 WITH TRUSTWORTHY ON",
    expect: "rejected",
    note: "create database: WITH options",
    strict: "CREATE DATABASE … WITH is not supported yet (a post-ship slice)",
  },
  {
    stmt: "CREATE DATABASE t8_d1 AS SNAPSHOT OF e",
    expect: "rejected",
    note: "create database: AS SNAPSHOT",
    strict: "CREATE DATABASE … AS is not supported yet (a post-ship slice)",
  },
  // --- drop database ---
  ok("DROP DATABASE t8_d1", "drop database: one database", { setup: [D1] }),
  ok("DROP DATABASE IF EXISTS t8_d1, t8_d2", "drop database: IF EXISTS and a list", { setup: [D1, D2] }),
  ok("DROP DATABASE scoped", "drop database: a database named scoped", {
    parseOnly:
      "an unusual name in a principal, schema or database position: the allowlist admits only the scratch names there",
  }),
  ok("DROP DATABASE audit, encryption", "drop database: databases named audit and encryption", {
    parseOnly:
      "an unusual name in a principal, schema or database position: the allowlist admits only the scratch names there",
  }),
  no("DROP DATABASE a.b", "drop database: one name part", { errors: [102] }),
  {
    stmt: "DROP DATABASE SCOPED CREDENTIAL c",
    expect: "rejected",
    note: "drop database: DATABASE SCOPED CREDENTIAL",
    strict: "DROP DATABASE SCOPED CREDENTIAL is not supported yet (a post-ship slice)",
  },
  {
    stmt: "DROP DATABASE AUDIT SPECIFICATION s",
    expect: "rejected",
    note: "drop database: DATABASE AUDIT SPECIFICATION",
    strict: "DROP DATABASE AUDIT SPECIFICATION is not supported yet (a post-ship slice)",
  },
  {
    stmt: "DROP DATABASE ENCRYPTION KEY",
    expect: "rejected",
    note: "drop database: DATABASE ENCRYPTION KEY",
    strict: "DROP DATABASE ENCRYPTION KEY is not supported yet (a post-ship slice)",
  },
  // --- create database ---
  {
    stmt: "CREATE DATABASE SCOPED CREDENTIAL c WITH IDENTITY = 'x'",
    expect: "rejected",
    note: "create database: DATABASE SCOPED CREDENTIAL",
    strict: "CREATE DATABASE SCOPED CREDENTIAL is not supported yet (a post-ship slice)",
  },
  // --- create user ---
  ok("CREATE USER t8_u1", "create user: a name", {
    snapshot: "15007: a user with no source names a login of its own name",
  }),
  ok("CREATE USER t8_u1 FOR LOGIN t8_l1", "create user: FOR LOGIN", { setup: [L1] }),
  ok("CREATE USER t8_u1 FROM LOGIN t8_l1 WITH DEFAULT_SCHEMA = t8_s1", "create user: FROM LOGIN and DEFAULT_SCHEMA", {
    setup: [L1],
  }),
  ok("CREATE USER t8_u1 WITHOUT LOGIN", "create user: WITHOUT LOGIN"),
  ok("CREATE USER t8_u1 WITHOUT LOGIN WITH DEFAULT_SCHEMA = dbo", "create user: WITHOUT LOGIN, then WITH"),
  ok(
    "CREATE USER t8_u1 WITH DEFAULT_SCHEMA = dbo, ALLOW_ENCRYPTED_VALUE_MODIFICATIONS = ON",
    "create user: two options",
    { snapshot: "15007: a user with no source names a login of its own name" },
  ),
  ok("CREATE USER t8_u1 WITH DEFAULT_LANGUAGE = English", "create user: DEFAULT_LANGUAGE", {
    snapshot: "15007: a user with no source names a login of its own name",
  }),
  ok("CREATE USER t8_u1 WITH DEFAULT_LANGUAGE = 1033", "create user: a language id", {
    snapshot: "15007: a user with no source names a login of its own name",
  }),
  ok("CREATE USER t8_u1 WITH DEFAULT_LANGUAGE = NONE", "create user: DEFAULT_LANGUAGE NONE", {
    snapshot: "15007: a user with no source names a login of its own name",
  }),
  ok("CREATE USER t8_u1 WITH PASSWORD = 'pw'", "create user: a contained user's password", {
    parseOnly: "a contained user's password needs the server option contained database authentication",
  }),
  ok(
    "CREATE USER t8_u1 WITH PASSWORD = 'pw', DEFAULT_SCHEMA = dbo, SID = 0x01",
    "create user: a password, a schema and a SID",
    { parseOnly: "a contained user's password needs the server option contained database authentication" },
  ),
  ok("CREATE USER t8_u1 FROM CERTIFICATE c", "create user: FROM CERTIFICATE", {
    parseOnly: "needs a server-level certificate, asymmetric key or credential",
  }),
  ok("CREATE USER t8_u1 FOR CERTIFICATE c", "create user: FOR CERTIFICATE", {
    parseOnly: "needs a server-level certificate, asymmetric key or credential",
  }),
  ok("CREATE USER t8_u1 FROM ASYMMETRIC KEY k", "create user: FROM ASYMMETRIC KEY", {
    parseOnly: "needs a server-level certificate, asymmetric key or credential",
  }),
  ok("CREATE USER t8_u1 FROM EXTERNAL PROVIDER", "create user: FROM EXTERNAL PROVIDER", {
    only: "2022",
    parseOnly: "FROM EXTERNAL PROVIDER is Microsoft Entra ID only",
  }),
  ok("CREATE USER [d\\u]", "create user: a Windows name", {
    parseOnly: "a Windows login or user: SQL Server on Linux has no Active Directory here",
  }),
  ok("CREATE USER [select]", "create user: a bracketed reserved word", {
    parseOnly:
      "an unusual name in a principal, schema or database position: the allowlist admits only the scratch names there",
  }),
  ok("CREATE USER t8_u1 WITH DEFAULT_SCHEMA = [select]", "create user: a bracketed default schema", {
    parseOnly:
      "an unusual name in a principal, schema or database position: the allowlist admits only the scratch names there",
  }),
  no("CREATE USER t8_u1 WITH DEFAULT_SCHEMA = t8_s1 WITHOUT LOGIN", "create user: WITHOUT LOGIN before WITH", {
    errors: [102],
  }),
  no(
    "CREATE USER t8_u1 FOR LOGIN t8_l1 WITH DEFAULT_SCHEMA = t8_s1, DEFAULT_SCHEMA = dbo",
    "create user: an option once",
    { errors: [102] },
  ),
  no("CREATE USER t8_u1 LOGIN t8_l1", "create user: FOR or FROM before LOGIN", { errors: [102] }),
  no("CREATE USER t8_u1 WITH DEFAULT_SCHEMA = 's'", "create user: a schema name, not a string", { errors: [102] }),
  check("CREATE USER t8_u1 WITHOUT LOGIN WITH PASSWORD = 'pw'", "create user: WITHOUT LOGIN and a password (33235)", {
    snapshot: "33235: a user without a login takes no password",
    errors: [33235],
  }),
  no("CREATE USER t8_u1 WITH FOO = 1", "create user: an unknown option", { errors: [102] }),
  no("CREATE USER select", "create user: a bare reserved word", { errors: [156] }),
  no("CREATE USER @u", "create user: never a variable", { errors: [102] }),
  // --- alter user ---
  ok("ALTER USER t8_u1 WITH NAME = t8_u2", "alter user: NAME", { setup: [U1] }),
  ok("ALTER USER t8_u1 WITH NAME = t8_u2, DEFAULT_SCHEMA = t8_s1, LOGIN = t8_l1", "alter user: three options", {
    setup: [L1, L2, "CREATE USER t8_u1 FOR LOGIN t8_l2"],
  }),
  ok("ALTER USER t8_u1 WITH DEFAULT_SCHEMA = NULL", "alter user: DEFAULT_SCHEMA NULL", {
    setup: [U1],
    snapshot: "102: DEFAULT_SCHEMA = NULL is read by PARSEONLY but refused when it runs",
  }),
  ok("ALTER USER t8_u1 WITH DEFAULT_LANGUAGE = NONE", "alter user: DEFAULT_LANGUAGE NONE", {
    setup: [U1],
    snapshot: "33234: DEFAULT_LANGUAGE needs a contained database",
  }),
  ok("ALTER USER t8_u1 WITH LOGIN = t8_l1, PASSWORD = 'pw'", "alter user: LOGIN and PASSWORD", {
    parseOnly: "a contained user's password needs the server option contained database authentication",
  }),
  ok("ALTER USER t8_u1 WITH PASSWORD = 'pw' OLD_PASSWORD = 'pw'", "alter user: OLD_PASSWORD", {
    parseOnly: "OLD_PASSWORD needs the principal's own connection",
  }),
  no("ALTER USER t8_u1 WITH NAME = t8_u2 NAME = t8_u3", "alter user: options need commas", { errors: [102] }),
  no("ALTER USER t8_u1", "alter user: WITH", { errors: [102] }),
  no("ALTER USER t8_u1 WITH SID = 0x01", "alter user: no SID", { errors: [102] }),
  // --- drop user ---
  ok("DROP USER t8_u1", "drop user: one user", { setup: [U1] }),
  ok("DROP USER IF EXISTS t8_u1", "drop user: IF EXISTS", { setup: [U1] }),
  ok("DROP USER [select]", "drop user: a bracketed reserved word", {
    parseOnly:
      "an unusual name in a principal, schema or database position: the allowlist admits only the scratch names there",
  }),
  no("DROP USER t8_u1, t8_u2", "drop user: one name", { errors: [102] }),
  // --- create role ---
  ok("CREATE ROLE t8_r1", "create role: a name"),
  ok("CREATE ROLE t8_r1 AUTHORIZATION t8_u1", "create role: an owner", { setup: [U1] }),
  ok("CREATE ROLE t8_r1 AUTHORIZATION dbo", "create role: owned by dbo", {
    parseOnly: "names dbo or public as a principal: the oracle never runs a statement on a built-in principal",
  }),
  ok("CREATE ROLE [select]", "create role: a bracketed reserved word", {
    parseOnly:
      "an unusual name in a principal, schema or database position: the allowlist admits only the scratch names there",
  }),
  ok("CREATE ROLE [a b]", "create role: a name with a space", {
    parseOnly:
      "an unusual name in a principal, schema or database position: the allowlist admits only the scratch names there",
  }),
  no("CREATE ROLE t8_r1 AUTHORIZATION public", "create role: public bare as the owner", { errors: [156] }),
  // --- alter role ---
  ok("ALTER ROLE t8_r1 ADD MEMBER t8_u1", "alter role: ADD MEMBER", { setup: [R1, U1] }),
  ok("ALTER ROLE t8_r1 DROP MEMBER t8_u1", "alter role: DROP MEMBER", {
    setup: [R1, U1, "ALTER ROLE t8_r1 ADD MEMBER t8_u1"],
  }),
  ok("ALTER ROLE t8_r1 WITH NAME = t8_r2", "alter role: a new name", { setup: [R1] }),
  ok("ALTER ROLE t8_r1 WITH NAME = [x y]", "alter role: a bracketed new name", {
    parseOnly:
      "an unusual name in a principal, schema or database position: the allowlist admits only the scratch names there",
  }),
  ok("ALTER ROLE t8_r1 ADD MEMBER [d\\u]", "alter role: a Windows member", {
    parseOnly: "a Windows login or user: SQL Server on Linux has no Active Directory here",
  }),
  no("ALTER ROLE t8_r1 ADD MEMBER t8_u1, t8_u2", "alter role: one member", { errors: [102] }),
  no("ALTER ROLE t8_r1 ADD MEMBER public", "alter role: public bare as a member", { errors: [156] }),
  refused("ALTER ROLE t8_r1 ADD MEMBER t8_u1 DROP MEMBER t8_u2", "alter role: one action (343)", [343]),
  no("ALTER ROLE t8_r1 ADD t8_u1", "alter role: MEMBER after ADD", { errors: [102] }),
  // --- drop role ---
  ok("DROP ROLE t8_r1", "drop role: one role", { setup: [R1] }),
  ok("DROP ROLE IF EXISTS t8_r1", "drop role: IF EXISTS", { setup: [R1] }),
  no("DROP ROLE t8_r1, t8_r2", "drop role: one name", { errors: [102] }),
  // --- create role ---
  {
    stmt: "CREATE SERVER ROLE r",
    expect: "rejected",
    note: "create role: SERVER ROLE",
    strict: "CREATE SERVER ROLE is not supported yet (a post-ship slice)",
  },
  // --- alter role ---
  {
    stmt: "ALTER SERVER ROLE r ADD MEMBER l",
    expect: "rejected",
    note: "alter role: SERVER ROLE",
    strict: "ALTER SERVER ROLE is not supported yet (a post-ship slice)",
  },
  // --- drop role ---
  {
    stmt: "DROP SERVER ROLE r",
    expect: "rejected",
    note: "drop role: SERVER ROLE",
    strict: "DROP SERVER ROLE is not supported yet (a post-ship slice)",
  },
  // --- create role ---
  {
    stmt: "CREATE APPLICATION ROLE r WITH PASSWORD = 'pw'",
    expect: "rejected",
    note: "create role: APPLICATION ROLE",
    strict: "CREATE APPLICATION ROLE is not supported yet (a post-ship slice)",
  },
  // --- create login ---
  ok("CREATE LOGIN t8_l1 WITH PASSWORD = 'pw'", "create login: a password"),
  ok("CREATE LOGIN t8_l1 WITH PASSWORD = N'pw'", "create login: an N'' password"),
  ok(
    "CREATE LOGIN t8_l1 WITH PASSWORD = 'pw' MUST_CHANGE, CHECK_EXPIRATION = ON, CHECK_POLICY = ON",
    "create login: MUST_CHANGE and the checks",
  ),
  ok("CREATE LOGIN t8_l1 WITH PASSWORD = 'pw' HASHED", "create login: a string HASHED", {
    parseOnly: "a HASHED password would set a known password",
  }),
  ok("CREATE LOGIN t8_l1 WITH PASSWORD = 0x0200 HASHED", "create login: a hash", {
    parseOnly: "a HASHED password would set a known password",
  }),
  ok("CREATE LOGIN t8_l1 WITH PASSWORD = 'pw' MUST_CHANGE HASHED", "create login: MUST_CHANGE then HASHED", {
    parseOnly: "a HASHED password would set a known password",
  }),
  ok(
    "CREATE LOGIN t8_l1 WITH PASSWORD = 'pw', DEFAULT_DATABASE = [t8_d1], DEFAULT_LANGUAGE = [us_english]",
    "create login: a default database and language",
    { setup: [D1] },
  ),
  ok(
    "CREATE LOGIN t8_l1 WITH PASSWORD = 'pw', SID = 0x01, CHECK_POLICY = OFF, CREDENTIAL = c",
    "create login: SID, CHECK_POLICY and CREDENTIAL",
    { parseOnly: "needs a server-level certificate, asymmetric key or credential" },
  ),
  ok("CREATE LOGIN [d\\u] FROM WINDOWS", "create login: FROM WINDOWS", {
    parseOnly: "a Windows login or user: SQL Server on Linux has no Active Directory here",
  }),
  ok(
    "CREATE LOGIN [d\\u] FROM WINDOWS WITH DEFAULT_DATABASE = t8_d1, DEFAULT_LANGUAGE = English",
    "create login: FROM WINDOWS with options",
    { parseOnly: "a Windows login or user: SQL Server on Linux has no Active Directory here" },
  ),
  ok("CREATE LOGIN t8_l1 FROM CERTIFICATE c", "create login: FROM CERTIFICATE", {
    parseOnly: "needs a server-level certificate, asymmetric key or credential",
  }),
  ok("CREATE LOGIN t8_l1 FROM CERTIFICATE c WITH CREDENTIAL = x", "create login: FROM CERTIFICATE with a credential", {
    parseOnly: "needs a server-level certificate, asymmetric key or credential",
  }),
  ok("CREATE LOGIN t8_l1 FROM ASYMMETRIC KEY k", "create login: FROM ASYMMETRIC KEY", {
    parseOnly: "needs a server-level certificate, asymmetric key or credential",
  }),
  ok("CREATE LOGIN t8_l1 FROM EXTERNAL PROVIDER", "create login: FROM EXTERNAL PROVIDER", {
    only: "2022",
    parseOnly: "FROM EXTERNAL PROVIDER is Microsoft Entra ID only",
  }),
  ok("CREATE LOGIN [select] WITH PASSWORD = 'pw'", "create login: a bracketed reserved word", {
    parseOnly:
      "an unusual name in a principal, schema or database position: the allowlist admits only the scratch names there",
  }),
  no("CREATE LOGIN t8_l1 WITH PASSWORD = 0x01", "create login: a hash needs HASHED", { errors: [102] }),
  no("CREATE LOGIN t8_l1 WITH PASSWORD = 'pw', CHECK_POLICY = ON, CHECK_POLICY = OFF", "create login: an option once", {
    errors: [102],
  }),
  no("CREATE LOGIN t8_l1 WITH DEFAULT_DATABASE = master", "create login: PASSWORD first", { errors: [102] }),
  no("CREATE LOGIN t8_l1 WITH SID = 0x01, PASSWORD = 'pw'", "create login: PASSWORD before SID", { errors: [102] }),
  no("CREATE LOGIN t8_l1 WITH PASSWORD = 'pw', DEFAULT_LANGUAGE = 1033", "create login: a language name, not an id", {
    errors: [102],
  }),
  no("CREATE LOGIN t8_l1 FROM WINDOWS WITH PASSWORD = 'pw'", "create login: FROM WINDOWS takes no password", {
    errors: [102],
  }),
  no("CREATE LOGIN t8_l1 WITH PASSWORD = @p", "create login: no variable password", { errors: [102] }),
  no("CREATE LOGIN t8_l1 WITH PASSWORD = 'pw', SID = 1", "create login: a SID is binary", { errors: [102] }),
  no("CREATE LOGIN t8_l1 WITH PASSWORD = 'pw' UNLOCK", "create login: no UNLOCK", { errors: [102] }),
  no("CREATE LOGIN t8_l1", "create login: WITH PASSWORD or FROM", { errors: [102] }),
  // --- alter login ---
  ok("ALTER LOGIN t8_l1 ENABLE", "alter login: ENABLE", { setup: [L1] }),
  ok("ALTER LOGIN t8_l1 DISABLE", "alter login: DISABLE", { setup: [L1] }),
  ok("ALTER LOGIN t8_l1 WITH NAME = t8_l2", "alter login: NAME", { setup: [L1] }),
  ok("ALTER LOGIN t8_l1 WITH PASSWORD = 'pw' OLD_PASSWORD = 'pw'", "alter login: OLD_PASSWORD", {
    parseOnly: "OLD_PASSWORD needs the principal's own connection",
  }),
  ok("ALTER LOGIN t8_l1 WITH PASSWORD = 'pw' UNLOCK", "alter login: UNLOCK", { setup: [L1] }),
  ok("ALTER LOGIN t8_l1 WITH PASSWORD = 'pw' UNLOCK MUST_CHANGE", "alter login: UNLOCK and MUST_CHANGE", {
    setup: [L1],
    snapshot: "15099: MUST_CHANGE needs CHECK_EXPIRATION",
  }),
  ok(
    "ALTER LOGIN t8_l1 WITH PASSWORD = 'pw' MUST_CHANGE, CHECK_EXPIRATION = ON",
    "alter login: MUST_CHANGE and a check",
    { setup: [L1] },
  ),
  ok("ALTER LOGIN t8_l1 WITH PASSWORD = 0x0200 HASHED", "alter login: a hash", {
    parseOnly: "a HASHED password would set a known password",
  }),
  ok(
    "ALTER LOGIN t8_l1 WITH DEFAULT_DATABASE = t8_d1, DEFAULT_LANGUAGE = English, CHECK_POLICY = OFF",
    "alter login: database, language and policy",
    { setup: [L1, D1] },
  ),
  ok("ALTER LOGIN t8_l1 WITH CREDENTIAL = c", "alter login: CREDENTIAL", {
    parseOnly: "needs a server-level certificate, asymmetric key or credential",
  }),
  ok("ALTER LOGIN t8_l1 WITH NAME = t8_l2, NO CREDENTIAL", "alter login: NO CREDENTIAL", {
    setup: [L1],
    snapshot: "15151: the login has no credential to remove",
  }),
  ok("ALTER LOGIN t8_l1 ADD CREDENTIAL c", "alter login: ADD CREDENTIAL", {
    parseOnly: "needs a server-level certificate, asymmetric key or credential",
  }),
  ok("ALTER LOGIN t8_l1 DROP CREDENTIAL c", "alter login: DROP CREDENTIAL", {
    parseOnly: "needs a server-level certificate, asymmetric key or credential",
  }),
  ok("ALTER LOGIN [d\\u] DISABLE", "alter login: a Windows name", {
    parseOnly: "a Windows login or user: SQL Server on Linux has no Active Directory here",
  }),
  no("ALTER LOGIN t8_l1 ENABLE DISABLE", "alter login: one action", { errors: [102] }),
  no("ALTER LOGIN t8_l1 WITH SID = 0x01", "alter login: no SID", { errors: [102] }),
  no("ALTER LOGIN t8_l1 WITH PASSWORD = 'pw' OLD_PASSWORD = 'pw' UNLOCK", "alter login: OLD_PASSWORD alone", {
    errors: [102],
  }),
  no("ALTER LOGIN t8_l1 WITH PASSWORD = 'pw', OLD_PASSWORD = 'pw'", "alter login: OLD_PASSWORD follows its password", {
    errors: [102],
  }),
  no("ALTER LOGIN t8_l1", "alter login: an action", { errors: [102] }),
  // --- drop login ---
  ok("DROP LOGIN t8_l1", "drop login: one login", { setup: [L1] }),
  ok("DROP LOGIN [d\\u]", "drop login: a Windows name", {
    parseOnly: "a Windows login or user: SQL Server on Linux has no Active Directory here",
  }),
  ok("DROP LOGIN t8_l1;", "drop login: a `;` after it", { setup: [L1] }),
  no("DROP LOGIN IF EXISTS t8_l1", "drop login: no IF EXISTS", { errors: [156] }),
  no("DROP LOGIN t8_l1, t8_l2", "drop login: one name", { errors: [102] }),
  // --- grant ---
  ok("GRANT SELECT ON t TO t8_u1", "grant: SELECT on an object", { setup: [T, U1] }),
  ok("GRANT SELECT ON dbo.t TO t8_u1, t8_u2", "grant: two grantees", { setup: [T, U1, U2] }),
  ok("GRANT SELECT ON t TO public", "grant: to public", {
    parseOnly: "names dbo or public as a principal: the oracle never runs a statement on a built-in principal",
  }),
  ok("GRANT SELECT ON t TO [public]", "grant: to public bracketed", {
    parseOnly: "names dbo or public as a principal: the oracle never runs a statement on a built-in principal",
  }),
  ok("GRANT SELECT ON t TO t8_u1 WITH GRANT OPTION", "grant: WITH GRANT OPTION", { setup: [T, U1] }),
  ok("GRANT SELECT ON t TO t8_u1 AS t8_u2", "grant: AS a grantor", {
    setup: [T, U1, U2, "GRANT SELECT ON t TO t8_u2 WITH GRANT OPTION"],
  }),
  ok("GRANT SELECT ON t TO t8_u1 WITH GRANT OPTION AS t8_u2", "grant: WITH GRANT OPTION, then AS", {
    setup: [T, U1, U2, "GRANT SELECT ON t TO t8_u2 WITH GRANT OPTION"],
  }),
  ok("GRANT SELECT, INSERT, UPDATE, DELETE ON t TO t8_u1", "grant: a permission list", { setup: [T, U1] }),
  ok("GRANT select,insert ON t TO t8_u1", "grant: lower case, no blanks", { setup: [T, U1] }),
  ok("GRANT SELECT, SELECT ON t TO t8_u1", "grant: a permission twice", { setup: [T, U1] }),
  ok("GRANT SELECT (a, b) ON t TO t8_u1", "grant: columns after the permission", { setup: [T, U1] }),
  ok("GRANT SELECT ON t (a, b) TO t8_u1", "grant: columns after the object", { setup: [T, U1] }),
  ok("GRANT SELECT ON OBJECT::t (a) TO t8_u1", "grant: columns after OBJECT::", { setup: [T, U1] }),
  ok("GRANT UPDATE (a), REFERENCES (b) ON t TO t8_u1", "grant: columns on UPDATE and REFERENCES", { setup: [T, U1] }),
  ok("GRANT ALL ON t (a) TO t8_u1", "grant: columns on ALL", { setup: [T, U1] }),
  check("GRANT UPDATE (a, b) ON t (c) TO t8_u1", "grant: columns in both places (1019)", {
    snapshot: "1019: columns in both places",
    errors: [1019],
  }),
  refused("GRANT INSERT (a) ON t TO t8_u1", "grant: no columns on INSERT (1020)", [1020]),
  refused("GRANT CONTROL (a) ON t TO t8_u1", "grant: no columns on CONTROL (1020)", [1020]),
  refused("GRANT SELECT ON SCHEMA::t8_s1 (a) TO t8_u1", "grant: no columns on a schema (1020)", [1020]),
  no("GRANT SELECT () ON t TO t8_u1", "grant: an empty column list", { errors: [102] }),
  ok("GRANT ALL TO t8_u1", "grant: ALL with no ON", { setup: [U1] }),
  ok("GRANT ALL PRIVILEGES ON t TO t8_u1", "grant: ALL PRIVILEGES", { setup: [T, U1] }),
  ok("GRANT ALL, SELECT ON t TO t8_u1", "grant: ALL stands alone", { setup: [T, U1] }),
  ok("GRANT VIEW DEFINITION TO t8_u1", "grant: a database permission", { setup: [U1] }),
  ok("GRANT CREATE TABLE, CREATE VIEW TO t8_r1", "grant: two database permissions to a role", { setup: [R1] }),
  ok("GRANT ALTER ANY USER TO t8_u1", "grant: a three-word permission", { setup: [U1] }),
  ok("GRANT CONTROL ON SCHEMA::t8_s1 TO t8_u1", "grant: SCHEMA::", { setup: [S1, U1] }),
  ok("GRANT CONTROL ON SCHEMA :: t8_s1 TO t8_u1", "grant: blanks around ::", { setup: [S1, U1] }),
  ok("GRANT SELECT ON SCHEMA::dbo TO t8_u1", "grant: SCHEMA::dbo", {
    parseOnly: "names dbo or public as a principal: the oracle never runs a statement on a built-in principal",
  }),
  ok("GRANT CONTROL ON USER::t8_u2 TO t8_u1", "grant: USER::", { setup: [U1, U2] }),
  ok("GRANT CONTROL ON ROLE::t8_r1 TO t8_u1", "grant: ROLE::", { setup: [R1, U1] }),
  ok("GRANT EXECUTE ON TYPE::dbo.t8_t TO t8_u1", "grant: TYPE::", { setup: [TY, U1] }),
  ok("GRANT VIEW DEFINITION ON SYMMETRIC KEY::k TO t8_u1", "grant: a two-word class", {
    parseOnly: "its securable is a symmetric key, which no setup can make until this parser reads CREATE SYMMETRIC KEY",
  }),
  ok("GRANT CONTROL ON XML SCHEMA COLLECTION::x TO t8_u1", "grant: a three-word class", {
    parseOnly:
      "its securable is an XML schema collection, which no setup can make until this parser reads CREATE XML SCHEMA COLLECTION",
  }),
  ok("GRANT SELECT ON object::t TO t8_u1", "grant: a lower-case class", { setup: [T, U1] }),
  ok("GRANT CONNECT ON DATABASE::parser_kit_objects TO t8_u1", "grant: DATABASE::", { setup: [U1] }),
  ok("GRANT IMPERSONATE ON LOGIN::t8_l2 TO t8_l1", "grant: LOGIN::", {
    parseOnly: "a server-level permission changes the whole server",
  }),
  ok("GRANT VIEW SERVER STATE TO t8_l1", "grant: a server permission", {
    parseOnly: "a server-level permission changes the whole server",
  }),
  ok("GRANT SELECT ON a.b.c TO t8_u1", "grant: three parts", { parseOnly: "names another database" }),
  ok("GRANT SELECT ON #t TO t8_u1", "grant: a temp name", {
    setup: [U1],
    snapshot: "15151: a temp table is no securable",
  }),
  ok("GRANT SELECT ON [t] TO [t8_u1]", "grant: bracketed names", { setup: [T, U1] }),
  ok("GRANT SELECT ON t TO t8_u1 AS [d\\u]", "grant: a Windows grantor", {
    parseOnly: "a Windows login or user: SQL Server on Linux has no Active Directory here",
  }),
  ok("GRANT SELECT ON t TO t8_u1; DENY INSERT ON t TO t8_u1", "grant: two statements with `;`", { setup: [T, U1] }),
  ok("GRANT SELECT ON t TO t8_u1 REVOKE SELECT ON t FROM t8_u1", "grant: two statements with no `;`", {
    setup: [T, U1],
  }),
  ok("GRANT SELECT ON t TO t8_u1 SELECT 1", "grant: a SELECT after it", {
    parseOnly: "a SELECT, which the objects check's allowlist doesn't read",
  }),
  no("GRANT FOO ON t TO t8_u1", "grant: an unknown permission", { errors: [102] }),
  no("GRANT SELECT ON FOO::t TO t8_u1", "grant: an unknown class", { errors: [102] }),
  no("GRANT SELECT ON [OBJECT]::t TO t8_u1", "grant: the class bare", { errors: [102] }),
  no("GRANT SELECT ON CREDENTIAL::c TO t8_u1", "grant: no CREDENTIAL::", { errors: [102] }),
  no("GRANT SELECT ON XML SCHEMA COLLECTION::x TO t8_u1", "grant: SELECT isn't an XML schema collection's", {
    errors: [102],
  }),
  no("GRANT SELECT ON TYPE::dbo.t TO t8_u1", "grant: SELECT isn't a type's", { errors: [102] }),
  no("GRANT CREATE SEQUENCE TO t8_u1", "grant: CREATE SEQUENCE needs ON", { errors: [102] }),
  no("GRANT IMPERSONATE TO t8_u1", "grant: IMPERSONATE needs ON", { errors: [102] }),
  refused("GRANT SELECT ON a.b.c.d TO t8_u1", "grant: at most three parts (117)", [117]),
  refused("GRANT SELECT ON OBJECT::a.b.c.d TO t8_u1", "grant: at most three parts after OBJECT:: (117)", [117]),
  no("GRANT SELECT ON @t TO t8_u1", "grant: no variable securable", { errors: [102] }),
  no("GRANT SELECT ON t TO @u", "grant: no variable grantee", { errors: [102] }),
  no("GRANT SELECT ON t TO select", "grant: a bare reserved grantee", { errors: [156] }),
  no("GRANT SELECT ON t TO t8_u1 AS public", "grant: public bare as the grantor", { errors: [156] }),
  no("GRANT SELECT ON t TO t8_u1 CASCADE", "grant: no CASCADE", { errors: [102] }),
  no("GRANT SELECT ON t TO t8_u1 WITH GRANT", "grant: WITH GRANT OPTION in full", { errors: [102] }),
  no("GRANT SELECT ON t FROM t8_u1", "grant: TO, not FROM", { errors: [102] }),
  no("GRANT SELECT ON t", "grant: TO", { errors: [102] }),
  no("GRANT ON t TO t8_u1", "grant: a permission", { errors: [156] }),
  no("GRANT SELECT ON OBJECT::t TO t8_u1, ROLE::t8_r1", "grant: a grantee has no class", { errors: [102] }),
  // --- deny ---
  ok("DENY SELECT ON t TO t8_u1", "deny: SELECT", { setup: [T, U1] }),
  ok("DENY SELECT ON t TO t8_u1 CASCADE", "deny: CASCADE", { setup: [T, U1] }),
  ok("DENY SELECT ON t TO t8_u1 CASCADE AS t8_u2", "deny: CASCADE, then AS", {
    setup: [T, U1, U2, "GRANT SELECT ON t TO t8_u2 WITH GRANT OPTION"],
  }),
  ok("DENY ALL TO t8_u1", "deny: ALL", { setup: [U1] }),
  ok("DENY SELECT TO t8_u1 CASCADE", "deny: a database permission with CASCADE", { setup: [U1] }),
  no("DENY SELECT ON t TO t8_u1 WITH GRANT OPTION", "deny: no WITH GRANT OPTION", { errors: [102] }),
  no("DENY GRANT OPTION FOR SELECT ON t TO t8_u1", "deny: no GRANT OPTION FOR", { errors: [156, 102] }),
  no("DENY SELECT ON t FROM t8_u1", "deny: TO, not FROM", { errors: [102] }),
  // --- revoke ---
  ok("REVOKE SELECT ON t FROM t8_u1", "revoke: FROM", { setup: [T, U1, "GRANT SELECT ON t TO t8_u1"] }),
  ok("REVOKE SELECT ON t TO t8_u1", "revoke: TO", { setup: [T, U1, "GRANT SELECT ON t TO t8_u1"] }),
  ok("REVOKE GRANT OPTION FOR SELECT ON t FROM t8_u1 CASCADE", "revoke: GRANT OPTION FOR and CASCADE", {
    setup: [T, U1, "GRANT SELECT ON t TO t8_u1 WITH GRANT OPTION"],
  }),
  ok("REVOKE GRANT OPTION FOR SELECT ON t TO t8_u1", "revoke: GRANT OPTION FOR with TO", {
    setup: [T, U1, "GRANT SELECT ON t TO t8_u1 WITH GRANT OPTION"],
    snapshot: "4611: revoking a grant option that was used needs CASCADE",
  }),
  ok("REVOKE SELECT ON t FROM t8_u1, t8_u2 CASCADE AS t8_u3", "revoke: a list, CASCADE and AS", {
    setup: [T, U1, U2, U3, "GRANT SELECT ON t TO t8_u3 WITH GRANT OPTION", "GRANT SELECT ON t TO t8_u1 AS t8_u3"],
  }),
  ok("REVOKE SELECT FROM t8_u1", "revoke: a database permission", { setup: [U1, "GRANT SELECT TO t8_u1"] }),
  ok("REVOKE ALL FROM t8_u1", "revoke: ALL", { setup: [U1] }),
  no("REVOKE SELECT ON t FROM t8_u1 WITH GRANT OPTION", "revoke: no WITH GRANT OPTION", { errors: [102] }),
  no("REVOKE GRANT OPTION SELECT ON t FROM t8_u1", "revoke: GRANT OPTION FOR in full", { errors: [156] }),
  // --- grant ---
  ok("GRANT SELECT, INSERT, UPDATE (a), REFERENCES ON t TO t8_u1", "grant: columns on one permission of a list", {
    setup: [T, U1],
  }),
  ok("GRANT SELECT (a), INSERT ON t TO t8_u1", "grant: columns, then a permission without", { setup: [T, U1] }),
  refused(
    "GRANT INSERT, SELECT ON t (a) TO t8_u1",
    "grant: columns after the object need every permission to take them (1020)",
    [1020],
  ),
  refused("GRANT UPDATE (a) TO t8_u1", "grant: no columns without ON (1020)", [1020]),
  // --- create type ---
  ok(
    "CREATE TYPE t8_t AS TABLE (a int PRIMARY KEY NONCLUSTERED, b int INDEX ix_b) WITH (MEMORY_OPTIMIZED = ON)",
    "create type: a memory-optimized table type",
    { fresh: "memory-optimized" },
  ),
  ok(
    "CREATE TYPE t8_t AS TABLE (a int, PRIMARY KEY NONCLUSTERED HASH (a) WITH (BUCKET_COUNT = 8)) WITH (MEMORY_OPTIMIZED = ON)",
    "create type: a memory-optimized hash key",
    { fresh: "memory-optimized" },
  ),
  // --- create database ---
  ok(
    "CREATE DATABASE t8_d2 COLLATE Latin1_General_100_CI_AS_SC",
    "create database: a supplementary-character collation",
  ),
  // --- create role ---
  ok("CREATE ROLE [t8_r2]", "create role: a bracketed scratch name"),
  // --- create synonym ---
  ok("CREATE SYNONYM t8_s1.sy FOR dbo.t", "create synonym: in a scratch schema", { setup: [S1] }),
  // --- alter login ---
  no("ALTER LOGIN t8_l1 WITH PASSWORD = 0x0200 OLD_PASSWORD = 'pw'", "alter login: OLD_PASSWORD after a hash", {
    errors: [102],
  }),
  no("ALTER LOGIN t8_l1 WITH PASSWORD = 0x0200 HASHED OLD_PASSWORD = 'pw'", "alter login: OLD_PASSWORD after HASHED", {
    errors: [102],
  }),
  // --- alter user ---
  no("ALTER USER t8_u1 WITH PASSWORD = 'pw' MUST_CHANGE", "alter user: no MUST_CHANGE", { errors: [102] }),
  no("ALTER USER t8_u1 WITH PASSWORD = 'pw' UNLOCK", "alter user: no UNLOCK", { errors: [102] }),
  no("ALTER USER t8_u1 WITH PASSWORD = 0x0200 HASHED", "alter user: no HASHED", { errors: [102] }),
  ok("ALTER USER t8_u1 WITH PASSWORD = 0x0200", "alter user: a hash", {
    parseOnly: "a hash would set a known password",
  }),
  ok("ALTER USER t8_u1 WITH PASSWORD = 0x0200 OLD_PASSWORD = 'pw'", "alter user: a hash, then OLD_PASSWORD", {
    parseOnly: "a hash would set a known password",
  }),
  // --- create user ---
  no("CREATE USER t8_u1 WITH PASSWORD = 0x0200", "create user: no hash", { errors: [102] }),
  no("CREATE USER t8_u1 WITH PASSWORD = 'pw' MUST_CHANGE", "create user: no MUST_CHANGE", { errors: [102] }),
  no("CREATE USER t8_u1 WITH PASSWORD = 'pw' OLD_PASSWORD = 'pw'", "create user: no OLD_PASSWORD", { errors: [102] }),
  // --- create type ---
  no("CREATE TYPE t8_t AS TABLE (a int PRIMARY KEY ON [PRIMARY])", "create type: no key ON", { errors: [156] }),
  no("CREATE TYPE t8_t AS TABLE (a int, PRIMARY KEY (a) ON [PRIMARY])", "create type: no table key ON", {
    errors: [156],
  }),
  no("CREATE TYPE t8_t AS TABLE (a int UNIQUE ON [PRIMARY])", "create type: no unique ON", { errors: [156] }),
  no("CREATE TYPE t8_t AS TABLE (a int INDEX ix ON [PRIMARY])", "create type: no column index ON", { errors: [156] }),
  ok("CREATE TYPE t8_t AS TABLE (a int, b AS a PERSISTED)", "create type: a persisted computed column", { setup: [] }),
  ok("CREATE TYPE t8_t AS TABLE (a int, INDEX ix (a) FILESTREAM_ON fg)", "create type: an index's FILESTREAM_ON", {
    snapshot: "1921: a table type's index takes no FILESTREAM_ON",
  }),
  // --- create schema ---
  no("IF 1 = 1 CREATE SCHEMA t8_s1", "create schema: inside IF", { errors: [156] }),
  no("BEGIN CREATE SCHEMA t8_s1 END", "create schema: inside BEGIN…END", { errors: [156] }),
  // --- grant ---
  ok("IF 1 = 1 GRANT SELECT TO t8_u1", "grant: inside IF", {
    parseOnly: "an IF, which the objects check's allowlist doesn't read",
  }),
];

/** Every object row: T6a's DROP rows, then T8's. */
export const OBJECT_ROWS: readonly StmtRow[] = [...DROP_ROWS, ...T8_ROWS];
