-- The SQLite oracle's fixture schema for the floor engine, sql.js 1.8.0
-- (SQLite 3.39.3): schema.sql without its FTS5 table, which this build lacks.
CREATE TABLE t(a, b, c);
CREATE TABLE u(id INTEGER PRIMARY KEY, a, b UNIQUE);
CREATE INDEX ti ON t(a);
CREATE VIEW v AS SELECT a, b FROM t;
CREATE TABLE log(x);
CREATE TRIGGER tr AFTER INSERT ON t BEGIN INSERT INTO log VALUES (new.a); END;
ATTACH ':memory:' AS aux;
CREATE TABLE aux.at(x);
