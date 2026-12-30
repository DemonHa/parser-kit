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

-- WHILE @i < 10 BEGIN SET @i += 1; IF @i = 5 CONTINUE; IF @i = 8 BREAK; END
WHILE @i < 10
  BEGIN
    SET @i += 1;
    IF @i = 5 CONTINUE;
    IF @i = 8 BREAK;
  END;

-- WHILE EXISTS (SELECT * FROM dbo.queue WHERE processed = 0 AND attempts < 3 AND created_at > @since) DELETE TOP (100) FROM dbo.queue
WHILE
  EXISTS (
    SELECT *
    FROM dbo.queue
    WHERE processed = 0 AND attempts < 3 AND created_at > @since
  )
  DELETE TOP (100) FROM dbo.queue;

-- retry: SET @n += 1 IF @n < 3 GOTO retry
retry:;

-- retry: SET @n += 1 IF @n < 3 GOTO retry
SET @n += 1;

-- retry: SET @n += 1 IF @n < 3 GOTO retry
IF @n < 3 GOTO retry;

-- GO: PRINT 1
GO:;

-- GO: PRINT 1
PRINT 1;

-- Done: RETURN
Done:;

-- Done: RETURN
RETURN;

-- RETURN @status
RETURN @status;

-- RETURN (SELECT COUNT(*) FROM dbo.orders WHERE customer_id = @customer_id AND status = 'open' AND total > 100)
RETURN
  (
    SELECT COUNT(*)
    FROM dbo.orders
    WHERE customer_id = @customer_id AND status = 'open' AND total > 100
  );

-- RETURN SELECT 1
RETURN;

-- RETURN SELECT 1
SELECT 1;

-- WAITFOR DELAY '00:00:05'
WAITFOR DELAY '00:00:05';

-- WAITFOR TIME @at
WAITFOR TIME @at;

-- BEGIN TRY INSERT t VALUES (1) END TRY BEGIN CATCH THROW; END CATCH
BEGIN TRY
  INSERT t VALUES (1);
END TRY
BEGIN CATCH
  THROW;
END CATCH;

-- BEGIN TRY SELECT 1 END TRY BEGIN CATCH END CATCH
BEGIN TRY
  SELECT 1;
END TRY
BEGIN CATCH
END CATCH;

-- BEGIN TRY BEGIN TRAN; UPDATE t SET a = 1; COMMIT TRAN; END TRY BEGIN CATCH IF @@TRANCOUNT > 0 ROLLBACK TRAN; THROW 50001, N'update failed', 1; END CATCH
BEGIN TRY
  BEGIN TRAN;
  UPDATE t SET a = 1;
  COMMIT TRAN;
END TRY
BEGIN CATCH
  IF @@TRANCOUNT > 0 ROLLBACK TRAN;
  THROW 50001, N'update failed', 1;
END CATCH;

-- THROW -1, @message, @state
THROW -1, @message, @state;

-- lbl: THROW 50000, 'x', 1
lbl:;

-- lbl: THROW 50000, 'x', 1
THROW 50000, 'x', 1;

-- RAISERROR ('x', 16, 1)
RAISERROR ('x', 16, 1);

-- RAISERROR (N'The value %d is out of range for the column %s, which takes at most %d', 16, 1, @value, @column, @max) WITH NOWAIT, LOG
RAISERROR (
  N'The value %d is out of range for the column %s, which takes at most %d',
  16,
  1,
  @value,
  @column,
  @max
) WITH NOWAIT, LOG;

-- BEGIN TRAN
BEGIN TRAN;

-- BEGIN TRANSACTION [load 1] WITH MARK N'nightly load'
BEGIN TRANSACTION [load 1] WITH MARK N'nightly load';

-- BEGIN DISTRIBUTED TRAN @t WITH MARK
BEGIN DISTRIBUTED TRAN @t WITH MARK;

-- COMMIT
COMMIT;

-- COMMIT TRANSACTION @t WITH (DELAYED_DURABILITY = ON)
COMMIT TRANSACTION @t WITH (DELAYED_DURABILITY = ON);

-- COMMIT WORK
COMMIT WORK;

-- ROLLBACK TRAN sp1
ROLLBACK TRAN sp1;

-- ROLLBACK WORK
ROLLBACK WORK;

-- SAVE TRANSACTION sp1
SAVE TRANSACTION sp1;

