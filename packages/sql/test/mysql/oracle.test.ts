// The MySQL server oracle: asks MySQL 8.4 and 8.0 about every row of
// oracle-corpus.ts and pins their answers in acceptance.golden.json, and pins
// each server's keyword and character-set lists in server-lists.golden.json
// (src/mysql/server-lists.ts is generated from it by scripts/mysql-keywords.mjs).
//
// Skipped unless MYSQL_ORACLE_84 and MYSQL_ORACLE_80 hold the two servers'
// URLs. Run it with `pnpm oracle:mysql` (scripts/mysql-oracle.mjs), which
// starts the servers when they aren't given and regenerates the golden; CI's
// sql-oracles workflow's mysql job runs it without -u, so a server answer that moved
// fails there. acceptance.test.ts holds the corpus to the golden without a
// server.
//
// Each statement goes through `execute()`, a server-side prepared statement,
// so it arrives exactly as written: `query()` would escape it on the client,
// and under NO_BACKSLASH_ESCAPES the server would then digest other text. A
// digest failure comes back as errno 3677 with no detail, so the oracle then
// PREPAREs the same text (through `SET @s = ?`, so it too arrives exactly):
// 1064 or 1149 is a syntax error (`rejected`), any other errno a check MySQL
// makes while building its tree (`invalid`, with that errno). The digest refuses
// any `?`, so a text holding a placeholder goes to PREPARE alone, in the query
// database (`oracle_query`, whose fixtures `t` and `u` it may name); there 1295
// (a statement PREPARE parsed but can't prepare, as SHOW WARNINGS) is a check
// too, since PREPARE reports a syntax error first. The sentinel
// rows prove the setup and the classifier.
//
// The same run checks the printer against the servers: expressions evaluate
// alike, statements digest alike, tables created from a statement and from its
// printed form show alike (in `oracle_ddl`), a query and its printed form
// return the same rows over `t` and `u` (in `oracle_query`), and a DML statement
// and its printed form leave the same `t` and `u` (in `oracle_query`, each in a
// transaction that is rolled back). The choices these
// checks make without a server live in oracle-fixtures.ts.

import { readFileSync } from "node:fs";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import config from "../../../../scripts/mysql-oracle.json";
import { createMysqlGrammar, type Expr } from "../../src/mysql/grammar";
import { createMysqlPrinter } from "../../src/mysql/print";
import { SEED } from "../harness/property";
import { expression } from "./arbitraries";
import { alterTable, ddl } from "./ddl-arbitraries";
import { FIRED, normaliseDigest, REWRITES } from "./digest-normalise";
import { dml } from "./dml-arbitraries";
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
import {
  classOfRefusal,
  effectUnrunnable,
  fixturesOf,
  holdsPlaceholder,
  orderFixed,
  type Show,
  unrunnable,
} from "./oracle-fixtures";
import { query } from "./query-arbitraries";
import { session } from "./session-arbitraries";
import { createTable } from "./table-arbitraries";

const COULD_NOT_PARSE = 3677;

/**
 * One server's answer: `errno` is the check's, on `invalid` only; `digest` on `accepted` only.
 * `prepared`: the text holds a `?`, which the digest refuses, so the answer is PREPARE's alone (in
 * the query database, where its fixtures exist) and there is no digest.
 */
