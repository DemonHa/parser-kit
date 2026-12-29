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
// covers fails the run. A row whose first statement is a PRAGMA gets a fresh
// connection (a flag pragma acts while it is prepared; session-rows.ts keeps
// a row's PRAGMA first, and session.test.ts holds it to that); the others
// share one per engine.
//
// The same run holds the expression grammar and printer to the engines'
// bytecode (`EXPLAIN`, every column but `addr`) and values (plan §3.3 checks
// 1 and 2): the parser groups each text as SQLite does (the text against its
// operands wrapped in parentheses by the parser's spans, over the operator-pair
// matrix and every parsed `expr` row but the depth rows, where the engine can
// explain it), the printed text compiles alike, and generated constant
// expressions evaluate alike. Check 3 (L4) runs each DDL row and its printed
// form and compares the schemas they build; check 1 for the session
// statements (L7) compiles each, and an EXPLAIN's statement, as its printed
// form; the PRAGMA read-back runs each PRAGMA row's pragmas and its printed
// form's on fresh connections and reads them back. Those, and check 2's
// constant SELECTs (on the shared connection, which they leave as it was),
// are the only steps that run statements.

import { readFileSync } from "node:fs";
import { stripSpans } from "@parser-kit/core";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { dump } from "../../../../scripts/sqlite-dump.mjs";
import config from "../../../../scripts/sqlite-oracle.json";
import { type CreateTrigger, isDmlStmt } from "../../src/sqlite/dml";
import { createSqliteGrammar, type Expr, type Statement } from "../../src/sqlite/grammar";
import { createSqlitePrinter } from "../../src/sqlite/print";
import { format } from "../../src/sqlite/print/format";
import type { Query } from "../../src/sqlite/select";
import { isSessionStmt } from "../../src/sqlite/session";
import { expression } from "./arbitraries";
import { comparableNames, comparableReturning } from "./column-names";
import { DML_ROWS, effectUnrunnable } from "./dml-rows";
import { classify, type EngineName, parsed, type Refusal, type Status, statementKind } from "./oracle-classes";
import {
  type Answer,
  dumpText,
  type ExprRow,
  type GoldenEntry,
  kindOf,
  ORACLE_ROWS,
  type OracleRow,
  rowKey,
  SPLIT_ROWS,
  type SplitEntry,
  type SplitStatement,
  splitKey,
  textOf,
} from "./oracle-corpus";
import { precedenceMatrix, wrapBySpans } from "./precedence-matrix";
import { defaultForm, normaliseType } from "./schema-normalise";
import { SESSION_ROWS } from "./session-rows";

/** The engine lists: every 3.55 keyword, and the ones each engine refuses in each recorded name position. */
export interface EngineLists {
  keywords: string[];
  refused: Record<Position, Record<EngineName, string[]>>;
}
export type Position =
  | "column"
  | "alias"
  | "expr"
  | "qualifier"
  | "member"
  | "function"
  | "collation"
  | "type"
  | "intable"
  | "head"
  | "altered"
  | "default"
  | "tableAlias"
  | "cte"
  | "window"
  | "windowBase"
  | "pragma_value"
  | "release";

/** What a probe prepared to: its first result column's name (null when it failed), and the engine's message. */
interface Probed {
  name: string | undefined | null;
  message: string | null;
}

/** Whether a probe failed in the tokenizer or the grammar (rather than preparing, or failing later). */
const refusedBySyntax = (p: Probed): boolean =>
  p.name === null && p.message !== null && /syntax error|^incomplete input$|^unrecognized token/.test(p.message);

/**
 * The probe for a keyword in each position, and whether the engine took the
 * word there, as a name in that position. A bare alias counts only when the
 * result column is named by it: `select 1 isnull` prepares, but as a postfix
 * operator, named `1 isnull`. The expression positions (L3) count a word when
 * the engine looked it up as that kind of name: `select null from t` prepares,
 * but as the NULL literal, while `select key from t` fails on `no such column:
 * key`.
 */
export const POSITIONS: Record<
  Position,
  { probe: (word: string) => string; took: (p: Probed, word: string) => boolean }
> = {
  column: { probe: (word) => `create table z(${word} int)`, took: (p) => p.name !== null },
  alias: { probe: (word) => `select 1 ${word}`, took: (p, word) => p.name === word },
  expr: { probe: (word) => `select ${word} from t`, took: (p, word) => p.message === `no such column: ${word}` },
  qualifier: {
    probe: (word) => `select ${word}.a from t`,
    took: (p, word) => p.message === `no such column: ${word}.a`,
  },
  member: { probe: (word) => `select t.${word} from t`, took: (p, word) => p.message === `no such column: t.${word}` },
  // Two arguments, so `not(1, 2)` and `distinct(1, 2)` read as row values (row value misused), not calls.
  function: {
    probe: (word) => `select ${word}(1, 2)`,
    took: (p, word) =>
      p.name !== null ||
      p.message === `no such function: ${word}` ||
      p.message === `wrong number of arguments to function ${word}()`,
  },
  collation: {
    probe: (word) => `select 1 collate ${word}`,
    took: (p, word) => p.name !== null || p.message === `no such collation sequence: ${word}`,
  },
  type: { probe: (word) => `select cast(1 as ${word})`, took: (p) => p.name !== null },
  intable: { probe: (word) => `select 1 in ${word}`, took: (p, word) => p.message === `no such table: ${word}` },
  // The DDL positions (L4), where the word is a name unless the grammar refuses it. The other DDL slots read
  // the `column` list (`parse.y`'s `nm`), types and collations the `type` and `collation` ones, sortlists `expr`.
  head: { probe: (word) => `create table ${word}(a)`, took: (p) => !refusedBySyntax(p) },
  altered: { probe: (word) => `alter table t add ${word}`, took: (p) => !refusedBySyntax(p) },
  // NULL and CURRENT_* prepare here as literals, not words: keywords.ts adds them to the printer's set by hand.
  default: { probe: (word) => `create table z(a default ${word})`, took: (p) => !refusedBySyntax(p) },
  // The query positions (L5). A word the tokenizer reads as a keyword there (WINDOW before a name and AS,
  // OVER after `)`) is refused by syntax too, so these lists also say what the tokenizer counts as a name.
  tableAlias: { probe: (word) => `select * from t ${word} where 1`, took: (p) => !refusedBySyntax(p) },
  cte: { probe: (word) => `with ${word} as (select 1) select 1`, took: (p) => !refusedBySyntax(p) },
  window: { probe: (word) => `select 1 from t window ${word} as ()`, took: (p) => !refusedBySyntax(p) },
  windowBase: { probe: (word) => `select count(*) over (${word}) from t`, took: (p) => !refusedBySyntax(p) },
  // The session positions (L7). Every other session slot reads the `column` list (`nm`), and ATTACH's and
  // DETACH's expressions the `expr` one. `x` is no pragma, so SQLite ignores it and prepares nothing.
  pragma_value: { probe: (word) => `pragma x = ${word}`, took: (p) => !refusedBySyntax(p) },
  release: { probe: (word) => `release ${word}`, took: (p) => !refusedBySyntax(p) },
};

const enabled = process.env.SQLITE_ORACLE === "1";
const schema = (file: string) => readFileSync(new URL(`./fixtures/${file}`, import.meta.url), "utf8");
const bytes = (text: string) => Buffer.byteLength(text);

/** One engine, opened on its fixture schema. */
interface Engine {
  name: EngineName;
  /** Prepares `sql` statement by statement on `db`: the first failure, or how many statements were read. */
  ask(sql: string, fresh: boolean): Omit<Answer, "status"> & { message?: string };
  /** Prepares one statement and gives its first result column's name (null when it fails) and its error message. */
  probe(sql: string): Probed;
  /** `EXPLAIN sql` on the shared connection: every row but its `addr`, as JSON, or the error's message. */
  explain(sql: string): { program: string } | { error: string };
  /** Every result-column name of `sql`, prepared (never stepped) on the shared connection, or the error's message. */
  columns(sql: string): { names: string[] } | { error: string };
  /** Runs `sql` on the shared connection and gives its first row as JSON, or the error's message. */
  evaluate(sql: string): string;
  /** A fresh connection on the fixture schema, for the statements check 3, check 1 and the read-back run. */
  scratch(): Scratch;
  close(): void;
}

