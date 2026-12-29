// The slice of sql.js 1.8.0 (SQLite 3.39.3) the SQLite oracle uses: the floor
// engine. A local declaration instead of @types/sql.js, whose versions jump
// from 1.4.11 to 1.16 and which pulls in @types/emscripten unpinned.

declare module "sql.js" {
  export interface QueryExecResult {
    columns: string[];
    values: unknown[][];
  }
  export interface Statement {
    getColumnNames(): string[];
    free(): boolean;
  }
  export interface StatementIterator extends Iterator<Statement>, Iterable<Statement> {
    /** The text not yet prepared: after an error, from the start of the statement that failed. */
    getRemainingSQL(): string;
  }
  export class Database {
    constructor();
    exec(sql: string): QueryExecResult[];
    run(sql: string): Database;
    prepare(sql: string): Statement;
    iterateStatements(sql: string): StatementIterator;
    close(): void;
  }
  export interface SqlJsStatic {
    Database: typeof Database;
  }
  export default function initSqlJs(config?: Record<string, unknown>): Promise<SqlJsStatic>;
}
