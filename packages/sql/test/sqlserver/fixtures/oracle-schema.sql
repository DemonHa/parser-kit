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
