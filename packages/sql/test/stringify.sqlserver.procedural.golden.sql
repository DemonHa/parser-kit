-- SET NOCOUNT ON
SET NOCOUNT ON;

-- set ansi_nulls, ansi_padding off
SET ansi_nulls, ansi_padding OFF;

-- SET STATISTICS IO, TIME ON
SET STATISTICS IO, TIME ON;

-- SET OFFSETS SELECT, FROM ON
SET OFFSETS SELECT, FROM ON;

-- SET DATEFORMAT ymd
SET DATEFORMAT ymd;

-- SET DATEFIRST -1
SET DATEFIRST -1;

-- SET LANGUAGE N'us_english'
SET LANGUAGE N'us_english';

-- SET DEADLOCK_PRIORITY [select]
SET DEADLOCK_PRIORITY [select];

-- SET CONTEXT_INFO 0x01
SET CONTEXT_INFO 0x01;

-- SET DATEFORMAT $1
SET DATEFORMAT $1;

-- SET LOCK_TIMEOUT - 1
SET LOCK_TIMEOUT -1;

-- SET ROWCOUNT @n
SET ROWCOUNT @n;

-- SET FIPS_FLAGGER 'ENTRY'
SET FIPS_FLAGGER 'ENTRY';

-- SET TEXTSIZE 2048
SET TEXTSIZE 2048;

-- SET QUERY_GOVERNOR_COST_LIMIT 1.5
SET QUERY_GOVERNOR_COST_LIMIT 1.5;

-- SET IDENTITY_INSERT [dbo].[t] ON
SET IDENTITY_INSERT dbo.t ON;

-- SET IDENTITY_INSERT srv.db..t OFF
SET IDENTITY_INSERT srv.db..t OFF;

-- SET TRAN ISOLATION LEVEL REPEATABLE READ
SET TRAN ISOLATION LEVEL REPEATABLE READ;

-- SET TRANSACTION ISOLATION LEVEL READ UNCOMMITTED
SET TRANSACTION ISOLATION LEVEL READ UNCOMMITTED;

-- SET @a = 1
SET @a = 1;

-- SET @a += (SELECT MAX(x) FROM t)
SET @a += (SELECT MAX(x) FROM t);

-- SET @a ^= 0x0F
SET @a ^= 0x0F;

-- SET @greeting = N'hello, ' + @name + N', and a long tail that makes the line too long for its width'
SET @greeting =
  N'hello, ' + @name +
    N', and a long tail that makes the line too long for its width';

-- USE master
USE master;

-- USE [select]
USE [select];

-- USE [go]
USE [go];

-- USE master SET NOCOUNT ON SET @a = 1 SELECT @a
USE master;

-- USE master SET NOCOUNT ON SET @a = 1 SELECT @a
SET NOCOUNT ON;

-- USE master SET NOCOUNT ON SET @a = 1 SELECT @a
SET @a = 1;

-- USE master SET NOCOUNT ON SET @a = 1 SELECT @a
SELECT @a;

-- IF 1 = 1 SELECT 1
IF 1 = 1 SELECT 1;

-- IF EXISTS (SELECT * FROM sys.objects WHERE name = N'a long name to break the line') DROP TABLE dbo.t ELSE PRINT 'no'
IF
  EXISTS (
    SELECT * FROM sys.objects WHERE name = N'a long name to break the line'
  )
  DROP TABLE dbo.t;
ELSE
  PRINT 'no';

-- IF 1=1 SELECT 1; ELSE IF 2=2 SELECT 2 ELSE BEGIN SELECT 3; SELECT 4 END
IF 1 = 1
  SELECT 1;
ELSE
  IF 2 = 2
    SELECT 2;
  ELSE
    BEGIN
      SELECT 3;
      SELECT 4;
    END;

-- IF 1=1 IF 2=2 SELECT 1 ELSE SELECT 2
IF 1 = 1 IF 2 = 2 SELECT 1; ELSE SELECT 2;

-- IF NOT EXISTS (SELECT 1) BEGIN CREATE TABLE t (a int) END
IF NOT EXISTS (SELECT 1)
  BEGIN
    CREATE TABLE t (a int);
  END;

-- BEGIN SELECT 1 END
BEGIN
  SELECT 1;
END;

-- BEGIN BEGIN SET NOCOUNT ON; PRINT 'x' END END
BEGIN
  BEGIN
    SET NOCOUNT ON;
    PRINT 'x';
  END;
END;

-- BEGIN SELECT 1 END; WITH c AS (SELECT 1 a) SELECT a FROM c
BEGIN
  SELECT 1;
END;

-- BEGIN SELECT 1 END; WITH c AS (SELECT 1 a) SELECT a FROM c
WITH c AS (SELECT 1 a) SELECT a FROM c;

-- DECLARE @a int
DECLARE @a int;

-- DECLARE @a int = 1, @b AS varchar(10) = 'x', @@c money, @ int
DECLARE @a int = 1, @b varchar(10) = 'x', @@c money, @ int;

-- DECLARE @total decimal(12, 2) = (SELECT SUM(amount) FROM dbo.orders WHERE customer_id = 42)
DECLARE
  @total decimal(12, 2) =
    (SELECT SUM(amount) FROM dbo.orders WHERE customer_id = 42);

-- DECLARE @t TABLE (a int PRIMARY KEY, b int DEFAULT 1, INDEX ix (b))
DECLARE @t TABLE (a int PRIMARY KEY, b int DEFAULT 1, INDEX ix (b));

-- EXEC p
EXEC p;

-- EXECUTE dbo.p 1, 'a', N'b', $1, 0x1, NULL, -1, - $5, DEFAULT, abc, [a b], [go], [select]
EXEC dbo.p
  1,
  'a',
  N'b',
  $1,
  0x1,
  NULL,
  -1,
  -$5,
  DEFAULT,
  abc,
  [a b],
  [go],
  [select];

-- EXEC @r = p;2 @a = 1, @b = @x OUTPUT, @c = DEFAULT
EXEC @r = p;2 @a = 1, @b = @x OUTPUT, @c = DEFAULT;

-- EXEC @n
EXEC @n;

-- EXEC ..p
EXEC ..p;

-- EXEC sys.sp_addextendedproperty @name = N'MS_Description', @value = N'The customers', @level0type = N'SCHEMA', @level0name = N'dbo', @level1type = N'TABLE', @level1name = N'customer'
EXEC sys.sp_addextendedproperty
  @name = N'MS_Description',
  @value = N'The customers',
  @level0type = N'SCHEMA',
  @level0name = N'dbo',
  @level1type = N'TABLE',
  @level1name = N'customer';

-- EXEC ('SELECT 1' + @s + N'x')
EXEC ('SELECT 1' + @s + N'x');

-- PRINT 'a'
PRINT 'a';

-- PRINT N'a long message, ' + CAST(@n AS nvarchar(10)) + N', and a tail long enough to break the line'
PRINT
  N'a long message, ' + CAST(@n AS nvarchar(10)) +
    N', and a tail long enough to break the line';

-- DECLARE @a int SET @a = 1 PRINT @a EXEC p @a
DECLARE @a int;

-- DECLARE @a int SET @a = 1 PRINT @a EXEC p @a
SET @a = 1;

-- DECLARE @a int SET @a = 1 PRINT @a EXEC p @a
PRINT @a;

-- DECLARE @a int SET @a = 1 PRINT @a EXEC p @a
EXEC p @a;
