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
  /** The first row of a query's result, by column name. */
  row(sql: string): Promise<Record<string, unknown>>;
  close(): void;
}

export const open = async (url: string): Promise<Session> => {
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
      rowCollectionOnRequestCompletion: true,
      useColumnNames: true,
      requestTimeout: 30_000,
    },
  });
  await new Promise<void>((done, fail) => connection.connect((error) => (error ? fail(error) : done())));
  let errors: number[] = [];
  connection.on("errorMessage", (message) => errors.push(message.number));
  const run = (sql: string) =>
    new Promise<Record<string, { value: unknown }>[]>((done, fail) => {
      errors = [];
      const request = new Request(sql, (error, _count, rows) => {
        try {
          batchOutcome(error ?? undefined, errors);
          done((rows ?? []) as never);
        } catch (failure) {
          fail(failure);
        }
      });
      connection.execSqlBatch(request);
    });
  return {
    async batch(sql) {
      await run(sql);
      return errors;
    },
    async row(sql) {
      const rows = await run(sql);
      if (errors.length > 0) throw new Error(`${sql}: errors ${errors.join(", ")}`);
      return Object.fromEntries(Object.entries(rows[0] ?? {}).map(([name, column]) => [name, column.value]));
    },
    close: () => connection.close(),
  };
};
