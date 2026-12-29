// fast-check generators of MySQL DDL text (M7a): ALTER TABLE with mixed items,
// a partition tail and the standalone commands, DROP, TRUNCATE, RENAME TABLE,
// CREATE and ALTER DATABASE, and CREATE and ALTER VIEW over the query
// generator. The text varies the spellings the printer keeps as written
// (COLUMN, KEY or INDEX in DROP and RENAME, TO, AS or `=` after RENAME, TABLE or TABLES, LOCAL or
// NO_WRITE_TO_BINLOG, DEFAULT before a database option), so R1 and the
// oracle's digest check reach them.
//
// `alterTable` is built over the table the execution check runs ALTER TABLE
// on (`alterFixture` in oracle-fixtures.ts: columns `a` and `c`, a key `k`, a
// check `c`, partitioned by RANGE for a partition command): most of what it
// generates runs there, so the check compares tables, not only error numbers
// (its floor holds at least half). Every statement parses on both servers: nothing is 8.4- or
// 8.0-only.

import fc from "fast-check";
import { query } from "./query-arbitraries";

const pick = <T>(...values: T[]) => fc.constantFrom(...values);

const column = pick("", "COLUMN ");
const place = pick("", " FIRST", " AFTER a");
const newType = pick("INT", "BIGINT NOT NULL DEFAULT 0", "VARCHAR(20) COMMENT 'x'", "DECIMAL(10, 2) NULL", "TEXT");

/** Items that each run on the fixture alone; `n` keeps the names of columns and keys they add apart. */
const alterItem = (n: number, highNot: boolean) =>
  fc.oneof(
    fc.tuple(column, newType, place).map(([c, type, p]) => `ADD ${c}b${n} ${type}${p}`),
    fc.tuple(column, newType).map(([c, type]) => `ADD ${c}(b${n} ${type}, KEY kb${n} (b${n}))`),
    pick(
      `ADD INDEX i${n} (a)`,
      `ADD KEY i${n} (a, c)`,
      `ADD UNIQUE i${n} (c)`,
      `ADD CONSTRAINT ck${n} CHECK (a > ${n})`,
    ),
    pick(
      "ALTER a SET DEFAULT 1",
      "ALTER COLUMN a SET DEFAULT (c + 1)",
      "ALTER c DROP DEFAULT",
      "ALTER a SET INVISIBLE",
    ),
    // HIGH_NOT_PRECEDENCE reads no NOT before ENFORCED.
    pick(
      "ALTER INDEX k INVISIBLE",
      highNot ? "ALTER CHECK c ENFORCED" : "ALTER CHECK c NOT ENFORCED",
      "ALTER CONSTRAINT c ENFORCED",
    ),
    pick("ENGINE = InnoDB", "COMMENT = 'x'", "ROW_FORMAT = DYNAMIC KEY_BLOCK_SIZE = 0", "AUTO_INCREMENT = 10"),
    pick("ALGORITHM = COPY", "ALGORITHM = DEFAULT", "LOCK = DEFAULT", "LOCK = SHARED", "FORCE"),
  );

/** One change to column `a` or `c`, or the key `k`, which must come once. */
const changeItem = pick(
  "MODIFY a BIGINT",
  "MODIFY COLUMN a INT NOT NULL FIRST",
  "CHANGE a a2 INT",
  "CHANGE COLUMN c c2 BIGINT AFTER a",
  "DROP c",
  "DROP COLUMN c",
  "DROP INDEX k",
  "DROP KEY k",
  "DROP CHECK c",
  "DROP CONSTRAINT c",
  "RENAME COLUMN a TO a2",
  "RENAME KEY k TO k2",
  "RENAME INDEX k TO k2",
  "CONVERT TO CHARACTER SET utf8mb4",
  "CONVERT TO CHARSET latin1 COLLATE latin1_bin",
);

