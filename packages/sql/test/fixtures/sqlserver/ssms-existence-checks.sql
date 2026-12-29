-- Hand-written in the shape SQL Server Management Studio's "Generate Scripts" writes with "Check for object
-- existence" on and "Script DROP and CREATE" set to drop and create (SSMS doesn't run on Linux): DROP … IF
-- EXISTS first, then each object behind an IF NOT EXISTS check, views and modules created through
-- sp_executesql (a CREATE VIEW or module must be first in its batch, so SSMS wraps it in a string), a
-- procedure created as a stub then altered. A trigger is created the same way and then disabled. No database switch and
-- no CREATE SCHEMA.
DROP TRIGGER IF EXISTS [dbo].[trg_Product_Insert]
GO
DROP PROCEDURE IF EXISTS [dbo].[usp_GetProduct]
GO
DROP VIEW IF EXISTS [dbo].[vProduct]
GO
DROP TABLE IF EXISTS [dbo].[Product]
GO
/****** Object:  Table [dbo].[Product]    Script Date: 12/29/2026 9:00:00 PM ******/
SET ANSI_NULLS ON
GO
SET QUOTED_IDENTIFIER ON
GO
IF NOT EXISTS (SELECT * FROM sys.objects WHERE object_id = OBJECT_ID(N'[dbo].[Product]') AND type in (N'U'))
BEGIN
CREATE TABLE [dbo].[Product](
	[Id] [int] NOT NULL,
	[Name] [nvarchar](50) NOT NULL,
	[Price] [money] NULL,
PRIMARY KEY CLUSTERED 
(
	[Id] ASC
)WITH (PAD_INDEX = OFF, STATISTICS_NORECOMPUTE = OFF, IGNORE_DUP_KEY = OFF, ALLOW_ROW_LOCKS = ON, ALLOW_PAGE_LOCKS = ON, OPTIMIZE_FOR_SEQUENTIAL_KEY = OFF) ON [PRIMARY]
) ON [PRIMARY]
END
GO
/****** Object:  View [dbo].[vProduct]    Script Date: 12/29/2026 9:00:00 PM ******/
SET ANSI_NULLS ON
GO
SET QUOTED_IDENTIFIER ON
GO
IF NOT EXISTS (SELECT * FROM sys.views WHERE object_id = OBJECT_ID(N'[dbo].[vProduct]'))
EXEC dbo.sp_executesql @statement = N'CREATE VIEW [dbo].[vProduct]
AS
SELECT Id, Name FROM dbo.Product WHERE Price IS NOT NULL
' 
GO
/****** Object:  Index [IX_Product_Name]    Script Date: 12/29/2026 9:00:00 PM ******/
IF NOT EXISTS (SELECT * FROM sys.indexes WHERE object_id = OBJECT_ID(N'[dbo].[Product]') AND name = N'IX_Product_Name')
CREATE NONCLUSTERED INDEX [IX_Product_Name] ON [dbo].[Product]
(
	[Name] ASC
)WITH (PAD_INDEX = OFF, STATISTICS_NORECOMPUTE = OFF, SORT_IN_TEMPDB = OFF, DROP_EXISTING = OFF, ONLINE = OFF, ALLOW_ROW_LOCKS = ON, ALLOW_PAGE_LOCKS = ON, OPTIMIZE_FOR_SEQUENTIAL_KEY = OFF) ON [PRIMARY]
GO
IF NOT EXISTS (SELECT * FROM sys.objects WHERE object_id = OBJECT_ID(N'[dbo].[DF_Product_Price]') AND type = 'D')
BEGIN
ALTER TABLE [dbo].[Product] ADD  CONSTRAINT [DF_Product_Price]  DEFAULT ((0)) FOR [Price]
END
GO
/****** Object:  StoredProcedure [dbo].[usp_GetProduct]    Script Date: 12/29/2026 9:00:00 PM ******/
SET ANSI_NULLS ON
GO
SET QUOTED_IDENTIFIER ON
GO
IF NOT EXISTS (SELECT * FROM sys.objects WHERE object_id = OBJECT_ID(N'[dbo].[usp_GetProduct]') AND type in (N'P', N'PC'))
BEGIN
EXEC dbo.sp_executesql @statement = N'CREATE PROCEDURE [dbo].[usp_GetProduct] AS' 
END
GO
ALTER PROCEDURE [dbo].[usp_GetProduct]
	@Id int
AS
BEGIN
	SET NOCOUNT ON;
	SELECT Id, Name, Price FROM dbo.Product WHERE Id = @Id;
END
GO
/****** Object:  Trigger [dbo].[trg_Product_Insert]    Script Date: 12/29/2026 9:00:00 PM ******/
SET ANSI_NULLS ON
GO
SET QUOTED_IDENTIFIER ON
GO
IF NOT EXISTS (SELECT * FROM sys.triggers WHERE object_id = OBJECT_ID(N'[dbo].[trg_Product_Insert]'))
EXEC dbo.sp_executesql @statement = N'CREATE TRIGGER [dbo].[trg_Product_Insert] ON [dbo].[Product]
AFTER INSERT
AS
SET NOCOUNT ON
' 
GO
DISABLE TRIGGER [dbo].[trg_Product_Insert] ON [dbo].[Product]
GO
IF NOT EXISTS (SELECT * FROM sys.fn_listextendedproperty(N'MS_Description' , N'SCHEMA',N'dbo', N'TABLE',N'Product', NULL,NULL))
	EXEC sys.sp_addextendedproperty @name=N'MS_Description', @value=N'Products for sale' , @level0type=N'SCHEMA',@level0name=N'dbo', @level1type=N'TABLE',@level1name=N'Product'
GO
