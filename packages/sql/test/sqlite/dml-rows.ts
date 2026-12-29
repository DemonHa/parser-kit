// The SQLite oracle corpus's DML and trigger rows (L6): `stmt` rows, sent to
// SQLite 3.55 and 3.39 exactly as written, by table-rows.ts's rules: `expect`
// is what the parser does (it parses what either engine's grammar took, `only`
// naming the one engine that did), a mirrored refusal is a `check` noted
// `parse-check: <name>`, and a `stopped` answer (a name check partway through)
// has a `stopped:` note and a companion row.
//
// Every row is one statement (an INSERT, REPLACE, UPDATE, DELETE, WITH before
// one, CREATE TRIGGER or DROP TRIGGER) on the fixture tables: t(a, b, c),
// u(id INTEGER PRIMARY KEY, a, b UNIQUE), log(x), the view v, aux.at(x) and the
// FTS5 table ft; a trigger takes a free name (`z`, `z2`) unless it collides on
// purpose. acceptance.test.ts holds every DML and trigger row to one statement. The sweep behind them
// (each form, each optional word, each check with a valid follower, a bad
// follower and the end, the upsert's ON against a join's, the trigger body's
// restrictions, and the name probes below) was run on both engines before the
// grammar was written.

import { REFUSED } from "../../src/sqlite/engine-lists";
import type { StmtRow } from "./table-rows";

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
/** `N columns assigned M values` is a check for a row value, a codegen error for a subquery: the row says which. */
const ASSIGNED_CHECK = { classes: { "3.55": "check" as const, "3.39": "check" as const } };
/** `?0` gets the variable-number check (the message is also the runtime limit's). */
const VARIABLE = { classes: { "3.55": "check" as const, "3.39": "check" as const } };
const ASSIGNED_LATE = { classes: { "3.55": "invalid" as const, "3.39": "invalid" as const } };

/** A trigger on t around one body text. */
const trig = (body: string) => `create trigger z after insert on t begin ${body} end`;

