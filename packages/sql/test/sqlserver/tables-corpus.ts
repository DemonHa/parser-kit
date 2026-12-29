// CREATE TABLE, ALTER TABLE and CREATE INDEX sources that the statement
// printer's round trips (P1–P4), the parity goldens, cross-mode.test.ts and the
// oracle's PARSEONLY pairs share: the printer cases below, then every accepted
// `stmt` row of table-rows.ts that the parser reads under both QUOTED_IDENTIFIER
// settings. A row it reads only under QUOTED_IDENTIFIER ON (`"…"` names,
// `ON "default"`) goes to TABLES_ON_ONLY, which those suites read under ON
// alone; a row read only under OFF (a `"…"` string in a string slot) stays an
// oracle row and enters no corpus.

import { createSqlserverGrammar } from "../../src/sqlserver/grammar";
import { TABLE_ROWS } from "./table-rows";

/** Statements for the printer's layout and spellings, one or more per node kind, beyond the oracle rows. */
export const TABLE_PRINTER_CASES: readonly string[] = [
  // SSMS's "Generate Scripts" shape.
  "CREATE TABLE [dbo].[Orders] ([OrderID] [int] IDENTITY(1,1) NOT NULL, [CustomerID] [nchar](5) NULL, [OrderDate] [datetime] NULL, [Freight] [money] NULL CONSTRAINT [DF_Orders_Freight] DEFAULT ((0)), [ShipName] [nvarchar](40) NULL, [Notes] [nvarchar](max) NULL, CONSTRAINT [PK_Orders] PRIMARY KEY CLUSTERED ([OrderID] ASC) WITH (PAD_INDEX = OFF, STATISTICS_NORECOMPUTE = OFF, IGNORE_DUP_KEY = OFF, ALLOW_ROW_LOCKS = ON, ALLOW_PAGE_LOCKS = ON, OPTIMIZE_FOR_SEQUENTIAL_KEY = OFF) ON [PRIMARY]) ON [PRIMARY] TEXTIMAGE_ON [PRIMARY]",
  "ALTER TABLE [dbo].[Orders] ADD DEFAULT (getdate()) FOR [OrderDate]",
  "ALTER TABLE [dbo].[Orders] WITH CHECK ADD CONSTRAINT [FK_Orders_Customers] FOREIGN KEY([CustomerID]) REFERENCES [dbo].[Customers] ([CustomerID])",
  "ALTER TABLE [dbo].[Orders] CHECK CONSTRAINT [FK_Orders_Customers]",
  "CREATE NONCLUSTERED INDEX [IX_Orders_CustomerID] ON [dbo].[Orders] ([CustomerID] ASC) INCLUDE ([OrderDate]) WHERE ([CustomerID] IS NOT NULL) WITH (PAD_INDEX = OFF, STATISTICS_NORECOMPUTE = OFF, SORT_IN_TEMPDB = OFF, DROP_EXISTING = OFF, ONLINE = OFF, ALLOW_ROW_LOCKS = ON, ALLOW_PAGE_LOCKS = ON) ON [PRIMARY]",
  // Columns: the head and the free list.
  "CREATE TABLE t (a varchar(10) COLLATE Latin1_General_BIN SPARSE MASKED WITH (FUNCTION = 'partial(1, \"x\", 0)') NULL, b varbinary(max) FILESTREAM NULL, c uniqueidentifier ROWGUIDCOL NOT NULL CONSTRAINT df_c DEFAULT NEWID(), d int IDENTITY(-5, 2) NOT FOR REPLICATION CONSTRAINT nn NOT NULL)",
  "CREATE TABLE t (a int ENCRYPTED WITH (COLUMN_ENCRYPTION_KEY = cek, ENCRYPTION_TYPE = DETERMINISTIC, ALGORITHM = N'AEAD_AES_256_CBC_HMAC_SHA_256'), timestamp, b dbo.MyType, c national character varying(20), d xml(DOCUMENT dbo.s))",
  "CREATE TABLE t (a int PRIMARY KEY NONCLUSTERED HASH WITH (BUCKET_COUNT = 64), b int UNIQUE CLUSTERED (b DESC) WITH (FILLFACTOR = 80) ON fg, c int CONSTRAINT fk FOREIGN KEY REFERENCES u (a) ON DELETE SET NULL ON UPDATE NO ACTION NOT FOR REPLICATION, d int CHECK NOT FOR REPLICATION (d > 0) INDEX ix NONCLUSTERED WITH (FILLFACTOR = 70) ON [PRIMARY])",
  "CREATE TABLE t (b int, a AS b * 2 PERSISTED NOT NULL CONSTRAINT uq UNIQUE, c AS CAST(b AS bigint))",
  // Temporal and memory-optimized tables, and every table option.
  "CREATE TABLE dbo.Employee (EmployeeID int NOT NULL PRIMARY KEY CLUSTERED, Name nvarchar(100) NOT NULL, ValidFrom datetime2 GENERATED ALWAYS AS ROW START HIDDEN NOT NULL, ValidTo datetime2 GENERATED ALWAYS AS ROW END HIDDEN NOT NULL, PERIOD FOR SYSTEM_TIME (ValidFrom, ValidTo)) WITH (SYSTEM_VERSIONING = ON (HISTORY_TABLE = dbo.EmployeeHistory, DATA_CONSISTENCY_CHECK = ON, HISTORY_RETENTION_PERIOD = 6 MONTHS))",
  "CREATE TABLE t (a int NOT NULL PRIMARY KEY NONCLUSTERED, b int, INDEX ix HASH (b) WITH (BUCKET_COUNT = 128)) WITH (MEMORY_OPTIMIZED = ON, DURABILITY = SCHEMA_ONLY)",
  "CREATE TABLE t (a bigint GENERATED ALWAYS AS TRANSACTION_ID START HIDDEN NOT NULL, b bigint GENERATED ALWAYS AS SEQUENCE_NUMBER END HIDDEN NULL) WITH (LEDGER = ON (LEDGER_VIEW = dbo.v (TRANSACTION_ID_COLUMN_NAME = x, SEQUENCE_NUMBER_COLUMN_NAME = y), APPEND_ONLY = ON), XML_COMPRESSION = OFF ON PARTITIONS (1 TO 2))",
  "CREATE TABLE ..#t (a int, INDEX ix CLUSTERED COLUMNSTORE ORDER (a)) ON ps(a) FILESTREAM_ON fs TEXTIMAGE_ON [default] WITH (DATA_COMPRESSION = PAGE ON PARTITIONS (1, 3 TO 5))",
  // Inline indexes.
  "CREATE TABLE t (a int, b int, INDEX ix1 UNIQUE NONCLUSTERED (a, b DESC) INCLUDE (b) WHERE a > 0 AND b IS NOT NULL WITH (FILLFACTOR = 80, PAD_INDEX = ON) ON [PRIMARY] FILESTREAM_ON fs, INDEX ix2 NONCLUSTERED COLUMNSTORE (a, b))",
  // CREATE INDEX.
  "CREATE UNIQUE CLUSTERED INDEX ix ON db..t (a DESC) WITH FILLFACTOR = 80, PAD_INDEX ON ps(a) FILESTREAM_ON fs",
  "CREATE CLUSTERED COLUMNSTORE INDEX ix ON t ORDER (a, b) WITH (MAXDOP = 2, COMPRESSION_DELAY = 10 MINUTES, DATA_COMPRESSION = COLUMNSTORE_ARCHIVE ON PARTITIONS (2))",
  "CREATE NONCLUSTERED COLUMNSTORE INDEX ix ON t (a) WHERE a > 0",
  "CREATE INDEX ix ON t (a) WITH (ONLINE = ON (WAIT_AT_LOW_PRIORITY (MAX_DURATION = 1 MINUTES, ABORT_AFTER_WAIT = BLOCKERS)), RESUMABLE = ON, MAX_DURATION = 240)",
  // ALTER TABLE, each action.
  "ALTER TABLE t WITH NOCHECK ADD b int NULL CONSTRAINT df DEFAULT 0 WITH VALUES, c AS b + 1, CONSTRAINT ck CHECK (b > 0), CONSTRAINT df2 DEFAULT 1 FOR a WITH VALUES, PERIOD FOR SYSTEM_TIME (s, e), INDEX ix (b)",
  "ALTER TABLE t WITH CHECK CHECK CONSTRAINT ALL",
  "ALTER TABLE t NOCHECK CONSTRAINT fk1, fk2",
  "ALTER TABLE t ALTER COLUMN c varchar(20) COLLATE Latin1_General_BIN SPARSE NULL WITH (ONLINE = ON)",
  "ALTER TABLE t ALTER COLUMN b ADD MASKED WITH (FUNCTION = N'default()')",
  "ALTER TABLE t ALTER COLUMN b DROP NOT FOR REPLICATION",
  "ALTER TABLE t DROP COLUMN IF EXISTS a, b, CONSTRAINT IF EXISTS ck WITH (ONLINE = OFF, MAXDOP = 2, MOVE TO ps(a)), PERIOD FOR SYSTEM_TIME, c",
  "ALTER TABLE t DROP CONSTRAINT pk WITH (ONLINE = ON, WAIT_AT_LOW_PRIORITY (MAX_DURATION = 1 MINUTE, ABORT_AFTER_WAIT = NONE), DATA_COMPRESSION = ROW ON PARTITIONS (1))",
  "ALTER TABLE t ENABLE TRIGGER ALL",
  "ALTER TABLE t DISABLE TRIGGER tr1, tr2",
  "ALTER TABLE t ENABLE CHANGE_TRACKING WITH (TRACK_COLUMNS_UPDATED = ON)",
  "ALTER TABLE t DISABLE CHANGE_TRACKING",
  "ALTER TABLE t SET (LOCK_ESCALATION = AUTO, SYSTEM_VERSIONING = ON (HISTORY_TABLE = dbo.h, HISTORY_RETENTION_PERIOD = INFINITE))",
  // Names a bare spelling would misread: printed bracketed where they need it.
  "CREATE TABLE [select] ([from] int, [a b] int, [1e3] int, [x]]y] int, sparse int, period int, hidden sparse, [rowguidcol] int, [index] int)",
  // Statements in a row, with no `;`.
  "CREATE TABLE t (a int) ALTER TABLE t ADD b int CREATE INDEX ix ON t (b) SELECT 1",
];

