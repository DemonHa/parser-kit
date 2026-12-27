// The MySQL server oracle: asks MySQL 8.4 and 8.0 about every row of
// oracle-corpus.ts and pins their answers in acceptance.golden.json.
//
// Skipped unless MYSQL_ORACLE_84 and MYSQL_ORACLE_80 hold the two servers'
// URLs. Run it with `pnpm oracle:mysql` (scripts/mysql-oracle.mjs), which
// starts the servers when they aren't given and regenerates the golden; CI's
// mysql-oracle workflow runs it without -u, so a server answer that moved
// fails there. acceptance.test.ts holds the corpus to the golden without a
// server.
//
// Each statement goes through `execute()`, a server-side prepared statement,
// so it arrives exactly as written: `query()` would escape it on the client,
// and under NO_BACKSLASH_ESCAPES the server would then digest other text. Every
// parse failure comes back as errno 3677 with no detail, so the sentinel rows
// prove the setup instead (see the corpus).

import { describe, expect, it } from "vitest";
import config from "../../../../scripts/mysql-oracle.json";
import { modesOf, ORACLE_ROWS, type OracleStatus, rowKey } from "./oracle-corpus";

const COULD_NOT_PARSE = 3677;

type Answer = { status: OracleStatus; digest?: string };
export interface GoldenEntry {
  sql: string;
  modes: string[];
  v84: Record<string, Answer>;
  v80: Record<string, Answer>;
}

const servers = [config.servers.v84, config.servers.v80] as const;
const urls = servers.map((server) => process.env[server.env]);
const enabled = urls.every((url) => url !== undefined && url !== "");

describe.skipIf(!enabled)("the MySQL server oracle", () => {
  it("records each server's answer for every corpus row", { timeout: 300_000 }, async () => {
    const { default: mysql } = await import("mysql2/promise");
    // Throwaway local servers with a fixed password: fetching the server's key
    // for caching_sha2_password over plain TCP is acceptable here.
    const connections = await Promise.all(
      urls.map((uri) => mysql.createConnection({ uri: uri as string, allowPublicKeyRetrieval: true })),
    );
    try {
      // The servers must be the pinned ones, started with the pinned flags:
      // swapped URLs, a truncating digest length or another message language
      // would make the golden wrong without an error.
      for (const [i, connection] of connections.entries()) {
        const server = servers[i]!;
        const [rows] = await connection.query(
          "SELECT @@version AS version, @@max_digest_length AS digest, @@lc_messages AS lc",
        );
        const [found] = rows as { version: string; digest: number; lc: string }[];
        expect(found!.version.split("-")[0], `${server.env}: server version`).toBe(server.version);
        expect(Number(found!.digest), `${server.env}: max_digest_length`).toBe(config.maxDigestLength);
        expect(found!.lc, `${server.env}: lc_messages`).toBe(config.lcMessages);
      }

      const ask = async (connection: (typeof connections)[number], sql: string, mode: string): Promise<Answer> => {
        await connection.query("SET SESSION sql_mode = ?", [mode === "DEFAULT" ? config.defaultMode : mode]);
        try {
          const [rows] = await connection.execute("SELECT STATEMENT_DIGEST_TEXT(?) AS digest", [sql]);
          return { status: "accepted", digest: (rows as { digest: string }[])[0]!.digest };
        } catch (error) {
          if ((error as { errno?: number }).errno === COULD_NOT_PARSE) return { status: "rejected" };
          throw new Error(`${JSON.stringify(sql)} under ${mode}: ${(error as Error).message}`);
        }
      };

      const seen = new Set<string>();
      const golden: GoldenEntry[] = [];
      for (const row of ORACLE_ROWS) {
        const modes = modesOf(row);
        const key = rowKey(row.sql, modes);
        if (seen.has(key)) throw new Error(`Two corpus rows share ${key}`);
        seen.add(key);
        const entry: GoldenEntry = { sql: row.sql, modes, v84: {}, v80: {} };
        for (const mode of modes) {
          entry.v84[mode] = await ask(connections[0]!, row.sql, mode);
          entry.v80[mode] = await ask(connections[1]!, row.sql, mode);
        }
        golden.push(entry);
      }
      await expect(`${JSON.stringify(golden, null, 2)}\n`).toMatchFileSnapshot("./acceptance.golden.json");
    } finally {
      await Promise.all(connections.map((connection) => connection.end()));
    }
  });
});
