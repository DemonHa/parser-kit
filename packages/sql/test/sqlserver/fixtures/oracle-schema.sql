-- The oracle's seeded schema for the query and view checks (oracle.test.ts),
-- run in a database `parser_kit_query` that the test re-creates on each server
-- at the start of a run. Batches are separated by lines holding GO.
--
-- Rows hold duplicates, NULLs and ties, so DISTINCT, TOP … WITH TIES, PERCENT,
-- OFFSET / FETCH and the set operators each change a result.

CREATE TABLE t (a int, b int, c int, s varchar(10), d datetime2)
GO
INSERT INTO t VALUES
  (1, 1, 1, 'a', '2020-01-01'),
  (2, 1, NULL, 'b', '2020-01-02 10:20:30'),
  (2, 2, 3, 'bb', '2021-06-01'),
  (3, NULL, 4, NULL, NULL),
  (5, 5, 5, 'e', '2022-12-31'),
  (5, 5, 5, 'e', '2022-12-31'),
  (7, 2, 3, 'ab', '2020-01-01 10:20:30')
GO
CREATE TABLE u (a int, b int, c int, s varchar(10), d datetime2)
GO
INSERT INTO u VALUES
  (1, 2, 3, 'a', '2020-01-01'),
  (2, -1, NULL, 'x', NULL),
  (5, 5, 6, 'e', '2023-01-01'),
  (8, 0, 0, '', '2024-02-29')
GO
CREATE VIEW vt AS SELECT a, b FROM dbo.t
GO
CREATE FUNCTION f (@n int) RETURNS TABLE AS RETURN (SELECT a, b, c, s, d FROM dbo.t WHERE a >= @n)
GO
-- T5b: a system-versioned temporal table for FOR SYSTEM_TIME (FOR BROWSE rows
-- name it too, but never run: tedious never finishes reading browse-mode
-- metadata). Its periods are fixed,
-- not the clock's: both tables are filled while plain, then versioning is
-- turned on over them, so each FOR SYSTEM_TIME form returns its own rows.
CREATE TABLE tt_history (a int NOT NULL, b int, s varchar(10), vf datetime2 NOT NULL, vt_ datetime2 NOT NULL)
GO
INSERT INTO tt_history VALUES
  (1, 10, 'old', '2019-01-01', '2020-01-01'),
  (1, 11, 'older', '2020-01-01', '2021-01-01'),
  (2, 20, 'gone', '2019-06-01', '2020-06-01')
GO
CREATE TABLE tt (
  a int NOT NULL PRIMARY KEY,
  b int,
  s varchar(10),
  vf datetime2 NOT NULL,
  vt_ datetime2 NOT NULL
)
GO
INSERT INTO tt VALUES
  (1, 12, 'now', '2021-01-01', '9999-12-31 23:59:59.9999999'),
  (3, 30, 'new', '2021-06-01', '9999-12-31 23:59:59.9999999')
GO
ALTER TABLE tt ADD PERIOD FOR SYSTEM_TIME (vf, vt_)
GO
ALTER TABLE tt SET (SYSTEM_VERSIONING = ON (HISTORY_TABLE = dbo.tt_history))
