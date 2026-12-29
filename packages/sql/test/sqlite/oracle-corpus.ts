// The SQLite oracle's corpus: texts whose answers from SQLite 3.55 and 3.39
// confirm how this package reads SQLite.
//
// oracle.test.ts sends every row to both engines (`sqlite3_prepare_v3` against
// the fixture schema, never stepped) and writes their answers to
// acceptance.golden.json; acceptance.test.ts, which loads no engine, holds the
// rows and the lexer to those answers. So a row both pins what the engines do
// and fails the ordinary suite when this package stops reading it that way.
//
// Four kinds of row so far:
// - `sql`: a whole statement, with what this package's reading of SQLite says
//   each engine answers. The sentinels, which prove the setup and the
//   classifier (oracle-classes.ts), come first.
// - `lex`: every case in lexer-cases.ts, held to the engines through the
//   lexer: where an engine's tokenizer refuses the text, the lexer must fail
//   with its message at its offset; where the engines parse it, the lexer must
//   read it all.
// - `expr`: an expression (expression-rows.ts), sent as `SELECT <expr>` + a
//   newline + `AS v`, with what the parser does: it parses what either
//   engine's grammar took.
// - `stmt`: a statement (table-rows.ts, L4's DDL; session-rows.ts, L7's
//   session statements; query-rows.ts, L5's queries, views and CREATE TABLE …
//   AS; dml-rows.ts, L6's DML and triggers), sent as written, with what the parser does, by the same rule.
//
// Two more kinds (L8), outside ORACLE_ROWS, whose entries go after every
// other in the golden:
// - `script`: several statements (script-rows.ts), split by 3.55 itself
//   (`sqlite3_prepare_v3`'s tail, or where it refuses a statement, the first
//   `;` `sqlite3_complete` completes it at) and prepared statement by
//   statement on both engines, with `sqlite3_complete` for every prefix that
//   ends at a `;`;
// - `dump`: a dump fixture (fixtures/dump/), by file name: its statements as
//   the same split finds them, ranges only (oracle.test.ts runs the dumps
//   themselves).
//
// Notes are unique. A row whose answer is a `check` has a note starting
// `parse-check: <the check's name>`, a `stopped` one `stopped: `, a `limit`
// one `lax: limit`.

import { readdirSync, readFileSync } from "node:fs";
import { DML_ROWS } from "./dml-rows";
import { EXPRESSION_ROWS, type ExprRow } from "./expression-rows";
import { LEXER_CASES } from "./lexer-cases";
import type { EngineName, Refusal, Status } from "./oracle-classes";
import { QUERY_ROWS } from "./query-rows";
import { SCRIPT_ROWS, type ScriptRow } from "./script-rows";
import { SESSION_ROWS } from "./session-rows";
import { type StmtRow, TABLE_ROWS } from "./table-rows";

export interface SqlRow {
  sql: string;
  /** What 3.55 answers, by this package's reading. */
  expect: Status;
  /** Where 3.39 answers otherwise, and why. */
  v339?: { expect: Status; why: string };
  note: string;
}

export interface LexRow {
  lex: string;
  /** The one engine that parses the text, where only one does (the union rule: the lexer follows it). */
  only?: EngineName;
  /** The class of an ambiguous message (oracle-classes.ts), per engine. */
  classes?: Partial<Record<EngineName, Refusal>>;
  note: string;
}

export type { ExprRow, StmtRow };
export type OracleRow = SqlRow | LexRow | ExprRow | StmtRow;
export type RowKind = "sql" | "lex" | "expr" | "stmt";
/** Every kind a golden entry may have. */
export type EntryKind = RowKind | "script" | "dump";

/** The statement an `expr` row is sent as: the `AS` ends the expression, the newline any line comment before it. */
export const exprStatement = (expr: string): string => `SELECT ${expr}\nAS v`;
/** The UTF-8 bytes before an `expr` row's expression in its statement. */
export const EXPR_PREFIX = Buffer.byteLength("SELECT ");

export const kindOf = (row: OracleRow): RowKind =>
  "sql" in row ? "sql" : "lex" in row ? "lex" : "stmt" in row ? "stmt" : "expr";
export const textOf = (row: OracleRow): string =>
  "sql" in row ? row.sql : "lex" in row ? row.lex : "stmt" in row ? row.stmt : exprStatement(row.expr);
export const rowKey = (kind: EntryKind, text: string): string => JSON.stringify([kind, text]);

