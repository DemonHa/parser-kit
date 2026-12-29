// Statement sources the SQLite DML and trigger printer's round trips (P1–P4),
// the parity goldens and the family golden share: the accepted `stmt` rows of
// dml-rows.ts (but `unprinted` ones), plus the cases below that pin the
// printer's own choices (layout, spellings kept, quotes). MALFORMED_DML feeds
// the diagnostics golden: the DML and trigger rows the parser refuses. DROP
// TRIGGER is here too (dml-print.test.ts holds it, as query-print.test.ts
// holds DROP VIEW), though tables.ts reads it.

import { DML_ROWS } from "./dml-rows";

/** Cases for the printer's choices, beyond the oracle rows; every DML and trigger node kind is among them. */
export const PRINTER_CASES: readonly string[] = [
  // Layout: one line when it fits, a clause per line when not.
  "insert into t values (1, 2, 3)",
  "insert or ignore into main.t as x (a, b, c) values (1, 2, 3), (4, 5, 6) on conflict (a collate nocase, b desc) where a > 1 do update set (a, b) = (excluded.a, excluded.b), c == 3 where c is not null on conflict do nothing returning *, a as first, b second",
  "replace into log select x from log where x > 1",
  "insert into u default values returning id",
  "with c as (select 1 limit 1) insert into log select * from c",
  "update or replace t as x indexed by ti set a = 1, (b, c) = (select 1, 2) from u join v on u.a = v.a where x.a = u.id returning x.a, *",
  "update t not indexed set (a) = (1)",
  "with recursive c(x) as (select 1 limit 1) delete from t as d not indexed where a in (select x from c) returning a",
  "delete from main.t indexed by ti",
  // Triggers: the header in each form, then BEGIN, each step on its own line, END.
  "create temp trigger if not exists z before update of a, b on t for each row when new.a > old.a and new.b is not null begin insert into log values (new.a) on conflict do nothing; update or ignore log set x = new.b where x = old.b; delete from log where x is null; select raise(ignore) where 0; end",
  "create temporary trigger z instead of delete on v begin values (1); end",
  "create trigger main.z after insert on main.t begin with c as (select 1 limit 1) select * from c; end",
  "create trigger z delete on t begin insert into log select old.a union all select old.b; end",
  "drop trigger if exists main.z",
  "drop trigger tr",
  // Names: quotes kept.
  "insert into \"t\" as [x] (`a`, 'b') values (1, 2)",
  'create trigger "z" after update of "a", [b] on [t] begin update "log" set [x] = 1; end',
];

// A row whose printed form isn't held (its `unprinted` says why) is left out.
const ROW_STATEMENTS = DML_ROWS.filter((row) => row.expect === "accepted" && row.unprinted === undefined).map(
  (row) => row.stmt,
);

/** Every statement source the DML printer is held to. */
export const DML_STATEMENTS: readonly string[] = [...new Set([...ROW_STATEMENTS, ...PRINTER_CASES])];

/** DML and trigger rows the parser refuses, for the diagnostics golden. */
export const MALFORMED_DML: readonly string[] = DML_ROWS.filter((row) => row.expect === "rejected").map(
  (row) => row.stmt,
);
