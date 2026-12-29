// CREATE TABLE, ALTER TABLE and CREATE INDEX: trees, spans and messages, the
// statement boundary and recovery, and the expressions in them read by T3a's
// own layers. A test marked `// oracle: <note>` is confirmed by the row of
// table-rows.ts with that note, on SQL Server 2022 and 2019.

import { ParseError, stripSpans } from "@parser-kit/core";
import { describe, expect, it } from "vitest";
import { createSqlserverGrammar, type Expr, type Stmt } from "../../src/sqlserver/grammar";
import { createSqlserverPrinter } from "../../src/sqlserver/print";
import { TABLE_ROWS } from "./table-rows";
import { TABLE_PRINTER_CASES } from "./tables-corpus";

const grammar = createSqlserverGrammar();
const parse = (text: string): Stmt[] => grammar.statements.parse(text);
const tree = (text: string): unknown => stripSpans(parse(text));
const one = (text: string) => stripSpans(parse(text)[0]!) as unknown as Record<string, unknown>;
const message = (text: string): string => {
  try {
    parse(text);
  } catch (error) {
    if (error instanceof ParseError) return error.message;
    throw error;
  }
  throw new Error(`parsed: ${text}`);
};

describe("CREATE TABLE", () => {
  it("reads columns, their attribute head and free list, in source order", () => {
    // oracle: free: DEFAULT then NOT NULL
    expect(one("CREATE TABLE t (a int DEFAULT 0 NOT NULL)")).toEqual({
      kind: "createTable",
      name: ["t"],
      items: [
        {
          kind: "column",
          name: "a",
          type: { kind: "dataType", name: ["int"] },
          attributes: [
            { kind: "default", expr: { kind: "number", raw: "0" } },
            { kind: "nullability", notNull: true },
          ],
        },
      ],
      options: [],
    });
    // oracle: head: SPARSE then MASKED
    expect(one("CREATE TABLE t (a int SPARSE MASKED WITH (FUNCTION = 'default()'))").items).toEqual([
      {
        kind: "column",
        name: "a",
        type: { kind: "dataType", name: ["int"] },
        attributes: [{ kind: "sparse" }, { kind: "masked", function: "default()" }],
      },
    ]);
    // oracle: free: a named NULL
    expect(one("CREATE TABLE t (a int CONSTRAINT c NULL)").items).toMatchObject([
      { attributes: [{ kind: "nullability", name: "c", notNull: false }] },
    ]);
  });

  it("gives a DEFAULT the expression up to what can't continue it", () => {
    // oracle: head: COLLATE after DEFAULT is the default's
    expect(one("CREATE TABLE t (a varchar(10) DEFAULT 'x' COLLATE Latin1_General_BIN)").items).toMatchObject([
      { attributes: [{ kind: "default", expr: { kind: "collate", collation: "Latin1_General_BIN" } }] },
    ]);
    expect(one("CREATE TABLE t (a int DEFAULT 1 + 1 NOT NULL)").items).toMatchObject([
      { attributes: [{ kind: "default", expr: { kind: "binary", op: "+" } }, { kind: "nullability" }] },
    ]);
    // oracle: free: a DEFAULT that is a condition
    expect(message("CREATE TABLE t (a int DEFAULT 1 = 1)")).toMatch(/Expected/);
  });

  it("reads the head only in the servers' order, and by the type's (max)", () => {
    // oracle: head: COLLATE after NOT NULL
    expect(message("CREATE TABLE t (a varchar(10) NOT NULL COLLATE Latin1_General_BIN)")).toMatch(/Expected/);
    // oracle: head: FILESTREAM after a type without (max)
    expect(message("CREATE TABLE t (a int FILESTREAM)")).toBe(
      "FILESTREAM follows only a type with a (MAX) length (1:22)",
    );
    // oracle: head: GENERATED after a (max) type
    expect(message("CREATE TABLE t (a varbinary(max) GENERATED ALWAYS AS ROW START)")).toBe(
      "GENERATED ALWAYS doesn't follow a type with a (MAX) length (1:33)",
    );
    // oracle: head: GENERATED after SPARSE
    expect(message("CREATE TABLE t (a datetime2 SPARSE GENERATED ALWAYS AS ROW START)")).toMatch(/Expected/);
    // oracle: head: SPARSE then FILESTREAM
    expect(one("CREATE TABLE t (a varbinary(max) SPARSE FILESTREAM NULL)").items).toMatchObject([
      { attributes: [{ kind: "sparse" }, { kind: "filestream" }, { kind: "nullability" }] },
    ]);
  });

  it("reads IDENTITY's seed and increment as signed decimal literals only", () => {
    // oracle: free: signed seed and increment
    expect(one("CREATE TABLE t (a int IDENTITY(+1, - 1))").items).toMatchObject([
      { attributes: [{ kind: "identity", seed: "+1", increment: "-1" }] },
    ]);
    // oracle: free: IDENTITY with an exponent
    expect(message("CREATE TABLE t (a int IDENTITY(1e3, 1))")).toBe(
      "IDENTITY takes a whole or decimal number, not an exponent (1:34)",
    );
    // oracle: free: IDENTITY with an expression
    expect(message("CREATE TABLE t (a int IDENTITY(1 + 1, 1))")).toMatch(/Expected ","/);
  });

  it("refuses a column with no type, except one named timestamp", () => {
    // oracle: check: a column needs a type (173)
    expect(message("CREATE TABLE t (a)")).toBe(
      "Column a needs a data type (only a column named timestamp may leave it out) (1:16)",
    );
    // oracle: tables: a bracketed timestamp needs no type
    expect(one("CREATE TABLE t (a int, [timestamp])").items).toMatchObject([{}, { name: "timestamp", attributes: [] }]);
    expect((one("CREATE TABLE t (a int, [timestamp])").items as object[])[1]).not.toHaveProperty("type");
  });

  it("needs a column with a type, and takes a trailing comma", () => {
    // oracle: tables: no column with a type
    expect(message("CREATE TABLE t (a AS 1)")).toBe("A table needs a column with a data type (1:15)");
    // oracle: tables: a trailing comma
    expect(one("CREATE TABLE t (a int,)").items).toHaveLength(1);
  });

  it("reads table names of up to three parts, empty leading and middle ones kept", () => {
    // oracle: names: an empty schema
    expect(one("CREATE TABLE parser_kit_snapshot..t (a int)").name).toEqual(["parser_kit_snapshot", "", "t"]);
    // oracle: names: two empty leading parts
    expect(one("CREATE TABLE ..t (a int)").name).toEqual(["", "", "t"]);
    // oracle: check: a four-part table name (117)
    expect(message("CREATE TABLE a.b.c.d (a int)")).toBe("A table name has at most 3 parts (1:13)");
    // oracle: names: an empty last part
    expect(message("CREATE TABLE t. (a int)")).toMatch(/Expected a table name/);
  });

  it("limits a local temp table's name to 116 characters, bare or bracketed", () => {
    // oracle: names: a #temp table name of 116 characters, parsed
    expect(one(`CREATE TABLE #${"t".repeat(115)} (a int)`).name).toEqual([`#${"t".repeat(115)}`]);
    // oracle: names: a #temp table name of 117 characters, parsed
    expect(message(`CREATE TABLE #${"t".repeat(116)} (a int)`)).toBe(
      "A local temp table name has at most 116 characters (1:13)",
    );
    // oracle: names: a bracketed #temp table name of 117 characters
    expect(message(`CREATE TABLE [#${"t".repeat(116)}] (a int)`)).toBe(
      "A local temp table name has at most 116 characters (1:13)",
    );
    // oracle: names: a ##temp name of 128 characters, parsed
    expect(one(`CREATE TABLE ##${"t".repeat(126)} (a int)`).name).toHaveLength(1);
  });

  it("reads storage, then TEXTIMAGE_ON and FILESTREAM_ON in either order, then options", () => {
    // oracle: storage: FILESTREAM_ON before TEXTIMAGE_ON
    expect(one("CREATE TABLE t (a varbinary(max)) FILESTREAM_ON fs TEXTIMAGE_ON [PRIMARY]")).toMatchObject({
      filestreamOn: "fs",
      textImageOn: "PRIMARY",
    });
    // oracle: storage: ON a partition scheme
    expect(one("CREATE TABLE t (a int) ON ps(a)").on).toEqual({ kind: "storage", name: "ps", column: "a" });
    // oracle: check: TEXTIMAGE_ON twice (152)
    expect(message("CREATE TABLE t (a varchar(max)) TEXTIMAGE_ON [PRIMARY] TEXTIMAGE_ON [PRIMARY]")).toBe(
      "TEXTIMAGE_ON is written once (1:55)",
    );
    // oracle: storage: ON after WITH
    expect(message("CREATE TABLE t (a int) WITH (DATA_COMPRESSION = ROW) ON [PRIMARY]")).toMatch(
      /Expected ";" or the next statement/,
    );
  });

  it("reads CREATE TABLE's own options by name and value", () => {
    // oracle: options: SYSTEM_VERSIONING with every option
    expect(
      one(
        "CREATE TABLE t (a int) WITH (SYSTEM_VERSIONING = ON (HISTORY_TABLE = dbo.h, HISTORY_RETENTION_PERIOD = 6 MONTHS))",
      ).options,
    ).toEqual([
      {
        kind: "option",
        name: "SYSTEM_VERSIONING",
        value: { word: "ON" },
        options: [
          { kind: "option", name: "HISTORY_TABLE", value: { name: ["dbo", "h"] } },
          { kind: "option", name: "HISTORY_RETENTION_PERIOD", value: { number: "6", unit: "MONTHS" } },
        ],
      },
    ]);
    // oracle: options: an unknown table option
    expect(message("CREATE TABLE t (a int) WITH (FOO = BAR)")).toBe("Unknown option FOO (1:29)");
    // oracle: options: an unknown compression
    expect(message("CREATE TABLE t (a int) WITH (DATA_COMPRESSION = XYZ)")).toMatch(/Expected NONE, ROW, PAGE/);
  });

  it("refuses the forms later slices add, saying so", () => {
    // oracle: storage: a graph node table (pending: graph tables)
    expect(message("CREATE TABLE t (a int) AS NODE")).toBe("graph tables are not supported yet (1:23)");
    expect(message("CREATE XML INDEX ix ON t (a)")).toBe("CREATE XML INDEX is not supported yet (1:7)");
    // CREATE SCHEMA and T8's other kinds are objects.ts's (T8); SERVER ROLE still croaks.
    expect(message("CREATE SERVER ROLE r")).toBe("CREATE SERVER ROLE is not supported yet (1:7)");
    // T6b: CREATE OR ALTER of a kind it doesn't take is a plain syntax error, no longer "not supported yet".
    expect(message("CREATE OR ALTER TABLE t (a int)")).toBe(
      'Expected VIEW, PROCEDURE, FUNCTION or TRIGGER but found "table" (1:16)',
    );
    // oracle: alter: SWITCH comes later
    expect(message("ALTER TABLE t SWITCH TO u")).toBe("ALTER TABLE … SWITCH is not supported yet (1:14)");
  });
});

