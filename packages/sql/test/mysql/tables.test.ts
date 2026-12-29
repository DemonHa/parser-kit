// The MySQL CREATE TABLE and CREATE INDEX grammar (src/mysql/tables.ts), one
// describe per construct. Acceptance itself is held to the servers by the
// oracle corpus (table-rows.ts); these tests pin the trees and the messages.
// Tests marked `// oracle: <note>` point at the corpus row with that note.

import { stripSpans } from "@parser-kit/core";
import { describe, expect, it } from "vitest";
import { createMysqlGrammar } from "../../src/mysql/grammar";
import type { Stmt } from "../../src/mysql/tables";

const parse = (text: string, modes: string[] = []): Stmt => createMysqlGrammar(modes).statement.parse(text);
const tree = (text: string, modes: string[] = []) => stripSpans(parse(text, modes));
const fails = (text: string, message: RegExp | string, modes: string[] = []) =>
  expect(() => parse(text, modes)).toThrow(message);
/** The one column of `CREATE TABLE t (<column>)`. */
const column = (text: string, modes: string[] = []) =>
  (tree(`CREATE TABLE t (${text})`, modes) as { items: unknown[] }).items[0];
/** The one element after `a INT` in `CREATE TABLE t (a INT, <key>)`. */
const key = (text: string) => (tree(`CREATE TABLE t (a INT, ${text})`) as { items: unknown[] }).items[1];
const options = (text: string) => (tree(`CREATE TABLE t (a INT) ${text}`) as { options: unknown[] }).options;
const partition = (text: string) => (tree(`CREATE TABLE t (a INT) ${text}`) as { partition: unknown }).partition;

const n = (raw: string) => ({ kind: "number", raw });
const name = (...parts: string[]) => ({ kind: "name", parts });
const str = (value: string) => ({ kind: "string", value });
const type = (typeName: string, more: object = {}) => ({ kind: "dataType", name: typeName, ...more });
const col = (colName: string, dataType: object, attributes: object[] = [], more: object = {}) => ({
  kind: "column",
  name: colName,
  dataType,
  attributes,
  ...more,
});
const INT = type("int");

describe("statements", () => {
  it("parse a plain table", () => {
    // oracle: statements: a plain table
    expect(tree("CREATE TABLE t (a INT)")).toEqual({
      kind: "createTable",
      temporary: false,
      ifNotExists: false,
      name: ["t"],
      items: [col("a", INT)],
      options: [],
    });
  });

  it("take TEMPORARY, IF NOT EXISTS and a two-part name", () => {
    // oracle: statements: TEMPORARY, IF NOT EXISTS, a qualified name
    expect(tree("CREATE TEMPORARY TABLE IF NOT EXISTS db.t (a INT)")).toMatchObject({
      temporary: true,
      ifNotExists: true,
      name: ["db", "t"],
    });
    // oracle: statements: three name parts
    fails("CREATE TABLE t.u.v (a INT)", /Expected the end of the statement but found "\."/);
  });

  it("take no element list", () => {
    // oracle: statements: no element list
    expect(tree("CREATE TABLE t")).toMatchObject({ items: null, options: [] });
    // oracle: statements: options without an element list
    expect(tree("CREATE TABLE t ENGINE=InnoDB")).toMatchObject({ items: null });
  });

  it("refuse an empty element list and a trailing comma", () => {
    // oracle: statements: an empty element list
    fails("CREATE TABLE t ()", /Expected a column or a key/);
    // oracle: statements: a trailing comma
    fails("CREATE TABLE t (a INT,)", /Expected a column or a key/);
  });

  it("take one statement and an optional semicolon at the `statement` root", () => {
    // oracle: statements: a trailing semicolon
    expect(parse("CREATE TABLE t (a INT);").kind).toBe("createTable");
    // oracle: statements: a second statement
    fails("CREATE TABLE t (a INT); SELECT 1", /Expected the end of the statement/);
    // oracle: statements: an empty statement after
    fails("CREATE TABLE t (a INT);;", /Expected the end of the statement/);
    // oracle: statements: an empty statement before
    fails(";CREATE TABLE t (a INT)", /Expected a statement/);
  });

  it("take several statements, and drop empty ones, at the `statements` root", () => {
    const list = createMysqlGrammar().statements.parse(";CREATE TABLE t (a INT);; CREATE INDEX i ON t (a);");
    expect(list.map((stmt) => stmt.kind)).toEqual(["createTable", "createIndex"]);
    expect(createMysqlGrammar().statements.parse("")).toEqual([]);
    expect(() => createMysqlGrammar().statements.parse("CREATE TABLE t (a INT) CREATE TABLE u (b INT)")).toThrow(
      /Expected ";"/,
    );
  });

  it("recover at each semicolon in diagnose()", () => {
    const { ast, errors } = createMysqlGrammar().statements.diagnose(
      "CREATE TABLE t (a NOPE); CREATE TABLE u (b INT); CREATE TABLE v (c INT,)",
    );
    expect(ast?.map((stmt) => (stmt as { name: string[] }).name)).toEqual([["u"]]);
    expect(errors.map((error) => error.message)).toEqual([
      'Expected a data type but found "nope" (1:18)',
      'Expected a column or a key but found ")" (1:71)',
    ]);
  });

  it("refuse other statements for now", () => {
    fails("FLUSH TABLES", /Expected a statement but found "flush"/);
    // oracle: create view: CREATE VIEW v
    fails("CREATE VIEW v", /Expected AS but found end of input/);
    expect(tree("SELECT 1")).toMatchObject({ kind: "query", body: { kind: "select" } });
    expect(tree("INSERT INTO t VALUES (1)")).toMatchObject({ kind: "insert", source: { kind: "insertValues" } });
  });

  it("read AS SELECT and its kin", () => {
    const select = { kind: "query", body: { kind: "select" } };
    // oracle: create: AS SELECT
    expect(tree("CREATE TABLE t AS SELECT 1")).toMatchObject({ items: null, select: { as: true, query: select } });
    // oracle: create: SELECT without AS
    expect(tree("CREATE TABLE t SELECT 1")).toMatchObject({ select: { query: select } });
    expect(tree("CREATE TABLE t (a INT) IGNORE SELECT 1")).toMatchObject({ select: { mode: "ignore", query: select } });
    expect(tree("CREATE TABLE t (a INT) ENGINE=InnoDB AS SELECT 1")).toMatchObject({
      options: [{ name: "engine" }],
      select: { as: true, query: select },
    });
    // oracle: create: AS TABLE
    expect(tree("CREATE TABLE t (a INT) AS TABLE u")).toMatchObject({
      select: { query: { body: { kind: "tableQuery" } } },
    });
    expect(tree("CREATE TABLE t (a INT) AS VALUES ROW(1)")).toMatchObject({
      select: { query: { body: { kind: "values" } } },
    });
    // oracle: create: AS a parenthesised query
    expect(tree("CREATE TABLE t AS (SELECT 1)")).toMatchObject({
      select: { as: true, query: { body: { kind: "parenQuery" } } },
    });
  });

  it("read options in a versioned comment", () => {
    // oracle: statements: options in a versioned comment
    expect(options("/*!40101 ENGINE=InnoDB */")).toEqual([{ name: "engine", value: { type: "name", text: "InnoDB" } }]);
  });

  it("read ANSI_QUOTES names", () => {
    // oracle: statements: ANSI_QUOTES names
    expect(tree('CREATE TABLE "t" ("a" INT)', ["ANSI_QUOTES"])).toMatchObject({ name: ["t"], items: [{ name: "a" }] });
    // oracle: statements: double quotes are strings by default
    fails('CREATE TABLE "t" ("a" INT)', /Expected a table name/);
  });
});