-- DECLARE c CURSOR FOR SELECT 1
DECLARE c CURSOR FOR SELECT 1;

-- DECLARE orders_cursor CURSOR LOCAL FAST_FORWARD READ_ONLY FOR SELECT id, customer_id, total FROM dbo.orders WHERE status = 0 ORDER BY id
DECLARE orders_cursor CURSOR LOCAL FAST_FORWARD READ_ONLY
  FOR
    SELECT id, customer_id, total FROM dbo.orders WHERE status = 0 ORDER BY id;

-- DECLARE [c d] INSENSITIVE SCROLL CURSOR FOR SELECT a FROM t FOR READ ONLY
DECLARE [c d] INSENSITIVE SCROLL CURSOR FOR SELECT a FROM t FOR READ ONLY;

-- DECLARE c CURSOR GLOBAL FOR SELECT a, b FROM t FOR UPDATE OF a, t.b
DECLARE c CURSOR GLOBAL FOR SELECT a, b FROM t FOR UPDATE OF a, t.b;

-- DECLARE [symmetric] CURSOR FOR SELECT 1 FOR UPDATE
DECLARE [symmetric] CURSOR FOR SELECT 1 FOR UPDATE;

-- DECLARE @c CURSOR, @n int
DECLARE @c CURSOR, @n int;

-- SET @c = CURSOR LOCAL STATIC FOR SELECT a FROM t
SET @c = CURSOR LOCAL STATIC FOR SELECT a FROM t;

-- OPEN c
OPEN c;

-- OPEN GLOBAL [global]
OPEN GLOBAL global;

-- CLOSE [master]
CLOSE [master];

-- DEALLOCATE @c
DEALLOCATE @c;

-- FETCH c
FETCH c;

-- FETCH FROM GLOBAL c INTO @a
FETCH FROM GLOBAL c INTO @a;

-- FETCH NEXT FROM c INTO @customer_id, @total, @status, @a_variable_with_a_long_name, @another_one
FETCH NEXT FROM c
  INTO @customer_id, @total, @status, @a_variable_with_a_long_name, @another_one;

-- FETCH ABSOLUTE -5 FROM @c
FETCH ABSOLUTE -5 FROM @c;

-- FETCH RELATIVE @n FROM c
FETCH RELATIVE @n FROM c;

-- FETCH next
FETCH next;

-- EXEC p WITH RECOMPILE
EXEC p WITH RECOMPILE;

-- EXEC dbo.report @from = '2026-01-01', @to = '2026-12-31' WITH RECOMPILE, RESULT SETS ((id int NOT NULL, name nvarchar(100) COLLATE Latin1_General_CI_AS NULL), AS OBJECT dbo.t, AS TYPE dbo.tt, AS FOR XML)
EXEC dbo.report
  @from = '2026-01-01',
  @to = '2026-12-31'
  WITH RECOMPILE,
  RESULT SETS (
    (id int NOT NULL, name nvarchar(100) COLLATE Latin1_General_CI_AS NULL),
    AS OBJECT dbo.t,
    AS TYPE dbo.tt,
    AS FOR XML
  );

-- EXEC p WITH RESULT SETS UNDEFINED
EXEC p WITH RESULT SETS UNDEFINED;

-- EXEC ('SELECT ?, ?', 1, @x OUTPUT) AT [linked server]
EXEC ('SELECT ?, ?', 1, @x OUTPUT) AT [linked server];

-- EXEC ('SELECT 1') AS LOGIN = N't8_l1' AT DATA_SOURCE ds WITH RESULT SETS NONE
EXEC ('SELECT 1') AS LOGIN = N't8_l1' AT DATA_SOURCE ds WITH RESULT SETS NONE;

-- EXECUTE AS USER = 't8_u1' WITH NO REVERT
EXECUTE AS USER = 't8_u1' WITH NO REVERT;

-- EXEC AS LOGIN = @login WITH COOKIE INTO @cookie
EXEC AS LOGIN = @login WITH COOKIE INTO @cookie;

-- EXECUTE AS CALLER
EXECUTE AS CALLER;

-- REVERT
REVERT;

-- REVERT WITH COOKIE = @cookie
REVERT WITH COOKIE = @cookie;

-- SET @x.modify('delete /a')
SET @x.modify('delete /a');

-- SET @g.STSrid += 1
SET @g.STSrid += 1;

-- SET @p.[select].b = 1
SET @p.[select].b = 1;