describe("constraints and inline indexes", () => {
  it("takes a column list, or none, on a column and in the item list alike", () => {
    // oracle: free: a column's PRIMARY KEY with a column list
    expect(one("CREATE TABLE t (a int PRIMARY KEY (a))").items).toMatchObject([
      { attributes: [{ kind: "primaryKey", columns: [{ name: "a" }] }] },
    ]);
    // oracle: constraints: a table PRIMARY KEY without columns
    expect((one("CREATE TABLE t (a int, PRIMARY KEY)").items as object[])[1]).toEqual({
      kind: "primaryKey",
      options: [],
    });
    // oracle: constraints: a table FOREIGN KEY without columns
    expect((one("CREATE TABLE t (a int, FOREIGN KEY REFERENCES u)").items as object[])[1]).toEqual({
      kind: "foreignKey",
      keyWords: true,
      table: ["u"],
      actions: [],
    });
  });

  it("refuses REFERENCES and DEFAULT in the item list, checks the servers make (142)", () => {
    // oracle: check: constraints: REFERENCES without FOREIGN KEY in the list (142)
    expect(message("CREATE TABLE t (a int, REFERENCES u (a))")).toBe(
      "A FOREIGN KEY in the item list is written FOREIGN KEY … REFERENCES (1:23)",
    );
    // oracle: check: constraints: a DEFAULT in the item list (142)
    expect(message("CREATE TABLE t (a int, CONSTRAINT d DEFAULT 0)")).toBe(
      "A DEFAULT stands on its column (ALTER TABLE … ADD DEFAULT takes FOR column) (1:45)",
    );
  });

  it("folds the legacy WITH, which differs by place", () => {
    // oracle: options: a key's legacy fill factor, then the next column
    expect(one("CREATE TABLE t (a int PRIMARY KEY WITH FILLFACTOR = 70, b int)").items).toMatchObject([
      { attributes: [{ kind: "primaryKey", options: [{ name: "FILLFACTOR", value: { number: "70" } }] }] },
      { kind: "column", name: "b" },
    ]);
    // oracle: create index: legacy options
    expect(one("CREATE INDEX ix ON t (a) WITH FILLFACTOR = 80, PAD_INDEX").options).toEqual([
      { kind: "option", name: "FILLFACTOR", value: { number: "80" } },
      { kind: "option", name: "PAD_INDEX", value: { word: "ON" } },
    ]);
    // oracle: check: options: a legacy ONLINE (153)
    expect(message("CREATE INDEX ix ON t (a) WITH ONLINE")).toMatch(/ONLINE takes the parenthesised form/);
    // oracle: check: options: a legacy PAD_INDEX with a value (153)
    expect(message("CREATE INDEX ix ON t (a) WITH PAD_INDEX = 1")).toMatch(/PAD_INDEX is written bare/);
    // oracle: options: an inline index's legacy WITH
    expect(message("CREATE TABLE t (a int INDEX ix WITH FILLFACTOR = 70, b int)")).toMatch(/Expected "\("/);
  });

  it("reads index options by shape, and the nested and DROP lists by name", () => {
    // oracle: options: ONLINE nests only WAIT_AT_LOW_PRIORITY
    expect(message("CREATE INDEX ix ON t (a) WITH (ONLINE = ON (MAXDOP = 1))")).toBe("Unknown option MAXDOP (1:44)");
    // oracle: options: an unknown DROP option
    expect(message("ALTER TABLE t DROP CONSTRAINT c WITH (FOO = 1)")).toBe("Unknown option FOO (1:38)");
    // oracle: options: a fill factor with an exponent
    expect(message("CREATE INDEX ix ON t (a) WITH (FILLFACTOR = 8e1)")).toMatch(/not an exponent/);
  });
});

