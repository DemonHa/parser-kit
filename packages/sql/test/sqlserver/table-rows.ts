// The SQL Server oracle's CREATE TABLE, ALTER TABLE and CREATE INDEX rows
// (T4): mostly `stmt` rows, sent as written, whose `expect` is what the parser
// does, held to SQL Server 2022 and 2019 by the union rule
// (acceptance.test.ts). A row with an `invalid` answer names the check in its
// note (`check: …`). The catalog-snapshot check (oracle.test.ts) creates every
// accepted row's tables from the row and from its printed form, after its
// `setup:`, and compares the two catalogs; `snapshot:` names why a row isn't
// created (FILESTREAM is the parse-only list: SQL Server on Linux has none).
//
// Each statement text appears once per mode list: `setup:` isn't part of the
// golden's key, so a row that needs another setup varies a name.

import type { OracleMode, SqlRow, StmtRow } from "./oracle-corpus";

/** The tool lexer's reading under the default mode (oracle-corpus.ts imports this file, so no `lexes` from there). */
const lexes = (...tokens: string[]) => ({ DEFAULT: { tokens } });

type More = Partial<StmtRow>;
const ok = (stmt: string, note: string, more: More = {}): StmtRow => ({ stmt, expect: "accepted", note, ...more });
const no = (stmt: string, note: string, more: More = {}): StmtRow => ({ stmt, expect: "rejected", note, ...more });
/** Refused by a check the servers make while building the table: the parser leaves it to them. */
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

// --- setups ---

/** A filegroup and its file. */
const FILEGROUP = (name: string): string[] => [
  `ALTER DATABASE CURRENT ADD FILEGROUP ${name}`,
  `ALTER DATABASE CURRENT ADD FILE (NAME = ${name}_file, FILENAME = '{path}{db}_${name}.ndf') TO FILEGROUP ${name}`,
];
/** A memory-optimized data filegroup and its container. */
const MEMORY = [
  "ALTER DATABASE CURRENT ADD FILEGROUP mo CONTAINS MEMORY_OPTIMIZED_DATA",
  "ALTER DATABASE CURRENT ADD FILE (NAME = mo_file, FILENAME = '{path}{db}_mo') TO FILEGROUP mo",
];
/** A partition function and scheme `ps` over int. */
const SCHEME = [
  "CREATE PARTITION FUNCTION pf (int) AS RANGE LEFT FOR VALUES (10, 20)",
  "CREATE PARTITION SCHEME ps AS PARTITION pf ALL TO ([PRIMARY])",
];
/** A referenced table `u`. */
const U = "CREATE TABLE u (a int PRIMARY KEY, b int NOT NULL UNIQUE)";
/** A table `t` for ALTER TABLE and CREATE INDEX. */
const T =
  "CREATE TABLE t (a int NOT NULL, b int NULL, c varchar(10) NULL, d datetime2 NULL, e uniqueidentifier NOT NULL DEFAULT NEWID(), f varbinary(max) NULL)";
/** A column master key and a column encryption key `cek`, with dummy values (nothing is encrypted). */
const KEYS = [
  "CREATE COLUMN MASTER KEY cmk WITH (KEY_STORE_PROVIDER_NAME = 'MSSQL_CERTIFICATE_STORE', KEY_PATH = 'CurrentUser/My/0000000000000000000000000000000000000000')",
  `CREATE COLUMN ENCRYPTION KEY cek WITH VALUES (COLUMN_MASTER_KEY = cmk, ALGORITHM = 'RSA_OAEP', ENCRYPTED_VALUE = 0x01${"6E".repeat(300)})`,
];
const AE = "COLUMN_ENCRYPTION_KEY = cek, ENCRYPTION_TYPE = DETERMINISTIC, ALGORITHM = 'AEAD_AES_256_CBC_HMAC_SHA_256'";
const TEMPORAL =
  "a int PRIMARY KEY, s datetime2 GENERATED ALWAYS AS ROW START NOT NULL, e datetime2 GENERATED ALWAYS AS ROW END NOT NULL, PERIOD FOR SYSTEM_TIME (s, e)";
const FILESTREAM = "FILESTREAM";
/** QUOTED_IDENTIFIER OFF refuses filtered and computed-column indexes when they are created (1934). */
const QI_INDEX: Partial<Record<OracleMode, string>> = {
  QUOTED_IDENTIFIER_OFF: "1934: filtered and computed-column indexes need QUOTED_IDENTIFIER ON",
};
const BOTH: OracleMode[] = ["DEFAULT", "QUOTED_IDENTIFIER_OFF"];