/** One engine's answer to a row. */
export interface Answer {
  status: Status;
  /** The engine's message, when it refused. */
  message?: string;
  /** Where 3.55 says the error is (`sqlite3_error_offset`, UTF-8 bytes from the row's start; -1 for none). */
  offset?: number;
  /** Where the statement that failed starts (UTF-8 bytes), when it isn't the first. */
  at?: number;
  /** The statements read (prepared without error). */
  statements: number;
}

export interface GoldenEntry {
  kind: RowKind;
  sql: string;
  "3.55": Answer;
  "3.39": Answer;
}

/** One statement of a `script` or `dump` entry: its UTF-8 byte range (first token to the end of its `;`, or of its last text), and for a script each engine's answer to it alone. */
export interface SplitStatement {
  range: [number, number];
  /** The incomplete rest of the text: no `;` ended it, and the engine didn't prepare it. */
  rest?: true;
  "3.55"?: Answer;
  "3.39"?: Answer;
}

/** A `script` or `dump` entry (L8), after every `GoldenEntry` in the golden. */
export interface SplitEntry {
  kind: "script" | "dump";
  /** A script's text, or a dump fixture's file name. */
  sql: string;
  split: SplitStatement[];
  /** A script's `sqlite3_complete` answers (3.55): one per `;` in the text, for the prefix that ends at it, then the whole text's. */
  complete?: boolean[];
}

export type { ScriptRow };

/** A dump fixture, by its file name in fixtures/dump/. */
export interface DumpRow {
  dump: string;
  note: string;
}

const DUMPS_DIR = new URL("./fixtures/dump/", import.meta.url);

/** The dump fixtures, each a row. */
export const DUMP_ROWS: readonly DumpRow[] = readdirSync(DUMPS_DIR)
  .filter((file) => file.endsWith(".sql"))
  .sort()
  .map((dump) => ({ dump, note: `dump: ${dump}` }));

/** A dump fixture's text. */
export const dumpText = (file: string): string => readFileSync(new URL(file, DUMPS_DIR), "utf8");

/** The `script` and `dump` rows, in the golden's order after the others. */
export const SPLIT_ROWS: readonly (ScriptRow | DumpRow)[] = [...SCRIPT_ROWS, ...DUMP_ROWS];

/** A split row's key in the golden. */
export const splitKey = (row: ScriptRow | DumpRow): string =>
  "script" in row ? rowKey("script", row.script) : rowKey("dump", row.dump);

export const REGENERATE = "regenerate the goldens with `pnpm oracle:sqlite --update`";

/** A row's golden entry; throws, naming the regeneration script, when it has none. */
export const entryOf = (row: OracleRow, golden: ReadonlyMap<string, GoldenEntry>): GoldenEntry => {
  const entry = golden.get(rowKey(kindOf(row), textOf(row)));
  if (entry === undefined) throw new Error(`No golden entry for ${JSON.stringify(textOf(row))}: ${REGENERATE}`);
  return entry;
};

/** The names the fixture schema creates (fixtures/schema.sql): a DDL row must not create one, unless `stopped:`. */
export const FIXTURE_NAMES: ReadonlySet<string> = new Set(
  [
    ...readFileSync(new URL("./fixtures/schema.sql", import.meta.url), "utf8").matchAll(
      /\b(?:TABLE|INDEX|VIEW|TRIGGER)\s+(?:\w+\.)?(\w+)|\bAS\s+(\w+);/g,
    ),
  ].map((m) => (m[1] ?? m[2])!.toLowerCase()),
);