describe("NOT ENFORCED under HIGH_NOT_PRECEDENCE", () => {
  it("is refused, as that mode's NOT is no NOT for MySQL's enforcement clause", () => {
    const highNot = ["HIGH_NOT_PRECEDENCE"];
    // oracle: checks: NOT ENFORCED under HIGH_NOT_PRECEDENCE
    fails("CREATE TABLE t (a INT, CHECK (a > 0) NOT ENFORCED)", /Expected "\)" but found "not"/, highNot);
    // oracle: attributes: NOT ENFORCED under HIGH_NOT_PRECEDENCE
    fails("CREATE TABLE t (a INT CHECK (a > 0) NOT ENFORCED)", /Expected NULL or SECONDARY/, highNot);
    // oracle: attributes: NOT NULL and NOT SECONDARY under HIGH_NOT_PRECEDENCE
    expect(column("a INT NOT NULL NOT SECONDARY CHECK (a > 0) ENFORCED", highNot)).toMatchObject({
      attributes: [{ kind: "notNull" }, { kind: "notSecondary" }, { kind: "check", enforcement: ["enforced"] }],
    });
  });
});

describe("CREATE TABLE … LIKE", () => {
  it("copies a table, bare or in parentheses", () => {
    // oracle: like: LIKE
    expect(tree("CREATE TABLE t LIKE db.u")).toEqual({
      kind: "createTableLike",
      temporary: false,
      ifNotExists: false,
      name: ["t"],
      like: ["db", "u"],
    });
    // oracle: like: in parentheses
    expect(tree("CREATE TEMPORARY TABLE t (LIKE u)")).toMatchObject({ kind: "createTableLike", temporary: true });
  });

  it("takes no options and no other elements", () => {
    // oracle: like: no options
    fails("CREATE TABLE t LIKE u ENGINE=InnoDB", /Expected the end of the statement/);
    // oracle: like: no other elements
    fails("CREATE TABLE t (LIKE u, a INT)", /Expected "\)"/);
  });
});

describe("data types", () => {
  it("name types as the server's lexer reads them", () => {
    // oracle: types: integer spellings
    const names = (text: string) =>
      (tree(`CREATE TABLE t (${text})`) as { items: { dataType: { name: string } }[] }).items.map(
        (item) => item.dataType.name,
      );
    expect(names("a INT1, b INT2, c INT3, d INT4, e INT8, f INTEGER, g MIDDLEINT")).toEqual([
      "tinyint",
      "smallint",
      "mediumint",
      "int",
      "bigint",
      "int",
      "mediumint",
    ]);
    // oracle: types: DECIMAL spellings
    expect(names("a DEC, b NUMERIC, c FIXED, d FLOAT4, e FLOAT8, f REAL, g DOUBLE PRECISION")).toEqual([
      "decimal",
      "numeric",
      "fixed",
      "float",
      "double",
      "real",
      "double precision",
    ]);
    // oracle: types: VARCHAR spellings
    expect(
      names("a CHARACTER(1), b VARCHARACTER(1), c CHARACTER VARYING(1), d NATIONAL CHARACTER(1), e NCHAR VARCHAR(1)"),
    ).toEqual(["char", "varchar", "char varying", "national char", "nchar varchar"]);
    // oracle: types: JSON and spatial types
    expect(names("a BOOL, b BOOLEAN, c SERIAL, d GEOMCOLLECTION, e LONG, f LONG VARBINARY")).toEqual([
      "bool",
      "boolean",
      "serial",
      "geometrycollection",
      "long",
      "long varbinary",
    ]);
  });

  it("keep lengths, precisions and the number options in source order", () => {
    // oracle: types: width, UNSIGNED, ZEROFILL
    expect(column("a TINYINT(3) UNSIGNED ZEROFILL")).toEqual(
      col("a", type("tinyint", { args: ["3"], numberOptions: ["unsigned", "zerofill"] })),
    );
    // oracle: types: ZEROFILL then UNSIGNED
    expect(column("a INT ZEROFILL UNSIGNED")).toEqual(
      col("a", type("int", { numberOptions: ["zerofill", "unsigned"] })),
    );
    // SIGNED changes nothing. oracle: types: UNSIGNED then SIGNED
    expect(column("a INT UNSIGNED SIGNED")).toEqual(col("a", type("int", { numberOptions: ["unsigned"] })));
    expect(column("a INT SIGNED")).toEqual(col("a", INT));
    expect(column("a DECIMAL(10,2)")).toEqual(col("a", type("decimal", { args: ["10", "2"] })));
    // oracle: types: a decimal length
    expect(column("a CHAR(1.5)")).toEqual(col("a", type("char", { args: ["1.5"] })));
    expect(column("a TIME(3)")).toEqual(col("a", type("time", { args: ["3"] })));
  });

  it("refuse the argument shapes MySQL refuses", () => {
    // oracle: types: DOUBLE takes no single precision
    fails("CREATE TABLE t (a DOUBLE(7))", /Expected ","/);
    // oracle: types: DATE takes no precision
    fails("CREATE TABLE t (a DATE(3))", /Expected a column attribute or "," or "\)" but found "\("/);
    // oracle: types: VARCHAR needs a length
    fails("CREATE TABLE t (a VARCHAR)", /Expected "\(" but found "\)"/);
    // oracle: types: a width is not a float
    fails("CREATE TABLE t (a INT(1e2))", /Expected a length/);
    fails("CREATE TABLE t (a TIME(3.5))", /Expected a whole number/);
    // oracle: types: no UNSIGNED on BIT
    fails("CREATE TABLE t (a BIT UNSIGNED)", /found "unsigned"/);
    // oracle: types: BOOL takes no width
    fails("CREATE TABLE t (a BOOL(1))", /found "\("/);
    // oracle: types: SIGNED comes after the type
    fails("CREATE TABLE t (a SIGNED INT)", /Expected a data type but found "signed"/);
  });

  it("read the string options, with BINARY's place kept", () => {
    // oracle: types: BINARY before the character set
    expect(column("a VARCHAR(10) BINARY CHARACTER SET latin1")).toEqual(
      col("a", type("varchar", { args: ["10"], charset: "latin1", binary: true, binaryFirst: true })),
    );
    // oracle: types: BINARY after the character set
    expect(column("a VARCHAR(10) CHARSET latin1 BINARY")).toEqual(
      col("a", type("varchar", { args: ["10"], charset: "latin1", binary: true })),
    );
    // oracle: types: string options
    expect(column("a TEXT ASCII")).toEqual(col("a", type("text", { charsetShorthand: "ascii" })));
    expect(column("a CHAR BYTE")).toEqual(col("a", type("char", { charsetShorthand: "byte" })));
    // oracle: types: CHARACTER SET binary
    expect(column("a VARCHAR(10) CHARACTER SET binary")).toEqual(
      col("a", type("varchar", { args: ["10"], charset: "binary" })),
    );
    // oracle: types: COLLATE is not part of the type
    fails("CREATE TABLE t (a VARCHAR(10) COLLATE latin1_bin CHARACTER SET latin1)", /found "character"/);
    // oracle: types: no character set on a national type
    fails("CREATE TABLE t (a NCHAR(3) CHARACTER SET latin1)", /found "character"/);
    // oracle: types: no character set on a BLOB
    fails("CREATE TABLE t (a BLOB CHARACTER SET latin1)", /found "character"/);
  });

  it("read ENUM and SET values", () => {
    // oracle: types: ENUM
    expect(column("a ENUM('x', 'y')")).toEqual(col("a", type("enum", { values: [str("x"), str("y")] })));
    // oracle: types: ENUM takes a hex string
    expect(column("a ENUM(X'61')")).toEqual(
      col("a", type("enum", { values: [{ kind: "hexString", value: "61", form: "x" }] })),
    );
    // oracle: types: ENUM takes one string per value
    fails("CREATE TABLE t (a ENUM('x' 'y'))", /Expected "," or "\)" but found "y"/);
    // oracle: types: ENUM takes strings
    fails("CREATE TABLE t (a ENUM(1))", /Expected a string/);
    // oracle: types: ENUM needs a value
    fails("CREATE TABLE t (a ENUM())", /Expected a string/);
  });
});

