// Types for sqlite-dump.mjs, for the strict TypeScript test in packages/sql/test/sqlite.

export interface DumpDb {
  /** A query's rows, each an array of column values (text, numbers or null). */
  rows(sql: string): unknown[][];
  /** Whether `name` is an SQLite keyword (`sqlite3_keyword_check`). */
  isKeyword(name: string): boolean;
}

export function dump(db: DumpDb): string;
