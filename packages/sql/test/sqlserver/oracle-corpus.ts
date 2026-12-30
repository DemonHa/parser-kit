// The SQL Server oracle's corpus: whole batches whose acceptance by SQL Server
// 2022 and 2019 confirms how this package reads T-SQL.
//
// oracle.test.ts sends every row to both servers as one batch under
// SET PARSEONLY ON (under each of the row's modes) and writes their answers to
// acceptance.golden.json; acceptance.test.ts, which needs no server, holds the
// rows to those answers and checks each row's lexer reading. So a row both pins
// what the server does and fails the ordinary suite when this package stops
// reading the row that way. Tests marked `// oracle: <note>` in lexer.test.ts
// point at the row with that note.

import type { Token } from "@parser-kit/core";
import { createInputStream } from "@parser-kit/core";
import { createSqlserverLexer, type SqlserverTokenType } from "../../src/sqlserver/lexer";
import { lexFlags } from "../../src/sqlserver/modes";
import { COMMAND_LINE } from "../../src/sqlserver/script";
import { DML_ROWS } from "./dml-rows";
import { EXPRESSION_ROWS } from "./expression-rows";
import { LEXER_ROWS } from "./lexer-rows";
import { MODULE_ROWS } from "./module-rows";
import { OBJECT_ROWS } from "./objects-rows";
import { permissionRows } from "./permission-rows";
import { PROCEDURAL_ROWS } from "./procedural-rows";
import { QUERY_TAIL_ROWS } from "./query-tail-rows";
import { SCRIPT_ROWS, SESSION_ROWS } from "./script-rows";
import { SELECT_ROWS, SUBQUERY_EXPRS } from "./select-rows";
import { TABLE_ROWS } from "./table-rows";

/**
 * What a server answered: `accepted` (no error), `rejected` (a syntax error:
 * one of the numbers in scripts/sqlserver-oracle.json's `rejectedErrors`) or
 * `invalid` (no syntax error, but a check SQL Server makes while parsing, such
 * as an undeclared variable, refused it; the golden records its number).
 */
export type ServerStatus = "accepted" | "rejected" | "invalid";

/** A mode the oracle runs a row under: the session's default, or QUOTED_IDENTIFIER OFF. */
export type OracleMode = "DEFAULT" | "QUOTED_IDENTIFIER_OFF";
export const ORACLE_MODES: readonly OracleMode[] = ["DEFAULT", "QUOTED_IDENTIFIER_OFF"];

/** The tool lexer's tokens (`type value`), or the error it throws. */
export type LexerReading = { tokens: string[] } | { error: RegExp };

/** A whole batch, read by hand until the grammar parses its kind. */
export interface SqlRow {
  sql: string;
  /**
   * The modes to run it under, asked in this order on one connection (so a
   * DEFAULT answer after a QUOTED_IDENTIFIER_OFF one proves the reset between
   * them). Left out: ["DEFAULT"].
   */
  modes?: OracleMode[];
  /**
   * What this package's reading of T-SQL says SQL Server 2022 answers: one
   * status for every listed mode, or one per mode where they differ.
   */
  expect: ServerStatus | Partial<Record<OracleMode, ServerStatus>>;
  /** Where SQL Server 2019 gives another answer, and why. */
  v2019?: { expect: ServerStatus; why: string };
  /** The error numbers both servers report, in order, where they are what tells the readings apart. */
  errors?: number[];
  /** The tool lexer's reading under each listed mode. */
  lexer: Partial<Record<OracleMode, LexerReading>>;
  /**
   * What the row confirms. Unique: tests point at it with `// oracle: <note>`.
   * A row with an `invalid` answer starts it with `check:` (after an optional
   * `sentinel: `), naming the check SQL Server makes.
   */
  note: string;
}

/**
 * A row the parser reads (T3 on): `expect` is what the parser does, held to
 * the two servers by the union rule in acceptance.test.ts. Its lexer reading
 * is the parser's own.
 */