describe("column attributes", () => {
  it("keep every attribute in source order, repeats included", () => {
    // oracle: attributes: any order, repeated
    expect(column("a INT NOT NULL DEFAULT 1 NULL COMMENT 'x' NOT NULL")).toEqual(
      col("a", INT, [
        { kind: "notNull" },
        { kind: "default", value: n("1") },
        { kind: "null" },
        { kind: "comment", text: "x" },
        { kind: "notNull" },
      ]),
    );
  });

  it("fold KEY into PRIMARY KEY and UNIQUE KEY into UNIQUE", () => {
    // oracle: attributes: the key attributes
    expect(column("a INT KEY PRIMARY KEY UNIQUE UNIQUE KEY")).toEqual(
      col("a", INT, [{ kind: "primaryKey" }, { kind: "primaryKey" }, { kind: "unique" }, { kind: "unique" }]),
    );
    // oracle: attributes: no UNIQUE INDEX
    fails("CREATE TABLE t (a INT UNIQUE INDEX)", /found "index"/);
    // oracle: attributes: PRIMARY needs KEY
    fails("CREATE TABLE t (a INT PRIMARY)", /Expected KEY/);
  });

  it("read the other attributes", () => {
    expect(
      column(
        "a INT AUTO_INCREMENT SERIAL DEFAULT VALUE COLUMN_FORMAT FIXED STORAGE DISK VISIBLE INVISIBLE ENGINE_ATTRIBUTE = '{}' SECONDARY_ENGINE_ATTRIBUTE '{}' NOT SECONDARY COLLATE latin1_bin",
      ),
    ).toEqual(
      col("a", INT, [
        { kind: "autoIncrement" },
        { kind: "serialDefaultValue" },
        { kind: "columnFormat", format: "fixed" },
        { kind: "storage", storage: "disk" },
        { kind: "visible" },
        { kind: "invisible" },
        { kind: "engineAttribute", value: "{}" },
        { kind: "secondaryEngineAttribute", value: "{}" },
        { kind: "notSecondary" },
        { kind: "collate", collation: "latin1_bin" },
      ]),
    );
    // oracle: attributes: SRID
    expect(column("a POINT SRID 4326")).toEqual(col("a", type("point"), [{ kind: "srid", srid: "4326" }]));
  });

  it("take one plain string where MySQL does", () => {
    // oracle: attributes: a comment is one string
    fails("CREATE TABLE t (a INT COMMENT 'a' 'b')", /found "b"/);
    // oracle: attributes: a comment takes no N prefix
    fails("CREATE TABLE t (a INT COMMENT N'x')", /Expected a string/);
    // oracle: attributes: a comment takes no introducer
    fails("CREATE TABLE t (a INT COMMENT _latin1'x')", /Expected a string/);
  });

  it("refuse a second COLLATE, as MySQL's grammar does", () => {
    // oracle: attributes: one COLLATE
    fails("CREATE TABLE t (a INT COLLATE latin1_bin COLLATE utf8mb4_bin)", /Only one COLLATE/);
  });

  it("read CHECK, with its enforcement after it", () => {
    // oracle: attributes: CHECK, named and enforced
    expect(column("a INT CONSTRAINT c CHECK (a > 0) NOT ENFORCED ENFORCED")).toEqual(
      col("a", INT, [
        {
          kind: "check",
          constraint: "c",
          expr: { kind: "binary", op: ">", left: name("a"), right: n("0") },
          enforcement: ["not enforced", "enforced"],
        },
      ]),
    );
    // oracle: attributes: CONSTRAINT without a name
    expect(column("a INT CONSTRAINT CHECK (1)")).toMatchObject({
      attributes: [{ kind: "check", constraint: null }],
    });
    // oracle: attributes: CONSTRAINT leads only a CHECK
    fails("CREATE TABLE t (a INT CONSTRAINT c NOT NULL)", /Expected CHECK/);
    fails("CREATE TABLE t (a INT ENFORCED)", /found "enforced"/);
    fails("CREATE TABLE t (a INT NOT NULL NOT ENFORCED)", /Expected NULL or SECONDARY/);
  });

  it("read REFERENCES last, with its actions in order", () => {
    // oracle: attributes: ON UPDATE first
    expect(column("a INT REFERENCES u (b) ON UPDATE CASCADE ON DELETE RESTRICT")).toEqual(
      col("a", INT, [], {
        references: {
          table: ["u"],
          columns: ["b"],
          actions: [
            { on: "update", action: "cascade" },
            { on: "delete", action: "restrict" },
          ],
        },
      }),
    );
    // oracle: attributes: REFERENCES without columns
    expect(column("a INT REFERENCES u")).toMatchObject({ references: { table: ["u"], columns: null, actions: [] } });
    // oracle: attributes: REFERENCES with MATCH and actions
    expect(column("a INT REFERENCES u (b) MATCH FULL ON DELETE SET NULL")).toMatchObject({
      references: { match: "full", actions: [{ on: "delete", action: "set null" }] },
    });
    // oracle: attributes: REFERENCES comes last
    fails("CREATE TABLE t (a INT REFERENCES u (b) NOT NULL)", /Expected "," or "\)" but found "not"/);
    // oracle: attributes: referenced columns take no length
    fails("CREATE TABLE t (a INT REFERENCES u (b(10) DESC))", /Expected "," or "\)" but found "\("/);
    // oracle: foreign keys: one ON DELETE
    fails("CREATE TABLE t (a INT REFERENCES u (b) ON DELETE CASCADE ON DELETE CASCADE)", /Only one ON DELETE/);
    // oracle: foreign keys: MATCH before the actions
    fails("CREATE TABLE t (a INT, FOREIGN KEY (a) REFERENCES u (b) ON DELETE CASCADE MATCH FULL)", /found "match"/);
  });
});

describe("generated columns", () => {
  it("fold AS into GENERATED ALWAYS AS and keep the storage as written", () => {
    // oracle: generated: no storage
    expect(column("a INT AS (1)")).toEqual(col("a", INT, [], { generated: { expr: n("1") } }));
    // oracle: generated: GENERATED ALWAYS VIRTUAL
    expect(column("a INT GENERATED ALWAYS AS (1) VIRTUAL")).toEqual(
      col("a", INT, [], { generated: { expr: n("1"), storage: "virtual" } }),
    );
    // oracle: generated: attributes after
    expect(column("a INT AS (1) STORED NOT NULL")).toEqual(
      col("a", INT, [{ kind: "notNull" }], { generated: { expr: n("1"), storage: "stored" } }),
    );
  });

  it("keep a COLLATE written before AS apart from one after", () => {
    // oracle: generated: COLLATE before AS
    expect(column("a VARCHAR(10) COLLATE utf8mb4_bin AS ('x')")).toEqual(
      col("a", type("varchar", { args: ["10"] }), [], { generated: { collate: "utf8mb4_bin", expr: str("x") } }),
    );
    // oracle: generated: COLLATE after
    expect(column("a INT AS (1) COLLATE utf8mb4_bin")).toMatchObject({
      generated: { expr: n("1") },
      attributes: [{ kind: "collate", collation: "utf8mb4_bin" }],
    });
    // oracle: generated: one COLLATE, before or after AS
    fails("CREATE TABLE t (a VARCHAR(10) COLLATE utf8mb4_bin AS ('x') COLLATE utf8mb4_bin)", /Only one COLLATE/);
  });

  it("refuse the forms MySQL refuses", () => {
    // oracle: generated: no attribute before AS
    fails("CREATE TABLE t (a INT NOT NULL AS (1))", /found "as"/);
    // oracle: generated: GENERATED needs ALWAYS
    fails("CREATE TABLE t (a INT GENERATED AS (1))", /Expected ALWAYS/);
    // oracle: generated: AS needs parentheses
    fails("CREATE TABLE t (a INT AS 1)", /Expected "\("/);
    // oracle: generated: one storage
    fails("CREATE TABLE t (a INT AS (1) VIRTUAL STORED)", /found "stored"/);
  });
});

