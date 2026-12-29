import { type MysqlParser, parserFor } from "./dialect";

// The `@parser-kit/sql/mysql/parser` entry point: the MySQL dialect without its
// printer, for bundles that only parse. Its `mysql` object has every method of
// the full one (`@parser-kit/sql/mysql`) but `stringify`, `stringifyScript` and
// `format`, and the same AST types; its `withMode` returns parse-only objects.
// The full objects are built from these, so the two share their parsing
// methods. Nothing is built until a method is first called.

export type { Diagnosis } from "../dialect";
export type * from "./ast";
export type { MysqlParser } from "./dialect";
export type { MysqlTokenType } from "./lexer";
export type { MysqlSqlMode } from "./modes";

/** MySQL 8.4 (and what 8.0 accepts) in the default sql_mode, parse-only. `mysql.withMode(…)` gives the others. */
export const mysql: MysqlParser = /* @__PURE__ */ parserFor([]);