export type Answer = { status: ServerStatus; errno?: number; digest?: string; prepared?: true };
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

      for (const connection of connections) await ensureQueryDatabase((sql) => connection.query(sql));

      const ask = async (connection: (typeof connections)[number], sql: string, mode: string): Promise<Answer> => {
        await connection.query("SET SESSION sql_mode = ?", [mode === "DEFAULT" ? config.defaultMode : mode]);
        if (holdsPlaceholder(sql, mode)) {
          // The digest refuses any `?`: PREPARE alone classes the text, where the fixtures it names exist.
          await connection.execute("SET @oracle_text = ?", [`${sql}\n/* oracle: no trailing-semicolon trim */`]);
          await connection.query(`USE ${QUERY_DATABASE}`);
          try {
            await connection.query("PREPARE oracle_statement FROM @oracle_text");
            await connection.query("DEALLOCATE PREPARE oracle_statement");
            return { status: "accepted", prepared: true };
          } catch (error) {
            const errno = (error as { errno?: number }).errno ?? -1;
            return { ...classOfRefusal(errno, `${JSON.stringify(sql)} under ${mode}`, true), prepared: true };
          } finally {
            await connection.query(`USE ${config.database}`);
          }
        }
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
          return classOfRefusal(errno, `${JSON.stringify(sql)} under ${mode}`, false);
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
  // once the declared normalisation (normaliseDigest, in digest-normalise.ts) has removed the spellings the printer folds.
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
        // Nor the rows with a `?`: the digest refuses them (their answers are PREPARE's alone).
        for (const row of ORACLE_ROWS) {
          if (!("stmt" in row) || row.note.startsWith("keyword (")) continue;
          const mode = modesOf(row)[0]!;
          const answer = answerOf(row, version, mode);
          if (answer?.status !== "accepted" || answer.prepared) continue;
          await compare(`row "${row.note}"`, row.stmt, mode);
        }
        for (const set of Object.keys(MODE_SETS) as ModeSetName[]) {
          const modes = MODE_SETS[set];
          const mode = modes.length === 0 ? "DEFAULT" : modes.join(",");
          for (const text of fc.sample(query(), { numRuns: GENERATED_QUERIES, seed: SEED })) {
            await compare(`generated query, ${set}`, text, mode);
          }
          for (const text of fc.sample(dml(), { numRuns: GENERATED_DML, seed: SEED })) {
            await compare(`generated DML, ${set}`, text, mode);
          }
          for (const text of fc.sample(session(), { numRuns: GENERATED_SESSION, seed: SEED })) {
            await compare(`generated session statement, ${set}`, text, mode);
          }
          const highNot = modes.includes("HIGH_NOT_PRECEDENCE" as never);
          for (const text of fc.sample(ddl({ highNot }), { numRuns: GENERATED_DDL, seed: SEED })) {
            await compare(`generated DDL, ${set}`, text, mode);
          }
          for (const text of fc.sample(createTable({ highNot: modes.includes("HIGH_NOT_PRECEDENCE" as never) }), {
            numRuns: GENERATED_TABLES,
            seed: SEED,
          })) {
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
      const skipped: string[] = [];
      let created = 0;
      let alteredTotal = 0;
      let definerSkipped = 0;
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
        const quote = (name: string) => `\`${name.replace(/`/g, "``")}\``;
        /** Drops every view and table in the scratch database, and a temporary table of the name the statement made. */
        const clean = async (table: string | undefined) => {
          if (table !== undefined) await query(`DROP TEMPORARY TABLE IF EXISTS ${quote(table)}`);
          await query("SET FOREIGN_KEY_CHECKS = 0");
          const [rows] = await connection.query(
            "SELECT TABLE_NAME AS name, TABLE_TYPE AS type FROM information_schema.TABLES WHERE TABLE_SCHEMA = ?",
            [SCRATCH],
          );
          for (const { name, type } of rows as { name: string; type: string }[]) {
            await query(`DROP ${type === "VIEW" ? "VIEW" : "TABLE"} ${quote(name)}`);
          }
          await query("SET FOREIGN_KEY_CHECKS = 1");
        };
        /** The scratch database's tables and views, each base table with its row count. */
        const list = async (): Promise<string[]> => {
          const [rows] = await connection.query(
            "SELECT TABLE_NAME AS name, TABLE_TYPE AS type FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME",
            [SCRATCH],
          );
          const out: string[] = [];
          for (const { name, type } of rows as { name: string; type: string }[]) {
            if (type === "VIEW") out.push(`${name} view`);
            else {
              const [count] = await query(`SELECT COUNT(*) AS n FROM ${quote(name)}`);
              out.push(`${name} ${(count as { n: number }[])[0]!.n}`);
            }
          }
          return out;
        };
        /**
         * Runs `text` after `fixtures`; what `what` names (the table's SHOW CREATE TABLE, the view's SHOW
         * CREATE VIEW, or the scratch database's tables), or the statement's errno.
         */
        const show = async (text: string, mode: string, fixtures: readonly string[], what: Show) => {
          const table = "table" in what ? what.table : undefined;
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
            if ("view" in what) {
              const [rows] = await query(`SHOW CREATE VIEW ${quote(what.view)}`);
              return { show: (rows as Record<string, string>[])[0]!["Create View"]! };
            }
            const shown = table === undefined ? undefined : await query(`SHOW CREATE TABLE ${quote(table)}`);
            const created =
              shown === undefined ? undefined : (shown[0] as Record<string, string>[])[0]!["Create Table"]!;
            if ("list" in what)
              return { show: [...(await list()), ...(created === undefined ? [] : [created])].join("\n"), list: true };
            return { show: created! };
          } finally {
            await clean(table);
          }
        };
        /** Compares one statement; whether its original ran. */
        const check = async (label: string, source: string, mode: string): Promise<boolean> => {
          const modes = mode === "DEFAULT" ? [] : mode.split(",");
          const stmt = createMysqlGrammar(modes).statement.parse(source);
          // Table statements only: a query's tables are the result check's. A statement that names a
          // database other than the scratch one (`namesOtherDatabase`) gets null, and never runs.
          const target = fixturesOf(stmt);
          if (target === null) return false;
          const printed = createMysqlPrinter(modes).stmt(stmt);
          const { fixtures, show: what } = target;
          const before = await show(source, mode, fixtures, what);
          const after = await show(printed, mode, fixtures, what);
          created++;
          // `db` and `select` (a reserved word before its dot) name databases that don't exist.
          const otherDatabase = /\b(db|select)\./.test(source);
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
          // A DEFINER other than the oracle user needs a privilege it lacks (1227): counted, not compared.
          if (before.errno === NO_DEFINER_PRIVILEGE && (stmt.kind === "createView" || stmt.kind === "alterView")) {
            definerSkipped++;
            return false;
          }
          if (before.show === undefined || "list" in before) return before.errno === undefined;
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
          // The server's text re-creates the table or view itself (`t`, an index's table, an ALTER's table
          // or a view by its own name): its fixtures go, and the tables it reads stay.
          const own = "view" in what ? what.view : (what as { table: string }).table;
          const outputFixtures = fixtures.filter((f) =>
            "view" in what
              ? !f.startsWith(`CREATE VIEW ${quote(own)} `)
              : !f.startsWith("CREATE TABLE t ") &&
                !f.startsWith(`CREATE TABLE ${quote(own)} `) &&
                !(stmt.kind === "alterTable" && f.startsWith(`CREATE TABLE ${quote(stmt.name.at(-1)!)} `)),
          );
          const again = await show(reprinted, outputMode, outputFixtures, what);
          // Where the server's own text, run as it is, doesn't make the same table either, the printer can't
          // be held to it: only the rows NOT_FIXPOINT names, and each is reported.
          const raw = again.show === before.show ? again : await show(before.show, outputMode, outputFixtures, what);
          if (again.show !== before.show && raw.show !== before.show) {
            if (NOT_FIXPOINT.has(label)) skipped.push(`${version} ${label}`);
            else
              failures.push(
                `${version} ${label}: the server's own output doesn't re-create it:\n  ${before.show}\n  ${JSON.stringify(raw)}`,
              );
          } else if (again.show !== before.show) {
            failures.push(
              `${version} ${label}: the server's output, printed, makes another one:\n  ${before.show}\n  ${reprinted}\n  ${JSON.stringify(again)}`,
            );
          }
          return true;
        };

        for (const row of ORACLE_ROWS) {
          if (!("stmt" in row) || row.note.startsWith("keyword (")) continue;
          const mode = modesOf(row)[0]!;
          if (answerOf(row, version, mode)?.status !== "accepted") continue;
          await check(`row "${row.note}"`, row.stmt, mode);
        }
        for (const set of Object.keys(MODE_SETS) as ModeSetName[]) {
          const modes = MODE_SETS[set];
          const mode = modes.length === 0 ? "DEFAULT" : modes.join(",");
          const highNot = modes.includes("HIGH_NOT_PRECEDENCE" as never);
          let executed = 0;
          const texts = fc.sample(createTable({ highNot }), { numRuns: GENERATED_TABLES, seed: SEED });
          for (const text of texts) if (await check(`generated, ${set}`, text, mode)) executed++;
          if (executed < texts.length * 0.9) {
            failures.push(`${version} generated, ${set}: only ${executed} of ${texts.length} tables could be created`);
          }
          // Generated ALTER TABLE statements over the fixture `alterFixture` makes.
          let altered = 0;
          const alters = fc.sample(alterTable({ highNot }), { numRuns: GENERATED_ALTERS, seed: SEED });
          for (const text of alters) if (await check(`generated ALTER, ${set}`, text, mode)) altered++;
          alteredTotal += altered;
          if (altered < alters.length * ALTER_FLOOR) {
            failures.push(`${version} generated ALTER, ${set}: only ${altered} of ${alters.length} ran`);
          }
        }
        await query(`DROP DATABASE ${SCRATCH}`);
      }
      console.log(
        `[oracle] ran ${created} table statements and their printed forms (${alteredTotal} generated ALTERs ran); output not a fixpoint: ${skipped.join(", ") || "none"}; DEFINER rows skipped (1227): ${definerSkipped}`,
      );
      expect(failures).toEqual([]);
    } finally {
      await Promise.all(connections.map((connection) => connection.end()));
    }
  });

  // The result check: a query and its printed form return the same rows, in the query database's
  // fixtures (`t`, `u`). It proves the printer keeps precedence, set-operation grouping and join nesting.
  it("returns the same rows for each query and its printed form", { timeout: 600_000 }, async () => {
    const { default: mysql } = await import("mysql2/promise");
    const connections = await Promise.all(
      urls.map((uri) => mysql.createConnection({ uri: uri as string, allowPublicKeyRetrieval: true })),
    );
    try {
      const failures: string[] = [];
      const skips = new Map<string, number>();
      const skip = (reason: string) => skips.set(reason, (skips.get(reason) ?? 0) + 1);
      let handCompared = 0;
      let handEligible = 0;
      for (const [i, connection] of connections.entries()) {
        const version = i === 0 ? "8.4" : "8.0";
        const query_ = (sql: string) => connection.query(sql);
        await ensureQueryDatabase(query_);
        await connection.query(`USE ${QUERY_DATABASE}`);
        /** The rows a text returns under a mode, sorted unless `ordered`; or its errno. */
        const run = async (sql: string, mode: string, locking: boolean): Promise<Outcome> => {
          const named = mode === "DEFAULT" ? config.defaultMode : `${mode},ONLY_FULL_GROUP_BY`;
          await connection.query("SET SESSION sql_mode = ?", [named]);
          if (locking) await connection.query("BEGIN");
          try {
            const [rows, fields] = await connection.query({ sql, rowsAsArray: true });
            const width = (fields as unknown[] | undefined)?.length ?? 0;
            return { value: { width, rows: (rows as unknown[][]).map((row) => row.map(normalise)) } };
          } catch (error) {
            return { errno: (error as { errno?: number }).errno ?? -1 };
          } finally {
            if (locking) await connection.query("ROLLBACK");
          }
        };
        /** Compares one query; whether its source ran (so it counts as compared). */
        const compare = async (label: string, source: string, mode: string): Promise<boolean> => {
          const modes = mode === "DEFAULT" ? [] : mode.split(",");
          const stmt = createMysqlGrammar(modes).statement.parse(source);
          if (stmt.kind !== "query") return false;
          const reason = unrunnable(stmt, VOLATILE);
          if (reason !== null) {
            skip(reason);
            return false;
          }
          const printed = createMysqlPrinter(modes).stmt(stmt);
          const locking = stmt.locking.length > 0;
          const before = await run(source, mode, locking);
          if (before.errno !== undefined) {
            if (MISSING_FIXTURE.has(before.errno) && /\b(t|u)\b/.test(source) && !/\b(db|oracle|x)\./.test(source)) {
              failures.push(`${version} ${label}: a fixture is missing (errno ${before.errno}): ${source}`);
            } else skip(`the source errs (${before.errno})`);
            return false;
          }
          const after = await run(printed, mode, locking);
          if (after.errno !== undefined) {
            failures.push(
              `${version} ${label}: the printed form errs (${after.errno}) where the source ran:\n  ${source}\n  ${printed}`,
            );
            return true;
          }
          const ordered = orderFixed(stmt);
          const shape = (o: Outcome) => {
            const v = o.value as { width: number; rows: unknown[][] };
            const rows = v.rows.map((row) => JSON.stringify(row));
            return JSON.stringify({ width: v.width, rows: ordered ? rows : [...rows].sort() });
          };
          if (shape(before) !== shape(after)) {
            failures.push(`${version} ${label}:\n  ${source}\n  ${printed}\n  ${shape(before)}\n  ${shape(after)}`);
          }
          return true;
        };

        for (const row of ORACLE_ROWS) {
          if (!("stmt" in row) || row.note.startsWith("keyword (")) continue;
          const mode = modesOf(row)[0]!;
          const answer = answerOf(row, version, mode);
          if (answer?.status !== "accepted" || answer.prepared) continue;
          const stmt = createMysqlGrammar(mode === "DEFAULT" ? [] : mode.split(",")).statement.parse(row.stmt);
          if (stmt.kind !== "query") continue;
          if (unrunnable(stmt, VOLATILE) === null) handEligible++;
          const ran = await compare(`row "${row.note}"`, row.stmt, mode);
          if (ran) handCompared++;
          if (row.note.startsWith("sentinel:") && !ran)
            failures.push(`${version} the result check's sentinel didn't run: ${row.stmt}`);
        }
        for (const set of Object.keys(MODE_SETS) as ModeSetName[]) {
          const modes = MODE_SETS[set];
          const mode = modes.length === 0 ? "DEFAULT" : modes.join(",");
          const texts = fc.sample(query(), { numRuns: GENERATED_QUERIES, seed: SEED });
          let ran = 0;
          for (const text of texts) if (await compare(`generated query, ${set}`, text, mode)) ran++;
          if (ran < texts.length * 0.9)
            failures.push(`${version} generated, ${set}: only ${ran} of ${texts.length} queries ran`);
        }
        await connection.query(`DROP DATABASE ${QUERY_DATABASE}`);
        await connection.query(`USE ${config.database}`);
      }
      if (handCompared < handEligible * 0.6) {
        failures.push(`only ${handCompared} of ${handEligible} runnable hand query rows compared (both servers)`);
      }
      console.log(
        `[oracle] compared the rows of ${handCompared} hand queries (of ${handEligible} runnable) and the generated ones; skipped: ${[...skips].map(([reason, count]) => `${reason} ×${count}`).join(", ") || "none"}`,
      );
      expect(failures).toEqual([]);
    } finally {
      await Promise.all(connections.map((connection) => connection.end()));
    }
  });

  // The effect check: a DML statement and its printed form, each run in a transaction that is rolled
  // back, report the same affected-row count and leave the same `t` and `u`.
  it("leaves the same tables after each DML statement and its printed form", { timeout: 1_200_000 }, async () => {
    const { default: mysql } = await import("mysql2/promise");
    const connections = await Promise.all(
      urls.map((uri) => mysql.createConnection({ uri: uri as string, allowPublicKeyRetrieval: true })),
    );
    try {
      const failures: string[] = [];
      const skips = new Map<string, number>();
      const skip = (reason: string) => skips.set(reason, (skips.get(reason) ?? 0) + 1);
      let handCompared = 0;
      let handEligible = 0;
      for (const [i, connection] of connections.entries()) {
        const version = i === 0 ? "8.4" : "8.0";
        await ensureQueryDatabase((sql) => connection.query(sql));
        await connection.query(`USE ${QUERY_DATABASE}`);
        const tables = async (): Promise<string> => {
          const read = async (name: string) =>
            (await connection.query({ sql: `SELECT * FROM ${name} ORDER BY a`, rowsAsArray: true }))[0];
          return JSON.stringify({ t: await read("t"), u: await read("u") });
        };
        const fixtures = await tables();
        /** What a text does under a mode: its affected-row count and the tables after it; or its errno. */
        const run = async (sql: string, mode: string): Promise<Outcome> => {
          const named = mode === "DEFAULT" ? config.defaultMode : `${mode},ONLY_FULL_GROUP_BY`;
          await connection.query("SET SESSION sql_mode = ?", [named]);
          await connection.query("START TRANSACTION");
          try {
            const [result] = await connection.query(sql);
            const affected = (result as { affectedRows?: number }).affectedRows;
            return { value: `${affected} ${await tables()}` };
          } catch (error) {
            return { errno: (error as { errno?: number }).errno ?? -1 };
          } finally {
            // A rollback that fails would leave the next statement other fixtures: that ends the run.
            await connection.query("ROLLBACK");
          }
        };
        /** Compares one statement; whether its source ran (so it counts as compared). */
        const compare = async (label: string, source: string, mode: string): Promise<boolean> => {
          const modes = mode === "DEFAULT" ? [] : mode.split(",");
          const stmt = createMysqlGrammar(modes).statement.parse(source);
          const reason = effectUnrunnable(stmt, VOLATILE);
          if (reason !== null) {
            skip(reason);
            return false;
          }
          const printed = createMysqlPrinter(modes).stmt(stmt);
          const before = await run(source, mode);
          if (before.errno !== undefined) {
            if (MISSING_FIXTURE.has(before.errno)) {
              failures.push(`${version} ${label}: a fixture is missing (errno ${before.errno}): ${source}`);
            } else skip(`the source errs (${before.errno})`);
            return false;
          }
          const after = await run(printed, mode);
          if (after.errno !== undefined) {
            failures.push(
              `${version} ${label}: the printed form errs (${after.errno}) where the source ran:\n  ${source}\n  ${printed}`,
            );
          } else if (before.value !== after.value) {
            failures.push(`${version} ${label}:\n  ${source}\n  ${printed}\n  ${before.value}\n  ${after.value}`);
          }
          return true;
        };

        for (const row of ORACLE_ROWS) {
          if (!("stmt" in row) || row.note.startsWith("keyword (")) continue;
          const mode = modesOf(row)[0]!;
          const answer = answerOf(row, version, mode);
          if (answer?.status !== "accepted" || answer.prepared) continue;
          const stmt = createMysqlGrammar(mode === "DEFAULT" ? [] : mode.split(",")).statement.parse(row.stmt);
          if (stmt.kind !== "insert" && stmt.kind !== "update" && stmt.kind !== "delete") continue;
          if (effectUnrunnable(stmt, VOLATILE) === null) handEligible++;
          const ran = await compare(`row "${row.note}"`, row.stmt, mode);
          if (ran) handCompared++;
          if (row.note.startsWith("sentinel:") && !ran)
            failures.push(`${version} the effect check's sentinel didn't run: ${row.stmt}`);
        }
        for (const set of Object.keys(MODE_SETS) as ModeSetName[]) {
          const modes = MODE_SETS[set];
          const mode = modes.length === 0 ? "DEFAULT" : modes.join(",");
          const texts = fc.sample(dml(), { numRuns: GENERATED_DML, seed: SEED });
          let ran = 0;
          for (const text of texts) if (await compare(`generated DML, ${set}`, text, mode)) ran++;
          if (ran < texts.length * 0.9)
            failures.push(`${version} generated, ${set}: only ${ran} of ${texts.length} statements ran`);
        }
        // Every statement was rolled back: the fixtures must be as they were.
        if ((await tables()) !== fixtures) failures.push(`${version}: the fixtures changed during the run`);
        await connection.query(`DROP DATABASE ${QUERY_DATABASE}`);
        await connection.query(`USE ${config.database}`);
      }
      if (handCompared < handEligible * 0.6) {
        failures.push(`only ${handCompared} of ${handEligible} runnable hand DML rows compared (both servers)`);
      }
      console.log(
        `[oracle] compared the effects of ${handCompared} hand DML statements (of ${handEligible} runnable) and the generated ones; skipped: ${[...skips].map(([reason, count]) => `${reason} ×${count}`).join(", ") || "none"}`,
      );
      expect(failures).toEqual([]);
    } finally {
      await Promise.all(connections.map((connection) => connection.end()));
    }
  });
});

