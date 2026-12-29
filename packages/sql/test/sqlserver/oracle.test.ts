// The SQL Server oracle: asks SQL Server 2022 and 2019 about every row of
// oracle-corpus.ts and pins their answers in acceptance.golden.json, and pins
// the reserved words each refuses as a name in server-lists.golden.json
// (src/sqlserver/server-lists.ts is generated from it by
// scripts/sqlserver-keywords.mjs).
//
// Skipped unless SQLSERVER_ORACLE_2022 and SQLSERVER_ORACLE_2019 hold the two
// servers' URLs. Run it with `pnpm oracle:sqlserver`
// (scripts/sqlserver-oracle.mjs), which starts the servers when they aren't
// given and regenerates the goldens; CI's sqlserver-oracle workflow runs it
// without -u, so a server answer that moved fails there. acceptance.test.ts
// holds the corpus to the goldens without a server.
//
// Each row goes to the server as one SQL batch (tedious's execSqlBatch: the
// text exactly as written, as sqlcmd sends a batch) on a connection with
// SET PARSEONLY ON, so nothing runs and nothing is bound: a missing table is
// fine, a syntax error isn't. Every error the batch reports is recorded, by
// number; the status comes from the numbers alone (never the message text):
// any number in sqlserver-oracle.json's `rejectedErrors` makes it `rejected`,
// any other `invalid`. Before each row the session is set back to
// QUOTED_IDENTIFIER ON, and a QUOTED_IDENTIFIER_OFF row is preceded by
// SET QUOTED_IDENTIFIER OFF, each its own batch. The sentinel rows prove the
// setup and the classifier.

import type { Connection } from "tedious";
import { describe, expect, it } from "vitest";
import config from "../../../../scripts/sqlserver-oracle.json";
import { CANDIDATES } from "./keyword-candidates";
import {
  kindOf,
  modesOf,
  ORACLE_ROWS,
  type OracleMode,
  type RowKind,
  rowKey,
  type ServerStatus,
  sentText,
} from "./oracle-corpus";

/** One server's answer under one mode: `errors` (the batch's error numbers, in order) unless accepted. */
export type Answer = { status: ServerStatus; errors?: number[] };

export interface GoldenEntry {
  kind: RowKind;
  /** The batch as sent. */
  sql: string;
  modes: OracleMode[];
  v2022: Partial<Record<OracleMode, Answer>>;
  v2019: Partial<Record<OracleMode, Answer>>;
}

/** One server's list: the candidate words it refuses as a bare name, sorted. */
export interface ServerLists {
  reserved: string[];
}

const servers = [config.servers.v2022, config.servers.v2019] as const;
const urls = servers.map((server) => process.env[server.env]);
const enabled = urls.every((url) => url !== undefined && url !== "");
const REJECTED = new Set<number>(config.rejectedErrors);

/** A connection that sends whole batches and collects every error a batch reports. */
interface Session {
  /** The error numbers the batch reported, in order; empty when it was accepted. */
  batch(sql: string): Promise<number[]>;
  /** The first row of a query's result, by column name. */
  row(sql: string): Promise<Record<string, unknown>>;
  close(): void;
}