describe("defaults", () => {
  it("take signed numbers and literals", () => {
    // oracle: defaults: signed numbers
    expect(column("a INT DEFAULT -1.5")).toMatchObject({
      attributes: [{ kind: "default", value: { kind: "unary", op: "-", operand: n("1.5") } }],
    });
    // oracle: defaults: TRUE and FALSE
    expect(column("a INT DEFAULT TRUE")).toMatchObject({
      attributes: [{ kind: "default", value: { kind: "bool", value: true } }],
    });
    // oracle: defaults: adjacent strings
    expect(column("a VARCHAR(5) DEFAULT 'a' 'b'")).toMatchObject({
      attributes: [{ kind: "default", value: str("ab") }],
    });
    // oracle: defaults: an introducer
    expect(column("a VARCHAR(5) DEFAULT _latin1'a'")).toMatchObject({
      attributes: [{ kind: "default", value: { kind: "string", value: "a", charset: "latin1" } }],
    });
    // The grammar takes a typed literal; whether the type allows it is a check.
    // oracle: check: a typed literal as a default
    expect(column("a DATE DEFAULT DATE '2020-01-01'")).toMatchObject({
      attributes: [{ kind: "default", value: { kind: "temporal", type: "date", value: "2020-01-01" } }],
    });
  });

  it("take an expression in parentheses", () => {
    // oracle: defaults: an expression in parentheses
    expect(column("a INT DEFAULT ((1))")).toMatchObject({
      attributes: [{ kind: "default", value: { kind: "exprDefault", expr: n("1") } }],
    });
  });

  it("fold the NOW spellings, keeping what follows", () => {
    // oracle: now: NOW()
    expect(column("a DATETIME DEFAULT NOW()")).toMatchObject({
      attributes: [{ kind: "default", value: { kind: "now", parens: true } }],
    });
    // oracle: now: LOCALTIME and LOCALTIMESTAMP
    expect(column("a DATETIME DEFAULT LOCALTIME")).toMatchObject({
      attributes: [{ kind: "default", value: { kind: "now" } }],
    });
    // oracle: now: DEFAULT and ON UPDATE with precision
    expect(column("a TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE LOCALTIMESTAMP(3)")).toMatchObject({
      attributes: [
        { kind: "default", value: { kind: "now", parens: true, fsp: "3" } },
        { kind: "onUpdate", now: { kind: "now", parens: true, fsp: "3" } },
      ],
    });
    // MySQL reads a spaced NOW as a name, which is no default value.
    // oracle: now: a space before ( makes a stored function
    fails("CREATE TABLE t (a DATETIME DEFAULT NOW ())", /Expected a default value but found "now"/);
    // oracle: now: a comment before ( makes a stored function
    fails("CREATE TABLE t (a DATETIME DEFAULT NOW/**/())", /Expected a default value but found "now"/);
    // oracle: now: NOW needs parentheses
    fails("CREATE TABLE t (a DATETIME DEFAULT NOW)", /Expected a default value but found "now"/);
    // oracle: now: CURRENT_TIMESTAMP is not space-sensitive
    expect(column("a DATETIME DEFAULT CURRENT_TIMESTAMP ()")).toMatchObject({
      attributes: [{ kind: "default", value: { kind: "now", parens: true } }],
    });
    // oracle: now: a space before ( under IGNORE_SPACE
    expect(column("a DATETIME DEFAULT NOW ()", ["IGNORE_SPACE"])).toMatchObject({
      attributes: [{ kind: "default", value: { kind: "now", parens: true } }],
    });
    // oracle: now: ON UPDATE takes NOW only
    fails("CREATE TABLE t (a DATETIME ON UPDATE 1)", /Expected CURRENT_TIMESTAMP/);
  });

  it("refuse what MySQL's grammar refuses", () => {
    // oracle: defaults: no sign on NULL
    fails("CREATE TABLE t (a INT DEFAULT +NULL)", /Expected a number/);
    // oracle: defaults: no variable
    fails("CREATE TABLE t (a INT DEFAULT @v)", /Expected a default value/);
    // oracle: defaults: no name
    fails("CREATE TABLE t (a INT DEFAULT ident)", /Expected a default value/);
    // oracle: defaults: an expression needs parentheses
    fails("CREATE TABLE t (a INT DEFAULT 1 + 1)", /found "\+"/);
    // oracle: defaults: CURRENT_DATE needs parentheses
    fails("CREATE TABLE t (a DATETIME DEFAULT CURRENT_DATE)", /Expected a default value/);
    fails("CREATE TABLE t (a INT DEFAULT {d '2020-01-01'})", /Expected a default value/);
  });

  it("leave to the server what it checks while building the table", () => {
    // oracle: check: NOW default on a number
    expect(column("a INT DEFAULT NOW()")).toMatchObject({ attributes: [{ kind: "default" }] });
    // oracle: check: a literal default on TEXT
    expect(column("a TEXT DEFAULT ''")).toMatchObject({ attributes: [{ kind: "default" }] });
    // oracle: sentinel: check: column length limit (1074)
    expect(column("a CHAR(256)")).toEqual(col("a", type("char", { args: ["256"] })));
  });
});

describe("keys", () => {
  it("read index names, types before and after the parts, and options", () => {
    // oracle: keys: USING on both sides
    expect(key("KEY k USING BTREE (a) USING HASH COMMENT 'x'")).toEqual({
      kind: "index",
      name: "k",
      using: "btree",
      parts: [{ column: "a" }],
      options: [
        { kind: "using", type: "hash" },
        { kind: "comment", text: "x" },
      ],
    });
    // TYPE is USING's synonym, after a name. oracle: keys: TYPE for USING
    expect(key("KEY k TYPE BTREE (a)")).toMatchObject({ name: "k", using: "btree" });
    // oracle: keys: KEY USING without a name
    expect(key("INDEX USING BTREE (a)")).toMatchObject({ kind: "index", using: "btree", parts: [{ column: "a" }] });
    expect(key("KEY type (a)")).toMatchObject({ name: "type" });
  });

  it("read key parts: columns with lengths and orders, and expressions", () => {
    // oracle: keys: a length and orders
    expect(key("KEY (a(10) ASC, b DESC, (a + 1) DESC)")).toMatchObject({
      parts: [
        { column: "a", length: "10", dir: "asc" },
        { column: "b", dir: "desc" },
        { expr: { kind: "binary", op: "+" }, dir: "desc" },
      ],
    });
    // oracle: keys: an expression needs parentheses
    fails("CREATE TABLE t (a INT, KEY (a + 1))", /Expected "," or "\)" but found "\+"/);
    // oracle: keys: a part is one name
    fails("CREATE TABLE t (a INT, KEY (t.a))", /found "\."/);
  });

  it("read the constraint forms", () => {
    // oracle: keys: CONSTRAINT without a name
    expect(key("CONSTRAINT PRIMARY KEY (a)")).toEqual({
      kind: "primaryKey",
      constraint: null,
      parts: [{ column: "a" }],
      options: [],
    });
    // oracle: keys: CONSTRAINT UNIQUE with an index name
    expect(key("CONSTRAINT c UNIQUE KEY u (a)")).toMatchObject({ kind: "unique", constraint: "c", name: "u" });
    // oracle: keys: no CONSTRAINT before KEY
    fails("CREATE TABLE t (a INT, CONSTRAINT c KEY (a))", /Expected PRIMARY KEY, UNIQUE, FOREIGN KEY or CHECK/);
  });

  it("allow each kind its own options", () => {
    // oracle: keys: FULLTEXT WITH PARSER
    expect(key("FULLTEXT KEY k (a) WITH PARSER ngram")).toMatchObject({
      kind: "fulltext",
      options: [{ kind: "withParser", parser: "ngram" }],
    });
    // oracle: keys: SPATIAL INDEX
    expect(key("SPATIAL INDEX (a)")).toMatchObject({ kind: "spatial" });
    // oracle: keys: WITH PARSER only on FULLTEXT
    fails("CREATE TABLE t (a INT, INDEX k (a) WITH PARSER ngram)", /found "with"/);
    // oracle: keys: no USING on FULLTEXT
    fails("CREATE TABLE t (a TEXT, FULLTEXT k USING BTREE (a))", /found "using"/);
    // oracle: keys: no USING after FULLTEXT parts
    fails("CREATE TABLE t (a INT, FULLTEXT (a) USING BTREE)", /found "using"/);
  });

  it("read foreign keys and table CHECKs", () => {
    // oracle: foreign keys: everything
    expect(
      key("CONSTRAINT c FOREIGN KEY fk (a) REFERENCES db.u (b) MATCH SIMPLE ON DELETE RESTRICT ON UPDATE NO ACTION"),
    ).toEqual({
      kind: "foreignKey",
      constraint: "c",
      name: "fk",
      parts: [{ column: "a" }],
      references: {
        table: ["db", "u"],
        columns: ["b"],
        match: "simple",
        actions: [
          { on: "delete", action: "restrict" },
          { on: "update", action: "no action" },
        ],
      },
    });
    // oracle: checks: named, not enforced
    expect(key("CONSTRAINT c CHECK (a > 0) NOT ENFORCED")).toEqual({
      kind: "check",
      constraint: "c",
      expr: { kind: "binary", op: ">", left: name("a"), right: n("0") },
      enforced: false,
    });
    // oracle: checks: one ENFORCED
    fails("CREATE TABLE t (a INT, CHECK (a > 0) ENFORCED ENFORCED)", /found "enforced"/);
    // oracle: foreign keys: no USING
    fails("CREATE TABLE t (a INT, FOREIGN KEY USING BTREE (a) REFERENCES u (b))", /found "using"/);
  });
});

