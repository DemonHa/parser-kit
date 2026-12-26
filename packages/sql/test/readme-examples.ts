// One example statement for each parse-time bullet of the README's "Not yet
// supported" and "Accepted, but PostgreSQL rejects" lists, so that
// `libpg-query.differential.test.ts` pins both lists: it adds every example to
// its sources and expects each to be accepted by exactly one side, as listed.
// When a change fixes an item, delete its example here and move its README
// bullet; add an example for each new parse-time bullet. An item that a
// `PARSER_DIFFERENCES` entry already pins (a battery row, `$name`, `UESCAPE`,
// `IGNORE NULLS`, BETWEEN's `COLLATE`, reloptions, COPY / utility options, the
// empty aggregate signature, `COPY binary`, `VIRTUAL`) has no example here
// unless it is a different form. The analysis-time items, the 63-byte
// truncation, the `E'…'` error choice and the script items are left out:
// PostgreSQL's raw parser can't tell them.

/** README "Not yet supported": PostgreSQL 17 accepts these, @parser-kit/sql rejects them. */
export const README_NOT_YET_SUPPORTED = [
  // Statements: CREATE / DROP RULE, CREATE / DROP TRANSFORM, ALTER SYSTEM (other forms are battery rows).
  "CREATE OR REPLACE RULE r AS ON INSERT TO t WHERE new.a > 0 DO ALSO (INSERT INTO log VALUES (new.a); NOTIFY t)",
  "DROP RULE IF EXISTS r ON t CASCADE",
  "DROP TRANSFORM IF EXISTS FOR hstore LANGUAGE plpython3u",
  "ALTER SYSTEM RESET ALL",
  // ALTER GROUP … ADD | DROP USER.
  "ALTER GROUP g ADD USER u1, u2",
  "ALTER GROUP g DROP USER u1",
  // ALTER TYPE … ALTER | RENAME ATTRIBUTE, ALTER TYPE … SET (…) (ADD / DROP ATTRIBUTE is a battery row).
  'ALTER TYPE t ALTER ATTRIBUTE c TYPE int COLLATE "C"',
  "ALTER TYPE t RENAME ATTRIBUTE a TO b CASCADE",
  "ALTER TYPE t SET (receive = r)",
  // An action list on ALTER SEQUENCE.
  "ALTER SEQUENCE s OWNER TO r, SET LOGGED",
  // ADD … PRIMARY KEY USING INDEX (the UNIQUE form is a battery row).
  "ALTER TABLE t ADD PRIMARY KEY USING INDEX i DEFERRABLE",
  // ALTER FUNCTION … RESET, ALTER PROCEDURE / ROUTINE attributes.
  "ALTER FUNCTION f() RESET ALL",
  "ALTER FUNCTION f() RESET work_mem",
  "ALTER PROCEDURE p() SECURITY DEFINER SET x = 1",
  "ALTER ROUTINE r() IMMUTABLE",
  // [NO] DEPENDS ON EXTENSION.
  "ALTER FUNCTION f() DEPENDS ON EXTENSION e",
  "ALTER INDEX i NO DEPENDS ON EXTENSION e",
  "ALTER TRIGGER tr ON t DEPENDS ON EXTENSION e",
  "ALTER MATERIALIZED VIEW m DEPENDS ON EXTENSION e",
  // OPTIONS (…) on ALTER INDEX / VIEW / SEQUENCE / MATERIALIZED VIEW.
  "ALTER INDEX i OPTIONS (a 'b')",
  "ALTER VIEW v OPTIONS (ADD a 'b')",
  // Long-tail ALTER actions.
  "ALTER EVENT TRIGGER et ENABLE ALWAYS",
  "ALTER STATISTICS s SET STATISTICS 100",
  "ALTER COLLATION c REFRESH VERSION",
  "ALTER OPERATOR + (int, int) SET (restrict = r)",
  "ALTER OPERATOR FAMILY f USING btree ADD OPERATOR 1 < (int, int)",
  "ALTER TEXT SEARCH CONFIGURATION c ADD MAPPING FOR word WITH simple",
  "ALTER TEXT SEARCH DICTIONARY d (stopwords = english)",
  // ALTER ROLE … USER role_list; SET TRANSACTION / SESSION CHARACTERISTICS in ALTER ROLE | DATABASE … SET.
  "ALTER ROLE r USER u",
  "ALTER ROLE r SET TRANSACTION ISOLATION LEVEL SERIALIZABLE",
  "ALTER DATABASE d SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY",
  // CREATE FUNCTION … SUPPORT fn and … TRANSFORM FOR TYPE t.
  "CREATE FUNCTION f() RETURNS int LANGUAGE sql SUPPORT s AS 'select 1'",
  "CREATE FUNCTION f() RETURNS int LANGUAGE plpgsql TRANSFORM FOR TYPE int AS 'x'",
  // Ordered-set aggregate signatures in CREATE AGGREGATE, COMMENT ON and ALTER EXTENSION.
  "CREATE AGGREGATE a (int ORDER BY int) (sfunc = f, stype = int)",
  "COMMENT ON AGGREGATE a (int ORDER BY int) IS 'x'",
  "ALTER EXTENSION e ADD AGGREGATE a (int ORDER BY int)",
  // COMMENT ON TYPE with a full type spelling.
  "COMMENT ON TYPE int[] IS 'x'",
  "COMMENT ON TYPE double precision IS 'x'",
  // A parenthesised set operation as JSON_ARRAY's query.
  "SELECT JSON_ARRAY((SELECT 1) UNION (SELECT 2))",
  // INSERT … VALUES (…) followed by a set operation or a query tail.
  "INSERT INTO t VALUES (1) UNION SELECT 2",
  "INSERT INTO t VALUES (1) LIMIT 1",
  // OPERATOR(…) in ORDER BY … USING and in an exclusion constraint's WITH.
  "SELECT 1 FROM t ORDER BY a USING OPERATOR(pg_catalog.<)",
  "CREATE TABLE t (c int, EXCLUDE USING gist (c WITH OPERATOR(pg_catalog.=)))",
  // Field selection straight after a parameter.
  "SELECT $1.f, $1.*",
  // An unquoted reserved word as a field step in an assignment target.
  "UPDATE t SET c.from = 1",
  // SET col = (DEFAULT).
  "UPDATE t SET c = (DEFAULT)",
  // Operator-class options in an ON CONFLICT element.
  "INSERT INTO t VALUES (1) ON CONFLICT ((a) ops (k = v)) DO NOTHING",
  // SET TIME ZONE INTERVAL(p) '…'.
  "SET TIME ZONE INTERVAL(2) '1 hour'",
  // A routine name @parser-kit/sql reserves after ON FUNCTION / COMMENT ON FUNCTION.
  "COMMENT ON FUNCTION left(text, int) IS 'x'",
  "GRANT EXECUTE ON FUNCTION left(text, int) TO r",
  // A reserved word after the dot in a qualified HANDLER / VALIDATOR name.
  "CREATE LANGUAGE l HANDLER s.select",
];