const open = async (url: string): Promise<Session> => {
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
    new Promise<Record<string, { value: unknown }>[]>((done) => {
      errors = [];
      const request = new Request(sql, (_error, _count, rows) => done((rows ?? []) as never));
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

/** Opens a session on each server, checks it is the pinned server, and turns PARSEONLY on. */
const openAll = async (): Promise<Session[]> => {
  const sessions = await Promise.all(urls.map((url) => open(url as string)));
  for (const [i, session] of sessions.entries()) {
    const server = servers[i]!;
    // Swapped URLs, another build, another message language or compatibility level would make the
    // goldens wrong without an error.
    const found = await session.row(
      "SELECT CAST(SERVERPROPERTY('ProductVersion') AS nvarchar(32)) AS version, @@LANGID AS lang, " +
        "(SELECT compatibility_level FROM sys.databases WHERE name = DB_NAME()) AS level, " +
        "SESSIONPROPERTY('QUOTED_IDENTIFIER') AS qi",
    );
    expect(found.version, `${server.env}: server version`).toBe(server.version);
    expect(found.lang, `${server.env}: @@LANGID`).toBe(config.langId);
    expect(found.level, `${server.env}: compatibility level`).toBe(server.compatibilityLevel);
    expect(found.qi, `${server.env}: QUOTED_IDENTIFIER`).toBe(1);
    // PARSEONLY persists across batches on the connection (T0b); every row and probe below runs under it.
    expect(await session.batch("SET PARSEONLY ON"), `${server.env}: SET PARSEONLY ON`).toEqual([]);
  }
  return sessions;
};

const statusOf = (errors: number[]): Answer =>
  errors.length === 0
    ? { status: "accepted" }
    : { status: errors.some((n) => REJECTED.has(n)) ? "rejected" : "invalid", errors };

describe.skipIf(!enabled)("the SQL Server oracle", () => {
  it("records each server's answer for every corpus row", { timeout: 600_000 }, async () => {
    const sessions = await openAll();
    try {
      const ask = async (session: Session, sql: string, mode: OracleMode): Promise<Answer> => {
        expect(await session.batch("SET QUOTED_IDENTIFIER ON")).toEqual([]);
        if (mode === "QUOTED_IDENTIFIER_OFF") expect(await session.batch("SET QUOTED_IDENTIFIER OFF")).toEqual([]);
        return statusOf(await session.batch(sql));
      };
      const seen = new Set<string>();
      const golden: GoldenEntry[] = [];
      for (const row of ORACLE_ROWS) {
        const modes = modesOf(row);
        const sql = sentText(row);
        const key = rowKey(kindOf(row), sql, modes);
        if (seen.has(key)) throw new Error(`Two corpus rows share ${key}`);
        seen.add(key);
        // A row that changed PARSEONLY or NOEXEC would change every row after it.
        if (/\b(PARSEONLY|NOEXEC)\b/i.test(sql)) throw new Error(`A row may not set PARSEONLY or NOEXEC: ${sql}`);
        const entry: GoldenEntry = { kind: kindOf(row), sql, modes, v2022: {}, v2019: {} };
        // In the row's order on each connection: a DEFAULT answer after an OFF one proves the reset.
        for (const mode of modes) entry.v2022[mode] = await ask(sessions[0]!, sql, mode);
        for (const mode of modes) entry.v2019[mode] = await ask(sessions[1]!, sql, mode);
        golden.push(entry);
      }
      await expect(`${JSON.stringify(golden, null, 2)}\n`).toMatchFileSnapshot("./acceptance.golden.json");
    } finally {
      for (const session of sessions) session.close();
    }
  });

  it("records the reserved words each server refuses as a name", { timeout: 600_000 }, async () => {
    const sessions = await openAll();
    try {
      const reserved = async (session: Session): Promise<string[]> => {
        expect(await session.batch("SET QUOTED_IDENTIFIER ON")).toEqual([]);
        const out: string[] = [];
        // Any error counts: the word can't stand as a bare alias (T0b).
        for (const word of CANDIDATES) if ((await session.batch(`SELECT 1 AS ${word}`)).length > 0) out.push(word);
        return out;
      };
      const v2022: ServerLists = { reserved: await reserved(sessions[0]!) };
      const v2019: ServerLists = { reserved: await reserved(sessions[1]!) };
      // One list serves both versions; a difference is a decision to make, not a silent union.
      expect(v2019.reserved, "the two servers' reserved words").toEqual(v2022.reserved);
      await expect(`${JSON.stringify({ v2022, v2019 }, null, 2)}\n`).toMatchFileSnapshot("./server-lists.golden.json");
    } finally {
      for (const session of sessions) session.close();
    }
  });
});