export const TABLE_ROWS: (StmtRow | SqlRow)[] = [
  // --- statements and the statement boundary ---
  ok("CREATE TABLE t (a int)", "tables: a plain table"),
  ok("CREATE TABLE t (a int);", "tables: a trailing semicolon"),
  ok("CREATE TABLE t (a int) CREATE TABLE u (a int)", "tables: two statements with no semicolon"),
  ok("CREATE TABLE t (a int) SELECT 1", "tables: a SELECT after a table, no semicolon"),
  ok("CREATE TABLE t (a int) ALTER TABLE t ADD b int", "tables: ALTER TABLE after CREATE TABLE, no semicolon"),
  ok("SELECT 1 CREATE TABLE t (a int)", "tables: CREATE TABLE after a SELECT, no semicolon"),
  ok("CREATE TABLE t (a int,)", "tables: a trailing comma"),
  no("CREATE TABLE t ()", "tables: an empty list", { errors: [102] }),
  no("CREATE TABLE t (a int,,)", "tables: two trailing commas"),
  no("CREATE TABLE t", "tables: no list"),
  no("CREATE TABLE t (a AS 1)", "tables: no column with a type", { errors: [102] }),
  no("CREATE TABLE t (a AS 1, CONSTRAINT c CHECK (1 = 1))", "tables: only a computed column and a constraint"),
  ok("CREATE TABLE t (a AS 1, b int)", "tables: a computed column first"),
  ok("CREATE TABLE t (CONSTRAINT c CHECK (a > 0), a int)", "tables: a constraint before the columns"),
  ok(
    "CREATE TABLE t (PERIOD FOR SYSTEM_TIME (s, e), a int PRIMARY KEY, s datetime2 GENERATED ALWAYS AS ROW START NOT NULL, e datetime2 GENERATED ALWAYS AS ROW END NOT NULL)",
    "tables: the period first",
  ),
  refused("CREATE TABLE t (a)", "a column needs a type (173)", [173]),
  refused("CREATE TABLE t (rowversion)", "rowversion isn't the nameless column (173)", [173]),
  ok("CREATE TABLE t (timestamp)", "tables: a column named timestamp needs no type"),
  ok("CREATE TABLE t (a int, TIMESTAMP)", "tables: a column named TIMESTAMP needs no type"),
  ok("CREATE TABLE t (a int, [timestamp])", "tables: a bracketed timestamp needs no type"),
  ok("CREATE TABLE t (timestamp NOT NULL, a int)", "tables: a typeless timestamp with NOT NULL"),
  ok("CREATE TABLE t (timestamp CONSTRAINT c UNIQUE)", "tables: a typeless timestamp with a constraint"),
  ok("CREATE TABLE t (timestamp timestamp)", "tables: a column named timestamp of type timestamp"),
  ok("CREATE TABLE t (a int, timestamp DEFAULT 0)", "tables: a typeless timestamp with a default", {
    snapshot: "1755: a timestamp column takes no default",
  }),

  ok(
    "CREATE INDEX ix ON t (a) WHERE a > 0 CREATE INDEX ix2 ON t (b)",
    "tables: a statement after a filtered index, no semicolon",
    {
      setup: T,
      snapshot: QI_INDEX,
      modes: BOTH,
    },
  ),
  ok(
    "ALTER TABLE t ADD DEFAULT 1 + 1 FOR b ALTER TABLE t ADD c2 int",
    "tables: a statement after ADD DEFAULT … FOR, no semicolon",
    {
      setup: T,
    },
  ),
  ok("CREATE TABLE t (a int CHECK (a > 0)) SELECT 1", "tables: a SELECT after a CHECK, no semicolon"),
  ok("CREATE TABLE t (a int DEFAULT 1) SELECT 1", "tables: a SELECT after a DEFAULT, no semicolon"),
  ok(
    "CREATE INDEX ix ON t (a) WITH FILLFACTOR = 80 SELECT 1",
    "tables: a SELECT after a legacy fill factor, no semicolon",
    {
      setup: T,
    },
  ),

  // --- names ---
  ok("CREATE TABLE dbo.t (a int)", "names: a two-part table name"),
  ok("CREATE TABLE parser_kit_snapshot.dbo.t (a int)", "names: a three-part table name"),
  refused("CREATE TABLE a.b.c.d (a int)", "a four-part table name (117)", [117]),
  ok("CREATE TABLE parser_kit_snapshot..t (a int)", "names: an empty schema"),
  ok("CREATE TABLE .t (a int)", "names: an empty leading part"),
  ok("CREATE TABLE ..t (a int)", "names: two empty leading parts"),
  ok("CREATE TABLE .dbo.t (a int)", "names: an empty database"),
  no("CREATE TABLE t. (a int)", "names: an empty last part"),
  ok("CREATE TABLE #t (a int, CONSTRAINT pk PRIMARY KEY (a))", "names: a #temp table"),
  ok("CREATE TABLE ##t (a int)", "names: a ##temp table"),
  ok("CREATE TABLE dbo.#t2 (a int)", "names: a qualified #temp table"),
  ok("CREATE TABLE tempdb..#t3 (a int)", "names: a #temp table in tempdb with an empty schema"),
  ok(`CREATE TABLE #${"t".repeat(115)} (a int)`, "names: a #temp table name of 116 characters, parsed"),
  no(`CREATE TABLE #${"t".repeat(116)} (a int)`, "names: a #temp table name of 117 characters, parsed", {
    errors: [193],
  }),
  ok(`CREATE TABLE [#${"t".repeat(115)}] (a int)`, "names: a bracketed #temp table name of 116 characters"),
  no(`CREATE TABLE [#${"t".repeat(116)}] (a int)`, "names: a bracketed #temp table name of 117 characters", {
    errors: [193],
  }),
  ok(`CREATE TABLE ##${"t".repeat(126)} (a int)`, "names: a ##temp name of 128 characters, parsed"),
  no(`CREATE TABLE [##${"t".repeat(127)}] (a int)`, "names: a ##temp name of 129 characters, parsed", {
    errors: [103],
  }),
  no("CREATE TABLE @t (a int)", "names: a variable is no table name", { errors: [102] }),
  ok('CREATE TABLE "t" (a int)', "names: a quoted table name under QUOTED_IDENTIFIER ON", { modes: ["DEFAULT"] }),
  no('CREATE TABLE "t" (a int)', "names: a quoted table name under QUOTED_IDENTIFIER OFF is a string", {
    modes: ["QUOTED_IDENTIFIER_OFF"],
  }),
  ok(
    "CREATE TABLE [select] ([from] int, [a b] int, [1e3] int, [x]]y] int, [a.b] int, ['q'] int)",
    "names: bracketed reserved words and odd names",
  ),
  ok('CREATE TABLE t ("x" int)', "names: a quoted column name", { modes: ["DEFAULT"] }),
  ok(
    "CREATE TABLE t (status int, period int, start int, hidden int, masked int, sparse int, filestream int, persisted int, generated int, encrypted int, columnstore int, include int, hash int)",
    "names: non-reserved attribute words as column names",
  ),
  ok("CREATE TABLE t (a sparse)", "names: a type named sparse", { setup: "CREATE TYPE sparse FROM int" }),
  ok("CREATE TABLE t (a dbo.MyType)", "names: a qualified user type", { setup: "CREATE TYPE dbo.MyType FROM int" }),
  refused("CREATE TABLE t (a db..x)", "a type name with an empty part (117)", [117]),
  ok("CREATE TABLE t (a int, CONSTRAINT [primary] PRIMARY KEY (a))", "names: a bracketed reserved constraint name"),
  ok("CREATE TABLE t (a int CONSTRAINT period PRIMARY KEY)", "names: a non-reserved word as a constraint name"),
  ok("CREATE TABLE t (a int, INDEX hash (a))", "names: an index named hash"),
  ok("CREATE TABLE t (a int, INDEX [index] (a))", "names: an index named index"),
  ok(
    "CREATE TABLE t (a int, b int, INDEX ix (a, [b]) INCLUDE ([include]), [include] int)",
    "names: a column named include",
  ),

  // --- types ---
  ok(
    "CREATE TABLE t (a nvarchar(max), b varbinary(MAX), c decimal(10, 2), d datetime2(7), e rowversion, f uniqueidentifier, g sql_variant, h xml, i hierarchyid, j geography, k float(53), l national character varying(20), m double precision, n char varying(5))",
    "types: column types",
  ),
  ok("CREATE TABLE t (a xml(CONTENT s))", "types: a typed xml column", {
    setup:
      'CREATE XML SCHEMA COLLECTION s AS N\'<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema"><xs:element name="e" type="xs:int"/></xs:schema>\'',
  }),
  no("CREATE TABLE t (a char(max))", "types: char takes no MAX length"),

  // --- column attributes: the head ---
  ok("CREATE TABLE t (a varchar(10) COLLATE Latin1_General_BIN NOT NULL)", "head: COLLATE"),
  no("CREATE TABLE t (a varchar(10) NOT NULL COLLATE Latin1_General_BIN)", "head: COLLATE after NOT NULL", {
    errors: [156],
  }),
  ok(
    "CREATE TABLE t (a varchar(10) DEFAULT 'x' COLLATE Latin1_General_BIN)",
    "head: COLLATE after DEFAULT is the default's",
  ),
  check("CREATE TABLE t (a varchar(10) COLLATE x)", "head: an unknown collation (448)", { errors: [448] }),
  no('CREATE TABLE t (a varchar(10) COLLATE "x")', "head: a quoted collation", { errors: [102] }),
  no("CREATE TABLE t (a varchar(10) COLLATE x COLLATE y)", "head: COLLATE twice"),
  ok("CREATE TABLE t (a int SPARSE NULL)", "head: SPARSE"),
  ok("CREATE TABLE t (a varchar(10) COLLATE Latin1_General_BIN SPARSE NULL)", "head: COLLATE then SPARSE"),
  no("CREATE TABLE t (a varchar(10) SPARSE COLLATE Latin1_General_BIN)", "head: SPARSE then COLLATE"),
  no("CREATE TABLE t (a int NULL SPARSE)", "head: SPARSE after NULL", { errors: [102] }),
  no("CREATE TABLE t (a int SPARSE SPARSE)", "head: SPARSE twice"),
  ok("CREATE TABLE t (a varbinary(max) FILESTREAM NULL)", "head: FILESTREAM", { snapshot: FILESTREAM }),
  ok("CREATE TABLE t (a varbinary(max) FILESTREAM SPARSE NULL)", "head: FILESTREAM then SPARSE", {
    snapshot: FILESTREAM,
  }),
  ok("CREATE TABLE t (a varbinary(max) SPARSE FILESTREAM NULL)", "head: SPARSE then FILESTREAM", {
    snapshot: FILESTREAM,
  }),
  ok("CREATE TABLE t (a varbinary(max) COLLATE Latin1_General_BIN FILESTREAM)", "head: COLLATE then FILESTREAM", {
    snapshot: FILESTREAM,
  }),
  no("CREATE TABLE t (a varbinary(max) FILESTREAM COLLATE Latin1_General_BIN)", "head: FILESTREAM then COLLATE"),
  no("CREATE TABLE t (a int FILESTREAM)", "head: FILESTREAM after a type without (max)", { errors: [102] }),
  no("CREATE TABLE t (a varbinary(10) FILESTREAM)", "head: FILESTREAM after varbinary(10)", { errors: [102] }),
  check("CREATE TABLE t (a nvarchar(max) FILESTREAM)", "head: FILESTREAM on nvarchar(max) (5508)", { errors: [5508] }),
  ok("CREATE TABLE t (a [varbinary](max) FILESTREAM)", "head: FILESTREAM after a bracketed varbinary(max)", {
    snapshot: FILESTREAM,
  }),
  ok("CREATE TABLE t (a int MASKED WITH (FUNCTION = 'default()') NULL)", "head: MASKED"),
  ok("CREATE TABLE t (a varchar(10) MASKED WITH (FUNCTION = N'partial(1,\"x\",0)'))", "head: MASKED with an N string"),
  ok("CREATE TABLE t (a int SPARSE MASKED WITH (FUNCTION = 'default()'))", "head: SPARSE then MASKED"),
  no("CREATE TABLE t (a int MASKED WITH (FUNCTION = 'default()') SPARSE)", "head: MASKED then SPARSE"),
  no("CREATE TABLE t (a int NULL MASKED WITH (FUNCTION = 'default()'))", "head: MASKED after NULL"),
  ok("CREATE TABLE t (a int MASKED WITH (FUNCTION = 'nope()'))", "head: an unknown masking function passes the parse", {
    snapshot: "16002: an unknown masking function is refused when the table is built",
  }),
  ok(
    'CREATE TABLE t (a int MASKED WITH (FUNCTION = "default()"))',
    "head: a masking function in double quotes under QUOTED_IDENTIFIER OFF",
    {
      modes: ["QUOTED_IDENTIFIER_OFF"],
    },
  ),
  no(
    'CREATE TABLE t (b int MASKED WITH (FUNCTION = "default()"))',
    "head: a masking function in double quotes under QUOTED_IDENTIFIER ON",
  ),
  ok(
    "CREATE TABLE t (a datetime2 GENERATED ALWAYS AS ROW START HIDDEN NOT NULL, b datetime2 GENERATED ALWAYS AS ROW END NOT NULL, PERIOD FOR SYSTEM_TIME (a, b), c int PRIMARY KEY) WITH (SYSTEM_VERSIONING = ON (HISTORY_TABLE = dbo.h, DATA_CONSISTENCY_CHECK = ON))",
    "head: GENERATED ALWAYS AS ROW, a temporal table",
  ),
  ok(
    "CREATE TABLE t (c int PRIMARY KEY, a datetime2 GENERATED ALWAYS AS ROW START NOT NULL, b datetime2 GENERATED ALWAYS AS ROW END NOT NULL, PERIOD FOR SYSTEM_TIME (a, b)) WITH (SYSTEM_VERSIONING = ON)",
    "head: a temporal table with a default history table",
  ),
  ok(
    "CREATE TABLE t (a bigint GENERATED ALWAYS AS TRANSACTION_ID START HIDDEN NOT NULL, b bigint GENERATED ALWAYS AS SEQUENCE_NUMBER START HIDDEN NOT NULL, c int) WITH (LEDGER = ON (APPEND_ONLY = ON))",
    "head: GENERATED ALWAYS AS TRANSACTION_ID (2022)",
    {
      only: "2022",
      errors2019: [102, 319],
    },
  ),
  no("CREATE TABLE t (a varbinary(max) GENERATED ALWAYS AS ROW START)", "head: GENERATED after a (max) type", {
    errors: [102],
  }),
  no("CREATE TABLE t (a datetime2 NOT NULL GENERATED ALWAYS AS ROW START)", "head: GENERATED after NOT NULL", {
    errors: [102],
  }),
  no("CREATE TABLE t (a datetime2 SPARSE GENERATED ALWAYS AS ROW START)", "head: GENERATED after SPARSE"),
  no("CREATE TABLE t (a datetime2 GENERATED ALWAYS AS ROW START HIDDEN HIDDEN)", "head: HIDDEN twice", {
    errors: [102],
  }),
  no("CREATE TABLE t (a datetime2 GENERATED ALWAYS AS ROW MIDDLE)", "head: GENERATED … MIDDLE"),
  ok(`CREATE TABLE t (a int ENCRYPTED WITH (${AE}) NULL)`, "head: ENCRYPTED", { setup: KEYS }),
  ok(`CREATE TABLE t (a int SPARSE ENCRYPTED WITH (${AE}))`, "head: SPARSE then ENCRYPTED", {
    setup: KEYS,
  }),
  no(`CREATE TABLE t (a int NULL ENCRYPTED WITH (${AE}))`, "head: ENCRYPTED after NULL"),
  no(`CREATE TABLE t (a varbinary(max) FILESTREAM ENCRYPTED WITH (${AE}))`, "head: FILESTREAM then ENCRYPTED"),

  // --- column attributes: the free list ---
  ok("CREATE TABLE t (a int NULL NOT NULL)", "free: NULL then NOT NULL", {
    snapshot: "8150: multiple NULL constraints",
  }),
  ok("CREATE TABLE t (a int DEFAULT 0 NOT NULL)", "free: DEFAULT then NOT NULL"),
  ok("CREATE TABLE t (a int NOT NULL DEFAULT (0))", "free: NOT NULL then DEFAULT"),
  ok("CREATE TABLE t (a int CONSTRAINT df DEFAULT 0)", "free: a named DEFAULT"),
  ok(
    "CREATE TABLE t (a int DEFAULT -1, b int DEFAULT 1 + 1, c varchar(10) DEFAULT N'x', d datetime2 DEFAULT SYSDATETIME(), e int DEFAULT NULL, f money DEFAULT $1.5)",
    "free: DEFAULT expressions",
  ),
  ok("CREATE TABLE t (a int DEFAULT NEXT VALUE FOR s)", "free: DEFAULT NEXT VALUE FOR", {
    setup: "CREATE SEQUENCE s",
  }),
  check("CREATE TABLE t (a int DEFAULT a)", "free: a DEFAULT naming a column (128)", { errors: [128] }),
  check("CREATE TABLE t (a int DEFAULT @x)", "free: a DEFAULT naming a variable (137)", { errors: [137] }),
  no("CREATE TABLE t (a int DEFAULT 1 = 1)", "free: a DEFAULT that is a condition"),
  no("CREATE TABLE t (a int DEFAULT)", "free: DEFAULT with no value"),
  no("CREATE TABLE t (a int DEFAULT 0 WITH VALUES)", "free: DEFAULT … WITH VALUES in CREATE TABLE", { errors: [156] }),
  ok("CREATE TABLE t (a int CONSTRAINT c NULL)", "free: a named NULL"),
  ok(
    "CREATE TABLE t (a int CONSTRAINT c NOT NULL CONSTRAINT d DEFAULT 0)",
    "free: a named NOT NULL and a named DEFAULT",
  ),
  no("CREATE TABLE t (a int CONSTRAINT c)", "free: CONSTRAINT with nothing after it", { errors: [102] }),
  no("CREATE TABLE t (a int CONSTRAINT c IDENTITY)", "free: a named IDENTITY"),
  ok("CREATE TABLE t (a int IDENTITY)", "free: IDENTITY"),
  ok("CREATE TABLE t (a int IDENTITY(1, 1) NOT NULL PRIMARY KEY CLUSTERED)", "free: IDENTITY(1, 1)"),
  ok("CREATE TABLE t (a int IDENTITY(-5, 2))", "free: a negative seed"),
  ok("CREATE TABLE t (a int IDENTITY(+1, - 1))", "free: signed seed and increment"),
  ok("CREATE TABLE t (a decimal(10, 0) IDENTITY(1., .5))", "free: decimal seed and increment", {
    snapshot: "2753: an IDENTITY increment is a whole number",
  }),
  ok("CREATE TABLE t (a int IDENTITY(1, 1) NOT FOR REPLICATION)", "free: IDENTITY NOT FOR REPLICATION"),
  no("CREATE TABLE t (a int IDENTITY(1))", "free: IDENTITY with one argument", { errors: [102] }),
  no("CREATE TABLE t (a int IDENTITY(1 + 1, 1))", "free: IDENTITY with an expression", { errors: [102] }),
  no("CREATE TABLE t (a int IDENTITY(1e3, 1))", "free: IDENTITY with an exponent", { errors: [102] }),
  no("CREATE TABLE t (a int IDENTITY((1), 1))", "free: IDENTITY with a parenthesised seed", { errors: [102] }),
  no("CREATE TABLE t (a int IDENTITY($1, 1))", "free: IDENTITY with money", { errors: [102] }),
  no("CREATE TABLE t (a int IDENTITY(@x, 1))", "free: IDENTITY with a variable", { errors: [102] }),
  no("CREATE TABLE t (a int NOT FOR REPLICATION)", "free: NOT FOR REPLICATION alone"),
  no("CREATE TABLE t (a int NULL NOT FOR REPLICATION)", "free: NOT FOR REPLICATION after NULL"),
  ok("CREATE TABLE t (a uniqueidentifier ROWGUIDCOL NOT NULL UNIQUE DEFAULT NEWID())", "free: ROWGUIDCOL"),
  no("CREATE TABLE t (a uniqueidentifier CONSTRAINT c ROWGUIDCOL)", "free: a named ROWGUIDCOL"),
  ok("CREATE TABLE t (a int PRIMARY KEY)", "free: PRIMARY KEY"),
  ok(
    "CREATE TABLE t (a int CONSTRAINT pk PRIMARY KEY NONCLUSTERED WITH FILLFACTOR = 80 ON [PRIMARY])",
    "free: a named PRIMARY KEY with the legacy fill factor and ON",
  ),
  ok("CREATE TABLE t (a int PRIMARY KEY WITH (FILLFACTOR = 80, PAD_INDEX = ON))", "free: PRIMARY KEY WITH (…)"),
  ok("CREATE TABLE t (a int UNIQUE CLUSTERED, b int)", "free: UNIQUE CLUSTERED"),
  ok("CREATE TABLE t (a int PRIMARY KEY (a))", "free: a column's PRIMARY KEY with a column list"),
  check("CREATE TABLE t (a int PRIMARY KEY WITH (ONLINE = ON))", "free: ONLINE in a key's options (155)", {
    errors: [155],
  }),
  ok("CREATE TABLE t (a int PRIMARY KEY WITH (DATA_COMPRESSION = PAGE))", "free: DATA_COMPRESSION in a key's options"),
  check(
    "CREATE TABLE t (a int PRIMARY KEY WITH (BUCKET_COUNT = 64))",
    "free: BUCKET_COUNT on a disk table's key (10790)",
    {
      errors: [10790],
    },
  ),
  ok("CREATE TABLE t (a int REFERENCES u)", "free: REFERENCES", { setup: U }),
  ok("CREATE TABLE t (a int FOREIGN KEY REFERENCES u (a))", "free: FOREIGN KEY REFERENCES", { setup: U }),
  ok(
    "CREATE TABLE t (a int REFERENCES u (a) ON DELETE SET NULL ON UPDATE SET DEFAULT NOT FOR REPLICATION)",
    "free: REFERENCES with actions",
    { setup: U },
  ),
  ok(
    "CREATE TABLE t (a int REFERENCES u ON UPDATE NO ACTION ON DELETE CASCADE)",
    "free: REFERENCES with actions the other way round",
    { setup: U },
  ),
  no("CREATE TABLE t (a int REFERENCES u ON DELETE RESTRICT)", "free: RESTRICT isn't an action", { errors: [156] }),
  ok("CREATE TABLE t (a int FOREIGN KEY (a) REFERENCES u)", "free: a column's FOREIGN KEY with a column list", {
    setup: U,
  }),
  ok("CREATE TABLE t (a int REFERENCES parser_kit_snapshot..u)", "free: REFERENCES with an empty schema", { setup: U }),
  ok("CREATE TABLE t (a int CHECK (a > 0))", "free: CHECK"),
  ok(
    "CREATE TABLE t (a int CONSTRAINT ck CHECK NOT FOR REPLICATION (a > 0 AND a < 10))",
    "free: a named CHECK NOT FOR REPLICATION",
  ),
  refused("CREATE TABLE t (a int CHECK (a))", "free: a CHECK that is a value (4145, T3a's check)", [4145]),
  no("CREATE TABLE t (a int CHECK a > 0)", "free: a CHECK without parentheses"),
  ok("CREATE TABLE t (a int INDEX ix)", "free: an inline column index"),
  ok(
    "CREATE TABLE t (a int INDEX ix NONCLUSTERED WITH (FILLFACTOR = 80) ON [PRIMARY])",
    "free: an inline column index with options",
  ),
  ok("CREATE TABLE t (a int INDEX ix (a))", "free: an inline column index with a column list"),
  ok("CREATE TABLE t (a int NOT NULL PRIMARY KEY CHECK (a > 0) UNIQUE DEFAULT 1 INDEX ix)", "free: many attributes", {
    snapshot: "8151 and 10793: the column's keys and index conflict when the table is built",
  }),
  ok("CREATE TABLE t (a int PRIMARY KEY PRIMARY KEY)", "free: PRIMARY KEY twice", {
    snapshot: "8148 and 8110: two primary keys",
  }),

  // --- computed columns ---
  ok("CREATE TABLE t (b int, a AS b + 1)", "computed: a computed column"),
  ok("CREATE TABLE t (b int, a AS (b + 1) PERSISTED)", "computed: PERSISTED"),
  ok("CREATE TABLE t (b int, a AS b PERSISTED NOT NULL)", "computed: PERSISTED NOT NULL"),
  ok("CREATE TABLE t (b int, a AS b PERSISTED NOT NULL PRIMARY KEY)", "computed: PERSISTED NOT NULL PRIMARY KEY"),
  ok("CREATE TABLE t (b int, a AS 1 CONSTRAINT c UNIQUE)", "computed: a named UNIQUE"),
  ok("CREATE TABLE t (b varchar(10), a AS b COLLATE Latin1_General_BIN)", "computed: COLLATE is the expression's"),
  check("CREATE TABLE t (b int, a AS 1 NOT NULL)", "computed: NOT NULL without PERSISTED (8183)", { errors: [8183] }),
  check("CREATE TABLE t (b int, a AS 1 NULL)", "computed: NULL (8183)", { errors: [8183] }),
  check("CREATE TABLE t (b int, a AS 1 DEFAULT 1)", "computed: a DEFAULT (8183)", { errors: [8183] }),
  check("CREATE TABLE t (b int, a AS 1 CHECK (a > 0))", "computed: a CHECK (8183)", { errors: [8183] }),
  check("CREATE TABLE t (b int, a AS 1 IDENTITY)", "computed: IDENTITY (8183)", { errors: [8183] }),
  no("CREATE TABLE t (b int, a AS)", "computed: no expression"),
  no("CREATE TABLE t (b int, a AS b = 1)", "computed: a condition"),
  ok("CREATE TABLE t (b int, a AS IIF(b > 0, 1, 0))", "computed: IIF"),
  ok(
    "CREATE TABLE t (b int, a AS CAST(b AS bigint) * 2 PERSISTED, INDEX ix (a))",
    "computed: an index on a computed column",
    {
      snapshot: QI_INDEX,
      modes: BOTH,
    },
  ),

  // --- table constraints ---
  ok(
    "CREATE TABLE t (a int, b int, CONSTRAINT pk PRIMARY KEY NONCLUSTERED (a DESC, b ASC) WITH (FILLFACTOR = 90) ON [PRIMARY])",
    "constraints: a PRIMARY KEY",
  ),
  ok(
    "CREATE TABLE t (a int, PRIMARY KEY (a) WITH FILLFACTOR = 80 ON [PRIMARY])",
    "constraints: a PRIMARY KEY with the legacy fill factor",
  ),
  ok("CREATE TABLE t (a int, UNIQUE (a))", "constraints: UNIQUE"),
  ok(
    "CREATE TABLE t (a int NOT NULL, CONSTRAINT u UNIQUE CLUSTERED (a) WITH (IGNORE_DUP_KEY = ON))",
    "constraints: UNIQUE CLUSTERED with options",
  ),
  ok("CREATE TABLE t (a int, PRIMARY KEY)", "constraints: a table PRIMARY KEY without columns", {
    snapshot: "8135: a key in the item list names its columns when the table is built",
  }),
  no("CREATE TABLE t (a int, PRIMARY KEY ())", "constraints: an empty key column list"),
  ok(
    "CREATE TABLE t (a int, b int, CONSTRAINT fk FOREIGN KEY (a, b) REFERENCES u (a, b) ON DELETE CASCADE ON UPDATE CASCADE)",
    "constraints: a two-column FOREIGN KEY",
    {
      setup: "CREATE TABLE u (a int, b int, PRIMARY KEY (a, b))",
    },
  ),
  ok("CREATE TABLE t (a int, FOREIGN KEY (a) REFERENCES u)", "constraints: a FOREIGN KEY without referenced columns", {
    setup: U,
  }),
  ok(
    "CREATE TABLE t (a int, FOREIGN KEY (a) REFERENCES u (a) NOT FOR REPLICATION)",
    "constraints: FOREIGN KEY NOT FOR REPLICATION",
    {
      setup: U,
    },
  ),
  ok("CREATE TABLE t (a int, FOREIGN KEY REFERENCES u)", "constraints: a table FOREIGN KEY without columns", {
    snapshot: "1774: a FOREIGN KEY in the item list names its columns when the table is built",
    setup: U,
  }),
  refused(
    "CREATE TABLE t (a int, REFERENCES u (a))",
    "constraints: REFERENCES without FOREIGN KEY in the list (142)",
    [142],
  ),
  ok("CREATE TABLE t (a int, CONSTRAINT ck CHECK NOT FOR REPLICATION (a > 0))", "constraints: a CHECK"),
  no("CREATE TABLE t (a int, DEFAULT 0 FOR a)", "constraints: DEFAULT … FOR in CREATE TABLE"),
  refused("CREATE TABLE t (a int, CONSTRAINT d DEFAULT 0)", "constraints: a DEFAULT in the item list (142)", [142]),
  {
    sql: "CREATE TABLE t (a int DEFAULT (SELECT 1))",
    expect: "invalid",
    errors: [1046],
    lexer: lexes(
      "ident CREATE",
      "ident TABLE",
      "ident t",
      "punc (",
      "ident a",
      "ident int",
      "ident DEFAULT",
      "punc (",
      "ident SELECT",
      "number 1",
      "punc )",
      "punc )",
    ),
    note: "pending T5: check: a subquery in a DEFAULT (1046)",
  },
  {
    sql: "CREATE TABLE t (a int CHECK (a IN (SELECT 1)))",
    expect: "invalid",
    errors: [1046],
    lexer: lexes(
      "ident CREATE",
      "ident TABLE",
      "ident t",
      "punc (",
      "ident a",
      "ident int",
      "ident CHECK",
      "punc (",
      "ident a",
      "ident IN",
      "punc (",
      "ident SELECT",
      "number 1",
      "punc )",
      "punc )",
      "punc )",
    ),
    note: "pending T5: check: a subquery in a CHECK (1046)",
  },

  // --- inline indexes ---
  ok(
    "CREATE TABLE t (a int, b int, INDEX ix UNIQUE NONCLUSTERED (a) INCLUDE (b) WHERE a > 0 WITH (FILLFACTOR = 80) ON [PRIMARY])",
    "indexes: an inline index with every part",
    {
      snapshot: QI_INDEX,
      modes: BOTH,
    },
  ),
  ok("CREATE TABLE t (a int, INDEX ix CLUSTERED (a DESC))", "indexes: an inline clustered index"),
  ok("CREATE TABLE t (a int, INDEX ix CLUSTERED COLUMNSTORE)", "indexes: an inline clustered columnstore index"),
  ok(
    "CREATE TABLE t (a int, b int, INDEX ix NONCLUSTERED COLUMNSTORE (a, b))",
    "indexes: an inline nonclustered columnstore index",
  ),
  ok("CREATE TABLE t (a int, INDEX ix)", "indexes: an inline table index without columns", {
    snapshot: "8135: an index in the item list names its columns when the table is built",
  }),
  no("CREATE TABLE t (a int, INDEX ix (a) WHERE a > 0 INCLUDE (a))", "indexes: WHERE before INCLUDE"),
  no("CREATE TABLE t (a int, INDEX (a))", "indexes: an inline index without a name"),

  // --- storage and the clauses after the list ---
  ok("CREATE TABLE t (a int) ON [PRIMARY]", "storage: ON [PRIMARY]"),
  ok(
    "CREATE TABLE t (a varchar(max)) ON [PRIMARY] TEXTIMAGE_ON [PRIMARY]",
    "storage: ON and TEXTIMAGE_ON, as SSMS writes them",
  ),
  ok("CREATE TABLE t (a int) ON fg2", "storage: ON a filegroup", { setup: FILEGROUP("fg2") }),
  ok("CREATE TABLE t (a varchar(max)) ON fg2 TEXTIMAGE_ON fg3", "storage: ON and TEXTIMAGE_ON filegroups", {
    setup: [...FILEGROUP("fg2"), ...FILEGROUP("fg3")],
  }),
  ok(
    "CREATE TABLE t (a int, b varchar(max), CONSTRAINT pk PRIMARY KEY (a) ON fg2) ON fg3",
    "storage: a key on its own filegroup",
    {
      setup: [...FILEGROUP("fg2"), ...FILEGROUP("fg3")],
    },
  ),
  ok("CREATE TABLE t (a int) ON ps(a)", "storage: ON a partition scheme", { setup: SCHEME }),
  ok(
    "CREATE TABLE t (a int, INDEX ix (a) ON ps(a)) ON ps(a) WITH (DATA_COMPRESSION = PAGE ON PARTITIONS (1, 2 TO 3))",
    "storage: partitions and their compression",
    {
      setup: SCHEME,
    },
  ),
  ok('CREATE TABLE t (a int) ON "default"', 'storage: ON "default"', { modes: ["DEFAULT"] }),
  ok("CREATE TABLE t (a int) ON [default]", "storage: ON [default]", { modes: BOTH }),
  no("CREATE TABLE t (a int) ON default", "storage: ON default bare", { errors: [156] }),
  ok("CREATE TABLE t (a varchar(max)) TEXTIMAGE_ON [default]", "storage: TEXTIMAGE_ON [default]"),
  ok("CREATE TABLE t (a varbinary(max)) FILESTREAM_ON fs", "storage: FILESTREAM_ON", { snapshot: FILESTREAM }),
  ok(
    "CREATE TABLE t (a varbinary(max)) FILESTREAM_ON fs TEXTIMAGE_ON [PRIMARY]",
    "storage: FILESTREAM_ON before TEXTIMAGE_ON",
    {
      snapshot: FILESTREAM,
    },
  ),
  ok(
    "CREATE TABLE t (a int) ON [PRIMARY] TEXTIMAGE_ON [PRIMARY] FILESTREAM_ON fs WITH (DATA_COMPRESSION = ROW)",
    "storage: every clause in order",
    {
      snapshot: FILESTREAM,
    },
  ),
  refused(
    "CREATE TABLE t (a varchar(max)) TEXTIMAGE_ON [PRIMARY] TEXTIMAGE_ON [PRIMARY]",
    "TEXTIMAGE_ON twice (152)",
    [152],
  ),
  no("CREATE TABLE t (a int) TEXTIMAGE_ON [PRIMARY] ON [PRIMARY]", "storage: ON after TEXTIMAGE_ON", { errors: [156] }),
  no("CREATE TABLE t (a int) ON [PRIMARY] ON [PRIMARY]", "storage: ON twice", { errors: [156] }),
  no("CREATE TABLE t (a int) WITH (DATA_COMPRESSION = ROW) ON [PRIMARY]", "storage: ON after WITH", { errors: [156] }),
  no("CREATE TABLE t (a int) ON ps()", "storage: a partition scheme without a column"),
  ok("CREATE TABLE t (a int) AS NODE", "storage: a graph node table (pending: graph tables)", {
    expect: "rejected",
    strict: "graph tables (AS NODE / AS EDGE) come in a post-ship slice",
  }),

  // --- table options ---
  ok("CREATE TABLE t (a int) WITH (DATA_COMPRESSION = PAGE)", "options: DATA_COMPRESSION"),
  ok("CREATE TABLE t (a int) WITH (data_compression = row)", "options: lower case"),
  ok("CREATE TABLE t (a int) WITH (DATA_COMPRESSION = ROW, DATA_COMPRESSION = PAGE)", "options: an option twice", {
    snapshot: "7711: DATA_COMPRESSION written twice",
  }),
  check(
    "CREATE TABLE t (a int) WITH (DATA_COMPRESSION = COLUMNSTORE_ARCHIVE)",
    "options: COLUMNSTORE_ARCHIVE on a rowstore (10798)",
    {
      errors: [10798],
    },
  ),
  no("CREATE TABLE t (a int) WITH (DATA_COMPRESSION = XYZ)", "options: an unknown compression", { errors: [102] }),
  no("CREATE TABLE t (a int) WITH (DATA_COMPRESSION = 'ROW')", "options: a string value", { errors: [102] }),
  no("CREATE TABLE t (a int) WITH (DATA_COMPRESSION = [ROW])", "options: a bracketed value", { errors: [102] }),
  no("CREATE TABLE t (a int) WITH ([DATA_COMPRESSION] = ROW)", "options: a bracketed name", { errors: [102] }),
  no("CREATE TABLE t (a int) WITH (FOO = BAR)", "options: an unknown table option", { errors: [102] }),
  no("CREATE TABLE t (a int) WITH (FILLFACTOR = 80)", "options: FILLFACTOR on a table", { errors: [156] }),
  no("CREATE TABLE t (a int) WITH (LOCK_ESCALATION = AUTO)", "options: LOCK_ESCALATION in CREATE TABLE", {
    errors: [102],
  }),
  no("CREATE TABLE t (a int) WITH FOO", "options: no parentheses", { errors: [102] }),
  no("CREATE TABLE t (a int) WITH ()", "options: an empty list"),
  refused(
    "CREATE TABLE t (a int) WITH (DATA_COMPRESSION = ROW) WITH (DATA_COMPRESSION = ROW)",
    "a second WITH starts a statement that needs a semicolon before it (319)",
    [319],
  ),
  ok(
    "CREATE TABLE t (a int) WITH (DATA_COMPRESSION = NONE ON PARTITIONS (1))",
    "options: ON PARTITIONS on an unpartitioned table",
    { snapshot: "7729: ON PARTITIONS needs a partitioned table" },
  ),
  ok("CREATE TABLE t (a xml) WITH (XML_COMPRESSION = ON)", "options: XML_COMPRESSION (2022)", {
    only: "2022",
    errors2019: [102],
  }),
  ok(
    `CREATE TABLE t (${TEMPORAL}) WITH (SYSTEM_VERSIONING = ON (HISTORY_TABLE = dbo.t_history, DATA_CONSISTENCY_CHECK = OFF, HISTORY_RETENTION_PERIOD = 6 MONTHS))`,
    "options: SYSTEM_VERSIONING with every option",
  ),
  ok(
    `CREATE TABLE t2 (${TEMPORAL}) WITH (SYSTEM_VERSIONING = ON (HISTORY_RETENTION_PERIOD = INFINITE))`,
    "options: an infinite retention period",
  ),
  ok(
    `CREATE TABLE t3 (${TEMPORAL}) WITH (SYSTEM_VERSIONING = ON (HISTORY_RETENTION_PERIOD = 1 YEAR))`,
    "options: a retention period of one year",
  ),
  check(
    "CREATE TABLE t (a int) WITH (SYSTEM_VERSIONING = ON (HISTORY_RETENTION_PERIOD = 1 FORTNIGHT))",
    "options: an unknown unit (13744)",
    {
      errors: [13744],
      expect: "rejected",
      parserCheck: true,
    },
  ),
  no("CREATE TABLE t (a int) WITH (SYSTEM_VERSIONING = ON ())", "options: an empty versioning list", { errors: [102] }),
  ok("CREATE TABLE t (a int) WITH (SYSTEM_VERSIONING = OFF)", "options: SYSTEM_VERSIONING = OFF"),
  check("CREATE TABLE t (a int) WITH (SYSTEM_VERSIONING = ON)", "options: SYSTEM_VERSIONING without a period (13510)", {
    snapshot: "13510: SYSTEM_VERSIONING needs a period",
  }),
  ok(
    "CREATE TABLE t (a int NOT NULL PRIMARY KEY NONCLUSTERED HASH WITH (BUCKET_COUNT = 64)) WITH (MEMORY_OPTIMIZED = ON, DURABILITY = SCHEMA_ONLY)",
    "options: a memory-optimized table",
    {
      setup: MEMORY,
    },
  ),
  ok(
    "CREATE TABLE t (a int NOT NULL PRIMARY KEY NONCLUSTERED, b int, INDEX ix HASH (b) WITH (BUCKET_COUNT = 128)) WITH (MEMORY_OPTIMIZED = ON, DURABILITY = SCHEMA_AND_DATA)",
    "options: a hash index on a memory-optimized table",
    {
      setup: MEMORY,
    },
  ),
  ok("CREATE TABLE t (a int) WITH (LEDGER = ON)", "options: LEDGER (2022)", {
    only: "2022",
    errors2019: [102],
    snapshot: "37349: LEDGER = ON needs SYSTEM_VERSIONING = ON or APPEND_ONLY = ON",
  }),
  ok(
    "CREATE TABLE t (a int) WITH (LEDGER = ON (LEDGER_VIEW = dbo.v (TRANSACTION_ID_COLUMN_NAME = x), APPEND_ONLY = OFF), SYSTEM_VERSIONING = ON)",
    "options: LEDGER with a view (2022)",
    {
      only: "2022",
      errors2019: [102],
    },
  ),
  check(
    "CREATE TABLE t (a int) WITH (FILETABLE_DIRECTORY = 'x')",
    "options: a FileTable option on a plain table (33411)",
    {
      expect: "rejected",
      parserCheck: true,
      errors: [33411],
    },
  ),

  // --- option lists by context ---
  ok(
    "CREATE TABLE t (a int PRIMARY KEY WITH FILLFACTOR = 70, b int)",
    "options: a key's legacy fill factor, then the next column",
  ),
  check(
    "CREATE TABLE t (a int PRIMARY KEY WITH FILLFACTOR = 70, PAD_INDEX, b int)",
    "options: a key's legacy WITH takes FILLFACTOR alone (173)",
    {
      errors: [173],
      expect: "rejected",
      parserCheck: true,
    },
  ),
  no("CREATE TABLE t (a int PRIMARY KEY WITH PAD_INDEX)", "options: a key's legacy WITH without FILLFACTOR", {
    errors: [102],
  }),
  no("CREATE TABLE t (a int INDEX ix WITH FILLFACTOR = 70, b int)", "options: an inline index's legacy WITH", {
    errors: [156],
  }),
  no("CREATE TABLE t (a int, INDEX ix (a) WITH FILLFACTOR = 70)", "options: a table index's legacy WITH", {
    errors: [156],
  }),
  ok(
    "ALTER TABLE t ADD CONSTRAINT pk PRIMARY KEY (a) WITH FILLFACTOR = 70, g int",
    "options: ADD a key with the legacy fill factor, then a column",
    {
      setup: T,
    },
  ),
  ok(
    "CREATE INDEX ix ON t (a) WITH FILLFACTOR = 70 ON [PRIMARY]",
    "options: CREATE INDEX's legacy fill factor, then ON",
    { setup: T },
  ),
  no("CREATE INDEX ix ON t (a) WITH FILLFACTOR = 70, PAD_INDEX = ON", "options: a legacy option with a word value", {
    errors: [156],
  }),
  no("CREATE INDEX ix ON t (a) WITH DATA_COMPRESSION = PAGE", "options: a legacy DATA_COMPRESSION", { errors: [102] }),
  ok(
    "CREATE INDEX ix ON t (a) WITH SORT_IN_TEMPDB, IGNORE_DUP_KEY, STATISTICS_NORECOMPUTE, DROP_EXISTING",
    "options: legacy bare options",
    {
      setup: T,
      snapshot: "7999: DROP_EXISTING finds no index named ix",
    },
  ),
  refused(
    "CREATE INDEX ix ON t (a) WITH MAXDOP = 1",
    "options: a legacy option the legacy list doesn't take (153)",
    [153],
  ),
  refused("CREATE INDEX ix ON t (a) WITH PAD_INDEX = 1", "options: a legacy PAD_INDEX with a value (153)", [153]),
  no("CREATE INDEX ix ON t (a) WITH FILLFACTOR", "options: a legacy FILLFACTOR without its value", { errors: [102] }),
  refused("CREATE INDEX ix ON t (a) WITH ONLINE", "options: a legacy ONLINE (153)", [153]),
  no("CREATE INDEX ix ON t (a) WITH (ONLINE = [ON])", "options: an index option's bracketed value", { errors: [102] }),
  no("CREATE INDEX ix ON t (a) WITH ([ONLINE] = ON)", "options: a bracketed index option name", { errors: [102] }),
  check("CREATE INDEX ix ON t (a) WITH (FILLFACTOR = 80.5)", "options: a decimal fill factor (1080)", {
    errors: [1080],
  }),
  no("CREATE INDEX ix ON t (a) WITH (FILLFACTOR = $5)", "options: a money fill factor", { errors: [102] }),
  no("CREATE INDEX ix ON t (a) WITH (FILLFACTOR = 0x5)", "options: a binary fill factor", { errors: [102] }),
  no("CREATE INDEX ix ON t (a) WITH (FILLFACTOR = 8e1)", "options: a fill factor with an exponent", { errors: [102] }),
  no("CREATE INDEX ix ON t (a) WITH (ONLINE = ON (MAXDOP = 1))", "options: ONLINE nests only WAIT_AT_LOW_PRIORITY", {
    errors: [102],
  }),
  no("CREATE INDEX ix ON t (a) WITH (ONLINE = dbo.x)", "options: a qualified index option value", { errors: [102] }),
  no(
    "CREATE INDEX ix ON t (a) WITH (WAIT_AT_LOW_PRIORITY (MAX_DURATION = 1 MINUTES, ABORT_AFTER_WAIT = SELF))",
    "options: WAIT_AT_LOW_PRIORITY alone in an index's options",
    { errors: [102] },
  ),
  no("CREATE INDEX ix ON t (a) WITH (MOVE TO [PRIMARY])", "options: MOVE TO in an index's options", { errors: [102] }),
  ok(
    `CREATE TABLE t (a int ENCRYPTED WITH (COLUMN_ENCRYPTION_KEY = [cek], ENCRYPTION_TYPE = RANDOMIZED, ALGORITHM = N'AEAD_AES_256_CBC_HMAC_SHA_256'))`,
    "options: ENCRYPTED with a bracketed key and an N string",
    { setup: KEYS },
  ),
  ok(
    `CREATE TABLE t (a int ENCRYPTED WITH (ALGORITHM = 'AEAD_AES_256_CBC_HMAC_SHA_256', ENCRYPTION_TYPE = DETERMINISTIC, COLUMN_ENCRYPTION_KEY = cek))`,
    "options: ENCRYPTED's options in another order",
    { setup: KEYS },
  ),
  no(
    `CREATE TABLE t (a int ENCRYPTED WITH (COLUMN_ENCRYPTION_KEY = dbo.cek, ENCRYPTION_TYPE = DETERMINISTIC, ALGORITHM = 'x'))`,
    "options: a qualified column encryption key",
    { errors: [102] },
  ),
  no(
    `CREATE TABLE t (a int ENCRYPTED WITH (COLUMN_ENCRYPTION_KEY = cek, ENCRYPTION_TYPE = [DETERMINISTIC], ALGORITHM = 'x'))`,
    "options: a bracketed encryption type",
    { errors: [102] },
  ),
  no("CREATE TABLE t (a int ENCRYPTED WITH (FOO = cek))", "options: an unknown ENCRYPTED option", { errors: [102] }),
  ok(
    `CREATE TABLE t (${TEMPORAL}) WITH (SYSTEM_VERSIONING = ON (HISTORY_TABLE = [dbo].[t history]))`,
    "options: a bracketed history table",
  ),
  no("CREATE TABLE t (a int) WITH (SYSTEM_VERSIONING = ON (FOO = 1))", "options: an unknown versioning option", {
    errors: [102],
  }),
  no("ALTER TABLE t SET (LOCK_ESCALATION = [AUTO])", "options: a bracketed LOCK_ESCALATION", { errors: [102] }),
  no("ALTER TABLE t SET (FOO = AUTO)", "options: an unknown SET option", { errors: [102] }),
  no("ALTER TABLE t SET (LOCK_ESCALATION = 1)", "options: a number for LOCK_ESCALATION", { errors: [102] }),
  ok("ALTER TABLE t SET (LOCK_ESCALATION = DISABLE)", "options: LOCK_ESCALATION = DISABLE", { setup: T }),
  no("ALTER TABLE t ENABLE CHANGE_TRACKING WITH (FOO = ON)", "options: an unknown change tracking option", {
    errors: [102],
  }),
  no("ALTER TABLE t ALTER COLUMN a int WITH (MAXDOP = 1)", "options: MAXDOP in ALTER COLUMN", { errors: [102] }),
  no("ALTER TABLE t ALTER COLUMN a int WITH (FOO = 1)", "options: an unknown ALTER COLUMN option", {
    errors: [155, 102],
  }),
  no("ALTER TABLE t DROP CONSTRAINT c WITH (FOO = 1)", "options: an unknown DROP option", { errors: [155, 102] }),
  no("ALTER TABLE t DROP CONSTRAINT c WITH (PAD_INDEX = ON)", "options: PAD_INDEX in DROP's options", {
    errors: [102],
  }),
  no("ALTER TABLE t DROP CONSTRAINT c WITH (FILLFACTOR = 80)", "options: FILLFACTOR in DROP's options", {
    errors: [156],
  }),
  ok("ALTER TABLE t DROP CONSTRAINT pk WITH (DATA_COMPRESSION = PAGE)", "options: DATA_COMPRESSION in DROP's options", {
    setup: "CREATE TABLE t (a int CONSTRAINT pk PRIMARY KEY CLUSTERED)",
  }),
  ok(
    "ALTER TABLE t DROP CONSTRAINT pk WITH (ONLINE = ON, WAIT_AT_LOW_PRIORITY (MAX_DURATION = 1 MINUTES, ABORT_AFTER_WAIT = SELF))",
    "options: WAIT_AT_LOW_PRIORITY in DROP's options",
    {
      setup: "CREATE TABLE t (a int CONSTRAINT pk PRIMARY KEY CLUSTERED)",
    },
  ),
  no(
    "ALTER TABLE t DROP CONSTRAINT c WITH (ONLINE = ON (WAIT_AT_LOW_PRIORITY (MAX_DURATION = 1 MINUTES)))",
    "options: ONLINE nests nothing in DROP's options",
    {
      errors: [102],
    },
  ),
  check("ALTER TABLE t DROP CONSTRAINT c WITH (RESUMABLE = ON)", "options: RESUMABLE in DROP's options (155)", {
    errors: [155],
  }),
  ok("ALTER TABLE t DROP CONSTRAINT pk WITH (MOVE TO ps(a))", "options: MOVE TO a partition scheme", {
    setup: [...SCHEME, "CREATE TABLE t (a int CONSTRAINT pk PRIMARY KEY CLUSTERED)"],
  }),
  ok('ALTER TABLE t DROP CONSTRAINT pk WITH (MOVE TO "default")', 'options: MOVE TO "default"', {
    modes: ["DEFAULT"],
    setup: "CREATE TABLE t (a int CONSTRAINT pk PRIMARY KEY CLUSTERED)",
  }),

  // --- review round 1 ---
  no("CREATE TABLE t (a int) WITH (constructor = x)", "options: an option named like an object property", {
    errors: [102],
  }),
  no("ALTER TABLE t SET (constructor = x)", "options: a SET option named like an object property", { errors: [102] }),
  refused("ALTER TABLE t DROP COLUMN a WITH (ONLINE = ON)", "alter: DROP COLUMN takes no options (319)", [319]),
  ok(
    "ALTER TABLE t DROP COLUMN b, c WITH (ONLINE = OFF)",
    "alter: a name with options after DROP COLUMN's first is a bare item, dropped as a column",
    {
      setup: "CREATE TABLE t (a int CONSTRAINT pk PRIMARY KEY CLUSTERED, b int, c int)",
    },
  ),
  ok("ALTER TABLE t DROP pk WITH (ONLINE = OFF), COLUMN b", "alter: a bare item with options, then DROP COLUMN", {
    setup: "CREATE TABLE t (a int CONSTRAINT pk PRIMARY KEY CLUSTERED, b int)",
  }),
  no("CREATE TABLE t (a int, INDEX ix CLUSTERED HASH (a))", "indexes: HASH after CLUSTERED", { errors: [102] }),
  check("CREATE TABLE t (a int, INDEX ix HASH (a))", "indexes: a hash index on a disk table (10789)", {
    errors: [10789],
  }),
  no("CREATE TABLE t (a int, b int REFERENCES u ON UPDATE CASCADE ON UPDATE NO ACTION)", "free: ON UPDATE twice", {
    errors: [156],
  }),
  no(
    "CREATE TABLE t (a int, b int REFERENCES u ON DELETE CASCADE ON UPDATE NO ACTION ON DELETE CASCADE)",
    "free: ON DELETE twice",
    {
      errors: [156],
    },
  ),
  no("ALTER TABLE t ALTER COLUMN c ADD MASKED", "alter: ADD MASKED without its function", { errors: [102] }),
  no("ALTER TABLE t ALTER COLUMN c DROP MASKED WITH (FUNCTION = 'default()')", "alter: DROP MASKED with a function", {
    errors: [156],
  }),
  ok("ALTER TABLE t SET (FILESTREAM_ON = [default])", "alter: SET FILESTREAM_ON", { setup: T, snapshot: FILESTREAM }),
  ok("ALTER TABLE t SET (LOCK_ESCALATION = AUTO, FILESTREAM_ON = 'NULL')", "alter: SET FILESTREAM_ON a string", {
    setup: T,
  }),
  no("ALTER TABLE t SET (FILESTREAM_ON = ps(a))", "alter: SET FILESTREAM_ON a partition scheme", { errors: [102] }),
  no(
    "ALTER TABLE t SET (REMOTE_DATA_ARCHIVE = ON (MIGRATION_STATE = PAUSED))",
    "alter: SET REMOTE_DATA_ARCHIVE (Stretch Database)",
    {
      strict: "Stretch Database (REMOTE_DATA_ARCHIVE), deprecated, comes in a post-ship slice",
    },
  ),
  no(
    "CREATE TABLE t (a int) WITH (REMOTE_DATA_ARCHIVE = ON (FILTER_PREDICATE = NULL, MIGRATION_STATE = OUTBOUND))",
    "options: REMOTE_DATA_ARCHIVE (Stretch Database)",
    {
      strict: "Stretch Database (REMOTE_DATA_ARCHIVE), deprecated, comes in a post-ship slice",
    },
  ),
  no("CREATE PRIMARY XML INDEX ix ON t (a)", "create index: PRIMARY XML INDEX comes later", {
    strict: "XML indexes come in a post-ship slice",
  }),

  // --- review round 2 ---
  no("ALTER TABLE t DROP IF EXISTS a", "alter: IF EXISTS on a bare drop item", { errors: [156] }),
  no("ALTER TABLE t DROP a, IF EXISTS b", "alter: IF EXISTS after a comma", { errors: [156] }),
  no("ALTER TABLE t DROP COLUMN a, IF EXISTS b", "alter: IF EXISTS inside DROP COLUMN's list", { errors: [156] }),
  no("ALTER TABLE t DROP CONSTRAINT IF EXISTS a, IF EXISTS b", "alter: IF EXISTS again after DROP CONSTRAINT", {
    errors: [156],
  }),
  ok("CREATE TABLE t (a int INDEX ix WHERE a > 0)", "free: a filtered inline column index", {
    snapshot: QI_INDEX,
    modes: BOTH,
  }),
  ok(
    "CREATE TABLE t (a int INDEX ix NONCLUSTERED WHERE a > 0 WITH (FILLFACTOR = 80))",
    "free: a filtered inline column index with options",
    {
      snapshot: QI_INDEX,
      modes: BOTH,
    },
  ),
  no("CREATE TABLE t (a int INDEX ix INCLUDE (a))", "free: an inline column index with INCLUDE", { errors: [102] }),
  no(
    "ALTER TABLE t ENABLE CHANGE_TRACKING WITH (TRACK_COLUMNS_UPDATED = ON, TRACK_COLUMNS_UPDATED = OFF)",
    "options: two change tracking options",
    {
      errors: [102],
    },
  ),
  no("ALTER TABLE t ALTER COLUMN a int WITH (ONLINE = ON, ONLINE = OFF)", "options: two ALTER COLUMN options", {
    errors: [102],
  }),
  no(
    "CREATE TABLE t (a int ENCRYPTED WITH (COLUMN_ENCRYPTION_KEY = k))",
    "head: ENCRYPTED with one of its three options",
    {
      errors: [102],
    },
  ),
  no(
    `CREATE TABLE t (a int ENCRYPTED WITH (COLUMN_ENCRYPTION_KEY = k, ENCRYPTION_TYPE = DETERMINISTIC, ENCRYPTION_TYPE = DETERMINISTIC))`,
    "head: ENCRYPTED without ALGORITHM, a type twice",
    {
      errors: [102],
    },
  ),

  // --- review round 3 ---
  no("ALTER TABLE t SET (SYSTEM_VERSIONING = OFF (HISTORY_TABLE = dbo.h))", "options: a nested list after OFF", {
    errors: [102],
  }),
  no("CREATE TABLE t (a int) WITH (LEDGER = OFF (APPEND_ONLY = ON))", "options: a ledger list after OFF", {
    errors: [102],
  }),
  ok("CREATE TABLE t (a int) ON 'default'", "storage: a filegroup written as a string"),
  ok(
    "CREATE TABLE t (a varchar(max)) ON N'PRIMARY' TEXTIMAGE_ON 'default'",
    "storage: filegroups written as N and plain strings",
  ),
  ok('CREATE TABLE t (a int) ON "default"', 'storage: ON "default" under QUOTED_IDENTIFIER OFF is a string', {
    modes: ["QUOTED_IDENTIFIER_OFF"],
  }),
  ok("CREATE TABLE t (a int) ON 'ps'(a)", "storage: a partition scheme written as a string", { setup: SCHEME }),
  ok("CREATE INDEX i ON t (a) ON 'default'", "storage: an index on a filegroup written as a string", { setup: T }),
  ok("ALTER TABLE t DROP CONSTRAINT pk WITH (MOVE TO 'default')", "storage: MOVE TO a string", {
    setup: "CREATE TABLE t (a int CONSTRAINT pk PRIMARY KEY CLUSTERED)",
  }),
  no("CREATE INDEX i ON t (a) WITH (FILLFACTOR = +80)", "options: a plus sign on a fill factor", { errors: [102] }),
  no("CREATE INDEX i ON t (a) WITH FILLFACTOR = +80", "options: a plus sign on a legacy fill factor", {
    errors: [102],
  }),
  no("CREATE INDEX i ON t (a) WITH (MAX_DURATION = -1)", "options: a negative MAX_DURATION", { errors: [102] }),
  no("CREATE INDEX i ON t (a) WITH (MAX_DURATION = 1.5 MINUTES)", "options: a fractional MAX_DURATION", {
    errors: [102],
  }),
  no("CREATE INDEX i ON t (a) WITH (COMPRESSION_DELAY = -1)", "options: a negative COMPRESSION_DELAY", {
    errors: [102],
  }),
  no("CREATE INDEX i ON t (a) WITH (BUCKET_COUNT = -1)", "options: a negative BUCKET_COUNT", { errors: [102] }),
  check("CREATE INDEX i ON t (a) WITH (MAXDOP = -1)", "options: a negative MAXDOP (304)", { errors: [304] }),
  check("CREATE INDEX i ON t (a) WITH FILLFACTOR = -80", "options: a negative legacy fill factor (129)", {
    errors: [129],
  }),
  no("ALTER TABLE t DROP CONSTRAINT pk WITH (MAXDOP = -1)", "options: a negative MAXDOP in DROP's options", {
    errors: [102],
  }),
  no("ALTER TABLE t DROP CONSTRAINT pk WITH (MAXDOP = 1.5)", "options: a fractional MAXDOP in DROP's options", {
    errors: [102],
  }),
  no(
    "ALTER TABLE t SET (SYSTEM_VERSIONING = ON (HISTORY_RETENTION_PERIOD = +1 DAYS))",
    "options: a plus sign on a retention period",
    {
      errors: [102],
    },
  ),
  check(
    "ALTER TABLE t SET (SYSTEM_VERSIONING = ON (HISTORY_RETENTION_PERIOD = -1 DAYS))",
    "options: a negative retention period (13743)",
    {
      errors: [13743],
    },
  ),
  no(
    "CREATE INDEX i ON t (a) WITH (ONLINE = ON (WAIT_AT_LOW_PRIORITY (MAX_DURATION = -1 MINUTES, ABORT_AFTER_WAIT = SELF)))",
    "options: a negative wait",
    { errors: [102] },
  ),
  ok("ALTER TABLE t DROP COLUMN a, [period]", "alter: a column named period in DROP COLUMN's list", {
    setup: "CREATE TABLE t (a int, period int, b int)",
  }),

  // --- review round 4 ---
  no("CREATE TABLE t (a int) ON ''", "storage: an empty string as a filegroup", { errors: [1038] }),
  no("CREATE TABLE t (a int) ON N''(a)", "storage: an empty string as a partition scheme", { errors: [1038] }),
  no("ALTER TABLE t SET (FILESTREAM_ON = '')", "alter: SET FILESTREAM_ON an empty string", { errors: [1038] }),
  no(
    "CREATE INDEX i ON t (a) WITH (ONLINE = ON (WAIT_AT_LOW_PRIORITY (MAX_DURATION = 1)))",
    "options: a wait without ABORT_AFTER_WAIT",
    {
      errors: [102],
    },
  ),
  no(
    "CREATE INDEX i ON t (a) WITH (ONLINE = ON (WAIT_AT_LOW_PRIORITY (ABORT_AFTER_WAIT = SELF, MAX_DURATION = 1)))",
    "options: a wait's options the other way round",
    { errors: [102] },
  ),
  no(
    "ALTER TABLE t DROP CONSTRAINT c WITH (WAIT_AT_LOW_PRIORITY (MAX_DURATION = 1))",
    "options: DROP's wait without ABORT_AFTER_WAIT",
    {
      errors: [102],
    },
  ),
  no("CREATE TABLE t (a int) WITH (MEMORY_OPTIMIZED = ON, MEMORY_OPTIMIZED = ON)", "options: MEMORY_OPTIMIZED twice", {
    errors: [102, 102],
  }),
  no(
    "CREATE TABLE t (a int) WITH (SYSTEM_VERSIONING = ON, SYSTEM_VERSIONING = ON)",
    "options: SYSTEM_VERSIONING twice in CREATE TABLE",
    {
      errors: [102, 102],
    },
  ),
  no("CREATE TABLE t (a int) WITH (LEDGER = ON, LEDGER = ON)", "options: LEDGER twice", {
    errors: [102, 102],
    errors2019: [102],
  }),
  no(
    "CREATE TABLE t (a int) WITH (SYSTEM_VERSIONING = ON (HISTORY_RETENTION_PERIOD = 6 MONTHS, HISTORY_RETENTION_PERIOD = 6 MONTHS))",
    "options: HISTORY_RETENTION_PERIOD twice",
    { errors: [102] },
  ),
  no(
    "CREATE TABLE t (a int) WITH (SYSTEM_VERSIONING = ON (DATA_CONSISTENCY_CHECK = ON, DATA_CONSISTENCY_CHECK = ON))",
    "options: DATA_CONSISTENCY_CHECK twice",
    {
      errors: [102],
    },
  ),
  no("CREATE TABLE t (a int) WITH (LEDGER = ON (LEDGER_VIEW = v, LEDGER_VIEW = w))", "options: LEDGER_VIEW twice", {
    errors: [102],
    errors2019: [102],
  }),
  no(
    "CREATE TABLE t (a int) WITH (LEDGER = ON (LEDGER_VIEW = v (TRANSACTION_ID_COLUMN_NAME = x, TRANSACTION_ID_COLUMN_NAME = y)))",
    "options: a ledger view column name twice",
    {
      errors: [102],
    },
  ),
  ok("ALTER TABLE t SET (LOCK_ESCALATION = AUTO, LOCK_ESCALATION = TABLE)", "options: LOCK_ESCALATION twice in SET", {
    setup: T,
  }),
  no(
    "CREATE TABLE t (a int) WITH (SYSTEM_VERSIONING = ON (HISTORY_TABLE = dbo.h, HISTORY_TABLE = dbo.g))",
    "options: HISTORY_TABLE twice",
    {
      errors: [102],
    },
  ),

  // --- review round 5 ---
  ok(
    "CREATE TABLE t (a int, b int INDEX i (a) INCLUDE (b))",
    "indexes: a column's index with a column list and INCLUDE",
  ),
  no("CREATE TABLE t (a int, b int, INDEX i INCLUDE (b))", "indexes: INCLUDE without a column list", { errors: [102] }),
  no(
    "CREATE TABLE t (a int, b int, INDEX i CLUSTERED COLUMNSTORE INCLUDE (b))",
    "indexes: INCLUDE on a columnstore index with no columns",
    {
      errors: [102],
    },
  ),
  check("CREATE COLUMNSTORE INDEX i ON t (a) INCLUDE (b)", "create index: INCLUDE on a columnstore index (35311)", {
    errors: [35311],
  }),
  check("CREATE INDEX i ON t (a) INCLUDE (b) ORDER (a)", "create index: ORDER on a rowstore index (35329 on 2022)", {
    only: "2022",
    errors: [35329],
    errors2019: [156],
  }),
  check(
    "CREATE NONCLUSTERED COLUMNSTORE INDEX i ON t (a) ORDER (a) INCLUDE (b)",
    "create index: ORDER before INCLUDE (35342 on 2022)",
    {
      only: "2022",
      errors: [35342],
      errors2019: [156],
    },
  ),
  check(
    "CREATE TABLE t (a int, b int, INDEX i (a) INCLUDE (b) ORDER (a))",
    "indexes: ORDER after INCLUDE in the item list (35329 on 2022)",
    {
      only: "2022",
      errors: [35329],
      errors2019: [156],
    },
  ),
  no(
    "CREATE TABLE t (a int, b int, INDEX i (a) ORDER (a) INCLUDE (b))",
    "indexes: ORDER before INCLUDE in the item list",
    {
      errors: [102],
    },
  ),
  check("CREATE TABLE t (a int INDEX i ORDER (a))", "indexes: ORDER on a column's index (35329 on 2022)", {
    only: "2022",
    errors: [35329],
    errors2019: [156],
  }),
  no("CREATE TABLE t (timestamp COLLATE Latin1_General_BIN)", "tables: a typeless timestamp takes no COLLATE", {
    errors: [156],
  }),
  no("CREATE TABLE t (timestamp GENERATED ALWAYS AS ROW START)", "tables: a typeless timestamp takes no GENERATED", {
    errors: [102],
  }),
  ok("CREATE TABLE t (timestamp IDENTITY, a int)", "tables: a typeless timestamp takes the free list", {
    snapshot: "2749: IDENTITY on a timestamp column",
  }),
  no(
    "ALTER TABLE t DISABLE CHANGE_TRACKING WITH (TRACK_COLUMNS_UPDATED = ON)",
    "alter: DISABLE CHANGE_TRACKING takes no options",
    {
      errors: [102],
    },
  ),
  refused(
    "CREATE TABLE t (a int PRIMARY KEY HASH (a))",
    "free: HASH without NONCLUSTERED on a key (12317)",
    [12317, 10789],
  ),
  refused("CREATE TABLE t (a int CONSTRAINT c INDEX i)", "free: a named inline index (1018)", [1018]),

  // --- review round 6: a filtered index's WHERE ---
  no("CREATE INDEX i ON t (a) WHERE a BETWEEN 1 AND 2", "filter: BETWEEN", { errors: [156] }),
  no("CREATE INDEX i ON t (a) WHERE a > 1 OR b < 2", "filter: OR", { errors: [156] }),
  no("CREATE INDEX i ON t (a) WHERE (a > 1 OR b < 2)", "filter: OR in parentheses", { errors: [156] }),
  no("CREATE INDEX i ON t (a) WHERE NOT a > 1", "filter: NOT", { errors: [156] }),
  no("CREATE INDEX i ON t (a) WHERE a LIKE 'x'", "filter: LIKE", { errors: [156] }),
  no("CREATE INDEX i ON t (a) WHERE a NOT IN (1, 2)", "filter: NOT IN", { errors: [102] }),
  no("CREATE TABLE t (a int, INDEX i (a) WHERE a BETWEEN 1 AND 2)", "filter: BETWEEN on an inline index", {
    errors: [156],
  }),
  no("CREATE TABLE t (a int INDEX i WHERE a > 0 OR a < -5)", "filter: OR on a column's index", { errors: [156] }),
  ok(
    "CREATE INDEX i ON t (a) WHERE ((a > 1)) AND (b = 2) AND c IS NULL AND a IN (1, 2) AND a !> 5",
    "filter: AND-joined comparisons, IS NULL and IN, parenthesised",
    {
      setup: T,
      snapshot: QI_INDEX,
      modes: BOTH,
    },
  ),
  ok("CREATE INDEX i ON t (a) WHERE a IS NOT DISTINCT FROM 1", "filter: IS NOT DISTINCT FROM (2022)", {
    only: "2022",
    errors2019: [156],
    setup: T,
    snapshot: QI_INDEX,
    modes: BOTH,
  }),

  // --- review round 7: index option values ---
  no("CREATE INDEX i ON t (a) WITH (PAD_INDEX = FOO)", "options: PAD_INDEX takes ON or OFF", { errors: [102] }),
  no("CREATE INDEX i ON t (a) WITH (PAD_INDEX = PAGE)", "options: PAD_INDEX = PAGE", { errors: [102] }),
  no("CREATE INDEX i ON t (a) WITH (PAD_INDEX = NULL)", "options: PAD_INDEX = NULL", { errors: [156] }),
  no("CREATE INDEX i ON t (a) WITH (ONLINE = FOO)", "options: ONLINE takes ON or OFF", { errors: [102] }),
  no("CREATE INDEX i ON t (a) WITH (DATA_COMPRESSION = FOO)", "options: an index's DATA_COMPRESSION takes its words", {
    errors: [102],
  }),
  no("CREATE INDEX i ON t (a) WITH (FILLFACTOR = ON)", "options: FILLFACTOR takes a number", { errors: [156] }),
  no("CREATE INDEX i ON t (a) WITH (DATA_COMPRESSION = ON)", "options: DATA_COMPRESSION = ON", { errors: [156] }),
  no("CREATE TABLE t (a int PRIMARY KEY WITH (PAD_INDEX = NULL))", "options: a key's PAD_INDEX = NULL", {
    errors: [156],
  }),
  no(
    "ALTER TABLE t ADD CONSTRAINT p PRIMARY KEY (a) WITH (PAD_INDEX = FOO)",
    "options: ADD a key with PAD_INDEX = FOO",
    {
      errors: [102],
    },
  ),
  check("CREATE INDEX i ON t (a) WITH (FOO = ON)", "options: an unknown index option with ON (155)", { errors: [155] }),
  no("CREATE INDEX i ON t (a) WITH (FOO = BAR)", "options: an unknown index option with a word", {
    errors: [155, 102],
  }),
  check(
    "CREATE TABLE t (a int) WITH (SYSTEM_VERSIONING = ON (HISTORY_TABLE = .h))",
    "options: a history table with an empty leading part (13539)",
    {
      snapshot: "13539: SYSTEM_VERSIONING needs a period",
    },
  ),
  ok(
    "CREATE TABLE t (a int) WITH (LEDGER = ON (LEDGER_VIEW = .v, APPEND_ONLY = ON))",
    "options: a ledger view with an empty leading part (2022)",
    {
      only: "2022",
      errors2019: [102],
    },
  ),
  no(
    "CREATE TABLE t (a int ENCRYPTED WITH (COLUMN_ENCRYPTION_KEY = .k, ENCRYPTION_TYPE = DETERMINISTIC, ALGORITHM = 'x'))",
    "options: a column encryption key with a leading dot",
    {
      errors: [102],
    },
  ),

  // --- review round 8: numbers for ON/OFF index options ---
  check("CREATE INDEX i ON t (a) WITH (PAD_INDEX = 1)", "options: PAD_INDEX = 1 (153)", { errors: [153] }),
  check("CREATE INDEX i ON t (a) WITH (SORT_IN_TEMPDB = -1)", "options: SORT_IN_TEMPDB = -1 (153)", { errors: [153] }),
  check(
    "CREATE TABLE t (a int PRIMARY KEY WITH (ALLOW_PAGE_LOCKS = 0))",
    "options: a key's ALLOW_PAGE_LOCKS = 0 (153)",
    {
      errors: [153],
    },
  ),
  no("CREATE INDEX i ON t (a) WITH (IGNORE_DUP_KEY = 1)", "options: IGNORE_DUP_KEY takes ON or OFF only", {
    errors: [102],
  }),
  no("CREATE INDEX i ON t (a) WITH (ONLINE = 1)", "options: ONLINE takes ON or OFF only", { errors: [102] }),
  check("CREATE INDEX i ON t (a) WITH (FOO = -1)", "options: an unknown index option with a signed number (155)", {
    errors: [155, 153],
  }),

  // --- review round 9: partition bounds, ONLINE = OFF (…) ---
  ok(
    "CREATE INDEX i ON t (a) WITH (DATA_COMPRESSION = PAGE ON PARTITIONS (1 + 1, '3'))",
    "options: partition bounds as expressions",
    {
      setup: [...SCHEME, "CREATE TABLE t (a int) ON ps(a)"],
    },
  ),
  ok(
    "CREATE TABLE t (a int) ON ps(a) WITH (DATA_COMPRESSION = ROW ON PARTITIONS (CAST(2 AS int) TO 3))",
    "options: a partition range from a CAST",
    {
      setup: SCHEME,
    },
  ),
  check(
    "CREATE INDEX i ON t (a) WITH (DATA_COMPRESSION = PAGE ON PARTITIONS (@x))",
    "options: a variable as a partition bound (137)",
    {
      errors: [137],
    },
  ),
  check(
    "CREATE INDEX i ON t (a) WITH (ONLINE = OFF (WAIT_AT_LOW_PRIORITY (MAX_DURATION = 1, ABORT_AFTER_WAIT = NONE)))",
    "options: WAIT_AT_LOW_PRIORITY after ONLINE = OFF (155)",
    { errors: [155] },
  ),
  no(
    "CREATE INDEX i ON t (a) WITH (ONLINE = OFF (MAXDOP = 1))",
    "options: ONLINE = OFF nests only WAIT_AT_LOW_PRIORITY",
    {
      errors: [102],
    },
  ),

  // --- CREATE INDEX ---
  ok("CREATE INDEX ix ON t (a)", "create index: a plain index", { setup: T }),
  ok(
    "CREATE UNIQUE NONCLUSTERED INDEX ix ON dbo.t (a ASC, b) INCLUDE (c) WHERE a > 0 WITH (ONLINE = OFF) ON [PRIMARY]",
    "create index: every part",
    {
      setup: T,
      snapshot: QI_INDEX,
      modes: BOTH,
    },
  ),
  ok("CREATE CLUSTERED INDEX ix ON t (a DESC)", "create index: CLUSTERED", { setup: T }),
  ok("CREATE INDEX ix ON t (a, b DESC, c ASC)", "create index: column orders", { setup: T }),
  no("CREATE INDEX ix ON t ()", "create index: no columns", { errors: [102] }),
  check("CREATE INDEX ix ON t", "create index: a rowstore index without columns (35336)", {
    expect: "rejected",
    parserCheck: true,
    errors: [35336],
  }),
  no("CREATE INDEX ix ON t (a + 1)", "create index: an expression key", { errors: [102] }),
  no("CREATE INDEX a.ix ON t (a)", "create index: a qualified index name", { errors: [102] }),
  ok("CREATE INDEX #ix ON t (a)", "create index: an index named #ix", { setup: T }),
  ok("CREATE INDEX ix ON #t (a)", "create index: on a #temp table", {
    setup: "CREATE TABLE #t (a int)",
  }),
  ok("CREATE INDEX ix ON parser_kit_snapshot..t (a)", "create index: a table with an empty schema", { setup: T }),
  ok("CREATE INDEX ix ON .t (a)", "create index: a table with an empty leading part", { setup: T }),
  no("CREATE INDEX ix ON t (a) INCLUDE ()", "create index: an empty INCLUDE", { errors: [102] }),
  no("CREATE INDEX ix ON t (a) WHERE a > 0 INCLUDE (b)", "create index: WHERE before INCLUDE", { errors: [102] }),
  no("CREATE INDEX ix ON t (a) INCLUDE (b) WITH (FILLFACTOR = 80) WHERE a > 0", "create index: WHERE after WITH", {
    errors: [156],
  }),
  refused(
    "CREATE INDEX ix ON t (a) ON [PRIMARY] WITH (FILLFACTOR = 80)",
    "WITH after ON starts a statement that needs a semicolon (319)",
    [319],
  ),
  ok("CREATE INDEX ix ON t (a) WHERE a IN (1, 2) AND b IS NULL", "create index: a filter with IN and IS NULL", {
    setup: T,
    snapshot: QI_INDEX,
    modes: BOTH,
  }),
  ok("CREATE INDEX ix ON t (a) WITH FILLFACTOR = 80", "create index: the legacy fill factor", { setup: T }),
  ok("CREATE INDEX ix ON t (a) WITH PAD_INDEX", "create index: a legacy bare option", { setup: T }),
  ok("CREATE INDEX ix ON t (a) WITH FILLFACTOR = 80, PAD_INDEX", "create index: legacy options", { setup: T }),
  ok(
    "CREATE INDEX ix ON t (a) WITH (PAD_INDEX = ON, FILLFACTOR = 80, SORT_IN_TEMPDB = ON, IGNORE_DUP_KEY = OFF, STATISTICS_NORECOMPUTE = OFF, STATISTICS_INCREMENTAL = OFF, DROP_EXISTING = OFF, ONLINE = OFF, RESUMABLE = OFF, ALLOW_ROW_LOCKS = ON, ALLOW_PAGE_LOCKS = ON, OPTIMIZE_FOR_SEQUENTIAL_KEY = OFF, MAXDOP = 1, DATA_COMPRESSION = ROW)",
    "create index: the index options",
    {
      setup: T,
    },
  ),
  ok(
    "CREATE INDEX ix ON t (a) WITH (RESUMABLE = ON, MAX_DURATION = 5 MINUTES, ONLINE = ON)",
    "create index: a resumable index",
    {
      setup: T,
    },
  ),
  check(
    "CREATE INDEX ix ON t (a) WITH (ONLINE = ON (WAIT_AT_LOW_PRIORITY (MAX_DURATION = 1 MINUTES, ABORT_AFTER_WAIT = SELF)))",
    "create index: WAIT_AT_LOW_PRIORITY in CREATE INDEX is a 2022 option (155 on 2019)",
    { errors2019: [155], setup: T },
  ),
  check("CREATE INDEX ix ON t (a) WITH (FOO = 1)", "create index: an unknown index option (155)", {
    errors: [155, 153],
  }),
  check("CREATE INDEX ix ON t (a) WITH (FILLFACTOR = 101)", "create index: a fill factor over 100 (129)", {
    errors: [129],
  }),
  check("CREATE INDEX ix ON t (a) WITH (FILLFACTOR = -1)", "create index: a negative fill factor (129)", {
    errors: [129],
  }),
  no("CREATE INDEX ix ON t (a) WITH (FILLFACTOR = '1')", "create index: a string fill factor", { errors: [102] }),
  check("CREATE INDEX ix ON t (a) WITH (MAX_DURATION = 5)", "create index: MAX_DURATION without RESUMABLE (11431)", {
    errors: [11431],
  }),
  check(
    "CREATE INDEX ix ON t (a) WITH (COMPRESSION_DELAY = 5 MINUTES)",
    "create index: COMPRESSION_DELAY on a rowstore (122)",
    {
      errors: [122],
    },
  ),
  refused(
    "CREATE INDEX ix ON t (a) WITH (FILLFACTOR = 80) WITH (PAD_INDEX = ON)",
    "a second WITH needs a semicolon before it (319)",
    [319],
  ),
  ok("CREATE INDEX ix ON t (a) ON ps(a)", "create index: ON a partition scheme", { setup: [...SCHEME, T] }),
  ok(
    "CREATE CLUSTERED INDEX ix ON t (a) WITH (DATA_COMPRESSION = PAGE ON PARTITIONS (1))",
    "create index: compression on a partition",
    { setup: [...SCHEME, "CREATE TABLE t (a int) ON ps(a)"] },
  ),
  ok("CREATE INDEX ix ON t (a) ON fg2", "create index: ON a filegroup", { setup: [...FILEGROUP("fg2"), T] }),
  ok("CREATE INDEX ix ON t (a) FILESTREAM_ON fs", "create index: FILESTREAM_ON", { snapshot: FILESTREAM }),
  ok("CREATE COLUMNSTORE INDEX ix ON t (a)", "create index: COLUMNSTORE", { setup: T }),
  ok(
    "CREATE NONCLUSTERED COLUMNSTORE INDEX ix ON t (a, b) WHERE a > 0 WITH (COMPRESSION_DELAY = 5 MINUTES)",
    "create index: a filtered nonclustered columnstore index",
    {
      setup: T,
      snapshot: QI_INDEX,
      modes: BOTH,
    },
  ),
  ok("CREATE CLUSTERED COLUMNSTORE INDEX ix ON t", "create index: a clustered columnstore index", { setup: T }),
  check(
    "CREATE CLUSTERED COLUMNSTORE INDEX ix ON t (a)",
    "create index: a clustered columnstore index with columns (35335)",
    {
      errors: [35335],
    },
  ),
  ok("CREATE CLUSTERED COLUMNSTORE INDEX ix ON t ORDER (a)", "create index: an ordered columnstore index (2022)", {
    only: "2022",
    errors2019: [156],
    setup: T,
  }),
  check("CREATE UNIQUE CLUSTERED COLUMNSTORE INDEX ix ON t", "create index: a unique columnstore index (35301)", {
    errors: [35301],
  }),
  check(
    "CREATE NONCLUSTERED COLUMNSTORE INDEX ix ON t (a DESC)",
    "create index: a descending columnstore key (35302)",
    {
      errors: [35302],
    },
  ),
  {
    sql: "CREATE XML INDEX ix ON t (a)",
    expect: "invalid",
    errors: [6343],
    lexer: lexes(
      "ident CREATE",
      "ident XML",
      "ident INDEX",
      "ident ix",
      "ident ON",
      "ident t",
      "punc (",
      "ident a",
      "punc )",
    ),
    note: "pending post-ship: check: an XML index on a table with no xml column (6343)",
  },
  no("CREATE INDEX ix ON t (a) CREATE INDEX", "create index: an incomplete second statement"),

  // --- ALTER TABLE ---
  ok("ALTER TABLE t ADD g int", "alter: ADD a column", { setup: T }),
  ok("ALTER TABLE t ADD g int NULL DEFAULT 0 WITH VALUES", "alter: ADD a column with a default WITH VALUES", {
    setup: T,
  }),
  ok("ALTER TABLE t ADD g int, h AS a + 1, CONSTRAINT ck CHECK (a > 0)", "alter: ADD columns and a constraint", {
    setup: T,
  }),
  no("ALTER TABLE t ADD COLUMN g int", "alter: ADD COLUMN", { errors: [156] }),
  ok("ALTER TABLE t ADD CONSTRAINT df DEFAULT (0) FOR b", "alter: ADD a named DEFAULT … FOR", { setup: T }),
  ok("ALTER TABLE t ADD DEFAULT 0 FOR b", "alter: ADD DEFAULT … FOR", { setup: T }),
  ok("ALTER TABLE t ADD CONSTRAINT df2 DEFAULT 0 FOR b WITH VALUES", "alter: ADD DEFAULT … FOR … WITH VALUES", {
    setup: T,
  }),
  refused("ALTER TABLE t ADD DEFAULT 0", "alter: ADD DEFAULT without FOR (142)", [142]),
  ok(
    "ALTER TABLE t WITH CHECK ADD CONSTRAINT fk FOREIGN KEY (a) REFERENCES u (a) ON DELETE CASCADE",
    "alter: WITH CHECK ADD a FOREIGN KEY",
    {
      setup: [U, T],
    },
  ),
  ok("ALTER TABLE t WITH NOCHECK ADD CONSTRAINT ck2 CHECK (a > 0)", "alter: WITH NOCHECK ADD a CHECK", { setup: T }),
  ok("ALTER TABLE t ADD CONSTRAINT pk PRIMARY KEY CLUSTERED (a)", "alter: ADD a PRIMARY KEY", { setup: T }),
  ok("ALTER TABLE t ADD PERIOD FOR SYSTEM_TIME (s, e)", "alter: ADD a period", {
    setup: "CREATE TABLE t (a int PRIMARY KEY, s datetime2 NOT NULL, e datetime2 NOT NULL)",
  }),
  ok("ALTER TABLE t ADD INDEX ix (a)", "alter: ADD an inline index", {
    setup: [...MEMORY, "CREATE TABLE t (a int NOT NULL PRIMARY KEY NONCLUSTERED) WITH (MEMORY_OPTIMIZED = ON)"],
  }),
  ok("ALTER TABLE t CHECK CONSTRAINT fk", "alter: CHECK CONSTRAINT", {
    setup: [U, "CREATE TABLE t (a int CONSTRAINT fk REFERENCES u)"],
  }),
  ok("ALTER TABLE t NOCHECK CONSTRAINT ALL", "alter: NOCHECK CONSTRAINT ALL", {
    setup: [U, "CREATE TABLE t (a int CONSTRAINT fk REFERENCES u, CONSTRAINT ck CHECK (a > 0))"],
  }),
  ok("ALTER TABLE t WITH CHECK CHECK CONSTRAINT ALL", "alter: WITH CHECK CHECK CONSTRAINT ALL", {
    setup: [U, "CREATE TABLE t (a int CONSTRAINT fk REFERENCES u)", "ALTER TABLE t NOCHECK CONSTRAINT ALL"],
  }),
  ok("ALTER TABLE t WITH NOCHECK NOCHECK CONSTRAINT fk, ck", "alter: WITH NOCHECK NOCHECK CONSTRAINT two names", {
    setup: [U, "CREATE TABLE t (a int CONSTRAINT fk REFERENCES u, CONSTRAINT ck CHECK (a > 0))"],
  }),
  no("ALTER TABLE t WITH CHECK DROP COLUMN a", "alter: WITH CHECK before DROP"),
  ok("ALTER TABLE t ALTER COLUMN c varchar(20) COLLATE Latin1_General_BIN NOT NULL", "alter: ALTER COLUMN", {
    setup: T,
  }),
  ok("ALTER TABLE t ALTER COLUMN c varchar(20) NULL", "alter: ALTER COLUMN NULL", { setup: T }),
  ok("ALTER TABLE t ALTER COLUMN b int NOT NULL WITH (ONLINE = OFF)", "alter: ALTER COLUMN WITH (ONLINE = …)", {
    setup: T,
  }),
  ok("ALTER TABLE t ALTER COLUMN c varchar(20) SPARSE NULL", "alter: ALTER COLUMN SPARSE", { setup: T }),
  no("ALTER TABLE t ALTER COLUMN c varchar(20) NULL SPARSE", "alter: ALTER COLUMN NULL then SPARSE", { errors: [102] }),
  no("ALTER TABLE t ALTER COLUMN b int NULL COLLATE x", "alter: ALTER COLUMN COLLATE after NULL", { errors: [156] }),
  no("ALTER TABLE t ALTER COLUMN b int NOT NULL NOT NULL", "alter: ALTER COLUMN NOT NULL twice", { errors: [156] }),
  no("ALTER TABLE t ALTER COLUMN b int DEFAULT 0", "alter: ALTER COLUMN DEFAULT", { errors: [156] }),
  no("ALTER TABLE t ALTER COLUMN b int IDENTITY", "alter: ALTER COLUMN IDENTITY", { errors: [156] }),
  ok("ALTER TABLE t ALTER COLUMN b int MASKED WITH (FUNCTION = 'default()')", "alter: ALTER COLUMN MASKED", {
    setup: T,
  }),
  ok("ALTER TABLE t ALTER COLUMN b ADD MASKED WITH (FUNCTION = 'default()')", "alter: ADD MASKED", { setup: T }),
  ok("ALTER TABLE t ALTER COLUMN b DROP MASKED", "alter: DROP MASKED", {
    setup: "CREATE TABLE t (b int MASKED WITH (FUNCTION = 'default()'))",
  }),
  ok("ALTER TABLE t ALTER COLUMN e ADD ROWGUIDCOL", "alter: ADD ROWGUIDCOL", { setup: T }),
  ok("ALTER TABLE t ALTER COLUMN e DROP ROWGUIDCOL", "alter: DROP ROWGUIDCOL", {
    setup: "CREATE TABLE t (e uniqueidentifier ROWGUIDCOL)",
  }),
  ok("ALTER TABLE t ALTER COLUMN b ADD SPARSE", "alter: ADD SPARSE", { setup: T }),
  ok("ALTER TABLE t ALTER COLUMN h ADD PERSISTED", "alter: ADD PERSISTED", {
    setup: "CREATE TABLE t (a int, h AS a + 1)",
  }),
  ok("ALTER TABLE t ALTER COLUMN a DROP NOT FOR REPLICATION", "alter: DROP NOT FOR REPLICATION", {
    setup: "CREATE TABLE t (a int IDENTITY NOT FOR REPLICATION)",
  }),
  ok("ALTER TABLE t ALTER COLUMN s ADD HIDDEN", "alter: ADD HIDDEN", { setup: `CREATE TABLE t (${TEMPORAL})` }),
  check("ALTER TABLE t ALTER COLUMN b ADD ROWGUIDCOL WITH (ONLINE = ON)", "alter: options after a property (153)", {
    expect: "rejected",
    parserCheck: true,
    errors: [153],
  }),
  no("ALTER TABLE t ALTER COLUMN b ADD NULL", "alter: ADD NULL"),
  ok("ALTER TABLE t DROP COLUMN b", "alter: DROP COLUMN", { setup: T }),
  ok("ALTER TABLE t DROP COLUMN IF EXISTS b, c", "alter: DROP COLUMN IF EXISTS two", { setup: T }),
  ok("ALTER TABLE t DROP b", "alter: DROP a bare name", { setup: T, snapshot: "3728: a bare DROP names a constraint" }),
  ok("ALTER TABLE t DROP CONSTRAINT ck", "alter: DROP CONSTRAINT", {
    setup: "CREATE TABLE t (a int, CONSTRAINT ck CHECK (a > 0))",
  }),
  ok("ALTER TABLE t DROP CONSTRAINT IF EXISTS ck, COLUMN a, b", "alter: DROP a constraint and columns", {
    setup: "CREATE TABLE t (a int, b int, c int, CONSTRAINT ck CHECK (a > 0))",
  }),
  ok("ALTER TABLE t DROP CONSTRAINT pk WITH (ONLINE = OFF, MAXDOP = 2)", "alter: DROP CONSTRAINT WITH options", {
    setup: "CREATE TABLE t (a int CONSTRAINT pk PRIMARY KEY CLUSTERED)",
  }),
  ok("ALTER TABLE t DROP CONSTRAINT pk WITH (MOVE TO [PRIMARY])", "alter: DROP CONSTRAINT WITH MOVE TO", {
    setup: "CREATE TABLE t (a int CONSTRAINT pk PRIMARY KEY CLUSTERED)",
  }),
  ok("ALTER TABLE t DROP pk WITH (ONLINE = OFF)", "alter: a bare DROP with options", {
    setup: "CREATE TABLE t (a int CONSTRAINT pk PRIMARY KEY CLUSTERED)",
  }),
  ok("ALTER TABLE t DROP PERIOD FOR SYSTEM_TIME", "alter: DROP PERIOD", {
    setup: `CREATE TABLE t (${TEMPORAL})`,
  }),
  no("ALTER TABLE t DROP COLUMN", "alter: DROP COLUMN without a name"),
  ok("ALTER TABLE t ENABLE TRIGGER ALL", "alter: ENABLE TRIGGER ALL", { setup: T }),
  ok("ALTER TABLE t DISABLE TRIGGER tr", "alter: DISABLE TRIGGER", {
    setup: [T, "CREATE TRIGGER tr ON t AFTER INSERT AS RETURN"],
  }),
  ok("ALTER TABLE t DISABLE TRIGGER tr, tr2", "alter: DISABLE two triggers", {
    setup: [T, "CREATE TRIGGER tr ON t AFTER INSERT AS RETURN", "CREATE TRIGGER tr2 ON t AFTER UPDATE AS RETURN"],
  }),
  ok("ALTER TABLE t ENABLE CHANGE_TRACKING WITH (TRACK_COLUMNS_UPDATED = ON)", "alter: ENABLE CHANGE_TRACKING", {
    setup: ["ALTER DATABASE CURRENT SET CHANGE_TRACKING = ON", "CREATE TABLE t (a int PRIMARY KEY)"],
  }),
  ok("ALTER TABLE t DISABLE CHANGE_TRACKING", "alter: DISABLE CHANGE_TRACKING", {
    setup: [
      "ALTER DATABASE CURRENT SET CHANGE_TRACKING = ON",
      "CREATE TABLE t (a int PRIMARY KEY)",
      "ALTER TABLE t ENABLE CHANGE_TRACKING",
    ],
  }),
  ok("ALTER TABLE t SET (LOCK_ESCALATION = AUTO)", "alter: SET LOCK_ESCALATION", { setup: T }),
  ok("ALTER TABLE t SET (SYSTEM_VERSIONING = ON (HISTORY_TABLE = dbo.h))", "alter: SET SYSTEM_VERSIONING", {
    setup: `CREATE TABLE t (${TEMPORAL})`,
  }),
  ok("ALTER TABLE t SET (SYSTEM_VERSIONING = OFF)", "alter: SET SYSTEM_VERSIONING = OFF", {
    setup: `CREATE TABLE t (${TEMPORAL}) WITH (SYSTEM_VERSIONING = ON (HISTORY_TABLE = dbo.h))`,
  }),
  no("ALTER TABLE t SET LOCK_ESCALATION = AUTO", "alter: SET without parentheses"),
  no("ALTER TABLE t SWITCH TO u", "alter: SWITCH comes later", { strict: "SWITCH comes in a post-ship slice" }),
  ok("ALTER TABLE parser_kit_snapshot..t ADD g int", "alter: an empty schema", { setup: T }),
  ok("ALTER TABLE #t ADD b int", "alter: a #temp table", {
    setup: "CREATE TABLE #t (a int)",
  }),
  no("ALTER TABLE t", "alter: no action"),
  no("ALTER TABLE t ADD", "alter: ADD nothing"),
  ok("ALTER TABLE t ADD g int ALTER TABLE t ADD h int", "alter: two ALTER statements, no semicolon", { setup: T }),
  ok(
    "ALTER TABLE t ALTER COLUMN c varchar(20) NULL ALTER TABLE t DROP COLUMN b",
    "alter: ALTER COLUMN then another ALTER, no semicolon",
    {
      setup: T,
    },
  ),
];
