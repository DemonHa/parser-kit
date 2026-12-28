// The MySQL server oracle: asks MySQL 8.4 and 8.0 about every row of
// oracle-corpus.ts and pins their answers in acceptance.golden.json, and pins
// each server's keyword and character-set lists in server-lists.golden.json
// (src/mysql/server-lists.ts is generated from it by scripts/mysql-keywords.mjs).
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
// and under NO_BACKSLASH_ESCAPES the server would then digest other text. A
// digest failure comes back as errno 3677 with no detail, so the oracle then
// PREPAREs the same text (through `SET @s = ?`, so it too arrives exactly):
// 1064 or 1149 is a syntax error (`rejected`), any other errno a check MySQL
// makes while building its tree (`invalid`, with that errno). The sentinel rows
// prove the setup and the classifier.

import { readFileSync } from "node:fs";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import config from "../../../../scripts/mysql-oracle.json";
import { createMysqlGrammar, type Expr } from "../../src/mysql/grammar";
import { createMysqlPrinter } from "../../src/mysql/print";
import type { Stmt } from "../../src/mysql/tables";
import { SEED } from "../harness/property";
import { expression } from "./arbitraries";
import { CROSS_MODE, EXPRESSIONS, MODE_SETS, type ModeSetName } from "./expression-corpus";
import {
  type ExprRow,
  kindOf,
  modesOf,
  ORACLE_ROWS,
  type OracleRow,
  type RowKind,
  rowKey,
  type ServerStatus,
  sentText,
} from "./oracle-corpus";
import { createTable } from "./table-arbitraries";

const COULD_NOT_PARSE = 3677;
/** A PREPARE error that means the grammar refused the text. */
const SYNTAX_ERRORS = new Set([1064, 1149]);
/** PREPARE's answer for a statement that can't be prepared: no class can be read from it. */
const NOT_PREPARABLE = 1295;

/** One server's answer: `errno` is the check's, on `invalid` only; `digest` on `accepted` only. */
export type Answer = { status: ServerStatus; errno?: number; digest?: string };
/** One server's lists: every keyword (`WORD` or `WORD*` when reserved) and every character set, sorted. */
export interface ServerLists {
  keywords: string[];
  charsets: string[];
}

export interface GoldenEntry {
  kind: RowKind;
  /** The text as sent: an `sql` row's statement, or `SELECT 0, <expr> AS v`. */
  sql: string;
  modes: string[];
  v84: Record<string, Answer>;
  v80: Record<string, Answer>;
}

/**
 * The answers the record test got in this run, by row key. The later checks
 * read these, so a row added or changed since the golden was written is
 * checked against what the servers say now; they fall back to the committed
 * golden only when the record test didn't run (a `-t` run of another test).
 */
const RECORDED = new Map<string, GoldenEntry>();
const committedGolden = (() => {
  let map: Map<string, GoldenEntry> | undefined;
  return () => {
    map ??= new Map(
      (JSON.parse(readFileSync(new URL("./acceptance.golden.json", import.meta.url), "utf8")) as GoldenEntry[]).map(
        (entry) => [rowKey(entry.kind, entry.sql, entry.modes), entry],
      ),
    );
    return map;
  };
})();
/** A row's answer from one server under one of its modes: this run's, else the golden's. */
export const answerOf = (row: OracleRow, version: "8.4" | "8.0", mode: string): Answer | undefined => {
  const key = rowKey(kindOf(row), sentText(row), modesOf(row));
  const entry = RECORDED.get(key) ?? committedGolden().get(key);
  return (version === "8.4" ? entry?.v84 : entry?.v80)?.[mode];
};

const servers = [config.servers.v84, config.servers.v80] as const;
const urls = servers.map((server) => process.env[server.env]);
const enabled = urls.every((url) => url !== undefined && url !== "");