/** A fresh connection that runs statements (check 3, the session statements' check 1, the read-back). */
interface Scratch {
  /** Runs `sql` (statements and all): null, or the error's message. */
  run(sql: string): string | null;
  /** Every row of a query, as arrays. Throws on an error. */
  rows(sql: string): unknown[][];
  close(): void;
}

const openPrimary = async (): Promise<
  Engine & { keywords(): string[]; complete(sql: string): boolean; tail(sql: string): number | undefined }
> => {
  const { default: init } = await import("@sqlite.org/sqlite-wasm");
  const sqlite3 = await init();
  // The oo1 API warns on every failed step; the oracle's expected run-time errors (checks 2 and 3) are its own.
  sqlite3.config.warn = () => {};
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
  const probe = (sql: string): Probed => {
    const stack = wasm.pstack.pointer;
    try {
      const ppStmt = wasm.pstack.allocPtr() as number;
      const rc = capi.sqlite3_prepare_v3(shared.pointer!, sql, -1, 0, ppStmt, null);
      const stmt = wasm.peekPtr(ppStmt);
      if (rc !== 0 || !stmt) {
        if (stmt) capi.sqlite3_finalize(stmt);
        return { name: null, message: rc !== 0 ? capi.sqlite3_errmsg(shared.pointer!) : null };
      }
      const name = capi.sqlite3_column_count(stmt) > 0 ? (capi.sqlite3_column_name(stmt, 0) ?? undefined) : undefined;
      capi.sqlite3_finalize(stmt);
      return { name, message: null };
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
  const columns = (sql: string): { names: string[] } | { error: string } => {
    const stack = wasm.pstack.pointer;
    try {
      const ppStmt = wasm.pstack.allocPtr() as number;
      const rc = capi.sqlite3_prepare_v3(shared.pointer!, sql, -1, 0, ppStmt, null);
      const stmt = wasm.peekPtr(ppStmt);
      if (rc !== 0 || !stmt) {
        if (stmt) capi.sqlite3_finalize(stmt);
        return { error: rc !== 0 ? capi.sqlite3_errmsg(shared.pointer!) : "no statement" };
      }
      const names: string[] = [];
      for (let i = 0; i < capi.sqlite3_column_count(stmt); i++) names.push(capi.sqlite3_column_name(stmt, i) ?? "");
      capi.sqlite3_finalize(stmt);
      return { names };
    } finally {
      wasm.pstack.restore(stack);
    }
  };
  return {
    name: "3.55",
    ask,
    probe,
    columns,
    explain: (sql) => {
      try {
        const rows = shared.exec({ sql: `EXPLAIN ${sql}`, rowMode: "array", returnValue: "resultRows" }) as unknown[][];
        return { program: JSON.stringify(rows.map((row) => row.slice(1))) };
      } catch (error) {
        return { error: (error as Error).message };
      }
    },
    evaluate: (sql) => {
      try {
        const rows = shared.exec({ sql, rowMode: "array", returnValue: "resultRows" }) as unknown[][];
        return JSON.stringify(rows[0], (_, value) => (typeof value === "bigint" ? `${value}n` : value));
      } catch (error) {
        return `error: ${(error as Error).message}`;
      }
    },
    keywords,
    complete: (sql) => capi.sqlite3_complete(sql) === 1,
    // Where `sqlite3_prepare_v3` stops reading `sql` (its tail, UTF-8 bytes), when it prepares the first statement.
    tail: (sql) => {
      const stack = wasm.pstack.pointer;
      const [text] = wasm.allocCString(sql, true) as [number, number];
      try {
        const ppStmt = wasm.pstack.allocPtr() as number;
        const pzTail = wasm.pstack.allocPtr() as number;
        const rc = capi.sqlite3_prepare_v3(shared.pointer!, text, -1, 0, ppStmt, pzTail);
        const stmt = wasm.peekPtr(ppStmt);
        if (stmt) capi.sqlite3_finalize(stmt);
        return rc === 0 ? (wasm.peekPtr(pzTail) as number) - text : undefined;
      } finally {
        wasm.dealloc(text);
        wasm.pstack.restore(stack);
      }
    },
    scratch: () => {
      const db = open();
      return {
        run: (sql) => {
          try {
            db.exec(sql);
            return null;
          } catch (error) {
            return (error as Error).message.replace(/^SQLITE_\w+: sqlite3 result code \d+: /, "");
          }
        },
        rows: (sql) => db.exec({ sql, rowMode: "array", returnValue: "resultRows" }) as unknown[][],
        close: () => db.close(),
      };
    },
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
    probe: (sql) => {
      try {
        const statement = shared.prepare(sql);
        const name = statement.getColumnNames()[0];
        statement.free();
        return { name, message: null };
      } catch (error) {
        return { name: null, message: (error as Error).message };
      }
    },
    columns: (sql) => {
      try {
        const statement = shared.prepare(sql);
        const names = statement.getColumnNames();
        statement.free();
        return { names };
      } catch (error) {
        return { error: (error as Error).message };
      }
    },
    explain: (sql) => {
      try {
        const rows = shared.exec(`EXPLAIN ${sql}`)[0]?.values ?? [];
        return { program: JSON.stringify(rows.map((row) => row.slice(1))) };
      } catch (error) {
        return { error: (error as Error).message };
      }
    },
    evaluate: (sql) => {
      try {
        return JSON.stringify(shared.exec(sql)[0]?.values[0]);
      } catch (error) {
        return `error: ${(error as Error).message}`;
      }
    },
    scratch: () => {
      const db = open();
      return {
        run: (sql) => {
          try {
            db.exec(sql);
            return null;
          } catch (error) {
            return (error as Error).message;
          }
        },
        rows: (sql) => db.exec(sql)[0]?.values ?? [],
        close: () => db.close(),
      };
    },
    close: () => shared.close(),
  };
};

// --- scripts: SQLite's own split ---

/** tokenize.c's whitespace and comments, from `at`: where the next token starts. A \v counts only inside a run another whitespace character began. */
const skipBlank = (text: string, from: number): number => {
  let at = from;
  for (;;) {
    if (/[ \t\n\f\r]/.test(text[at] ?? "") || (text[at] === "\v" && at > from && /[ \t\n\f\r\v]/.test(text[at - 1]!)))
      at++;
    else if (text.startsWith("--", at)) {
      const lf = text.indexOf("\n", at);
      at = lf < 0 ? text.length : lf + 1;
    } else if (text.startsWith("/*", at)) {
      const close = text.indexOf("*/", at + 2);
      at = close < 0 ? text.length : close + 2;
    } else return at;
  }
};

/**
 * `text`'s statements as SQLite itself splits them, with no code of this
 * package's. From each statement's start (past whitespace and comments),
 * `sqlite3_prepare_v3`'s tail ends it where 3.55 prepares it; where it refuses
 * the statement, the first `;` where 3.55's `sqlite3_complete` calls the text
 * complete ends it, as the CLI cuts its input before preparing. With neither,
 * the rest is the last statement (`rest`). Empty statements (`;`) are left out.
 * UTF-16 ranges, the start at the first token, the end after the `;`.
 */
const engineSplit = (
  text: string,
  engine: { complete(sql: string): boolean; tail(sql: string): number | undefined },
): { range: [number, number]; rest?: true }[] => {
  const out: { range: [number, number]; rest?: true }[] = [];
  let start = skipBlank(text, 0);
  while (start < text.length) {
    const rest = text.slice(start);
    const tail = engine.tail(rest);
    let end = tail === undefined ? -1 : start + Buffer.from(rest).subarray(0, tail).toString().length;
    if (end <= start) {
      end = -1;
      for (let k = text.indexOf(";", start); k >= 0; k = text.indexOf(";", k + 1)) {
        if (engine.complete(text.slice(start, k + 1))) {
          end = k + 1;
          break;
        }
      }
    }
    if (end < 0) {
      out.push({ range: [start, text.length], rest: true });
      break;
    }
    // prepare's tail stops after the statement's `;` or, for the last one, at the end of the text.
    const statement = text.slice(start, end);
    if (/[^\s;]/.test(statement.replace(/--[^\n]*(\n|$)|\/\*[\s\S]*?(\*\/|$)/g, ""))) {
      // prepare skips empty statements before one: the statement starts at its first token.
      let first = start;
      while (text[first] === ";") first = skipBlank(text, first + 1);
      const trimmed = statement.endsWith(";") ? end : start + statement.trimEnd().length;
      out.push(
        statement.endsWith(";") || tail !== undefined
          ? { range: [first, trimmed] }
          : { range: [first, trimmed], rest: true },
      );
    }
    start = skipBlank(text, end);
  }
  return out;
};

const byteRange = (text: string, [from, to]: [number, number]): [number, number] => [
  bytes(text.slice(0, from)),
  bytes(text.slice(0, to)),
];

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

      // The `script` and `dump` rows (L8), after every other entry.
      const splits: SplitEntry[] = [];
      const splitCounts: Record<string, number> = {};
      for (const row of SPLIT_ROWS) {
        const key = splitKey(row);
        if (seen.has(key)) problems.push(`Two corpus rows share ${key}`);
        seen.add(key);
        if ("dump" in row) {
          const text = dumpText(row.dump);
          const split = engineSplit(text, primary).map(({ range, rest }) => ({
            range: byteRange(text, range),
            ...(rest && { rest }),
          }));
          splits.push({ kind: "dump", sql: row.dump, split });
          continue;
        }
        const text = row.script;
        const split: SplitStatement[] = [];
        for (const { range, rest } of engineSplit(text, primary)) {
          const statement = text.slice(...range);
          const one: SplitStatement = { range: byteRange(text, range), ...(rest && { rest }) };
          for (const engine of [primary, floor] as Engine[]) {
            const { offset, ...answer } = engine.ask(statement, statementKind(statement) === "pragma");
            let status: Status = "accepted";
            if (answer.message !== undefined) {
              const found = classify(engine.name, statementKind(statement), answer.message);
              if (found === undefined || found.classes.length !== 1) {
                problems.push(
                  `${engine.name}: ${JSON.stringify(answer.message)} has ${found === undefined ? "no rule" : "several classes"} in a script row: ${JSON.stringify(row.note)}`,
                );
                continue;
              }
              status = found.classes[0]!;
            }
            if (status === "stopped" || status === "limit") {
              problems.push(
                `${engine.name}: a script row gets ${status}, which the parser doesn't mirror: ${row.note}`,
              );
            }
            one[engine.name] = {
              status,
              ...(answer.message !== undefined && { message: answer.message }),
              ...(engine.name === "3.55" && answer.message !== undefined && { offset }),
              ...(answer.at !== undefined && { at: answer.at }),
              statements: answer.statements,
            };
            splitCounts[`${engine.name} ${status}`] = (splitCounts[`${engine.name} ${status}`] ?? 0) + 1;
          }
          split.push(one);
        }
        const complete: boolean[] = [];
        for (let k = text.indexOf(";"); k >= 0; k = text.indexOf(";", k + 1)) {
          complete.push(primary.complete(text.slice(0, k + 1)));
        }
        complete.push(primary.complete(text));
        splits.push({ kind: "script", sql: text, split, complete });
      }
      console.log(
        `[sqlite oracle] ${SPLIT_ROWS.length} script and dump rows: ${JSON.stringify(splitCounts)} (script statements)`,
      );

      const keywords = primary.keywords();
      const refused = {} as EngineLists["refused"];
      for (const [position, { probe, took }] of Object.entries(POSITIONS) as [
        Position,
        (typeof POSITIONS)[Position],
      ][]) {
        refused[position] = { "3.55": [], "3.39": [] };
        for (const engine of [primary, floor] as Engine[]) {
          for (const word of keywords) {
            const lower = word.toLowerCase();
            if (!took(engine.probe(probe(lower)), lower)) refused[position][engine.name].push(word);
          }
        }
      }
      const lists: EngineLists = { keywords, refused };

      expect(problems).toEqual([]);
      await expect(`${JSON.stringify([...golden, ...splits], null, 2)}\n`).toMatchFileSnapshot(
        "./acceptance.golden.json",
      );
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

  // Checks 1 and 2 for expressions, by bytecode. A mismatch names the text,
  // the engine and the form that compiled differently.
  it("groups and prints every expression as the engines do", { timeout: 300_000 }, async () => {
    const primary = await openPrimary();
    const floor = await openFloor();
    try {
      const grammar = createSqliteGrammar().expression;
      const printer = createSqlitePrinter();
      const golden = new Map(
        (JSON.parse(readFileSync(new URL("./acceptance.golden.json", import.meta.url), "utf8")) as GoldenEntry[]).map(
          (entry) => [rowKey(entry.kind, entry.sql), entry],
        ),
      );
      const failures: string[] = [];
      const counts = { matrix: 0, rows: 0, skipped: 0, regexp: 0 };
      const regexpPairs = new Set<string>();
      const cut = (text: string) => (text.length > 200 ? `${text.slice(0, 200)}…` : text);
      /** Compares `x` with its wrapped and printed forms on `engine`; false when the engine can't explain `x`. */
      const check = (engine: Engine, x: string, tree: Expr): boolean => {
        const select = (e: string) => `SELECT ${e}\nFROM t`;
        const source = engine.explain(select(x));
        if ("error" in source) return false;
        const forms = {
          grouping: wrapBySpans(x, tree, engine.name === "3.55"),
          "printed, width 80": printer.expr(tree, { width: 80 }),
          "printed, width 1": printer.expr(tree, { width: 1 }),
        };
        for (const [form, text] of Object.entries(forms)) {
          const other = engine.explain(select(text));
          if ("error" in other || other.program !== source.program) {
            failures.push(`${engine.name}, ${form}: ${JSON.stringify(cut(x))} against ${JSON.stringify(cut(text))}`);
          }
        }
        return true;
      };
      for (const { pair, text } of precedenceMatrix()) {
        const tree = grammar.parse(text);
        for (const engine of [primary, floor] as Engine[]) {
          if (check(engine, text, tree)) counts.matrix++;
          // 3.39 has no regexp(), so it can't explain REGEXP; 3.55 resolves it under EXPLAIN.
          else if (engine.name === "3.39" && /REGEXP/.test(text)) {
            counts.regexp++;
            regexpPairs.add(pair);
          } else failures.push(`${engine.name} can't explain the matrix text ${JSON.stringify(text)} (${pair})`);
        }
      }
      // The depth rows are left out: wrapping each of hundreds of levels nests past 3.39's parser stack.
      const rows = ORACLE_ROWS.filter(
        (row): row is ExprRow => "expr" in row && row.expect === "accepted" && !/^(lax: limit; )?depth:/.test(row.note),
      );
      for (const row of rows) {
        const tree = grammar.parse(row.expr);
        const entry = golden.get(rowKey(kindOf(row), textOf(row)));
        for (const engine of [primary, floor] as Engine[]) {
          // A row the engine refused, or can't compile over `t` (no such column or function, misuse), is skipped and counted.
          if (entry?.[engine.name].status === "accepted" && check(engine, row.expr, tree)) counts.rows++;
          else counts.skipped++;
        }
      }
      console.log(`[sqlite oracle] bytecode: ${JSON.stringify(counts)}`);
      console.log(`[sqlite oracle] not explained on 3.39 (no regexp()): ${[...regexpPairs].join("; ")}`);
      expect(failures).toEqual([]);
      expect(counts.matrix).toBeGreaterThan(4000);
      expect(counts.rows).toBeGreaterThan(300);
    } finally {
      primary.close();
      floor.close();
    }
  });

  // Check 2 (plan §3.3): generated constant expressions and their printed forms evaluate alike.
  it("evaluates generated constants and their printed forms alike", { timeout: 300_000 }, async () => {
    const primary = await openPrimary();
    const floor = await openFloor();
    try {
      const grammar = createSqliteGrammar().expression;
      const printer = createSqlitePrinter();
      const texts = fc.sample(expression({ constants: true }), { numRuns: 3000, seed: 20261229 });
      const failures: string[] = [];
      const counts = { "3.55": 0, "3.39": 0, skipped: 0 };
      for (const x of texts) {
        const printed = printer.expr(grammar.parse(x), { width: 80 });
        for (const engine of [primary, floor] as Engine[]) {
          // 3.39 has no digit separators and no ORDER BY in a call: both forms would only fail alike.
          if (engine.name === "3.39" && (/\d_\d/.test(x) || / ORDER BY /.test(x))) {
            counts.skipped++;
            continue;
          }
          const value = (e: string) => engine.evaluate(`SELECT quote(${e}), typeof(${e})`);
          const before = value(x);
          const after = value(printed);
          if (before !== after) failures.push(`${engine.name}: ${x} = ${before}, printed ${printed} = ${after}`);
          counts[engine.name]++;
        }
      }
      console.log(`[sqlite oracle] evaluated: ${JSON.stringify(counts)}`);
      expect(failures).toEqual([]);
    } finally {
      primary.close();
      floor.close();
    }
  });

  // Check 1 (plan §3.3) for queries: every accepted query row and its printed form (widths 80 and 1) compile to the
  // same program on each engine that accepted it, and name their result columns alike where the names can't depend
  // on spelling (column-names.ts). A mismatch names the text, the engine and the printed form.
  it("compiles every query and its printed form alike", { timeout: 300_000 }, async () => {
    const primary = await openPrimary();
    const floor = await openFloor();
    try {
      const statements = createSqliteGrammar().statements;
      const printer = createSqlitePrinter();
      const golden = new Map(
        (JSON.parse(readFileSync(new URL("./acceptance.golden.json", import.meta.url), "utf8")) as GoldenEntry[]).map(
          (entry) => [rowKey(entry.kind, entry.sql), entry],
        ),
      );
      const failures: string[] = [];
      const counts = { compared: 0, namesCompared: 0, notAccepted: 0, unexplained: 0, unprinted: 0 };
      for (const row of ORACLE_ROWS) {
        if (!("stmt" in row) || row.expect !== "accepted") continue;
        const tree = statements.parse(row.stmt);
        if (tree.length !== 1 || tree[0]!.kind !== "select") continue;
        if (row.unprinted !== undefined) {
          counts.unprinted++;
          continue;
        }
        const query = tree[0].query;
        const entry = golden.get(rowKey("stmt", row.stmt))!;
        for (const engine of [primary, floor] as Engine[]) {
          if (entry[engine.name].status !== "accepted") {
            counts.notAccepted++;
            continue;
          }
          const source = engine.explain(row.stmt);
          const sourceNames = engine.columns(row.stmt);
          if ("error" in source || "error" in sourceNames) {
            counts.unexplained++;
            continue;
          }
          for (const width of [80, 1]) {
            const printed = printer.stmt(tree[0], { width });
            const where = `${engine.name}, width ${width}: ${JSON.stringify(row.stmt)} printed ${JSON.stringify(printed)}`;
            const other = engine.explain(printed);
            if ("error" in other) failures.push(`${where}: ${other.error}`);
            else if (other.program !== source.program) failures.push(`${where}: the programs differ`);
            const otherNames = engine.columns(printed);
            if ("error" in otherNames) continue;
            const a = comparableNames(query, sourceNames.names);
            const b = comparableNames(query, otherNames.names);
            if (JSON.stringify(a) !== JSON.stringify(b)) {
              failures.push(`${where}: the column names differ: ${JSON.stringify(a)} against ${JSON.stringify(b)}`);
            }
            if (a.some((n) => n !== null)) counts.namesCompared++;
          }
          counts.compared++;
        }
      }
      console.log(`[sqlite oracle] queries by bytecode: ${JSON.stringify(counts)}`);
      expect(failures).toEqual([]);
      expect(counts.compared).toBeGreaterThan(400);
    } finally {
      primary.close();
      floor.close();
    }
  });

  // Check 1 for DML (L6): every accepted INSERT, REPLACE, UPDATE and DELETE row (WITH before one included) and its
  // printed form (widths 80 and 1) compile to the same program on each engine that accepted it, on the shared
  // connection, and RETURNING names its columns alike where the names can't depend on spelling.
  it("compiles every DML statement and its printed form alike", { timeout: 300_000 }, async () => {
    const primary = await openPrimary();
    const floor = await openFloor();
    try {
      const statements = createSqliteGrammar().statements;
      const printer = createSqlitePrinter();
      const golden = goldenEntries();
      const failures: string[] = [];
      const counts = { compared: 0, namesCompared: 0, notAccepted: 0, unexplained: 0 };
      for (const row of ORACLE_ROWS) {
        if (!("stmt" in row) || row.expect !== "accepted" || row.unprinted !== undefined) continue;
        const tree = statements.parse(row.stmt);
        const stmt = tree[0]!;
        if (tree.length !== 1 || !(stmt.kind === "insert" || stmt.kind === "update" || stmt.kind === "delete"))
          continue;
        const entry = golden.get(rowKey("stmt", row.stmt))!;
        for (const engine of [primary, floor] as Engine[]) {
          if (entry[engine.name].status !== "accepted") {
            counts.notAccepted++;
            continue;
          }
          const source = engine.explain(row.stmt);
          const sourceNames = engine.columns(row.stmt);
          if ("error" in source || "error" in sourceNames) {
            counts.unexplained++;
            continue;
          }
          for (const width of [80, 1]) {
            const printed = printer.stmt(stmt, { width });
            const where = `${engine.name}, width ${width}: ${JSON.stringify(row.stmt)} printed ${JSON.stringify(printed)}`;
            const other = engine.explain(printed);
            if ("error" in other) failures.push(`${where}: ${other.error}`);
            else if (other.program !== source.program) failures.push(`${where}: the programs differ`);
            const otherNames = engine.columns(printed);
            if (stmt.returning === undefined || "error" in otherNames) continue;
            const a = comparableReturning(stmt.returning, sourceNames.names);
            const b = comparableReturning(stmt.returning, otherNames.names);
            if (JSON.stringify(a) !== JSON.stringify(b)) {
              failures.push(`${where}: the RETURNING names differ: ${JSON.stringify(a)} against ${JSON.stringify(b)}`);
            }
            if (a.some((n) => n !== null)) counts.namesCompared++;
          }
          counts.compared++;
        }
      }
      console.log(`[sqlite oracle] DML by bytecode: ${JSON.stringify(counts)}`);
      expect(failures).toEqual([]);
      // Every accepted DML row, on each engine that accepted it: a routing slip that drops them fails here.
      expect(counts.compared).toBeGreaterThan(350);
    } finally {
      primary.close();
      floor.close();
    }
  });

  // The effect check (L6, after MySQL's M6a): every accepted INSERT, REPLACE, UPDATE and DELETE hand row runs,
  // as written and as printed (widths 80 and 1), each on a fresh connection on the fixture schema and the rows of
  // fixtures/data.sql, on each engine that accepted it. Each form must fail alike, or change the same number of
  // rows, return the same RETURNING rows and leave every table with the same rows.
  it("leaves the same tables after every DML row and its printed form", { timeout: 300_000 }, async () => {
    const primary = await openPrimary();
    const floor = await openFloor();
    try {
      const statements = createSqliteGrammar().statements;
      const printer = createSqlitePrinter();
      const golden = goldenEntries();
      const failures: string[] = [];
      const counts = { compared: 0, byError: 0, notAccepted: 0, unrunnable: 0, runnable: 0, primary: 0 };
      for (const row of DML_ROWS) {
        if (row.expect !== "accepted" || row.note.startsWith("dml name probe:")) continue;
        const tree = statements.parse(row.stmt);
        const stmt = tree[0]!;
        if (!(stmt.kind === "insert" || stmt.kind === "update" || stmt.kind === "delete")) continue;
        const entry = golden.get(rowKey("stmt", row.stmt))!;
        // Runnable: 3.55 prepares it (an `invalid` row fails before it runs).
        if (entry["3.55"].status === "accepted") counts.runnable++;
        if (effectUnrunnable(row.stmt) !== null) {
          counts.unrunnable++;
          continue;
        }
        for (const engine of [primary, floor] as Engine[]) {
          if (entry[engine.name].status !== "accepted") {
            counts.notAccepted++;
            continue;
          }
          const source = effectOf(engine, row.stmt);
          for (const width of [80, 1]) {
            const printed = printer.stmt(stmt, { width });
            const other = effectOf(engine, printed);
            if (other !== source) {
              failures.push(
                `${engine.name}, width ${width}: ${JSON.stringify(row.stmt)} printed ${JSON.stringify(printed)}\n  ${source}\n  against\n  ${other}`,
              );
            }
          }
          if (source.startsWith('{"error"')) counts.byError++;
          else counts.compared++;
          if (engine === primary) counts.primary++;
        }
      }
      console.log(`[sqlite oracle] DML effects: ${JSON.stringify(counts)}`);
      expect(failures).toEqual([]);
      // At least 80% of the runnable hand rows compared on 3.55, and most of them by their tables.
      expect(counts.primary).toBeGreaterThan(counts.runnable * 0.8);
      expect(counts.compared).toBeGreaterThan(180);
    } finally {
      primary.close();
      floor.close();
    }
  });

  // The trigger check (plan §3.3, L6): every accepted CREATE TRIGGER hand row (and the statement under an
  // EXPLAIN of one), as written and as printed (widths 80 and 1), is created in a fresh database on the fixture
  // schema and data.sql, on each engine that accepted it. Then: the same schema row (from the schema the trigger
  // lands in), its stored text parsing to the source's tree (TEMP, IF NOT EXISTS and the name's schema aside:
  // sqlite3FinishTrigger stores `CREATE TRIGGER` and the text from the unqualified name on), the same program for
  // a statement that fires it (`EXPLAIN`, without `addr`, without `Trace` rows' `p4`, which hold the step's text,
  // and with virtual-table addresses masked), and the same error or tables after running it.
  it("fires every trigger as its printed form does", { timeout: 300_000 }, async () => {
    const primary = await openPrimary();
    const floor = await openFloor();
    try {
      const statements = createSqliteGrammar().statements;
      const printer = createSqlitePrinter();
      const golden = goldenEntries();
      const failures: string[] = [];
      const counts = { fired: 0, createError: 0, notAccepted: 0, noFiring: 0 };
      const rows = [
        ...DML_ROWS.filter((row) => !row.note.startsWith("dml name probe:")),
        ...SESSION_ROWS.filter((row) => /^explain create trigger/i.test(row.stmt)),
      ];
      for (const row of rows) {
        if (row.expect !== "accepted") continue;
        const tree = statements.parse(row.stmt);
        if (tree.length !== 1) continue;
        const outer = tree[0]!;
        const stmt = outer.kind === "explain" ? outer.stmt : outer;
        if (stmt.kind !== "createTrigger") continue;
        const text = outer.kind === "explain" ? slice(row.stmt, stmt.span) : row.stmt;
        const firing = firingStatement(stmt);
        if (firing === null) {
          counts.noFiring++;
          continue;
        }
        const entry = golden.get(rowKey("stmt", row.stmt))!;
        const expected = storedForm(stmt);
        for (const engine of [primary, floor] as Engine[]) {
          if (entry[engine.name].status !== "accepted") {
            counts.notAccepted++;
            continue;
          }
          const source = triggerEffect(engine, text, firing, expected);
          for (const width of [80, 1]) {
            const printed = printer.stmt(stmt, { width });
            const other = triggerEffect(engine, printed, firing, expected);
            if (other !== source) {
              failures.push(
                `${engine.name}, width ${width}: ${JSON.stringify(text)} printed ${JSON.stringify(printed)}\n  ${source}\n  against\n  ${other}`,
              );
            }
          }
          if (source.includes('"stored":"differs')) failures.push(`${engine.name}: ${JSON.stringify(text)}: ${source}`);
          if (source.startsWith('{"create"')) counts.createError++;
          else counts.fired++;
        }
      }
      console.log(`[sqlite oracle] triggers fired: ${JSON.stringify(counts)}`);
      expect(failures).toEqual([]);
      expect(counts.fired).toBeGreaterThan(120);
    } finally {
      primary.close();
      floor.close();
    }
  });

  // Check 3 (plan §3.3): every accepted DDL row and its printed form (widths 80 and 1) build the same schema,
  // each run in a fresh database on the fixture schema. A run-time error (an unknown module, a STORED column
  // added) must be the same for both forms.
  it("builds the same schema from every DDL row and its printed form", { timeout: 300_000 }, async () => {
    const primary = await openPrimary();
    const floor = await openFloor();
    try {
      const statements = createSqliteGrammar().statements;
      const printer = createSqlitePrinter();
      const golden = new Map(
        (JSON.parse(readFileSync(new URL("./acceptance.golden.json", import.meta.url), "utf8")) as GoldenEntry[]).map(
          (entry) => [rowKey(entry.kind, entry.sql), entry],
        ),
      );
      const failures: string[] = [];
      const counts = { schema: 0, error: 0, notAccepted: 0, unprinted: 0, session: 0, dml: 0 };
      const errors = new Map<string, number>();
      for (const row of ORACLE_ROWS) {
        if (!("stmt" in row) || row.expect !== "accepted") continue;
        if (row.unprinted !== undefined) {
          counts.unprinted++;
          continue;
        }
        const trees = statements.parse(row.stmt);
        // Check 3 is for DDL (by the tree's kind: the text's kind strips EXPLAIN). An EXPLAIN of one DDL
        // statement runs nothing, so its statement is checked here on its own; other session statements are
        // check 1's (and the PRAGMA read-back's).
        const inner = ddlOf(trees);
        if (inner === null) {
          if (trees.some((s) => isDmlStmt(s.kind === "explain" ? s.stmt : s))) counts.dml++;
          else counts.session++;
          continue;
        }
        const tree = inner.tree;
        const text = inner.text(row.stmt);
        // Check 3 runs DDL only: a query here (or under EXPLAIN) would be stepped; check 1 holds queries, by bytecode.
        if (tree.some((stmt) => stmt.kind === "select")) continue;
        const ctas = new Map(
          tree.flatMap((stmt) =>
            stmt.kind === "createTableAs"
              ? [[stmt.name.parts[stmt.name.parts.length - 1]!.toLowerCase(), stmt.query] as const]
              : [],
          ),
        );
        const entry = golden.get(rowKey("stmt", row.stmt))!;
        for (const engine of [primary, floor] as Engine[]) {
          if (entry[engine.name].status !== "accepted") {
            counts.notAccepted++;
            continue;
          }
          const source = engine.scratch();
          try {
            const sourceError = source.run(text);
            const expected = sourceError === null ? describeSchema(source, ctas) : null;
            let byError = sourceError !== null;
            for (const width of [80, 1]) {
              const printed = printer.statements(tree, { width });
              const other = engine.scratch();
              try {
                const printedError = other.run(printed);
                const where = `${engine.name}, width ${width}: ${JSON.stringify(text)} printed ${JSON.stringify(printed)}`;
                if (sourceError !== null || printedError !== null) {
                  if (sourceError !== printedError) {
                    failures.push(
                      `${where}: ran with ${JSON.stringify(sourceError)}, printed ${JSON.stringify(printedError)}`,
                    );
                  }
                  byError = true;
                  continue;
                }
                const got = describeSchema(other, ctas);
                for (const problem of got.problems) failures.push(`${where}: ${problem}`);
                if (got.text !== expected!.text)
                  failures.push(`${where}: the schemas differ\n${diffLines(expected!.text, got.text)}`);
              } finally {
                other.close();
              }
            }
            for (const problem of expected?.problems ?? [])
              failures.push(`${engine.name} ${JSON.stringify(text)}: ${problem}`);
            if (byError) {
              counts.error++;
              const reason = `${engine.name}: ${sourceError ?? "the printed form failed"}`;
              errors.set(reason, (errors.get(reason) ?? 0) + 1);
            } else counts.schema++;
          } finally {
            source.close();
          }
        }
      }
      console.log(`[sqlite oracle] schemas: ${JSON.stringify(counts)}`);
      console.log(`[sqlite oracle] compared by their run-time error: ${JSON.stringify(Object.fromEntries(errors))}`);
      expect(failures).toEqual([]);
      expect(counts.schema).toBeGreaterThan(200);
      // DROP TRIGGER (L6) holds no query, so it is check 3's; the DML and CREATE TRIGGER rows aren't.
      expect(counts.dml).toBeGreaterThan(300);
    } finally {
      primary.close();
      floor.close();
    }
  });

  // Check 1 for the session statements (L7, plan §3.3): every session row the parser reads, statement by
  // statement, compiles (`EXPLAIN`, every column but `addr`) as its printed form at widths 80 and 1, or fails
  // with the same message. An EXPLAIN's statement is compared on its own, and with QUERY PLAN its plan rows
  // too. A row with a PRAGMA (which acts while prepared) runs on fresh connections; the others share one
  // connection per engine, which EXPLAIN never changes. An EXPLAIN of DDL is check 3's: its program embeds
  // the statement's text. An EXPLAIN of a query (L5) or of DML (L6) is compared here, as a session statement
  // is; an EXPLAIN of CREATE TRIGGER is the trigger check's.
  it("compiles every session statement as its printed form", { timeout: 300_000 }, async () => {
    const primary = await openPrimary();
    const floor = await openFloor();
    try {
      const statements = createSqliteGrammar().statements;
      const printer = createSqlitePrinter();
      const golden = goldenEntries();
      const failures: string[] = [];
      const counts = { program: 0, error: 0, plans: 0, notParsed: 0, ddl: 0, queries: 0, dml: 0, triggers: 0 };
      for (const engine of [primary, floor] as Engine[]) {
        const shared = engine.scratch();
        try {
          for (const row of SESSION_ROWS) {
            if (row.expect !== "accepted") continue;
            if (!parsed(golden.get(rowKey("stmt", row.stmt))![engine.name].status)) {
              counts.notParsed++;
              continue;
            }
            const tree = statements.parse(row.stmt);
            if (ddlOf(tree) !== null) continue;
            const fresh = tree.some(hasPragma);
            for (const width of [80, 1]) {
              const sides = [row.stmt, null].map((source) => {
                const db = fresh ? engine.scratch() : shared;
                try {
                  return tree.flatMap((stmt): string[] => {
                    const target = stmt.kind === "explain" ? stmt.stmt : stmt;
                    if (target.kind === "select") counts.queries++;
                    else if (target.kind === "createTrigger") {
                      // Its program embeds its text: the trigger check holds it.
                      counts.triggers++;
                      return [];
                    } else if (isDmlStmt(target)) counts.dml++;
                    else if (!isSessionStmt(target)) {
                      counts.ddl++;
                      return [];
                    }
                    const text = source === null ? printer.stmt(target, { width }) : slice(source, target.span);
                    const out = [`program: ${compiled(db, `EXPLAIN ${text}`)}`];
                    if (stmt.kind === "explain" && stmt.queryPlan)
                      out.push(`plan: ${compiled(db, `EXPLAIN QUERY PLAN ${text}`)}`);
                    return out;
                  });
                } finally {
                  if (fresh) db.close();
                }
              });
              const [source, printed] = sides as [string[], string[]];
              const where = `${engine.name}, width ${width}: ${JSON.stringify(row.stmt)} printed ${JSON.stringify(printer.statements(tree, { width }))}`;
              if (JSON.stringify(source) !== JSON.stringify(printed)) {
                failures.push(`${where}\n  ${source.join("\n  ")}\n  against\n  ${printed.join("\n  ")}`);
              }
              for (const line of source) {
                if (line.startsWith("plan: ")) counts.plans++;
                else if (line.startsWith("program: error: ")) counts.error++;
                else counts.program++;
              }
            }
          }
        } finally {
          shared.close();
        }
      }
      console.log(`[sqlite oracle] session statements compiled: ${JSON.stringify(counts)}`);
      expect(failures).toEqual([]);
      expect(counts.program).toBeGreaterThan(400);
      // EXPLAIN over a query (L5's, moved from L7's PENDING_L5) is compared here, its plan rows too; over DML
      // (L6's, from L7's PENDING_L6) too. No DDL target reaches here: check 3 holds it.
      expect(counts.queries).toBeGreaterThanOrEqual(4);
      expect(counts.dml).toBeGreaterThanOrEqual(5);
      expect(counts.ddl).toBe(0);
    } finally {
      primary.close();
      floor.close();
    }
  });

  // The PRAGMA read-back (plan §3.3): every accepted PRAGMA row and its printed form, each on its own fresh
  // connection, run (its PRAGMA statements only, cut by the parser's spans), then each pragma read back with no
  // value. Both forms must give the same rows and errors. A row whose pragma reads back nothing says so
  // (`readback`), and is held by the round trips' tree equality instead.
  it("reads back every PRAGMA row's pragmas as its printed form sets them", { timeout: 300_000 }, async () => {
    const primary = await openPrimary();
    const floor = await openFloor();
    try {
      const statements = createSqliteGrammar().statements;
      const printer = createSqlitePrinter();
      const golden = goldenEntries();
      const failures: string[] = [];
      const counts = { readBack: 0, nothing: 0, notAccepted: 0 };
      for (const row of SESSION_ROWS) {
        if (row.expect !== "accepted") continue;
        const tree = statements.parse(row.stmt);
        const pragmas = tree.filter((s): s is Extract<Statement, { kind: "pragma" }> => s.kind === "pragma");
        if (pragmas.length === 0) continue;
        for (const engine of [primary, floor] as Engine[]) {
          if (golden.get(rowKey("stmt", row.stmt))![engine.name].status !== "accepted") {
            counts.notAccepted++;
            continue;
          }
          const sides = [row.stmt, null].map((source) => {
            const db = engine.scratch();
            try {
              const ran = pragmas.map((p) =>
                compiled(db, source === null ? printer.stmt(p, { width: 1 }) : slice(source, p.span), false),
              );
              const read = pragmas.map((p) =>
                compiled(db, printer.stmt({ kind: "pragma", name: p.name, span: p.span }), false),
              );
              return { ran, read };
            } finally {
              db.close();
            }
          });
          const [source, printed] = sides as [{ ran: string[]; read: string[] }, { ran: string[]; read: string[] }];
          const where = `${engine.name}: ${JSON.stringify(row.stmt)}`;
          if (JSON.stringify(source) !== JSON.stringify(printed)) {
            failures.push(`${where}: ${JSON.stringify(source)} against ${JSON.stringify(printed)}`);
          }
          const nothing = [...source.ran, ...source.read].every((rows) => rows === "[]");
          if (nothing && row.readback === undefined)
            failures.push(`${where}: reads back nothing, and has no \`readback\``);
          if (!nothing && row.readback !== undefined)
            failures.push(
              `${where}: reads back ${JSON.stringify(source.read)}, though its \`readback\` says ${row.readback}`,
            );
          if (nothing) counts.nothing++;
          else counts.readBack++;
        }
      }
      console.log(`[sqlite oracle] PRAGMA rows read back: ${JSON.stringify(counts)}`);
      expect(failures).toEqual([]);
      expect(counts.readBack).toBeGreaterThan(80);
    } finally {
      primary.close();
      floor.close();
    }
  });
});