/** ALTER TABLE statements over the table `alterFixture` (oracle-fixtures.ts) makes. */
export const alterTable = ({ highNot = false } = {}): fc.Arbitrary<string> =>
  fc
    .record({
      items: fc
        .integer({ min: 0, max: 3 })
        .chain((count) => fc.tuple(...Array.from({ length: count }, (_, i) => alterItem(i, highNot)))),
      change: fc.option(changeItem, { nil: undefined }),
      rename: fc.option(pick("RENAME TO t2", "RENAME AS t2", "RENAME = t2", "RENAME t2"), { nil: undefined }),
      tail: pick("", "", "", " PARTITION BY HASH (a) PARTITIONS 2", " PARTITION BY KEY () PARTITIONS 3"),
      standalone: fc.option(
        pick(
          "DISCARD TABLESPACE",
          "ALGORITHM = COPY, IMPORT TABLESPACE",
          "COALESCE PARTITION 1",
          "ADD PARTITION PARTITIONS 1",
          "ADD PARTITION (PARTITION p9 VALUES LESS THAN (100))",
          "REBUILD PARTITION ALL",
          "OPTIMIZE PARTITION LOCAL p0",
          "ANALYZE PARTITION NO_WRITE_TO_BINLOG p0, p1",
          "CHECK PARTITION ALL QUICK",
          "REPAIR PARTITION p0 EXTENDED",
          "TRUNCATE PARTITION ALL",
          "DROP PARTITION p1",
          "REORGANIZE PARTITION p1 INTO (PARTITION p1a VALUES LESS THAN (15), PARTITION p1b VALUES LESS THAN (20))",
        ),
        { freq: 4, nil: undefined },
      ),
    })
    .map(({ items, change, rename, tail, standalone }) => {
      if (standalone !== undefined) return `ALTER TABLE t ${standalone}`;
      const list = [...items, ...(change === undefined ? [] : [change]), ...(rename === undefined ? [] : [rename])];
      // A partition tail with a unique key on `c` only: MySQL needs every unique key to hold the partitioning column.
      const safeTail = list.some(
        (item) => item.startsWith("ADD UNIQUE") || item.startsWith("DROP c") || item.startsWith("DROP COLUMN c"),
      )
        ? ""
        : tail;
      return `ALTER TABLE t${list.length === 0 ? "" : ` ${list.join(", ")}`}${list.length === 0 && safeTail === "" ? "" : safeTail}`;
    });

const tableNames = pick("t", "u", "db.t", "`select`", "t, u", "t, db.u");

const drop = fc.oneof(
  fc
    .tuple(
      pick("", "TEMPORARY "),
      pick("TABLE", "TABLES"),
      pick("", "IF EXISTS "),
      tableNames,
      pick("", " RESTRICT", " CASCADE"),
    )
    .map(([temp, which, exists, names, b]) => `DROP ${temp}${which} ${exists}${names}${b}`),
  fc
    .tuple(pick("", "IF EXISTS "), pick("v", "v, w", "db.v"), pick("", " CASCADE"))
    .map(([exists, names, b]) => `DROP VIEW ${exists}${names}${b}`),
  fc
    .tuple(
      pick("k", "`PRIMARY`"),
      pick("t", "db.t"),
      pick("", " ALGORITHM = INPLACE", " LOCK = NONE ALGORITHM = DEFAULT"),
    )
    .map(([k, t, tail]) => `DROP INDEX ${k} ON ${t}${tail}`),
  pick(
    "DROP DATABASE d",
    "DROP SCHEMA IF EXISTS d",
    "DROP FUNCTION IF EXISTS db.f",
    "DROP PROCEDURE p",
    "DROP EVENT IF EXISTS e",
    "DROP TABLESPACE ts ENGINE = InnoDB",
    "DROP UNDO TABLESPACE ts",
    "DROP LOGFILE GROUP g ENGINE = NDB WAIT",
    "DROP SERVER IF EXISTS s",
    "DROP SPATIAL REFERENCE SYSTEM IF EXISTS 4326",
    "DROP RESOURCE GROUP g FORCE",
  ),
);

const truncateRename = fc.oneof(
  fc.tuple(pick("", "TABLE "), pick("t", "db.t", "`tables`")).map(([table, name]) => `TRUNCATE ${table}${name}`),
  fc
    .tuple(
      pick("TABLE", "TABLES"),
      fc.array(pick("t TO t2", "u TO u2", "db.t TO db.t3", "t2 TO t"), { minLength: 1, maxLength: 3 }),
    )
    .map(([which, pairs]) => `RENAME ${which} ${pairs.join(", ")}`),
);

/** Database options, one of each kind, in one character set: a conflict is a check (1302, 1253) the digest refuses. */
const databaseOptions = fc
  .tuple(
    fc.option(pick("CHARACTER SET utf8mb4", "DEFAULT CHARSET = utf8mb4", "CHAR SET 'utf8mb4'"), { nil: undefined }),
    fc.option(pick("COLLATE utf8mb4_bin", "DEFAULT COLLATE = utf8mb4_0900_ai_ci"), { nil: undefined }),
    fc.option(pick("ENCRYPTION 'N'", "DEFAULT ENCRYPTION = 'N'"), { nil: undefined }),
  )
  .chain((options) => fc.shuffledSubarray(options.filter((o) => o !== undefined) as string[]));
const database = fc.oneof(
  fc
    .tuple(pick("DATABASE", "SCHEMA"), pick("", "IF NOT EXISTS "), databaseOptions)
    .map(([word, exists, options]) => `CREATE ${word} ${exists}d${options.map((o) => ` ${o}`).join("")}`),
  fc
    .tuple(
      pick("DATABASE", "SCHEMA"),
      databaseOptions,
      fc.option(pick("READ ONLY = 1", "READ ONLY DEFAULT", "READ ONLY 0"), { nil: undefined }),
    )
    .filter(([, options, readOnly]) => options.length > 0 || readOnly !== undefined)
    .map(
      ([word, options, readOnly]) =>
        `ALTER ${word} d ${[...options, ...(readOnly === undefined ? [] : [readOnly])].join(" ")}`,
    ),
  // With no name, the first option starts with a reserved word: a word the name rule takes is the name.
  pick(
    "ALTER DATABASE CHARACTER SET utf8mb4",
    "ALTER SCHEMA DEFAULT ENCRYPTION 'N' READ ONLY 0",
    "ALTER DATABASE COLLATE latin1_bin",
  ),
);