/** The scratch database the execution check creates and drops: never the database the oracle URL names. */
const SCRATCH = config.scratchDatabase;
/** The query checks' database: the fixtures `t` and `u`, made by `ensureQueryDatabase`. */
const QUERY_DATABASE = config.queryDatabase;

/** The fixtures query rows read: `a` is a unique key, `b` has duplicates and a NULL, `c` a NULL. */
const QUERY_FIXTURES = [
  "CREATE TABLE t (a INT PRIMARY KEY, b INT, c VARCHAR(10))",
  "INSERT INTO t VALUES (1, 10, 'x'), (2, 20, NULL), (3, 20, 'y'), (4, NULL, 'z')",
  "CREATE TABLE u (a INT PRIMARY KEY, b INT, c VARCHAR(10))",
  "INSERT INTO u VALUES (1, 10, 'x'), (3, 30, 'w'), (5, 20, NULL)",
];

/**
 * Makes the query database if missing and its fixtures afresh: idempotent, so the record test and
 * the result check can each run alone, and a re-run starts clean.
 */
export const ensureQueryDatabase = async (query: (sql: string) => Promise<unknown>): Promise<void> => {
  try {
    await query(`CREATE DATABASE IF NOT EXISTS ${QUERY_DATABASE}`);
  } catch (error) {
    throw new Error(
      `can't create the query database ${QUERY_DATABASE} (${(error as Error).message}); the oracle user needs \`GRANT ALL ON ${QUERY_DATABASE}.* TO …\``,
    );
  }
  await query(`DROP TABLE IF EXISTS ${QUERY_DATABASE}.t, ${QUERY_DATABASE}.u`);
  for (const sql of QUERY_FIXTURES)
    await query(sql.replace(/^(CREATE TABLE|INSERT INTO) (\w)/, `$1 ${QUERY_DATABASE}.$2`));
};

