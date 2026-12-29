// Statement sources the SQLite query printer's round trips (P1–P4), the parity
// goldens and the family golden share: the accepted `stmt` rows of query-rows.ts
// (but `unprinted` ones), plus the cases below that pin the printer's own
// choices (layout, spellings kept, quotes, the window words). MALFORMED_QUERIES
// feeds the diagnostics golden: the query rows the parser refuses.

import { QUERY_ROWS } from "./query-rows";

/** Cases for the printer's choices, beyond the oracle rows; every query node kind is among them. */
export const PRINTER_CASES: readonly string[] = [
  // Layout: one line when it fits, a clause per line when not.
  "select 1",
  "select distinct a, b as bee, c 'see' from t where a > 0 group by a, b having count(*) > 1 order by a desc nulls last limit 10 offset 5",
  "select all t.*, u.* from t, u where t.a = u.a",
  // Every join kind, ON, USING, INDEXED BY, NOT INDEXED, parentheses, functions, subqueries.
  "select * from t as x indexed by ti left outer join u not indexed on x.a = u.a natural join v cross join main.t y",
  "select * from (t join u using (a, b)) as j, json_each('[1, 2]') je, (select 1 as one) s right join (values (1)) on 1 full outer join t inner join u on 1",
  // Windows: the clause, OVER by name and by spec, every frame form.
  "select a, sum(b) over w, count(*) over (w order by c rows between unbounded preceding and current row exclude ties) from t window w as (partition by a), w2 as (order by b range between 1 preceding and 1 following exclude no others)",
  "select row_number() over (groups between current row and unbounded following exclude group), rank() over (rows 2 preceding exclude current row) from t",
  // Compounds, VALUES, WITH.
  "select a from t union all select b from u intersect select 1 except values (2), (3) union select 4 order by 1 limit 2, 3",
  "with recursive c(n) as materialized (select 1 union all select n + 1 from c limit 10), d as not materialized (values (1, 2)) select * from c, d",
  "values (1, 'a'), (2, 'b')",
  // Views and CREATE TABLE … AS.
  "create temp view if not exists main.z (a, b) as select a, b from t where a is not null",
  "create view z as values (1)",
  "create temporary table if not exists z as select a, b from t",
  "create table z as with c as (select 1 limit 1) select * from c",
  "drop view if exists main.z",
  "drop view v",
  // Names: quotes kept; window words where they are names.
  'select "order" as [from], \'x\' `y`, over, window, filter from t as "left" where over',
  "select abs(1) over, a window from t window",
];

// A row whose printed form isn't held (its `unprinted` says why) is left out.
const ROW_STATEMENTS = QUERY_ROWS.filter((row) => row.expect === "accepted" && row.unprinted === undefined).map(
  (row) => row.stmt,
);

/** Every statement source the query printer is held to. */
export const QUERY_STATEMENTS: readonly string[] = [...new Set([...ROW_STATEMENTS, ...PRINTER_CASES])];

/** Query rows the parser refuses, for the diagnostics golden. */
export const MALFORMED_QUERIES: readonly string[] = QUERY_ROWS.filter((row) => row.expect === "rejected").map(
  (row) => row.stmt,
);
