-- Hand-written in the shape SQL Server Management Studio's "Generate Scripts" writes (SSMS doesn't run on
-- Linux): an object header comment, then SET ANSI_NULLS ON / GO / SET QUOTED_IDENTIFIER ON / GO before each
-- object, bracketed names, tables ON [PRIMARY] with keys' WITH lists, defaults and constraints added by ALTER
-- TABLE after the tables, a CHECK CONSTRAINT after each WITH CHECK, ENABLE TRIGGER after each trigger, and
-- extended properties last. No database switch (the oracle runs it in its scratch database) and no CREATE SCHEMA (T8).
/****** Object:  Table [dbo].[Customer]    Script Date: 12/29/2026 9:00:00 PM ******/
SET ANSI_NULLS ON
GO
SET QUOTED_IDENTIFIER ON
GO
CREATE TABLE [dbo].[Customer](
	[Id] [int] IDENTITY(1,1) NOT NULL,
	[Name] [nvarchar](100) NOT NULL,
	[Email] [varchar](320) NULL,
	[Notes] [nvarchar](max) NULL,
	[Created] [datetime2](3) NOT NULL,
 CONSTRAINT [PK_Customer] PRIMARY KEY CLUSTERED 
(
	[Id] ASC
)WITH (PAD_INDEX = OFF, STATISTICS_NORECOMPUTE = OFF, IGNORE_DUP_KEY = OFF, ALLOW_ROW_LOCKS = ON, ALLOW_PAGE_LOCKS = ON, OPTIMIZE_FOR_SEQUENTIAL_KEY = OFF) ON [PRIMARY],
 CONSTRAINT [UQ_Customer_Email] UNIQUE NONCLUSTERED 
(
	[Email] ASC
)WITH (PAD_INDEX = OFF, STATISTICS_NORECOMPUTE = OFF, IGNORE_DUP_KEY = OFF, ALLOW_ROW_LOCKS = ON, ALLOW_PAGE_LOCKS = ON, OPTIMIZE_FOR_SEQUENTIAL_KEY = OFF) ON [PRIMARY]
) ON [PRIMARY] TEXTIMAGE_ON [PRIMARY]
GO
/****** Object:  Table [dbo].[Order]    Script Date: 12/29/2026 9:00:00 PM ******/
SET ANSI_NULLS ON
GO
SET QUOTED_IDENTIFIER ON
GO
CREATE TABLE [dbo].[Order](
	[Id] [int] IDENTITY(1,1) NOT NULL,
	[CustomerId] [int] NOT NULL,
	[Total] [decimal](12, 2) NOT NULL,
	[Status] [tinyint] NOT NULL,
	[TotalWithTax]  AS ([Total]*(1.2)) PERSISTED,
 CONSTRAINT [PK_Order] PRIMARY KEY CLUSTERED 
(
	[Id] ASC
)WITH (PAD_INDEX = OFF, STATISTICS_NORECOMPUTE = OFF, IGNORE_DUP_KEY = OFF, ALLOW_ROW_LOCKS = ON, ALLOW_PAGE_LOCKS = ON, OPTIMIZE_FOR_SEQUENTIAL_KEY = OFF) ON [PRIMARY]
) ON [PRIMARY]
GO
/****** Object:  View [dbo].[vOpenOrders]    Script Date: 12/29/2026 9:00:00 PM ******/
SET ANSI_NULLS ON
GO
SET QUOTED_IDENTIFIER ON
GO
CREATE VIEW [dbo].[vOpenOrders]
AS
SELECT o.Id, c.Name, o.Total
FROM dbo.[Order] AS o
INNER JOIN dbo.Customer AS c ON c.Id = o.CustomerId
WHERE (o.Status = 0)
GO
/****** Object:  Index [IX_Order_CustomerId]    Script Date: 12/29/2026 9:00:00 PM ******/
CREATE NONCLUSTERED INDEX [IX_Order_CustomerId] ON [dbo].[Order]
(
	[CustomerId] ASC
)
INCLUDE([Total]) WHERE ([Status]=(0))
WITH (PAD_INDEX = OFF, STATISTICS_NORECOMPUTE = OFF, SORT_IN_TEMPDB = OFF, DROP_EXISTING = OFF, ONLINE = OFF, ALLOW_ROW_LOCKS = ON, ALLOW_PAGE_LOCKS = ON, OPTIMIZE_FOR_SEQUENTIAL_KEY = OFF) ON [PRIMARY]
GO
ALTER TABLE [dbo].[Customer] ADD  CONSTRAINT [DF_Customer_Created]  DEFAULT (sysutcdatetime()) FOR [Created]
GO
ALTER TABLE [dbo].[Order] ADD  DEFAULT ((0)) FOR [Status]
GO
ALTER TABLE [dbo].[Order]  WITH CHECK ADD  CONSTRAINT [FK_Order_Customer] FOREIGN KEY([CustomerId])
REFERENCES [dbo].[Customer] ([Id])
ON DELETE CASCADE
GO
ALTER TABLE [dbo].[Order] CHECK CONSTRAINT [FK_Order_Customer]
GO
ALTER TABLE [dbo].[Order]  WITH CHECK ADD  CONSTRAINT [CK_Order_Total] CHECK  (([Total]>=(0)))
GO
ALTER TABLE [dbo].[Order] CHECK CONSTRAINT [CK_Order_Total]
GO
/****** Object:  StoredProcedure [dbo].[usp_AddOrder]    Script Date: 12/29/2026 9:00:00 PM ******/
SET ANSI_NULLS ON
GO
SET QUOTED_IDENTIFIER ON
GO
-- =============================================
-- Author:		parser-kit
-- Description:	Adds an order for a customer
-- =============================================
CREATE PROCEDURE [dbo].[usp_AddOrder]
	@CustomerId int,
	@Total decimal(12, 2),
	@OrderId int = NULL OUTPUT