describe("table options", () => {
  it("fold `=`, commas and DEFAULT, keeping each option in order", () => {
    // oracle: options: a mysqldump tail
    expect(options("ENGINE=InnoDB DEFAULT CHARSET=utf8mb4")).toEqual([
      { name: "engine", value: { type: "name", text: "InnoDB" } },
      { name: "charset", value: { type: "name", text: "utf8mb4" } },
    ]);
    // oracle: options: no =, a comma
    expect(options("ENGINE InnoDB, CHARACTER SET utf8mb4")).toEqual(options("ENGINE=InnoDB CHARSET=utf8mb4"));
    // oracle: options: a repeated option
    expect(options("ENGINE InnoDB ENGINE MyISAM")).toHaveLength(2);
  });

  it("read each option's value shape", () => {
    expect(
      options(
        "ENGINE='InnoDB' AUTO_INCREMENT=1.5 COMMENT 'x' ROW_FORMAT=COMPACT PACK_KEYS=DEFAULT UNION=(a, db.b) TABLESPACE ts STORAGE MEMORY START TRANSACTION SECONDARY_ENGINE=NULL AUTOEXTEND_SIZE=4M",
      ),
    ).toEqual([
      { name: "engine", value: { type: "string", text: "InnoDB" } },
      { name: "auto_increment", value: { type: "number", text: "1.5" } },
      { name: "comment", value: { type: "string", text: "x" } },
      { name: "row_format", value: { type: "name", text: "COMPACT" } },
      { name: "pack_keys", value: { type: "default" } },
      { name: "union", value: { type: "tables", tables: [["a"], ["db", "b"]] } },
      { name: "tablespace", value: { type: "name", text: "ts" } },
      { name: "storage", value: { type: "name", text: "MEMORY" } },
      { name: "start transaction", value: { type: "none" } },
      { name: "secondary_engine", value: { type: "null" } },
      { name: "autoextend_size", value: { type: "name", text: "4M" } },
    ]);
  });

  it("refuse what MySQL refuses", () => {
    // oracle: options: no comma before the first
    fails("CREATE TABLE t (a INT), ENGINE=InnoDB", /found ","/);
    // oracle: options: no doubled comma
    fails("CREATE TABLE t (a INT) ENGINE=InnoDB,,CHARSET=latin1", /Expected a table option but found ","/);
    // oracle: options: no trailing comma
    fails("CREATE TABLE t (a INT) ENGINE=InnoDB, CHARSET=latin1,", /Expected a table option/);
    // oracle: options: ROW_FORMAT takes no string
    fails("CREATE TABLE t (a INT) ROW_FORMAT='DYNAMIC'", /Expected a row format/);
    // oracle: options: PACK_KEYS takes 0, 1 or DEFAULT
    fails("CREATE TABLE t (a INT) PACK_KEYS=2", /Expected 0, 1 or DEFAULT/);
    // oracle: options: STATS_SAMPLE_PAGES from 1
    fails("CREATE TABLE t (a INT) STATS_SAMPLE_PAGES=0", /STATS_SAMPLE_PAGES takes 1 to 65535/);
    // oracle: options: CHARSET takes no DEFAULT
    fails("CREATE TABLE t (a INT) DEFAULT CHARSET DEFAULT", /Expected a character set/);
    // oracle: options: no TYPE
    fails("CREATE TABLE t (a INT) TYPE=InnoDB", /Expected the end of the statement but found "type"/);
  });
});

