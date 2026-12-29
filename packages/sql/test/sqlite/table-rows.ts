// The SQLite oracle corpus's DDL rows (L4): `stmt` rows, sent to SQLite 3.55
// and 3.39 exactly as written. `expect` is what this package's parser does
// (the `statements` root): it parses when either engine's grammar took the
// text (`accepted` or `invalid`), with `only` naming the one engine that did.
// An engine that answers `stopped` (a name check partway through) says
// nothing, so a row with that answer has a `stopped:` note and its `expect`
// written by hand, beside a companion row without the collision.
//
// A refusal the parser mirrors is a `check` (oracle-classes.ts) and its note
// starts `parse-check: <name>`. The sweep behind these rows (each DDL form,
// each name slot, each check followed by a valid token, a bad token and the
// end) was run on both engines before the grammar was written; what it found
// is in the notes. acceptance.test.ts holds the parser to the rows, and its
// error to 3.55's message (where that isn't a plain syntax error) and offset;
// oracle.test.ts holds the printer to the engines' schemas (check 3).
//
// DDL rows create only free names (`z`, `z2`, …), never a fixture's.

import { REFUSED } from "../../src/sqlite/engine-lists";
import type { EngineName, Refusal } from "./oracle-classes";

export interface StmtRow {
  stmt: string;
  /** What the parser does. */
  expect: "accepted" | "rejected";
  /** The one engine that parses the text, where only one does. */
  only?: EngineName;
  /** Why the parser's error isn't where 3.55's offset points. */
  offset?: string;
  /** The class of an ambiguous message, per engine. */
  classes?: Partial<Record<EngineName, Refusal>>;
  /** Why the printed form isn't held to the source (round trips and check 3 leave the row out). */
  unprinted?: string;
  note: string;
}

const ok = (stmt: string, note: string, more: Partial<StmtRow> = {}): StmtRow => ({
  stmt,
  expect: "accepted",
  note,
  ...more,
});
const no = (stmt: string, note: string, more: Partial<StmtRow> = {}): StmtRow => ({
  stmt,
  expect: "rejected",
  note,
  ...more,
});
/** A check the parser mirrors. */
const chk = (check: string, stmt: string, note: string, more: Partial<StmtRow> = {}): StmtRow =>
  no(stmt, `parse-check: ${check}; ${note}`, more);
/** A row an engine stops partway through (a name check): `expect` is the parser's, by hand. */
const stp = (expect: StmtRow["expect"], stmt: string, note: string, more: Partial<StmtRow> = {}): StmtRow => ({
  stmt,
  expect,
  note: `stopped: ${note}`,
  ...more,
});
const ONLY_355 = { only: "3.55" as const };
const ONLY_339 = { only: "3.39" as const };
const SPACING = "3.39 passes the type by its spacing and length, which printing changes";

