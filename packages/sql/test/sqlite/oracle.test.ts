// The SQLite engine oracle: sends every row of oracle-corpus.ts to SQLite 3.55
// (the official WASM build) and SQLite 3.39 (sql.js 1.8.0), both in-process,
// and pins their answers in acceptance.golden.json; probes every keyword in
// each recorded name position on both and pins the lists in
// engine-lists.golden.json (src/sqlite/engine-lists.ts is generated from it by
// scripts/sqlite-keywords.mjs).
//
// Skipped unless SQLITE_ORACLE=1, and the engines are imported only inside the
// suite, so `pnpm test` on Node 18 and 20 never loads them (the WASM build
// needs Node >= 22). Run it with `pnpm oracle:sqlite` (scripts/sqlite-oracle.mjs;
// `--update` regenerates the goldens). CI's sql-oracles workflow's sqlite job runs it
// without -u, so an answer that moved fails there. acceptance.test.ts holds the
// corpus to the goldens with no engine.
//
// Every row is prepared (`sqlite3_prepare_v3`, never stepped) against the
// fixture schema, statement by statement; the answer is the first statement
// that fails, classed from its message by oracle-classes.ts. A message no rule
// covers fails the run. A PRAGMA row gets a fresh connection (a flag pragma
// acts while it is prepared); the others share one per engine.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import config from "../../../../scripts/sqlite-oracle.json";
import { classify, type EngineName, type Refusal, type Status, statementKind } from "./oracle-classes";
import { type Answer, type GoldenEntry, kindOf, ORACLE_ROWS, type OracleRow, rowKey, textOf } from "./oracle-corpus";

/** The engine lists: every 3.55 keyword, and the ones each engine refuses in each recorded name position. */
export interface EngineLists {
  keywords: string[];
  refused: Record<Position, Record<EngineName, string[]>>;
}
export type Position = "column" | "alias";

/**
 * The probe for a keyword in each position, and whether the engine took the
 * word there. A bare alias counts only when the result column is named by it:
 * `select 1 isnull` prepares, but as a postfix operator, named `1 isnull`.
 */
export const POSITIONS: Record<
  Position,
  { probe: (word: string) => string; took: (columnName?: string, word?: string) => boolean }
> = {
  column: { probe: (word) => `create table z(${word} int)`, took: () => true },
  alias: { probe: (word) => `select 1 ${word}`, took: (name, word) => name === word },
};

const enabled = process.env.SQLITE_ORACLE === "1";
const schema = (file: string) => readFileSync(new URL(`./fixtures/${file}`, import.meta.url), "utf8");
const bytes = (text: string) => Buffer.byteLength(text);

/** One engine, opened on its fixture schema. */
interface Engine {
  name: EngineName;
  /** Prepares `sql` statement by statement on `db`: the first failure, or how many statements were read. */
  ask(sql: string, fresh: boolean): Omit<Answer, "status"> & { message?: string };
  /** Prepares one statement and gives its first result column's name; null when it fails. */
  columnName(sql: string): string | undefined | null;
  close(): void;
}