describe.skipIf(!enabled)("the MySQL server oracle", () => {
  it("records each server's answer for every corpus row", { timeout: 600_000 }, async () => {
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
          if ((error as { errno?: number }).errno !== COULD_NOT_PARSE) {
            throw new Error(`${JSON.stringify(sql)} under ${mode}: ${(error as Error).message}`);
          }
        }
        // The digest gives no reason: PREPARE gives the errno that tells a syntax error from a check.
        // PREPARE trims trailing semicolons before it parses (`… ;;` would prepare), and a trailing
        // comment stops the trim; a check comes after the parse, so the comment can't change its errno.
        await connection.execute("SET @oracle_text = ?", [`${sql}\n/* oracle: no trailing-semicolon trim */`]);
        try {
          await connection.query("PREPARE oracle_statement FROM @oracle_text");
        } catch (error) {
          const errno = (error as { errno?: number }).errno ?? -1;
          if (SYNTAX_ERRORS.has(errno)) return { status: "rejected" };
          if (errno === NOT_PREPARABLE) {
            throw new Error(`${JSON.stringify(sql)} under ${mode}: can't be prepared, so its refusal can't be classed`);
          }
          return { status: "invalid", errno };
        }
        await connection.query("DEALLOCATE PREPARE oracle_statement");
        throw new Error(`${JSON.stringify(sql)} under ${mode}: the digest failed but PREPARE succeeded`);
      };

      const seen = new Set<string>();
      const golden: GoldenEntry[] = [];
      for (const row of ORACLE_ROWS) {
        const modes = modesOf(row);
        const kind = kindOf(row);
        const sql = sentText(row);
        const key = rowKey(kind, sql, modes);
        if (seen.has(key)) throw new Error(`Two corpus rows share ${key}`);
        seen.add(key);
        const entry: GoldenEntry = { kind, sql, modes, v84: {}, v80: {} };
        for (const mode of modes) {
          entry.v84[mode] = await ask(connections[0]!, sql, mode);
          entry.v80[mode] = await ask(connections[1]!, sql, mode);
        }
        golden.push(entry);
        RECORDED.set(key, entry);
      }

      const lists = async (connection: (typeof connections)[number]): Promise<ServerLists> => {
        const [words] = await connection.query("SELECT WORD AS w, RESERVED AS r FROM information_schema.KEYWORDS");
        const [sets] = await connection.query("SELECT CHARACTER_SET_NAME AS c FROM information_schema.CHARACTER_SETS");
        const sorted = (list: string[]) => list.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
        return {
          keywords: sorted((words as { w: string; r: number }[]).map(({ w, r }) => (Number(r) === 1 ? `${w}*` : w))),
          charsets: sorted((sets as { c: string }[]).map(({ c }) => c)),
        };
      };
      const v84 = await lists(connections[0]!);
      const v80 = await lists(connections[1]!);
      // One character-set list serves both versions; a difference is a decision to make, not a silent union.
      expect(v80.charsets, "the two servers' character sets").toEqual(v84.charsets);

      await expect(`${JSON.stringify(golden, null, 2)}\n`).toMatchFileSnapshot("./acceptance.golden.json");
      await expect(`${JSON.stringify({ v84, v80 }, null, 2)}\n`).toMatchFileSnapshot("./server-lists.golden.json");
    } finally {
      await Promise.all(connections.map((connection) => connection.end()));
    }
  });

  // The tree oracle for expressions: an expression and its printed form must give
  // the same value on the servers, under the same mode. Expressions get no digest
  // check of their own: the printer changes their spellings on purpose, and the
  // value is the stronger test. Statements get one, below.
  it("evaluates each expression and its printed form to the same value", { timeout: 600_000 }, async () => {
    const { default: mysql } = await import("mysql2/promise");
    const connections = await Promise.all(
      urls.map((uri) => mysql.createConnection({ uri: uri as string, allowPublicKeyRetrieval: true })),
    );
    try {
      const failures: string[] = [];
      let compared = 0;
      for (const [i, connection] of connections.entries()) {
        const version = i === 0 ? "8.4" : "8.0";
        const evaluate = async (x: string, mode: string) => {
          await connection.query("SET SESSION sql_mode = ?", [mode === "DEFAULT" ? config.defaultMode : mode]);
          const sql = `SELECT 0, ${x} AS v ${BINDINGS}`;
          // A statement of its own each time: mysql2's execute() keeps prepared
          // statements by their text, and the server fixes a statement's
          // sql_mode when it is prepared, so a cached one would keep another
          // mode's parse.
          let statement: Awaited<ReturnType<typeof connection.prepare>> | undefined;
          try {
            statement = await connection.prepare(sql);
            const [rows] = await statement.execute([]);
            return { value: normalise((rows as { v: unknown }[])[0]!.v) } as Outcome;
          } catch (error) {
            return { errno: (error as { errno?: number }).errno ?? -1 } as Outcome;
          } finally {
            statement?.close();
            connection.unprepare(sql);
          }
        };
        const compare = async (label: string, source: string, fromMode: string, printed: string, toMode: string) => {
          compared++;
          const before = await evaluate(source, fromMode);
          const after = await evaluate(printed, toMode);
          if (before.errno !== undefined && PARSE_ERRORS.has(before.errno)) {
            failures.push(`${version} ${label}: the server can't parse the original: ${source}`);
          } else if (JSON.stringify(before) !== JSON.stringify(after)) {
            failures.push(
              `${version} ${label}: ${source} → ${JSON.stringify(before)}; printed ${printed} → ${JSON.stringify(after)}`,
            );
          }
        };

        // Every `expr` row this server accepts, under its mode (an `invalid` answer can't be evaluated).
        for (const row of ORACLE_ROWS) {
          if (!("expr" in row) || row.lax !== undefined) continue;
          const mode = modesOf(row)[0]!;
          if (answerOf(row, version, mode)?.status !== "accepted") continue;
          const modes = mode === "DEFAULT" ? [] : mode.split(",");
          const tree = createMysqlGrammar(modes).expression.parse(row.expr);
          if (!evaluable(tree)) continue;
          await compare(`row "${row.note}"`, row.expr, mode, createMysqlPrinter(modes).expr(tree), mode);
        }

        // Generated expressions, per mode set.
        for (const set of Object.keys(MODE_SETS) as ModeSetName[]) {
          const modes = MODE_SETS[set];
          const mode = modes.length === 0 ? "DEFAULT" : modes.join(",");
          for (const text of fc.sample(expression({ modes, restricted: true }), { numRuns: GENERATED, seed: SEED })) {
            const tree = createMysqlGrammar(modes).expression.parse(text);
            if (!evaluable(tree)) continue;
            await compare(`generated, ${set}`, text, mode, createMysqlPrinter(modes).expr(tree), mode);
          }
        }

        // Each mode set's round-trip sources, the printer's parenthesis cases among them.
        for (const set of Object.keys(MODE_SETS) as ModeSetName[]) {
          const modes = MODE_SETS[set];
          const mode = modes.length === 0 ? "DEFAULT" : modes.join(",");
          for (const source of EXPRESSIONS[set]) {
            if (LAX.has(source)) continue;
            const tree = createMysqlGrammar(modes).expression.parse(source);
            if (!evaluable(tree)) continue;
            await compare(`source, ${set}`, source, mode, createMysqlPrinter(modes).expr(tree), mode);
          }
        }

        // A tree parsed in one mode and printed for another.
        for (const { source, from, to } of CROSS_MODE) {
          const tree = createMysqlGrammar(from).expression.parse(source);
          const printed = createMysqlPrinter(to).expr(tree);
          await compare("cross-mode", source, from.join(",") || "DEFAULT", printed, to.join(",") || "DEFAULT");
        }
      }
      console.log(`[oracle] compared ${compared} expressions on both servers`);
      expect(failures).toEqual([]);
    } finally {
      await Promise.all(connections.map((connection) => connection.end()));
    }
  });

  // The digest check: a statement and its printed form digest alike on the servers,
  // once the declared normalisation (normaliseDigest, below) has removed the spellings the printer folds.
  it("digests each statement and its printed form alike", { timeout: 600_000 }, async () => {
    const { default: mysql } = await import("mysql2/promise");
    const connections = await Promise.all(
      urls.map((uri) => mysql.createConnection({ uri: uri as string, allowPublicKeyRetrieval: true })),
    );
    try {
      const failures: string[] = [];
      let compared = 0;
      for (const [i, connection] of connections.entries()) {
        const version = i === 0 ? "8.4" : "8.0";
        const digest = async (sql: string, mode: string): Promise<string | null> => {
          await connection.query("SET SESSION sql_mode = ?", [mode === "DEFAULT" ? config.defaultMode : mode]);
          try {
            const [rows] = await connection.execute("SELECT STATEMENT_DIGEST_TEXT(?) AS digest", [sql]);
            return (rows as { digest: string }[])[0]!.digest;
          } catch {
            return null;
          }
        };
        const compare = async (label: string, source: string, mode: string) => {
          const modes = mode === "DEFAULT" ? [] : mode.split(",");
          const printed = createMysqlPrinter(modes).stmt(createMysqlGrammar(modes).statement.parse(source));
          const before = await digest(source, mode);
          const after = await digest(printed, mode);
          compared++;
          if (before === null) {
            failures.push(`${version} ${label}: the server can't digest the original: ${source}`);
          } else if (after === null) {
            failures.push(`${version} ${label}: the server can't digest the printed form: ${printed}`);
          } else {
            const pipes = modes.includes("PIPES_AS_CONCAT");
            const [a, b] = [normaliseDigest(before, pipes), normaliseDigest(after, pipes)];
            if (a !== b) failures.push(`${version} ${label}:\n  ${source}\n  ${printed}\n  ${a}\n  ${b}`);
          }
        };
        // Not the keyword rows: the digest prints a bare name that is a keyword as the keyword's canonical
        // token (`ANY` as `SOME`, `DAY` as `SQL_TSI_DAY`), so it can't compare those names. The parser check
        // holds the name rule to the servers.
        for (const row of ORACLE_ROWS) {
          if (!("stmt" in row) || row.note.startsWith("keyword (column):")) continue;
          const mode = modesOf(row)[0]!;
          if (answerOf(row, version, mode)?.status !== "accepted") continue;
          await compare(`row "${row.note}"`, row.stmt, mode);
        }
        for (const set of Object.keys(MODE_SETS) as ModeSetName[]) {
          const modes = MODE_SETS[set];
          const mode = modes.length === 0 ? "DEFAULT" : modes.join(",");
          for (const text of fc.sample(createTable(), { numRuns: GENERATED_TABLES, seed: SEED })) {
            await compare(`generated, ${set}`, text, mode);
          }
        }
      }
      console.log(`[oracle] digested ${compared} statements and their printed forms`);
      expect(failures).toEqual([]);
      expect(REWRITES.filter((rewrite) => !FIRED.has(rewrite.name)).map((rewrite) => rewrite.name)).toEqual([]);
    } finally {
      await Promise.all(connections.map((connection) => connection.end()));
    }
  });

  // The execution check: a table created from a statement and one created from its printed form show alike
  // (SHOW CREATE TABLE), and the server's own SHOW CREATE TABLE text parses and re-creates the same table.
  it("creates the same table from each statement and its printed form", { timeout: 600_000 }, async () => {
    const { default: mysql } = await import("mysql2/promise");
    const connections = await Promise.all(
      urls.map((uri) =>
        mysql.createConnection({ uri: uri as string, allowPublicKeyRetrieval: true, multipleStatements: false }),
      ),
    );
    try {
      const failures: string[] = [];
      let created = 0;
      for (const [i, connection] of connections.entries()) {
        const version = i === 0 ? "8.4" : "8.0";
        const query = (sql: string) => connection.query(sql);
        try {
          await query(`DROP DATABASE IF EXISTS ${SCRATCH}`);
          await query(`CREATE DATABASE ${SCRATCH}`);
        } catch (error) {
          throw new Error(
            `${version}: can't create the scratch database ${SCRATCH} (${(error as Error).message}); the oracle user needs \`GRANT ALL ON ${SCRATCH}.* TO …\``,
          );
        }
        await query(`USE ${SCRATCH}`);
        /** Drops every table in the scratch database, and a temporary table of the name the statement made. */
        const clean = async (table: string) => {
          await query(`DROP TEMPORARY TABLE IF EXISTS \`${table.replace(/`/g, "``")}\``);
          await query("SET FOREIGN_KEY_CHECKS = 0");
          const [rows] = await connection.query(
            "SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA = ?",
            [SCRATCH],
          );
          for (const { name } of rows as { name: string }[]) await query(`DROP TABLE \`${name.replace(/`/g, "``")}\``);
          await query("SET FOREIGN_KEY_CHECKS = 1");
        };
        /** Runs `text` after `fixtures`; the table's SHOW CREATE TABLE, or the statement's errno. */
        const show = async (text: string, mode: string, fixtures: readonly string[], table: string) => {
          await connection.query("SET SESSION sql_mode = ?", [mode === "DEFAULT" ? config.defaultMode : mode]);
          await clean(table);
          for (const fixture of fixtures) await query(fixture);
          try {
            try {
              await query(text);
            } catch (error) {
              return { errno: (error as { errno?: number }).errno ?? -1 };
            }
            // The START TRANSACTION table option holds the session until COMMIT or ROLLBACK.
            await query("COMMIT");
            const [rows] = await query(`SHOW CREATE TABLE \`${table}\``);
            return { show: (rows as Record<string, string>[])[0]!["Create Table"]! };
          } finally {
            await clean(table);
          }
        };
        /** Compares one statement; whether its original created the table. */
        const check = async (label: string, source: string, mode: string): Promise<boolean> => {
          const modes = mode === "DEFAULT" ? [] : mode.split(",");
          const stmt = createMysqlGrammar(modes).statement.parse(source);
          const printed = createMysqlPrinter(modes).stmt(stmt);
          const { fixtures, table } = fixturesOf(stmt);
          const before = await show(source, mode, fixtures, table);
          const after = await show(printed, mode, fixtures, table);
          created++;
          const otherDatabase = /\bdb\./.test(source);
          if (before.errno !== undefined && MISSING_FIXTURE.has(before.errno) && !otherDatabase) {
            failures.push(`${version} ${label}: a fixture is missing (errno ${before.errno}): ${source}`);
            return false;
          }
          if (JSON.stringify(before) !== JSON.stringify(after)) {
            failures.push(
              `${version} ${label}:\n  ${source}\n  ${printed}\n  ${JSON.stringify(before)}\n  ${JSON.stringify(after)}`,
            );
            return false;
          }
          if (before.show === undefined) return false;
          // The server's own text parses, read as mysqldump reloads it: without NO_BACKSLASH_ESCAPES.
          const outputModes = modes.filter((m) => m !== "NO_BACKSLASH_ESCAPES");
          const outputMode = outputModes.length === 0 ? "DEFAULT" : outputModes.join(",");
          let reprinted: string;
          try {
            reprinted = createMysqlPrinter(outputModes).stmt(
              createMysqlGrammar(outputModes).statement.parse(before.show),
            );
          } catch (error) {
            failures.push(
              `${version} ${label}: the server's output doesn't parse (${(error as Error).message}):\n  ${before.show}`,
            );
            return true;
          }
          const outputFixtures = fixtures.filter((f) => !f.startsWith("CREATE TABLE t "));
          const again = await show(reprinted, outputMode, outputFixtures, table);
          // Where the server's own text, run as it is, doesn't make the same table either (a foreign key over a
          // DESC key part gains an index), the printer can't be held to it.
          const raw = again.show === before.show ? again : await show(before.show, outputMode, outputFixtures, table);
          if (again.show !== before.show && raw.show === before.show) {
            failures.push(
              `${version} ${label}: the server's output, printed, makes another table:\n  ${before.show}\n  ${reprinted}\n  ${JSON.stringify(again)}`,
            );
          }
          return true;
        };

        for (const row of ORACLE_ROWS) {
          if (!("stmt" in row) || row.note.startsWith("keyword (column):")) continue;
          const mode = modesOf(row)[0]!;
          if (answerOf(row, version, mode)?.status !== "accepted") continue;
          await check(`row "${row.note}"`, row.stmt, mode);
        }
        for (const set of Object.keys(MODE_SETS) as ModeSetName[]) {
          const modes = MODE_SETS[set];
          const mode = modes.length === 0 ? "DEFAULT" : modes.join(",");
          let executed = 0;
          const texts = fc.sample(createTable(), { numRuns: GENERATED_TABLES, seed: SEED });
          for (const text of texts) if (await check(`generated, ${set}`, text, mode)) executed++;
          if (executed < texts.length * 0.9) {
            failures.push(`${version} generated, ${set}: only ${executed} of ${texts.length} tables could be created`);
          }
        }
        await query(`DROP DATABASE ${SCRATCH}`);
      }
      console.log(`[oracle] created ${created} tables and their printed forms`);
      expect(failures).toEqual([]);
    } finally {
      await Promise.all(connections.map((connection) => connection.end()));
    }
  });
});

