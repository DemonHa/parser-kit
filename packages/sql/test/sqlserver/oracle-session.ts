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
  /**
   * What a batch did, in order (T9's control-flow run check): each event a
   * line, `info <number> <state>: <text>` for PRINT and RAISERROR below 11,
   * `error <number> <state> <severity>: <text>` for an error, `rows <n>` when a
   * result set starts and `row <values>` for each row.
   */
  trace(sql: string): Promise<string[]>;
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
  let events: string[] | null = null;
  connection.on("errorMessage", (message) => {
    errors.push(message.number);
    events?.push(`error ${message.number} ${message.state} ${message.class}: ${message.message}`);
  });
  connection.on("infoMessage", (message) => {
    events?.push(`info ${message.number} ${message.state}: ${message.message}`);
  });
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
    async trace(sql) {
      events = [];
      const out = events;
      await new Promise<void>((done, fail) => {
        const request = new Request(sql, (error) => {
          // An error the server reported is an event; one with none (a timeout, a lost connection) fails.
          if (error !== undefined && error !== null && !out.some((e) => e.startsWith("error"))) fail(error);
          else done();
        });
        request.on("columnMetadata", (columns) =>
          out.push(`rows ${Array.isArray(columns) ? columns.length : Object.keys(columns).length}`),
        );
        request.on("row", (columns) =>
          out.push(
            `row ${JSON.stringify((columns as { value: unknown }[]).map((c) => (c.value instanceof Date ? c.value.toISOString() : c.value)))}`,
          ),
        );
        connection.execSqlBatch(request);
      });
      events = null;
      return out;
    },
    close: () => connection.close(),
  };
};
