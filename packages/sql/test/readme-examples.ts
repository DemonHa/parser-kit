// One example statement for each parse-time bullet of the README's "Not yet
// supported" and "Accepted, but PostgreSQL rejects" lists, so that
// `libpg-query.differential.test.ts` pins both lists: it adds every example to
// its sources and expects each to be accepted by exactly one side, as listed.
// When a change fixes an item, delete its example here and move its README
// bullet; add an example for each new parse-time bullet. An item that a
// `PARSER_DIFFERENCES` entry already pins (a battery row, `$name`, `UESCAPE`,
// `IGNORE NULLS`, BETWEEN's `COLLATE`, `COPY binary`, `VIRTUAL`) has no example here
// unless it is a different form. The analysis-time items, the 63-byte
// truncation, the `E'…'` error choice and the script items are left out:
// PostgreSQL's raw parser can't tell them.

/** README "Not yet supported": PostgreSQL 17 accepts these, @parser-kit/sql rejects them. */
export const README_NOT_YET_SUPPORTED = [
  // A reserved word after the dot in an expression's dotted name, field selection or call.
  "SELECT a.from, (b).select FROM t",
  "SELECT pg_catalog.left('abc', 1)",
  // A reserved word after the dot in other qualified names.
  "CREATE TABLE s.select (a int)",
];

/** README "Accepted, but PostgreSQL rejects": @parser-kit/sql accepts these, PostgreSQL 17 rejects them. */
export const README_ACCEPTED_BUT_REJECTED = [
  // An ordered-set aggregate's VARIADIC types that differ.
  "DROP AGGREGATE a(VARIADIC int ORDER BY VARIADIC text)",
  // `none` as a role in OWNER TO, GRANT … TO and the other role reads.
  "ALTER TABLE t OWNER TO none",
  // Expression shapes PostgreSQL's grammar forbids.
  "SELECT a LIKE b LIKE c",
  "SELECT a IS DISTINCT FROM b IS NULL",
  "CREATE TABLE t (c bool DEFAULT (a, b) OVERLAPS (c, d))",
  "SELECT f(x)[1]",
  "SELECT ARRAY[1, 2][1]",
  "SELECT ARRAY(SELECT 1)[1]",
  // The `at` and `similar` guards look only at the next token.
  "SELECT a + b at FROM t",
  "SELECT substring(a = b SIMILAR 'x' ESCAPE '#')",
  // Aliases: AS_LABEL keywords as bare aliases; isnull as a table alias after AS.
  "SELECT 1 day",
  "SELECT * FROM t AS isnull",
  // Window frames PostgreSQL rejects.
  "SELECT sum(x) OVER (ROWS BETWEEN CURRENT ROW AND UNBOUNDED PRECEDING) FROM t",
  "SELECT sum(x) OVER (ROWS 1 FOLLOWING) FROM t",
  // Type modifiers PostgreSQL's grammar doesn't take, one per sub-bullet.
  "SELECT x::int(4)",
  "SELECT x::boolean(1)",
  "SELECT x::varchar(3, 4)",
  "SELECT x::float(4, 2)",
  "SELECT x::timestamp with time zone(3)",
  "SELECT x::varchar(3.0)",
  "SELECT x::numeric()",
  // An index element that isn't a column, a call or a parenthesised expression.
  "CREATE INDEX i ON t (d isnull)",
  "CREATE INDEX i ON t (a + b)",
  // UESCAPE with no string after it.
  "SELECT U&'x' uescape FROM t",
  // Names PostgreSQL restricts.
  "SET TIME ZONE zone",
  "SET outer = 1",
  "SHOW authorization",
  // Column-name keywords as routine or type names.
  "CALL json_array()",
  "CREATE FUNCTION json_value() RETURNS int LANGUAGE sql AS 'select 1'",
  "SELECT x::xmlelement",
];