/** The scratch database the execution check creates and drops: never the database the oracle URL names. */
const SCRATCH = config.scratchDatabase;
/** Generated CREATE TABLE texts per mode set and server, for the digest and execution checks. */
const GENERATED_TABLES = 100;
/** Errors that mean a fixture the statement needs is missing: a failure, never a match. */
const MISSING_FIXTURE = new Set([1146, 1049, 1824]);

/** The fixtures a statement needs, and the table to show after it. */
const fixturesOf = (stmt: Stmt): { fixtures: string[]; table: string } => {
  const fixtures: string[] = [];
  const text = JSON.stringify(stmt);
  const usesU =
    (stmt.kind === "createTableLike" && stmt.like.length === 1 && stmt.like[0] === "u") || /"table":\["u"\]/.test(text);
  if (usesU) fixtures.push("CREATE TABLE u (b INT PRIMARY KEY)");
  if (stmt.kind === "createIndex") {
    fixtures.push(
      stmt.type === "fulltext"
        ? "CREATE TABLE t (a TEXT, body TEXT)"
        : stmt.type === "spatial"
          ? "CREATE TABLE t (a POINT NOT NULL SRID 0)"
          : "CREATE TABLE t (a INT, b INT, c TEXT, user_id INT, status VARCHAR(20), total INT)",
    );
    return { fixtures, table: stmt.table.at(-1)! };
  }
  return { fixtures, table: stmt.name.at(-1)! };
};