/** acceptance.golden.json by row key. */
const goldenEntries = (): Map<string, GoldenEntry> =>
  new Map(
    (JSON.parse(readFileSync(new URL("./acceptance.golden.json", import.meta.url), "utf8")) as GoldenEntry[]).map(
      (entry) => [rowKey(entry.kind, entry.sql), entry],
    ),
  );

/** Whether a statement is a PRAGMA, or an EXPLAIN of one: it acts while prepared. */
const hasPragma = (s: Statement): boolean => s.kind === "pragma" || (s.kind === "explain" && s.stmt.kind === "pragma");

/**
 * A statement's result rows on `db` (with `explain`, every column but the
 * first, `addr`), as JSON, or its error message.
 */
const compiled = (db: Scratch, sql: string, explain = true): string => {
  try {
    const rows = db.rows(sql).map((row) => (explain && /^EXPLAIN (?!QUERY)/.test(sql) ? row.slice(1) : row));
    return JSON.stringify(rows, (_, value) => (typeof value === "bigint" ? `${value}n` : value));
  } catch (error) {
    return `error: ${(error as Error).message.replace(/^SQLITE_\w+: sqlite3 result code \d+: /, "")}`;
  }
};

/**
 * The DDL statements check 3 runs for a row: all of them when every statement
 * is DDL, the statement under a lone EXPLAIN of DDL (its text cut by its
 * span), or null when the row is a session statement's or holds L6's DML or a
 * trigger.
 */