interface ParsedRow {
  /** The modes to run it under (as `SqlRow.modes`). Left out: ["DEFAULT"]. */
  modes?: OracleMode[];
  /** What the parser does: parses (`accepted`) or refuses (`rejected`), under every listed mode. */
  expect: "accepted" | "rejected";
  /** The one server whose grammar takes the text (it accepted, or answered `invalid` while the other rejected). */
  only?: "2022" | "2019";
  /** The parser refuses an `invalid`-only answer, for the reason the `check:` note gives. */
  parserCheck?: true;
  /** Why the parser refuses what a server accepts. */
  strict?: string;
  /** Why the parser accepts what both servers reject (never on `stmt` rows). */
  lax?: string;
  /** The error numbers SQL Server 2022 reports (and 2019, unless `errors2019`), where they tell readings apart. */
  errors?: number[];
  /** SQL Server 2019's error numbers, where they differ from `errors`. */
  errors2019?: number[];
  /**
   * The value both servers give (the text of `v` in `FOR JSON PATH`'s output:
   * `2`, `"ab"`, `null`), or the run-time error they report. Checked by the
   * evaluation test; for a `stmt` row, the value of each column in turn.
   */
  value?: string | string[] | { error: number };
  /** For a `stmt` row: the result columns' names, as `describe_first_result_set` gives them. */
  columns?: string[];
  /** Variables the text uses, declared first (`@x int, @s varchar(10)`): PARSEONLY needs them declared. */
  declare?: string;
  /** What the row confirms (unique; tests point at it with `// oracle: <note>`). */
  note: string;
}
/** A scalar expression, sent as `SELECT <expr> AS v`. */
export interface ExprRow extends ParsedRow {
  expr: string;
}
/** A search condition, sent as `SELECT CASE WHEN <cond> THEN 1 ELSE 0 END AS v`. */
export interface CondRow extends ParsedRow {
  cond: string;
}
/** Statements, sent as written. */
export interface StmtRow extends ParsedRow {
  stmt: string;
  /**
   * For the checks that run rows in the scratch database (table rows' catalog
   * snapshot; T6b's module check and ENABLE / DISABLE TRIGGER check; T8's
   * objects check): batches run there before the statement, never under
   * PARSEONLY (so they aren't part of the row's golden key). `{db}` is the
   * scratch database's name and `{path}` the server's default data path (table
   * rows).
   */
  setup?: string | string[];
  /**
   * Why the catalog-snapshot check (table and object rows) doesn't create this
   * row's objects (for every mode, or per mode), the servers' error number
   * first: then the source and its printed form must fail alike.
   * `"FILESTREAM"` is the table rows' parse-only list (SQL Server on Linux has
   * no FILESTREAM).
   */
  snapshot?: string | Partial<Record<OracleMode, string>>;
  /**
   * Why an object row (objects-rows.ts's T8_ROWS) is never executed: it is
   * sent under PARSEONLY only. A reason, not an answer ("never sent" differs
   * from `snapshot`'s "runs and fails alike").
   */
  parseOnly?: string;
  /**
   * An object row needs a fresh scratch database with a memory-optimized
   * filegroup, made by the oracle's own session before the row.
   */
  fresh?: "memory-optimized";
  /**
   * T9: the control-flow run check (oracle.test.ts) runs the row and its
   * printed form, each on a fresh session in the seeded query database, and
   * compares what they do. Only on a row that terminates, and only when
   * oracle-control.ts's allowlist admits both trees.
   */
  run?: true;
}

/**
 * What the parser does with one batch of a script row, held to the servers'
 * answers for that batch by the union rule, as a `stmt` row is: the same
 * fields, and `check` naming the check SQL Server makes where a server's
 * answer is `invalid`.
 */
