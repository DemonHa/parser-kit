// MySQL's ALTER and other DDL (src/mysql/ddl.ts): trees, spans and messages.
// Acceptance itself is held to the servers by the oracle corpus (ddl-rows.ts);
// tests marked `// oracle: <note>` point at the corpus row with that note.

import { stripSpans } from "@parser-kit/core";
import { describe, expect, it } from "vitest";
import { createMysqlGrammar } from "../../src/mysql/grammar";

const parse = (text: string, modes: string[] = []) => createMysqlGrammar(modes).statement.parse(text);
const tree = (text: string, modes: string[] = []) => stripSpans(parse(text, modes));
const fails = (text: string, message: RegExp | string, modes: string[] = []) =>
  expect(() => parse(text, modes)).toThrow(message);

const int = { kind: "dataType", name: "int" };
const col = (name: string, more: object = {}) => ({ kind: "column", name, dataType: int, attributes: [], ...more });

describe("ALTER TABLE", () => {
  it("reads ADD, CHANGE and MODIFY with COLUMN and a place, kept as written", () => {
    expect(
      tree("ALTER TABLE db.t ADD COLUMN b INT FIRST, ADD c INT AFTER a, CHANGE a a2 INT, MODIFY COLUMN c INT"),
    ).toEqual({
      kind: "alterTable",
      name: ["db", "t"],
      items: [
        { kind: "addColumn", column: true, def: col("b"), place: { first: true } },
        { kind: "addColumn", def: col("c"), place: { after: "a" } },
        { kind: "changeColumn", old: "a", def: col("a2") },
        { kind: "modifyColumn", column: true, def: col("c") },
      ],
    });
  });

  it("reads ADD's element list and its keys and constraints", () => {
    expect(tree("ALTER TABLE t ADD (b INT, KEY (b)), ADD CONSTRAINT c CHECK (a > 0) NOT ENFORCED")).toMatchObject({
      items: [
        { kind: "addColumns", items: [col("b"), { kind: "index", parts: [{ column: "b" }] }] },
        { kind: "addKey", key: { kind: "check", constraint: "c", enforced: false } },
      ],
    });
    // oracle: alter table: ALTER TABLE t ADD a INT REFERENCES u (b) ON DELETE CASCADE AFTER c
    expect(tree("ALTER TABLE t ADD a INT REFERENCES u (b) ON DELETE CASCADE AFTER c")).toMatchObject({
      items: [{ kind: "addColumn", def: { references: { table: ["u"] } }, place: { after: "c" } }],
    });
  });

  it("refuses REFERENCES after CHANGE and MODIFY, whose definitions take none", () => {
    // oracle: alter table: ALTER TABLE t CHANGE a b INT REFERENCES u (b)
    fails(
      "ALTER TABLE t CHANGE a b INT REFERENCES u (b)",
      /Expected a column attribute or ",", FIRST, AFTER .* but found "references"/,
    );
    // oracle: alter table: ALTER TABLE t MODIFY a INT REFERENCES u (b)
    fails("ALTER TABLE t MODIFY a INT REFERENCES u (b)", /found "references"/);
  });

  it("reads every DROP item, and a column named like a keyword", () => {
    expect(
      tree(
        "ALTER TABLE t DROP a, DROP COLUMN b CASCADE, DROP FOREIGN KEY f, DROP PRIMARY KEY, DROP KEY k, DROP CHECK c",
      ),
    ).toEqual({
      kind: "alterTable",
      name: ["t"],
      items: [
        { kind: "dropColumn", name: "a" },
        { kind: "dropColumn", column: true, name: "b", behavior: "cascade" },
        { kind: "dropKey", what: "foreign key", name: "f" },
        { kind: "dropKey", what: "primary key" },
        { kind: "dropKey", what: "key", name: "k" },
        { kind: "dropKey", what: "check", name: "c" },
      ],
    });
    // oracle: alter table: ALTER TABLE t DROP first
    expect(tree("ALTER TABLE t DROP first")).toMatchObject({ items: [{ kind: "dropColumn", name: "first" }] });
    // oracle: alter table: ALTER TABLE t DROP index
    fails("ALTER TABLE t DROP index", /Expected an index name but found end of input/);
    // oracle: alter table: ALTER TABLE t DROP `index`
    expect(tree("ALTER TABLE t DROP `index`")).toMatchObject({ items: [{ kind: "dropColumn", name: "index" }] });
  });

  it("reads ALTER COLUMN, INDEX, CHECK and CONSTRAINT", () => {
    expect(
      tree(
        "ALTER TABLE t ALTER a SET DEFAULT -1, ALTER COLUMN b SET DEFAULT (a + 1), ALTER c DROP DEFAULT, ALTER d SET INVISIBLE, ALTER INDEX k VISIBLE, ALTER CONSTRAINT c NOT ENFORCED",
      ),
    ).toMatchObject({
      items: [
        { kind: "alterColumn", name: "a", action: { set: { kind: "unary", op: "-" } } },
        { kind: "alterColumn", column: true, name: "b", action: { set: { kind: "exprDefault" } } },
        { kind: "alterColumn", name: "c", action: { drop: true } },
        { kind: "alterColumn", name: "d", action: { visible: false } },
        { kind: "alterIndex", name: "k", visible: true },
        { kind: "alterCheck", what: "constraint", name: "c", enforced: false },
      ],
    });
  });

  it("takes a signed literal, NULL or a parenthesised expression as SET DEFAULT, and nothing else", () => {
    // oracle: alter table: ALTER TABLE t ALTER COLUMN a SET DEFAULT 'a' 'b'
    expect(tree("ALTER TABLE t ALTER COLUMN a SET DEFAULT 'a' 'b'")).toMatchObject({
      items: [{ kind: "alterColumn" }],
    });
    // oracle: check: alter table: ALTER TABLE t ALTER COLUMN a SET DEFAULT DATE '2020-01-01' (1067)
    expect(tree("ALTER TABLE t ALTER COLUMN a SET DEFAULT DATE '2020-01-01'")).toMatchObject({ kind: "alterTable" });
    // oracle: alter table: ALTER TABLE t ALTER COLUMN a SET DEFAULT a
    fails("ALTER TABLE t ALTER COLUMN a SET DEFAULT a", /Expected a default value/);
    // oracle: alter table: ALTER TABLE t ALTER COLUMN a SET DEFAULT CURRENT_TIMESTAMP
    fails(
      "ALTER TABLE t ALTER COLUMN a SET DEFAULT CURRENT_TIMESTAMP",
      /Expected a literal or a parenthesised expression/,
    );
    // oracle: alter table: ALTER TABLE t ALTER COLUMN a SET DEFAULT NOW()
    fails("ALTER TABLE t ALTER COLUMN a SET DEFAULT NOW()", /Expected a literal or a parenthesised expression/);
    // oracle: alter table: ALTER TABLE t ALTER COLUMN a SET DEFAULT 1 + 1
    fails("ALTER TABLE t ALTER COLUMN a SET DEFAULT 1 + 1", /Expected an ALTER TABLE action|end of the statement/);
  });

  it("reads RENAME's three forms, with TO, AS, = or nothing before a table", () => {
    expect(tree("ALTER TABLE t RENAME u, RENAME TO db.u, RENAME AS u, RENAME = u")).toMatchObject({
      items: [
        { kind: "rename", name: ["u"] },
        { kind: "rename", keyword: "to", name: ["db", "u"] },
        { kind: "rename", keyword: "as" },
        { kind: "rename", keyword: "=" },
      ],
    });
    expect(tree("ALTER TABLE t RENAME KEY k TO l, RENAME INDEX i TO j, RENAME COLUMN a TO b")).toMatchObject({
      items: [
        { kind: "renameKey", what: "key", from: "k", to: "l" },
        { kind: "renameKey", what: "index", from: "i", to: "j" },
        { kind: "renameColumn", from: "a", to: "b" },
      ],
    });
    // oracle: alter table: ALTER TABLE t RENAME first
    expect(tree("ALTER TABLE t RENAME first")).toMatchObject({ items: [{ kind: "rename", name: ["first"] }] });
    // oracle: alter table: ALTER TABLE t RENAME COLUMN a b
    fails("ALTER TABLE t RENAME COLUMN a b", /Expected TO but found "b"/);
  });

  it("reads CONVERT TO, FORCE, ENABLE and DISABLE KEYS, and ORDER BY", () => {
    expect(tree("ALTER TABLE t CONVERT TO CHARSET utf8mb4 COLLATE utf8mb4_bin, FORCE, DISABLE KEYS")).toEqual({
      kind: "alterTable",
      name: ["t"],
      items: [
        { kind: "convertCharset", charset: "utf8mb4", collate: "utf8mb4_bin" },
        { kind: "force" },
        { kind: "keys", enable: false },
      ],
    });
    expect(tree("ALTER TABLE t CONVERT TO CHAR SET DEFAULT")).toMatchObject({
      items: [{ kind: "convertCharset", charset: null }],
    });
    expect(tree("ALTER TABLE t ORDER BY a DESC, db.t.b")).toMatchObject({
      items: [{ kind: "orderBy", items: [{ name: ["a"], dir: "desc" }, { name: ["db", "t", "b"] }] }],
    });
  });

  it("ends the list at ORDER BY, which takes every comma after it", () => {
    // oracle: alter table: ALTER TABLE t ORDER BY a, ADD c INT
    fails("ALTER TABLE t ORDER BY a, ADD c INT", /Expected a column name but found "add"/);
    // oracle: alter table: ALTER TABLE t ORDER BY a + 1
    fails("ALTER TABLE t ORDER BY a + 1", /Expected the end of the statement but found "\+"/);
  });

  it("reads table options space-separated in one item, and commas between items", () => {
    expect(tree("ALTER TABLE t ENGINE = InnoDB ROW_FORMAT = DYNAMIC, ADD b INT, COMMENT 'x'")).toMatchObject({
      items: [
        { kind: "tableOptions", options: [{ name: "engine" }, { name: "row_format" }] },
        { kind: "addColumn" },
        { kind: "tableOptions", options: [{ name: "comment" }] },
      ],
    });
  });

  it("reads the modifiers as items, and needs their comma", () => {
    expect(tree("ALTER TABLE t ALGORITHM INPLACE, LOCK = `NONE`, WITHOUT VALIDATION, ADD b INT")).toMatchObject({
      items: [
        { kind: "algorithm", value: "inplace" },
        { kind: "lock", value: "NONE", quoted: true },
        { kind: "validation", with: false },
        { kind: "addColumn" },
      ],
    });
    // oracle: alter table: ALTER TABLE t ADD b INT ALGORITHM = INPLACE
    fails("ALTER TABLE t ADD b INT ALGORITHM = INPLACE", /Expected a column attribute or ",", FIRST, AFTER or the end/);
    // oracle: check: alter table: ALTER TABLE t ALGORITHM = bogus (1800)
    expect(tree("ALTER TABLE t ALGORITHM = bogus")).toMatchObject({ items: [{ kind: "algorithm", value: "bogus" }] });
  });

  it("reads the partitioning tail after the list, with no comma", () => {
    expect(tree("ALTER TABLE t ADD b INT PARTITION BY HASH (a) PARTITIONS 2")).toMatchObject({
      items: [{ kind: "addColumn" }],
      partition: { by: "hash", partitions: "2" },
    });
    expect(tree("ALTER TABLE t REMOVE PARTITIONING")).toEqual({
      kind: "alterTable",
      name: ["t"],
      items: [],
      partition: { kind: "removePartitioning" },
    });
    // oracle: alter table: ALTER TABLE t ADD b INT, PARTITION BY HASH (a)
    fails("ALTER TABLE t ADD b INT, PARTITION BY HASH (a)", /Expected an ALTER TABLE action but found "partition"/);
    // oracle: alter table: ALTER TABLE t
    expect(tree("ALTER TABLE t")).toEqual({ kind: "alterTable", name: ["t"], items: [] });
  });

  it("takes a standalone command alone or after modifiers, and nothing after it", () => {
    // oracle: alter table: ALTER TABLE t ALGORITHM = COPY, DISCARD TABLESPACE
    expect(tree("ALTER TABLE t ALGORITHM = COPY, DISCARD TABLESPACE")).toMatchObject({
      items: [{ kind: "algorithm" }, { kind: "tablespace", action: "discard" }],
    });
    // oracle: alter table: ALTER TABLE t ADD b INT, DISCARD TABLESPACE
    fails("ALTER TABLE t ADD b INT, DISCARD TABLESPACE", /DISCARD TABLESPACE can't follow other ALTER TABLE actions/);
    // oracle: alter table: ALTER TABLE t DISCARD TABLESPACE, ADD b INT
    fails("ALTER TABLE t DISCARD TABLESPACE, ADD b INT", /Expected the end of the statement but found ","/);
    // oracle: alter table: ALTER TABLE t ALGORITHM = COPY, DISCARD TABLESPACE PARTITION BY HASH (a)
    fails(
      "ALTER TABLE t ALGORITHM = COPY, DISCARD TABLESPACE PARTITION BY HASH (a)",
      /Expected the end of the statement/,
    );
  });

  it("reads the partition commands", () => {
    expect(tree("ALTER TABLE t ADD PARTITION LOCAL (PARTITION p1)")).toMatchObject({
      items: [{ kind: "addPartition", local: "local", definitions: [{ name: "p1" }] }],
    });
    expect(tree("ALTER TABLE t ADD PARTITION NO_WRITE_TO_BINLOG PARTITIONS 2")).toMatchObject({
      items: [{ kind: "addPartition", local: "no_write_to_binlog", count: "2" }],
    });
    expect(tree("ALTER TABLE t CHECK PARTITION ALL QUICK FOR UPGRADE")).toMatchObject({
      items: [{ kind: "partitionOp", op: "check", partitions: "all", options: ["quick", "for upgrade"] }],
    });
    expect(tree("ALTER TABLE t REPAIR PARTITION LOCAL p0, p1 USE_FRM")).toMatchObject({
      items: [{ kind: "partitionOp", op: "repair", local: "local", partitions: ["p0", "p1"], options: ["use_frm"] }],
    });
    expect(tree("ALTER TABLE t REORGANIZE PARTITION")).toMatchObject({ items: [{ kind: "reorganizePartition" }] });
    expect(tree("ALTER TABLE t EXCHANGE PARTITION p WITH TABLE db.u WITHOUT VALIDATION")).toMatchObject({
      items: [{ kind: "exchangePartition", name: "p", table: ["db", "u"], validation: false }],
    });
    expect(tree("ALTER TABLE t IMPORT PARTITION ALL TABLESPACE")).toMatchObject({
      items: [{ kind: "tablespace", action: "import", partitions: "all" }],
    });
    // oracle: alter table: ALTER TABLE t SECONDARY_LOAD PARTITION (p0)
    expect(tree("ALTER TABLE t SECONDARY_UNLOAD PARTITION (p0)")).toMatchObject({
      items: [{ kind: "secondaryLoad", unload: true, partitions: ["p0"] }],
    });
    // LOCAL and NO_WRITE_TO_BINLOG come before the names only.
    // oracle: alter table: ALTER TABLE t OPTIMIZE PARTITION p0 LOCAL
    fails("ALTER TABLE t OPTIMIZE PARTITION p0 LOCAL", /Expected the end of the statement but found "local"/);
    // oracle: alter table: ALTER TABLE t CHECK PARTITION LOCAL p0
    fails("ALTER TABLE t CHECK PARTITION LOCAL p0", /Expected the end of the statement but found "p0"/);
    // oracle: alter table: ALTER TABLE t COALESCE PARTITION 1.5
    fails("ALTER TABLE t COALESCE PARTITION 1.5", /Expected a whole number/);
  });

  it("checks partition definitions as the servers do with the type unknown: the first fixes it", () => {
    // oracle: check: alter table: ALTER TABLE t ADD PARTITION (PARTITION p1 VALUES LESS THAN (10), PARTITION p2 VALUES IN (1)) (1480)
    expect(
      tree("ALTER TABLE t ADD PARTITION (PARTITION p1 VALUES LESS THAN (10), PARTITION p2 VALUES IN (1))"),
    ).toMatchObject({
      kind: "alterTable",
    });
    // A later check (1480) stops the rest: RAND() then parses.
    // oracle: check: alter table: ALTER TABLE t ADD PARTITION (PARTITION p1 VALUES LESS THAN (10), PARTITION p2 VALUES IN (RAND())) (1480)
    expect(
      tree("ALTER TABLE t ADD PARTITION (PARTITION p1 VALUES LESS THAN (10), PARTITION p2 VALUES IN (RAND()))"),
    ).toMatchObject({
      kind: "alterTable",
    });
    // oracle: alter table: ALTER TABLE t ADD PARTITION (PARTITION p1 VALUES LESS THAN (1), PARTITION p2)
    fails(
      "ALTER TABLE t ADD PARTITION (PARTITION p1 VALUES LESS THAN (1), PARTITION p2)",
      /RANGE partitions need VALUES LESS THAN/,
    );
    // oracle: check: alter table: ALTER TABLE t ADD PARTITION (PARTITION p1, PARTITION p2 VALUES LESS THAN (2)) (1480)
    expect(tree("ALTER TABLE t ADD PARTITION (PARTITION p1, PARTITION p2 VALUES LESS THAN (2))")).toMatchObject({
      kind: "alterTable",
    });
    // Several LESS THAN values stop no check here (the columns are unknown): RAND() is still refused.
    // oracle: alter table: ALTER TABLE t ADD PARTITION (PARTITION p1 VALUES LESS THAN (10, 20), PARTITION p2 VALUES LESS THAN (RAND()))
    fails(
      "ALTER TABLE t ADD PARTITION (PARTITION p1 VALUES LESS THAN (10, 20), PARTITION p2 VALUES LESS THAN (RAND()))",
      /RAND\(\) is not permitted in partitioning/,
    );
    // The first VALUES IN item's width stands for the columns.
    // oracle: alter table: ALTER TABLE t ADD PARTITION (PARTITION p1 VALUES IN ((1, 2), (3, 4)))
    expect(tree("ALTER TABLE t ADD PARTITION (PARTITION p1 VALUES IN ((1, 2), (3, 4)))")).toMatchObject({
      kind: "alterTable",
    });
    // oracle: alter table: ALTER TABLE t ADD PARTITION (PARTITION p1 VALUES IN ((1), (2)))
    fails("ALTER TABLE t ADD PARTITION (PARTITION p1 VALUES IN ((1), (2)))", /Row expressions in VALUES IN/);
    // oracle: alter table: ALTER TABLE t ADD PARTITION (PARTITION p1 VALUES IN ((1, 2), (3)))
    fails(
      "ALTER TABLE t ADD PARTITION (PARTITION p1 VALUES IN ((1, 2), (3)))",
      /Fewer values than the partitioning columns/,
    );
    // oracle: alter table: ALTER TABLE t ADD PARTITION (PARTITION p1 VALUES IN (1), PARTITION p2 VALUES IN ((1, 2)))
    fails(
      "ALTER TABLE t ADD PARTITION (PARTITION p1 VALUES IN (1), PARTITION p2 VALUES IN ((1, 2)))",
      /Row expressions/,
    );
    // oracle: alter table: ALTER TABLE t ADD PARTITION (PARTITION p1 (SUBPARTITION s1), PARTITION p2)
    fails(
      "ALTER TABLE t ADD PARTITION (PARTITION p1 (SUBPARTITION s1), PARTITION p2)",
      /Wrong number of subpartitions/,
    );
    // oracle: alter table: ALTER TABLE t REORGANIZE PARTITION p0 INTO (PARTITION p1 VALUES LESS THAN (RAND()))
    fails("ALTER TABLE t REORGANIZE PARTITION p0 INTO (PARTITION p1 VALUES LESS THAN (RAND()))", /RAND\(\)/);
  });

  it("refuses a function word touching ( as the table's name", () => {
    // oracle: alter table: ALTER TABLE count(a) ADD b INT
    fails("ALTER TABLE count(a) ADD b INT", /Expected an ALTER TABLE action but found "\("/);
    // oracle: alter table: ALTER TABLE count ADD a INT
    expect(tree("ALTER TABLE count ADD a INT")).toMatchObject({ name: ["count"] });
  });

  it("reads 10,000 items without running out of stack", () => {
    const items = Array.from({ length: 10_000 }, (_, i) => `ADD c${i} INT`).join(", ");
    expect((parse(`ALTER TABLE t ${items}`) as { items: unknown[] }).items).toHaveLength(10_000);
  });
});

describe("DROP", () => {
  it("reads DROP TABLE and DROP VIEW lists, TEMPORARY, TABLES, IF EXISTS and the behaviour", () => {
    // oracle: drop table: DROP TEMPORARY TABLE IF EXISTS t, db.u CASCADE
    expect(tree("DROP TEMPORARY TABLE IF EXISTS t, db.u CASCADE")).toEqual({
      kind: "dropTable",
      temporary: true,
      ifExists: true,
      names: [["t"], ["db", "u"]],
      behavior: "cascade",
    });
    expect(tree("DROP TABLES t")).toEqual({ kind: "dropTable", tables: true, names: [["t"]] });
    expect(tree("DROP VIEW IF EXISTS v, db.w RESTRICT")).toEqual({
      kind: "dropView",
      ifExists: true,
      names: [["v"], ["db", "w"]],
      behavior: "restrict",
    });
  });

  it("reads DROP INDEX with at most one ALGORITHM and one LOCK, in either order", () => {
    expect(tree("DROP INDEX `PRIMARY` ON db.t LOCK DEFAULT ALGORITHM = INPLACE")).toEqual({
      kind: "dropIndex",
      name: "PRIMARY",
      table: ["db", "t"],
      tail: [
        { kind: "lock", value: "default" },
        { kind: "algorithm", value: "inplace" },
      ],
    });
    // oracle: drop index: DROP INDEX k ON t LOCK = NONE LOCK = NONE
    fails("DROP INDEX k ON t LOCK = NONE LOCK = NONE", /Expected the end of the statement but found "lock"/);
  });

  it("reads the other objects", () => {
    expect(tree("DROP SCHEMA IF EXISTS d")).toEqual({ kind: "dropDatabase", ifExists: true, name: "d" });
    expect(tree("DROP FUNCTION IF EXISTS db.f")).toEqual({
      kind: "dropRoutine",
      object: "function",
      ifExists: true,
      name: ["db", "f"],
    });
    expect(tree("DROP EVENT e")).toEqual({ kind: "dropRoutine", object: "event", name: ["e"] });
    expect(tree("DROP TABLESPACE ts STORAGE ENGINE = 'InnoDB', WAIT")).toEqual({
      kind: "dropTablespace",
      name: "ts",
      options: [{ kind: "engine", storage: true, value: "InnoDB", string: true }, { kind: "wait" }],
    });
    expect(tree("DROP UNDO TABLESPACE ts ENGINE InnoDB")).toEqual({
      kind: "dropTablespace",
      undo: true,
      name: "ts",
      options: [{ kind: "engine", value: "InnoDB" }],
    });
    expect(tree("DROP LOGFILE GROUP g NO_WAIT")).toEqual({
      kind: "dropLogfileGroup",
      name: "g",
      options: [{ kind: "no_wait" }],
    });
    expect(tree("DROP SERVER IF EXISTS 's'")).toEqual({ kind: "dropServer", ifExists: true, name: "s", string: true });
    // oracle: drop spatial reference system: DROP SPATIAL REFERENCE SYSTEM 0x10
    expect(tree("DROP SPATIAL REFERENCE SYSTEM 0x10")).toEqual({ kind: "dropSpatialReferenceSystem", id: "0x10" });
    expect(tree("DROP RESOURCE GROUP g FORCE")).toEqual({ kind: "dropResourceGroup", name: "g", force: true });
    // oracle: drop tablespace: DROP UNDO TABLESPACE ts WAIT
    fails("DROP UNDO TABLESPACE ts WAIT", /Expected the end of the statement but found "wait"/);
    // UNDO's engine options take the optional comma, as the others do.
    // oracle: check: drop tablespace: DROP UNDO TABLESPACE ts ENGINE = InnoDB, ENGINE = InnoDB (1527)
    expect(tree("DROP UNDO TABLESPACE ts ENGINE = InnoDB, ENGINE = InnoDB")).toMatchObject({
      options: [{ kind: "engine" }, { kind: "engine" }],
    });
    // oracle: drop tablespace: DROP UNDO TABLESPACE ts ENGINE = InnoDB,
    fails("DROP UNDO TABLESPACE ts ENGINE = InnoDB,", /Expected ENGINE but found end of input/);
  });

  it("leaves DROP PREPARE to the session statements", () => {
    expect(tree("DROP PREPARE s")).toEqual({ kind: "deallocatePrepare", keyword: "drop", name: "s" });
  });

  it("names every object DROP takes in its message", () => {
    fails(
      "DROP OPERATOR x",
      'Expected TABLE, INDEX, VIEW, DATABASE, FUNCTION, PROCEDURE, EVENT, TRIGGER, TABLESPACE, UNDO TABLESPACE, LOGFILE GROUP, SERVER, SPATIAL REFERENCE SYSTEM, RESOURCE GROUP, USER, ROLE or PREPARE but found "operator"',
    );
  });

  it("reads DROP TRIGGER [IF EXISTS] [db.]name, one name", () => {
    expect(tree("DROP TRIGGER IF EXISTS db.g")).toEqual({
      kind: "dropRoutine",
      object: "trigger",
      ifExists: true,
      name: ["db", "g"],
    });
    // oracle: drop trigger: a list
    fails("DROP TRIGGER g, h", /Expected the end of the statement but found ","/);
    // oracle: drop trigger: DROP TRIGGER a.b.c
    fails("DROP TRIGGER a.b.c", /Expected the end of the statement but found "\."/);
    // oracle: drop trigger: a string name
    fails("DROP TRIGGER 'g'", /Expected a trigger name/);
    expect(tree("DROP USER u")).toMatchObject({ kind: "dropUser" });
    expect(tree("DROP ROLE r")).toMatchObject({ kind: "dropRole" });
  });

  it("reads 10,000 dropped tables without running out of stack", () => {
    const names = Array.from({ length: 10_000 }, (_, i) => `t${i}`).join(", ");
    expect((parse(`DROP TABLE ${names}`) as { names: unknown[] }).names).toHaveLength(10_000);
  });
});

describe("TRUNCATE and RENAME", () => {
  it("reads TRUNCATE [TABLE] and RENAME TABLE[S] pairs", () => {
    expect(tree("TRUNCATE TABLE db.t")).toEqual({ kind: "truncate", table: true, name: ["db", "t"] });
    // oracle: truncate: TRUNCATE tables
    expect(tree("TRUNCATE tables")).toEqual({ kind: "truncate", name: ["tables"] });
    expect(tree("RENAME TABLES t TO u, db.v TO db2.w")).toMatchObject({
      kind: "renameTable",
      tables: true,
      pairs: [
        { from: ["t"], to: ["u"] },
        { from: ["db", "v"], to: ["db2", "w"] },
      ],
    });
    // oracle: rename: RENAME TABLE t AS u
    fails("RENAME TABLE t AS u", /Expected TO but found "as"/);
    expect(tree("RENAME USER u TO v")).toMatchObject({ kind: "renameUser" });
    fails("RENAME VIEW v TO w", /Expected TABLE, TABLES or USER but found "view"/);
  });

  it("reads 10,000 renamed pairs without running out of stack", () => {
    const pairs = Array.from({ length: 10_000 }, (_, i) => `t${i} TO u${i}`).join(", ");
    expect((parse(`RENAME TABLE ${pairs}`) as { pairs: unknown[] }).pairs).toHaveLength(10_000);
  });
});

describe("CREATE and ALTER DATABASE", () => {
  it("reads the options, DEFAULT and = kept or folded as the digest does", () => {
    expect(
      tree("CREATE SCHEMA IF NOT EXISTS d DEFAULT CHARACTER SET = utf8mb4 COLLATE 'utf8mb4_bin' ENCRYPTION 'Y'"),
    ).toEqual({
      kind: "createDatabase",
      ifNotExists: true,
      name: "d",
      options: [
        { kind: "charset", default: true, value: "utf8mb4" },
        { kind: "collate", value: "utf8mb4_bin" },
        { kind: "encryption", value: "Y" },
      ],
    });
    expect(tree("ALTER DATABASE READ ONLY DEFAULT CHAR SET latin1")).toEqual({
      kind: "alterDatabase",
      options: [
        { kind: "readOnly", value: null },
        { kind: "charset", value: "latin1" },
      ],
    });
  });

  it("reads ALTER DATABASE's optional name as the general name rule does", () => {
    // oracle: keyword (alter database name): ALTER DATABASE charset CHARSET utf8mb4
    expect(tree("ALTER DATABASE charset CHARSET utf8mb4")).toMatchObject({ name: "charset" });
    // oracle: alter database: ALTER DATABASE read ONLY = 0
    expect(tree("ALTER DATABASE read ONLY = 0")).toEqual({
      kind: "alterDatabase",
      options: [{ kind: "readOnly", value: "0" }],
    });
    // oracle: alter database: ALTER DATABASE CHARSET utf8mb4
    fails("ALTER DATABASE CHARSET utf8mb4", /Expected a database option but found "utf8mb4"/);
    // oracle: alter database: ALTER DATABASE d READ ONLY = 2
    fails("ALTER DATABASE d READ ONLY = 2", /Expected 0, 1 or DEFAULT but found "2"/);
  });
});

describe("CREATE and ALTER VIEW", () => {
  it("reads the prefix, the columns, the query and CHECK OPTION", () => {
    expect(
      tree(
        "CREATE OR REPLACE ALGORITHM = MERGE DEFINER = 'u'@'%' SQL SECURITY INVOKER VIEW db.v (a, b) AS SELECT 1, 2 WITH LOCAL CHECK OPTION",
      ),
    ).toMatchObject({
      kind: "createView",
      orReplace: true,
      algorithm: "merge",
      definer: { kind: "user", name: "u", string: true, host: "%" },
      security: "invoker",
      name: ["db", "v"],
      columns: ["a", "b"],
      query: { kind: "query" },
      check: "local",
    });
    expect(tree("ALTER DEFINER = CURRENT_USER() VIEW v AS TABLE t WITH CHECK OPTION")).toMatchObject({
      kind: "alterView",
      definer: { kind: "currentUser", parens: true },
      check: true,
    });
  });

  it("takes INTO inside the query specification only, as the servers do", () => {
    // oracle: check: create view: CREATE VIEW v AS SELECT 1 INTO @a FROM t (1350)
    expect(tree("CREATE VIEW v AS SELECT 1 INTO @a FROM t")).toMatchObject({ kind: "createView" });
    // oracle: check: create view: CREATE VIEW v AS SELECT 1 INTO @a FOR UPDATE WITH CHECK OPTION (1350)
    expect(tree("CREATE VIEW v AS SELECT 1 INTO @a FOR UPDATE WITH CHECK OPTION")).toMatchObject({ check: true });
    // oracle: create view: CREATE VIEW v AS SELECT 1 FROM t INTO @a
    fails("CREATE VIEW v AS SELECT 1 FROM t INTO @a", /Expected the end of the statement but found "into"/);
    // oracle: create view: CREATE VIEW v AS SELECT 1 FOR UPDATE INTO @a WITH CHECK OPTION
    fails("CREATE VIEW v AS SELECT 1 FOR UPDATE INTO @a WITH CHECK OPTION", /found "into"/);
  });

  it("refuses a function word touching ( as the view's name", () => {
    // oracle: create view: CREATE VIEW count(a) AS SELECT 1
    fails("CREATE VIEW count(a) AS SELECT 1", /Expected a table name but found "count"/);
    // oracle: create view: CREATE VIEW count (a) AS SELECT 1
    expect(tree("CREATE VIEW count (a) AS SELECT 1")).toMatchObject({ name: ["count"], columns: ["a"] });
    // oracle: create view: CREATE VIEW count (a) AS SELECT 1 (IGNORE_SPACE)
    fails("CREATE VIEW count (a) AS SELECT 1", /Expected a table name but found "count"/, ["IGNORE_SPACE"]);
    // oracle: create view: CREATE VIEW `count`(a) AS SELECT 1
    expect(tree("CREATE VIEW `count`(a) AS SELECT 1")).toMatchObject({ name: ["count"] });
    // oracle: create view: CREATE VIEW db.count(a) AS SELECT 1
    expect(tree("CREATE VIEW db.count(a) AS SELECT 1")).toMatchObject({ name: ["db", "count"] });
  });

  it("refuses ALGORITHM without = or with DEFAULT, and DEFINER before OR REPLACE", () => {
    // oracle: create view: CREATE ALGORITHM MERGE VIEW v AS SELECT 1
    fails("CREATE ALGORITHM MERGE VIEW v AS SELECT 1", /Expected "=" but found "merge"/);
    // oracle: create view: CREATE ALGORITHM = DEFAULT VIEW v AS SELECT 1
    fails("CREATE ALGORITHM = DEFAULT VIEW v AS SELECT 1", /Expected UNDEFINED, MERGE or TEMPTABLE/);
    // oracle: create view: CREATE DEFINER = u OR REPLACE VIEW v AS SELECT 1
    fails("CREATE DEFINER = u OR REPLACE VIEW v AS SELECT 1", /Expected VIEW or TRIGGER but found "or"/);
  });
});

describe("the statement dispatch", () => {
  it("sends CREATE's prefixes here and CREATE TABLE and INDEX to the tables rules", () => {
    expect(tree("CREATE TABLE t (a INT)")).toMatchObject({ kind: "createTable" });
    fails("CREATE OR REPLACE TABLE t (a INT)", /Expected VIEW but found "table"/);
    fails(
      "CREATE PROCEDURE p() SELECT 1",
      /Expected TABLE, INDEX, DATABASE, VIEW, TRIGGER, USER or ROLE but found "procedure"/,
    );
  });

  it("sends CREATE TRIGGER (after a DEFINER alone), USER and ROLE, and ALTER USER on", () => {
    expect(tree("CREATE TRIGGER tr BEFORE INSERT ON t FOR EACH ROW SET @a = 1")).toMatchObject({
      kind: "createTrigger",
    });
    expect(tree("CREATE USER u")).toMatchObject({ kind: "createUser" });
    expect(tree("CREATE ROLE r")).toMatchObject({ kind: "createRole" });
    expect(tree("CREATE DEFINER = u TRIGGER tr BEFORE INSERT ON t FOR EACH ROW SET @a = 1")).toMatchObject({
      kind: "createTrigger",
      definer: { kind: "user", name: "u" },
    });
    expect(tree("ALTER USER u ACCOUNT LOCK")).toMatchObject({ kind: "alterUser" });
    fails("ALTER DEFINER = u EVENT e ENABLE", /Expected VIEW but found "event"/);
    fails("ALTER EVENT e ENABLE", /Expected TABLE, DATABASE, VIEW or USER but found "event"/);
  });
});

describe("CREATE TRIGGER", () => {
  const head = "CREATE TRIGGER g BEFORE INSERT ON t FOR EACH ROW ";
  const body = (text: string, modes: string[] = []) =>
    (parse(head + text, modes) as { body: { text: string } }).body.text;

  it("reads the header and keeps the body as written, with the modes it was read under", () => {
    expect(
      tree(
        "CREATE DEFINER = 'u'@'%' TRIGGER IF NOT EXISTS db.g AFTER UPDATE ON db.t FOR EACH ROW FOLLOWS 'o' SET  NEW.a = 1",
        ["ANSI_QUOTES"],
      ),
    ).toEqual({
      kind: "createTrigger",
      definer: { kind: "user", name: "u", string: true, host: "%" },
      ifNotExists: true,
      name: ["db", "g"],
      timing: "after",
      event: "update",
      table: ["db", "t"],
      order: { kind: "follows", name: "o", string: true },
      body: { kind: "rawBody", text: "SET  NEW.a = 1", modes: "ANSI_QUOTES" },
    });
    expect(tree(`${head}PRECEDES \`o\` SET @a = 1`)).toMatchObject({ order: { kind: "precedes", name: "o" } });
    // The body's span covers its first token to its last.
    const trigger = parse(`${head}SET @a = 1;`) as { body: { span: { start: { col: number }; end: { col: number } } } };
    expect([trigger.body.span.start.col, trigger.body.span.end.col]).toEqual([head.length, head.length + 10]);
  });

  it("refuses what the servers refuse in the header", () => {
    // oracle: create trigger: CREATE OR REPLACE TRIGGER
    fails(
      "CREATE OR REPLACE TRIGGER g BEFORE INSERT ON t FOR EACH ROW SET @a = 1",
      /Expected VIEW but found "trigger"/,
    );
    // oracle: create trigger: ALGORITHM before TRIGGER
    fails("CREATE ALGORITHM = MERGE TRIGGER g BEFORE INSERT ON t FOR EACH ROW SET @a = 1", /Expected VIEW/);
    // oracle: create trigger: SQL SECURITY before TRIGGER
    fails(
      "CREATE DEFINER = u SQL SECURITY INVOKER TRIGGER g BEFORE INSERT ON t FOR EACH ROW SET @a = 1",
      /Expected VIEW/,
    );
    // oracle: create trigger: three-part name
    fails("CREATE TRIGGER a.b.g BEFORE INSERT ON t FOR EACH ROW SET @a = 1", /Expected BEFORE or AFTER/);
    // oracle: create trigger: BEFORE TRUNCATE
    fails("CREATE TRIGGER g BEFORE TRUNCATE ON t FOR EACH ROW SET @a = 1", /Expected INSERT, UPDATE or DELETE/);
    // oracle: create trigger: FOR EACH STATEMENT
    fails("CREATE TRIGGER g BEFORE INSERT ON t FOR EACH STATEMENT SET @a = 1", /Expected ROW/);
    // oracle: create trigger: FOLLOWS a two-part name
    fails(`${head}FOLLOWS db.o SET @a = 1`, /Expected a trigger body but found "\."/);
    // oracle: create trigger: FOLLOWS a reserved word
    fails(`${head}FOLLOWS select SET @a = 1`, /Expected a trigger name/);
    // oracle: create trigger: no body
    fails(head.trimEnd(), /Expected a trigger body/);
    fails(`${head}FOLLOWS x`, /Expected a trigger body/);
  });

  it("ends a one-statement body before `;`, and a compound one with its closer", () => {
    expect(body("SET NEW.a = 1;")).toBe("SET NEW.a = 1");
    expect(body("BEGIN SET @a = 1; SET @b = 2; END")).toBe("BEGIN SET @a = 1; SET @b = 2; END");
    expect(body("BEGIN END")).toBe("BEGIN END");
    // oracle: create trigger: IF … END IF
    expect(body("IF NEW.a > 0 THEN SET NEW.a = 0; END IF")).toBe("IF NEW.a > 0 THEN SET NEW.a = 0; END IF");
    // oracle: create trigger: WHILE … END WHILE
    expect(body("WHILE @a < 3 DO SET @a = @a + 1; END WHILE")).toBe("WHILE @a < 3 DO SET @a = @a + 1; END WHILE");
    // oracle: create trigger: REPEAT … UNTIL CASE … END END REPEAT
    expect(body("REPEAT SET @a = @a + 1; UNTIL CASE WHEN @a THEN 1 END END REPEAT")).toContain("END REPEAT");
    // oracle: create trigger: a labelled LOOP
    expect(body("l: LOOP LEAVE l; END LOOP l")).toBe("l: LOOP LEAVE l; END LOOP l");
    // oracle: create trigger: a labelled block
    expect(body("lbl: BEGIN LEAVE lbl; END lbl")).toBe("lbl: BEGIN LEAVE lbl; END lbl");
    // oracle: create trigger: a handler whose body is a block
    expect(
      body("BEGIN DECLARE CONTINUE HANDLER FOR SQLEXCEPTION BEGIN SET @e = 1; END; INSERT INTO u VALUES (1); END"),
    ).toMatch(/INSERT INTO u VALUES \(1\); END$/);
    // oracle: create trigger: a handler's condition list
    expect(body("BEGIN DECLARE EXIT HANDLER FOR SQLSTATE VALUE '23000', NOT FOUND, 1062 BEGIN END; END")).toMatch(
      /BEGIN END; END$/,
    );
    // A comment and a string holding END or `;` close nothing.
    expect(body("BEGIN SET @a = 'END;'; /* END; */ END")).toBe("BEGIN SET @a = 'END;'; /* END; */ END");
  });

  it("splits statements around a compound body", () => {
    const list = createMysqlGrammar().statements.parse(
      `${head}BEGIN IF NEW.x THEN SET @a = 1; END IF; END; SELECT 1; ${head}SET @c = 1; SELECT 2`,
    ) as { kind: string }[];
    expect(list.map((s) => s.kind)).toEqual(["createTrigger", "query", "createTrigger", "query"]);
  });

  it("opens nothing with BEGIN, IF, CASE or REPEAT used in an expression", () => {
    // oracle: create trigger: BEGIN and END as column names
    expect(body("BEGIN SELECT begin INTO @x FROM u; END")).toBe("BEGIN SELECT begin INTO @x FROM u; END");
    // oracle: create trigger: SET @a = BEGIN
    expect(body("SET @a = BEGIN")).toBe("SET @a = BEGIN");
    // oracle: create trigger: XA BEGIN in a block
    expect(body("BEGIN XA BEGIN 'x'; END")).toBe("BEGIN XA BEGIN 'x'; END");
    expect(body("BEGIN SET @a = IF(1, 2, 3); SET @b = REPEAT('a', 2); END")).toMatch(/END$/);
    // oracle: create trigger: a CASE expression inside a CASE statement
    expect(body("CASE NEW.a WHEN 1 THEN SET NEW.a = 2; ELSE SET NEW.a = CASE WHEN 1 THEN 2 END; END CASE")).toMatch(
      /END CASE$/,
    );
  });

  it("gives a CASE expression a frame of its own, whose THEN and ELSE start nothing", () => {
    // oracle: create trigger: BEGIN after a CASE expression's THEN
    expect(body("BEGIN IF c THEN SET @a = CASE WHEN 1 THEN begin END; END IF; END")).toMatch(/END IF; END$/);
    // oracle: create trigger: IF( inside a CASE expression's condition
    expect(body("IF CASE WHEN x THEN IF(b, 1, 0) END THEN SET @a = 1; END IF")).toMatch(/END IF$/);
  });

  it("starts a statement after WHILE's own DO only", () => {
    // oracle: create trigger: DO DO IF( in a WHILE
    expect(body("WHILE 0 DO DO IF(1, 2, 3); END WHILE")).toBe("WHILE 0 DO DO IF(1, 2, 3); END WHILE");
    // oracle: create trigger: DO DO CASE in a WHILE
    expect(body("WHILE 0 DO DO CASE WHEN 1 THEN 2 END; END WHILE")).toMatch(/END WHILE$/);
  });

  it("closes a CASE expression only after a token that can end an operand", () => {
    // oracle: create trigger: THEN end END
    expect(body("SET NEW.a = CASE WHEN 1 THEN end END")).toBe("SET NEW.a = CASE WHEN 1 THEN end END");
    // oracle: create trigger: end as every operand of a CASE expression
    expect(body("BEGIN SET NEW.a = CASE WHEN end THEN end ELSE end END; END")).toMatch(/END; END$/);
    // oracle: create trigger: AND end
    expect(body("SET NEW.a = CASE WHEN 1 AND end THEN 1 END")).toMatch(/1 END$/);
    // oracle: create trigger: a subquery's WHERE end
    expect(body("SET NEW.a = CASE WHEN (SELECT end FROM u WHERE end = 1) THEN 1 END")).toMatch(/1 END$/);
    // oracle: create trigger: INTERVAL 1 DAY END
    expect(body("SET NEW.a = CASE WHEN 1 THEN NOW() + INTERVAL 1 DAY END")).toMatch(/DAY END$/);
    // oracle: create trigger: NULL and CURRENT_TIMESTAMP before END
    expect(body("SET NEW.a = CASE WHEN a IS UNKNOWN THEN NULL ELSE CURRENT_TIMESTAMP END")).toMatch(/TIMESTAMP END$/);
    // oracle: create trigger: a user variable before END
    expect(body("SET NEW.a = CASE WHEN NEW.b > 0 THEN @x ELSE @y END")).toMatch(/@y END$/);
    // oracle: create trigger: a system variable before END
    expect(body("BEGIN SET NEW.a = CASE WHEN 1 THEN @@sql_mode END; END")).toMatch(/END; END$/);
    // QUALIFY is reserved in 8.4 only: a column in 8.0, so it ends an operand.
    expect(body("BEGIN SET NEW.a = CASE WHEN 1 THEN qualify END; END")).toMatch(/END; END$/);
  });

  it("closes a CASE expression after a reserved interval unit and an ODBC escape's `}`", () => {
    const then = "SET @a = CASE WHEN 1 THEN";
    for (const end of [
      "NOW() + INTERVAL '1 1' DAY_HOUR",
      "NOW() + INTERVAL '1-1' YEAR_MONTH",
      "NOW() + INTERVAL '1 1' DAY_MICROSECOND",
      "NOW() + INTERVAL '1:1' MINUTE_SECOND",
      "NOW() + INTERVAL '1.1' SECOND_MICROSECOND",
      "{d '2020-01-01'}",
      "{ts '2020-01-01 00:00:00'}",
    ]) {
      // Each is a row, noted `create trigger: END after <end>`.
      expect(body(`${then} ${end} END`)).toBe(`${then} ${end} END`);
    }
    // oracle: create trigger: END after 'a' COLLATE binary
    fails(`${head}${then} 'a' COLLATE binary END`, /Expected END/);
  });

  it("reads a word right after `.` as a name", () => {
    // oracle: create trigger: NEW.end inside a CASE expression
    expect(body("SET NEW.a = CASE WHEN NEW.end IS NULL THEN 0 ELSE DATEDIFF(NEW.end, NEW.start) END")).toMatch(
      /NEW.start\) END$/,
    );
    // oracle: create trigger: NEW.case
    expect(body("SET NEW.case = 1")).toBe("SET NEW.case = 1");
  });

  it("refuses the structure the servers refuse", () => {
    // oracle: create trigger: BEGIN … END without `;`
    fails(`${head}BEGIN SET @a = 1 END`, /Expected END but found end of input/);
    // oracle: create trigger: END extra
    fails(`${head}BEGIN SET @a = 1; END extra`, /Expected the end of the statement but found "extra"/);
    // oracle: create trigger: a second statement after the body
    fails(`${head}BEGIN SET @a = 1; END; SELECT 1`, /Expected the end of the statement but found "select"/);
    fails(`${head}SET NEW.a = 1; SELECT 1`, /Expected the end of the statement but found "select"/);
    // oracle: create trigger: begin as a label
    fails(`${head}begin: BEGIN END`, /Expected END/);
    // oracle: create trigger: a label before IF
    fails(`${head}l: IF 1 THEN SET @a = 1; END IF`, /Expected BEGIN, LOOP, WHILE or REPEAT but found "if"/);
    // oracle: create trigger: a label before CASE in a block
    fails(`${head}BEGIN l: CASE WHEN 1 THEN SET @a = 1; END CASE; END`, /Expected BEGIN, LOOP, WHILE or REPEAT/);
    // oracle: create trigger: an end label after an unlabelled nested block
    fails(`${head}BEGIN BEGIN END x; END`, /Expected ";" but found "x"/);
    // oracle: create trigger: a token after a nested END IF
    fails(`${head}BEGIN IF 1 THEN SET @a = 1; END IF x; END`, /Expected ";" but found "x"/);
    fails(`${head}BEGIN IF 1 THEN SET @a = 1; END WHILE; END`, /Expected END IF/);
  });

  it("keeps a body inside a versioned comment, and drops the markers of one it crosses", () => {
    // oracle: create trigger: a body inside a versioned comment
    expect(body("/*!50000 SET @a = 1 */")).toBe("SET @a = 1");
    // oracle: create trigger: a body that leaves a versioned comment
    expect(body("/*!50000 BEGIN */ SET @a = 1; END")).toBe("BEGIN SET @a = 1; END");
    // oracle: create trigger: a body that crosses a versioned comment's end
    expect(body("/*!50000 BEGIN SET @a = 1; */ END")).toBe("BEGIN SET @a = 1; END");
    // oracle: create trigger: a nested marker inside a body's versioned comment
    expect(body("/*!50000 SET @a = /*! 1 */")).toBe("SET @a = 1");
    // oracle: create trigger: a nested versioned marker inside a body's versioned comment
    expect(body("/*!50000 SET @a = /*!50000 1 */")).toBe("SET @a = 1");
    // oracle: create trigger: mysqldump's wrapped trigger
    expect(
      tree(
        "/*!50003 CREATE*/ /*!50017 DEFINER=`root`@`localhost`*/ /*!50003 TRIGGER g BEFORE INSERT ON t FOR EACH ROW BEGIN SET NEW.a = 1; END */",
      ),
    ).toMatchObject({ kind: "createTrigger", body: { text: "BEGIN SET NEW.a = 1; END" } });
  });

  it("reads the body under the statement's modes", () => {
    // oracle: create trigger: a backslash ending a string under NO_BACKSLASH_ESCAPES
    expect(body("SET @a = 'a\\'", ["NO_BACKSLASH_ESCAPES"])).toBe("SET @a = 'a\\'");
    // oracle: create trigger: a backslash escaping a quote
    fails(`${head}SET @a = 'a\\'`, /Unterminated string/);
  });

  it("scans 1,000 nested blocks in linear time", () => {
    const nested = `${"BEGIN ".repeat(1000)}SET @a = 1;${" END;".repeat(999)} END`;
    const started = performance.now();
    expect(body(nested).endsWith("END")).toBe(true);
    expect(performance.now() - started).toBeLessThan(500);
  });
});