const ddlOf = (trees: Statement[]): { tree: Statement[]; text: (sql: string) => string } | null => {
  // L6's DML and triggers (EXPLAIN looked through) are check 1's, the effect check's and the trigger check's.
  if (trees.some((s) => isDmlStmt(s.kind === "explain" ? s.stmt : s))) return null;
  if (trees.every((s) => !isSessionStmt(s))) return { tree: trees, text: (sql) => sql };
  const [only] = trees;
  // An EXPLAIN over a query (L5) is the session check's: a query runs nothing, and its program holds no text.
  if (trees.length === 1 && only!.kind === "explain" && !isSessionStmt(only!.stmt) && only!.stmt.kind !== "select") {
    const stmt = only!.stmt;
    return { tree: [stmt], text: (sql) => slice(sql, stmt.span) };
  }
  return null;
};

/** The first lines where two schema descriptions differ. */
const diffLines = (a: string, b: string): string => {
  const left = a.split("\n");
  const right = b.split("\n");
  const out: string[] = [];
  for (let i = 0; i < Math.max(left.length, right.length) && out.length < 6; i++) {
    if (left[i] !== right[i]) out.push(`  - ${left[i]}\n  + ${right[i]}`);
  }
  return out.join("\n");
};

const SCHEMAS = ["main", "temp", "aux"];
const str = (text: string) => `'${text.replaceAll("'", "''")}'`;
const ident = (text: string) => `"${text.replaceAll('"', '""')}"`;

