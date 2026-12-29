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

-- SELECT 1, 2
SELECT 1, 2;

-- SELECT x = 1, 'y' = 2, 1 AS z, 2 w, 3 'v', *, t.*
SELECT x = 1, 'y' = 2, 1 AS z, 2 w, 3 'v', *, t.*;

-- SELECT 1 AS [ab\
-- 
-- cd]
SELECT 1 AS [ab
cd];