describe("ALTER TABLE", () => {
  it("reads each action", () => {
    // oracle: alter: WITH CHECK CHECK CONSTRAINT ALL
    expect(one("ALTER TABLE t WITH CHECK CHECK CONSTRAINT ALL").action).toEqual({
      kind: "checkConstraints",
      with: "check",
      enable: true,
      names: "all",
    });
    // oracle: alter: ADD a named DEFAULT … FOR
    expect(one("ALTER TABLE t ADD CONSTRAINT df DEFAULT (0) FOR b").action).toEqual({
      kind: "add",
      items: [{ kind: "default", name: "df", expr: { kind: "number", raw: "0" }, for: "b" }],
    });
    // oracle: alter: DROP a constraint and columns
    expect(one("ALTER TABLE t DROP CONSTRAINT IF EXISTS ck, COLUMN a, b").action).toEqual({
      kind: "drop",
      items: [
        { kind: "dropConstraint", ifExists: true, names: ["ck"], options: [] },
        { kind: "dropColumn", names: ["a", "b"] },
      ],
    });
    // oracle: alter: DROP a bare name
    expect(one("ALTER TABLE t DROP b").action).toMatchObject({ items: [{ kind: "dropName", name: "b" }] });
    // oracle: alter: ADD MASKED
    expect(one("ALTER TABLE t ALTER COLUMN b ADD MASKED WITH (FUNCTION = 'default()')").action).toEqual({
      kind: "alterColumnProperty",
      name: "b",
      add: true,
      property: "masked",
      function: "default()",
    });
  });

  it("refuses what the servers' syntax doesn't take", () => {
    // oracle: alter: ADD COLUMN
    expect(message("ALTER TABLE t ADD COLUMN g int")).toBe("ADD takes no COLUMN keyword (1:18)");
    // oracle: check: alter: ADD DEFAULT without FOR (142)
    expect(message("ALTER TABLE t ADD DEFAULT 0")).toMatch(/Expected FOR/);
    // oracle: alter: WITH CHECK before DROP
    expect(message("ALTER TABLE t WITH CHECK DROP COLUMN a")).toMatch(/Expected ADD, CHECK CONSTRAINT/);
  });
});