/** JSON with BigInts kept apart from numbers. */
const json = (value: unknown): string => JSON.stringify(value, (_, v) => (typeof v === "bigint" ? `${v}n` : v));

/** Every table's rows in every schema, by rowid: the FTS table itself, not its shadow tables. */
const tablesOf = (db: Scratch): string[] =>
  SCHEMAS.flatMap((schema) =>
    (
      db.rows(
        `SELECT name FROM ${schema}.sqlite_schema WHERE type = 'table' AND name NOT GLOB 'ft_*' ORDER BY name`,
      ) as [string][]
    ).map(([name]) => `${schema}.${name}: ${json(db.rows(`SELECT * FROM ${schema}.${ident(name)} ORDER BY rowid`))}`),
  );

/** A fresh connection on the fixture schema and data.sql (the effect and trigger checks). */
const seeded = (engine: Engine): Scratch => {
  const db = engine.scratch();
  const failed = db.run(schema("data.sql"));
  if (failed !== null) throw new Error(`${engine.name}: data.sql didn't load: ${failed}`);
  return db;
};

/** What a DML statement does on a seeded connection: its error, or its changes and RETURNING rows; then the tables. */
const effectOf = (engine: Engine, sql: string): string => {
  const db = seeded(engine);
  try {
    let outcome: Record<string, unknown>;
    try {
      const returned = db.rows(sql);
      outcome = { changes: db.rows("SELECT changes()")[0]?.[0], returning: returned };
    } catch (error) {
      outcome = { error: (error as Error).message.replace(/^SQLITE_\w+: sqlite3 result code \d+: /, "") };
    }
    return json({ ...outcome, tables: tablesOf(db) });
  } finally {
    db.close();
  }
};

