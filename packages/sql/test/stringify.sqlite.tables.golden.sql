-- create table z(a)
CREATE TABLE z (a);

-- create table z(a int), strict
CREATE TABLE z (a int), STRICT;

-- alter table t rename to z
ALTER TABLE t RENAME TO z;

-- alter table t add d
ALTER TABLE t ADD d;

-- alter table t drop column a
ALTER TABLE t DROP COLUMN a;

-- alter table t drop a
ALTER TABLE t DROP a;

-- alter table t rename a to z
ALTER TABLE t RENAME a TO z;

-- alter table u add constraint c check (a > 0) on conflict fail
ALTER TABLE u ADD CONSTRAINT c CHECK (a > 0) ON CONFLICT FAIL;

-- drop table if exists main.z
DROP TABLE IF EXISTS main.z;

-- create table if not exists main.z(id integer primary key autoincrement, name text not null collate nocase, email text unique on conflict replace, created default current_timestamp)
CREATE TABLE IF NOT EXISTS main.z (
  id integer PRIMARY KEY AUTOINCREMENT,
  name text NOT NULL COLLATE nocase,
  email text UNIQUE ON CONFLICT REPLACE,
  created DEFAULT CURRENT_TIMESTAMP
);

-- create temp table z(a int, b text) strict
CREATE TEMP TABLE z (a int, b text) STRICT;

-- create temporary table z(a int primary key, b text) without rowid, strict
CREATE TEMPORARY TABLE z (a int PRIMARY KEY, b text) WITHOUT ROWID, STRICT;

-- create table z(a constraint pk primary key desc on conflict abort, b not null on conflict fail, c null, d unique, e check (e > 0), f collate rtrim)
CREATE TABLE z (
  a CONSTRAINT pk PRIMARY KEY DESC ON CONFLICT ABORT,
  b NOT NULL ON CONFLICT FAIL,
  c NULL,
  d UNIQUE,
  e CHECK (e > 0),
  f COLLATE rtrim
);

-- create table z(a default 1, b default -1, c default +2.5, d default 'x', e default x'0a', f default null, g default current_time, h default abc, i default (1 + 2))
CREATE TABLE z (
  a DEFAULT 1,
  b DEFAULT -1,
  c DEFAULT +2.5,
  d DEFAULT 'x',
  e DEFAULT X'0a',
  f DEFAULT NULL,
  g DEFAULT CURRENT_TIME,
  h DEFAULT abc,
  i DEFAULT (1 + 2)
);

-- create table z(a references u(id) on delete cascade on update set null on insert no action match simple deferrable initially deferred, b references u not deferrable initially immediate)
CREATE TABLE z (
  a REFERENCES u(id) ON DELETE CASCADE ON UPDATE SET NULL ON INSERT NO ACTION MATCH simple DEFERRABLE INITIALLY DEFERRED,
  b REFERENCES u NOT DEFERRABLE INITIALLY IMMEDIATE
);

-- create table z(a, b generated always as (a * 2) stored, c as (a + 1) virtual, d as (a))
CREATE TABLE z (
  a,
  b GENERATED ALWAYS AS (a * 2) STORED,
  c AS (a + 1) VIRTUAL,
  d AS (a)
);

-- create table z(a, b, constraint k primary key (a desc, b) on conflict ignore, unique (b collate nocase), check (a > b) on conflict fail, foreign key (a, b) references u(id, b) on delete restrict deferrable)
CREATE TABLE z (
  a,
  b,
  CONSTRAINT k PRIMARY KEY (a DESC, b) ON CONFLICT IGNORE,
  UNIQUE (b COLLATE nocase),
  CHECK (a > b) ON CONFLICT FAIL,
  FOREIGN KEY (a, b) REFERENCES u(id, b) ON DELETE RESTRICT DEFERRABLE
);

-- create table z(a integer, primary key(a autoincrement) check (a) unique (a))
CREATE TABLE z (a integer, PRIMARY KEY (a AUTOINCREMENT) CHECK (a) UNIQUE (a));

-- create table z(b, a int generated always as (1), c "generated" always as (2))
CREATE TABLE z (b, a int GENERATED ALWAYS AS (1), c "generated" always AS (2));

-- create unique index if not exists z on t(a collate nocase desc, b + 1, c asc) where a > 0 and b is not null
CREATE UNIQUE INDEX IF NOT EXISTS z ON t (a COLLATE nocase DESC, b + 1, c ASC)
  WHERE a > 0 AND b IS NOT NULL;

-- create virtual table if not exists aux.z using fts5(title, body, tokenize = 'porter unicode61')
CREATE VIRTUAL TABLE IF NOT EXISTS aux.z USING fts5(title, body, tokenize = 'porter unicode61');

-- create virtual table z using m
CREATE VIRTUAL TABLE z USING m;

-- alter table main.t rename column a to z
ALTER TABLE main.t RENAME COLUMN a TO z;

-- alter table t add column d text not null default ''
ALTER TABLE t ADD COLUMN d text NOT NULL DEFAULT '';

-- alter table u drop constraint c
ALTER TABLE u DROP CONSTRAINT c;

-- alter table u alter column a drop not null
ALTER TABLE u ALTER COLUMN a DROP NOT NULL;

-- alter table u alter a set not null on conflict ignore
ALTER TABLE u ALTER a SET NOT NULL ON CONFLICT IGNORE;

-- alter table u add check (a > 0)
ALTER TABLE u ADD CHECK (a > 0);

-- drop index ti
DROP INDEX ti;

-- create table "select"([from] int, `where` text, "a""b" "x""y", 's')
CREATE TABLE "select" ([from] int, `where` text, "a""b" "x""y", 's');

-- create table z(abort, key, "order", [left] int)
CREATE TABLE z (abort, key, "order", [left] int);