// --- the digest normalisation ---
//
// The printer folds spellings the digest keeps apart (INDEX and KEY, CHARSET and
// CHARACTER SET, …), and joins adjacent strings the digest keeps as `? ?`. Each
// rewrite below maps such a spelling to one form, on both digests, in the
// context where the printer folds it: never a global deletion, which would hide
// the dropped keyword the check exists to catch. Then `(`, `)`, `,`, `=` and `;`
// go. Every rewrite must fire on some statement (the digest test checks it).

interface Rewrite {
  name: string;
  /** The tokens rewritten, or null when the rewrite doesn't apply. */
  apply: (tokens: readonly string[], pipes: boolean) => string[] | null;
}

/** A rewrite of each token `match` accepts, given its neighbours. */
const each =
  (match: (token: string, before: string | undefined, after: string | undefined, pipes: boolean) => string[] | null) =>
  (tokens: readonly string[], pipes: boolean): string[] | null => {
    let changed = false;
    const out: string[] = [];
    tokens.forEach((token, i) => {
      const replaced = match(token, out.at(-1), tokens[i + 1], pipes);
      if (replaced === null) out.push(token);
      else {
        changed = true;
        out.push(...replaced);
      }
    });
    return changed ? out : null;
  };

const ELEMENT_START = new Set(["(", ","]);
const INDEX_TYPES = new Set(["BTREE", "HASH", "RTREE"]);

