// Which result-column names the SQLite oracle compares between a query and its
// printed form (plan §3.3 check 1, and check 3 for views and CREATE TABLE … AS).
//
// SQLite names an unaliased result column that isn't a bare column reference
// by its source text: `select (a) + (b) from t` names it `(a) + (b)`, and its
// printed form, `SELECT a + b FROM t`, names it `a + b`. So a name is compared
// only where it can't depend on spelling: an aliased item, a bare column
// reference (`a`, `t.a`, `main.t.a`, quoted or not), and the columns `*` and
// `t.*` expand to, when the query reads only tables (no subquery or CTE, whose
// own unaliased columns would be named by their text too). column-names.test.ts
// pins the rule without an engine. RETURNING (L6) follows it: `comparableReturning`.

import type { Query, SelectItem, TableRef } from "../../src/sqlite/select";

/** Whether a FROM item, or anything inside it, reads a subquery. */
const readsSubquery = (ref: TableRef): boolean =>
  ref.kind === "subquery" || (ref.kind === "parens" && ref.from.items.some((item) => readsSubquery(item.ref)));

/** The SELECT or VALUES that names a query's columns: the leftmost of a compound. */
const namer = (q: Query) => {
  let body = q.body;
  while (body.kind === "setOp") body = body.left;
  return body;
};

/** Whether one select item's column name is stable (a star's, given that the query reads only tables). */
export const stableItem = (item: SelectItem, onlyTables: boolean): boolean => {
  switch (item.kind) {
    case "star":
    case "tableStar":
      return onlyTables;
    case "expr":
      return item.alias !== undefined || item.expr.kind === "name";
  }
};

/** Whether every column of `q` has a stable name, stars included: its names can be compared whole. */
export const allStable = (q: Query): boolean => {
  const body = namer(q);
  if (body.kind === "values") return true;
  const onlyTables = q.with === undefined && !(body.from?.items.some((item) => readsSubquery(item.ref)) ?? false);
  return body.items.every((item) => stableItem(item, onlyTables));
};

/**
 * The result-column names of `q`, as the engine gave them (`names`), with each
 * name that may depend on spelling replaced by null: every one of them when a
 * star stands among unstable items (the star's width isn't known without the
 * schema).
 */
export const comparableNames = (q: Query, names: readonly string[]): (string | null)[] => {
  if (allStable(q)) return [...names];
  const body = namer(q);
  if (body.kind === "values" || body.items.some((item) => item.kind !== "expr") || body.items.length !== names.length) {
    return names.map(() => null);
  }
  return names.map((n, i) => (stableItem(body.items[i]!, false) ? n : null));
};

/**
 * RETURNING's result-column names (L6), by the same rule: a star expands the
 * target table's columns, so it is stable; an unaliased expression that isn't
 * a bare column is named by its text. With a star among unstable items, every
 * name is null (the star's width isn't known without the schema).
 */
export const comparableReturning = (items: readonly SelectItem[], names: readonly string[]): (string | null)[] => {
  if (items.every((item) => stableItem(item, true))) return [...names];
  if (items.some((item) => item.kind !== "expr") || items.length !== names.length) return names.map(() => null);
  return names.map((n, i) => (stableItem(items[i]!, false) ? n : null));
};
