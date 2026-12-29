-- select 1
SELECT 1;

-- create view z as values (1)
CREATE VIEW z AS VALUES (1);

-- drop view v
DROP VIEW v;

-- create table z as with c as (select 1 limit 1) select * from c
CREATE TABLE z AS WITH c AS (SELECT 1 LIMIT 1) SELECT * FROM c;

-- select distinct a, b as bee, c 'see' from t where a > 0 group by a, b having count(*) > 1 order by a desc nulls last limit 10 offset 5
SELECT DISTINCT a, b AS bee, c 'see'
FROM t
WHERE a > 0
GROUP BY a, b
HAVING count(*) > 1
ORDER BY a DESC NULLS LAST
LIMIT 10 OFFSET 5;

-- select all t.*, u.* from t, u where t.a = u.a
SELECT ALL t.*, u.* FROM t, u WHERE t.a = u.a;

-- select * from t as x indexed by ti left outer join u not indexed on x.a = u.a natural join v cross join main.t y
SELECT *
FROM
  t AS x INDEXED BY ti
  LEFT OUTER JOIN u NOT INDEXED ON x.a = u.a
  NATURAL JOIN v
  CROSS JOIN main.t y;

-- select * from (t join u using (a, b)) as j, json_each('[1, 2]') je, (select 1 as one) s right join (values (1)) on 1 full outer join t inner join u on 1
SELECT *
FROM
  (t JOIN u USING (a, b)) AS j,
  json_each('[1, 2]') je,
  (SELECT 1 AS one) s
  RIGHT JOIN (VALUES (1)) ON 1
  FULL OUTER JOIN t
  INNER JOIN u ON 1;

-- select a, sum(b) over w, count(*) over (w order by c rows between unbounded preceding and current row exclude ties) from t window w as (partition by a), w2 as (order by b range between 1 preceding and 1 following exclude no others)
SELECT
  a,
  sum(b) OVER w,
  count(*) OVER (
    w
    ORDER BY c
    ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW EXCLUDE TIES
  )
FROM t
WINDOW
  w AS (PARTITION BY a),
  w2 AS (
    ORDER BY b
    RANGE BETWEEN 1 PRECEDING AND 1 FOLLOWING EXCLUDE NO OTHERS
  );

-- select row_number() over (groups between current row and unbounded following exclude group), rank() over (rows 2 preceding exclude current row) from t
SELECT
  row_number() OVER (
    GROUPS BETWEEN CURRENT ROW AND UNBOUNDED FOLLOWING EXCLUDE GROUP
  ),
  rank() OVER (ROWS 2 PRECEDING EXCLUDE CURRENT ROW)
FROM t;

-- select a from t union all select b from u intersect select 1 except values (2), (3) union select 4 order by 1 limit 2, 3
SELECT a FROM t
UNION ALL
SELECT b FROM u
INTERSECT
SELECT 1
EXCEPT
VALUES (2), (3)
UNION
SELECT 4
ORDER BY 1
LIMIT 2, 3;

-- with recursive c(n) as materialized (select 1 union all select n + 1 from c limit 10), d as not materialized (values (1, 2)) select * from c, d
WITH RECURSIVE
  c (n) AS MATERIALIZED (SELECT 1 UNION ALL SELECT n + 1 FROM c LIMIT 10),
  d AS NOT MATERIALIZED (VALUES (1, 2))
SELECT * FROM c, d;

-- values (1, 'a'), (2, 'b')
VALUES (1, 'a'), (2, 'b');

-- create temp view if not exists main.z (a, b) as select a, b from t where a is not null
CREATE TEMP VIEW IF NOT EXISTS main.z (a, b) AS
  SELECT a, b FROM t WHERE a IS NOT NULL;

-- create temporary table if not exists z as select a, b from t
CREATE TEMPORARY TABLE IF NOT EXISTS z AS SELECT a, b FROM t;

-- drop view if exists main.z
DROP VIEW IF EXISTS main.z;

-- select "order" as [from], 'x' `y`, over, window, filter from t as "left" where over
SELECT "order" AS [from], 'x' `y`, over, window, filter
FROM t AS "left"
WHERE over;

-- select abs(1) over, a window from t window
SELECT abs(1) over, a window FROM t window;
