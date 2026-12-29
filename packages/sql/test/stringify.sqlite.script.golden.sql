-- select 1;
-- .mode csv
-- select 2;
SELECT 1;
.mode csv
SELECT 2;

-- .headers on
-- .mode column
-- select * from t;
-- .quit
.headers on
.mode column
SELECT * FROM t;
.quit

-- PRAGMA foreign_keys=OFF;
-- BEGIN TRANSACTION;
-- CREATE TABLE t(a, b);
-- INSERT INTO t VALUES(1,'x');
-- COMMIT;
PRAGMA foreign_keys = OFF;
BEGIN TRANSACTION;
CREATE TABLE t (a, b);
INSERT INTO t VALUES (1, 'x');
COMMIT;

-- create trigger tr after insert on t begin insert into log values (new.a); select 1; end;
-- .print done
CREATE TRIGGER tr AFTER INSERT ON t
BEGIN
  INSERT INTO log VALUES (new.a);
  SELECT 1;
END;
.print done

-- .print it's
-- .shell echo "x
-- select 1.5;
.print it's
.shell echo "x
SELECT 1.5;

-- .x
.x