const REWRITES: readonly Rewrite[] = [
  { name: "CHARSET is CHARACTER SET", apply: each((t) => (t === "CHARSET" ? ["CHARACTER", "SET"] : null)) },
  {
    name: "a table option's DEFAULT before CHARACTER SET or COLLATE",
    apply: each((t, _b, a) => (t === "DEFAULT" && (a === "CHARACTER" || a === "COLLATE") ? [] : null)),
  },
  {
    name: "INDEX is KEY in a table or after UNIQUE, FULLTEXT, SPATIAL",
    apply: each((t, b) =>
      t === "INDEX" && b !== undefined && (ELEMENT_START.has(b) || ["UNIQUE", "FULLTEXT", "SPATIAL"].includes(b))
        ? ["KEY"]
        : null,
    ),
  },
  {
    name: "FULLTEXT and SPATIAL are FULLTEXT KEY and SPATIAL KEY",
    apply: each((t, _b, a) =>
      (t === "FULLTEXT" || t === "SPATIAL") && a !== "KEY" && a !== "INDEX" ? [t, "KEY"] : null,
    ),
  },
  {
    name: "UNIQUE is UNIQUE KEY",
    apply: each((t, _b, a) => (t === "UNIQUE" && a !== "KEY" && a !== "INDEX" ? ["UNIQUE", "KEY"] : null)),
  },
  {
    name: "a column's KEY is PRIMARY KEY",
    apply: each((t, b) =>
      t === "KEY" &&
      b !== undefined &&
      !ELEMENT_START.has(b) &&
      !["PRIMARY", "UNIQUE", "FULLTEXT", "SPATIAL", "FOREIGN"].includes(b)
        ? ["PRIMARY", "KEY"]
        : null,
    ),
  },
  { name: "STORAGE ENGINE is ENGINE", apply: each((t, _b, a) => (t === "STORAGE" && a === "ENGINE" ? [] : null)) },
  { name: "SIGNED changes nothing after a type", apply: each((t, b) => (t === "SIGNED" && b !== "AS" ? [] : null)) },
  {
    name: "a generated column's AS is GENERATED ALWAYS AS",
    apply: each((t, b, a) => (t === "AS" && a === "(" && b !== "ALWAYS" ? ["GENERATED", "ALWAYS", "AS"] : null)),
  },
  {
    name: "an index's TYPE is USING",
    apply: each((t, _b, a) => (t === "TYPE" && a !== undefined && INDEX_TYPES.has(a) ? ["USING"] : null)),
  },
  { name: "TABLE_CHECKSUM is CHECKSUM", apply: each((t) => (t === "TABLE_CHECKSUM" ? ["CHECKSUM"] : null)) },
  { name: "&& is AND", apply: each((t) => (t === "&&" ? ["AND"] : null)) },
  {
    name: "|| is OR outside PIPES_AS_CONCAT",
    apply: each((t, _b, _a, pipes) => (t === "||" && !pipes ? ["OR"] : null)),
  },
  { name: "the MOD operator is %", apply: each((t, _b, a) => (t === "MOD" && a !== "(" ? ["%"] : null)) },
  { name: "RLIKE is REGEXP", apply: each((t) => (t === "RLIKE" ? ["REGEXP"] : null)) },
  {
    // The tree keeps the name, not whether it was written as a string; the execution check sees the set.
    name: "a character set or collation is a name, written as a string or not",
    apply: each((t, b) =>
      (b === "SET" || b === "COLLATE") && (t === "?" || t.startsWith("`") || /^\w+$/.test(t)) ? ["<charset>"] : null,
    ),
  },
  {
    // MySQL compares column and index names without case; the digest prints a bare name that is a
    // keyword as that keyword, and a backticked one with its backticks.
    name: "a name is the same backticked or not, in any case",
    apply: each((t) => (t.startsWith("`") ? [t.slice(1, -1).replace(/``/g, "`").toUpperCase()] : null)),
  },
  {
    name: "adjacent strings are one string",
    apply: (tokens) => {
      const out = tokens.filter((t, i) => !(t === "?" && tokens[i - 1] === "?"));
      return out.length === tokens.length ? null : out;
    },
  },
  {
    name: "a literal list is (...)",
    apply: (tokens) => {
      const out: string[] = [];
      let changed = false;
      for (let i = 0; i < tokens.length; i++) {
        if (
          tokens[i] === "(" &&
          tokens[i + 1] === "?" &&
          tokens[i + 2] === "," &&
          tokens[i + 3] === "..." &&
          tokens[i + 4] === ")"
        ) {
          out.push("(", "...", ")");
          i += 4;
          changed = true;
        } else {
          out.push(tokens[i]!);
        }
      }
      return changed ? out : null;
    },
  },
];