/** The fixture tables' columns, for a statement that fires a trigger on one. */
const FIRING_COLUMNS: Record<string, readonly string[]> = {
  t: ["a", "b", "c"],
  u: ["id", "a", "b"],
  log: ["x"],
  v: ["a", "b"],
  at: ["x"],
};

/** A statement that fires a trigger: an INSERT, an UPDATE of every column, or a DELETE on its table; null for none. */
const firingStatement = (trigger: CreateTrigger): string | null => {
  const parts = trigger.table.parts;
  const columns = FIRING_COLUMNS[parts[parts.length - 1]!.toLowerCase()];
  if (columns === undefined) return null;
  const table = parts.map(ident).join(".");
  switch (trigger.event.kind) {
    case "insert":
      return `INSERT INTO ${table} VALUES (${columns.map((_, i) => 90 + i).join(", ")})`;
    case "update":
      return `UPDATE ${table} SET ${columns.map((c) => `${c} = ${c}`).join(", ")}`;
    case "delete":
      return `DELETE FROM ${table}`;
  }
};

/** A trigger's tree as SQLite stores its text: no TEMP, IF NOT EXISTS or schema, and no spans. */
const storedForm = (trigger: CreateTrigger): string => {
  const { temp: _temp, ifNotExists: _ifNotExists, ...rest } = trigger;
  const last = trigger.name.parts.length - 1;
  const name = {
    parts: [trigger.name.parts[last]!],
    ...(trigger.name.quotes !== undefined && { quotes: [trigger.name.quotes[last]!] }),
  };
  return JSON.stringify({ ...rest, name }, (key, value) => (key === "span" ? undefined : value));
};