AS
BEGIN
	-- SET NOCOUNT ON added to prevent extra result sets from
	-- interfering with SELECT statements.
	SET NOCOUNT ON;

	INSERT INTO dbo.[Order] (CustomerId, Total, Status) VALUES (@CustomerId, @Total, 0);
	SET @OrderId = SCOPE_IDENTITY();
END
GO
/****** Object:  UserDefinedFunction [dbo].[fn_CustomerTotal]    Script Date: 12/29/2026 9:00:00 PM ******/
SET ANSI_NULLS ON
GO
SET QUOTED_IDENTIFIER ON
GO
CREATE FUNCTION [dbo].[fn_CustomerTotal]
(
	@CustomerId int
)
RETURNS decimal(12, 2)
WITH SCHEMABINDING
AS
BEGIN
	DECLARE @Total decimal(12, 2);
	SELECT @Total = SUM(Total) FROM dbo.[Order] WHERE CustomerId = @CustomerId;
	RETURN ISNULL(@Total, 0);
END
GO
/****** Object:  UserDefinedFunction [dbo].[fn_OrdersOf]    Script Date: 12/29/2026 9:00:00 PM ******/
SET ANSI_NULLS ON
GO
SET QUOTED_IDENTIFIER ON
GO
CREATE FUNCTION [dbo].[fn_OrdersOf]
(	
	@CustomerId int
)
RETURNS TABLE 
AS
RETURN 
(
	SELECT Id, Total FROM dbo.[Order] WHERE CustomerId = @CustomerId
)
GO
/****** Object:  UserDefinedFunction [dbo].[fn_BigOrders]    Script Date: 12/29/2026 9:00:00 PM ******/
SET ANSI_NULLS ON
GO
SET QUOTED_IDENTIFIER ON
GO
CREATE FUNCTION [dbo].[fn_BigOrders]
(
	@Min decimal(12, 2)
)
RETURNS 
@Result TABLE 
(
	Id int PRIMARY KEY,
	Total decimal(12, 2) NOT NULL
)
AS
BEGIN
	INSERT @Result SELECT Id, Total FROM dbo.[Order] WHERE Total >= @Min;
	RETURN 
END
GO
/****** Object:  Trigger [dbo].[trg_Order_Status]    Script Date: 12/29/2026 9:00:00 PM ******/
SET ANSI_NULLS ON
GO
SET QUOTED_IDENTIFIER ON
GO
CREATE TRIGGER [dbo].[trg_Order_Status] ON [dbo].[Order]
AFTER UPDATE
AS 
BEGIN
	SET NOCOUNT ON;
	IF UPDATE(Status) PRINT 'status changed';
END
GO
ALTER TABLE [dbo].[Order] ENABLE TRIGGER [trg_Order_Status]
GO
/****** Object:  DdlTrigger [trg_NoDropTable]    Script Date: 12/29/2026 9:00:00 PM ******/
SET ANSI_NULLS ON
GO
SET QUOTED_IDENTIFIER ON
GO
CREATE TRIGGER [trg_NoDropTable] ON DATABASE 
FOR DROP_TABLE
AS 
BEGIN
	SET NOCOUNT ON;
	PRINT 'Tables are dropped by migrations only';
END
GO
ENABLE TRIGGER [trg_NoDropTable] ON DATABASE
GO
EXEC sys.sp_addextendedproperty @name=N'MS_Description', @value=N'Customers who order' , @level0type=N'SCHEMA',@level0name=N'dbo', @level1type=N'TABLE',@level1name=N'Customer'
GO
EXEC sys.sp_addextendedproperty @name=N'MS_Description', @value=N'Order total, before tax' , @level0type=N'SCHEMA',@level0name=N'dbo', @level1type=N'TABLE',@level1name=N'Order', @level2type=N'COLUMN',@level2name=N'Total'
GO
