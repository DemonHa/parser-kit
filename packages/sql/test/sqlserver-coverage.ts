// A SQL Server coverage battery: realistic T-SQL in the forms schema import
// and everyday scripts meet (SSMS's "Generate Scripts" output, ORM migrations,
// hand-written DDL, queries, DML and procedural code), each recorded with which
// of the two parsers accepts it. `sqlserver-coverage.test.ts` re-runs every
// row through this package's SQL Server `parseScript` and node-sql-parser's
// TransactSQL mode, and fails when an outcome moves, as pg-coverage.ts does for
// PostgreSQL. Areas mirror pg-coverage's nine. T4 created it with the table
// statements it parses; rows the grammar doesn't read yet are in `node` or
// `neither`, and each later slice moves its rows by making them parse (T6
// switched the battery to `parseScript`, for the `GO` rows).
//
// "Accepts" only means "parses without throwing".

import type { Bucket } from "./harness/coverage";

export type BatteryRow = {
  /** Coarse area, as pg-coverage.ts groups them. */
  area: string;
  /** Where the statement's style comes from. */
  tag: string;
  expect: Bucket;
  sql: string;
};

type Row = [tag: string, expect: Bucket, sql: string];

const section = (area: string, rows: Row[]): BatteryRow[] =>
  rows.map(([tag, expect, sql]) => ({ area, tag, expect, sql }));

