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
//
// The same run holds the expression grammar and printer to the engines'
// bytecode (`EXPLAIN`, every column but `addr`) and values (plan §3.3 checks
// 1 and 2): the parser groups each text as SQLite does (the text against its
// operands wrapped in parentheses by the parser's spans, over the operator-pair
// matrix and every parsed `expr` row but the depth rows, where the engine can
// explain it), the printed text compiles alike, and generated constant
// expressions evaluate alike. These are the only steps that run statements.

import { readFileSync } from "node:fs";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import config from "../../../../scripts/sqlite-oracle.json";
import { createSqliteGrammar, type Expr } from "../../src/sqlite/grammar";
import { createSqlitePrinter } from "../../src/sqlite/print";
import { expression } from "./arbitraries";
import { classify, type EngineName, type Refusal, type Status, statementKind } from "./oracle-classes";
import {
  type Answer,
  type ExprRow,
  type GoldenEntry,
  kindOf,
  ORACLE_ROWS,
  type OracleRow,
  rowKey,
  textOf,
} from "./oracle-corpus";
import { precedenceMatrix, wrapBySpans } from "./precedence-matrix";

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
  | "default";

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
  /** Runs `sql` on the shared connection and gives its first row as JSON, or the error's message. */
  evaluate(sql: string): string;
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
  return {
    name: "3.55",
    ask,
    probe,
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
            const lower = word.toLowerCase();
            if (!took(engine.probe(probe(lower)), lower)) refused[position][engine.name].push(word);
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
});
