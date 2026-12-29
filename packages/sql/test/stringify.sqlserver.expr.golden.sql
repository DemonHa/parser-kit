-- 1.5E-3
1.5E-3

-- $-5
$-5

-- 0x1F
0x1F

-- N'it''s'
N'it''s'

-- NULL
NULL

-- db.s.t.a
db.s.t.a

-- a..b
a..b

-- [select].[a b]
[select].[a b]

-- next
[next]

-- @v
@v

-- @@ROWCOUNT
@@ROWCOUNT

-- t.$IDENTITY
t.$IDENTITY

-- db.$PARTITION.pf(1, 2)
db.$PARTITION.pf(1, 2)

-- 8 / -2 * 2
8 / -2 * 2

-- (8 / -2) * 2
(8 / -2) * 2

-- (~-1) * 2
(~-1) * 2

-- 1 + 1 << 2
1 + 1 << 2

-- - -1
- -1

-- d AT TIME ZONE 'U' + 'TC'
d AT TIME ZONE 'U' + 'TC'

-- (x COLLATE Latin1_General_CS_AS) COLLATE Latin1_General_CI_AS
(x COLLATE Latin1_General_CS_AS) COLLATE Latin1_General_CI_AS

-- COUNT(*)
COUNT(*)

-- COUNT(DISTINCT a)
COUNT(DISTINCT a)

-- CURRENT_TIMESTAMP
CURRENT_TIMESTAMP

-- CAST(a AS national character varying(10))
CAST(a AS national character varying(10))

-- CAST(a AS xml(CONTENT dbo.sc))
CAST(a AS xml(CONTENT dbo.sc))

-- TRY_CONVERT(int, 'x', 1 + 1)
TRY_CONVERT(int, 'x', 1 + 1)

-- TRY_PARSE('1' AS int USING N'de-DE')
TRY_PARSE('1' AS int USING N'de-DE')

-- IIF((a = 1 OR b = 1) AND NOT c > 2, 1, 0)
IIF((a = 1 OR b = 1) AND NOT c > 2, 1, 0)

-- CASE a WHEN 1 THEN 'x' WHEN 2 THEN 'y' ELSE 'z' END
CASE a WHEN 1 THEN 'x' WHEN 2 THEN 'y' ELSE 'z' END

-- NEXT VALUE FOR db.dbo.s + 1
NEXT VALUE FOR db.dbo.s + 1

-- TRIM(LEADING 'x' FROM a)
TRIM(LEADING 'x' FROM a)

-- TRIM(BOTH FROM a)
TRIM([BOTH] FROM a)

-- [a\
-- 
-- b]
[a
b]

-- 'a\
-- 
-- b'
'a
b'

-- SUM(a) OVER (PARTITION BY a, b ORDER BY c DESC, d ASC ROWS UNBOUNDED PRECEDING)
SUM(a) OVER (PARTITION BY a, b ORDER BY c DESC, d ASC ROWS UNBOUNDED PRECEDING)

-- SUM(a) OVER (ORDER BY a ROWS BETWEEN 1 PRECEDING AND CURRENT ROW)
SUM(a) OVER (ORDER BY a ROWS BETWEEN 1 PRECEDING AND CURRENT ROW)

-- NEXT VALUE FOR s OVER (ORDER BY a)
NEXT VALUE FOR s OVER (ORDER BY a)

-- SUM(a) OVER w
SUM(a) OVER w

-- SUM(a) OVER (w ORDER BY c)
SUM(a) OVER (w ORDER BY c)

-- PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY a) OVER (PARTITION BY b)
PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY a) OVER (PARTITION BY b)

-- FIRST_VALUE(a) IGNORE NULLS OVER (ORDER BY b)
FIRST_VALUE(a) IGNORE NULLS OVER (ORDER BY b)

-- JSON_OBJECT(a:1, a.b :2, [a].[b]: 3, (1).x : 4, x::y :5)
JSON_OBJECT(a : 1, a.b : 2, a.b : 3, (1).x : 4, x::y : 5)

-- JSON_ARRAY(1, NULL NULL ON NULL)
JSON_ARRAY(1, NULL NULL ON NULL)

-- {fn CONVERT(1, SQL_VARCHAR)}
{fn CONVERT(1, SQL_VARCHAR)}

-- {fn EXTRACT(YEAR FROM d)}
{fn EXTRACT(YEAR FROM d)}

-- {fn CURRENT_TIMESTAMP}
{fn CURRENT_TIMESTAMP}

-- {D N'2020-01-02'}
{d N'2020-01-02'}

-- geography::Point(1, 2, 4326).STAsText()
geography::Point(1, 2, 4326).STAsText()

-- x::y
x::y

-- @x.value('a', 'int')
@x.value('a', 'int')

-- ($1).x
($1).x

-- (NEXT VALUE FOR s).x
(NEXT VALUE FOR s).x

-- (1).[select].[a b]([c])
(1).[select].[a b](c)

-- TRIM(leading::x FROM 'a')
TRIM([leading]::x FROM 'a')

-- TRIM((leading(1)).x FROM 'a')
TRIM((leading(1)).x FROM 'a')

-- a ! = 1
a != 1

-- NOT (a = 1 AND b = 2)
NOT (a = 1 AND b = 2)

-- a NOT BETWEEN b + 1 AND c * 2
a NOT BETWEEN b + 1 AND c * 2

-- a NOT IN (1, 'b', c + 1)
a NOT IN (1, 'b', c + 1)

-- a NOT LIKE 'x' + '%' ESCAPE '!'
a NOT LIKE 'x' + '%' ESCAPE '!'

-- a IS NOT NULL
a IS NOT NULL

-- a IS NOT DISTINCT FROM b + 1
a IS NOT DISTINCT FROM b + 1

-- NOT UPDATE([select]) AND UPDATE(b)
NOT UPDATE([select]) AND UPDATE(b)

-- CONTAINS((a, b.c), 'x')
CONTAINS((a, b.c), 'x')

-- FREETEXT(t.*, 'x', LANGUAGE N'English')
FREETEXT(t.*, 'x', LANGUAGE N'English')

-- CONTAINS(PROPERTY(a, 'Title'), 'x')
CONTAINS(PROPERTY(a, 'Title'), 'x')

-- SELECT 1, 2
SELECT 1, 2;

-- SELECT x = 1, 'y' = 2, 1 AS z, 2 w, 3 'v', *, t.*
SELECT x = 1, 'y' = 2, 1 AS z, 2 w, 3 'v', *, t.*;

-- SELECT 1 AS [ab\
-- 
-- cd]
SELECT 1 AS [ab
cd];