const view = fc
  .record({
    head: pick("CREATE", "CREATE OR REPLACE", "ALTER"),
    algorithm: pick("", "ALGORITHM = MERGE ", "ALGORITHM = TEMPTABLE ", "ALGORITHM = UNDEFINED "),
    definer: pick("", "DEFINER = CURRENT_USER ", "DEFINER = CURRENT_USER() "),
    security: pick("", "SQL SECURITY DEFINER ", "SQL SECURITY INVOKER "),
    columns: pick("", " (x)"),
    query: query(),
    check: pick("", "", " WITH CHECK OPTION", " WITH CASCADED CHECK OPTION", " WITH LOCAL CHECK OPTION"),
  })
  .map(
    ({ head, algorithm, definer, security, columns, query: q, check }) =>
      `${head} ${algorithm}${definer}${security}VIEW v${columns} AS ${q}${check}`,
  );

/** Any M7a statement. */
export const ddl = ({ highNot = false } = {}): fc.Arbitrary<string> =>
  fc.oneof(alterTable({ highNot }), drop, truncateRename, database, view);

/**
 * Bodies the servers accept (each a trigger row's body), by what they read: NEW only in INSERT and UPDATE
 * triggers, OLD only in UPDATE and DELETE ones, and NEW set only BEFORE (the servers refuse the rest while
 * parsing: 1363, 1362).
 */
const ANY_BODY = [
  "SET @a = 1",
  "BEGIN END",
  "BEGIN SET @a = 1; SET @b = 2; END",
  "BEGIN DECLARE x INT; SET x = 1; END",
  "lbl: BEGIN LEAVE lbl; END lbl",
  "WHILE @a < 3 DO SET @a = @a + 1; END WHILE",
  "REPEAT SET @a = @a + 1; UNTIL @a > 3 END REPEAT",
  "l: LOOP LEAVE l; END LOOP l",
  "BEGIN DECLARE CONTINUE HANDLER FOR SQLEXCEPTION BEGIN SET @e = 1; END; INSERT INTO u VALUES (1, 2, 3); END",
  "BEGIN\n  -- a comment\n  SET @b = /* inline */ 2;\nEND",
  "SET @c = CASE WHEN @a THEN @b END",
];
const NEW_READ = [
  "INSERT INTO u VALUES (NEW.a, 2, 3)",
  "UPDATE u SET b = NEW.a WHERE a = 1",
  "IF NEW.a > 0 THEN SET @x = 0; ELSEIF NEW.a < 0 THEN SET @x = 1; ELSE BEGIN END; END IF",
  "CASE NEW.a WHEN 1 THEN SET @x = 2; ELSE SET @x = CASE WHEN 1 THEN @y END; END CASE",
];
const NEW_SET = ["SET NEW.a = 1", "BEGIN SET NEW.b = NEW.a + 1; END"];
const OLD_READ = ["SET @a = OLD.a + 1", "INSERT INTO u VALUES (OLD.a, OLD.b, OLD.c)"];

/** CREATE TRIGGER (a header's every part, a body it may hold) and DROP TRIGGER (M7b). */
export const trigger: fc.Arbitrary<string> = fc.oneof(
  fc
    .record({
      definer: pick("", "", "", "DEFINER = CURRENT_USER ", "DEFINER = CURRENT_USER() ", "DEFINER = 'u'@'%' "),
      exists: pick("", "IF NOT EXISTS "),
      // A qualified trigger and its table name the same database: the nonexistent `db`.
      names: pick(["g", "t"], ["g", "t"], ["`g h`", "t"], ["db.g", "db.t"]),
      timing: pick("BEFORE", "AFTER"),
      event: pick("INSERT", "UPDATE", "DELETE"),
      order: pick("", "", " FOLLOWS o", " PRECEDES 'o'"),
      choice: fc.nat(),
    })
    .map((p) => {
      const bodies = [
        ...ANY_BODY,
        ...(p.event !== "DELETE" ? NEW_READ : []),
        ...(p.event !== "DELETE" && p.timing === "BEFORE" ? NEW_SET : []),
        ...(p.event !== "INSERT" ? OLD_READ : []),
      ];
      const body = bodies[p.choice % bodies.length]!;
      return `CREATE ${p.definer}TRIGGER ${p.exists}${p.names[0]} ${p.timing} ${p.event} ON ${p.names[1]} FOR EACH ROW${p.order} ${body}`;
    }),
  fc.tuple(pick("", "IF EXISTS "), pick("g", "db.g")).map(([e, n]) => `DROP TRIGGER ${e}${n}`),
);