export const SQLSERVER_BATTERY: BatteryRow[] = [
  ...section("tables and indexes", [
    [
      "ssms",
      "both",
      "CREATE TABLE [dbo].[Customers]([CustomerID] [nchar](5) NOT NULL, [CompanyName] [nvarchar](40) NOT NULL, [Notes] [nvarchar](max) NULL, CONSTRAINT [PK_Customers] PRIMARY KEY CLUSTERED ([CustomerID] ASC) WITH (PAD_INDEX = OFF, STATISTICS_NORECOMPUTE = OFF, IGNORE_DUP_KEY = OFF, ALLOW_ROW_LOCKS = ON, ALLOW_PAGE_LOCKS = ON, OPTIMIZE_FOR_SEQUENTIAL_KEY = OFF) ON [PRIMARY]) ON [PRIMARY] TEXTIMAGE_ON [PRIMARY]",
    ],
    ["ssms", "sql-lite", "ALTER TABLE [dbo].[Orders] ADD DEFAULT ((0)) FOR [Freight]"],
    [
      "ssms",
      "sql-lite",
      "ALTER TABLE [dbo].[Orders] WITH CHECK ADD CONSTRAINT [FK_Orders_Customers] FOREIGN KEY([CustomerID]) REFERENCES [dbo].[Customers] ([CustomerID])",
    ],
    ["ssms", "sql-lite", "ALTER TABLE [dbo].[Orders] CHECK CONSTRAINT [FK_Orders_Customers]"],
    ["ssms", "sql-lite", "ALTER TABLE [dbo].[Orders] WITH CHECK ADD CONSTRAINT [CK_Freight] CHECK (([Freight]>=(0)))"],
    [
      "ssms",
      "both",
      "CREATE NONCLUSTERED INDEX [IX_Orders_CustomerID] ON [dbo].[Orders] ([CustomerID] ASC) INCLUDE ([OrderDate]) WITH (PAD_INDEX = OFF, STATISTICS_NORECOMPUTE = OFF, SORT_IN_TEMPDB = OFF, DROP_EXISTING = OFF, ONLINE = OFF, ALLOW_ROW_LOCKS = ON, ALLOW_PAGE_LOCKS = ON) ON [PRIMARY]",
    ],
    [
      "hand",
      "both",
      "CREATE TABLE dbo.Users (Id int IDENTITY(1,1) NOT NULL PRIMARY KEY, Email nvarchar(255) NOT NULL UNIQUE, CreatedAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME())",
    ],
    [
      "hand",
      "sql-lite",
      "CREATE TABLE dbo.Products (Id int NOT NULL, Price decimal(10,2) NOT NULL, Qty int NOT NULL, Total AS (Price * Qty) PERSISTED, CONSTRAINT PK_Products PRIMARY KEY CLUSTERED (Id))",
    ],
    ["hand", "both", "CREATE TABLE #staging (Id int, Payload nvarchar(max))"],
    [
      "hand",
      "sql-lite",
      "CREATE TABLE dbo.Employee (EmployeeID int NOT NULL PRIMARY KEY CLUSTERED, Name nvarchar(100) NOT NULL, ValidFrom datetime2 GENERATED ALWAYS AS ROW START NOT NULL, ValidTo datetime2 GENERATED ALWAYS AS ROW END NOT NULL, PERIOD FOR SYSTEM_TIME (ValidFrom, ValidTo)) WITH (SYSTEM_VERSIONING = ON (HISTORY_TABLE = dbo.EmployeeHistory))",
    ],
    [
      "hand",
      "sql-lite",
      "CREATE TABLE dbo.Sessions (Id int NOT NULL PRIMARY KEY NONCLUSTERED HASH WITH (BUCKET_COUNT = 1024), Data varbinary(8000)) WITH (MEMORY_OPTIMIZED = ON, DURABILITY = SCHEMA_ONLY)",
    ],
    [
      "hand",
      "sql-lite",
      "CREATE TABLE dbo.People (Id int NOT NULL, Email varchar(100) MASKED WITH (FUNCTION = 'email()') NULL)",
    ],
    [
      "hand",
      "sql-lite",
      "CREATE TABLE dbo.Docs (Id uniqueidentifier ROWGUIDCOL NOT NULL UNIQUE DEFAULT NEWSEQUENTIALID(), Body varbinary(max) FILESTREAM NULL)",
    ],
    [
      "hand",
      "sql-lite",
      "CREATE TABLE dbo.Sales (Id int NOT NULL, SaleDate date NOT NULL, INDEX IX_Sales_Date NONCLUSTERED (SaleDate)) ON ps_Sales(SaleDate) WITH (DATA_COMPRESSION = PAGE)",
    ],
    [
      "hand",
      "sql-lite",
      "CREATE UNIQUE NONCLUSTERED INDEX UX_Users_Email ON dbo.Users (Email) WHERE Email IS NOT NULL",
    ],
    ["hand", "sql-lite", "CREATE CLUSTERED COLUMNSTORE INDEX CCI_Sales ON dbo.Sales"],
    ["migration", "both", "ALTER TABLE dbo.Users ADD LastLogin datetime2 NULL"],
    ["migration", "both", "ALTER TABLE dbo.Users ALTER COLUMN Email nvarchar(320) NOT NULL"],
    ["migration", "both", "ALTER TABLE dbo.Users DROP COLUMN LastLogin"],
    ["migration", "sql-lite", "ALTER TABLE dbo.Users DROP CONSTRAINT IF EXISTS DF_Users_CreatedAt"],
    ["migration", "sql-lite", "ALTER TABLE dbo.Users ADD CONSTRAINT DF_Users_Active DEFAULT 1 FOR Active"],
    ["migration", "both", "ALTER TABLE dbo.Users NOCHECK CONSTRAINT ALL"],
    ["migration", "sql-lite", "ALTER TABLE dbo.Users SET (LOCK_ESCALATION = AUTO)"],
    ["migration", "both", "ALTER TABLE dbo.Users DISABLE TRIGGER ALL"],
    ["drop", "both", "DROP INDEX IX_Orders_CustomerID ON dbo.Orders"],
    ["drop", "both", "DROP TABLE IF EXISTS dbo.Users"],
    ["drop", "sql-lite", "DROP INDEX IF EXISTS [IX_Orders_CustomerID] ON [dbo].[Orders] WITH (ONLINE = OFF)"],
    ["drop", "sql-lite", "DROP INDEX dbo.Orders.IX_Orders_CustomerID"],
    ["ssms", "both", "IF OBJECT_ID('dbo.Users', 'U') IS NOT NULL DROP TABLE dbo.Users"],
  ]),
  ...section("queries", [
    ["hand", "both", "SELECT TOP (5) * FROM dbo.Orders"],
    ["hand", "sql-lite", "SELECT TOP 5 WITH TIES Name FROM dbo.Products ORDER BY Price"],
    ["hand", "sql-lite", "SELECT * FROM dbo.Orders ORDER BY OrderDate OFFSET 10 ROWS FETCH NEXT 10 ROWS ONLY"],
    ["hand", "sql-lite", "SELECT Id INTO #tmp FROM dbo.Users"],
    [
      "hand",
      "both",
      "SELECT u.Name, o.Total FROM dbo.Users u CROSS APPLY (SELECT TOP 1 Total FROM dbo.Orders WHERE UserId = u.Id) o",
    ],
    ["hand", "both", "SELECT * FROM dbo.Orders WITH (NOLOCK)"],
    ["hand", "both", "WITH cte AS (SELECT 1 AS n) SELECT n FROM cte"],
    ["hand", "sql-lite", "SELECT Id FROM dbo.Users FOR JSON PATH"],
    ["hand", "sql-lite", "SELECT Id FROM dbo.Users FOR XML PATH('row')"],
    [
      "hand",
      "both",
      "SELECT * FROM (SELECT Year, Amount FROM dbo.Sales) s PIVOT (SUM(Amount) FOR Year IN ([2023], [2024])) p",
    ],
    ["hand", "sql-lite", "SELECT * FROM dbo.Sales UNPIVOT (Amount FOR Quarter IN (Q1, Q2, Q3, Q4)) u"],
    ["hand", "sql-lite", "SELECT * FROM dbo.Orders TABLESAMPLE (10 PERCENT)"],
    ["hand", "both", "SELECT * FROM dbo.Prices FOR SYSTEM_TIME AS OF '2024-01-01'"],
    ["hand", "sql-lite", "SELECT * FROM OPENJSON(@json) WITH (Id int '$.id', Name nvarchar(50) '$.name')"],
    ["hand", "sql-lite", "SELECT Id FROM dbo.Orders WHERE CustomerId = @c OPTION (RECOMPILE)"],
    ["hand", "sql-lite", "SELECT k.[KEY], k.RANK FROM CONTAINSTABLE(dbo.Docs, Body, 'sql') k"],
    ["hand", "sql-lite", "WITH XMLNAMESPACES ('urn:x' AS x) SELECT Id AS [x:id] FROM dbo.Users FOR XML RAW"],
    [
      "hand",
      "sql-lite",
      "SELECT Id FROM dbo.Users UNION ALL SELECT Id FROM dbo.Admins EXCEPT SELECT Id FROM dbo.Banned",
    ],
    ["hand", "both", "SELECT o.Id FROM dbo.Orders o LEFT OUTER JOIN dbo.Users u ON u.Id = o.UserId WHERE u.Id IS NULL"],
    ["hand", "both", "SELECT Id FROM dbo.Users WHERE Id IN (SELECT UserId FROM dbo.Orders) AND EXISTS (SELECT 1)"],
    ["hand", "both", "SELECT CustomerId, COUNT(*) FROM dbo.Orders GROUP BY ROLLUP (CustomerId) HAVING COUNT(*) > 1"],
    ["hand", "both", "WITH r AS (SELECT 1 AS n UNION ALL SELECT n + 1 FROM r WHERE n < 10) SELECT n FROM r"],
    ["hand", "both", "SELECT @n = COUNT(*) FROM dbo.Users"],
    ["hand", "sql-lite", "SELECT * FROM dbo.Orders o INNER HASH JOIN dbo.Users u ON u.Id = o.UserId"],
    ["hand", "both", "SELECT Id FROM dbo.Users WHERE Score > ALL (SELECT Score FROM dbo.Admins)"],
  ]),
  ...section("expressions", [
    ["hand", "sql-lite", "SELECT TRY_CAST('1' AS int)"],
    ["hand", "both", "SELECT CAST(1 AS bigint), CONVERT(varchar(10), GETDATE(), 120)"],
    ["hand", "both", "SELECT IIF(1 > 0, 'a', 'b')"],
    ["hand", "sql-lite", "SELECT 'a' COLLATE Latin1_General_BIN"],
    ["hand", "both", "SELECT ROW_NUMBER() OVER (PARTITION BY a ORDER BY b) FROM t"],
    ["hand", "sql-lite", "SELECT STRING_AGG(Name, ', ') WITHIN GROUP (ORDER BY Name) FROM dbo.Users"],
  ]),
  ...section("types and lexical", [
    ["hand", "both", "SELECT N'x', 0x1F, $1.50, [bracketed name], \"quoted\""],
    ["hand", "both", "SELECT 1 /* nested /* comment */ */"],
    [
      "hand",
      "sql-lite",
      "CREATE TABLE t (a nvarchar(max), b varbinary(max), c datetime2(7), d uniqueidentifier, e xml)",
    ],
  ]),
  ...section("DML", [
    ["hand", "both", "INSERT INTO dbo.Users (Email) OUTPUT inserted.Id VALUES (N'a@b.c')"],
    ["hand", "sql-lite", "UPDATE u SET u.Name = o.Name FROM dbo.Users u JOIN dbo.Others o ON o.Id = u.Id"],
    ["hand", "both", "DELETE TOP (10) FROM dbo.Log"],
    [
      "hand",
      "sql-lite",
      "MERGE dbo.Target AS t USING dbo.Source AS s ON t.Id = s.Id WHEN MATCHED THEN UPDATE SET t.V = s.V WHEN NOT MATCHED THEN INSERT (Id, V) VALUES (s.Id, s.V);",
    ],
    ["hand", "both", "TRUNCATE TABLE dbo.Log"],
    ["hand", "sql-lite", "DELETE FROM dbo.Log OUTPUT deleted.Id INTO @deleted (Id) WHERE Created < '2020-01-01'"],
    ["hand", "both", "WITH c AS (SELECT Id FROM dbo.Users) UPDATE c SET Id = Id + 1"],
    ["hand", "both", "DELETE l FROM dbo.Log l JOIN dbo.Users u ON u.Id = l.UserId"],
    ["hand", "sql-lite", "TRUNCATE TABLE dbo.Log WITH (PARTITIONS (1, 3 TO 5))"],
    ["hand", "sql-lite", "INSERT TOP (10) INTO dbo.Archive (Id) SELECT Id FROM dbo.Log ORDER BY Id"],
    [
      "hand",
      "sql-lite",
      "MERGE dbo.Target WITH (HOLDLOCK) AS t USING dbo.Source AS s ON t.Id = s.Id WHEN NOT MATCHED BY SOURCE THEN DELETE OUTPUT $action, deleted.Id;",
    ],
    ["hand", "sql-lite", "UPDATE dbo.Users WITH (ROWLOCK) SET Name = DEFAULT, Visits += 1 WHERE Id = 1"],
  ]),
  ...section("transactions and session", [
    ["hand", "both", "BEGIN TRANSACTION"],
    ["hand", "sql-lite", "COMMIT"],
    ["hand", "sql-lite", "SAVE TRANSACTION sp1"],
    ["hand", "sql-lite", "ROLLBACK TRANSACTION sp1"],
    [
      "hand",
      "sql-lite",
      "BEGIN TRY BEGIN TRAN; UPDATE dbo.Users SET Visits = 0; COMMIT; END TRY BEGIN CATCH IF @@TRANCOUNT > 0 ROLLBACK; THROW; END CATCH",
    ],
    ["hand", "both", "SET NOCOUNT ON"],
    ["hand", "both", "USE master"],
    ["hand", "sql-lite", "SET NOCOUNT, XACT_ABORT ON"],
    ["hand", "both", "SET TRANSACTION ISOLATION LEVEL READ COMMITTED"],
    ["hand", "sql-lite", "SET IDENTITY_INSERT dbo.Users ON"],
    ["hand", "both", "SET DATEFORMAT ymd"],
    ["hand", "sql-lite", "SET @x = 1"],
    ["hand", "sql-lite", "SET @x += 1"],
  ]),
  ...section("utility and maintenance", [
    ["hand", "both", "EXEC dbo.usp_DoThing @a = 1"],
    ["hand", "both", "DECLARE @x int = 1"],
    ["hand", "sql-lite", "DECLARE @r int EXEC @r = dbo.usp_DoThing @a = 1, @b = @x OUTPUT"],
    ["hand", "both", "PRINT N'done'"],
    ["hand", "sql-lite", "EXEC sp_executesql N'SELECT 1'"],
    ["hand", "both", "DECLARE @t TABLE (Id int PRIMARY KEY, Name nvarchar(50))"],
    ["hand", "both", "IF @x > 0 SELECT 1 ELSE SELECT 2"],
    ["hand", "sql-lite", "IF @x > 0 BEGIN SELECT 1; SELECT 2 END ELSE BEGIN SELECT 3 END"],
    ["hand", "sql-lite", "DISABLE TRIGGER trg_Users_Audit ON dbo.Users"],
    ["hand", "sql-lite", "THROW 50000, 'boom', 1"],
    ["hand", "sql-lite", "WHILE @i < 10 BEGIN SET @i += 1 END"],
    ["hand", "sql-lite", "RAISERROR ('x', 16, 1)"],
    ["hand", "sql-lite", "WAITFOR DELAY '00:00:01'"],
    [
      "hand",
      "both",
      "DECLARE c CURSOR LOCAL FAST_FORWARD FOR SELECT Id FROM dbo.Users OPEN c FETCH NEXT FROM c INTO @id CLOSE c DEALLOCATE c",
    ],
    ["hand", "sql-lite", "EXEC dbo.usp_DoThing WITH RESULT SETS ((Id int))"],
    ["hand", "sql-lite", "EXECUTE AS USER = 'app' REVERT"],
  ]),
  ...section("scripts and batches", [
    [
      "ssms",
      "both",
      "USE [master]\nGO\nSET ANSI_NULLS ON\nGO\nSET QUOTED_IDENTIFIER ON\nGO\nCREATE TABLE [dbo].[Users]([Id] [int] IDENTITY(1,1) NOT NULL, [Name] [nvarchar](100) NULL, CONSTRAINT [PK_Users] PRIMARY KEY CLUSTERED ([Id] ASC)) ON [PRIMARY]\nGO\n",
    ],
    [
      "ssms",
      "sql-lite",
      "DROP VIEW IF EXISTS [dbo].[vUsers]\nGO\nCREATE VIEW [dbo].[vUsers] AS SELECT [Id] FROM [dbo].[Users]\nGO\n",
    ],
    ["hand", "sql-lite", "SELECT 1\nGO 2\nSELECT 2"],
    ["hand", "sql-lite", "DROP PROCEDURE IF EXISTS dbo.usp_DoThing\nGO"],
    [
      "ssms",
      "sql-lite",
      "IF NOT EXISTS (SELECT * FROM sys.objects WHERE object_id = OBJECT_ID(N'[dbo].[Users]') AND type in (N'U'))\nBEGIN\nCREATE TABLE [dbo].[Users]([Id] [int] NOT NULL)\nEND\nGO\n",
    ],
    [
      "ssms",
      "both",
      "IF NOT EXISTS (SELECT * FROM sys.views WHERE object_id = OBJECT_ID(N'[dbo].[vUsers]'))\nEXEC dbo.sp_executesql @statement = N'CREATE VIEW [dbo].[vUsers] AS SELECT 1 AS a'\nGO\n",
    ],
    [
      "ssms",
      "both",
      "EXEC sys.sp_addextendedproperty @name=N'MS_Description', @value=N'The users' , @level0type=N'SCHEMA',@level0name=N'dbo', @level1type=N'TABLE',@level1name=N'Users'\nGO\n",
    ],
    [
      "ssms",
      "sql-lite",
      "SET ANSI_NULLS ON\nGO\nSET QUOTED_IDENTIFIER ON\nGO\nCREATE PROCEDURE [dbo].[usp_DoThing] @a [int]\nAS\nBEGIN\n\tSET NOCOUNT ON;\n\tSELECT @a\nEND\nGO\n",
    ],
    [
      "ssms",
      "sql-lite",
      "CREATE TRIGGER [dbo].[trg] ON [dbo].[Users] AFTER INSERT AS BEGIN SET NOCOUNT ON END\nGO\nALTER TABLE [dbo].[Users] ENABLE TRIGGER [trg]\nGO\n",
    ],
  ]),
  ...section("other schema objects", [
    ["hand", "both", "CREATE VIEW dbo.v AS SELECT 1 AS a"],
    ["hand", "sql-lite", "CREATE OR ALTER VIEW dbo.v WITH SCHEMABINDING AS SELECT Id FROM dbo.Users WITH CHECK OPTION"],
    ["hand", "both", "CREATE PROCEDURE dbo.p @a int AS SELECT @a"],
    ["hand", "sql-lite", "CREATE OR ALTER PROCEDURE dbo.p @a int = 1 OUTPUT WITH RECOMPILE AS BEGIN SET @a = 2 END"],
    ["hand", "sql-lite", "CREATE FUNCTION dbo.f (@a int) RETURNS int AS BEGIN RETURN @a + 1 END"],
    ["hand", "sql-lite", "CREATE FUNCTION dbo.f (@a int) RETURNS TABLE AS RETURN (SELECT @a AS a)"],
    ["hand", "sql-lite", "CREATE FUNCTION dbo.f () RETURNS @t TABLE (a int) AS BEGIN INSERT @t VALUES (1) RETURN END"],
    ["hand", "sql-lite", "CREATE TRIGGER dbo.trg ON dbo.Users AFTER INSERT, UPDATE AS SET NOCOUNT ON"],
    ["hand", "both", "CREATE TRIGGER trg ON DATABASE FOR CREATE_TABLE AS PRINT 'created'"],
    [
      "hand",
      "sql-lite",
      "CREATE PROCEDURE dbo.usp_Get @id int AS BEGIN SET NOCOUNT ON; BEGIN TRY SELECT * FROM dbo.Users WHERE Id = @id; END TRY BEGIN CATCH THROW; END CATCH END",
    ],
    [
      "hand",
      "sql-lite",
      "CREATE TRIGGER dbo.trg_Name ON dbo.Users AFTER UPDATE AS IF UPDATE(Name) RAISERROR ('renamed', 10, 1)",
    ],
    ["hand", "sql-lite", "CREATE SCHEMA app AUTHORIZATION dbo"],
    ["hand", "sql-lite", "CREATE SEQUENCE dbo.s START WITH 1 INCREMENT BY 1"],
    ["hand", "sql-lite", "CREATE TYPE dbo.IdList AS TABLE (Id int NOT NULL PRIMARY KEY)"],
    ["hand", "both", "CREATE TYPE dbo.Phone FROM varchar(20) NOT NULL"],
    ["hand", "sql-lite", "CREATE SYNONYM dbo.Customers FOR Sales.dbo.Customers"],
    ["hand", "sql-lite", "DROP SEQUENCE IF EXISTS dbo.s"],
    ["hand", "sql-lite", "DROP SCHEMA IF EXISTS app"],
    ["hand", "both", "CREATE DATABASE Shop COLLATE Latin1_General_CI_AS"],
  ]),
  ...section("roles and privileges", [
    ["hand", "sql-lite", "GRANT SELECT ON SCHEMA::dbo TO app_reader"],
    ["hand", "both", "DENY DELETE ON dbo.Users TO app_reader"],
    ["hand", "sql-lite", "GRANT EXECUTE ON dbo.usp_DoThing TO app_user WITH GRANT OPTION"],
    ["hand", "sql-lite", "REVOKE INSERT, UPDATE ON dbo.Users FROM app_reader CASCADE"],
    ["hand", "sql-lite", "CREATE LOGIN app_login WITH PASSWORD = 'pw', CHECK_POLICY = OFF"],
    ["hand", "sql-lite", "CREATE USER app_user FOR LOGIN app_login WITH DEFAULT_SCHEMA = dbo"],
    ["hand", "sql-lite", "CREATE ROLE app_reader AUTHORIZATION dbo"],
    ["hand", "both", "ALTER ROLE db_datareader ADD MEMBER app_user"],
    ["hand", "sql-lite", "DROP USER IF EXISTS app_user"],
  ]),
];