const HAND_ROWS: StmtRow[] = [
  // --- CREATE TABLE ---
  ok("create table z(a)", "table: one untyped column"),
  ok("CREATE TABLE z (a INT, b TEXT, c)", "table: several columns"),
  ok("create temp table z(a)", "table: TEMP"),
  ok("create temporary table if not exists z(a)", "table: TEMPORARY and IF NOT EXISTS"),
  ok("create table temp.z(a)", "table: a schema"),
  ok("create table aux.z(a)", "table: the attached schema"),
  stp("accepted", "create temp table main.z(a)", "table: TEMP with a schema is a name check"),
  stp("accepted", "create table t(a)", "table: a fixture name collides partway"),
  stp("rejected", "create table t(a) x y", "table: the collision hides a later syntax error"),
  no("create table z(a) x y", "table: the companion, refused at y"),
  ok("create table 'z'(a)", "table: a string as the name"),
  ok("create table [z](\"a\" `b`, [c] 'd')", "table: every quote style"),
  ok("create table z(a);", "table: a trailing semicolon"),
  ok("create table z(a); create table z2(b);", "table: two statements"),
  no("create table z()", "table: an empty column list"),
  no("create table z(a,)", "table: a trailing comma"),
  no("create table z", "table: no column list"),
  no("create table z.y.x(a)", "table: three name parts"),
  no("create table if exists z(a)", "table: IF EXISTS"),
  no("create table if not z(a)", "table: IF NOT without EXISTS"),
  no("create unique table z(a)", "table: UNIQUE"),
  no("create table z(a) select", "table: a keyword after the list"),
  stp("accepted", "create table z(a, a)", "table: a duplicate column is a name check"),
  no("create table z(primary)", "table: a reserved column name"),
  no("create table z(a b c d", "table: incomplete"),

  // --- Types ---
  ok('create table z(a "weird type" (1, 2))', "type: a quoted word and two sizes"),
  ok("create table z(a int(+1,-2))", "type: signed sizes"),
  ok("create table z(a unsigned big int, b varchar(255), c double precision, d decimal(10, 5))", "type: words"),
  ok("create table z(a int(1.5e3), b int(0x10))", "type: real and hex sizes"),
  no("create table z(a int(1_0))", "type: a digit separator in a size"),
  no("create table z(a int())", "type: an empty size"),
  no("create table z(a int(1, 2, 3))", "type: three sizes"),
  no("create table z(a int(x))", "type: a word as a size"),
  no("create table z(a (1))", "type: a size with no words"),
  ok("create table z(a 'text' \"x\" [y] `w`)", "type: every quote style"),
  ok("create table z(a int generated always)", "type: GENERATED ALWAYS without AS stays in the type"),
  ok("create table z(a int generated)", "type: GENERATED alone is a type word"),
  ok("create table z(a key replace abort)", "type: fallback keywords as type words"),
  no("create table z(a int indexed)", "type: INDEXED is no type"),

  // --- Column constraints ---
  ok("create table z(a not null not null)", "constraint: NOT NULL twice"),
  ok("create table z(a default 1 default 2)", "constraint: DEFAULT twice"),
  ok("create table z(a null null not null)", "constraint: NULL and NOT NULL"),
  ok("create table z(a collate nocase collate binary)", "constraint: COLLATE twice"),
  ok("create table z(a unique unique)", "constraint: UNIQUE twice"),
  ok("create table z(a check(a > 0) check(a < 9))", "constraint: CHECK twice"),
  no("create table z(a constraint)", "constraint: CONSTRAINT without a name"),
  ok("create table z(a constraint c)", "constraint: a name naming nothing"),
  ok("create table z(a constraint c constraint d not null)", "constraint: two names"),
  ok("create table z(a constraint 'c' unique)", "constraint: a string name"),
  ok(
    "create table z(a unique on conflict abort, b not null on conflict ignore, c null on conflict fail, d integer primary key on conflict rollback)",
    "constraint: conflict clauses",
  ),
  ok("create table z(a primary key on conflict replace)", "constraint: ON CONFLICT REPLACE"),
  no("create table z(a primary key on conflict raise)", "constraint: ON CONFLICT RAISE"),
  no("create table z(a unique on delete)", "constraint: ON not followed by CONFLICT"),
  no("create table z(a check (a) on conflict fail)", "constraint: a column CHECK takes no ON CONFLICT"),
  no("create table z(a check a)", "constraint: CHECK without parentheses"),
  ok("create table z(a integer primary key desc)", "constraint: PRIMARY KEY DESC"),
  ok("create table z(a integer primary key asc autoincrement)", "constraint: AUTOINCREMENT"),
  stp(
    "accepted",
    "create table z(a primary key autoincrement)",
    "constraint: AUTOINCREMENT on a non-INTEGER key is a name check",
  ),
  stp("accepted", "create table z(a primary key, b primary key)", "constraint: two keys are a name check"),
  ok("create table z(a primary key unique not null check (a) default 0 collate nocase)", "constraint: any order"),
  no("create table z(a primary)", "constraint: PRIMARY without KEY"),
  no("create table z(a not)", "constraint: NOT alone"),
  ok("create table z(a collate 'nocase')", "constraint: a string collation"),
  no("create table z(a collate)", "constraint: COLLATE without a name"),
  stp("accepted", "create table z(a collate nosuch)", "constraint: an unknown collation is a name check"),

  // --- DEFAULT ---
  ok(
    "create table z(a default -1, b default +1.5, c default 'x', d default x'00', e default null)",
    "default: literals",
  ),
  ok('create table z(a default true, b default current_time, c default abc, d default "q")', "default: words"),
  ok("create table z(a default (1 + 2), b default -'x', c default - 1)", "default: an expression, signed literals"),
  ok("create table z(a default current_date, b default CURRENT_TIMESTAMP)", "default: CURRENT_*"),
  ok("create table z(a default 1_0)", "default: a digit separator", ONLY_355),
  no("create table z(a default 1_)", "default: a misplaced separator, the grammar's check"),
  no("create table z(a default -(1))", "default: a sign before parentheses"),
  no("create table z(a default --1)", "default: two signs (a comment)"),
  no("create table z(a default ?)", "default: a parameter"),
  no("create table z(a default :x)", "default: a named parameter"),
  no("create table z(a default)", "default: no value"),
  ok("create table z(a default [x])", "default: a bracketed word"),
  no("create table z(a default 'x'.y)", "default: a string then a dot"),
  ok("create table z(a default (abs(-1)), b default (count(*)), c default (nosuch(1)))", "default: functions"),
  ok("create table z(a default (cast(1 as int)), b default (case when 1 then 2 end))", "default: CAST, CASE"),
  ok("create table z(a default ('a' collate nocase), b default (1 in (1, 2)), c default ((1, 2)))", "default: forms"),
  ok("create table z(a default (true), b default (current_time))", "default: constants in parentheses"),
  ok(
    "create table z(a default (raise(ignore)))",
    "parse-check: default not constant; default: RAISE, refused by 3.55 only, so it parses",
    ONLY_339,
  ),
  chk("default not constant", "create table z(a default (b))", "default: a column"),
  chk("default not constant", "create table z(a, b default (a))", "default: another column"),
  chk("default not constant", "create table z(a default (t.a))", "default: a qualified column"),
  chk("default not constant", 'create table z(a default ("x"))', "default: a quoted name"),
  chk("default not constant", "create table z(a default (?))", "default: a parameter in parentheses"),
  chk("default not constant", "create table z(a default (abs(?)))", "default: a parameter inside a call"),
  chk("default not constant", "create table z(a default (:x))", "default: a named parameter in parentheses"),
  chk("default not constant", "create table z(a default (1 in t))", "default: IN a table"),
  chk("default not constant", "create table z(a default (1 in t(1)))", "default: IN a table function"),
  chk("default not constant", "create table z(a default (count(*) filter (where 1)))", "default: a call with FILTER"),
  chk(
    "default not constant",
    "create table z(a default (sum(1) filter (where 1) + 1) not null)",
    "default: FILTER inside",
  ),
  no("create table z(a default (count(*) filter (where 1)) x)", "default: FILTER, a bad follower comes first"),
  chk("default not constant", "alter table t add d default (abs(1) filter (where 1))", "default: FILTER in ADD COLUMN"),
  ok("create table z(a default (count(distinct 1)))", "default: DISTINCT in a call is constant"),
  // SQLite folds while it parses: `x IN ()` to 0 (NOT IN to 1) and an AND with an integer 0 to 0.
  ok("create table z(a default (x in ()))", "default: an empty IN folds to a constant"),
  ok("create table z(a default (x not in ()))", "default: an empty NOT IN folds to a constant"),
  ok("create table z(a default (x in () + 1))", "default: an empty IN inside an expression"),
  ok("create table z(a default (0 and x))", "default: AND with 0 folds to 0"),
  ok("create table z(a default (x and 0x0))", "default: AND with a hex 0"),
  ok("create table z(a default ((0) and x))", "default: AND with a parenthesised 0"),
  ok("create table z(a default (y and 0 and x))", "default: a folded AND folds the next"),
  ok("create table z(a default ((x in ()) and y))", "default: an empty IN is a 0 for AND"),
  ok("create table z(a default (abs(0 and x)))", "default: a folded AND inside a call"),
  ok(
    "create table z(a default (0 and abs(x)))",
    "parse-check: default not constant; default: 3.55 doesn't fold an AND with a call, 3.39 does",
    ONLY_339,
  ),
  ok("alter table t add d default (x in ())", "default: an empty IN in ADD COLUMN"),
  chk("default not constant", "create table z(a default ((x not in ()) and y))", "default: NOT IN () is 1, no fold"),
  chk("default not constant", "create table z(a default (x and false))", "default: FALSE doesn't fold AND"),
  chk("default not constant", "create table z(a default (-0 and x))", "default: -0 doesn't fold AND"),
  chk("default not constant", "create table z(a default (1 or x))", "default: OR doesn't fold"),
  chk("default not constant", "create table z(a default (0 and x or y))", "default: a fold under OR"),
  chk("default not constant", "create table z(a default (0_0 and x))", "default: a separated 0 doesn't fold", {
    classes: undefined,
  }),
  ok("create table z(a default (group_concat(1 order by 1)))", "default: ORDER BY in a call is constant", ONLY_355),
  chk("default not constant", "create table z(a default (?) not null)", "default: the check, a valid follower"),
  no("create table z(a default (?) foo)", "default: a bad follower comes first"),
  no("create table z(a default (?) +)", "default: a bad operator follower comes first"),
  no("create table z(a default (?)", "default: incomplete"),
  chk("default not constant", "create table z(a default (?), b)", "default: the check, then more columns"),
  chk("default not constant", "create table z(a default (?)) strict", "default: before the shape rules"),

  // --- Generated columns ---
  ok("create table z(a int generated always as (1) stored, b)", "generated: GENERATED ALWAYS, STORED"),
  ok("create table z(b, a generated always as (1))", "generated: GENERATED ALWAYS with no type"),
  ok("create table z(b, a as (1) virtual)", "generated: AS, VIRTUAL"),
  ok('create table z(b, a "generated" always as (1))', "generated: a quoted GENERATED is a type word"),
  ok("create table z(b, a int generated always generated always as (1))", "generated: twice in the type"),
  ok("create table z(b, a as (b + 1) STORED not null)", "generated: a constraint after it"),
  chk("generated column", "create table z(b, a as (1) foo)", "generated: an unknown storage word"),
  chk("generated column", 'create table z(b, a as (1) "stored")', "generated: a quoted storage word"),
  chk("generated column", "create table z(b, a as (1) key)", "generated: a fallback keyword as storage"),
  chk("generated column", "create table z(b, a as (1) x not null)", "generated: the check, a valid follower"),
  chk("generated column", "create table z(b, a as (1) x, c)", "generated: the check, then more columns"),
  no("create table z(b, a as (1) stored x)", "generated: a bad follower"),
  no("create table z(b, a as (1) stored stored)", "generated: two storage words"),
  chk("generated column", "create table z(b, a default 1 as (1))", "generated: after a DEFAULT"),
  chk("generated default", "create table z(b, a as (1) default 1)", "generated: then a DEFAULT"),
  chk("generated default", "create table z(b, a as (1) stored default 1)", "generated: STORED then a DEFAULT"),
  ok("create table z(b, a generated as (1))", "generated: GENERATED without ALWAYS is a type word"),
  chk("generated column", "create table z(b, a as (1) as (2))", "generated: twice"),
  chk(
    "generated column",
    "create table z(b, a as (1) stored generated always as (2))",
    "generated: twice, the second ALWAYS",
  ),
  chk("generated column", "alter table t add d as (1) as (2)", "generated: twice in ADD COLUMN"),
  no("create table z(a as (1) left, b)", "generated: a JOIN_KW word is no storage word"),
  no("create table z(a as (1) indexed, b)", "generated: INDEXED is no storage word"),
  ok("create table z(a as (1) null, b)", "generated: NULL after it is a constraint, not a storage word"),
  ok("alter table t add d as (1) null", "generated: NULL after it in ADD COLUMN"),
  chk("generated column", "create table z(a as (1) current_time, b)", "generated: CURRENT_TIME is a storage word"),
  no("create table z(b, a as 1)", "generated: no parentheses"),
  stp(
    "rejected",
    "create table z(a primary key as (1))",
    "generated: in the key is a name check; the parser's generated-only rule refuses it",
  ),

  // --- REFERENCES and FOREIGN KEY ---
  ok(
    "create table z(a references u(id) on delete cascade on update set null match full deferrable initially deferred)",
    "references: every argument",
  ),
  ok("create table z(a references u on insert cascade on delete set default on update restrict)", "references: ON"),
  ok("create table z(a references u on delete no action on delete cascade)", "references: an action twice"),
  ok("create table z(a references u not deferrable initially immediate)", "references: NOT DEFERRABLE"),
  ok("create table z(a references u deferrable deferrable)", "references: DEFERRABLE twice"),
  ok("create table z(a deferrable)", "references: DEFERRABLE alone"),
  no("create table z(a references u on delete)", "references: ON DELETE without an action"),
  no("create table z(a references u on delete set)", "references: SET without NULL or DEFAULT"),
  no("create table z(a references u initially deferred)", "references: INITIALLY alone"),
  no("create table z(a references)", "references: no table"),
  ok("create table z(a references nosuch(x))", "references: an unknown table"),
  chk("foreign key column", "create table z(a references u(id, b))", "references: two columns"),
  chk("foreign key column", "create table z(a references u(id, b) not null)", "references: two, a valid follower"),
  no("create table z(a references u(id) x)", "references: a bad follower"),
  chk("column list", "create table z(a references u(id collate nocase))", "references: COLLATE in the list"),
  chk("column list", "create table z(a references u(id desc))", "references: DESC in the list"),
  chk("column list", 'create table z(a references u("id" asc))', "references: the check quotes the name as written"),
  ok(
    "create table z(a, foreign key(a) references u(id) on delete no action not deferrable)",
    "foreign key: a table one",
  ),
  ok("create table z(a, b, foreign key (a, b) references u)", "foreign key: no referenced columns"),
  ok("create table z(a, b, foreign key (a, b) references u(id, b) deferrable)", "foreign key: two and two"),
  stp("accepted", "create table z(a, foreign key (a, b) references u)", "foreign key: an unknown column"),
  chk("foreign key count", "create table z(a, foreign key (a) references u(id, b))", "foreign key: one and two"),
  chk("foreign key count", "create table z(a, b, foreign key (a, b) references u(id))", "foreign key: two and one"),
  chk("column list", "create table z(a, foreign key (a collate nocase) references u)", "foreign key: COLLATE"),
  chk("column list", "create table z(a, foreign key (a asc) references u)", "foreign key: ASC"),
  chk("column list", "create table z(a, b, foreign key (a asc, b collate x) references u)", "foreign key: first wins"),
  no("create table z(a, foreign key (a) references u deferrable initially)", "foreign key: INITIALLY alone"),
  no("create table z(a, foreign key references u)", "foreign key: no column list"),

  // --- Table constraints ---
  ok("create table z(a, primary key(a) on conflict ignore unique(a))", "table constraint: no comma between two"),
  ok("create table z(a, check(1) check(2))", "table constraint: CHECKs without a comma"),
  ok("create table z(a, constraint c, check(1))", "table constraint: a name before a comma"),
  ok("create table z(a, constraint c check(a > 0) constraint d unique(a))", "table constraint: names"),
  no("create table z(a, check(1),)", "table constraint: a trailing comma"),
  no("create table z(a, check(1), b)", "table constraint: a column after a constraint"),
  ok("create table z(a, b, primary key(a desc, b))", "table constraint: a key with directions"),
  ok("create table z(a integer, primary key(a autoincrement))", "table constraint: AUTOINCREMENT in the list"),
  stp(
    "accepted",
    "create table z(a, b, primary key(a autoincrement))",
    "table constraint: AUTOINCREMENT on a non-INTEGER column",
  ),
  ok("create table z(a, unique(a) on conflict rollback)", "table constraint: UNIQUE ON CONFLICT"),
  ok("create table z(a, check(a) on conflict fail)", "table constraint: CHECK ON CONFLICT"),
  ok("create table z(a, unique(a collate nocase))", "table constraint: COLLATE in a UNIQUE list"),
  stp("accepted", "create table z(a, unique((a+1)))", "table constraint: an expression in a key"),
  chk("nulls", "create table z(a, unique(a nulls first))", "table constraint: NULLS FIRST"),
  chk("nulls", "create table z(a, unique(a nulls last) on conflict fail)", "table constraint: NULLS LAST"),
  chk("nulls", "create table z(a, primary key(a desc nulls last))", "table constraint: NULLS in a key"),
  chk("nulls", "create table z(a, unique(a nulls first), check(1))", "table constraint: NULLS, more after"),
  no("create table z(a, primary key(a nulls first) x)", "table constraint: NULLS, then a bad token"),
  stp("accepted", "create table z(a, primary key(nosuch))", "table constraint: an unknown key column", {
    classes: { "3.55": "stopped", "3.39": "stopped" },
  }),
  no("create table z(a, primary key)", "table constraint: a key with no list"),
  no("create table z(a, unique())", "table constraint: an empty list"),
  no("create table z(a, foreign)", "table constraint: FOREIGN alone"),

  // --- Table options ---
  ok("create table z(a int) strict", "option: STRICT"),
  ok("create table z(a primary key) without rowid", "option: WITHOUT ROWID"),
  ok("create table z(a int primary key) without rowid, strict", "option: both"),
  ok("create table z(a int primary key) STRICT, Without RowId", "option: any case"),
  ok("create table z(a int) strict, strict", "option: STRICT twice"),
  no("create table z(a int) strict strict", "option: no comma"),
  no("create table z(a int) without", "option: WITHOUT alone"),
  no("create table z(a int) without rowid,", "option: a trailing comma"),
  no("create table z(a int) strict,", "option: a trailing comma after STRICT"),
  chk("table option", "create table z(a int) foo", "option: unknown"),
  chk("table option", "create table z(a int) without foo", "option: WITHOUT unknown"),
  chk("table option", "create table z(a int) 'strict'", "option: a string"),
  chk("table option", 'create table z(a int) "strict"', "option: a quoted name"),
  chk("table option", "create table z(a primary key) without 'rowid'", "option: WITHOUT a string"),
  chk("table option", "create table z(a int) x, strict", "option: unknown, then a comma (stops there)"),
  chk("table option", "create table z(a int) strict, x", "option: unknown last"),
  chk("table option", "create table z(a int) x, y", "option: two unknown"),
  chk("table option", "create table z(a, b int as (1)) x", "option: a resolution rule doesn't replace it"),
  chk("table option", "create table z(a check (nosuch > 0)) x", "option: a CHECK's name doesn't replace it"),
  chk("table option", "create table z(a primary key) without rowid, x", "option: no shape rule to replace it"),
  no("create table z(a int) without x y", "option: a bad token after"),
  ok("create table z(a int) strict;", "option: then a semicolon"),
  ok("create table z(a int), strict", "option: a comma before the first"),
  ok("create table z(a int) , strict , strict", "option: a comma before each"),
  no("create table z(a int),", "option: a comma alone"),
  no("create table z(a int),, strict", "option: two commas"),
  chk("table option", "create table z(a int), x", "option: a comma before an unknown one"),
  chk("without rowid key", "create table z(a int), strict, without rowid", "option: a comma, then a shape rule"),
  chk("table option", "create table z(a int) x; create table z2(b)", "option: unknown last before a semicolon"),

  // --- Shape rules (sqlite3EndTable), each with a trailing-syntax-error companion ---
  chk("without rowid key", "create table z(a int) without rowid", "shape: WITHOUT ROWID with no key"),
  chk("without rowid key", "create table z(a unique) without rowid", "shape: UNIQUE is no key"),
  no("create table z(a int) without rowid x", "shape: a syntax error wins over the missing key"),
  chk(
    "without rowid autoincrement",
    "create table z(a integer primary key autoincrement) without rowid",
    "shape: AUTOINCREMENT",
  ),
  chk("strict datatype", "create table z(a) strict", "shape: STRICT, a missing type"),
  chk("strict datatype", "create table z(a foo) strict", "shape: STRICT, an unknown type"),
  chk("strict datatype", "create table z(a INT(10)) strict", "shape: STRICT, a sized type"),
  chk("strict datatype", "create table z(a int int) strict", "shape: STRICT, two words"),
  chk("strict datatype", 'create table z(a "in""t") strict', "shape: STRICT, the message dequotes"),
  chk("strict datatype", 'create table z(a "foo" "bar") strict', "shape: STRICT, dequoted to the first close"),
  chk("strict datatype", 'create table z(a foo "bar") strict', "shape: STRICT, not dequoted after a word"),
  chk("strict datatype", 'create table z(a [a"b]) strict', "shape: STRICT, a bracketed type"),
  chk("strict datatype", 'create table z(a "") strict', "shape: STRICT, an empty quoted type"),
  chk("strict datatype", "create table z(a t) strict", "shape: STRICT, a one-letter type"),
  chk("strict datatype", "create table z(a int  /* c */  eger) strict", "shape: STRICT, a comment inside the type"),
  chk("strict datatype", "create table z(a x generated always) strict", "shape: STRICT, trimmed to x"),
  chk("strict datatype", 'create table z(a "generated" always, b int) strict', "shape: STRICT, a quoted GENERATED"),
  chk("strict datatype", "create table z(a generated always) strict", "shape: STRICT, trimmed to nothing"),
  chk(
    "strict datatype",
    "create table z(b int, a generated always as (1)) strict",
    "shape: STRICT, a generated column",
  ),
  chk("strict datatype", "create table z(a, b foo) strict", "shape: STRICT, the first column first"),
  chk("strict datatype", "create table z(a foo, b) strict", "shape: STRICT, an unknown type first"),
  ok('create table z(a "int", b \'text\', c [real], d `integer`, e "BLOB", f Any) strict', "shape: STRICT, quoted"),
  ok("create table z(a int generated always, b int generated always as (1)) strict", "shape: STRICT, trimmed"),
  ok("create table z(a int /* c */) strict", "shape: STRICT, a comment after the type"),
  // 3.39 trims a trailing `always`, then `generated`, as text (3.55 trims the two tokens): what it passes parses.
  // Its trim reads the type's spacing and length, which printing changes, so the printed form isn't held.
  ok(
    "create table z(a integer      always) strict",
    "parse-check: strict datatype; shape: STRICT, 3.39 trims ALWAYS as text",
    { ...ONLY_339, unprinted: SPACING },
  ),
  ok(
    "create table z(a intgenerated always) strict",
    "parse-check: strict datatype; shape: STRICT, 3.39 trims GENERATED as text",
    { ...ONLY_339, unprinted: SPACING },
  ),
  ok("create table z(a int generated always as (1), b int) strict", "shape: STRICT, trimmed by both before AS"),
  chk("strict datatype", "create table z(a foo always always) strict", "shape: STRICT, neither engine passes it"),
  no("create table z(a) strict x", "shape: a syntax error wins over STRICT"),
  chk("generated only", "create table z(a as (1))", "shape: only generated columns"),
  chk("generated only", "create table z(a as (1), b as (2) stored)", "shape: two generated columns"),
  chk("generated only", "create table z(a int as (1) check (nosuch))", "shape: over a CHECK's name"),
  chk("generated only", "create table z(a as (nosuch))", "shape: over a generated column's name"),
  // Only the first rule in EndTable's order, and it replaces an unknown last option.
  chk("strict datatype", "create table z(a) strict, without rowid", "shape order: STRICT before the key"),
  chk(
    "without rowid key",
    "create table z(a int as (1)) strict, without rowid",
    "shape order: the key before generated",
  ),
  chk("strict datatype", "create table z(a as (1)) strict, without rowid", "shape order: STRICT first"),
  chk("strict datatype", "create table z(a check (nosuch)) strict", "shape order: STRICT before CHECK names"),
  chk("without rowid key", "create table z(a check (nosuch)) without rowid", "shape order: the key before CHECK"),
  chk(
    "strict datatype",
    "create table z(a integer primary key autoincrement, b) strict, without rowid",
    "shape order: STRICT before AUTOINCREMENT",
  ),
  chk("strict datatype", "create table z(a) strict, x", "overwrite: STRICT replaces an unknown last option"),
  chk("without rowid key", "create table z(a int) without rowid, x", "overwrite: the key replaces it"),
  chk(
    "without rowid autoincrement",
    "create table z(a integer primary key autoincrement) without rowid, x",
    "overwrite: AUTOINCREMENT replaces it",
  ),
  chk("generated only", "create table z(a int as (1)) x", "overwrite: generated-only replaces it"),
  chk("strict datatype", "create table z(a) strict, without rowid, x", "overwrite: the first rule replaces it"),
  chk("table option", "create table z(a as (1)) x, strict", "overwrite: not past a comma"),

  // --- CREATE INDEX ---
  ok("create index z on t(a)", "index: one column"),
  ok(
    "create unique index if not exists main.z on t(a collate nocase desc, b asc, a+1, c) where a > 0",
    "index: every part",
  ),
  ok("create index aux.z on at(x)", "index: an attached schema"),
  ok("create index z on t(1)", "index: a constant"),
  ok("create index z on t('a', \"a\")", "index: a string and a quoted name"),
  ok("create index z on t(a collate nocase collate binary)", "index: COLLATE twice"),
  ok("create index z on t((a) collate nocase)", "index: parentheses"),
  ok("create index z on nosuch(a)", "index: an unknown table"),
  ok("create index z on t(a) where nosuch = 1", "index: an unknown column in WHERE"),
  ok("create index z on t(a, b) where a > ?", "index: a parameter in WHERE (resolution)"),
  ok("create index z on t(?)", "index: a parameter (resolution)"),
  ok("create index temp.z on t(a)", "index: TEMP index on a main table (resolution)"),
  ok("create index z on t(random())", "index: a non-deterministic function (resolution)"),
  no("create temp index z on t(a)", "index: TEMP"),
  no("create index z on main.t(a)", "index: a qualified table"),
  no("create index z on t()", "index: an empty list"),
  no("create index z on t(a) where", "index: WHERE alone"),
  no("create index z on t", "index: no list"),
  no("create index z t(a)", "index: no ON"),
  no("create index on t(a)", "index: no name"),
  no("create index z on t(a) x", "index: a bad token after"),
  chk("index nulls", "create index z on t(a nulls first)", "index: NULLS FIRST"),
  chk("index nulls", "create index z on t(a nulls last)", "index: NULLS LAST"),
  chk("index nulls", "create index z on t(a desc nulls last, b nulls first)", "index: the first NULLS"),
  chk("index nulls", "create index z on nosuch(a nulls first)", "index: before the table lookup"),
  chk("index nulls", "create index z on t(nosuch nulls first)", "index: before the column lookup"),
  chk("index nulls", "create unique index ti on t(a nulls first)", "index: before the name collision"),
  no("create index z on t(a nulls first) x", "index: a syntax error wins over NULLS"),
  no("create index z on t(a nulls)", "index: NULLS alone"),

  // --- CREATE VIRTUAL TABLE ---
  ok("create virtual table z using fts5(a, b, tokenize='porter')", "virtual: fts5"),
  ok("create virtual table z using fts5", "virtual: no arguments"),
  ok("create virtual table z using fts5()", "virtual: empty parentheses"),
  ok("create virtual table z using rtree(id, x0, x1)", "virtual: rtree"),
  ok(
    "create virtual table if not exists aux.z using nosuch(anything(whatever (you) [want], 'x'), ,)",
    "virtual: balanced text",
  ),
  ok("create virtual table z using m(a b c, (d, e), 'f' g)", "virtual: arguments of several tokens"),
  ok("create virtual table z using m(a; b)", "virtual: a semicolon in an argument"),
  ok("create virtual table z using m(select, from)", "virtual: keywords"),
  ok('create virtual table z using m(")")', "virtual: a quoted parenthesis"),
  ok("create virtual table z using m(a /* ) */ b)", "virtual: a comment inside an argument"),
  ok("create virtual table z using m(a -- )\n)", "virtual: a line comment after an argument"),
  ok("create virtual table z using m(,)", "virtual: two empty arguments"),
  ok("create virtual table z using m( )", "virtual: a space"),
  ok("create virtual table temp.z using m", "virtual: a schema"),
  ok("create virtual table z using 'm'", "virtual: a string module"),
  no("create virtual table z using m((a)", "virtual: unbalanced"),
  no("create temp virtual table z using m", "virtual: TEMP"),
  no("create virtual table z using", "virtual: no module"),
  no("create virtual table z", "virtual: no USING"),
  no("create virtual z using m", "virtual: no TABLE"),
  no("create virtual table z using m(1a)", "virtual: a bad token inside"),

  // --- ALTER TABLE ---
  ok("alter table t rename to z", "alter: RENAME TO"),
  ok("alter table main.t rename to z", "alter: a schema"),
  no("alter table t rename to aux.z", "alter: RENAME TO a qualified name"),
  ok("alter table t add d", "alter: ADD"),
  ok("alter table t add column d int not null default 0", "alter: ADD COLUMN"),
  ok("alter table u add d references u(id) on delete cascade", "alter: ADD with REFERENCES"),
  ok("alter table u add d as (a + 1) stored", "alter: ADD a STORED column (refused when run)"),
  ok("alter table u add d generated always as (a + 1) virtual", "alter: ADD a generated column"),
  ok("alter table t add 'd' int", "alter: ADD a string name"),
  ok('alter table t add "check" int', "alter: ADD a quoted CHECK"),
  ok("alter table t add [constraint] int", "alter: ADD a bracketed CONSTRAINT"),
  no("alter table t add column check int", "alter: ADD COLUMN CHECK"),
  ok("alter table t drop column a", "alter: DROP COLUMN"),
  ok("alter table t drop a", "alter: DROP"),
  ok("alter table t rename column a to z", "alter: RENAME COLUMN"),
  ok("alter table t rename a to z", "alter: RENAME a column"),
  ok("alter table u rename column column to b", "alter: a column named COLUMN after COLUMN (resolution)"),
  no("alter table u rename column to b", "alter: RENAME COLUMN with no name"),
  ok("alter table aux.at rename column x to y", "alter: an attached table"),
  ok("alter table t drop constraint c", "alter: DROP CONSTRAINT", ONLY_355),
  ok("alter table t alter column a drop not null", "alter: ALTER COLUMN DROP NOT NULL", ONLY_355),
  ok("alter table t alter a drop not null", "alter: ALTER DROP NOT NULL", ONLY_355),
  ok("alter table t alter column a set not null", "alter: SET NOT NULL", ONLY_355),
  ok("alter table u alter column a set not null on conflict ignore", "alter: SET NOT NULL ON CONFLICT", ONLY_355),
  ok("alter table u add constraint c check (a > 0) on conflict fail", "alter: ADD CONSTRAINT CHECK", ONLY_355),
  ok('alter table u add constraint "c" check (a > 0)', "alter: a quoted constraint name", ONLY_355),
  ok("alter table u add check (a > 0) on conflict replace", "alter: ADD CHECK", ONLY_355),
  ok("alter table u add check (nosuch > 0)", "alter: ADD CHECK, an unknown column (resolution)", ONLY_355),
  no("alter table u add constraint check (a > 0)", "alter: ADD CONSTRAINT with no name"),
  no("alter table t add constraint c unique(a)", "alter: ADD CONSTRAINT UNIQUE"),
  no("alter table t add primary key(a)", "alter: ADD PRIMARY KEY"),
  no("alter table u alter column a set not null on conflict raise", "alter: SET NOT NULL ON CONFLICT RAISE"),
  no("alter table u alter a set null", "alter: SET NULL"),
  no("alter table u alter column a set default 1", "alter: SET DEFAULT"),
  no("alter table u alter column a drop default", "alter: DROP DEFAULT"),
  no("alter table u drop constraint", "alter: DROP CONSTRAINT with no name"),
  no("alter table u drop constraint c x", "alter: a bad token after DROP CONSTRAINT"),
  no("alter table t rename", "alter: RENAME alone"),
  no("alter table t add", "alter: ADD alone"),
  no("alter table t", "alter: nothing"),
  no("alter table t modify a int", "alter: MODIFY"),
  no("alter t add d", "alter: no TABLE"),
  chk("add column key", "alter table t add d primary key", "alter: ADD a key column"),
  chk("add column key", "alter table t add d unique", "alter: ADD a UNIQUE column"),
  chk("add column key", "alter table t add d unique not null", "alter: UNIQUE, more after"),
  chk("add column key", "alter table t add d constraint c unique", "alter: a named UNIQUE"),
  chk("add column key", "alter table t add d not null primary key", "alter: the key before UNIQUE"),
  chk("add column key", "alter table t add d default 1 unique", "alter: a DEFAULT then UNIQUE"),
  no("alter table t add column d primary key x", "alter: a syntax error wins over the key rule"),
  chk("default not constant", "alter table t add d default (b)", "alter: a DEFAULT naming a column"),
  chk("default not constant", "alter table t add d primary key default (?)", "alter: the column's check wins"),
  chk("foreign key column", "alter table t add d unique references u(id, a)", "alter: the FK check wins"),
  chk("generated default", "alter table t add d unique as (1) default 1", "alter: the generated check wins"),
  chk("generated column", "alter table t add d primary key as (1) foo", "alter: a storage word, then the key"),
  ok("alter table t add d default (abs(1))", "alter: a constant function"),
  ok("alter table t add d default x", "alter: a word"),
  ok("alter table t add d check(?)", "alter: a parameter in CHECK (resolution, at run time)"),
  stp("accepted", "alter table t add b", "alter: a duplicate column", {
    classes: { "3.55": "stopped", "3.39": "stopped" },
  }),

  // --- DROP ---
  ok("drop table t", "drop: a table"),
  ok("drop table if exists main.z", "drop: IF EXISTS and a schema"),
  ok("drop index if exists ti", "drop: an index"),
  ok("drop index main.ti", "drop: an index with a schema"),
  ok("drop table z", "drop: an unknown table (resolution)"),
  ok("drop index z", "drop: an unknown index (resolution)"),
  ok("drop table if exists 'z'", "drop: a string name"),
  no("drop table if exists t, u", "drop: two tables"),
  no("drop table", "drop: no name"),
  no("drop table if z", "drop: IF without EXISTS"),
  no("drop table if not exists z", "drop: IF NOT EXISTS"),
  no("drop column a", "drop: COLUMN"),
  no("drop index z on t", "drop: an index ON a table"),
];