const openPrimary = async (): Promise<Engine & { keywords(): string[] }> => {
  const { default: init } = await import("@sqlite.org/sqlite-wasm");
  const sqlite3 = await init();
  const { capi, wasm } = sqlite3;
  const spec = config.engines["3.55"];
  expect(capi.sqlite3_libversion(), "3.55: sqlite3_libversion").toBe(spec.version);
  expect(capi.sqlite3_sourceid(), "3.55: sqlite3_sourceid").toBe(spec.sourceId);
  for (const option of spec.compileOptions) {
    expect(capi.sqlite3_compileoption_used(option), `3.55: compile option ${option}`).toBe(1);
  }
  const open = () => {
    const db = new sqlite3.oo1.DB(":memory:");
    // DQS=0 is compiled in; these keep it off if a later build changes the default.
    capi.sqlite3_db_config(db.pointer!, capi.SQLITE_DBCONFIG_DQS_DML, 0, 0);
    capi.sqlite3_db_config(db.pointer!, capi.SQLITE_DBCONFIG_DQS_DDL, 0, 0);
    db.exec(schema("schema.sql"));
    return db;
  };
  let shared = open();
  const ask = (sql: string, fresh: boolean) => {
    const db = fresh ? open() : shared;
    const stack = wasm.pstack.pointer;
    const [text, length] = wasm.allocCString(sql, true) as [number, number];
    try {
      const ppStmt = wasm.pstack.allocPtr() as number;
      const pzTail = wasm.pstack.allocPtr() as number;
      let at = text;
      let statements = 0;
      while (at < text + length) {
        const rc = capi.sqlite3_prepare_v3(db.pointer!, at, -1, 0, ppStmt, pzTail);
        const stmt = wasm.peekPtr(ppStmt);
        if (stmt) capi.sqlite3_finalize(stmt);
        if (rc !== 0) {
          const offset = capi.sqlite3_error_offset(db.pointer!);
          return {
            message: capi.sqlite3_errmsg(db.pointer!),
            offset: offset < 0 ? -1 : at - text + offset,
            ...(at > text && { at: at - text }),
            statements,
          };
        }
        if (stmt) statements++;
        const tail = wasm.peekPtr(pzTail) as number;
        if (tail <= at) break;
        at = tail;
      }
      return { statements };
    } finally {
      wasm.dealloc(text);
      wasm.pstack.restore(stack);
      if (fresh) db.close();
    }
  };
  const columnName = (sql: string) => {
    const stack = wasm.pstack.pointer;
    try {
      const ppStmt = wasm.pstack.allocPtr() as number;
      const rc = capi.sqlite3_prepare_v3(shared.pointer!, sql, -1, 0, ppStmt, null);
      const stmt = wasm.peekPtr(ppStmt);
      if (rc !== 0 || !stmt) return null;
      const name = capi.sqlite3_column_count(stmt) > 0 ? (capi.sqlite3_column_name(stmt, 0) ?? undefined) : undefined;
      capi.sqlite3_finalize(stmt);
      return name;
    } finally {
      wasm.pstack.restore(stack);
    }
  };
  const keywords = () => {
    const out: string[] = [];
    for (let i = 0; i < capi.sqlite3_keyword_count(); i++) {
      const stack = wasm.pstack.pointer;
      try {
        const pz = wasm.pstack.allocPtr() as number;
        const pn = wasm.pstack.allocPtr() as number;
        capi.sqlite3_keyword_name(i, pz, pn);
        out.push((wasm.cstrToJs(wasm.peekPtr(pz) as number) ?? "").slice(0, wasm.peek32(pn) as number));
      } finally {
        wasm.pstack.restore(stack);
      }
    }
    return out.sort();
  };
  return {
    name: "3.55",
    ask,
    columnName,
    keywords,
    close: () => {
      shared.close();
      shared = undefined as never;
    },
  };
};

const openFloor = async (): Promise<Engine> => {
  const { default: initSqlJs } = await import("sql.js");
  const SQL = await initSqlJs();
  const open = () => {
    const db = new SQL.Database();
    db.exec(schema("schema-floor.sql"));
    return db;
  };
  const version = open().exec("select sqlite_version()")[0]!.values[0]![0];
  expect(version, "3.39: sqlite_version()").toBe(config.engines["3.39"].version);
  const shared = open();
  return {
    name: "3.39",
    // sql.js's prepare ignores the tail; its statement iterator reads every statement, as prepare_v3's tail does.
    ask: (sql, fresh) => {
      const db = fresh ? open() : shared;
      const statements = db.iterateStatements(sql);
      let read = 0;
      try {
        for (const statement of statements) {
          read++;
          statement.free();
        }
        return { statements: read };
      } catch (error) {
        const at = bytes(sql) - bytes(statements.getRemainingSQL());
        return { message: (error as Error).message, ...(at > 0 && { at }), statements: read };
      } finally {
        if (fresh) db.close();
      }
    },
    columnName: (sql) => {
      try {
        const statement = shared.prepare(sql);
        const name = statement.getColumnNames()[0];
        statement.free();
        return name;
      } catch {
        return null;
      }
    },
    close: () => shared.close(),
  };
};

/** The class a row's answer resolves to, or why it can't be classed. */
const resolve = (
  row: OracleRow,
  engine: EngineName,
  sql: string,
  answer: { message?: string; at?: number },
): Status | string => {
  if (answer.message === undefined) return "accepted";
  const statement = Buffer.from(sql)
    .subarray(answer.at ?? 0)
    .toString();
  const kind = statementKind(statement);
  const found = classify(engine, kind, answer.message);
  if (found === undefined)
    return `${engine}: no rule in oracle-classes.ts for ${JSON.stringify(answer.message)} (${kind})`;
  if (found.classes.length === 1) return found.classes[0]!;
  const chosen: Status | undefined =
    "sql" in row ? (engine === "3.39" ? (row.v339?.expect ?? row.expect) : row.expect) : row.classes?.[engine];
  if (chosen === undefined || !found.classes.includes(chosen as Refusal)) {
    return `${engine}: ${JSON.stringify(answer.message)} (${kind}) is ambiguous (${found.classes.join(" or ")}); the row resolves it to ${chosen ?? "nothing"}`;
  }
  return chosen;
};

