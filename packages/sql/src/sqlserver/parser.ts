import { parserFor, type SqlServerParser } from "./dialect";

// The `@parser-kit/sql/sqlserver/parser` entry point: the SQL Server dialect
// without its printer, for bundles that only parse. Its `sqlserver` object has
// every method of the full one (`@parser-kit/sql/sqlserver`) but `stringify`,
// `stringifyScript` and `format`, and the same AST types; its `withMode`
// returns parse-only objects. The full objects are built from these, so the two
// share their parsing methods. Nothing is built until a method is first called.

export type { Diagnosis } from "../dialect";
export type * from "./ast";
export type { SqlServerParser } from "./dialect";
export type { SqlserverTokenType as SqlServerTokenType } from "./lexer";
export type { SqlserverMode as SqlServerMode } from "./modes";

/** SQL Server 2022 (and what 2019 accepts) with QUOTED_IDENTIFIER ON, parse-only. `sqlserver.withMode(…)` gives OFF. */
export const sqlserver: SqlServerParser = /* @__PURE__ */ parserFor([]);
