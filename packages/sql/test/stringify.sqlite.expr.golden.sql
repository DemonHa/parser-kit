-- a = (b = c)
a = (b = c)

-- (a OR b) AND c
(a OR b) AND c

-- NOT (a AND b)
NOT (a AND b)

-- (NOT a) = b
(NOT a) = b

-- a + NOT b = c
a + NOT b = c

-- (a + NOT b) = c
(a + NOT b) = c

-- (a LIKE b) = 1
a LIKE b = 1

-- a LIKE (b LIKE c) ESCAPE d
a LIKE (b LIKE c) ESCAPE d

-- a LIKE b < (NOT c LIKE d) ESCAPE e
a LIKE (b < NOT c LIKE d) ESCAPE e

-- a LIKE b < NOT c LIKE d ESCAPE e
a LIKE b < NOT c LIKE d ESCAPE e

-- a BETWEEN (b BETWEEN c AND d) AND e
a BETWEEN b BETWEEN c AND d AND e

-- a BETWEEN (b AND c) AND d
a BETWEEN (b AND c) AND d

-- a BETWEEN NOT b AND c
a BETWEEN NOT b AND c

-- (a NOT NULL) = b
(a NOT NULL) = b

-- (a = b) NOT NULL
a = b NOT NULL

-- a IS (NOT b)
a IS (NOT b)

-- a IS NOT NULL + 1
a IS NOT NULL + 1

-- (a IS NOT NULL) + 1
(a IS NOT NULL) + 1

-- (a ISNULL) + 1
(a ISNULL) + 1

-- (- a) COLLATE nocase
-a COLLATE nocase

-- (a + b) COLLATE nocase
(a + b) COLLATE nocase

-- - (a * b)
-(a * b)

-- (a + b) * c
(a + b) * c

-- a - (b - c)
a - (b - c)

-- a || (b -> c)
a || (b -> c)

-- (a < b) < c
a < b < c

-- a < (b < c)
a < (b < c)

-- - -1
- -1

-- -(-a)
- -a

-- a - -b
a - -b

-- - - - a
- - -a

-- "select" + [order] + `key` + "a""b" + `a``b` + [a"b]
"select" + [order] + `key` + "a""b" + `a``b` + [a"b]

-- "t".'c' + 't'."c"
"t".'c' + 't'."c"

-- CAST(1 AS "int" [x] `y` 'z'(1, -2))
CAST(1 AS "int" [x] `y` 'z'(1, -2))

-- 'a' COLLATE "NOCASE" COLLATE 'binary' COLLATE [rtrim]
'a' COLLATE "NOCASE" COLLATE 'binary' COLLATE [rtrim]

-- 1 IN "log" + (1 IN [main].`log`)
(1 IN "log") + (1 IN [main].`log`)

-- "abs"(1) + [abs](1) + `abs`(1)
"abs"(1) + [abs](1) + `abs`(1)

-- a == b AND a <> b AND a != b
a == b AND a <> b AND a != b

-- a ISNULL AND a NOTNULL AND a NOT NULL AND a IS NULL
a ISNULL AND a NOTNULL AND a NOT NULL AND a IS NULL

-- count(ALL a) + count(DISTINCT a) + count(a)
count(ALL a) + count(DISTINCT a) + count(a)

-- group_concat(a ORDER BY b ASC NULLS FIRST, c DESC)
group_concat(a ORDER BY b ASC NULLS FIRST, c DESC)

-- x'aB' || X'Cd'
X'aB' || X'Cd'

-- 1_000 + 0Xff + 1.E5 + .5
1_000 + 0Xff + 1.E5 + .5

-- $a::b(c) + :x + @y + ?3 + #z + ?
$a::b(c) + :x + @y + ?3 + #z + ?

-- CURRENT_TIME || current_date || Current_Timestamp
CURRENT_TIME || CURRENT_DATE || CURRENT_TIMESTAMP

-- RAISE(IGNORE) + RAISE(rollback, 'a' || b)
RAISE(IGNORE) + RAISE(ROLLBACK, 'a' || b)

-- (a, b) = (1, (2, 3))
(a, b) = (1, (2, 3))

-- CASE WHEN aaaaaaaaaa = bbbbbbbbbb THEN cccccccccccccccc WHEN dddddddddd THEN eeeeeeeeee ELSE ffffffffff END
CASE
  WHEN aaaaaaaaaa = bbbbbbbbbb THEN cccccccccccccccc
  WHEN dddddddddd THEN eeeeeeeeee
  ELSE ffffffffff
END

-- coalesce(aaaaaaaaaaaaaaaa, bbbbbbbbbbbbbbbbbbbb, cccccccccccccccccccc, dddddddddddddddddddd, eeeeeeeeee)
coalesce(
  aaaaaaaaaaaaaaaa,
  bbbbbbbbbbbbbbbbbbbb,
  cccccccccccccccccccc,
  dddddddddddddddddddd,
  eeeeeeeeee
)

-- aaaaaaaaaaaaaaaa + bbbbbbbbbbbbbbbbbbbb * cccccccccccccccccccc - dddddddddddddddddddd / eeeeeeeeeeeeeee
aaaaaaaaaaaaaaaa + bbbbbbbbbbbbbbbbbbbb * cccccccccccccccccccc -
  dddddddddddddddddddd / eeeeeeeeeeeeeee

-- aaaaaaaaaaaa IN (bbbbbbbbbbbbbbbb, cccccccccccccccc, dddddddddddddddd, eeeeeeeeeeeeeeee, ffffffffffff)
aaaaaaaaaaaa IN (
  bbbbbbbbbbbbbbbb,
  cccccccccccccccc,
  dddddddddddddddd,
  eeeeeeeeeeeeeeee,
  ffffffffffff
)

-- count(DISTINCT aaaaaaaaaaaa ORDER BY bbbbbbbbbbbbbbb DESC) FILTER (WHERE cccccccccccccc > ddddddddddddddd)
count(
  DISTINCT aaaaaaaaaaaa ORDER BY bbbbbbbbbbbbbbb DESC
) FILTER (WHERE cccccccccccccc > ddddddddddddddd)

-- (SELECT max(a) FROM t) + 1
(SELECT max(a) FROM t) + 1

-- NOT EXISTS (SELECT 1 FROM t WHERE t.a = 1)
NOT EXISTS (SELECT 1 FROM t WHERE t.a = 1)

-- a NOT IN (SELECT a FROM t UNION SELECT b FROM u)
a NOT IN (SELECT a FROM t UNION SELECT b FROM u)

-- (a, b) IN ((SELECT 1, 2))
(a, b) IN ((SELECT 1, 2))

-- count(*) FILTER (WHERE a > 1) OVER (PARTITION BY b ORDER BY c ROWS BETWEEN 1 PRECEDING AND CURRENT ROW)
count(*) FILTER (WHERE a > 1) OVER (
  PARTITION BY b
  ORDER BY c
  ROWS BETWEEN 1 PRECEDING AND CURRENT ROW
)

-- sum(a) OVER w
sum(a) OVER w