/** A digest's tokens: words, names, `?`, `...` and each parenthesis and comma on its own. */
const tokenise = (digest: string): string[] => digest.match(/`(?:[^`]|``)*`|\.\.\.|[(),]|[^\s(),]+/g) ?? [];

/** The rewrites that changed some digest in this run. */
const FIRED = new Set<string>();

/** A digest as the check compares it: the rewrites applied in order, then the punctuation dropped. */
export const normaliseDigest = (digest: string, pipes: boolean): string => {
  // `=` carries no meaning in the clauses the printer spells with or without it; it goes first, so the
  // rewrites see the words around it.
  let tokens = tokenise(digest).filter((t) => t !== "=");
  for (const rewrite of REWRITES) {
    const out = rewrite.apply(tokens, pipes);
    if (out !== null) {
      FIRED.add(rewrite.name);
      tokens = out;
    }
  }
  return tokens.filter((t) => !["(", ")", ",", "=", ";", ""].includes(t)).join(" ");
};

/** What a statement gave: its value, or the error number. */
type Outcome = { value: unknown; errno?: undefined } | { errno: number; value?: undefined };

/** Expressions this package accepts on purpose though the servers don't (none today): not evaluated. */
const LAX = new Set(
  ORACLE_ROWS.filter((row): row is ExprRow => "expr" in row && row.lax !== undefined).map((row) => row.expr),
);

/** Generated expressions per mode set and server. */
const GENERATED = 200;
/** The names an evaluated expression may read, bound for every statement. */
const BINDINGS = "FROM (SELECT 7 AS a, 3 AS b, 2 AS c) AS t";
/** Errors that mean the statement didn't parse; a runtime error on both sides with the same errno is a match. */
const PARSE_ERRORS = new Set([1064, 1149]);
/** Calls whose value changes between two statements, or that need tables. */
const VOLATILE = new Set([
  "now",
  "sysdate",
  "rand",
  "uuid",
  "uuid_short",
  "connection_id",
  "last_insert_id",
  "found_rows",
  "row_count",
  "benchmark",
  "sleep",
  "unix_timestamp",
  "curdate",
  "curtime",
]);

/** Whether the servers can evaluate a tree twice to the same value: no session state, no volatile call, only bound names. */
const evaluable = (e: Expr): boolean => {
  let ok = true;
  const visit = (node: unknown): void => {
    if (!ok || node === null || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    const n = node as Expr;
    switch (n.kind) {
      case "param":
      case "userVar":
      case "assign":
      case "sysVar":
      case "niladic":
      case "match":
      case "valuesOf":
      case "star":
        ok = false;
        return;
      case "name": {
        const column =
          n.parts.length === 2 && n.parts[0] === "t" ? n.parts[1]! : n.parts.length === 1 ? n.parts[0]! : "";
        if (!["a", "b", "c"].includes(column)) ok = false;
        return;
      }
      case "call":
        // A quoted call is a stored function: none exists, so both sides give the same errno (Q7's check).
        if (n.name.length > 1 || VOLATILE.has(n.name[0]!.toLowerCase())) ok = false;
        break;
    }
    for (const value of Object.values(node)) if (value !== null && typeof value === "object") visit(value);
  };
  visit(e);
  return ok;
};

/** A result value as JSON can compare it: bytes as hex, dates as ISO text. */
const normalise = (value: unknown): unknown => {
  if (value instanceof Uint8Array) return `0x${Buffer.from(value).toString("hex")}`;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? "invalid date" : value.toISOString();
  if (typeof value === "bigint") return value.toString();
  return value;
};

/** Kept for the row type's use above. */
export type { ExprRow };
