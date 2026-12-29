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

  it("refuses what M7b adds (TRIGGER, USER, ROLE) with DROP's message, which names every object it takes", () => {
    const message =
      'Expected TABLE, INDEX, VIEW, DATABASE, FUNCTION, PROCEDURE, EVENT, TABLESPACE, UNDO TABLESPACE, LOGFILE GROUP, SERVER, SPATIAL REFERENCE SYSTEM, RESOURCE GROUP or PREPARE but found "trigger"';
    fails("DROP TRIGGER tr", message);
    fails("DROP USER u", /^Expected TABLE, .* or PREPARE but found "user"/);
    fails("DROP ROLE r", /^Expected TABLE, .* or PREPARE but found "role"/);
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
    fails("RENAME USER u TO v", /Expected TABLE or TABLES but found "user"/);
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
    fails("CREATE DEFINER = u OR REPLACE VIEW v AS SELECT 1", /Expected VIEW but found "or"/);
  });
});

describe("the statement dispatch", () => {
  it("sends CREATE's prefixes here and CREATE TABLE and INDEX to the tables rules", () => {
    expect(tree("CREATE TABLE t (a INT)")).toMatchObject({ kind: "createTable" });
    fails("CREATE OR REPLACE TABLE t (a INT)", /Expected VIEW but found "table"/);
    fails("CREATE PROCEDURE p() SELECT 1", /Expected TABLE, INDEX, DATABASE or VIEW but found "procedure"/);
  });

  it("refuses what M7b adds: CREATE TRIGGER, USER and ROLE, ALTER USER, and a DEFINER before TRIGGER", () => {
    fails(
      "CREATE TRIGGER tr BEFORE INSERT ON t FOR EACH ROW SET @a = 1",
      /Expected TABLE, INDEX, DATABASE or VIEW but found "trigger"/,
    );
    fails("CREATE USER u", /Expected TABLE, INDEX, DATABASE or VIEW but found "user"/);
    fails("CREATE ROLE r", /Expected TABLE, INDEX, DATABASE or VIEW but found "role"/);
    fails(
      "CREATE DEFINER = u TRIGGER tr BEFORE INSERT ON t FOR EACH ROW SET @a = 1",
      /Expected VIEW but found "trigger"/,
    );
    fails("ALTER USER u ACCOUNT LOCK", /Expected TABLE, DATABASE or VIEW but found "user"/);
    fails("ALTER DEFINER = u EVENT e ENABLE", /Expected VIEW but found "event"/);
  });
});