// --- Name probes: every DDL name slot × unusual spellings, for parser and printer ---

/** The DDL name slots, each a statement with `W` where the name goes. */
/**
 * The DDL name slots: each a statement with `W` where the name goes, and the
 * recorded position (engine-lists.golden.json) whose refusals it follows; a
 * table option refuses every bare word but STRICT (the option check or a
 * syntax error), so it has none.
 */
const SLOTS: [string, string, keyof typeof REFUSED | null][] = [
  ["table", "create table W(a)", "head"],
  ["table after IF NOT EXISTS", "create table if not exists W(a)", "column"],
  ["column", "create table z(W int)", "column"],
  ["type", "create table z(a W)", "type"],
  ["constraint", "create table z(a constraint W check(1))", "column"],
  ["references table", "create table z(a references W)", "column"],
  ["references column", "create table z(a references u(W))", "column"],
  ["match", "create table z(a references u match W)", "column"],
  ["default", "create table z(a default W)", "default"],
  ["table option", "create table z(a int) W", null],
  ["index", "create index W on t(a)", "head"],
  ["index table", "create index z on W(a)", "column"],
  ["index collation", "create index z on t(a collate W)", "collation"],
  ["virtual table", "create virtual table W using m", "head"],
  ["module", "create virtual table z using W", "column"],
  ["alter table", "alter table W rename to z", "column"],
  ["rename to", "alter table t rename to W", "column"],
  ["add", "alter table t add W", "altered"],
  ["add column", "alter table t add column W", "column"],
  ["drop", "alter table t drop W", "altered"],
  ["rename column to", "alter table t rename a to W", "column"],
  ["drop table", "drop table W", "head"],
];

