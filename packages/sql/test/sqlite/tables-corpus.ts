// Statement sources the SQLite DDL printer's round trips (P1–P4), the parity
// goldens and the family golden share: the accepted `stmt` rows of the oracle
// corpus (table-rows.ts), plus the cases below that pin the printer's own
// choices (layout, spellings kept, quotes). MALFORMED_STATEMENTS feeds the
// diagnostics golden: the rows the parser refuses, with their messages.

import { TABLE_ROWS } from "./table-rows";

/** Cases for the printer's choices, beyond the oracle rows; every statement and constraint kind is among them. */
export const PRINTER_CASES: readonly string[] = [
  // Layout: one line when it fits, one element per line when not.
  "create table z(a)",
  "create table if not exists main.z(id integer primary key autoincrement, name text not null collate nocase, email text unique on conflict replace, created default current_timestamp)",
  "create temp table z(a int, b text) strict",
  "create table z(a int), strict",
  "create temporary table z(a int primary key, b text) without rowid, strict",
  // Every column constraint.
  "create table z(a constraint pk primary key desc on conflict abort, b not null on conflict fail, c null, d unique, e check (e > 0), f collate rtrim)",
  "create table z(a default 1, b default -1, c default +2.5, d default 'x', e default x'0a', f default null, g default current_time, h default abc, i default (1 + 2))",
  "create table z(a references u(id) on delete cascade on update set null on insert no action match simple deferrable initially deferred, b references u not deferrable initially immediate)",
  "create table z(a, b generated always as (a * 2) stored, c as (a + 1) virtual, d as (a))",
  // Every table constraint, with and without commas.
  "create table z(a, b, constraint k primary key (a desc, b) on conflict ignore, unique (b collate nocase), check (a > b) on conflict fail, foreign key (a, b) references u(id, b) on delete restrict deferrable)",
  "create table z(a integer, primary key(a autoincrement) check (a) unique (a))",
  // A type that ends in GENERATED ALWAYS before AS.
  'create table z(b, a int generated always as (1), c "generated" always as (2))',
  // Indexes, virtual tables, ALTER, DROP.
  "create unique index if not exists z on t(a collate nocase desc, b + 1, c asc) where a > 0 and b is not null",
  "create virtual table if not exists aux.z using fts5(title, body, tokenize = 'porter unicode61')",
  "create virtual table z using m",
  "alter table t rename to z",
  "alter table main.t rename column a to z",
  "alter table t rename a to z",
  "alter table t add column d text not null default ''",
  "alter table t add d",
  "alter table t drop column a",
  "alter table t drop a",
  "alter table u drop constraint c",
  "alter table u alter column a drop not null",
  "alter table u alter a set not null on conflict ignore",
  "alter table u add constraint c check (a > 0) on conflict fail",
  "alter table u add check (a > 0)",
  "drop table if exists main.z",
  "drop index ti",
  // Names: quotes kept, keywords quoted only where they must be.
  'create table "select"([from] int, `where` text, "a""b" "x""y", \'s\')',
  'create table z(abort, key, "order", [left] int)',
];

// A row whose printed form isn't held (its `unprinted` says why) is left out.
const ROW_STATEMENTS = TABLE_ROWS.filter((row) => row.expect === "accepted" && row.unprinted === undefined).map(
  (row) => row.stmt,
);

/** Every statement source the printer is held to. */
export const STATEMENTS: readonly string[] = [...new Set([...ROW_STATEMENTS, ...PRINTER_CASES])];

/** Statements the parser refuses, for the diagnostics golden. */
export const MALFORMED_STATEMENTS: readonly string[] = TABLE_ROWS.filter((row) => row.expect === "rejected").map(
  (row) => row.stmt,
);
