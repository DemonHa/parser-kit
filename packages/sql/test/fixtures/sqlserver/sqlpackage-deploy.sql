-- From sqlpackage 170.4.83.3 (`/Action:Script`), SQL Server 2022 (16.0.4335.5) on Linux, 2026-12-29.
-- The source database held, all in dbo: tables customer and [order] (identity keys, a named default, a
-- unique key, a check, a cascading foreign key), a filtered index with INCLUDE, a view, a procedure with an
-- OUTPUT parameter, a schema-bound scalar function, an inline function, an AFTER UPDATE trigger and an
-- MS_Description extended property. Regenerate with (the connection strings are placeholders):
--   sqlpackage /Action:Extract /SourceConnectionString:"Server=<host>,<port>;User Id=sa;Password=<pw>;TrustServerCertificate=True;Database=<source>" /TargetFile:fx.dacpac
--   sqlpackage /Action:Script /SourceFile:fx.dacpac /TargetConnectionString:"Server=<host>,<port>;User Id=sa;Password=<pw>;TrustServerCertificate=True;Database=<empty>" /OutputPath:deploy.sql
-- Kept as the tool wrote it from its first object on, except: its sqlcmd-mode header (`:setvar`,
-- `:on error exit`, the SQLCMD-detection block) and its two batches switching to the target database are removed
-- (sqlcmd extensions are out of v1, and the oracle runs this in its own scratch database); line ends are
-- LF (the repository's rule for fixtures; fixtures.test.ts also reads it with CRLF) and the BOM is gone.
PRINT N'Creating Table [dbo].[customer]...';


GO
CREATE TABLE [dbo].[customer] (
    [id]      INT            IDENTITY (1, 1) NOT NULL,
    [name]    NVARCHAR (100) NOT NULL,
    [email]   VARCHAR (320)  NULL,
    [created] DATETIME2 (3)  NOT NULL,
    CONSTRAINT [pk_customer] PRIMARY KEY CLUSTERED ([id] ASC),
    CONSTRAINT [uq_customer_email] UNIQUE NONCLUSTERED ([email] ASC)
);


GO
PRINT N'Creating Table [dbo].[order]...';


GO
CREATE TABLE [dbo].[order] (
    [id]          INT             IDENTITY (1, 1) NOT NULL,
    [customer_id] INT             NOT NULL,
    [total]       DECIMAL (12, 2) NOT NULL,
    [status]      TINYINT         NOT NULL,
    CONSTRAINT [pk_order] PRIMARY KEY CLUSTERED ([id] ASC)
);


GO
PRINT N'Creating Index [dbo].[order].[ix_order_customer]...';


GO
CREATE NONCLUSTERED INDEX [ix_order_customer]
    ON [dbo].[order]([customer_id] ASC)
    INCLUDE([total]) WHERE ([status]=(0));


GO
PRINT N'Creating Default Constraint [dbo].[df_customer_created]...';


GO
ALTER TABLE [dbo].[customer]
    ADD CONSTRAINT [df_customer_created] DEFAULT (sysutcdatetime()) FOR [created];


GO
PRINT N'Creating Default Constraint [dbo].[df_order_status]...';


GO
ALTER TABLE [dbo].[order]
    ADD CONSTRAINT [df_order_status] DEFAULT ((0)) FOR [status];


GO
PRINT N'Creating Foreign Key [dbo].[fk_order_customer]...';


GO
ALTER TABLE [dbo].[order] WITH NOCHECK
    ADD CONSTRAINT [fk_order_customer] FOREIGN KEY ([customer_id]) REFERENCES [dbo].[customer] ([id]) ON DELETE CASCADE;


GO
PRINT N'Creating Check Constraint [dbo].[ck_order_total]...';


GO
ALTER TABLE [dbo].[order] WITH NOCHECK
    ADD CONSTRAINT [ck_order_total] CHECK ([total]>=(0));


GO
PRINT N'Creating Trigger [dbo].[order_status]...';


GO
CREATE TRIGGER dbo.order_status ON dbo.[order] AFTER UPDATE AS
IF UPDATE(status) PRINT 'status changed'
GO
PRINT N'Creating View [dbo].[open_orders]...';


GO
CREATE VIEW dbo.open_orders AS SELECT o.id, c.name, o.total FROM dbo.[order] o JOIN dbo.customer c ON c.id = o.customer_id WHERE o.status = 0
GO
PRINT N'Creating Function [dbo].[customer_total]...';


GO
CREATE FUNCTION dbo.customer_total (@customer_id int) RETURNS decimal(12,2) WITH SCHEMABINDING
AS
BEGIN
  RETURN (SELECT SUM(total) FROM dbo.[order] WHERE customer_id = @customer_id);
END
GO
PRINT N'Creating Function [dbo].[orders_of]...';


GO
CREATE FUNCTION dbo.orders_of (@customer_id int) RETURNS TABLE AS RETURN (SELECT id, total FROM dbo.[order] WHERE customer_id = @customer_id)
GO
PRINT N'Creating Procedure [dbo].[add_order]...';


GO
CREATE PROCEDURE dbo.add_order @customer_id int, @total decimal(12,2), @id int = NULL OUTPUT
AS
BEGIN
  SET NOCOUNT ON;
  INSERT INTO dbo.[order] (customer_id, total) VALUES (@customer_id, @total);
  SET @id = SCOPE_IDENTITY();
END
GO
PRINT N'Creating Extended Property [dbo].[customer].[MS_Description]...';


GO
EXECUTE sp_addextendedproperty @name = N'MS_Description', @value = N'Customers who order', @level0type = N'SCHEMA', @level0name = N'dbo', @level1type = N'TABLE', @level1name = N'customer';


GO
PRINT N'Checking existing data against newly created constraints';


GO
ALTER TABLE [dbo].[order] WITH CHECK CHECK CONSTRAINT [fk_order_customer];

ALTER TABLE [dbo].[order] WITH CHECK CHECK CONSTRAINT [ck_order_total];


GO
PRINT N'Update complete.';


GO