const SQL_ROWS: SqlRow[] = [
  // --- Sentinels: they prove the setup and every branch of the classifier.
  { sql: "select 1", expect: "accepted", note: "sentinel: a statement is accepted" },
  { sql: "selec 1", expect: "rejected", note: "sentinel: a syntax error is rejected" },
  { sql: "select a from nosuch", expect: "invalid", note: "sentinel: a missing table is invalid, after the parse" },
  {
    sql: "select 1 order by 1 union select 2",
    expect: "check",
    note: "parse-check: clause order; sentinel: a parse-time check",
  },
  {
    sql: "create table t(a, b from)",
    expect: "stopped",
    note: "stopped: sentinel: `t` is a fixture table, so the engine stops before the syntax error",
  },
  {
    sql: "select ?32767",
    expect: "limit",
    note: "lax: limit; sentinel: the variable-number message past the limit (`?0` is its check, a lex row)",
  },
  {
    sql: 'select "nocol" from t',
    expect: "invalid",
    v339: { expect: "accepted", why: "sql.js has DQS on: the unknown name falls back to a string" },
    note: "sentinel: DQS is off on 3.55",
  },
  {
    sql: "select nosuchfn(1)",
    expect: "invalid",
    note: "sentinel: an unknown function is invalid (ENABLE_UNKNOWN_SQL_FUNCTION acts only under EXPLAIN)",
  },
  {
    sql: "select * from ft",
    expect: "accepted",
    v339: { expect: "invalid", why: "the floor schema has no FTS5 table (sql.js has no FTS5)" },
    note: "sentinel: the FTS5 fixture table",
  },
  { sql: "select * from aux.at", expect: "accepted", note: "sentinel: the attached fixture database" },
  {
    sql: "values (1), (1, 2)",
    expect: "check",
    v339: { expect: "invalid", why: "3.39 checks the VALUES rows at resolution" },
    note: "parse-check: values terms; sentinel: a message whose class differs by engine",
  },
  // Each ambiguous message (one kind, two classes), both ways.
  {
    sql: "update t set (a, b) = (1, 2, 3)",
    expect: "check",
    note: "parse-check: columns assigned; sentinel: a row value, checked as it is read",
  },
  {
    sql: "update t set (a, b) = (select 1, 2, 3)",
    expect: "invalid",
    note: "sentinel: columns assigned from a subquery, checked in code generation",
  },
  {
    sql: "select sum(a order by b) over () from t",
    expect: "check",
    v339: { expect: "rejected", why: "3.39 has no ORDER BY in a call" },
    note: "parse-check: order by non-aggregate; sentinel: with OVER",
  },
  {
    sql: "select abs(a order by b) from t",
    expect: "invalid",
    v339: { expect: "rejected", why: "3.39 has no ORDER BY in a call" },
    note: "sentinel: ORDER BY in a scalar call without OVER, refused at resolution",
  },
  {
    sql: "create table z(a, primary key(nosuch))",
    expect: "stopped",
    note: "stopped: sentinel: an unknown PRIMARY KEY column, looked up as the constraint is read",
  },
  {
    sql: "create table z(a check (nosuch > 0))",
    expect: "invalid",
    note: "sentinel: an unknown column in CHECK, resolved at the end",
  },
  {
    sql: "select 1 from t window w as (order by a), w2 as (zz)",
    expect: "stopped",
    note: "stopped: sentinel: a window chained on an unknown one in the WINDOW clause",
  },
  {
    sql: "select sum(a) over zz from t",
    expect: "invalid",
    note: "sentinel: an unknown window in OVER, resolved at the end",
  },
];

/** What a generated `lex` row needs beyond its note: a class prefix, `only`, `classes`. */
const LEX_EXTRAS: Record<string, { prefix?: string } & Omit<LexRow, "lex" | "note">> = {
  "select ?0": { prefix: "parse-check: variable number; ", classes: { "3.55": "check", "3.39": "check" } },
  // 3.55 refuses each as one token; 3.39 reads a hex number and an alias.
  "select 0x1g": { only: "3.39" },
  "select 0x1_": { only: "3.39" },
  "select 0x1__2": { only: "3.39" },
  "select 0x1_0g": { only: "3.39" },
  "select 0x1g$": { only: "3.39" },
  // Digit separators are new in 3.46: 3.39 refuses them.
  "select 1_000, 1_000_000, 12_3.4, 1_000.5_5e1_0, .5_5, 1.5e+5_0, 1_0e5, 0x1_0": { only: "3.55" },
};

const LEX_ROWS: LexRow[] = LEXER_CASES.map((text) => {
  const { prefix = "", ...extra } = LEX_EXTRAS[text] ?? {};
  return { lex: text, ...extra, note: `${prefix}lexer: ${text}` };
});

export const ORACLE_ROWS: readonly OracleRow[] = [
  ...SQL_ROWS,
  ...LEX_ROWS,
  ...EXPRESSION_ROWS,
  ...TABLE_ROWS,
  ...QUERY_ROWS,
  ...SESSION_ROWS,
  ...DML_ROWS,
];
/** The `lex` extras, so a test can check that each names a real case. */
export const LEX_EXTRA_CASES: readonly string[] = Object.keys(LEX_EXTRAS);