const HAND_ROWS: StmtRow[] = [
  // --- INSERT: the verbs and conflict forms ---
  ok("insert into t values (1, 2, 3)", "insert: VALUES"),
  ok("INSERT INTO t VALUES (1, 2, 3), (4, 5, 6)", "insert: several rows"),
  ok("insert or rollback into t values (1, 2, 3)", "insert: OR ROLLBACK"),
  ok("insert or abort into t values (1, 2, 3)", "insert: OR ABORT"),
  ok("insert or replace into t values (1, 2, 3)", "insert: OR REPLACE"),
  ok("insert or fail into t values (1, 2, 3)", "insert: OR FAIL"),
  ok("insert or ignore into t values (1, 2, 3)", "insert: OR IGNORE"),
  no("insert or into t values (1, 2, 3)", "insert: OR without an action"),
  no("insert or raise into t values (1, 2, 3)", "insert: OR with RAISE"),
  no("insert or nothing into t values (1, 2, 3)", "insert: OR with a non-action word"),
  ok("replace into t values (1, 2, 3)", "insert: REPLACE"),
  no("replace or ignore into t values (1, 2, 3)", "insert: REPLACE takes no OR"),
  no("insert t values (1, 2, 3)", "insert: INTO is required"),
  no("replace t values (1, 2, 3)", "insert: REPLACE needs INTO"),
  no("insert into", "insert: the end after INTO"),
  no("insert", "insert: the end after INSERT"),
  no("insert into t", "insert: no source"),
  no("insert into t junk", "insert: a word for a source"),
  ok("insert into t values (1, 2, 3);", "insert: a trailing semicolon"),

  // --- INSERT: the target ---
  ok("insert into main.t values (1, 2, 3)", "insert: a schema"),
  ok("insert into aux.at values (1)", "insert: the attached schema"),
  ok("insert into temp.t values (1, 2, 3)", "insert: temp is a name the lookup refuses (resolution)"),
  no("insert into main.aux.t values (1)", "insert: three parts"),
  ok("insert into t as x values (1, 2, 3)", "insert: an AS alias"),
  ok("insert into main.t as x (a) values (1)", "insert: a schema, an alias and columns"),
  no("insert into t x values (1, 2, 3)", "insert: a bare alias is refused"),
  no("insert into t as values (1, 2, 3)", "insert: AS without a name"),
  ok('insert into "t" values (1, 2, 3)', "insert: a quoted target"),
  ok("insert into 't' values (1, 2, 3)", "insert: a string as the target"),
  ok("insert into [t] as [x] ([a]) values (1)", "insert: brackets everywhere"),
  ok("insert into nosuch values (1)", "insert: an unknown table (resolution)"),
  ok("insert into v values (1, 2)", "insert: a view (resolution)"),
  ok("insert into ft values ('x')", "insert: the FTS table (3.39: no module)"),

  // --- INSERT: the column list ---
  ok("insert into t(a, b, c) values (1, 2, 3)", "insert: a column list"),
  ok("insert into t (a) values (1)", "insert: one column, spaced"),
  no("insert into t() values ()", "insert: an empty column list"),
  no("insert into t(a,) values (1)", "insert: a trailing comma in the columns"),
  no("insert into t(a collate nocase) values (1)", "insert: the columns are an idlist (no COLLATE)"),
  no("insert into t(a desc) values (1)", "insert: the columns are an idlist (no direction)"),
  no("insert into t(t.a) values (1)", "insert: the columns are plain names"),
  ok("insert into t(a, a) values (1, 2)", "insert: a column twice"),
  ok("insert into t(nosuch) values (1)", "insert: an unknown column (resolution)"),
  ok("insert into t(a, b) values (1)", "insert: too few values (resolution)"),
  ok("insert into t values (1)", "insert: too few values for the table (resolution)"),

  // --- INSERT: the sources ---
  ok("insert into t default values", "insert: DEFAULT VALUES"),
  ok("insert into t(a) default values", "insert: DEFAULT VALUES with columns (resolution)"),
  no("insert into t default", "insert: DEFAULT without VALUES"),
  no("insert into t default values (1)", "insert: DEFAULT VALUES takes no row"),
  ok("insert into u default values returning id", "insert: DEFAULT VALUES and RETURNING"),
  no("insert into u default values on conflict do nothing", "insert: no upsert after DEFAULT VALUES"),
  no("insert into t values ()", "insert: an empty row"),
  no("insert into t values (default)", "insert: DEFAULT in a row"),
  no("insert into t values", "insert: VALUES with no row"),
  no("insert into t values (1, 2, 3),", "insert: a trailing comma in the rows"),
  ok(
    "insert into t values (1), (1, 2)",
    "parse-check: values terms; insert: rows of different sizes (3.39 parses)",
    ONLY_339,
  ),
  ok("insert into t select 1, 2, 3", "insert: SELECT"),
  ok("insert into t select * from t where a", "insert: SELECT FROM"),
  ok("insert into t select a, b, c from t union all select 1, 2, 3", "insert: a compound"),
  ok("insert into t values (1, 2, 3) union select 4, 5, 6", "insert: VALUES in a compound"),
  ok("insert into t select 1, 2, 3 order by 1 limit 1", "insert: ORDER BY and LIMIT"),
  no("insert into t values (1, 2, 3) order by 1", "insert: no ORDER BY after VALUES"),
  ok("insert into t with c as (select 1 limit 1) select 1, 2, 3 from c", "insert: WITH in the source"),
  no("insert into t (select 1, 2, 3)", "insert: a parenthesised query"),
  ok("insert into t values ((select 1), 2, 3)", "insert: a subquery value"),
  ok("insert into t values (?, :a, @b)", "insert: parameters"),
  no("insert into t values (?0, 1, 2)", "parse-check: variable number; insert: ?0", VARIABLE),
  ok("insert into t values (1, 2, 3) returning *", "insert: RETURNING *"),

  // --- WITH before DML (L5's PENDING_L6) ---
  ok("with c as (select 1 limit 1) insert into log values (1)", "with: before INSERT"),
  ok("with c as (select 1 limit 1) update t set a = 1", "with: before UPDATE"),
  ok("with c as (select 1 limit 1) delete from t", "with: before DELETE"),
  ok("with c as (select 1 limit 1) replace into log values (1)", "with: before REPLACE"),
  ok("with recursive c(x) as (select 1 limit 1) insert into log select x from c", "with: RECURSIVE before INSERT"),
  ok(
    "with c as materialized (select 1 limit 1), d as (select 2 limit 1) delete from t",
    "with: two CTEs before DELETE",
  ),
  no("with c as (select 1) pragma x", "with: before a session statement"),
  no("with c as (select 1) create table z(a)", "with: before DDL"),
  no("with c as (select 1) with d as (select 2) delete from t", "with: twice"),
  no("with c as (select 1) insert into log default", "with: DEFAULT without VALUES"),
  no("select * from (with c as (select 1) insert into log values (1))", "with: DML in a subquery"),
  no("with c as (insert into log values (1)) select 1", "with: DML in a CTE"),

  // --- upserts ---
  ok("insert into u values (1, 2, 3) on conflict do nothing", "upsert: DO NOTHING without a target"),
  ok("insert into u values (1, 2, 3) on conflict (id) do nothing", "upsert: a target"),
  ok("insert into u values (1, 2, 3) on conflict (id) do update set a = 1", "upsert: DO UPDATE"),
  ok(
    "insert into u values (1, 2, 3) on conflict (id) do update set a = excluded.a where a > 1",
    "upsert: DO UPDATE with excluded and WHERE",
  ),
  ok("insert into u values (1, 2, 3) on conflict (id) where id > 0 do nothing", "upsert: a target WHERE"),
  ok("insert into u values (1, 2, 3) on conflict do update set a = 1", "upsert: DO UPDATE without a target"),
  ok(
    "insert into u values (1, 2, 3) on conflict (b) do nothing on conflict (id) do update set a = 1 on conflict do nothing",
    "upsert: a chain of three",
  ),
  ok(
    "insert into u values (1, 2, 3) on conflict (id) do update set a = 1 where 1 on conflict do update set b = 2",
    "upsert: DO UPDATE WHERE then another",
  ),
  no(
    "insert into u values (1, 2, 3) on conflict do nothing on conflict (id) do nothing",
    "upsert: only the last may omit its target",
  ),
  no("insert into u values (1, 2, 3) on conflict do nothing on conflict do nothing", "upsert: two without targets"),
  no("insert into u values (1, 2, 3) on conflict () do nothing", "upsert: an empty target"),
  no("insert into u values (1, 2, 3) on conflict where 1 do nothing", "upsert: WHERE without a target"),
  no("insert into u values (1, 2, 3) on conflict", "upsert: the end after CONFLICT"),
  no("insert into u values (1, 2, 3) on conflict do", "upsert: the end after DO"),
  no("insert into u values (1, 2, 3) on conflict do junk", "upsert: DO with a bad word"),
  no("insert into u values (1, 2, 3) on do nothing", "upsert: CONFLICT is required"),
  no("insert into u values (1, 2, 3) on conflict do update a = 1", "upsert: SET is required"),
  no("insert into u values (1, 2, 3) on conflict do update set a = 1 from t", "upsert: no FROM in DO UPDATE"),
  ok(
    "insert into u values (1, 2, 3) on conflict (id collate nocase asc) do nothing",
    "upsert: COLLATE and a direction (resolution)",
  ),
  ok("insert into u values (1, 2, 3) on conflict (id desc) do nothing", "upsert: DESC"),
  ok("insert into u values (1, 2, 3) on conflict (id nulls first) do nothing", "upsert: NULLS (resolution)"),
  ok("insert into u values (1, 2, 3) on conflict (id, b) do nothing", "upsert: two columns (resolution)"),
  ok("insert into u values (1, 2, 3) on conflict (id + 1) do nothing", "upsert: an expression target (resolution)"),
  ok("insert into u values (1, 2, 3) on conflict (nosuch) do nothing", "upsert: an unknown target column"),
  ok("insert into u values (1, 2, 3) on conflict (id) do update set (a, b) = (1, 2)", "upsert: a row-value SET"),
  ok("insert into u values (1, 2, 3) on conflict (id) do update set a == 1", "upsert: == in SET"),
  ok("insert into ft values ('x') on conflict do nothing", "upsert: on the FTS table (resolution)"),
  ok("insert into v values (1, 2) on conflict do nothing", "upsert: on a view (resolution)"),
  ok("insert into u values (1, 2, 3) on conflict do nothing returning id", "upsert: then RETURNING"),
  ok("insert into u select 1, 2, 3 on conflict do nothing", "upsert: after SELECT with no FROM"),
  no("insert into u select * from u on conflict do nothing", "upsert: after FROM the ON is the join's"),
  ok("insert into u select * from u where 1 on conflict do nothing", "upsert: WHERE disambiguates"),
  ok("insert into u select * from u where 1 on conflict (id) do update set a = 1", "upsert: WHERE, then a target"),
  ok("insert into u select * from u group by id on conflict do nothing", "upsert: after GROUP BY"),
  ok("insert into u select * from u group by id having 1 on conflict do nothing", "upsert: after HAVING"),
  ok("insert into u select id, a, b from u window w as () on conflict do nothing", "upsert: after WINDOW"),
  ok("insert into u select * from u order by 1 on conflict do nothing", "upsert: after ORDER BY"),
  ok("insert into u select * from u limit 1 on conflict do nothing", "upsert: after LIMIT"),
  ok("insert into u select u.* from u join t on 1 on conflict do nothing", "upsert: after a join's ON"),
  ok("insert into u select u.* from u join t using (a) on conflict do nothing", "upsert: after USING"),
  no("insert into u select u.* from u join t on conflict do nothing", "upsert: a join's ON takes it"),
  no("insert into u select u.* from u, t on conflict do nothing", "upsert: after a comma item the ON is the join's"),
  no("insert into u select * from u as x on conflict do nothing", "upsert: after an aliased item"),
  no("insert into u select * from u indexed by ti on conflict do nothing", "upsert: after INDEXED BY"),
  no("insert into u select * from (select 1, 2, 3) on conflict do nothing", "upsert: after a subquery item"),
  no("insert into u select * from json_each(1) on conflict do nothing", "upsert: after a table function"),
  no("insert into u select * from (u) on conflict do nothing", "upsert: after a parenthesised item"),
  ok("insert into u select 1, 2, 3 union select 4, 5, 6 on conflict do nothing", "upsert: after a compound"),
  ok("insert into u values (1, 2, 3) union select 4, 5, 6 on conflict do nothing", "upsert: VALUES compound"),
  ok("insert into u values (1, 2, 3), (4, 5, 6) on conflict (id) do nothing", "upsert: after several rows"),
  ok(
    "insert into u select * from u where 1 on conflict (id) do update set a = excluded.a",
    "upsert: excluded after SELECT",
  ),

  // --- RETURNING ---
  ok("insert into u values (1, 2, 3) returning id, a as x, b y, *", "returning: items, aliases and a star"),
  ok("insert into u values (1, 2, 3) returning u.*", "returning: a table star (resolution)"),
  ok("insert into u values (1, 2, 3) returning *, u.*", "returning: a star then a table star (resolution)"),
  no("insert into u values (1, 2, 3) returning", "returning: nothing"),
  no("insert into u values (1, 2, 3) returning a,", "returning: a trailing comma"),
  no("insert into u values (1, 2, 3) returning a from u", "returning: no FROM"),
  no("insert into u values (1, 2, 3) returning a order by 1", "returning: no ORDER BY"),
  no("insert into u values (1, 2, 3) returning id on conflict do nothing", "returning: before an upsert"),
  ok("insert into u values (1, 2, 3) returning (select 1), id + 1", "returning: expressions"),
  ok("insert into u values (1, 2, 3) returning nosuch", "returning: an unknown column (resolution)"),
  ok("update t set a = 1 returning *", "returning: on UPDATE"),
  ok("update t set a = 1 returning t.*", "returning: a table star on UPDATE (resolution)"),
  ok("delete from t returning a as b, *", "returning: on DELETE"),
  ok("delete from t returning t.*", "returning: a table star on DELETE (resolution)"),
  no("delete from t returning", "returning: nothing on DELETE"),

  // --- UPDATE ---
  ok("update t set a = 1", "update: one item"),
  ok("UPDATE t SET a = 1, b = 2 WHERE c", "update: several items and WHERE"),
  ok("update or rollback t set a = 1", "update: OR ROLLBACK"),
  ok("update or abort t set a = 1", "update: OR ABORT"),
  ok("update or replace t set a = 1", "update: OR REPLACE"),
  ok("update or fail t set a = 1", "update: OR FAIL"),
  ok("update or ignore t set a = 1", "update: OR IGNORE"),
  no("update or t set a = 1", "update: OR without an action"),
  ok("update main.t set a = 1", "update: a schema"),
  ok("update t as x set a = 1 where x.a", "update: an AS alias"),
  no("update t x set a = 1", "update: a bare alias"),
  ok("update t indexed by ti set a = 1", "update: INDEXED BY"),
  ok("update t not indexed set a = 1", "update: NOT INDEXED"),
  ok("update t as x indexed by ti set a = 1", "update: an alias then INDEXED BY"),
  no("update t indexed by ti as x set a = 1", "update: INDEXED BY before the alias"),
  no("update t indexed ti set a = 1", "update: INDEXED without BY"),
  no("update t not set a = 1", "update: NOT without INDEXED"),
  ok("update t indexed by nosuch set a = 1", "update: an unknown index (resolution)"),
  no("update t", "update: no SET"),
  no("update t set", "update: SET with nothing"),
  no("update t set a", "update: no value"),
  no("update t set a 1", "update: no ="),
  no("update t set a = ", "update: = then the end"),
  ok("update t set a == 1", "update: =="),
  no("update t set a := 1", "update: no :="),
  no("update t set t.a = 1", "update: a qualified SET column"),
  no("update t set a = 1,", "update: a trailing comma"),
  ok("update t set a = 1 where 1 returning a", "update: WHERE then RETURNING"),
  no("update t set a = 1 returning a where 1", "update: RETURNING before WHERE"),
  no("update t set a = 1 order by a limit 1", "update: no ORDER BY / LIMIT (optional build)"),
  no("update t set a = 1 limit 1", "update: no LIMIT"),
  ok("update nosuch set a = 1", "update: an unknown table (resolution)"),
  ok("update t set nosuch = 1", "update: an unknown column (resolution)"),
  ok("update v set a = 1", "update: a view (resolution)"),
  ok("update t set a = ?, b = :b", "update: parameters"),

  // --- UPDATE: row-value SET and its check ---
  ok("update t set (a, b) = (1, 2)", "set: a row value"),
  ok("update t set (a) = (1)", "set: a one-column list"),
  ok("update t set (a) = 1", "set: a one-column list and a plain value"),
  ok("update t set (a, b) = (select 1, 2)", "set: a subquery"),
  ok("update t set (a, b) = ((1, 2))", "set: a parenthesised row value"),
  ok("update t set (a, b, c) = (select * from t)", "set: a star subquery"),
  ok("update t set (a, b) = (1, 2), c = 3", "set: a row value then an item"),
  ok("update t set c = 3, (a, b) = (1, 2)", "set: an item then a row value"),
  ok("update t set (a, a) = (1, 2)", "set: a column twice"),
  no("update t set () = ()", "set: an empty list"),
  no("update t set (a collate nocase) = (1)", "set: the list is an idlist"),
  chk("columns assigned", "update t set (a, b) = (1)", "set: one value for two columns", ASSIGNED_CHECK),
  chk("columns assigned", "update t set (a) = (1, 2)", "set: two values for one column", ASSIGNED_CHECK),
  chk("columns assigned", "update t set (a, b) = (1, 2, 3)", "set: three for two", ASSIGNED_CHECK),
  chk("columns assigned", "update t set (a, b) = a", "set: a plain expression counts one", ASSIGNED_CHECK),
  chk("columns assigned", "update t set (a, b) = -(1, 2)", "set: a negated row value counts one", ASSIGNED_CHECK),
  chk("columns assigned", "update t set (a, b) = (1, 2) + 1", "set: a row value in a sum counts one", ASSIGNED_CHECK),
  chk("columns assigned", "update t set (a, b) = (1), c = 1", "set: the check at the comma", ASSIGNED_CHECK),
  chk("columns assigned", "update t set (a, b) = (1), c = 1_", "set: the check before a later separator", {
    ...ASSIGNED_CHECK,
  }),
  chk("columns assigned", "update t set (a, b) = (1) where 1_", "set: the check at WHERE wins", ASSIGNED_CHECK),
  chk("columns assigned", "update t set (a, b) = (1) where from", "set: the check at WHERE before the error", {
    ...ASSIGNED_CHECK,
  }),
  chk("columns assigned", "update t set (a, b) = (1) from u", "set: the check at FROM", ASSIGNED_CHECK),
  chk("columns assigned", "update t set (a, b) = (1) returning *", "set: the check at RETURNING", ASSIGNED_CHECK),
  chk("columns assigned", "update t set (a, b) = (1);", "set: the check at ;", ASSIGNED_CHECK),
  chk("columns assigned", "update nosuch set (a, b) = (1)", "set: the check before the table lookup", {
    ...ASSIGNED_CHECK,
  }),
  no("update t set (a, b) = (1) junk", "set: a bad follower wins over the check"),
  no("update t set (a, b) = (1) on", "set: ON can't follow an UPDATE's SET"),
  ok("update t set (a, b) = (select 1)", "set: a subquery counted at code generation", ASSIGNED_LATE),
  ok("update t set (a, b) = (select * from u)", "set: a star subquery counted late", ASSIGNED_LATE),
  ok("update t set (a, b) = (select 1 union select 2)", "set: a compound counted late", ASSIGNED_LATE),
  no("update t set (a, b) = (select 1), c = from", "set: a subquery's count never beats a syntax error"),
  chk(
    "columns assigned",
    "insert into u values (1, 2, 3) on conflict (id) do update set (a, b) = (1)",
    "set: in DO UPDATE",
    ASSIGNED_CHECK,
  ),
  chk(
    "columns assigned",
    "insert into u values (1, 2, 3) on conflict (id) do update set (a, b) = (1) on conflict do nothing",
    "set: in DO UPDATE, at the next ON",
    ASSIGNED_CHECK,
  ),
  chk(
    "columns assigned",
    "insert into u values (1, 2, 3) on conflict (id) do update set (a, b) = (1) where 1",
    "set: in DO UPDATE, at WHERE",
    ASSIGNED_CHECK,
  ),

  // --- UPDATE … FROM ---
  ok("update t set a = u.a from u where u.id = t.a", "update from: a table"),
  ok("update t set a = 1 from u join v on 1", "update from: a join"),
  ok("update t set a = 1 from (select 1) as s", "update from: a subquery"),
  ok("update t set a = 1 from u, v returning a", "update from: a comma join then RETURNING"),
  ok("update t set a = 1 from json_each('[1]')", "update from: a table function"),
  no("update t set a = 1 from", "update from: nothing"),
  no("update t set a = 1 from u on 1", "parse-check: join required; update from: ON on the first item"),
  no("update t from u set a = 1", "update from: before SET"),

  // --- DELETE ---
  ok("delete from t", "delete: a table"),
  ok("DELETE FROM t WHERE a", "delete: WHERE"),
  ok("delete from main.t", "delete: a schema"),
  ok("delete from t as x where x.a", "delete: an AS alias"),
  no("delete from t x where x.a", "delete: a bare alias"),
  ok("delete from t indexed by ti where a", "delete: INDEXED BY"),
  ok("delete from t not indexed", "delete: NOT INDEXED"),
  no("delete t", "delete: FROM is required"),
  no("delete from", "delete: no table"),
  no("delete from t limit 1", "delete: no LIMIT (optional build)"),
  no("delete from t order by a", "delete: no ORDER BY"),
  no("delete or ignore from t", "delete: no OR"),
  no("delete from t using u", "delete: no USING"),
  no("delete from t, u", "delete: one table"),
  ok("delete from nosuch", "delete: an unknown table (resolution)"),
  ok("delete from v", "delete: a view (resolution)"),
  ok("delete from t where a in (select 1) returning a", "delete: a subquery and RETURNING"),

  // --- CREATE TRIGGER: the header ---
  ok(trig("select 1;"), "trigger: AFTER INSERT"),
  ok("create trigger z before insert on t begin select 1; end", "trigger: BEFORE"),
  ok("create trigger z instead of insert on v begin select 1; end", "trigger: INSTEAD OF on a view"),
  ok("create trigger z insert on t begin select 1; end", "trigger: no timing"),
  ok("create trigger z after delete on t begin select 1; end", "trigger: DELETE"),
  ok("create trigger z after update on t begin select 1; end", "trigger: UPDATE"),
  ok("create trigger z after update of a, b on t begin select 1; end", "trigger: UPDATE OF"),
  ok('create trigger z update of "a", [b], `c` on t begin select 1; end', "trigger: UPDATE OF quoted"),
  no("create trigger z after update of on t begin select 1; end", "trigger: OF with no column"),
  no("create trigger z after update of (a) on t begin select 1; end", "trigger: OF takes no parentheses"),
  no("create trigger z after update of t.a on t begin select 1; end", "trigger: OF takes plain names"),
  no("create trigger z after insert of a on t begin select 1; end", "trigger: OF only after UPDATE"),
  no("create trigger z after delete of a on t begin select 1; end", "trigger: no OF after DELETE"),
  no("create trigger z after insert or update on t begin select 1; end", "trigger: one event"),
  no("create trigger z after on t begin select 1; end", "trigger: no event"),
  no("create trigger z instead insert on v begin select 1; end", "trigger: INSTEAD needs OF"),
  ok("create trigger z after insert on t for each row begin select 1; end", "trigger: FOR EACH ROW"),
  no("create trigger z after insert on t for each statement begin select 1; end", "trigger: no FOR EACH STATEMENT"),
  no("create trigger z after insert on t for row begin select 1; end", "trigger: FOR needs EACH"),
  ok("create trigger z after insert on t when new.a > 1 begin select 1; end", "trigger: WHEN"),
  ok("create trigger z after insert on t for each row when new.a begin select 1; end", "trigger: FOR EACH ROW WHEN"),
  no("create trigger z after insert on t when new.a for each row begin select 1; end", "trigger: WHEN before FOR"),
  no("create trigger z after insert on t when begin select 1; end", "trigger: WHEN with nothing"),
  ok("create temp trigger z after insert on t begin select 1; end", "trigger: TEMP"),
  ok("create temporary trigger z after insert on t begin select 1; end", "trigger: TEMPORARY"),
  ok("create trigger if not exists z after insert on t begin select 1; end", "trigger: IF NOT EXISTS"),
  no("create trigger if exists z after insert on t begin select 1; end", "trigger: IF EXISTS"),
  ok("create trigger main.z after insert on t begin select 1; end", "trigger: a schema"),
  ok("create trigger z after insert on main.t begin select 1; end", "trigger: the table's schema"),
  ok("create temp trigger z after insert on aux.at begin select 1; end", "trigger: TEMP on another schema"),
  no("create trigger z after insert on t", "trigger: no body"),
  no("create trigger z after insert on t begin", "trigger: the end after BEGIN"),
  no("create trigger z after insert on t begin end", "trigger: an empty body"),
  no("create trigger z after insert on t begin select 1 end", "trigger: a step needs its ;"),
  no("create trigger z after insert on t begin select 1;", "trigger: no END"),
  no("create trigger z after insert on t begin select 1;; end", "trigger: an empty step"),
  no("create trigger z after insert on t begin ; select 1; end", "trigger: a leading ;"),
  no("create trigger z after insert on t begin select 1; end extra", "trigger: a word after END"),
  ok("create trigger z after insert on t begin select 1; end;", "trigger: a trailing ;"),
  no("create trigger z after insert on t begin select 1; end end", "trigger: END twice"),
  no("create trigger z", "trigger: the end after the name"),
  no("create trigger", "trigger: no name"),
  ok('create trigger "z" after insert on "t" begin select 1; end', "trigger: double-quoted names"),
  ok("create trigger [z] after insert on [t] begin select 1; end", "trigger: bracketed names"),
  ok("create trigger `z` after insert on `t` begin select 1; end", "trigger: backticked names"),
  ok("create trigger 'z' after insert on 't' begin select 1; end", "trigger: strings as names"),
  ok("CREATE TRIGGER Z AFTER INSERT ON T BEGIN SELECT 1; END", "trigger: upper case"),
  ok("create trigger z after insert on t begin select 1; end -- c", "trigger: a comment after END"),
  ok("create trigger z after insert on t begin select 1; /* c */ end", "trigger: a comment before END"),

  // --- CREATE TRIGGER: name checks partway (stopped) ---
  stp("accepted", "create trigger tr after insert on t begin select 1; end", "trigger: the fixture trigger's name"),
  stp("rejected", "create trigger tr after insert on t begin select from; end", "trigger: a collision hides an error"),
  no("create trigger z after insert on t begin select from; end", "trigger: the companion, refused at from"),
  stp("accepted", "create trigger z after insert on nosuch begin select 1; end", "trigger: an unknown table"),
  stp("accepted", "create trigger z after insert on v begin select 1; end", "trigger: AFTER on a view"),
  stp("accepted", "create trigger z before delete on v begin select 1; end", "trigger: BEFORE on a view"),
  stp("accepted", "create trigger z instead of insert on t begin select 1; end", "trigger: INSTEAD OF on a table"),
  stp("accepted", "create trigger aux.z after insert on t begin select 1; end", "trigger: aux has no t"),
  stp(
    "accepted",
    "create trigger z after insert on aux.at begin select 1; end",
    "trigger: a main trigger on aux's table",
    { classes: { "3.55": "stopped", "3.39": "stopped" } },
  ),
  ok("create trigger aux.z after insert on at begin select 1; end", "trigger: aux's trigger on aux's table"),
  stp("accepted", "create trigger z after insert on ft begin select 1; end", "trigger: on a virtual table", {
    classes: { "3.39": "stopped" },
  }),
  stp("accepted", "create trigger sqlite_z after insert on t begin select 1; end", "trigger: a reserved name"),
  stp("accepted", "create trigger z after insert on sqlite_schema begin select 1; end", "trigger: a system table"),
  ok("create trigger z after insert on t begin select * from nosuch; end", "trigger: a body isn't resolved"),
  ok("create trigger z after insert on t begin select nosuch(1); end", "trigger: an unknown function in a body"),
  ok("create trigger z after insert on t when nosuch begin select 1; end", "trigger: WHEN isn't resolved"),

  // --- CREATE TRIGGER: body steps ---
  ok(trig("select 1; select 2;"), "body: two steps"),
  ok(trig("values (1);"), "body: VALUES"),
  ok(trig("with c as (select 1 limit 1) select * from c;"), "body: WITH before SELECT"),
  ok(trig("select 1 union select 2 order by 1;"), "body: a compound"),
  ok(trig("insert into log values (new.a);"), "body: INSERT"),
  ok(trig("insert into log(x) select new.a;"), "body: INSERT SELECT with columns"),
  ok(trig("replace into log values (1);"), "body: REPLACE"),
  ok(trig("insert or ignore into log values (1);"), "body: INSERT OR IGNORE"),
  ok(trig("update log set x = new.a where x = old.a;"), "body: UPDATE with NEW and OLD"),
  ok(trig("update or replace log set x = 1;"), "body: UPDATE OR REPLACE"),
  ok(trig("update log set (x) = (1);"), "body: a row-value SET"),
  ok(trig("update log set x = t.a from t;"), "body: UPDATE … FROM"),
  ok(trig("delete from log where x = new.a;"), "body: DELETE"),
  ok(trig("insert into log values (1) on conflict do nothing;"), "body: an upsert"),
  ok(trig("insert into log select 1 on conflict do nothing;"), "body: an upsert after SELECT"),
  ok(trig("insert into log select 1 from t where 1 on conflict do nothing;"), "body: an upsert after WHERE"),
  no(trig("insert into log select 1 from t on conflict do nothing;"), "body: the join's ON takes it"),
  ok(
    trig("insert into log values (1) on conflict (x) do nothing on conflict (x nulls last) do nothing;"),
    "body: NULLS in a later target",
  ),
  ok(trig("select raise(ignore);"), "body: RAISE(IGNORE)"),
  ok(trig("select raise(abort, 'x');"), "body: RAISE(ABORT)"),
  ok(trig("select raise(rollback, 'x'), raise(fail, 'y');"), "body: RAISE(ROLLBACK) and FAIL"),
  ok(trig("insert into log values (raise(ignore));"), "body: RAISE in a value"),
  ok(trig("select case when 1 then 2 end;"), "body: END inside CASE"),
  ok(trig("select case when 1 then 2 end, case 1 when 1 then 2 else 3 end;"), "body: two CASEs"),
  ok(trig("select 1 as end;"), "body: END as an alias"),
  ok(trig("select [end];"), "body: END bracketed"),
  ok(trig("insert into log(end) values (1);"), "body: END in a column list"),
  ok(trig("delete from log where end;"), "body: END in WHERE"),
  ok(trig("select end from t;"), "body: END as a column"),
  ok(trig("select t.end from t;"), "body: END after a dot"),
  ok(trig("update log set (x) = (select 1);"), "body: a subquery SET"),
  ok(trig("update log set (x, x) = (select 1);"), "body: a subquery SET's count isn't checked", ASSIGNED_LATE),
  chk("columns assigned", trig("update log set (x, x) = (1);"), "body: a row-value SET is checked", ASSIGNED_CHECK),
  ok(trig("insert into log as l values (1);"), "body: an INSERT alias", ONLY_355),
  ok(trig("update log as l set x = 1;"), "body: an UPDATE alias", ONLY_355),
  ok(trig("delete from log as l;"), "body: a DELETE alias", ONLY_355),
  ok(trig("insert into ft values ('x');"), "body: a step on the FTS table"),
  no(trig("insert into log default values;"), "body: no DEFAULT VALUES"),
  no(trig("with c as (select 1) insert into log select * from c;"), "body: no WITH before INSERT"),
  no(trig("with c as (select 1) update log set x = 1;"), "body: no WITH before UPDATE"),
  no(trig("with c as (select 1) delete from log;"), "body: no WITH before DELETE"),
  ok(trig("insert into log with c as (select 1 limit 1) select * from c;"), "body: WITH in INSERT's query"),
  no(trig("update log set x = 1 returning x;"), "body: no RETURNING on UPDATE"),
  no(trig("delete from log returning x;"), "body: no RETURNING on DELETE"),
  no(trig("pragma x;"), "body: no PRAGMA"),
  no(trig("create table q(a);"), "body: no CREATE"),
  no(trig("explain select 1;"), "body: no EXPLAIN"),
  no(trig("begin;"), "body: no BEGIN"),
  no(trig("drop table log;"), "body: no DROP"),

  // --- CREATE TRIGGER: the body checks ---
  chk("trigger qualified name", trig("insert into main.log values (new.a);"), "body: a qualified INSERT target"),
  chk("trigger qualified name", trig("update main.log set x = 1;"), "body: a qualified UPDATE target"),
  chk("trigger qualified name", trig("delete from main.log;"), "body: a qualified DELETE target"),
  chk("trigger qualified name", trig("delete from main.log where 1;"), "body: qualified, with WHERE"),
  chk(
    "trigger qualified name",
    trig("insert into main.log values (1); select from;"),
    "body: raised at the step's ;, before a later error",
  ),
  chk(
    "trigger qualified name",
    "create trigger z after insert on t begin delete from main.log",
    "body: at the end of input too",
  ),
  chk(
    "trigger qualified name",
    trig("insert into main.log as l values (1);"),
    "body: qualified with an alias (3.39: the alias)",
  ),
  no(
    trig("insert into main.log values (1) junk;"),
    "parse-check: trigger qualified name; body: a bad token first (3.39: the check)",
  ),
  no(
    trig("delete from main.log where 1 junk;"),
    "parse-check: trigger qualified name; body: a bad token in WHERE first (3.39: the check)",
  ),
  no(trig("delete from main.log end"), "body: qualified, END without ;"),
  no(
    trig("delete from main.log where 1_;"),
    "parse-check: trigger qualified name; body: a separator wins on 3.55 (3.39: the check)",
  ),
  chk("trigger indexed by", trig("update log indexed by ti set x = 1;"), "body: INDEXED BY on UPDATE"),
  chk("trigger indexed by", trig("delete from log indexed by ti;"), "body: INDEXED BY on DELETE"),
  chk("trigger indexed by", trig("delete from log indexed by ti where 1;"), "body: INDEXED BY at WHERE"),
  chk("trigger indexed by", trig("update log indexed by ti set from;"), "body: INDEXED BY at SET, before an error"),
  chk("trigger indexed by", trig("update log indexed by ti set x = 1_;"), "body: INDEXED BY before a separator"),
  chk(
    "trigger indexed by",
    "create trigger z after insert on t begin delete from log indexed by ti",
    "body: INDEXED BY at the end of input",
  ),
  no(trig("update log indexed by ti;"), "body: INDEXED BY, then ; for SET"),
  no(trig("update log indexed by ti junk;"), "body: INDEXED BY, then a bad token"),
  no(trig("delete from log indexed by ti junk;"), "body: DELETE INDEXED BY, then a bad token"),
  no(trig("delete from log indexed by ti end"), "body: DELETE INDEXED BY, then END"),
  chk("trigger not indexed", trig("update log not indexed set x = 1;"), "body: NOT INDEXED on UPDATE"),
  chk("trigger not indexed", trig("delete from log not indexed;"), "body: NOT INDEXED on DELETE"),
  no(trig("delete from log not indexed junk;"), "body: NOT INDEXED, then a bad token"),
  chk("trigger returning", trig("insert into log values (1) returning x;"), "body: RETURNING on INSERT"),
  chk("trigger returning", trig("insert into log values (1) returning *;"), "body: RETURNING *"),
  chk("trigger returning", trig("insert into log values (1) returning x junk;"), "body: junk is an alias"),
  chk("trigger returning", trig("insert into log values (1) returning x; select from;"), "body: before a later error"),
  chk(
    "trigger returning",
    "create trigger z after insert on t begin insert into log values (1) returning x",
    "body: RETURNING at the end of input",
  ),
  chk(
    "trigger returning",
    "create trigger z after insert on t begin insert into log values (1) returning x, 1_",
    "body: RETURNING over a separator (3.39: the separator)",
  ),
  chk("trigger returning", trig("insert into log values (1) returning ?;"), "body: RETURNING over variables"),
  no(trig("insert into log values (1) returning x junk junk;"), "body: RETURNING, then a bad token"),
  no(trig("insert into log values (1) returning;"), "body: RETURNING nothing"),
  no(trig("insert into log select 1_ returning x;"), "body: a separator before RETURNING"),
  chk(
    "nulls",
    trig("insert into log values (1) on conflict (x nulls first) do nothing;"),
    "body: NULLS FIRST in the target",
  ),
  chk(
    "nulls",
    trig("insert into log values (1) on conflict (x nulls first, x nulls last) do nothing;"),
    "body: the first NULLS is named",
  ),
  chk(
    "nulls",
    trig("insert into log values (1) on conflict (x nulls last) do nothing; select from;"),
    "body: NULLS at the step's ;",
  ),
  no(trig("insert into log values (1) on conflict (x nulls first) do nothing junk;"), "body: NULLS, then a bad token"),
  no(
    trig("insert into log values (1) on conflict (x nulls first) where 1_ do nothing;"),
    "body: a separator yields no ground to NULLS",
  ),
  chk(
    "temp trigger qualified",
    "create temp trigger main.z after insert on t begin select 1; end",
    "trigger: TEMP with a schema",
  ),
  chk(
    "temp trigger qualified",
    "create temp trigger temp.z after insert on t begin select 1; end",
    "trigger: TEMP with temp",
  ),
  chk(
    "temp trigger qualified",
    "create temporary trigger if not exists main.z after insert on t begin select 1; end",
    "trigger: TEMPORARY IF NOT EXISTS with a schema",
  ),
  chk(
    "temp trigger qualified",
    "create temp trigger main.z after insert on t begin select from; end",
    "trigger: raised at BEGIN, before a body error",
  ),
  chk("temp trigger qualified", "create temp trigger main.z after insert on t begin", "trigger: at BEGIN and the end"),
  chk(
    "temp trigger qualified",
    "create temp trigger main.z after insert on t when 1_ begin select 1; end",
    "trigger: over a separator in WHEN (3.39: the separator)",
  ),
  chk(
    "temp trigger qualified",
    "create temp trigger main.z after insert on nosuch begin select 1; end",
    "trigger: before the table lookup",
  ),
  chk(
    "temp trigger qualified",
    "create temp trigger main.z after insert on t begin select ?; end",
    "trigger: over variables",
  ),
  no("create temp trigger main.z after insert on t junk", "trigger: TEMP qualified, a bad token for BEGIN"),
  no("create temp trigger main.z junk", "trigger: TEMP qualified, a bad token early"),

  // --- CREATE TRIGGER: variables (mirrored, L4's precedent) ---
  chk("trigger variables", trig("select ?;"), "variables: ?"),
  chk("trigger variables", trig("select ?1;"), "variables: ?1"),
  chk("trigger variables", trig("select :a;"), "variables: :a"),
  chk("trigger variables", trig("select @a, $b;"), "variables: @ and $"),
  chk("trigger variables", "create trigger z after insert on t when ? begin select 1; end", "variables: in WHEN"),
  chk("trigger variables", trig("select ? from nosuch;"), "variables: before resolution"),
  chk("trigger variables", trig("select ?; select ?;"), "variables: two steps"),
  chk("trigger variables", `${trig("select ?;")};`, "variables: then ;"),
  chk("trigger variables", trig("insert into log values (?);"), "variables: in INSERT"),
  chk(
    "trigger qualified name",
    trig("select ?; insert into main.log values (1);"),
    "variables: the qualified name, raised at its step, wins",
  ),
  chk("variable number", trig("select ?0;"), "variables: ?0 keeps its own check", VARIABLE),
  chk("variable number", trig("select ?00;"), "variables: ?00 keeps its own check", VARIABLE),
  chk("variable number", trig("select ?; select ?0;"), "variables: ?0 later still wins", VARIABLE),
  chk(
    "variable number",
    "create trigger z after insert on t when ?0 begin select 1; end",
    "variables: ?0 in WHEN",
    VARIABLE,
  ),
  no(`${trig("select ?;")} junk`, "variables: a bad token after END"),
  no("create trigger z after insert on t begin select ?;", "variables: no END"),
  no("create trigger z after insert on t begin select 1_", "body: a separator at the end of input"),
  no("create trigger z after insert on t begin select ? end", "variables: no ; before END"),
  stp("rejected", "create trigger z after insert on nosuch begin select ?; end", "variables: an unknown table first"),
  chk(
    "trigger variables",
    "create trigger aux.z after insert on at begin select ?; select * from main.t; end",
    "variables: before the body's other-database object",
  ),
  ok(
    "create trigger aux.z after insert on at begin select * from main.t; end",
    "variables: the companion, the other-database object (end of statement)",
    { classes: { "3.55": "invalid", "3.39": "invalid" } },
  ),

  // --- DROP TRIGGER ---
  ok("drop trigger tr", "drop trigger: the fixture trigger"),
  ok("drop trigger if exists z", "drop trigger: IF EXISTS"),
  ok("drop trigger main.tr", "drop trigger: a schema"),
  ok("drop trigger if exists main.z", "drop trigger: IF EXISTS and a schema"),
  ok("drop trigger z", "drop trigger: an unknown trigger (resolution)"),
  no("drop trigger", "drop trigger: no name"),
  no("drop trigger if z", "drop trigger: IF without EXISTS"),
  no("drop trigger tr, z", "drop trigger: one name"),
  no("drop trigger main.aux.tr", "drop trigger: three parts"),
  ok('drop trigger "tr"', "drop trigger: a quoted name"),
];