/** README "Accepted, but PostgreSQL rejects": @parser-kit/sql accepts these, PostgreSQL 17 rejects them. */
export const README_ACCEPTED_BUT_REJECTED = [
  // Expression shapes PostgreSQL's grammar forbids.
  "SELECT a LIKE b LIKE c",
  "SELECT a IS DISTINCT FROM b IS NULL",
  "CREATE TABLE t (c bool DEFAULT (a, b) OVERLAPS (c, d))",
  "SELECT f(x)[1]",
  "SELECT ARRAY[1, 2][1]",
  "SELECT ARRAY(SELECT 1)[1]",
  "SELECT f(a, *)",
  "SELECT count(* ORDER BY a)",
  "SELECT operator(x)",
  // The `at` and `similar` guards look only at the next token.
  "SELECT a + b at FROM t",
  "SELECT substring(a = b SIMILAR 'x' ESCAPE '#')",
  // Aliases: AS_LABEL keywords as bare aliases; isnull as a table alias after AS.
  "SELECT 1 day",
  "SELECT * FROM t AS isnull",
  // Window frames PostgreSQL rejects.
  "SELECT sum(x) OVER (ROWS BETWEEN CURRENT ROW AND UNBOUNDED PRECEDING) FROM t",
  "SELECT sum(x) OVER (ROWS 1 FOLLOWING) FROM t",
  // The empty USING () join list.
  "SELECT * FROM a JOIN b USING ()",
  // Impossible type modifiers.
  "SELECT x::int(4)",
  // A whole-valued float where PostgreSQL wants an integer constant.
  "CREATE TABLE p PARTITION OF t FOR VALUES WITH (MODULUS 4.0, REMAINDER 0)",
  "CREATE TABLE p PARTITION OF t FOR VALUES WITH (MODULUS 4., REMAINDER 0)",
  "SELECT '{1}'::int[5.]",
  // Names PostgreSQL restricts.
  "SET TIME ZONE zone",
  "SET outer = 1",
  "SHOW authorization",
  // Column-name keywords as routine or type names.
  "CALL json_array()",
  "CREATE FUNCTION json_value() RETURNS int LANGUAGE sql AS 'select 1'",
  "SELECT x::xmlelement",
  // CREATE INDEX IF NOT EXISTS with no index name.
  "CREATE INDEX IF NOT EXISTS ON t (a)",
  // CREATE OR REPLACE MATERIALIZED VIEW.
  "CREATE OR REPLACE MATERIALIZED VIEW m AS SELECT 1",
  // Publication and subscription WITH (…) lists take the general option shape.
  "CREATE PUBLICATION p FOR ALL TABLES WITH (ns.name = 1)",
  "CREATE SUBSCRIPTION s CONNECTION 'c' PUBLICATION p WITH (a = (1, 2))",
];