/** Malformed statements for the diagnostics golden: the errors each part of the grammar reports. */
export const MALFORMED_TABLE_STATEMENTS: readonly string[] = [
  "CREATE TABLE t ()",
  "CREATE TABLE t (a AS 1)",
  "CREATE TABLE t (a)",
  `CREATE TABLE #${"t".repeat(116)} (a int)`,
  "CREATE TABLE a.b.c.d (a int)",
  "CREATE TABLE t (a int NOT NULL COLLATE Latin1_General_BIN)",
  "CREATE TABLE t (a int FILESTREAM)",
  "CREATE TABLE t (a varbinary(max) GENERATED ALWAYS AS ROW START)",
  "CREATE TABLE t (a int IDENTITY(1))",
  "CREATE TABLE t (a int IDENTITY(1e3, 1))",
  "CREATE TABLE t (a int CONSTRAINT c)",
  "CREATE TABLE t (a int, REFERENCES u)",
  "CREATE TABLE t (a int, DEFAULT 0)",
  "CREATE TABLE t (a int) WITH (FOO = BAR)",
  "CREATE TABLE t (a int) WITH (DATA_COMPRESSION = XYZ)",
  "CREATE TABLE t (a int) WITH (DATA_COMPRESSION = ROW) ON [PRIMARY]",
  "CREATE TABLE t (a varchar(max)) TEXTIMAGE_ON x TEXTIMAGE_ON y",
  "CREATE TABLE t (a int) AS NODE",
  "CREATE INDEX ix ON t ()",
  "CREATE INDEX ix ON t (a) WITH (ONLINE = ON (MAXDOP = 1))",
  "CREATE INDEX ix ON t (a) WITH (FILLFACTOR = 8e1)",
  "CREATE XML INDEX ix ON t (a)",
  "CREATE VIEW v AS SELECT 1 a SELECT 2",
  "ALTER TABLE t ADD COLUMN b int",
  "ALTER TABLE t ADD DEFAULT 0",
  "ALTER TABLE t SET (FOO = 1)",
  "ALTER TABLE t SWITCH TO u",
  // An error, then a statement with no `;`: recovery at CREATE and ALTER.
  "CREATE TABLE t (a int,, b int) CREATE TABLE u (a int)",
  "ALTER TABLE t ADD COLUMN b int ALTER TABLE t ADD c int",
  // The `alter` sync point also matches ALTER COLUMN: a second, pinned error.
  "ALTER TABLE t WITH FOO ALTER COLUMN a int",
];

const readsUnder = (modes: string[], text: string): boolean => {
  try {
    createSqlserverGrammar(modes).statements.parse(text);
    return true;
  } catch {
    return false;
  }
};

const accepted = TABLE_ROWS.flatMap((row) =>
  "stmt" in row && row.expect === "accepted" && (row.modes ?? ["DEFAULT"]).includes("DEFAULT") ? [row.stmt] : [],
);

/** The statements every SQL Server suite reads under both QUOTED_IDENTIFIER settings. */
export const TABLE_STATEMENTS: readonly string[] = [
  ...new Set([...TABLE_PRINTER_CASES, ...accepted].filter((text) => readsUnder(["QUOTED_IDENTIFIER_OFF"], text))),
];

/** The statements read only under QUOTED_IDENTIFIER ON (`"…"` names, `ON "default"`). */
export const TABLES_ON_ONLY: readonly string[] = [
  ...new Set([...TABLE_PRINTER_CASES, ...accepted].filter((text) => !readsUnder(["QUOTED_IDENTIFIER_OFF"], text))),
];
