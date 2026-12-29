-- DROP TABLE t
DROP TABLE t;

-- DROP TABLE IF EXISTS [dbo].[Orders], [dbo].[Order Details], db..t, .#t
DROP TABLE IF EXISTS dbo.Orders, dbo.[Order Details], db..t, .#t;

-- DROP VIEW IF EXISTS dbo.v
DROP VIEW IF EXISTS dbo.v;

-- DROP PROCEDURE ..p
DROP PROCEDURE ..p;

-- DROP PROC IF EXISTS p, dbo.q
DROP PROC IF EXISTS p, dbo.q;

-- DROP FUNCTION dbo.f
DROP FUNCTION dbo.f;

-- DROP TRIGGER IF EXISTS tr1, tr2 ON DATABASE
DROP TRIGGER IF EXISTS tr1, tr2 ON DATABASE;

-- DROP TRIGGER tr ON ALL SERVER
DROP TRIGGER tr ON ALL SERVER;

-- DROP TRIGGER dbo.tr
DROP TRIGGER dbo.tr;

-- DROP INDEX IF EXISTS ix ON dbo.t WITH (ONLINE = ON, MAXDOP = 2, MOVE TO ps(a), FILESTREAM_ON [default])
DROP INDEX IF EXISTS
  ix ON dbo.t WITH (
    ONLINE = ON,
    MAXDOP = 2,
    MOVE TO ps(a),
    FILESTREAM_ON [default]
  );

-- DROP INDEX dbo.t.ix, t.ix2, ix3 ON u
DROP INDEX dbo.t.ix, t.ix2, ix3 ON u;

-- DROP INDEX ix ON t WITH (WAIT_AT_LOW_PRIORITY (MAX_DURATION = 1 MINUTES, ABORT_AFTER_WAIT = SELF))
DROP INDEX
  ix ON t WITH (
    WAIT_AT_LOW_PRIORITY (MAX_DURATION = 1 MINUTES, ABORT_AFTER_WAIT = SELF)
  );

-- DROP TABLE [select], [go], [GO], [exit], [quit], [reset], [ed], [a b]
DROP TABLE [select], [go], [GO], [exit], [quit], [reset], [ed], [a b];

-- DROP TABLE t DROP VIEW v DROP INDEX ix ON t SELECT 1
DROP TABLE t;

-- DROP TABLE t DROP VIEW v DROP INDEX ix ON t SELECT 1
DROP VIEW v;

-- DROP TABLE t DROP VIEW v DROP INDEX ix ON t SELECT 1
DROP INDEX ix ON t;

-- DROP TABLE t DROP VIEW v DROP INDEX ix ON t SELECT 1
SELECT 1;

-- DROP TABLE IF EXISTS dbo.a_table_with_a_long_name, dbo.another_table_with_a_long_name, dbo.and_a_third_one_too
DROP TABLE IF EXISTS
  dbo.a_table_with_a_long_name,
  dbo.another_table_with_a_long_name,
  dbo.and_a_third_one_too;