describe("partitioning", () => {
  it("reads the partition types", () => {
    // oracle: partitions: LINEAR KEY ALGORITHM
    expect(partition("PARTITION BY LINEAR KEY ALGORITHM=2 (a)")).toEqual({
      by: "key",
      linear: true,
      algorithm: "2",
      columns: ["a"],
    });
    // oracle: partitions: HASH
    expect(partition("PARTITION BY HASH(a) PARTITIONS 4")).toEqual({ by: "hash", expr: name("a"), partitions: "4" });
    // oracle: partitions: RANGE COLUMNS
    expect(partition("PARTITION BY RANGE COLUMNS (a, b) (PARTITION p0 VALUES LESS THAN (1, MAXVALUE))")).toEqual({
      by: "range",
      columns: ["a", "b"],
      definitions: [{ name: "p0", values: { lessThan: [n("1"), { kind: "maxvalue" }] }, options: [] }],
    });
  });

  it("reads definitions, options and subpartitions", () => {
    // oracle: partitions: subpartition definitions
    expect(
      partition(
        "PARTITION BY RANGE (a) SUBPARTITION BY LINEAR KEY ALGORITHM=1 (a) SUBPARTITIONS 2 (PARTITION p0 VALUES LESS THAN MAXVALUE ENGINE=InnoDB (SUBPARTITION s0 COMMENT 'c', SUBPARTITION s1))",
      ),
    ).toEqual({
      by: "range",
      expr: name("a"),
      sub: { by: "key", linear: true, algorithm: "1", columns: ["a"], partitions: "2" },
      definitions: [
        {
          name: "p0",
          values: { lessThan: "maxvalue" },
          options: [{ name: "engine", value: { type: "name", text: "InnoDB" } }],
          subpartitions: [
            { name: "s0", options: [{ name: "comment", value: { type: "string", text: "c" } }] },
            { name: "s1", options: [] },
          ],
        },
      ],
    });
    // oracle: partitions: LIST COLUMNS
    expect(partition("PARTITION BY LIST COLUMNS (a, b) (PARTITION p0 VALUES IN ((1, 2)))")).toMatchObject({
      definitions: [{ values: { in: [{ kind: "valuesRow", items: [n("1"), n("2")] }] } }],
    });
  });

  it("reads VALUES IN's rows only where MySQL does: LIST COLUMNS over several columns", () => {
    const list = "CREATE TABLE t (a INT, b INT) PARTITION BY";
    // oracle: partitions: rows in VALUES IN need LIST COLUMNS over several columns
    fails(`${list} LIST (a) (PARTITION p0 VALUES IN ((1), (2)))`, /Row expressions in VALUES IN/);
    // oracle: partitions: a row in VALUES IN over one column
    fails(`${list} LIST COLUMNS (a) (PARTITION p0 VALUES IN ((1), (2)))`, /Row expressions in VALUES IN/);
    // oracle: partitions: VALUES IN starting with a row takes only rows
    fails(`${list} LIST COLUMNS (a, b) (PARTITION p0 VALUES IN ((1, 2), 3))`, /Expected a row/);
    // oracle: partitions: a row is not an operand in VALUES IN
    fails(`${list} LIST COLUMNS (a, b) (PARTITION p0 VALUES IN ((1, 2) + 1))`, /Expected "," or "\)" but found "\+"/);
    // oracle: partitions: LIST COLUMNS over several columns needs rows
    fails(`${list} LIST COLUMNS (a, b) (PARTITION p0 VALUES IN (1, 2))`, /needs rows in VALUES IN/);
    // oracle: partitions: a parenthesised value after the first
    expect(partition("PARTITION BY LIST (a) (PARTITION p0 VALUES IN (1, (2)))")).toMatchObject({
      definitions: [{ values: { in: [n("1"), n("2")] } }],
    });
    // Outside LIST, MySQL's grammar takes rows too; a later check refuses VALUES IN there.
    // oracle: check: rows in VALUES IN under RANGE
    expect(partition("PARTITION BY RANGE (a) (PARTITION p0 VALUES IN ((1), (2)))")).toMatchObject({
      definitions: [{ values: { in: [{ kind: "valuesRow" }, { kind: "valuesRow" }] } }],
    });
    // oracle: check: rows in VALUES IN under RANGE COLUMNS
    expect(
      (tree(`${list} RANGE COLUMNS (a, b) (PARTITION p0 VALUES IN ((1, 2)))`) as { partition: unknown }).partition,
    ).toMatchObject({ definitions: [{ values: { in: [{ kind: "valuesRow" }] } }] });
    // Outside LIST, MAXVALUE is a VALUES IN item too, in a row or not.
    // oracle: check: MAXVALUE in VALUES IN under RANGE
    expect(partition("PARTITION BY RANGE (a) (PARTITION p0 VALUES IN (MAXVALUE))")).toMatchObject({
      definitions: [{ values: { in: [{ kind: "maxvalue" }] } }],
    });
    // oracle: check: MAXVALUE in a VALUES IN row under RANGE
    expect(partition("PARTITION BY RANGE (a) (PARTITION p0 VALUES IN ((1, MAXVALUE)))")).toMatchObject({
      definitions: [{ values: { in: [{ kind: "valuesRow", items: [n("1"), { kind: "maxvalue" }] }] } }],
    });
    // oracle: partitions: no MAXVALUE in VALUES IN under LIST
    fails(
      "CREATE TABLE t (a INT) PARTITION BY LIST (a) (PARTITION p0 VALUES IN (MAXVALUE))",
      /only for VALUES LESS THAN/,
    );
    // oracle: check: a VALUES IN row of another width than the columns
    expect(
      (tree(`${list} LIST COLUMNS (a, b) (PARTITION p0 VALUES IN ((1, 2), (3, 4, 5)))`) as { partition: unknown })
        .partition,
    ).toMatchObject({ definitions: [{ values: { in: [{ kind: "valuesRow" }, { kind: "valuesRow" }] } }] });
  });

  it("takes bit expressions, not comparisons, as MySQL's grammar does", () => {
    // oracle: partitions: HASH takes no comparison
    fails("CREATE TABLE t (a INT) PARTITION BY HASH (a = 1)", /Expected "\)" but found "="/);
    // oracle: partitions: HASH needs an expression
    fails("CREATE TABLE t (a INT) PARTITION BY HASH ()", /Expected an expression/);
  });

  it("refuses what MySQL's grammar refuses", () => {
    // oracle: partitions: ALGORITHM 1 or 2
    fails("CREATE TABLE t (a INT) PARTITION BY KEY ALGORITHM=3 (a)", /ALGORITHM takes 1 or 2/);
    // oracle: partitions: no RANGE subpartitions
    fails(
      "CREATE TABLE t (a INT) PARTITION BY RANGE (a) SUBPARTITION BY RANGE (a) (PARTITION p0 VALUES LESS THAN (1))",
      /Expected HASH or KEY/,
    );
    // oracle: partitions: a whole partition count
    fails("CREATE TABLE t (a INT) PARTITION BY HASH (a) PARTITIONS 1.5", /Expected a whole number/);
    // oracle: partitions: a RANGE partition needs values
    fails("CREATE TABLE t (a INT) PARTITION BY RANGE (a) (PARTITION p0)", /RANGE partitions need VALUES LESS THAN/);
    // oracle: partitions: SUBPARTITIONS needs SUBPARTITION BY
    fails("CREATE TABLE t (a INT) PARTITION BY KEY (a) PARTITIONS 2 SUBPARTITIONS 2", /found "subpartitions"/);
  });
});