/** The spellings: fallback, refused and JOIN_KW keywords, IF and COLUMN, quotes, number shapes, mixed case. */
const SPELLINGS = [
  "abort",
  "key",
  "replace",
  "temp",
  "order",
  "returning",
  "left",
  "if",
  "column",
  "Order",
  "Key",
  '"a""b"',
  "`a``b`",
  "[a\"b'c]",
  "'a''b'",
  '"1"',
  '"1e5"',
  '"0x1"',
  '"1_0"',
  '"1x"',
  "_1",
  "x_1",
];

/** The answer each probe gets on both engines, by the slot's grammar: accepted unless the word is refused there. */
const NAME_ROWS: StmtRow[] = SLOTS.flatMap(([slot, template, position]) =>
  SPELLINGS.map((spelling): StmtRow => {
    const stmt = template.replace("W", spelling);
    const bare = /^[A-Za-z_]\w*$/.test(spelling);
    const refused = position === null ? true : bare && REFUSED[position]["3.55"].includes(spelling.toUpperCase());
    const note = `DDL name probe: ${slot}, ${spelling}`;
    if (position === null) return chk("table option", stmt, note);
    return { stmt, expect: refused ? "rejected" : "accepted", note };
  }),
);

export const TABLE_ROWS: readonly StmtRow[] = [...HAND_ROWS, ...NAME_ROWS];
