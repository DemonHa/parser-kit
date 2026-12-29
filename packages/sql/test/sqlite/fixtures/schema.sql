-- The SQLite oracle's fixture schema (oracle.test.ts opens every connection on
-- it). Its names are reserved: a DDL row must not create one, unless it
-- collides on purpose (a `stopped:` row). schema-floor.sql is the same without
-- the virtual table, which sql.js 1.8.0 (SQLite 3.39.3) can't create.
CREATE TABLE t(a, b, c);
CREATE TABLE u(id INTEGER PRIMARY KEY, a, b UNIQUE);
CREATE INDEX ti ON t(a);
CREATE VIEW v AS SELECT a, b FROM t;
CREATE TABLE log(x);
CREATE TRIGGER tr AFTER INSERT ON t BEGIN INSERT INTO log VALUES (new.a); END;
CREATE VIRTUAL TABLE ft USING fts5(body);
ATTACH ':memory:' AS aux;
CREATE TABLE aux.at(x);
