// The SQL Server oracle's connection (oracle.test.ts): one tedious connection
// that sends whole batches (execSqlBatch: the text exactly as written, as
// sqlcmd sends a batch) and collects every error number a batch reports.

import type { Connection } from "tedious";
import config from "../../../../scripts/sqlserver-oracle.json";

/**
 * What a finished request says about its batch: the server's error numbers
 * (none when it was accepted). A request that failed with no server error (a
 * timeout, a dropped connection) throws: read as no errors, it would record
 * the row, and every row after a dropped connection, as accepted.
 */
export const batchOutcome = (requestError: Error | undefined, numbers: number[]): number[] => {
  if (requestError !== undefined && numbers.length === 0) {
    throw new Error(`the request failed without a server error: ${requestError.message}`);
  }
  return numbers;
};

/** A connection that sends whole batches and collects every error a batch reports. */
export interface Session {
  /** The error numbers the batch reported, in order; empty when it was accepted. */
  batch(sql: string): Promise<number[]>;
  /** The first row of a query's result, by column name (a session opened with `byName`, the default). */
  row(sql: string): Promise<Record<string, unknown>>;
  /**
   * Every row of a batch's results, by column position, and the error numbers
   * it reported (a session opened with `byName: false`, so unnamed and
   * repeated columns don't overwrite each other).
   */
  query(sql: string): Promise<{ rows: unknown[][]; errors: number[] }>;
  close(): void;
}

export const open = async (url: string, { byName = true }: { byName?: boolean } = {}): Promise<Session> => {
  const { Connection, Request } = await import("tedious");
  const { hostname, port, username, password, pathname } = new URL(url);
  const connection: Connection = new Connection({
    server: hostname,
    authentication: {
      type: "default",
      options: { userName: decodeURIComponent(username), password: decodeURIComponent(password) },
    },
    options: {
      port: Number(port),
      database: pathname.length > 1 ? decodeURIComponent(pathname.slice(1)) : config.database,
      // Throwaway local servers with self-signed certificates.
      encrypt: true,
      trustServerCertificate: true,
      rowCollectionOnRequestCompletion: false,
      useColumnNames: byName,
      requestTimeout: 30_000,
    },
  });
  await new Promise<void>((done, fail) => connection.connect((error) => (error ? fail(error) : done())));
  let errors: number[] = [];
  connection.on("errorMessage", (message) => errors.push(message.number));
  const run = (sql: string) =>
    new Promise<unknown[]>((done, fail) => {
      errors = [];
      const collected: unknown[] = [];
      // Every row of every result set, as the "row" events give them.
      const request = new Request(sql, (error) => {
        try {
          batchOutcome(error ?? undefined, errors);
          done(collected);
        } catch (failure) {
          fail(failure);
        }
      });
      request.on("row", (columns) => collected.push(columns));
      connection.execSqlBatch(request);
    });
  return {
    async batch(sql) {
      await run(sql);
      return errors;
    },
    async row(sql) {
      const rows = (await run(sql)) as Record<string, { value: unknown }>[];
      if (errors.length > 0) throw new Error(`${sql}: errors ${errors.join(", ")}`);
      return Object.fromEntries(Object.entries(rows[0] ?? {}).map(([name, column]) => [name, column.value]));
    },
    async query(sql) {
      const rows = (await run(sql)) as { value: unknown }[][];
      return { rows: rows.map((columns) => columns.map((column) => column.value)), errors: [...errors] };
    },
    close: () => connection.close(),
  };
};
