-- (1 IS TRUE) IS TRUE
(1 IS TRUE) IS TRUE

-- N'a' 'b'
N'ab'

-- _utf8mb4 X'41'
_utf8mb4 X'41'

-- IF(1, 2, 3)
IF(1, 2, 3)

-- `IF`(1, 2, 3)
`IF`(1, 2, 3)

-- `count`(1)
`count`(1)

-- `_utf8mb4`(1)
`_utf8mb4`(1)

-- SUBSTRING('abc', 2)
SUBSTRING('abc', 2)

-- LEAD(a, 1, 0) RESPECT NULLS OVER (PARTITION BY b ORDER BY a DESC) + SUM(b) OVER w
LEAD(`a`, 1, 0) RESPECT NULLS OVER (PARTITION BY `b` ORDER BY `a` DESC) +
  SUM(`b`) OVER `w`

-- a = (b = c)
`a` = (`b` = `c`)

-- (a OR b) AND c
(`a` OR `b`) AND `c`

-- NOT (a AND b)
NOT (`a` AND `b`)

-- (a LIKE b) = 1
`a` LIKE `b` = 1

-- (a IN (1)) IS NULL
`a` IN (1) IS NULL

-- a BETWEEN (b BETWEEN c AND d) AND e
`a` BETWEEN (`b` BETWEEN `c` AND `d`) AND `e`

-- (a IS NULL) + 1
(`a` IS NULL) + 1

-- (- a) COLLATE utf8mb4_bin
(-`a`) COLLATE utf8mb4_bin

-- - (a * b)
-(`a` * `b`)

-- (a + b) * c
(`a` + `b`) * `c`

-- a - (b - c)
`a` - (`b` - `c`)

-- (@a := 1) + 2
(@a := 1) + 2

-- (@a := 1) = 2 AND b
(@a := 1) = 2 AND `b`

-- (INTERVAL 1 DAY + d) = 1
(INTERVAL 1 DAY + `d`) = 1

-- (INTERVAL 1 DAY + d) AND 0
INTERVAL 1 DAY + `d` AND 0

-- a BETWEEN (@x := 1) AND 2
`a` BETWEEN (@x := 1) AND 2

-- d + INTERVAL @a := 1 DAY
`d` + INTERVAL @a := 1 DAY

-- ! !a
! !`a`

-- !(!a)
! !`a`

-- - -1
-(-1)

-- -(-a)
-(-`a`)

-- a - -b
`a` - (-`b`)

-- a - (-b)
`a` - (-`b`)

-- `row`(1)
`row`(1)

-- `concat`('a')
`concat`('a')

-- my_func(1)
my_func(1)

-- 1abc(1)
1abc(1)

-- é(1)
é(1)

-- db.f(1)
`db`.`f`(1)

-- INTERVAL(1, 2)
INTERVAL(1, 2)

-- 1 + (INTERVAL(1, 2))
1 + INTERVAL(1, 2)

-- ADDDATE(a, (INTERVAL(1, 2)))
ADDDATE(`a`, INTERVAL(1, 2))

-- SUBDATE(a, INTERVAL(1, 2))
SUBDATE(`a`, INTERVAL(1, 2))

-- a + INTERVAL ((1, 2)) DAY
`a` + INTERVAL ((1, 2)) DAY

-- INTERVAL ((1, 2)) DAY + a
INTERVAL ((1, 2)) DAY + `a`

-- ? + 1
? + 1

-- t.*
`t`.*

-- 'it''s \\ \n \0'
'it''s \\ \n \0'

-- @`a b` + @@`x``y`
@`a b` + @@`x``y`