/** Generated CREATE TABLE texts per mode set and server, for the digest and execution checks. */
const GENERATED_TABLES = 100;
/**
 * Rows whose SHOW CREATE TABLE text, run again as it is, makes another table on the server itself: a
 * foreign key over a DESC key part gains an index of its own; a column whose DEFAULT ALTER TABLE
 * dropped shows none, and the text re-created gives it DEFAULT NULL. The server-output check skips
 * only these.
 */
const NOT_FIXPOINT = new Set([
  'row "foreign keys: a part order"',
  'row "alter table: ALTER TABLE t ALTER COLUMN a DROP DEFAULT"',
]);
/** Generated ALTER TABLE texts per mode set and server, for the digest and execution checks. */
const GENERATED_ALTERS = 100;
/** The share of generated ALTER TABLE statements that must run on their fixture (the rest compare errnos). */
const ALTER_FLOOR = 0.5;
/** Generated DDL texts per mode set and server, for the digest check. */
const GENERATED_DDL = 100;
/** A DEFINER other than the oracle user: SET_USER_ID (8.0) or SET_ANY_DEFINER (8.4) is needed. */
const NO_DEFINER_PRIVILEGE = 1227;
/** Errors that mean a fixture the statement needs is missing: a failure, never a match. */
const MISSING_FIXTURE = new Set([1146, 1049, 1824]);

/** What a statement gave: its value, or the error number. */
type Outcome = { value: unknown; errno?: undefined } | { errno: number; value?: undefined };

/** Expressions this package accepts on purpose though the servers don't (none today): not evaluated. */
const LAX = new Set(
  ORACLE_ROWS.filter((row): row is ExprRow => "expr" in row && row.lax !== undefined).map((row) => row.expr),
);

/** Generated queries per mode set and server, for the digest and result checks. */
const GENERATED_QUERIES = 100;
/** Generated DML statements per mode set and server, for the digest and effect checks. */
const GENERATED_DML = 100;
/** Generated session statements per mode set and server, for the digest check. */
const GENERATED_SESSION = 100;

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
      // A window call's value depends on rows; a subquery that reads a table, on a table this check
      // doesn't bind: the result check runs those (query rows).
      case "windowCall":
        ok = false;
        return;
      case "aggregate":
        if (n.over !== undefined) ok = false;
        break;
    }
    const k = (node as { kind?: string }).kind;
    if (k === "tableQuery" || k === "table" || k === "derived" || k === "jsonTable") {
      ok = false;
      return;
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