export interface BatchExpect {
  expect: "accepted" | "rejected";
  only?: "2022" | "2019";
  parserCheck?: true;
  strict?: string;
  errors?: number[];
  errors2019?: number[];
  /** The check SQL Server makes, for an `invalid` answer. */
  check?: string;
}

/**
 * A script (T6): sent through each image's own sqlcmd (`-C -I -x -X -e`) after
 * a `SET PARSEONLY ON` batch, so sqlcmd's own GO handling splits it. The runner
 * finds this package's batches, in order, in sqlcmd's echo, and reads each
 * batch's error numbers from what follows it. `batches` is what the parser
 * does with each batch it finds (an empty batch, `GO` after `GO`, isn't sent
 * and has no entry); `clientError` is the line sqlcmd refuses (counted in the
 * row's own lines), after the batches it sent before it.
 */
export interface ScriptRow {
  script: string;
  batches: BatchExpect[];
  clientError?: number;
  note: string;
}

export type OracleRow = SqlRow | ExprRow | CondRow | StmtRow | ScriptRow;
export type RowKind = "sql" | "expr" | "cond" | "stmt" | "script";

export const modesOf = (row: OracleRow): OracleMode[] => ("script" in row ? undefined : row.modes) ?? ["DEFAULT"];
export const kindOf = (row: OracleRow): RowKind =>
  "sql" in row ? "sql" : "expr" in row ? "expr" : "cond" in row ? "cond" : "script" in row ? "script" : "stmt";
/** The text a parsed row's parser reads (without its declarations). */
export const parsedText = (row: ExprRow | CondRow | StmtRow): string =>
  "expr" in row ? row.expr : "cond" in row ? row.cond : row.stmt;
/** The SELECT an expression or a condition is sent in. */
export const wrap = (kind: "expr" | "cond", text: string): string =>
  kind === "expr" ? `SELECT ${text} AS v` : `SELECT CASE WHEN ${text} THEN 1 ELSE 0 END AS v`;