describe("options, DROP items, HASH, reference actions and MASKED", () => {
  it("knows an option by its own name only", () => {
    // oracle: options: an option named like an object property
    expect(message("CREATE TABLE t (a int) WITH (constructor = x)")).toBe("Unknown option constructor (1:29)");
    // oracle: options: a SET option named like an object property
    expect(message("ALTER TABLE t SET (constructor = x)")).toBe("Unknown option constructor (1:19)");
  });

  it("gives DROP COLUMN's names no options: a name with them is a bare item", () => {
    // oracle: check: alter: DROP COLUMN takes no options (319)
    expect(message("ALTER TABLE t DROP COLUMN a WITH (ONLINE = ON)")).toMatch(/Expected ";" or the next statement/);
    // oracle: alter: a name with options after DROP COLUMN's first is a bare item, dropped as a column
    expect(one("ALTER TABLE t DROP COLUMN b, c WITH (ONLINE = OFF)").action).toMatchObject({
      items: [
        { kind: "dropColumn", names: ["b"] },
        { kind: "dropName", name: "c", options: [{ name: "ONLINE" }] },
      ],
    });
  });

  it("takes HASH only after NONCLUSTERED or alone, and each reference action once", () => {
    // oracle: indexes: HASH after CLUSTERED
    expect(message("CREATE TABLE t (a int, INDEX ix CLUSTERED HASH (a))")).toMatch(/Expected/);
    // oracle: free: ON UPDATE twice
    expect(message("CREATE TABLE t (a int, b int REFERENCES u ON UPDATE CASCADE ON UPDATE NO ACTION)")).toMatch(
      /ON UPDATE is written once/,
    );
  });

  it("needs ADD MASKED's function", () => {
    // oracle: alter: ADD MASKED without its function
    expect(message("ALTER TABLE t ALTER COLUMN c ADD MASKED")).toMatch(/Expected WITH/);
  });

  it("reads SET (FILESTREAM_ON = …) and names what it doesn't read yet", () => {
    // oracle: alter: SET FILESTREAM_ON a string
    expect(one("ALTER TABLE t SET (LOCK_ESCALATION = AUTO, FILESTREAM_ON = 'NULL')").action).toMatchObject({
      options: [{}, { name: "FILESTREAM_ON", value: { string: "NULL" } }],
    });
    // oracle: alter: SET REMOTE_DATA_ARCHIVE (Stretch Database)
    expect(message("ALTER TABLE t SET (REMOTE_DATA_ARCHIVE = ON (MIGRATION_STATE = PAUSED))")).toBe(
      "REMOTE_DATA_ARCHIVE (Stretch Database) is not supported yet (1:19)",
    );
    // oracle: create index: PRIMARY XML INDEX comes later
    expect(message("CREATE PRIMARY XML INDEX ix ON t (a)")).toBe("CREATE PRIMARY XML INDEX is not supported yet (1:7)");
  });
});