/** A program without `addr`, `Trace` rows' `p4` (the step's text) and virtual-table addresses. */
const triggerProgram = (db: Scratch, firing: string): string => {
  try {
    const rows = db.rows(`EXPLAIN ${firing}`).map((row) => {
      const out = row.slice(1);
      if (out[0] === "Trace") out[4] = null;
      return out;
    });
    return json(rows).replace(/"vtab:[0-9A-F]+"/g, '"vtab"');
  } catch (error) {
    return `error: ${(error as Error).message}`;
  }
};

/** What a CREATE TRIGGER does on a seeded connection: its schema row, the stored tree, the firing program and effect. */
const triggerEffect = (engine: Engine, create: string, firing: string, expected: string): string => {
  const db = seeded(engine);
  try {
    const failed = db.run(create);
    if (failed !== null) return json({ create: failed });
    let row: unknown[] | undefined;
    let schemaName = "";
    for (const schema of SCHEMAS) {
      const found = db
        .rows(`SELECT type, name, tbl_name, sql FROM ${schema}.sqlite_schema WHERE type = 'trigger' AND name <> 'tr'`)
        .at(0);
      if (found !== undefined) {
        row = found;
        schemaName = schema;
        break;
      }
    }
    if (row === undefined) return json({ create: "no trigger stored" });
    let stored: string;
    try {
      const tree = createSqliteGrammar().statements.parse(row[3] as string)[0] as CreateTrigger;
      stored = storedForm(tree) === expected ? "same" : `differs: ${row[3]}`;
    } catch (error) {
      stored = `differs: doesn't parse: ${(error as Error).message}`;
    }
    const program = triggerProgram(db, firing);
    let outcome: Record<string, unknown>;
    try {
      db.rows(firing);
      outcome = { changes: db.rows("SELECT changes()")[0]?.[0] };
    } catch (error) {
      outcome = { error: (error as Error).message.replace(/^SQLITE_\w+: sqlite3 result code \d+: /, "") };
    }
    return json({ schema: schemaName, row: row.slice(0, 3), stored, program, ...outcome, tables: tablesOf(db) });
  } finally {
    db.close();
  }
};

/** A core span's text in `sql` (rows split on \n, UTF-16 columns). */
const slice = (sql: string, span: { start: { row: number; col: number }; end: { row: number; col: number } }) => {
  const rows = sql.split("\n");
  const at = ({ row, col }: { row: number; col: number }) =>
    rows.slice(0, row - 1).reduce((n, line) => n + line.length + 1, 0) + col;
  return sql.slice(at(span.start), at(span.end));
};

/**
 * What check 3 compares in a database: for every schema, its `sqlite_schema`
 * rows (type, name, tbl_name), `pragma_table_list`, and per table and index
 * the pragmas (types and defaults normalised: schema-normalise.ts); and, read
 * from each stored statement parsed with this parser, the bytecode of probe
 * queries over what no pragma shows: CHECK and generated expressions, index
 * expressions and WHEREs, each column's collation. Every stored table and
 * index statement must parse.
 */