/** The text sent to the servers. */
export const sentText = (row: OracleRow): string => {
  if ("sql" in row) return row.sql;
  if ("script" in row) return row.script;
  const declare = row.declare !== undefined ? `DECLARE ${row.declare};\n` : "";
  if ("stmt" in row) return `${declare}${row.stmt}`;
  return `${declare}${wrap("expr" in row ? "expr" : "cond", parsedText(row))}`;
};
// SET options that act at parse time, or turn PARSEONLY off, and so would change
// every row after the one that sets them on a shared session.
const SESSION_OPTIONS = /\b(PARSEONLY|NOEXEC|FMTONLY|SHOWPLAN_\w*|FIPS_FLAGGER|OFFSETS)\b/i;
// QUOTED_IDENTIFIER and ANSI_DEFAULTS too, except in a script row, which has a sqlcmd session of its own.
const QUOTING_OPTIONS = /\b(QUOTED_IDENTIFIER|ANSI_DEFAULTS)\b/i;
// USE of any database but the oracle's (master).
// (`USE HINT (…)` and `USE PLAN` are query hints.)
const OTHER_DATABASE = /\bUSE\s+(?!(?:HINT|PLAN)\b)(?=[\p{L}_#[])(?!N')(?!\[?master\]?(?![\w$#@]))/iu;

/**
 * Why a row may not run on the oracle's sessions, or undefined: it would turn
 * PARSEONLY off, change how later rows parse, or move to another database; a
 * script row, besides, may hold no line sqlcmd reads as its own command and no
 * GO count above 2 (sqlcmd sends a batch that many times).
 */
export const sessionChange = (row: OracleRow): string | undefined => {
  const text = sentText(row);
  const option = SESSION_OPTIONS.exec(text) ?? ("script" in row ? null : QUOTING_OPTIONS.exec(text));
  if (option !== null) return `set ${option[1]!.toUpperCase()}`;
  if (OTHER_DATABASE.test(text)) return "use a database other than master";
  if ("script" in row) {
    for (const line of text.split("\n")) {
      if (COMMAND_LINE.test(line.replace(/\r$/, ""))) return `hold a sqlcmd command line (${line})`;
      const count = /^[ \t]*go[ \t]+(\d+)/i.exec(line);
      if (count !== null && Number(count[1]) > 2) return `send a batch more than twice (${line})`;
    }
  }
  return undefined;
};

/** The status a row expects from SQL Server 2022 under `mode` (a `sql` row), or what the parser does. */
export const expectOf = (row: OracleRow, mode: OracleMode): ServerStatus | undefined =>
  "script" in row ? undefined : typeof row.expect === "string" ? row.expect : row.expect[mode];
/** The note without its `sentinel: ` prefix, where a `check:` note is looked for. */
export const noteBody = (row: OracleRow): string => row.note.replace(/^sentinel: /, "");
/** The key a row's golden entry is matched by. */
export const rowKey = (kind: RowKind, sql: string, modes: string[]): string => JSON.stringify([kind, sql, modes]);

/** The lexer flags for an oracle mode. */
export const modeFlags = (mode: OracleMode) => lexFlags(mode === "DEFAULT" ? [] : [mode]);

/** The tool lexer's tokens for `sql` under `mode`, as `type value` pairs. */
export const lexAll = (sql: string, mode: OracleMode): string[] => {
  const stream = createSqlserverLexer(modeFlags(mode)).lexer.tokenize(createInputStream(sql));
  const out: string[] = [];
  for (let token: Token<SqlserverTokenType> | null = stream.next(); token !== null; token = stream.next()) {
    out.push(`${token.type} ${token.value}`);
  }
  return out;
};

export const tokens = (...list: string[]): LexerReading => ({ tokens: list });
/** One reading for the DEFAULT mode alone. */
export const lexes = (...list: string[]) => ({ DEFAULT: tokens(...list) });

const SENTINELS: SqlRow[] = [
  {
    sql: "SELECT 1",
    expect: "accepted",
    lexer: lexes("ident SELECT", "number 1"),
    note: "sentinel: a batch is accepted",
  },
  {
    sql: "SELECT (1",
    expect: "rejected",
    errors: [102],
    lexer: lexes("ident SELECT", "punc (", "number 1"),
    note: "sentinel: a syntax error is rejected",
  },
  {
    sql: "SELECT * FROM no_such_table",
    expect: "accepted",
    lexer: lexes("ident SELECT", "op *", "ident FROM", "ident no_such_table"),
    note: "sentinel: PARSEONLY is on (otherwise a missing table is error 208)",
  },
  {
    sql: "SELECT @x",
    expect: "invalid",
    errors: [137],
    lexer: lexes("ident SELECT", "variable @x"),
    note: "sentinel: check: an undeclared variable (error 137) is invalid, not rejected",
  },
  {
    sql: 'SELECT * FROM "t"',
    modes: ["QUOTED_IDENTIFIER_OFF", "DEFAULT"],
    expect: { QUOTED_IDENTIFIER_OFF: "rejected", DEFAULT: "accepted" },
    lexer: {
      QUOTED_IDENTIFIER_OFF: tokens("ident SELECT", "op *", "ident FROM", "string t"),
      DEFAULT: tokens("ident SELECT", "op *", "ident FROM", "qident t"),
    },
    note: "sentinel: the mode applies, and the reset before the next mode works",
  },
];

export const ORACLE_ROWS: OracleRow[] = [
  ...SENTINELS,
  ...LEXER_ROWS,
  ...EXPRESSION_ROWS,
  ...TABLE_ROWS,
  ...SELECT_ROWS,
  ...SUBQUERY_EXPRS,
  ...QUERY_TAIL_ROWS,
  ...OBJECT_ROWS,
  ...permissionRows(),
  ...SESSION_ROWS,
  ...SCRIPT_ROWS,
  ...MODULE_ROWS,
  ...PROCEDURAL_ROWS,
  ...DML_ROWS,
];
