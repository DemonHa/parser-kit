// fast-check generators of MySQL session-statement text: SET lists mixing user
// and system variables, NAMES and CHARACTER SET; SET TRANSACTION; SHOW with its
// filters; EXPLAIN over the query and DML generators. The text varies the
// spellings the printer keeps as written (`:=`, the scope words and `@@` forms,
// FROM or IN, INDEX, INDEXES or KEYS, DESC), so R1 and the oracle's digest check
// reach them.
//
// Every statement parses on both servers: a system variable is a real one (an
// unknown one is a check the digest refuses), and nothing is 8.4- or 8.0-only.

import fc from "fast-check";
import { dml } from "./dml-arbitraries";
import { query } from "./query-arbitraries";

const pick = <T>(...values: T[]) => fc.constantFrom(...values);

/** A value an expression gives. */
const value = pick("1", "'x'", "1 + 2", "CONCAT('a', 'b')", "(SELECT 1)", "@v", "NULL", "b = c");

/** A system variable, in each spelling SET keeps, and the values it may take. */
const systemTarget = pick(
  "sql_mode",
  "`sql_mode`",
  "GLOBAL max_connections",
  "SESSION autocommit",
  "LOCAL wait_timeout",
  "PERSIST max_connections",
  "PERSIST_ONLY max_connections",
  "@@sql_mode",
  "@@`sql_mode`",
  "@@global.max_connections",
  "@@session.autocommit",
  "@@local.foreign_key_checks",
  "@@persist.max_connections",
  "DEFAULT.key_buffer_size",
);
const systemValue = fc.oneof(value, pick("DEFAULT", "ON", "OFF", "ALL", "BINARY", "ROW", "SYSTEM", "TRUE"));

const setItem = fc.oneof(
  fc.tuple(pick("@a", "@`b c`", "@'d'"), pick("=", ":="), value).map(([target, op, v]) => `${target} ${op} ${v}`),
  fc.tuple(systemTarget, pick("=", ":="), systemValue).map(([target, op, v]) => `${target} ${op} ${v}`),
  pick(
    "NAMES utf8mb4",
    "NAMES 'latin1'",
    "NAMES utf8mb4 COLLATE utf8mb4_bin",
    "NAMES DEFAULT",
    "NAMES binary",
    "CHARACTER SET utf8mb4",
    "CHARSET latin1",
    "CHARACTER SET DEFAULT",
  ),
);

const set = fc.array(setItem, { minLength: 1, maxLength: 4 }).map((items) => `SET ${items.join(", ")}`);

const setTransaction = fc
  .record({
    scope: pick("", "GLOBAL ", "SESSION ", "LOCAL "),
    level: pick(
      "",
      "ISOLATION LEVEL READ COMMITTED",
      "ISOLATION LEVEL SERIALIZABLE",
      "ISOLATION LEVEL REPEATABLE READ",
    ),
    access: pick("", "READ ONLY", "READ WRITE"),
    accessFirst: fc.boolean(),
  })
  .filter(({ level, access }) => level !== "" || access !== "")
  .map(({ scope, level, access, accessFirst }) => {
    const list = [level, access].filter((c) => c !== "");
    return `SET ${scope}TRANSACTION ${(accessFirst ? list.reverse() : list).join(", ")}`;
  });

const filter = pick("", " LIKE 'a%'", " LIKE ''", " WHERE 1", " WHERE `Name` IN (SELECT 'x')");
const from = pick("", " FROM oracle", " IN `oracle`");
const show = fc.oneof(
  fc
    .tuple(
      pick("TABLES", "FULL TABLES", "EXTENDED FULL TABLES", "TABLE STATUS", "OPEN TABLES", "TRIGGERS", "EVENTS"),
      from,
      filter,
    )
    .map(([what, db, f]) => `SHOW ${what}${db}${f}`),
  fc
    .tuple(pick("COLUMNS", "FULL FIELDS", "EXTENDED COLUMNS"), pick("FROM t", "IN oracle.t"), from, filter)
    .map(([what, t, db, f]) => `SHOW ${what} ${t}${db}${f}`),
  fc
    .tuple(pick("INDEX", "INDEXES", "EXTENDED KEYS"), pick("FROM t", "IN t"), from, pick("", " WHERE 1"))
    .map(([what, t, db, f]) => `SHOW ${what} ${t}${db}${f}`),
  fc
    .tuple(pick("", "GLOBAL ", "SESSION "), pick("VARIABLES", "STATUS"), filter)
    .map(([s, w, f]) => `SHOW ${s}${w}${f}`),
  fc
    .tuple(pick("DATABASES", "CHARACTER SET", "COLLATION", "PROCEDURE STATUS"), filter)
    .map(([w, f]) => `SHOW ${w}${f}`),
  pick(
    "SHOW WARNINGS LIMIT 1, 2",
    "SHOW ERRORS LIMIT 3 OFFSET 1",
    "SHOW COUNT(*) WARNINGS",
    "SHOW PROFILE CPU, BLOCK IO FOR QUERY 1 LIMIT 2",
    "SHOW CREATE TABLE oracle.t",
    "SHOW GRANTS FOR 'u'@'%' USING r",
    "SHOW ENGINE innodb STATUS",
    "SHOW BINLOG EVENTS IN 'b' FROM 4 LIMIT 1",
  ),
);

const explain = fc
  .record({
    head: pick("EXPLAIN", "DESCRIBE", "DESC", "EXPLAIN ANALYZE", "EXPLAIN FORMAT = JSON", "EXPLAIN FORMAT = 'tree'"),
    target: fc.oneof(query(), dml()),
  })
  .map(({ head, target }) => `${head} ${target}`);

const other = pick(
  "USE oracle",
  "LOCK TABLES t READ LOCAL, u AS x WRITE",
  "UNLOCK TABLES",
  "START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY",
  "BEGIN WORK",
  "COMMIT AND NO CHAIN NO RELEASE",
  "ROLLBACK WORK TO SAVEPOINT s",
  "XA START 'x', 'b', 1 JOIN",
  "PREPARE s FROM 'SELECT ?'",
  "EXECUTE s USING @a, @`b`",
  "DROP PREPARE s",
  "DESCRIBE t 'a%'",
);

/** One session statement, valid on both servers. */
export const session = (): fc.Arbitrary<string> => fc.oneof(set, setTransaction, show, explain, other);