// --- Name probes: every DML and trigger name slot × unusual spellings ---

/** The slots: each a statement with `W` where the name goes, and the recorded position it follows. */
const SLOTS: [string, string, keyof typeof REFUSED][] = [
  ["insert target", "insert into W values (1)", "column"],
  ["insert schema", "insert into W.t values (1)", "column"],
  ["insert alias", "insert into t as W values (1, 2, 3)", "column"],
  ["insert column", "insert into t(a, W) values (1, 2)", "column"],
  ["replace target", "replace into W values (1)", "column"],
  ["update target", "update W set a = 1", "column"],
  ["update alias", "update t as W set a = 1", "column"],
  ["indexed by", "delete from t indexed by W", "column"],
  ["set column", "update t set a = 1, W = 2", "column"],
  ["set list", "update t set (a, W) = (1, 2)", "column"],
  ["upsert set", "insert into u values (1, 2, 3) on conflict do update set W = 1", "column"],
  ["delete target", "delete from W", "column"],
  ["delete alias", "delete from t as W", "column"],
  ["returning alias", "delete from t returning a W", "alias"],
  ["returning AS alias", "delete from t returning a as W", "column"],
  ["trigger", "create trigger W after insert on t begin select 1; end", "head"],
  ["trigger if not exists", "create trigger if not exists W after insert on t begin select 1; end", "column"],
  ["trigger schema", "create trigger W.z after insert on t begin select 1; end", "head"],
  ["trigger table", "create trigger z after insert on W begin select 1; end", "column"],
  ["update of", "create trigger z after update of a, W on t begin select 1; end", "column"],
  ["body insert", "create trigger z after insert on t begin insert into W values (1); end", "column"],
  ["body column", "create trigger z after insert on t begin update log set W = 1; end", "column"],
  ["drop trigger", "drop trigger W", "head"],
];