describe.skipIf(!enabled)("the SQLite engine oracle", () => {
  it("records each engine's answer for every corpus row", { timeout: 300_000 }, async () => {
    const primary = await openPrimary();
    const floor = await openFloor();
    try {
      const problems: string[] = [];
      const seen = new Set<string>();
      const golden: GoldenEntry[] = [];
      const counts: Record<string, number> = {};
      for (const row of ORACLE_ROWS) {
        const sql = textOf(row);
        const key = rowKey(kindOf(row), sql);
        if (seen.has(key)) problems.push(`Two corpus rows share ${key}`);
        seen.add(key);
        const fresh = statementKind(sql) === "pragma";
        const entry = { kind: kindOf(row), sql } as GoldenEntry;
        for (const engine of [primary, floor] as Engine[]) {
          const { offset, ...answer } = engine.ask(sql, fresh);
          const status = resolve(row, engine.name, sql, answer);
          if (!["accepted", "rejected", "check", "stopped", "invalid", "limit"].includes(status)) {
            problems.push(`${status}: row ${JSON.stringify(row.note)}`);
            continue;
          }
          entry[engine.name] = {
            status: status as Status,
            ...(answer.message !== undefined && { message: answer.message }),
            ...(engine.name === "3.55" && answer.message !== undefined && { offset }),
            ...(answer.at !== undefined && { at: answer.at }),
            statements: answer.statements,
          };
          counts[`${engine.name} ${status}`] = (counts[`${engine.name} ${status}`] ?? 0) + 1;
        }
        golden.push(entry);
      }
      console.log(`[sqlite oracle] ${ORACLE_ROWS.length} rows: ${JSON.stringify(counts)}`);

      const keywords = primary.keywords();
      const refused = {} as EngineLists["refused"];
      for (const [position, { probe, took }] of Object.entries(POSITIONS) as [
        Position,
        (typeof POSITIONS)[Position],
      ][]) {
        refused[position] = { "3.55": [], "3.39": [] };
        for (const engine of [primary, floor] as Engine[]) {
          for (const word of keywords) {
            const name = engine.columnName(probe(word.toLowerCase()));
            if (name === null || !took(name, word.toLowerCase())) refused[position][engine.name].push(word);
          }
        }
      }
      const lists: EngineLists = { keywords, refused };

      expect(problems).toEqual([]);
      await expect(`${JSON.stringify(golden, null, 2)}\n`).toMatchFileSnapshot("./acceptance.golden.json");
      await expect(`${JSON.stringify(lists, null, 2)}\n`).toMatchFileSnapshot("./engine-lists.golden.json");
    } finally {
      primary.close();
      floor.close();
    }
  });

  // Spike step 3 kept: an `invalid` answer must come after the parse. Inside a
  // view the engines read a SELECT without resolving it, so the same text as a
  // view body must prepare. A row with a parameter is skipped (views refuse
  // parameters themselves), as is a row of several statements.
  it("defers every `invalid` SELECT to after the parse", { timeout: 300_000 }, async () => {
    const primary = await openPrimary();
    const floor = await openFloor();
    try {
      const golden = new Map(
        (JSON.parse(readFileSync(new URL("./acceptance.golden.json", import.meta.url), "utf8")) as GoldenEntry[]).map(
          (entry) => [rowKey(entry.kind, entry.sql), entry],
        ),
      );
      const failures: string[] = [];
      let tried = 0;
      let skipped = 0;
      for (const row of ORACLE_ROWS) {
        const sql = textOf(row);
        const entry = golden.get(rowKey(kindOf(row), sql));
        if (entry === undefined || statementKind(sql) !== "select") continue;
        for (const engine of [primary, floor] as Engine[]) {
          const answer = entry[engine.name];
          if (answer.status !== "invalid") continue;
          if (/[?:@$#]/.test(sql.replace(/'[^']*'/g, "")) || answer.at !== undefined || /;\s*\S/.test(sql)) {
            skipped++;
            continue;
          }
          tried++;
          const wrapped = engine.ask(`CREATE TEMP VIEW oracle_probe AS ${sql}`, true);
          if (wrapped.message !== undefined) failures.push(`${engine.name} ${JSON.stringify(sql)}: ${wrapped.message}`);
        }
      }
      console.log(`[sqlite oracle] deferred ${tried} invalid SELECTs into a view (${skipped} skipped)`);
      expect(tried).toBeGreaterThan(0);
      expect(failures).toEqual([]);
    } finally {
      primary.close();
      floor.close();
    }
  });
});