describe("IF EXISTS, filtered column indexes, one-option lists and ENCRYPTED", () => {
  it("takes IF EXISTS right after COLUMN or CONSTRAINT only", () => {
    // oracle: alter: IF EXISTS on a bare drop item
    expect(message("ALTER TABLE t DROP IF EXISTS a")).toMatch(/Expected a constraint or column name/);
    // oracle: alter: IF EXISTS inside DROP COLUMN's list
    expect(message("ALTER TABLE t DROP COLUMN a, IF EXISTS b")).toMatch(/Expected a constraint or column name/);
  });

  it("filters an inline column index, but gives it no INCLUDE", () => {
    // oracle: free: a filtered inline column index with options
    expect(one("CREATE TABLE t (a int INDEX ix NONCLUSTERED WHERE a > 0 WITH (FILLFACTOR = 80))").items).toMatchObject([
      { attributes: [{ kind: "index", where: { kind: "binary" }, options: [{ name: "FILLFACTOR" }] }] },
    ]);
    // oracle: free: an inline column index with INCLUDE
    expect(message("CREATE TABLE t (a int INDEX ix INCLUDE (a))")).toMatch(/Expected/);
  });

  it("reads one option in CHANGE_TRACKING's and ALTER COLUMN's lists", () => {
    // oracle: options: two ALTER COLUMN options
    expect(message("ALTER TABLE t ALTER COLUMN a int WITH (ONLINE = ON, ONLINE = OFF)")).toMatch(/Expected "\)"/);
    // oracle: options: two change tracking options
    expect(
      message("ALTER TABLE t ENABLE CHANGE_TRACKING WITH (TRACK_COLUMNS_UPDATED = ON, TRACK_COLUMNS_UPDATED = OFF)"),
    ).toMatch(/Expected "\)"/);
  });

  it("needs ENCRYPTED's three options", () => {
    // oracle: head: ENCRYPTED with one of its three options
    expect(message("CREATE TABLE t (a int ENCRYPTED WITH (COLUMN_ENCRYPTION_KEY = k))")).toBe(
      "ENCRYPTED names COLUMN_ENCRYPTION_KEY, ENCRYPTION_TYPE and ALGORITHM (1:22)",
    );
  });
});