describe("partitioning, against MySQL's grammar in detail", () => {
  const two = "CREATE TABLE t (a INT, b INT, c INT) PARTITION BY";
  it("needs as many COLUMNS values as columns (more is the server's check)", () => {
    // oracle: partitions: a VALUES IN row narrower than the columns
    fails(`${two} LIST COLUMNS (a, b) (PARTITION p0 VALUES IN ((1)))`, /Fewer values than the partitioning columns/);
    // oracle: partitions: a VALUES LESS THAN list narrower than the columns
    fails(
      `${two} RANGE COLUMNS (a, b) (PARTITION p0 VALUES LESS THAN (1))`,
      /Fewer values than the partitioning columns/,
    );
    // oracle: partitions: bare MAXVALUE over several COLUMNS
    fails(
      `${two} RANGE COLUMNS (a, b) (PARTITION p0 VALUES LESS THAN MAXVALUE)`,
      /Fewer values than the partitioning columns/,
    );
    expect(partition("PARTITION BY RANGE COLUMNS (a) (PARTITION p0 VALUES LESS THAN MAXVALUE)")).toMatchObject({
      definitions: [{ values: { lessThan: "maxvalue" } }],
    });
  });

  it("takes a subpartition name as a string, and needs SUBPARTITION BY KEY's columns", () => {
    // oracle: partitions: a subpartition named by a string
    expect(
      partition(
        "PARTITION BY RANGE (a) SUBPARTITION BY HASH (a) (PARTITION p0 VALUES LESS THAN (1) (SUBPARTITION 's0'))",
      ),
    ).toMatchObject({ definitions: [{ subpartitions: [{ name: "s0" }] }] });
    // oracle: partitions: SUBPARTITION BY KEY needs columns
    fails(
      "CREATE TABLE t (a INT) PARTITION BY RANGE (a) SUBPARTITION BY KEY () (PARTITION p0 VALUES LESS THAN (1))",
      /Expected a column name/,
    );
  });

  it("refuses what makes a partition expression uncacheable", () => {
    // oracle: partitions: no RAND() in a partition expression
    fails("CREATE TABLE t (a INT) PARTITION BY HASH (RAND())", /not permitted in partitioning/);
    // oracle: partitions: no user variable in a partition expression
    fails("CREATE TABLE t (a INT) PARTITION BY HASH (a + @x)", /not permitted in partitioning/);
    // oracle: partitions: no UNIX_TIMESTAMP() in a partition value
    fails(
      "CREATE TABLE t (a INT) PARTITION BY RANGE (a) (PARTITION p0 VALUES LESS THAN (UNIX_TIMESTAMP()))",
      /not permitted in partitioning/,
    );
    // oracle: partitions: UNIX_TIMESTAMP of a column
    expect(partition("PARTITION BY HASH (UNIX_TIMESTAMP(a))")).toMatchObject({ by: "hash" });
  });

  it("counts partitions and subpartitions as MySQL does, and stops at a row value", () => {
    // oracle: partitions: PARTITIONS counts the definitions
    fails("CREATE TABLE t (a INT) PARTITION BY HASH (a) PARTITIONS 2 (PARTITION p0)", /Wrong number of partitions/);
    // oracle: partitions: a definition without the first's subpartitions
    fails(
      "CREATE TABLE t (a INT) PARTITION BY RANGE (a) SUBPARTITION BY HASH (a) (PARTITION p0 VALUES LESS THAN (1) (SUBPARTITION s0), PARTITION p1 VALUES LESS THAN (2))",
      /Wrong number of subpartitions/,
    );
    // oracle: check: a row as a partition value
    expect(
      (
        tree(
          "CREATE TABLE t (a INT, b INT) PARTITION BY RANGE COLUMNS (a, b) (PARTITION p0 VALUES LESS THAN ((1,2)))",
        ) as {
          partition: unknown;
        }
      ).partition,
    ).toMatchObject({ definitions: [{ values: { lessThan: [{ kind: "row" }] } }] });
  });

  it("reads counts in 32 bits, stops after a column value, and stops everything at PARTITIONS 0", () => {
    // oracle: partitions: PARTITIONS counts in 32 bits
    expect(partition("PARTITION BY HASH (a) PARTITIONS 4294967297 (PARTITION p0)")).toMatchObject({
      partitions: "4294967297",
    });
    // oracle: check: a column as a partition value before RAND()
    expect(
      partition("PARTITION BY RANGE (a) (PARTITION p0 VALUES LESS THAN (a), PARTITION p1 VALUES LESS THAN (RAND()))"),
    ).toMatchObject({ by: "range" });
    // A value outside MySQL's partitioning allowlist stops the checks; one inside it doesn't.
    // oracle: check: CONCAT() in a partition value before a partition without VALUES
    expect(partition("PARTITION BY LIST (a) (PARTITION p0 VALUES IN (CONCAT('1')), PARTITION p1)")).toMatchObject({
      by: "list",
    });
    // oracle: partitions: allowed operators and functions don't stop the checks
    fails(
      "CREATE TABLE t (a INT) PARTITION BY RANGE (a) (PARTITION p0 VALUES LESS THAN (TO_DAYS('2020-01-01') + 5 DIV 2 - 1 % 2), PARTITION p1)",
      /RANGE partitions need VALUES LESS THAN/,
    );
    // oracle: check: PARTITIONS 0 before RAND() in the expression
    expect(partition("PARTITION BY HASH (RAND()) PARTITIONS 0")).toMatchObject({ partitions: "0" });
    // oracle: partitions: the expression is checked before the definitions
    fails(
      "CREATE TABLE t (a INT) PARTITION BY HASH (RAND()) (PARTITION p0 VALUES IN (1))",
      /RAND\(\) is not permitted/,
    );
  });

  it("takes an unqualified stored function in partitioning, which MySQL refuses", () => {
    // Where the parser is laxer than MySQL's grammar: it has no list of native functions, so `f(a)` may
    // be one. Both servers answer 1064, in the expression and in a value; no oracle row can pin this,
    // so this test does. (In a value, the call also stops the later checks, as any unlisted function.)
    expect(partition("PARTITION BY HASH (f(a))")).toMatchObject({ expr: { kind: "call", name: ["f"] } });
    expect(
      partition("PARTITION BY RANGE (a) (PARTITION p0 VALUES LESS THAN (f(1)), PARTITION p1 VALUES LESS THAN (2))"),
    ).toMatchObject({ definitions: [{ values: { lessThan: [{ kind: "call", name: ["f"] }] } }, {}] });
  });

  it("needs the text after PARTITIONS 0 well formed, where MySQL stops reading", () => {
    // MySQL ends its parse at PARTITIONS 0 (1504) and so takes any text after; the parser can't.
    fails("CREATE TABLE t (a INT) PARTITION BY HASH (a) PARTITIONS 0 )))", /Expected the end of the statement/);
  });

  it("reads numbers as MySQL's number rules do: hex where it takes hex, decimals where it takes decimals", () => {
    // oracle: partitions: hex numbers
    expect(partition("PARTITION BY KEY ALGORITHM=0x1 (a) PARTITIONS 0x2")).toMatchObject({
      algorithm: "0x1",
      partitions: "0x2",
    });
    // oracle: partitions: MAX_ROWS is a whole number
    fails("CREATE TABLE t (a INT) PARTITION BY HASH (a) (PARTITION p0 MAX_ROWS=1.5)", /Expected a whole number/);
    // oracle: options: numbers in hex, decimals and floats
    expect(options("CHECKSUM=0x1 DELAY_KEY_WRITE=1.5 MAX_ROWS=1e3 PACK_KEYS=0x1 STATS_SAMPLE_PAGES=0x10")).toEqual([
      { name: "checksum", value: { type: "number", text: "0x1" } },
      { name: "delay_key_write", value: { type: "number", text: "1.5" } },
      { name: "max_rows", value: { type: "number", text: "1e3" } },
      { name: "pack_keys", value: { type: "number", text: "0x1" } },
      { name: "stats_sample_pages", value: { type: "number", text: "0x10" } },
    ]);
    // oracle: options: AUTO_INCREMENT takes no hex
    fails("CREATE TABLE t (a INT) AUTO_INCREMENT=0x10", /Expected the end of the statement|Expected a number/);
    // oracle: create index: KEY_BLOCK_SIZE in hex
    expect(tree("CREATE INDEX i ON t (a) KEY_BLOCK_SIZE=0x10")).toMatchObject({
      options: [{ kind: "keyBlockSize", value: "0x10" }],
    });
  });
});

describe("IDENT_sys and ident values", () => {
  it("reads ALGORITHM and LOCK as DEFAULT or a name, a size and WITH PARSER as no keyword", () => {
    // oracle: create index: ALGORITHM and LOCK backticked
    expect(tree("CREATE INDEX i ON t (a) ALGORITHM = `INPLACE` LOCK = `NONE`")).toMatchObject({
      tail: [
        { kind: "algorithm", value: "INPLACE", quoted: true },
        { kind: "lock", value: "NONE", quoted: true },
      ],
    });
    // oracle: options: no reserved word as a character set
    fails("CREATE TABLE t (a INT) CHARSET select", /Expected a character set/);
    // oracle: string types: BINARY as a character set and collation
    expect(tree("CREATE TABLE t (a VARCHAR(3) CHARACTER SET binary COLLATE binary) CHARSET binary")).toBeDefined();
    // oracle: options: STORAGE takes no =
    fails("CREATE TABLE t (a INT) STORAGE = DISK", /Expected DISK or MEMORY/);
    // oracle: create index: LOCK takes no reserved word
    fails("CREATE INDEX i ON t (a) LOCK = select", /Expected a lock type/);
    // oracle: options: AUTOEXTEND_SIZE backticked
    expect(options("AUTOEXTEND_SIZE=`4M`")).toEqual([{ name: "autoextend_size", value: { type: "name", text: "4M" } }]);
    // oracle: options: AUTOEXTEND_SIZE takes no keyword
    fails("CREATE TABLE t (a INT) AUTOEXTEND_SIZE=comment", /Expected a size/);
    // oracle: keys: WITH PARSER takes no keyword
    fails("CREATE TABLE t (a TEXT, FULLTEXT (a) WITH PARSER comment)", /Expected a parser name/);
  });
});

