// The root entry, `@parser-kit/sql`: PostgreSQL's dialect object, as it was
// before there were other dialects, kept for compatibility. Every other
// dialect is on its own subpaths only (`@parser-kit/sql/mysql`), so this entry
// never grows with them; scripts/verify-packages.sh checks its exports and
// size. PostgreSQL's types are namespaced (`Postgres.Stmt`) or prefixed
// (`PostgresDialect`) here; its subpath (`@parser-kit/sql/postgres`) exports
// them unqualified.
export type { Diagnosis } from "./dialect";
export type * as Postgres from "./postgres/ast";
export {
  NotPrintableError,
  type PostgresDialect,
  type PostgresParser,
  type PostgresTokenType,
  postgres,
} from "./postgres/index";