describe("nested lists after ON, filegroups as strings, option signs, and period", () => {
  it("takes a fixed list's nested options after ON only", () => {
    // oracle: options: a nested list after OFF
    expect(message("ALTER TABLE t SET (SYSTEM_VERSIONING = OFF (HISTORY_TABLE = dbo.h))")).toMatch(/Expected "\)"/);
  });

  it("reads a filegroup or scheme written as a string as its name", () => {
    // oracle: storage: filegroups written as N and plain strings
    expect(one("CREATE TABLE t (a varchar(max)) ON N'PRIMARY' TEXTIMAGE_ON 'default'")).toMatchObject({
      on: { kind: "storage", name: "PRIMARY" },
      textImageOn: "default",
    });
    // oracle: storage: ON "default" under QUOTED_IDENTIFIER OFF is a string
    expect(
      stripSpans(
        createSqlserverGrammar(["QUOTED_IDENTIFIER_OFF"]).statements.parse('CREATE TABLE t (a int) ON "default"'),
      ),
    ).toMatchObject([{ on: { name: "default" } }]);
  });

  it("refuses the signs and fractions the servers' grammar refuses", () => {
    // oracle: options: a plus sign on a fill factor
    expect(message("CREATE INDEX i ON t (a) WITH (FILLFACTOR = +80)")).toMatch(/Expected a number/);
    // oracle: options: a negative MAX_DURATION
    expect(message("CREATE INDEX i ON t (a) WITH (MAX_DURATION = -1)")).toMatch(/Expected a number/);
    // oracle: options: a fractional MAXDOP in DROP's options
    expect(message("ALTER TABLE t DROP CONSTRAINT pk WITH (MAXDOP = 1.5)")).toMatch(/Expected a whole number/);
    // oracle: check: options: a negative MAXDOP (304)
    expect(one("CREATE INDEX i ON t (a) WITH (MAXDOP = -1)").options).toMatchObject([{ value: { number: "-1" } }]);
  });

  it("stops DROP COLUMN's list at PERIOD FOR SYSTEM_TIME, not at a column named period", () => {
    // oracle: alter: a column named period in DROP COLUMN's list
    const source = "ALTER TABLE t DROP COLUMN a, [period]";
    expect(one(source).action).toMatchObject({ items: [{ kind: "dropColumn", names: ["a", "period"] }] });
    const printed = createSqlserverPrinter().statements(parse(source));
    expect(tree(printed)).toEqual(tree(source));
  });
});

describe("empty filegroups, the wait list, and options written once", () => {
  it("refuses an empty string as a filegroup", () => {
    // oracle: storage: an empty string as a filegroup
    expect(message("CREATE TABLE t (a int) ON ''")).toBe("A filegroup or partition scheme name can't be empty (1:26)");
  });

  it("reads WAIT_AT_LOW_PRIORITY's two options, in order", () => {
    // oracle: options: a wait's options the other way round
    expect(
      message(
        "CREATE INDEX i ON t (a) WITH (ONLINE = ON (WAIT_AT_LOW_PRIORITY (ABORT_AFTER_WAIT = SELF, MAX_DURATION = 1)))",
      ),
    ).toMatch(/WAIT_AT_LOW_PRIORITY takes MAX_DURATION, then ABORT_AFTER_WAIT/);
  });

  it("refuses an option written twice where the servers do", () => {
    // oracle: options: MEMORY_OPTIMIZED twice
    expect(message("CREATE TABLE t (a int) WITH (MEMORY_OPTIMIZED = ON, MEMORY_OPTIMIZED = ON)")).toBe(
      "MEMORY_OPTIMIZED is written once (1:52)",
    );
    // oracle: options: LOCK_ESCALATION twice in SET
    expect(one("ALTER TABLE t SET (LOCK_ESCALATION = AUTO, LOCK_ESCALATION = TABLE)").action).toMatchObject({
      options: [{}, {}],
    });
  });
});

describe("INCLUDE and ORDER, typeless timestamps, DISABLE CHANGE_TRACKING", () => {
  it("takes INCLUDE after a column list, then ORDER, in both positions", () => {
    // oracle: indexes: a column's index with a column list and INCLUDE
    expect(one("CREATE TABLE t (a int, b int INDEX i (a) INCLUDE (b))").items).toMatchObject([
      {},
      { attributes: [{ kind: "index", columns: [{ name: "a" }], include: ["b"] }] },
    ]);
    // oracle: indexes: INCLUDE without a column list
    expect(message("CREATE TABLE t (a int, b int, INDEX i INCLUDE (b))")).toMatch(/Expected/);
    // oracle: check: create index: ORDER before INCLUDE (35342 on 2022)
    expect(one("CREATE NONCLUSTERED COLUMNSTORE INDEX i ON t (a) ORDER (a) INCLUDE (b)")).toMatchObject({
      order: ["a"],
      include: ["b"],
      orderFirst: true,
    });
    // oracle: indexes: ORDER before INCLUDE in the item list
    expect(message("CREATE TABLE t (a int, b int, INDEX i (a) ORDER (a) INCLUDE (b))")).toMatch(/Expected/);
  });

  it("gives a typeless timestamp the free list only", () => {
    // oracle: tables: a typeless timestamp takes no COLLATE
    expect(message("CREATE TABLE t (timestamp COLLATE Latin1_General_BIN)")).toMatch(/Expected/);
  });

  it("gives DISABLE CHANGE_TRACKING no options", () => {
    // oracle: alter: DISABLE CHANGE_TRACKING takes no options
    expect(message("ALTER TABLE t DISABLE CHANGE_TRACKING WITH (TRACK_COLUMNS_UPDATED = ON)")).toMatch(/Expected/);
  });
});