const SPELLINGS = [
  "abort",
  "key",
  "replace",
  "temp",
  "order",
  "returning",
  "left",
  "over",
  "window",
  "end",
  "if",
  "instead",
  "row",
  "Order",
  '"a""b"',
  "`a``b`",
  "[a\"b'c]",
  "'a''b'",
  '"1x"',
  "_1",
  "x_1",
];

/** The slots whose name SQLite looks up partway through the statement (the trigger header). */
const LOOKED_UP = new Set(["trigger schema", "trigger table"]);

/** The answer each probe gets on both engines, by the slot's grammar: accepted unless the word is refused there. */
const NAME_ROWS: StmtRow[] = SLOTS.flatMap(([slot, template, position]) =>
  SPELLINGS.map((spelling): StmtRow => {
    const stmt = template.replaceAll("W", spelling);
    const bare = /^[A-Za-z_]\w*$/.test(spelling);
    const refused = bare && REFUSED[position]["3.55"].includes(spelling.toUpperCase());
    const note = `dml name probe: ${slot}, ${spelling}`;
    // The trigger's table and schema are looked up partway through: an unknown one stops the engine.
    if (!refused && LOOKED_UP.has(slot)) return { stmt, expect: "accepted", note: `stopped: ${note}` };
    return { stmt, expect: refused ? "rejected" : "accepted", note };
  }),
);

export const DML_ROWS: readonly StmtRow[] = [...HAND_ROWS, ...NAME_ROWS];

/** Why a DML row's effect can't be compared, or null: a volatile call gives each run its own answer. */
export const effectUnrunnable = (sql: string): string | null =>
  /\b(random|randomblob|changes|total_changes|last_insert_rowid|datetime|date|time|julianday|unixepoch)\s*\(|current_(time|date|timestamp)/i.test(
    sql,
  )
    ? "a volatile call"
    : null;
