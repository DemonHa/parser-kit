-- insert into t values (1, 2, 3)
INSERT INTO t VALUES (1, 2, 3);

-- insert into u default values returning id
INSERT INTO u DEFAULT VALUES RETURNING id;

-- drop trigger tr
DROP TRIGGER tr;

-- drop trigger if exists main.z
DROP TRIGGER IF EXISTS main.z;

-- insert or ignore into main.t as x (a, b, c) values (1, 2, 3), (4, 5, 6) on conflict (a collate nocase, b desc) where a > 1 do update set (a, b) = (excluded.a, excluded.b), c == 3 where c is not null on conflict do nothing returning *, a as first, b second
INSERT OR IGNORE INTO main.t AS x (a, b, c)
VALUES (1, 2, 3), (4, 5, 6)
ON CONFLICT (a COLLATE nocase, b DESC)
WHERE a > 1
DO UPDATE
SET (a, b) = (excluded.a, excluded.b), c == 3
WHERE c IS NOT NULL
ON CONFLICT DO NOTHING
RETURNING *, a AS first, b second;

-- replace into log select x from log where x > 1
REPLACE INTO log SELECT x FROM log WHERE x > 1;

-- with c as (select 1 limit 1) insert into log select * from c
WITH c AS (SELECT 1 LIMIT 1) INSERT INTO log SELECT * FROM c;

-- update or replace t as x indexed by ti set a = 1, (b, c) = (select 1, 2) from u join v on u.a = v.a where x.a = u.id returning x.a, *
UPDATE OR REPLACE t AS x INDEXED BY ti
SET a = 1, (b, c) = (SELECT 1, 2)
FROM u JOIN v ON u.a = v.a
WHERE x.a = u.id
RETURNING x.a, *;

-- update t not indexed set (a) = (1)
UPDATE t NOT INDEXED SET (a) = 1;

-- with recursive c(x) as (select 1 limit 1) delete from t as d not indexed where a in (select x from c) returning a
WITH RECURSIVE c (x) AS (SELECT 1 LIMIT 1)
DELETE FROM t AS d NOT INDEXED
WHERE a IN (SELECT x FROM c)
RETURNING a;

-- delete from main.t indexed by ti
DELETE FROM main.t INDEXED BY ti;

-- create temp trigger if not exists z before update of a, b on t for each row when new.a > old.a and new.b is not null begin insert into log values (new.a) on conflict do nothing; update or ignore log set x = new.b where x = old.b; delete from log where x is null; select raise(ignore) where 0; end
CREATE TEMP TRIGGER IF NOT EXISTS z
BEFORE UPDATE OF a, b
ON t
FOR EACH ROW
WHEN new.a > old.a AND new.b IS NOT NULL
BEGIN
  INSERT INTO log VALUES (new.a) ON CONFLICT DO NOTHING;
  UPDATE OR IGNORE log SET x = new.b WHERE x = old.b;
  DELETE FROM log WHERE x IS NULL;
  SELECT RAISE(IGNORE) WHERE 0;
END;

-- create temporary trigger z instead of delete on v begin values (1); end
CREATE TEMPORARY TRIGGER z INSTEAD OF DELETE ON v BEGIN VALUES (1); END;

-- create trigger main.z after insert on main.t begin with c as (select 1 limit 1) select * from c; end
CREATE TRIGGER main.z AFTER INSERT ON main.t
BEGIN
  WITH c AS (SELECT 1 LIMIT 1) SELECT * FROM c;
END;

-- create trigger z delete on t begin insert into log select old.a union all select old.b; end
CREATE TRIGGER z DELETE ON t
BEGIN
  INSERT INTO log SELECT old.a UNION ALL SELECT old.b;
END;

-- insert into "t" as [x] (`a`, 'b') values (1, 2)
INSERT INTO "t" AS [x] (`a`, 'b') VALUES (1, 2);

-- create trigger "z" after update of "a", [b] on [t] begin update "log" set [x] = 1; end
CREATE TRIGGER "z" AFTER UPDATE OF "a", [b] ON [t]
BEGIN
  UPDATE "log" SET [x] = 1;
END;