describe("a filtered index's WHERE", () => {
  it("takes comparisons, IS [NOT] NULL, IN and IS [NOT] DISTINCT FROM, joined by AND", () => {
    // oracle: filter: AND-joined comparisons, IS NULL and IN, parenthesised
    expect(
      one("CREATE INDEX i ON t (a) WHERE ((a > 1)) AND (b = 2) AND c IS NULL AND a IN (1, 2) AND a !> 5").where,
    ).toMatchObject({ kind: "binary", op: "and" });
    // oracle: filter: OR in parentheses
    expect(message("CREATE INDEX i ON t (a) WHERE (a > 1 OR b < 2)")).toMatch(
      /A filtered index's WHERE takes comparisons, IS \[NOT\] NULL and IN, joined by AND/,
    );
    // oracle: filter: NOT IN
    expect(message("CREATE INDEX i ON t (a) WHERE a NOT IN (1, 2)")).toMatch(/A filtered index's WHERE/);
    // oracle: filter: OR on a column's index
    expect(message("CREATE TABLE t (a int INDEX i WHERE a > 0 OR a < -5)")).toMatch(/A filtered index's WHERE/);
  });
});

describe("index option values, and names with an empty leading part", () => {
  it("takes the value words each known index option takes", () => {
    // oracle: options: PAD_INDEX takes ON or OFF
    expect(message("CREATE INDEX i ON t (a) WITH (PAD_INDEX = FOO)")).toMatch(/Expected ON, OFF/);
    // oracle: options: FILLFACTOR takes a number
    expect(message("CREATE INDEX i ON t (a) WITH (FILLFACTOR = ON)")).toMatch(/Expected/);
    // oracle: options: an unknown index option with a word
    expect(message("CREATE INDEX i ON t (a) WITH (FOO = BAR)")).toMatch(/Expected ON, OFF or a number/);
    // oracle: check: options: PAD_INDEX = 1 (153)
    expect(one("CREATE INDEX i ON t (a) WITH (PAD_INDEX = 1)").options).toMatchObject([{ value: { number: "1" } }]);
    // oracle: options: IGNORE_DUP_KEY takes ON or OFF only
    expect(message("CREATE INDEX i ON t (a) WITH (IGNORE_DUP_KEY = 1)")).toMatch(/Expected ON, OFF/);
    // oracle: check: options: an unknown index option with a signed number (155)
    expect(one("CREATE INDEX i ON t (a) WITH (FOO = -1)").options).toMatchObject([{ value: { number: "-1" } }]);
    // oracle: check: options: an unknown index option with ON (155)
    expect(one("CREATE INDEX i ON t (a) WITH (FOO = ON)").options).toMatchObject([
      { name: "FOO", value: { word: "ON" } },
    ]);
  });

  it("reads partition bounds as expressions, and WAIT_AT_LOW_PRIORITY after ONLINE = OFF", () => {
    // oracle: options: partition bounds as expressions
    expect(
      one("CREATE INDEX i ON t (a) WITH (DATA_COMPRESSION = PAGE ON PARTITIONS (1 + 1, '3'))").options,
    ).toMatchObject([
      { partitions: [{ from: { kind: "binary", op: "+" } }, { from: { kind: "string", value: "3" } }] },
    ]);
    // oracle: check: options: WAIT_AT_LOW_PRIORITY after ONLINE = OFF (155)
    expect(
      one(
        "CREATE INDEX i ON t (a) WITH (ONLINE = OFF (WAIT_AT_LOW_PRIORITY (MAX_DURATION = 1, ABORT_AFTER_WAIT = NONE)))",
      ).options,
    ).toMatchObject([{ value: { word: "OFF" }, options: [{ name: "WAIT_AT_LOW_PRIORITY" }] }]);
  });

  it("reads a history table or ledger view whose name starts with a dot", () => {
    // oracle: check: options: a history table with an empty leading part (13539)
    expect(one("CREATE TABLE t (a int) WITH (SYSTEM_VERSIONING = ON (HISTORY_TABLE = .h))").options).toMatchObject([
      { options: [{ value: { name: ["", "h"] } }] },
    ]);
  });
});

describe("the statement boundary and recovery", () => {
  it("ends a table statement where the next statement's first word stands", () => {
    // oracle: tables: a SELECT after a table, no semicolon
    expect(parse("CREATE TABLE t (a int) SELECT 1").map((s) => s.kind)).toEqual(["createTable", "select"]);
    // oracle: alter: ALTER COLUMN then another ALTER, no semicolon
    expect(
      parse("ALTER TABLE t ALTER COLUMN c varchar(20) NULL ALTER TABLE t DROP COLUMN b").map((s) => s.kind),
    ).toEqual(["alterTable", "alterTable"]);
  });

  it("recovers at CREATE and ALTER, and inside ALTER TABLE at ALTER COLUMN (a second error, accepted)", () => {
    const report = grammar.statements.diagnose("CREATE TABLE t (a int,, b int) CREATE TABLE u (a int)");
    expect(report.errors.map((e) => e.message)).toEqual(['Expected a column name but found "," (1:22)']);
    expect(report.ast?.map((s) => s.kind)).toEqual(["createTable"]);
    // The `alter` sync point is a token: it also stops at ALTER COLUMN inside the statement.
    const inner = grammar.statements.diagnose("ALTER TABLE t WITH FOO ALTER COLUMN a int");
    expect(inner.errors).toHaveLength(2);
  });
});

/** Every expression and condition in a table statement's tree, with whether it is a condition. */
const expressionsIn = (value: unknown, out: { node: Expr; condition: boolean }[] = []) => {
  if (Array.isArray(value)) for (const v of value) expressionsIn(v, out);
  else if (value !== null && typeof value === "object") {
    const node = value as Record<string, unknown>;
    if (node.kind === "default" || node.kind === "computedColumn")
      out.push({ node: node.expr as Expr, condition: false });
    if (node.kind === "check") out.push({ node: node.condition as Expr, condition: true });
    if (node.kind === "option" && Array.isArray(node.partitions)) {
      for (const r of node.partitions as { from: Expr; to?: Expr }[]) {
        out.push({ node: r.from, condition: false });
        if (r.to !== undefined) out.push({ node: r.to, condition: false });
      }
    }
    if ((node.kind === "index" || node.kind === "createIndex") && node.where !== undefined)
      out.push({ node: node.where as Expr, condition: true });
    for (const [key, v] of Object.entries(node))
      if (key !== "expr" && key !== "condition" && key !== "where" && key !== "partitions") expressionsIn(v, out);
  }
  return out;
};

const slice = (text: string, span: { start: { row: number; col: number }; end: { row: number; col: number } }) => {
  const lines = text.split("\n");
  const offset = (p: { row: number; col: number }) =>
    lines.slice(0, p.row - 1).reduce((n, line) => n + line.length + 1, 0) + p.col;
  return text.slice(offset(span.start), offset(span.end));
};

describe("expressions in table statements", () => {
  it("are read by T3a's own layers: the same text gives the same tree through the expression and condition rules", () => {
    const sources = [
      ...TABLE_PRINTER_CASES,
      ...TABLE_ROWS.flatMap((row) => ("stmt" in row && row.expect === "accepted" && !row.modes ? [row.stmt] : [])),
    ];
    let compared = 0;
    const failures: string[] = [];
    for (const source of sources) {
      for (const { node, condition } of expressionsIn(parse(source))) {
        const text = slice(source, node.span);
        const alone = (condition ? grammar.condition : grammar.expression).parse(text);
        compared++;
        if (JSON.stringify(stripSpans(alone)) !== JSON.stringify(stripSpans(node))) failures.push(`${source}: ${text}`);
      }
    }
    expect(failures).toEqual([]);
    expect(compared).toBeGreaterThan(50);
  });

  it("are refused in a scalar position as the expression rule refuses them", () => {
    // A DEFAULT is a scalar: a condition there is refused, as `expression` refuses it.
    expect(() => grammar.expression.parse("1 = 1")).toThrow(ParseError);
    expect(message("CREATE TABLE t (a int DEFAULT (1 = 1))")).toMatch(/condition can't be a value/);
    expect(tree("CREATE TABLE t (b int, a AS IIF(b > 0, 1, 0))")).toMatchObject([
      { items: [{}, { kind: "computedColumn", expr: { kind: "iif" } }] },
    ]);
  });
});