describe("CREATE INDEX", () => {
  it("reads the whole form", () => {
    // oracle: create index: UNIQUE with a tail
    expect(tree("CREATE UNIQUE INDEX i USING HASH ON t (a) ALGORITHM=INPLACE LOCK=NONE")).toEqual({
      kind: "createIndex",
      type: "unique",
      name: "i",
      using: "hash",
      table: ["t"],
      parts: [{ column: "a" }],
      options: [],
      tail: [
        { kind: "algorithm", value: "inplace" },
        { kind: "lock", value: "none" },
      ],
    });
    // oracle: create index: LOCK first
    expect(tree("CREATE INDEX i ON t (a) LOCK SHARED ALGORITHM COPY")).toMatchObject({
      type: null,
      tail: [
        { kind: "lock", value: "shared" },
        { kind: "algorithm", value: "copy" },
      ],
    });
  });

  it("refuses what MySQL refuses", () => {
    // oracle: create index: one ALGORITHM
    fails("CREATE INDEX i ON t (a) ALGORITHM=INPLACE ALGORITHM=COPY", /found "algorithm"/);
    // oracle: create index: no option after ALGORITHM
    fails("CREATE INDEX i ON t (a) VISIBLE ALGORITHM=INPLACE COMMENT 'x'", /found "comment"/);
    // oracle: create index: no IF NOT EXISTS
    fails("CREATE INDEX IF NOT EXISTS i ON t (a)", /Expected an index name but found "if"/);
    // oracle: create index: a name is needed
    fails("CREATE INDEX ON t (a)", /Expected an index name but found "on"/);
    // oracle: create index: no WHERE
    fails("CREATE INDEX i ON t (a) WHERE a > 0", /found "where"/);
    // oracle: create index: no USING on FULLTEXT
    fails("CREATE FULLTEXT INDEX i USING BTREE ON t (a)", /Expected ON but found "using"/);
  });

  it("leaves unknown ALGORITHM and LOCK values to the server", () => {
    // oracle: check: unknown ALGORITHM
    expect(tree("CREATE INDEX i ON t (a) ALGORITHM=NOSUCH")).toMatchObject({
      tail: [{ kind: "algorithm", value: "nosuch" }],
    });
  });
});

describe("nesting depth", () => {
  it("parses a DEFAULT of 500 nested parentheses", () => {
    const deep = `${"(".repeat(500)}1${")".repeat(500)}`;
    expect(parse(`CREATE TABLE t (a INT DEFAULT (${deep}))`).kind).toBe("createTable");
  });

  it("parses a table of 1,000 columns", () => {
    const columns = Array.from({ length: 1000 }, (_, i) => `c${i} INT`).join(", ");
    expect((tree(`CREATE TABLE t (${columns})`) as { items: unknown[] }).items).toHaveLength(1000);
  });
});

describe("a word directly before a dot", () => {
  it("is a name", () => {
    // oracle: dots: a reserved word before a touching dot in CREATE TABLE
    expect((tree("CREATE TABLE select.t (a INT)") as { name: string[] }).name).toEqual(["select", "t"]);
  });
});

describe("a function word touching `(` where a name may stand", () => {
  // MySQL's scanner reads COUNT, NOW, SUM, … touching `(` (or spaced by whitespace alone under
  // IGNORE_SPACE) as a function token, never a name: every name that `(` may follow refuses it.
  const IGNORE_SPACE = ["IGNORE_SPACE"];
  it("is refused as CREATE TABLE's name, spaced, backticked or qualified forms aside", () => {
    // oracle: function words: CREATE TABLE's name touching (
    fails("CREATE TABLE count(a INT)", /Expected a table name but found "count"/);
    // oracle: function words: CREATE TABLE's name before a space and (
    expect(tree("CREATE TABLE count (a INT)")).toMatchObject({ name: ["count"] });
    // oracle: function words: CREATE TABLE's name before a space under IGNORE_SPACE
    fails("CREATE TABLE count (a INT)", /Expected a table name but found "count"/, IGNORE_SPACE);
    // oracle: function words: CREATE TABLE's backticked name
    expect(tree("CREATE TABLE `count`(a INT)")).toMatchObject({ name: ["count"] });
    // oracle: function words: CREATE TABLE's qualified name
    expect(tree("CREATE TABLE db.count(a INT)")).toMatchObject({ name: ["db", "count"] });
  });

  it("is refused as CREATE INDEX's table and as a key part before its length", () => {
    // oracle: function words: CREATE INDEX's table touching (
    fails("CREATE INDEX i ON count(a)", /Expected a table name but found "count"/);
    // oracle: function words: CREATE INDEX's table before a space and (
    expect(tree("CREATE INDEX i ON count (a)")).toMatchObject({ table: ["count"] });
    // oracle: function words: CREATE INDEX's table before a space under IGNORE_SPACE
    fails("CREATE INDEX i ON count (a)", /Expected a table name but found "count"/, IGNORE_SPACE);
    // oracle: function words: CREATE INDEX's key part touching its length
    fails(
      "CREATE INDEX i ON t (count(10))",
      /Expected a column name or an expression in parentheses but found "count"/,
    );
    // oracle: function words: CREATE INDEX's key part before a space and its length
    expect(tree("CREATE INDEX i ON t (count (10))")).toMatchObject({ parts: [{ column: "count", length: "10" }] });
    // oracle: function words: a key part touching its length
    fails("CREATE TABLE t (count CHAR(20), KEY (count(10)))", /found "count"/);
    // oracle: function words: a key part before a space and its length
    expect(key("KEY (count (10))")).toMatchObject({ parts: [{ column: "count", length: "10" }] });
    // oracle: function words: a backticked key part touching its length
    expect(key("KEY (`count`(10))")).toMatchObject({ parts: [{ column: "count", length: "10" }] });
    // oracle: function words: a key part before a space under IGNORE_SPACE
    fails("CREATE TABLE t (count CHAR(20), KEY (count (10)))", /found "count"/, IGNORE_SPACE);
  });

  it("is no key name", () => {
    for (const [text, note] of [
      ["KEY count(a)", "KEY"],
      ["INDEX sum(a)", "INDEX"],
      ["UNIQUE now(a)", "UNIQUE"],
      ["UNIQUE KEY now(a)", "UNIQUE KEY"],
      ["UNIQUE INDEX now(a)", "UNIQUE INDEX"],
      ["PRIMARY KEY count(a)", "PRIMARY KEY"],
      ["FULLTEXT now(a)", "FULLTEXT"],
      ["FULLTEXT KEY now(a)", "FULLTEXT KEY"],
      ["SPATIAL now(a)", "SPATIAL"],
      ["FOREIGN KEY max(a) REFERENCES u(a)", "FOREIGN KEY"],
      ["CONSTRAINT c FOREIGN KEY max(a) REFERENCES u(a)", "CONSTRAINT … FOREIGN KEY"],
    ]) {
      // oracle: function words: a key name touching ( (KEY)
      expect(() => key(text!), note).toThrow(/Expected "\(" but found "(count|sum|now|max)"/);
    }
    // oracle: function words: a key name before a space and (
    expect(key("KEY count (a)")).toMatchObject({ name: "count" });
    expect(key("SPATIAL now (a)")).toMatchObject({ name: "now" });
    expect(key("FOREIGN KEY max (a) REFERENCES u(a)")).toMatchObject({ name: "max" });
    // oracle: function words: a backticked key name touching (
    expect(key("KEY `count`(a)")).toMatchObject({ name: "count" });
    // oracle: function words: a key name before a space under IGNORE_SPACE
    fails("CREATE TABLE t (a INT, KEY count (a))", /Expected "\(" but found "count"/, IGNORE_SPACE);
    // No `(` follows a CHECK constraint's name: it stays a name.
    // oracle: function words: a CHECK constraint's name
    expect(key("CONSTRAINT count CHECK (a > 0)")).toMatchObject({ constraint: "count" });
  });

  it("is refused as REFERENCES's table, table-level and inline", () => {
    // oracle: function words: REFERENCES's table touching (
    fails("CREATE TABLE t (a INT, FOREIGN KEY (a) REFERENCES max(a))", /Expected a table name but found "max"/);
    // oracle: function words: an inline REFERENCES's table touching (
    fails("CREATE TABLE t (a INT REFERENCES count(a))", /Expected a table name but found "count"/);
    // oracle: function words: REFERENCES's table before a space and (
    expect(key("FOREIGN KEY (a) REFERENCES max (a)")).toMatchObject({ references: { table: ["max"] } });
    // oracle: function words: REFERENCES's qualified table
    expect(key("FOREIGN KEY (a) REFERENCES db.max(a)")).toMatchObject({
      references: { table: ["db", "max"] },
    });
    // oracle: function words: REFERENCES's table before a space under IGNORE_SPACE
    fails("CREATE TABLE t (a INT, FOREIGN KEY (a) REFERENCES max (a))", /found "max"/, IGNORE_SPACE);
  });
});