const describeSchema = (db: Scratch, ctas: ReadonlyMap<string, Query>): { text: string; problems: string[] } => {
  const statements = createSqliteGrammar().statements;
  const problems: string[] = [];
  const lines: string[] = [];
  const json = (value: unknown) => JSON.stringify(value);
  const explain = (sql: string): string => {
    try {
      // A virtual table's cursor names its object's address (`vtab:D99A0`), which differs per connection.
      return json(db.rows(`EXPLAIN ${sql}`).map((row) => row.slice(1))).replace(/"vtab:[0-9A-F]+"/g, '"vtab"');
    } catch (error) {
      return `error: ${(error as Error).message}`;
    }
  };
  const defaultValue = (text: string | null): unknown => {
    const form = defaultForm(text);
    if (form === null || "tree" in form) return form;
    try {
      return db.rows(`SELECT quote(${form.evaluate}), typeof(${form.evaluate})`)[0];
    } catch (error) {
      return `error: ${(error as Error).message}`;
    }
  };
  lines.push(json(db.rows("SELECT schema, name, type, ncol, wr, strict FROM pragma_table_list ORDER BY schema, name")));
  for (const schema of SCHEMAS) {
    const objects = db.rows(`SELECT type, name, tbl_name, sql FROM ${schema}.sqlite_schema ORDER BY type, name`) as [
      string,
      string,
      string,
      string | null,
    ][];
    for (const [type, name, table, sql] of objects) {
      lines.push(json([schema, type, name, table]));
      if (type !== "table" && type !== "index" && type !== "view") continue;
      const prefix = `${ident(schema)}.`;
      if (type === "view") {
        // A view's columns are named from its query's text where unaliased (column-names.ts): those are compared by
        // position. Its query is held by the bytecode of reading it.
        let view: Statement | undefined;
        try {
          view = sql === null ? undefined : statements.parse(sql)[0];
        } catch (error) {
          problems.push(`the stored view ${name} doesn't parse: ${(error as Error).message}: ${sql}`);
        }
        let columns: unknown[][];
        try {
          columns = db.rows(`SELECT * FROM pragma_table_xinfo(${str(name)}, ${str(schema)})`);
        } catch (error) {
          // A view over a table the row dropped or renamed fails alike for both forms.
          lines.push(`view ${name}: error: ${(error as Error).message}`);
          continue;
        }
        const names =
          view?.kind === "createView" && view.columns === undefined
            ? comparableNames(
                view.query,
                columns.map((c) => c[1] as string),
              )
            : columns.map((c) => c[1] as string);
        lines.push(
          json(
            columns.map(([cid, , colType, notnull, dflt, pk, hidden], i) => [
              cid,
              names[i] ?? `#${cid}`,
              colType,
              notnull,
              dflt,
              pk,
              hidden,
            ]),
          ),
        );
        lines.push(`view ${name}: ${explain(`SELECT * FROM ${prefix}${ident(name)}`)}`);
        continue;
      }
      if (type === "table") {
        const columns = db.rows(`SELECT * FROM pragma_table_xinfo(${str(name)}, ${str(schema)})`);
        // A CREATE TABLE … AS table's columns are named as its query's are (column-names.ts).
        const query = ctas.get(name.toLowerCase());
        const names = columns.map((c) => c[1] as string);
        const shown = query === undefined ? names : comparableNames(query, names).map((n, i) => n ?? `#${i}`);
        lines.push(
          json(
            columns.map(([cid, , colType, notnull, dflt, pk, hidden], i) => [
              cid,
              shown[i],
              normaliseType(colType as string),
              notnull,
              defaultValue(dflt as string | null),
              pk,
              hidden,
            ]),
          ),
        );
        columns.forEach(([, col], i) => {
          lines.push(
            `collation ${name}.${shown[i]}: ${explain(`SELECT ${ident(col as string)} = 'x' FROM ${prefix}${ident(name)}`)}`,
          );
        });
        lines.push(json(db.rows(`SELECT * FROM pragma_index_list(${str(name)}, ${str(schema)}) ORDER BY name`)));
        lines.push(json(db.rows(`SELECT * FROM pragma_foreign_key_list(${str(name)}, ${str(schema)})`)));
      } else {
        lines.push(json(db.rows(`SELECT * FROM pragma_index_xinfo(${str(name)}, ${str(schema)})`)));
      }
      if (sql === null) continue;
      let stmt: Statement;
      try {
        stmt = statements.parse(sql)[0]!;
      } catch (error) {
        problems.push(`the stored ${type} ${name} doesn't parse: ${(error as Error).message}: ${sql}`);
        continue;
      }
      const from = `${prefix}${ident(table)}`;
      if (stmt.kind === "createTable") {
        const exprs = [
          ...stmt.columns.flatMap((c) =>
            c.constraints.flatMap((k) => (k.kind === "check" || k.kind === "generated" ? [k.expr] : [])),
          ),
          ...stmt.constraints.flatMap((k) => (k.kind === "check" ? [k.expr] : [])),
        ];
        exprs.forEach((e, i) =>
          lines.push(`expr ${name} ${i}: ${explain(`SELECT ${slice(sql, e.span)} FROM ${from}`)}`),
        );
      } else if (stmt.kind === "createIndex") {
        const where = stmt.where === undefined ? "" : ` WHERE ${slice(sql, stmt.where.span)}`;
        stmt.columns.forEach((item, i) =>
          lines.push(
            `index ${name} ${i}: ${explain(`SELECT ${slice(sql, (item.expr as Expr).span)} FROM ${from}${where}`)}`,
          ),
        );
      }
    }
  }
  return { text: lines.join("\n"), problems };
};

// --- the dump fixtures (L8) ---
// fixtures/dump/ holds the real sqlite3 3.55 CLI's `.dump` of each source in
// fixtures/dump/sources/ (its README says how they were made). These hold
// scripts/sqlite-dump.mjs to the CLI, and the dumps and their `format`ted text
// to the engine. 3.39 is left out: sql.js has no FTS5 and 3.39 no `unistr`.

/** The 3.55 engine for the dumps: fresh, empty databases with DEFENSIVE off, so a dump's `writable_schema` insert runs. */
const openDumpEngine = async () => {
  const { default: init } = await import("@sqlite.org/sqlite-wasm");
  const sqlite3 = await init();
  sqlite3.config.warn = () => {};
  const { capi } = sqlite3;
  for (const option of config.engines["3.55"].compileOptions) {
    expect(capi.sqlite3_compileoption_used(option), `3.55: compile option ${option}`).toBe(1);
  }
  return {
    /** A fresh empty database that has run `sql`. */
    run: (sql: string) => {
      const db = new sqlite3.oo1.DB(":memory:");
      capi.sqlite3_db_config(db.pointer!, capi.SQLITE_DBCONFIG_DEFENSIVE, 0, 0);
      db.exec(sql);
      const rows = (query: string) =>
        db.exec({ sql: query, rowMode: "array", returnValue: "resultRows" }) as unknown[][];
      return {
        rows,
        dump: () =>
          dump({ rows, isKeyword: (name) => capi.sqlite3_keyword_check(name, Buffer.byteLength(name)) !== 0 }),
        close: () => db.close(),
      };
    },
  };
};

const SOURCES = SPLIT_ROWS.flatMap((row) => ("dump" in row ? [row.dump] : []));
const source = (file: string) => readFileSync(new URL(`./fixtures/dump/sources/${file}`, import.meta.url), "utf8");

describe.skipIf(!enabled)("the SQLite dump fixtures against the engine", () => {
  it("are what sqlite-dump.mjs writes from each source, byte for byte: the CLI's dumps", {
    timeout: 60_000,
  }, async () => {
    const engine = await openDumpEngine();
    expect(SOURCES.length).toBeGreaterThanOrEqual(4);
    for (const file of SOURCES) {
      const db = engine.run(source(file));
      try {
        expect(db.dump(), file).toBe(dumpText(file));
      } finally {
        db.close();
      }
    }
  });

  it("each dump, run on a fresh database, dumps to itself", { timeout: 60_000 }, async () => {
    const engine = await openDumpEngine();
    for (const file of SOURCES) {
      const db = engine.run(dumpText(file));
      try {
        expect(db.dump(), file).toBe(dumpText(file));
      } finally {
        db.close();
      }
    }
  });

  // SQLite stores each CREATE as written and a dump prints it, so the formatted text's own dump differs in
  // those lines: what formatting may not change is compared instead.
  it("each dump's formatted text builds the same schema and rows", { timeout: 60_000 }, async () => {
    const engine = await openDumpEngine();
    const grammar = createSqliteGrammar();
    const tree = (sql: unknown) => (sql === null ? null : stripSpans(grammar.statement.parse(String(sql))));
    for (const file of SOURCES) {
      for (const options of [{}, { width: 1 }]) {
        const raw = engine.run(dumpText(file));
        const formatted = engine.run(format(dumpText(file), options));
        try {
          const schema = (db: typeof raw) =>
            db.rows("SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY rowid");
          const [before, after] = [schema(raw), schema(formatted)];
          const label = `${file} ${JSON.stringify(options)}`;
          expect(
            after.map((r) => r.slice(0, 3)),
            label,
          ).toEqual(before.map((r) => r.slice(0, 3)));
          expect(
            after.map((r) => tree(r[3])),
            label,
          ).toEqual(before.map((r) => tree(r[3])));
          for (const [type, name, , sql] of before) {
            // A virtual table a dump inserts into sqlite_schema can't be read before the schema reloads; its
            // shadow tables, which hold its data, are compared instead.
            if (type !== "table" || String(sql).startsWith("CREATE VIRTUAL TABLE")) continue;
            const select = `SELECT * FROM "${String(name).replaceAll('"', '""')}"`;
            expect(JSON.stringify(formatted.rows(select)), `${label} ${String(name)}`).toBe(
              JSON.stringify(raw.rows(select)),
            );
          }
        } finally {
          raw.close();
          formatted.close();
        }
      }
    }
  });
});
