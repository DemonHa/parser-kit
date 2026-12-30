// The SQL Server oracle: asks SQL Server 2022 and 2019 about every row of
// oracle-corpus.ts and pins their answers in acceptance.golden.json, pins
// the reserved words each refuses as a name in server-lists.golden.json
// (src/sqlserver/server-lists.ts is generated from it by
// scripts/sqlserver-keywords.mjs), and checks the printer against the
// servers by evaluation (below).
//
// Skipped unless SQLSERVER_ORACLE_2022 and SQLSERVER_ORACLE_2019 hold the two
// servers' URLs. Run it with `pnpm oracle:sqlserver`
// (scripts/sqlserver-oracle.mjs), which starts the servers when they aren't
// given and regenerates the goldens; CI's sql-oracles workflow's sqlserver job runs it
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
//
// Those sessions only parse. The evaluation test opens two more per server
// with PARSEONLY off, one to run and describe, one under SET SHOWPLAN_XML ON:
// an expression and its printed form must give the same value (serialised by
// the server with FOR JSON, which keeps decimals, offsets and binary exactly),
// the same type (sys.dm_exec_describe_first_result_set) and the same
// QueryHash; a condition is evaluated inside CASE WHEN … THEN 1 ELSE 0 END,
// and a statement row column by column. A row's pinned `value` is held to
// both servers too. What evaluation can't reach, the last test asks under
// PARSEONLY: each round-trip source and its printed form get the same answer.
//
// The catalog-snapshot test checks the table statements' printer by building
// tables: each table row (table-rows.ts) the parser reads and a server accepts
// is run, after its setup, in a scratch database, and so is its printed form;
// the catalogs they leave (catalog-snapshot.sql) must be equal.
//
// The query and view tests (T5a) run in `parser_kit_query`, a database seeded
// from fixtures/oracle-schema.sql on each server: each query a server accepts
// that names only the fixture, the printer's query sources and generated
// queries, and their printed forms, must give the same QueryHash (structure),
// the same result shape (describe_first_result_set: names and types, which the
// hash ignores) and the same rows (literals and TOP / OFFSET counts, which the
// hash ignores too); each view row and its printed form must create views with
// the same columns, flags and rows.

import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { stripSpans } from "@parser-kit/core";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import config from "../../../../scripts/sqlserver-oracle.json";
import type { DmlStmt } from "../../src/sqlserver/dml";
import { createSqlserverGrammar, type Expr, type Stmt, type Window } from "../../src/sqlserver/grammar";
import type { EnableTrigger, ModuleStmt, TriggerTarget } from "../../src/sqlserver/modules";
import { createSqlserverPrinter } from "../../src/sqlserver/print";
import { LineTable, splitter } from "../../src/sqlserver/script";
import type { Query, Select, TableRef, ViewStmt } from "../../src/sqlserver/select";
import type { ColumnAttribute, CreateIndex, InlineIndex, Option } from "../../src/sqlserver/tables";
import { condition, expression } from "./arbitraries";
import { CONTROL_ROWS } from "./control-rows";
import { dml as generatedDml } from "./dml-arbitraries";
import { DML_ON_ONLY, DML_PRINTER_CASES, DML_STATEMENTS } from "./dml-corpus";
import { DML_ROWS } from "./dml-rows";
import { CONDITIONS, ON_ONLY, SCALARS, STATEMENTS } from "./expression-corpus";
import { FIXTURES, outsideScratch } from "./fixture-corpus";
import { CANDIDATES } from "./keyword-candidates";
import { MODULE_ON_ONLY, MODULE_STATEMENTS } from "./module-corpus";
import { MODULE_ROWS } from "./module-rows";
import { T8_ROWS } from "./objects-rows";
import { controlProblems, moduleCreatable } from "./oracle-control";
import {
  type CondRow,
  type ExprRow,
  kindOf,
  modesOf,
  ORACLE_ROWS,
  type OracleMode,
  type OracleRow,
  type RowKind,
  rowKey,
  type ServerStatus,
  type StmtRow,
  sentText,
  sessionChange,
  wrap,
} from "./oracle-corpus";
import {
  LEFTOVER_DATABASE,
  LEFTOVER_LOGIN,
  masked,
  prepare,
  RUNNER_NAME,
  RUNNER_PERMISSIONS,
  type RunSecrets,
  rowProblems,
  SCRATCH_DB,
  securityGate,
} from "./oracle-security";
import { open, type Session } from "./oracle-session";
import { runScript, sqlcmdProblem } from "./oracle-sqlcmd";
import { PROCEDURAL_ROWS } from "./procedural-rows";
import { query as generatedQuery } from "./query-arbitraries";
import { QUERY_TAIL_ROWS } from "./query-tail-rows";
import { OBJECT_STATEMENTS, OBJECTS_ON_ONLY, PROCEDURAL_ON_ONLY, PROCEDURAL_STATEMENTS } from "./script-corpus";
import { SELECT_ON_ONLY, SELECT_PRINTER_CASES, SELECT_STATEMENTS } from "./select-corpus";
import { SELECT_ROWS } from "./select-rows";
import { TABLE_ROWS } from "./table-rows";
import { TABLE_STATEMENTS, TABLES_ON_ONLY } from "./tables-corpus";

/** One server's answer under one mode: `errors` (the batch's error numbers, in order) unless accepted. */
export type Answer = { status: ServerStatus; errors?: number[] };

/** One server's answer to a script row: each batch sqlcmd sent, and the line it refused. */
export interface ScriptAnswer {
  batches: Answer[];
  clientError?: number;
}

export interface GoldenEntry {
  kind: RowKind;
  /** The batch as sent (a script row: the script). */
  sql: string;
  modes: OracleMode[];
  /** Empty for a script row, whose answers are `scripts`. */
  v2022: Partial<Record<OracleMode, Answer>>;
  v2019: Partial<Record<OracleMode, Answer>>;
  scripts?: { v2022: ScriptAnswer; v2019: ScriptAnswer };
}

/** One server's list: the candidate words it refuses as a bare name, sorted. */
export interface ServerLists {
  reserved: string[];
}

const servers = [config.servers.v2022, config.servers.v2019] as const;
const urls = servers.map((server) => process.env[server.env]);
const enabled = urls.every((url) => url !== undefined && url !== "");
const REJECTED = new Set<number>(config.rejectedErrors);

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
    await canary(session, server.env);
  }
  return sessions;
};

/**
 * Proves PARSEONLY holds on a session before any row is sent: a CREATE ROLE
 * under it must leave no role. (A batch sent through sp_executesql runs, since
 * a SET there reverts when it returns: probed in T8. The sessions send whole
 * batches, execSqlBatch, where PARSEONLY holds.)
 */
const canary = async (session: Session, label: string): Promise<void> => {
  const name = `parser_kit_canary_${randomBytes(6).toString("hex")}`;
  expect(await session.batch(`CREATE ROLE ${name}`), `${label}: the PARSEONLY canary`).toEqual([]);
  expect(await session.batch("SET PARSEONLY OFF")).toEqual([]);
  const found = await session.row(`SELECT COUNT(*) AS n FROM sys.database_principals WHERE name = '${name}'`);
  if (found.n !== 0) await session.batch(`DROP ROLE ${name}`);
  expect(await session.batch("SET PARSEONLY ON")).toEqual([]);
  expect(found.n, `${label}: a statement sent under PARSEONLY ran`).toBe(0);
};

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
const answerOf = (row: OracleRow, server: "v2022" | "v2019", mode: OracleMode): Answer | undefined => {
  const key = rowKey(kindOf(row), sentText(row), modesOf(row));
  return (RECORDED.get(key) ?? committedGolden().get(key))?.[server][mode];
};

const statusOf = (errors: number[]): Answer =>
  errors.length === 0
    ? { status: "accepted" }
    : { status: errors.some((n) => REJECTED.has(n)) ? "rejected" : "invalid", errors };

// --- the evaluation check ---

/** The names an evaluated expression may read, bound by a derived table on every run. */
const BINDINGS = "FROM (VALUES (7, 2, 3, 'ab', CAST('2020-01-01 10:20:30' AS datetime2))) AS t(a, b, c, s, d)";
const BOUND = new Set(["a", "b", "c", "s", "d"]);
/** Calls whose value changes between two runs. */
const VOLATILE = new Set([
  "getdate",
  "getutcdate",
  "sysdatetime",
  "sysutcdatetime",
  "sysdatetimeoffset",
  "newid",
  "newsequentialid",
  "rand",
  "crypt_gen_random",
  // ODBC's (`{fn NOW()}`, `{fn CURRENT_TIMESTAMP}`)
  "now",
  "curdate",
  "curtime",
  "current_date",
  "current_time",
  "current_timestamp",
]);
/** Forms only SQL Server 2022 reads, so a tree holding one is evaluated on 2022 alone. */
const ONLY_2022_OPS = new Set(["<<", ">>"]);

const nodesOf = (value: unknown, out: { kind: string }[] = []): { kind: string }[] => {
  if (Array.isArray(value)) for (const v of value) nodesOf(v, out);
  else if (value !== null && typeof value === "object") {
    if (typeof (value as { kind?: unknown }).kind === "string") out.push(value as { kind: string });
    for (const v of Object.values(value)) nodesOf(v, out);
  }
  return out;
};

/** Whether the servers can evaluate a tree twice to the same value: bound names, declared variables, stable calls. */
const evaluable = (tree: unknown, declared: ReadonlySet<string> = new Set()): boolean =>
  nodesOf(tree).every((node) => {
    const n = node as unknown as Expr;
    switch (n.kind) {
      case "name":
        return n.parts.length === 1 && BOUND.has(n.parts[0]!.toLowerCase());
      case "variable":
        return declared.has(n.name.toLowerCase());
      case "globalVariable":
      case "dollar":
      case "partition":
      case "nextValue":
        return false;
      case "niladic":
        return n.name.toLowerCase() !== "current_timestamp";
      case "call":
        return n.name.length === 1 && !VOLATILE.has(n.name[0]!.toLowerCase());
      case "odbcCall":
        return !VOLATILE.has(n.name.toLowerCase());
      // `{t '…'}` takes today's date.
      case "odbcLiteral":
        return n.type !== "t";
      // A full-text predicate needs a full-text index.
      case "fulltext":
        return false;
      default: {
        const kind = (node as { kind: string }).kind;
        // A subquery's tables aren't BINDINGS': its own derived tables and VALUES are (the query check runs the rest).
        if (kind === "table" || kind === "function") return false;
        // A named window is bound only by a query's WINDOW clause (the query check's).
        return !(kind === "window" && (node as unknown as Window).name !== undefined);
      }
    }
  });
/** Whether a tree holds a form SQL Server 2019 doesn't read. */
const only2022 = (tree: unknown): boolean =>
  nodesOf(tree).some((node) => {
    const n = node as unknown as Expr;
    return (
      (n.kind === "binary" && ONLY_2022_OPS.has(n.op)) ||
      n.kind === "distinctFrom" ||
      (n.kind === "trim" && n.side !== undefined) ||
      (n.kind === "call" &&
        (n.nulls !== undefined ||
          ["greatest", "least", "approx_percentile_cont", "approx_percentile_disc"].includes(
            n.name.join(".").toLowerCase(),
          ))) ||
      n.kind === "jsonObject" ||
      n.kind === "jsonArray" ||
      ((node as { kind: string }).kind === "window" && (node as unknown as Window).name !== undefined) ||
      ((node as { kind: string }).kind === "select" && (node as unknown as Select).window !== undefined) ||
      only2022Table(node)
    );
  });

/**
 * Whether a table statement's node is a form only SQL Server 2022 reads: the
 * LEDGER and XML_COMPRESSION options, a GENERATED ALWAYS column other than ROW,
 * an ordered columnstore index, and ONLINE's WAIT_AT_LOW_PRIORITY in CREATE
 * INDEX (155 on 2019).
 */
const only2022Table = (node: { kind: string }): boolean => {
  const n = node as unknown as TableNode;
  switch (n.kind) {
    case "option":
      return (
        ["ledger", "xml_compression"].includes(n.name.toLowerCase()) ||
        (n.name.toLowerCase() === "online" && n.options !== undefined)
      );
    case "generated":
      return n.as !== "row";
    case "createIndex":
    case "index":
      return n.order !== undefined;
    default:
      return false;
  }
};
type TableNode = Option | Extract<ColumnAttribute, { kind: "generated" }> | CreateIndex | InlineIndex;

/** What a server made of one expression: its value (FOR JSON's text of `v`) or run-time error, type, and QueryHash. */
interface Outcome {
  value?: string;
  error?: number;
  /** Error numbers that say the server couldn't parse it. */
  parse?: number[];
  type?: string;
  hash?: string | null;
}

const quoted = (text: string) => `N'${text.replace(/'/g, "''")}'`;
const declaredNames = (declare?: string): Set<string> =>
  new Set([...(declare ?? "").matchAll(/@\w+/g)].map((m) => m[0].toLowerCase()));

/** Two sessions on one server, PARSEONLY off: one runs and describes, one is under SHOWPLAN_XML. */
interface Evaluator {
  evaluate(x: string, mode: OracleMode, declare?: string): Promise<Outcome>;
  /** The result columns' names of one statement. */
  columns(stmt: string, mode: OracleMode, declare?: string): Promise<string[] | number>;
  close(): void;
}

const evaluator = async (url: string, server: (typeof servers)[number]): Promise<Evaluator> => {
  const runner = await open(url, { byName: false });
  const planner = await open(url, { byName: false });
  const check = await runner.query(
    "SELECT CAST(SERVERPROPERTY('ProductVersion') AS nvarchar(32)), @@LANGID, " +
      "(SELECT compatibility_level FROM sys.databases WHERE name = DB_NAME())",
  );
  expect(check.rows[0], `${server.env}: version, language and level`).toEqual([
    server.version,
    config.langId,
    server.compatibilityLevel,
  ]);
  let mode: OracleMode | undefined;
  const setMode = async (next: OracleMode) => {
    if (mode === next) return;
    const set = `SET QUOTED_IDENTIFIER ${next === "DEFAULT" ? "ON" : "OFF"}`;
    expect(await runner.batch(set)).toEqual([]);
    expect(await planner.batch("SET SHOWPLAN_XML OFF")).toEqual([]);
    expect(await planner.batch(set)).toEqual([]);
    const want = next === "DEFAULT" ? 1 : 0;
    for (const session of [runner, planner]) {
      const { rows } = await session.query("SELECT SESSIONPROPERTY('QUOTED_IDENTIFIER')");
      expect(rows[0]?.[0], `${server.env}: QUOTED_IDENTIFIER for ${next}`).toBe(want);
    }
    expect(await planner.batch("SET SHOWPLAN_XML ON")).toEqual([]);
    mode = next;
  };
  return {
    async evaluate(x, next, declare) {
      await setMode(next);
      const head = declare !== undefined ? `DECLARE ${declare};\n` : "";
      const inner = `SELECT ${x} AS v ${BINDINGS}`;
      const out: Outcome = {};
      const run = await runner.query(
        `${head}SELECT (SELECT ${x} AS v ${BINDINGS} FOR JSON PATH, INCLUDE_NULL_VALUES, WITHOUT_ARRAY_WRAPPER)`,
      );
      if (run.errors.some((n) => REJECTED.has(n))) return { parse: run.errors };
      if (run.errors.length > 0) out.error = run.errors[0]!;
      else out.value = String(run.rows.at(-1)?.[0]).slice('{"v":'.length, -1);
      const described = await runner.query(
        "SELECT system_type_name, max_length, precision, scale, collation_name, is_nullable, error_number " +
          `FROM sys.dm_exec_describe_first_result_set(${quoted(inner)}, ${declare !== undefined ? quoted(declare) : "NULL"}, 0)`,
      );
      out.type = JSON.stringify(described.rows);
      const plan = await planner.query(`${head}${inner}`);
      const xml = plan.errors.length > 0 ? "" : String(plan.rows.at(-1)?.[0] ?? "");
      out.hash = /QueryHash="(0x[0-9A-F]+)"/.exec(xml)?.[1] ?? null;
      return out;
    },
    async columns(stmt, next, declare) {
      await setMode(next);
      const described = await runner.query(
        `SELECT name, error_number FROM sys.dm_exec_describe_first_result_set(${quoted(stmt)}, ${declare !== undefined ? quoted(declare) : "NULL"}, 0)`,
      );
      const error = described.rows.find((row) => row[1] !== null)?.[1];
      return typeof error === "number" ? error : described.rows.map((row) => String(row[0]));
    },
    close() {
      runner.close();
      planner.close();
    },
  };
};

/** Whether a statement is T3a's list-only SELECT: no clause past its items, and no assignment. */
const listOnly = (stmt: Stmt): stmt is Select =>
  stmt.kind === "select" &&
  Object.keys(stmt).every((key) => key === "kind" || key === "items" || key === "span") &&
  stmt.items.every((item) => item.kind !== "assign");

/** Turns a row's span into the text it covers. */
const slice = (text: string, span: { start: { row: number; col: number }; end: { row: number; col: number } }) => {
  const lines = text.split("\n");
  const offset = (p: { row: number; col: number }) =>
    lines.slice(0, p.row - 1).reduce((n, line) => n + line.length + 1, 0) + p.col;
  return text.slice(offset(span.start), offset(span.end));
};

/**
 * Whether a tree, parsed from `text`, holds a form only SQL Server 2019 reads
 * this way: a TRIM with no side whose argument starts (through operators,
 * COLLATE, members and methods) with a bare name, call or static type whose
 * first word is LEADING, TRAILING or BOTH (2022 reads the word as the side, or
 * refuses the text). A bracketed, quoted or parenthesised start reads alike on
 * both; the printer writes those, which 2022 then reads too.
 */
const only2019 = (tree: unknown, text: string): boolean =>
  nodesOf(tree).some((node) => {
    const n = node as unknown as Expr;
    if (n.kind !== "trim" || n.side !== undefined) return false;
    let first: Expr = n.chars ?? n.from;
    for (;;) {
      if (first.kind === "binary") first = first.left;
      else if (first.kind === "atTimeZone" || first.kind === "collate") first = first.operand;
      else if (first.kind === "member" || first.kind === "method") first = first.object;
      else break;
    }
    // Bare as written: a name, a call or a static type whose text starts with the word itself.
    const word =
      first.kind === "name"
        ? first.parts
        : first.kind === "call"
          ? first.name
          : first.kind === "static"
            ? first.type
            : [];
    const bare = word.length > 0 && !/^["[(]/.test(slice(text, first.span));
    return bare && /^(leading|trailing|both)$/i.test(word[0]!);
  });

/** How many generated expressions and conditions each server evaluates per mode. */
const GENERATED = 120;
const SEED = 20261229;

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
      const scriptServers = servers.map((server, i) => ({
        container: server.container,
        sqlcmd: server.sqlcmd,
        url: urls[i] as string,
      }));
      // Script rows run through sqlcmd: without it, fail rather than write a golden that lacks them.
      const problem = sqlcmdProblem(scriptServers);
      if (problem !== undefined) throw new Error(problem);
      for (const row of ORACLE_ROWS) {
        const modes = modesOf(row);
        const sql = sentText(row);
        const key = rowKey(kindOf(row), sql, modes);
        if (seen.has(key)) throw new Error(`Two corpus rows share ${key}`);
        seen.add(key);
        // A row that changed PARSEONLY, the database or how later rows parse would change every row after it.
        const change = sessionChange(row);
        if (change !== undefined) throw new Error(`A row may not ${change}: ${sql}`);
        const entry: GoldenEntry = { kind: kindOf(row), sql, modes, v2022: {}, v2019: {} };
        if ("script" in row) {
          const [v2022, v2019] = scriptServers.map((server) => {
            const raw = runScript(server, row.script);
            return {
              batches: raw.batches.map(statusOf),
              ...(raw.clientError !== undefined && { clientError: raw.clientError }),
            };
          });
          entry.scripts = { v2022: v2022!, v2019: v2019! };
          golden.push(entry);
          RECORDED.set(key, entry);
          continue;
        }
        // In the row's order on each connection: a DEFAULT answer after an OFF one proves the reset.
        for (const mode of modes) entry.v2022[mode] = await ask(sessions[0]!, sql, mode);
        for (const mode of modes) entry.v2019[mode] = await ask(sessions[1]!, sql, mode);
        golden.push(entry);
        RECORDED.set(key, entry);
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
  it("evaluates each expression and its printed form alike", { timeout: 600_000 }, async () => {
    const printer = createSqlserverPrinter();
    const failures: string[] = [];
    let compared = 0;
    const names = ["v2022", "v2019"] as const;
    for (const [i, url] of urls.entries()) {
      const server = names[i]!;
      const ev = await evaluator(url as string, servers[i]!);
      try {
        /** Compares a text with its printed form; returns the source's outcome. */
        const compare = async (label: string, source: string, printed: string, mode: OracleMode, declare?: string) => {
          compared++;
          const before = await ev.evaluate(source, mode, declare);
          const after = await ev.evaluate(printed, mode, declare);
          if (before.parse !== undefined)
            failures.push(`${server} ${label}: the server can't parse ${source}: ${before.parse}`);
          else if (JSON.stringify(before) !== JSON.stringify(after)) {
            failures.push(
              `${server} ${label}: ${source} → ${JSON.stringify(before)}; printed ${printed} → ${JSON.stringify(after)}`,
            );
          }
          return before;
        };
        const wrapCond = (text: string) => wrap("cond", text).slice("SELECT ".length, -" AS v".length);

        for (const row of ORACLE_ROWS) {
          if ("sql" in row || "script" in row) continue;
          for (const mode of modesOf(row)) {
            if (answerOf(row, server, mode)?.status !== "accepted") continue;
            const grammar = createSqlserverGrammar(mode === "DEFAULT" ? [] : [mode]);
            const declared = declaredNames(row.declare);
            if ("stmt" in row) {
              // A `strict` row the servers accept is one the parser refuses.
              if (row.expect !== "accepted") continue;
              await compareStatements(row, mode, grammar.statements.parse(row.stmt), declared);
              continue;
            }
            const isExpr = "expr" in row;
            const text = isExpr ? (row as ExprRow).expr : (row as CondRow).cond;
            const tree = (isExpr ? grammar.expression : grammar.condition).parse(text);
            if (row.value === undefined && !evaluable(tree, declared)) continue;
            const printed = printer.expr(tree);
            const source = await compare(
              `row "${row.note}"`,
              isExpr ? text : wrapCond(text),
              isExpr ? printed : wrapCond(printed),
              mode,
              row.declare,
            );
            const want = row.value;
            if (want !== undefined) {
              const got = typeof want === "string" ? source.value : source.error;
              const expected = typeof want === "string" ? want : (want as { error: number }).error;
              if (got !== expected)
                failures.push(
                  `${server} row "${row.note}": value ${JSON.stringify(source)}, pinned ${JSON.stringify(want)}`,
                );
            }
          }
        }

        async function compareStatements(row: StmtRow, mode: OracleMode, stmts: Stmt[], declared: Set<string>) {
          for (const [k, stmt] of stmts.entries()) {
            // Only a list-only SELECT is evaluated over BINDINGS: the table statements have the catalog
            // snapshot, and every other query (a clause past the list, a set operation) the query check.
            if (!listOnly(stmt)) return;
            const exprs = stmt.items.map((item) => (item.kind === "expr" ? item.expr : null));
            if (exprs.some((e) => e === null || !evaluable(e, declared))) return;
            const sourceText = slice(row.stmt, stmt.span);
            const printedText = printer.stmt(stmt);
            const before = await ev.columns(sourceText, mode, row.declare);
            const after = await ev.columns(printedText, mode, row.declare);
            compared++;
            if (JSON.stringify(before) !== JSON.stringify(after)) {
              failures.push(
                `${server} row "${row.note}": columns ${JSON.stringify(before)}; printed ${printedText} → ${JSON.stringify(after)}`,
              );
            }
            if (k === 0 && row.columns !== undefined && JSON.stringify(before) !== JSON.stringify(row.columns)) {
              failures.push(
                `${server} row "${row.note}": columns ${JSON.stringify(before)}, pinned ${JSON.stringify(row.columns)}`,
              );
            }
            for (const [j, e] of exprs.entries()) {
              const outcome = await compare(
                `row "${row.note}", column ${j + 1}`,
                slice(row.stmt, e!.span),
                printer.expr(e!),
                mode,
                row.declare,
              );
              const pinned = Array.isArray(row.value) ? row.value[j] : undefined;
              if (k === 0 && pinned !== undefined && outcome.value !== pinned) {
                failures.push(
                  `${server} row "${row.note}", column ${j + 1}: value ${JSON.stringify(outcome)}, pinned ${pinned}`,
                );
              }
            }
          }
        }

        // The printer's round-trip sources and generated expressions, under both modes.
        for (const mode of ["DEFAULT", "QUOTED_IDENTIFIER_OFF"] as const) {
          const grammar = createSqlserverGrammar(mode === "DEFAULT" ? [] : [mode]);
          for (const [isExpr, sources] of [
            [true, SCALARS],
            [false, CONDITIONS],
          ] as const) {
            for (const text of sources) {
              const tree = (isExpr ? grammar.expression : grammar.condition).parse(text);
              if (!evaluable(tree) || (server === "v2019" ? only2022(tree) : only2019(tree, text))) continue;
              const printed = printer.expr(tree);
              await compare(
                `source, ${mode}`,
                isExpr ? text : wrapCond(text),
                isExpr ? printed : wrapCond(printed),
                mode,
              );
            }
          }
          const options = { evaluable: true, v2019: server === "v2019" };
          for (const text of fc.sample(expression(options), { numRuns: GENERATED, seed: SEED })) {
            await compare(`generated, ${mode}`, text, printer.expr(grammar.expression.parse(text)), mode);
          }
          for (const text of fc.sample(condition(options), { numRuns: GENERATED, seed: SEED })) {
            await compare(
              `generated, ${mode}`,
              wrapCond(text),
              wrapCond(printer.expr(grammar.condition.parse(text))),
              mode,
            );
          }
        }
      } finally {
        ev.close();
      }
    }
    console.log(`[oracle] compared ${compared} expressions and statements on both servers`);
    expect(failures).toEqual([]);
  });
  it("answers each round-trip source and its printed form alike under PARSEONLY", { timeout: 600_000 }, async () => {
    // What evaluation can't reach (unbound names, unusual quoting, calls to
    // unknown functions): the printed form must parse, or fail, as its source does.
    const sessions = await openAll();
    const printer = createSqlserverPrinter();
    const failures: string[] = [];
    let compared = 0;
    try {
      for (const mode of ["DEFAULT", "QUOTED_IDENTIFIER_OFF"] as const) {
        const grammar = createSqlserverGrammar(mode === "DEFAULT" ? [] : [mode]);
        const on = mode === "DEFAULT";
        // [source, printed, its tree, the text it was parsed from]: a source is asked only of the
        // servers that read it as the tree does.
        type Pair = [string, string, unknown, string];
        const pairs: Pair[] = [
          ...[...SCALARS, ...(on ? ON_ONLY.scalars : [])].map((text): Pair => {
            const tree = grammar.expression.parse(text);
            return [wrap("expr", text), wrap("expr", printer.expr(tree)), tree, text];
          }),
          ...CONDITIONS.map((text): Pair => {
            const tree = grammar.condition.parse(text);
            return [wrap("cond", text), wrap("cond", printer.expr(tree)), tree, text];
          }),
          ...[
            ...STATEMENTS,
            ...(on ? ON_ONLY.statements : []),
            ...TABLE_STATEMENTS,
            ...(on ? TABLES_ON_ONLY : []),
            ...SELECT_STATEMENTS,
            ...(on ? SELECT_ON_ONLY : []),
            ...OBJECT_STATEMENTS,
            ...(on ? OBJECTS_ON_ONLY : []),
            ...DML_STATEMENTS,
            ...(on ? DML_ON_ONLY : []),
            // A source that changed the session (SET OFFSETS, FIPS_FLAGGER, …) would change every pair after it.
            ...[
              ...PROCEDURAL_STATEMENTS,
              ...(on ? PROCEDURAL_ON_ONLY : []),
              ...MODULE_STATEMENTS,
              ...(on ? MODULE_ON_ONLY : []),
            ].filter((text) => sessionChange({ stmt: text, expect: "accepted", note: text }) === undefined),
          ].map((text): Pair => {
            const tree = grammar.statements.parse(text);
            return [text, printer.statements(tree), tree, text];
          }),
        ];
        for (const [i, session] of sessions.entries()) {
          expect(await session.batch(`SET QUOTED_IDENTIFIER ${on ? "ON" : "OFF"}`)).toEqual([]);
          for (const [source, printed, tree, text] of pairs) {
            if (i === 0 ? only2019(tree, text) : only2022(tree)) continue;
            compared++;
            const before = statusOf(await session.batch(source));
            const after = statusOf(await session.batch(printed));
            if (JSON.stringify(before) !== JSON.stringify(after)) {
              failures.push(
                `${servers[i]!.env} ${mode}: ${source} → ${JSON.stringify(before)}; printed ${printed} → ${JSON.stringify(after)}`,
              );
            }
          }
          expect(await session.batch("SET QUOTED_IDENTIFIER ON")).toEqual([]);
        }
      }
    } finally {
      for (const session of sessions) session.close();
    }
    console.log(`[oracle] compared ${compared} printed forms under PARSEONLY`);
    expect(failures).toEqual([]);
  });

  it("creates each table row's tables from the row and from its printed form alike", { timeout: 900_000 }, async () => {
    // For every table row a server accepts under a mode (and the parser reads), on that server: a
    // scratch database emptied (or made afresh, see EMPTY_SCRATCH), the row's setup, then the row, then the catalog snapshot; the same
    // again with the printed form. The two snapshots must be equal, and the row must run, unless
    // its `snapshot` names why not (then both texts must fail alike).
    const printer = createSqlserverPrinter();
    const started = Date.now();
    const failures: string[] = [];
    let compared = 0;
    const names = ["v2022", "v2019"] as const;
    await Promise.all(
      urls.map(async (url, i) => {
        const server = names[i]!;
        const session = await open(url as string, { byName: false });
        try {
          const found = await session.query(
            "SELECT CAST(SERVERPROPERTY('ProductVersion') AS nvarchar(32)), CAST(SERVERPROPERTY('InstanceDefaultDataPath') AS nvarchar(400))",
          );
          expect(found.rows[0]?.[0], `${server}: server version`).toBe(servers[i]!.version);
          const path = String(found.rows[0]?.[1]);
          const snapshotQuery = catalogQuery(server);
          // A row that needed a fresh database leaves one the next row can't empty.
          let dirty = true;
          for (const row of TABLE_ROWS) {
            if (!("stmt" in row) || row.expect !== "accepted") continue;
            for (const mode of modesOf(row)) {
              if (answerOf(row, server, mode)?.status !== "accepted") continue;
              const exemption = typeof row.snapshot === "string" ? row.snapshot : row.snapshot?.[mode];
              const tree = createSqlserverGrammar(mode === "DEFAULT" ? [] : [mode]).statements.parse(row.stmt);
              const printed = printer.statements(tree);
              const label = `${server} ${mode} "${row.note}"`;
              const fresh = needsFresh(row);
              const temps = tempNames(tree, row);
              const before = await createIn(session, row, row.stmt, mode, path, snapshotQuery, temps, fresh || dirty);
              const after = await createIn(session, row, printed, mode, path, snapshotQuery, temps, fresh);
              dirty = fresh;
              compared++;
              if (before.setup.length > 0) failures.push(`${label}: its setup fails: ${before.setup.join(", ")}`);
              else if (exemption !== undefined) {
                if (before.errors.length === 0)
                  failures.push(`${label}: runs, so its snapshot exemption (${exemption}) is stale`);
                else if (JSON.stringify(before.errors) !== JSON.stringify(after.errors))
                  failures.push(`${label}: fails with ${before.errors}; printed ${printed} fails with ${after.errors}`);
              } else if (before.errors.length > 0) {
                failures.push(`${label}: fails with ${before.errors} (give it a setup, or a snapshot exemption)`);
              } else if (after.errors.length > 0) {
                failures.push(`${label}: printed ${printed} fails with ${after.errors}`);
              } else if (before.catalog !== after.catalog) {
                failures.push(
                  `${label}: the catalog differs from the printed form's: ${printed}\n  ${before.catalog}\n  ${after.catalog}`,
                );
              }
            }
          }
          await dropScratch(session);
        } finally {
          session.close();
        }
      }),
    );
    console.log(
      `[oracle] created ${compared} table rows and their printed forms in ${((Date.now() - started) / 1000).toFixed(1)} s`,
    );
    expect(failures).toEqual([]);
  });

  it("runs each query and its printed form alike over the seeded schema", { timeout: 900_000 }, async () => {
    // QueryHash sees structure (operand order, qualification, JOIN or comma, ON sides, set
    // operators) but not literals, aliases or TOP / OFFSET counts; the result shape sees names
    // and types; the rows see values and counts. A text that fails must fail alike.
    const printer = createSqlserverPrinter();
    const failures: string[] = [];
    const counts: string[] = [];
    const names = ["v2022", "v2019"] as const;
    await Promise.all(
      urls.map(async (url, i) => {
        const server = names[i]!;
        const db = await seedQueryDatabase(url as string);
        const runner = await open(db, { byName: false });
        const planner = await open(db, { byName: false });
        let mode: OracleMode | undefined;
        const setMode = async (next: OracleMode) => {
          if (mode === next) return;
          const set = `SET QUOTED_IDENTIFIER ${next === "DEFAULT" ? "ON" : "OFF"}`;
          expect(await runner.batch(set)).toEqual([]);
          expect(await planner.batch("SET SHOWPLAN_XML OFF")).toEqual([]);
          expect(await planner.batch(set)).toEqual([]);
          expect(await planner.batch("SET SHOWPLAN_XML ON")).toEqual([]);
          mode = next;
        };
        let eligible = 0;
        let compared = 0;
        let generated = 0;
        try {
          /** Runs a text and its printed form; returns whether the source ran. */
          const check = async (label: string, text: string, tree: Query, next: OracleMode, declare?: string) => {
            await setMode(next);
            const printed = printer.stmt(tree);
            const into = intoTarget(tree);
            const before = await runQuery(runner, planner, text, tree, into, declare);
            const after = await runQuery(runner, planner, printed, tree, into, declare);
            if (JSON.stringify(before) !== JSON.stringify(after)) {
              failures.push(
                `${server} ${label}: ${text}\n  → ${JSON.stringify(before)}\n  printed ${printed}\n  → ${JSON.stringify(after)}`,
              );
            }
            return before.errors.length === 0;
          };
          for (const row of [...SELECT_ROWS, ...QUERY_TAIL_ROWS]) {
            if (row.expect !== "accepted") continue;
            for (const m of modesOf(row)) {
              if (answerOf(row, server, m)?.status !== "accepted") continue;
              const tree = createSqlserverGrammar(m === "DEFAULT" ? [] : [m]).statements.parse(row.stmt);
              if (tree.length !== 1 || !isQuery(tree[0]!) || !runnable(tree[0]!)) continue;
              eligible++;
              if (await check(`row "${row.note}", ${m}`, row.stmt, tree[0]!, m, row.declare)) compared++;
            }
          }
          for (const text of SELECT_PRINTER_CASES) {
            const tree = createSqlserverGrammar().statements.parse(text);
            if (tree.length !== 1 || !isQuery(tree[0]!) || !runnable(tree[0]!)) continue;
            if (server === "v2019" && only2022(tree)) continue;
            await check("printer case", text, tree[0]!, "DEFAULT");
          }
          for (const m of ["DEFAULT", "QUOTED_IDENTIFIER_OFF"] as const) {
            const grammar = createSqlserverGrammar(m === "DEFAULT" ? [] : [m]);
            const options = { runnable: true, v2019: server === "v2019" };
            for (const text of fc.sample(generatedQuery(options), { numRuns: GENERATED_QUERIES, seed: SEED })) {
              const tree = grammar.statements.parse(text)[0] as Query;
              if (await check(`generated, ${m}`, text, tree, m)) generated++;
            }
          }
        } finally {
          runner.close();
          planner.close();
          await dropQueryDatabase(url as string);
        }
        counts.push(`${server}: ${compared} of ${eligible} eligible rows ran, ${generated} generated queries ran`);
        // MySQL M5's floor: a fixture drift that turns runs into binding errors fails here.
        if (compared < eligible * 0.6) failures.push(`${server}: only ${compared} of ${eligible} eligible rows ran`);
        // Generated expressions often fail at run time (a type, an overflow, a zero divisor), and then
        // the printed form must fail alike; a quarter must run, or the generator has drifted.
        if (generated < GENERATED_QUERIES * 2 * 0.25)
          failures.push(`${server}: only ${generated} generated queries ran`);
      }),
    );
    console.log(`[oracle] queries: ${counts.join("; ")}`);
    expect(failures).toEqual([]);
  });

  it("creates each object row from the row and from its printed form alike", { timeout: 600_000 }, async () => {
    // T8's objects check: every T8 row a server reads, that the allowlist lets run (no `parseOnly` reason), is
    // run by a non-sysadmin runner in a scratch database it owns: emptied, the row's setup, the row, then a
    // snapshot; the same again with the printed form. Only on the oracle's own containers (securityGate).
    const gate = securityGate(process.env);
    if (!gate.run) {
      if (gate.fail) throw new Error(gate.reason);
      console.log(`[oracle] the objects check is skipped: ${gate.reason}`);
      return;
    }
    const printer = createSqlserverPrinter();
    const grammar = createSqlserverGrammar();
    const started = Date.now();
    const names = ["v2022", "v2019"] as const;
    const counts = await Promise.all(
      urls.map(async (url, i) => {
        const server = names[i]!;
        const secrets: RunSecrets = {
          suffix: randomBytes(3).toString("hex"),
          password: `Aa1-${randomBytes(16).toString("hex")}`,
        };
        const runner = {
          name: `parser_kit_t8_${randomBytes(6).toString("hex")}`,
          password: `Aa1-${randomBytes(16).toString("hex")}`,
        };
        const hide = (text: string) => masked(text, secrets, runner);
        try {
          return await objectsCheck(server, url as string, secrets, runner, grammar, printer);
        } catch (error) {
          // Never a password, the runner's name or a substituted text in what the test reports.
          throw new Error(hide(error instanceof Error ? error.message : String(error)));
        }
      }),
    );
    console.log(
      `[oracle] ran ${counts.map((c, i) => `${c.ran} object rows on ${names[i]}`).join(", ")} in ${((Date.now() - started) / 1000).toFixed(1)} s`,
    );
    const failures = counts.flatMap((c) => c.failures);
    expect(failures).toEqual([]);
  });

  it("creates each view from the row and from its printed form alike", { timeout: 600_000 }, async () => {
    const printer = createSqlserverPrinter();
    const failures: string[] = [];
    let compared = 0;
    const names = ["v2022", "v2019"] as const;
    await Promise.all(
      urls.map(async (url, i) => {
        const server = names[i]!;
        const db = await seedQueryDatabase(url as string);
        const session = await open(db, { byName: false });
        try {
          for (const row of [...SELECT_ROWS, ...QUERY_TAIL_ROWS]) {
            if (row.expect !== "accepted" || answerOf(row, server, "DEFAULT")?.status !== "accepted") continue;
            const tree = createSqlserverGrammar().statements.parse(row.stmt);
            const view = tree[0] as ViewStmt;
            if (view.kind !== "createView" && view.kind !== "alterView") continue;
            const name = view.name.map((part) => `[${part.replace(/]/g, "]]")}]`).join(".");
            const outcomes: string[] = [];
            for (const text of [row.stmt, printer.stmt(view)]) {
              await session.batch(`DROP VIEW IF EXISTS ${name}`);
              if (view.kind === "alterView") await session.batch(`CREATE VIEW ${name} AS SELECT 1 x`);
              const errors = await session.batch(text);
              const id = `OBJECT_ID(${quoted(name)})`;
              const columns = await session.query(
                "SELECT c.name, TYPE_NAME(c.user_type_id), c.max_length, c.precision, c.scale, c.is_nullable " +
                  `FROM sys.columns c WHERE c.object_id = ${id} ORDER BY c.column_id`,
              );
              const flags = await session.query(
                "SELECT v.with_check_option, v.has_opaque_metadata, m.is_schema_bound, " +
                  "CASE WHEN m.definition IS NULL THEN 1 ELSE 0 END " +
                  `FROM sys.views v JOIN sys.sql_modules m ON m.object_id = v.object_id WHERE v.object_id = ${id}`,
              );
              const rows =
                errors.length === 0 && !randomRows(view)
                  ? await session.query(`SELECT * FROM ${name}`)
                  : { rows: [], errors: [] };
              outcomes.push(
                JSON.stringify({
                  errors,
                  columns: columns.rows,
                  flags: flags.rows,
                  rows: rows.rows.map((r) => JSON.stringify(r.map(cell))).sort(),
                }),
              );
              await session.batch(`DROP VIEW IF EXISTS ${name}`);
            }
            compared++;
            if (outcomes[0] !== outcomes[1]) {
              failures.push(
                `${server} row "${row.note}": ${outcomes[0]}\n  printed ${printer.stmt(view)}: ${outcomes[1]}`,
              );
            }
          }
        } finally {
          session.close();
          await dropQueryDatabase(url as string);
        }
      }),
    );
    console.log(`[oracle] created ${compared} views and their printed forms`);
    expect(failures).toEqual([]);
  });

  it("creates each module from the row and from its printed form alike", { timeout: 900_000 }, async () => {
    // T6b. For every module row a server accepts under a mode, on that server: the scratch database
    // emptied, the fixed preamble and the row's setup (and, for ALTER, a stub of the same kind), then the
    // row, then the module snapshot; the same again with the printed form. Both must run, and the
    // snapshots must be equal, unless the row's `snapshot` says why it can't run (then both fail alike).
    // Temporary procedures and anything `staysInScratch` refuses are never created.
    const printer = createSqlserverPrinter();
    const failures: string[] = [];
    let compared = 0;
    const started = Date.now();
    const names = ["v2022", "v2019"] as const;
    await Promise.all(
      urls.map(async (url, i) => {
        const server = names[i]!;
        const session = await open(url as string, { byName: false });
        try {
          let dirty = true;
          for (const row of MODULE_ROWS) {
            // T9: a parse-only row (a body naming a principal, a DDL trigger's T9 body) is never created.
            if (row.expect !== "accepted" || !moduleCreatable(row)) continue;
            for (const mode of modesOf(row)) {
              if (answerOf(row, server, mode)?.status !== "accepted") continue;
              const grammar = createSqlserverGrammar(mode === "DEFAULT" ? [] : [mode]);
              const tree = grammar.statements.parse(row.stmt);
              const module = tree[0] as ModuleStmt;
              if (module.name.at(-1)!.startsWith("#") || !staysInScratch(tree)) continue;
              const printed = printer.statements(tree);
              const label = `${server} ${mode} "${row.note}"`;
              const reread = grammar.statements.parse(printed);
              if (!staysInScratch(reread)) {
                failures.push(`${label}: the printed form leaves the scratch database: ${printed}`);
                continue;
              }
              const setup = [...MODULE_PREAMBLE, ...[row.setup ?? []].flat(), ...stubFor(module)];
              const before = await runModule(session, setup, row.stmt, mode, dirty);
              const after = await runModule(session, setup, printed, mode, false);
              dirty = false;
              compared++;
              const exemption = typeof row.snapshot === "string" ? row.snapshot : row.snapshot?.[mode];
              if (before.setup.length > 0) failures.push(`${label}: its setup fails: ${before.setup.join(", ")}`);
              else if (exemption !== undefined) {
                if (before.errors.length === 0)
                  failures.push(`${label}: runs, so its exemption (${exemption}) is stale`);
                else if (JSON.stringify(before.errors) !== JSON.stringify(after.errors))
                  failures.push(`${label}: fails with ${before.errors}; printed ${printed} fails with ${after.errors}`);
              } else if (before.errors.length > 0) failures.push(`${label}: fails with ${before.errors}`);
              else if (after.errors.length > 0)
                failures.push(`${label}: printed ${printed} fails with ${after.errors}`);
              else if (before.catalog !== after.catalog)
                failures.push(`${label}: printed ${printed}\n  ${before.catalog}\n  ${after.catalog}`);
            }
          }
          await dropScratch(session);
        } finally {
          session.close();
        }
      }),
    );
    console.log(
      `[oracle] created ${compared} modules and their printed forms in ${((Date.now() - started) / 1000).toFixed(1)} s`,
    );
    expect(failures).toEqual([]);
  });

  it("enables and disables triggers from the row and from its printed form alike", { timeout: 600_000 }, async () => {
    // T6b. Only rows made of top-level ENABLE / DISABLE TRIGGER statements on an object or DATABASE run
    // (`enableOnly`): any other statement a row holds is PARSEONLY only. Each runs after its setup, which
    // makes triggers in both states, then every trigger's is_disabled is read; the same for the printed
    // form, from the same setup.
    const printer = createSqlserverPrinter();
    const failures: string[] = [];
    let compared = 0;
    const names = ["v2022", "v2019"] as const;
    await Promise.all(
      urls.map(async (url, i) => {
        const server = names[i]!;
        const session = await open(url as string, { byName: false });
        try {
          let dirty = true;
          for (const row of PROCEDURAL_ROWS) {
            if (row.expect !== "accepted" || row.declare !== undefined) continue;
            for (const mode of modesOf(row)) {
              if (answerOf(row, server, mode)?.status !== "accepted") continue;
              const grammar = createSqlserverGrammar(mode === "DEFAULT" ? [] : [mode]);
              const tree = grammar.statements.parse(row.stmt);
              if (!enableOnly(tree)) continue;
              const printed = printer.statements(tree);
              const label = `${server} ${mode} "${row.note}"`;
              if (!enableOnly(grammar.statements.parse(printed))) {
                failures.push(
                  `${label}: the printed form isn't only ENABLE / DISABLE in the scratch database: ${printed}`,
                );
                continue;
              }
              const setup = [row.setup ?? []].flat();
              const before = await runModule(session, setup, row.stmt, mode, dirty, TRIGGER_STATES);
              const after = await runModule(session, setup, printed, mode, false, TRIGGER_STATES);
              dirty = false;
              compared++;
              const exemption = typeof row.snapshot === "string" ? row.snapshot : row.snapshot?.[mode];
              if (before.setup.length > 0) failures.push(`${label}: its setup fails: ${before.setup.join(", ")}`);
              else if (exemption !== undefined) {
                if (before.errors.length === 0)
                  failures.push(`${label}: runs, so its exemption (${exemption}) is stale`);
                else if (JSON.stringify(before.errors) !== JSON.stringify(after.errors))
                  failures.push(`${label}: fails with ${before.errors}; printed ${printed} fails with ${after.errors}`);
              } else if (before.errors.length > 0) failures.push(`${label}: fails with ${before.errors}`);
              else if (after.errors.length > 0)
                failures.push(`${label}: printed ${printed} fails with ${after.errors}`);
              else if (before.catalog !== after.catalog)
                failures.push(`${label}: printed ${printed}\n  ${before.catalog}\n  ${after.catalog}`);
            }
          }
          await dropScratch(session);
        } finally {
          session.close();
        }
      }),
    );
    console.log(`[oracle] ran ${compared} ENABLE / DISABLE TRIGGER rows and their printed forms`);
    expect(compared).toBeGreaterThan(10);
    expect(failures).toEqual([]);
  });

  it("runs each fixture and its printed form alike in a scratch database", { timeout: 900_000 }, async () => {
    // T6b, schema import end to end: each fixture (and the SSMS-shaped one with CRLF line ends, as SSMS
    // writes it) runs batch by batch, as the splitter splits it, in a fresh scratch database on a fresh
    // session (its own SETs change the session); then the catalog (tables, modules, views' columns,
    // extended properties) is read. The same for its printed form, which is re-parsed first and must be
    // the same tree and stay in the scratch database. No batch may fail.
    const printer = createSqlserverPrinter();
    const grammar = createSqlserverGrammar();
    const failures: string[] = [];
    let ran = 0;
    const started = Date.now();
    const sources = [...FIXTURES].flatMap(([name, text]): [string, string][] =>
      name.startsWith("ssms-generate")
        ? [
            [name, text],
            [`${name} (CRLF)`, text.replace(/\r?\n/g, "\r\n")],
          ]
        : [[name, text]],
    );
    const names = ["v2022", "v2019"] as const;
    await Promise.all(
      urls.map(async (url, i) => {
        const server = names[i]!;
        for (const [name, text] of sources) {
          const batches = grammar.script.parse(text);
          const printed = printer.script(batches);
          const label = `${server} ${name}`;
          const reread = grammar.script.parse(printed);
          const outside = outsideScratch(batches) ?? outsideScratch(reread);
          if (outside !== undefined) {
            failures.push(`${label}: holds ${outside}, never run`);
            continue;
          }
          if (JSON.stringify(stripSpans(reread)) !== JSON.stringify(stripSpans(batches))) {
            failures.push(`${label}: the printed form reads as another script, never run`);
            continue;
          }
          const before = await runScriptIn(url as string, server, text);
          const after = await runScriptIn(url as string, server, printed);
          ran++;
          if (before.errors.length > 0) failures.push(`${label}: fails: ${before.errors.join("; ")}`);
          else if (after.errors.length > 0)
            failures.push(`${label}: its printed form fails: ${after.errors.join("; ")}`);
          else if (before.catalog !== after.catalog)
            failures.push(`${label}: the catalogs differ\n  ${before.catalog}\n  ${after.catalog}`);
          else if (!before.catalog.includes('"module"')) failures.push(`${label}: created no module`);
        }
      }),
    );
    console.log(
      `[oracle] ran ${ran} fixtures and their printed forms in ${((Date.now() - started) / 1000).toFixed(1)} s`,
    );
    expect(ran).toBe(sources.length * 2);
    expect(failures).toEqual([]);
  });

  it("runs each control-flow batch and its printed form alike", { timeout: 600_000 }, async () => {
    // T9 (oracle-control.ts): each `run: true` row the allowlist admits, and its printed form, each on a
    // fresh session in the seeded query database under the row's mode, give the same events (messages,
    // errors, result sets and rows, in order) and leave no transaction open.
    const printer = createSqlserverPrinter();
    const failures: string[] = [];
    const counts: string[] = [];
    const started = Date.now();
    const names = ["v2022", "v2019"] as const;
    await Promise.all(
      urls.map(async (url, i) => {
        const server = names[i]!;
        const db = await seedQueryDatabase(url as string);
        let compared = 0;
        const traceOf = async (text: string, mode: OracleMode): Promise<string[]> => {
          const session = await open(db, { byName: false });
          try {
            expect(await session.batch(`SET QUOTED_IDENTIFIER ${mode === "DEFAULT" ? "ON" : "OFF"}`)).toEqual([]);
            const events = await session.trace(text);
            const open_ = await session.query("SELECT @@TRANCOUNT");
            if (open_.rows[0]?.[0] !== 0) events.push(`open transactions ${String(open_.rows[0]?.[0])}`);
            return events;
          } finally {
            session.close();
          }
        };
        try {
          for (const row of CONTROL_ROWS) {
            if (row.run !== true || row.expect !== "accepted") continue;
            for (const mode of modesOf(row)) {
              if (answerOf(row, server, mode)?.status !== "accepted") continue;
              const grammar = createSqlserverGrammar(mode === "DEFAULT" ? [] : [mode]);
              const tree = grammar.statements.parse(row.stmt);
              const printed = printer.statements(tree);
              const label = `${server} ${mode} "${row.note}"`;
              const problems = [...controlProblems(tree), ...controlProblems(grammar.statements.parse(printed))];
              if (problems.length > 0) {
                failures.push(`${label}: the allowlist refuses it: ${problems.join("; ")}`);
                continue;
              }
              const before = await traceOf(row.stmt, mode);
              const after = await traceOf(printed, mode);
              compared++;
              // No run may leave a transaction open (the allowlist admits none; this is the check of that).
              for (const [form, events] of [
                ["the row", before],
                ["its printed form", after],
              ] as const) {
                if (events.some((e) => e.startsWith("open transactions"))) {
                  failures.push(`${label}: ${form} leaves a transaction open`);
                }
              }
              if (JSON.stringify(before) !== JSON.stringify(after)) {
                failures.push(
                  `${label}: ${row.stmt}\n  → ${JSON.stringify(before)}\n  printed ${printed}\n  → ${JSON.stringify(after)}`,
                );
              }
            }
          }
        } finally {
          await dropQueryDatabase(url as string);
        }
        counts.push(`${server}: ${compared} rows`);
        if (compared < 40) failures.push(`${server}: only ${compared} control-flow rows ran`);
      }),
    );
    console.log(`[oracle] control flow: ${counts.join("; ")} in ${((Date.now() - started) / 1000).toFixed(1)} s`);
    expect(failures).toEqual([]);
  });

  it("runs each DML statement and its printed form alike over the seeded schema", { timeout: 600_000 }, async () => {
    // Each in a transaction rolled back after it, beside its printed form: the same QueryHashes and
    // statement types (SHOWPLAN_XML), errors, row count, OUTPUT rows and contents of t and u after it
    // (and of a declared OUTPUT INTO table variable). Rows that may pick different rows on two runs
    // (DML TOP, UPDATE … FROM, a MERGE UPDATE) compare their errors, counts and plans only.
    const printer = createSqlserverPrinter();
    const failures: string[] = [];
    const counts: string[] = [];
    const started = Date.now();
    const names = ["v2022", "v2019"] as const;
    await Promise.all(
      urls.map(async (url, i) => {
        const server = names[i]!;
        const db = await seedQueryDatabase(url as string);
        const runner = await open(db, { byName: false });
        const planner = await open(db, { byName: false });
        let mode: OracleMode | undefined;
        const setMode = async (next: OracleMode) => {
          if (mode === next) return;
          const set = `SET QUOTED_IDENTIFIER ${next === "DEFAULT" ? "ON" : "OFF"}`;
          expect(await runner.batch(set)).toEqual([]);
          expect(await planner.batch("SET SHOWPLAN_XML OFF")).toEqual([]);
          expect(await planner.batch(set)).toEqual([]);
          expect(await planner.batch("SET SHOWPLAN_XML ON")).toEqual([]);
          mode = next;
        };
        let eligible = 0;
        let compared = 0;
        let generated = 0;
        // The row counts the statements gave: a check that read a count the statement didn't make would see one only.
        const rowCounts = new Set<unknown>();
        try {
          const check = async (label: string, text: string, tree: DmlStmt, next: OracleMode, declare?: string) => {
            await setMode(next);
            const printed = printer.stmt(tree);
            const before = await runDml(runner, planner, text, tree, declare);
            const after = await runDml(runner, planner, printed, tree, declare);
            if (before.errors.length === 0) rowCounts.add(before.count);
            if (JSON.stringify(before) !== JSON.stringify(after)) {
              failures.push(
                `${server} ${label}: ${text}\n  → ${JSON.stringify(before)}\n  printed ${printed}\n  → ${JSON.stringify(after)}`,
              );
            }
            return before.errors.length === 0;
          };
          for (const row of DML_ROWS) {
            if (row.expect !== "accepted") continue;
            for (const m of modesOf(row)) {
              if (answerOf(row, server, m)?.status !== "accepted") continue;
              const tree = createSqlserverGrammar(m === "DEFAULT" ? [] : [m]).statements.parse(row.stmt);
              if (tree.length !== 1 || !isDml(tree[0]!) || !dmlRunnable(tree[0]!, row.declare)) continue;
              if (server === "v2019" && only2022(tree)) continue;
              eligible++;
              if (await check(`row "${row.note}", ${m}`, row.stmt, tree[0]!, m, row.declare)) compared++;
            }
          }
          for (const text of DML_PRINTER_CASES) {
            const tree = createSqlserverGrammar().statements.parse(text);
            if (tree.length !== 1 || !isDml(tree[0]!) || !dmlRunnable(tree[0]!)) continue;
            await check("printer case", text, tree[0]!, "DEFAULT");
          }
          for (const m of ["DEFAULT", "QUOTED_IDENTIFIER_OFF"] as const) {
            const grammar = createSqlserverGrammar(m === "DEFAULT" ? [] : [m]);
            for (const text of fc.sample(generatedDml({ runnable: true }), { numRuns: GENERATED_DML, seed: SEED })) {
              const tree = grammar.statements.parse(text)[0] as DmlStmt;
              if (await check(`generated, ${m}`, text, tree, m)) generated++;
            }
          }
        } finally {
          runner.close();
          planner.close();
          await dropQueryDatabase(url as string);
        }
        counts.push(`${server}: ${compared} of ${eligible} eligible rows ran, ${generated} generated statements ran`);
        // The query check's floors: a fixture drift that turns runs into binding errors fails here.
        if (compared < eligible * 0.6) failures.push(`${server}: only ${compared} of ${eligible} eligible rows ran`);
        if (generated < GENERATED_DML * 2 * 0.25)
          failures.push(`${server}: only ${generated} generated statements ran`);
        if (rowCounts.size < 3) failures.push(`${server}: the statements' row counts were all ${[...rowCounts]}`);
      }),
    );
    console.log(`[oracle] DML: ${counts.join("; ")} in ${((Date.now() - started) / 1000).toFixed(1)} s`);
    expect(failures).toEqual([]);
  });
});

// --- the query and view checks ---

const QUERY_DB = "parser_kit_query";
/** Generated queries per mode and server. */
const GENERATED_QUERIES = 100;
/** The fixture's tables, view and function (fixtures/oracle-schema.sql), lower case. */
const FIXTURE = new Set(["t", "u", "vt", "f", "tt", "tt_history"]);

/** Makes `parser_kit_query` afresh on one server from the fixture; returns a URL that opens it. */
const seedQueryDatabase = async (url: string): Promise<string> => {
  await dropQueryDatabase(url);
  const master = await open(url);
  try {
    expect(await master.batch(`CREATE DATABASE ${QUERY_DB}`)).toEqual([]);
  } finally {
    master.close();
  }
  const db = new URL(url);
  db.pathname = `/${QUERY_DB}`;
  const session = await open(db.toString());
  try {
    const fixture = readFileSync(new URL("./fixtures/oracle-schema.sql", import.meta.url), "utf8");
    for (const batch of fixture.split(/^GO\s*$/m).map((b) => b.trim())) {
      if (batch !== "") expect(await session.batch(batch), batch).toEqual([]);
    }
  } finally {
    session.close();
  }
  return db.toString();
};

const dropQueryDatabase = async (url: string): Promise<void> => {
  const master = await open(url);
  try {
    await master.batch(
      `IF DB_ID(N'${QUERY_DB}') IS NOT NULL BEGIN ALTER DATABASE ${QUERY_DB} SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE ${QUERY_DB}; END`,
    );
  } finally {
    master.close();
  }
};

// --- the DML check ---

/** Generated DML statements per mode and server. */
const GENERATED_DML = 60;

const isDml = (stmt: Stmt): stmt is DmlStmt =>
  stmt.kind === "insert" ||
  stmt.kind === "update" ||
  stmt.kind === "delete" ||
  stmt.kind === "merge" ||
  stmt.kind === "truncateTable";

/** A one- or two-part (`dbo.`) name of one of `names`. */
const named = (name: readonly string[], names: ReadonlySet<string>): boolean =>
  (name.length === 1 || (name.length === 2 && name[0]!.toLowerCase() === "dbo")) &&
  names.has(name.at(-1)!.toLowerCase());

/** The table variables a row's `declare` declares, lower case. */
const declaredTables = (declare: string | undefined): Set<string> =>
  new Set([...(declare ?? "").matchAll(/(@\w+)\s+TABLE\b/gi)].map((m) => m[1]!.toLowerCase()));
/** Every variable a row's `declare` declares, lower case. */
const declaredVariables = (declare: string | undefined): Set<string> =>
  new Set([...(declare ?? "").matchAll(/(@\w+)/g)].map((m) => m[1]!.toLowerCase()));

/**
 * Whether a DML statement runs over the fixture alike twice: it writes only
 * `t` or `u` (bare or `dbo.`), a CTE or FROM alias over them, or a declared
 * table variable, and reads only the fixture (`tt`, `vt` and `f` included),
 * its CTEs, aliases and declared variables. Never run: OPENQUERY / OPENROWSET
 * / function targets, CURRENT OF (no cursor), writes to `tt` (its periods
 * take the clock), `vt` or `f`, and volatile calls.
 */
const dmlRunnable = (stmt: DmlStmt, declare?: string): boolean => {
  const tables = declaredTables(declare);
  const variables = declaredVariables(declare);
  const nodes = nodesOf(stmt);
  const ctes = new Set(((stmt as { with?: { name: string }[] }).with ?? []).map((c) => c.name.toLowerCase()));
  for (const node of nodes) {
    const w = (node as { with?: { name: string }[] }).with;
    if (Array.isArray(w)) for (const c of w) ctes.add(c.name.toLowerCase());
  }
  const aliases = new Set(
    nodes.flatMap((node) => {
      const alias = (node as { alias?: unknown }).alias;
      return typeof alias === "object" && alias !== null && "name" in alias
        ? [String((alias as { name: string }).name).toLowerCase()]
        : [];
    }),
  );
  const WRITABLE = new Set(["t", "u"]);
  // The target.
  if (stmt.kind === "truncateTable") {
    if (!named(stmt.name, WRITABLE)) return false;
  } else {
    const target = stmt.target;
    if (target.kind === "variable") {
      if (!tables.has(target.name.toLowerCase())) return false;
    } else if (target.kind !== "table") return false;
    else if (
      !named(target.name, WRITABLE) &&
      !(
        target.name.length === 1 &&
        (ctes.has(target.name[0]!.toLowerCase()) || aliases.has(target.name[0]!.toLowerCase()))
      )
    ) {
      return false;
    }
    const into = stmt.output?.into;
    if (into !== undefined) {
      if (into.variable !== undefined ? !tables.has(into.variable.toLowerCase()) : !named(into.table!, WRITABLE)) {
        return false;
      }
    }
  }
  if ((stmt.kind === "update" || stmt.kind === "delete") && stmt.where?.kind === "currentOf") return false;
  const local = (name: readonly string[]) =>
    name.length === 1 && (ctes.has(name[0]!.toLowerCase()) || aliases.has(name[0]!.toLowerCase()));
  return nodes.every((node) => {
    const n = node as unknown as { kind: string; name?: unknown; type?: string; forClause?: { mode?: string } };
    switch (n.kind) {
      case "table":
        return named(n.name as string[], FIXTURE) || local(n.name as string[]);
      case "function":
        return named(n.name as string[], FIXTURE);
      // A variable in an expression or as a target, and a SET item's (`@v = …`, `@v = column = …`).
      case "variable":
      case "variableColumn":
        return variables.has(String(n.name ?? (node as unknown as { variable: string }).variable).toLowerCase());
      // A procedure's rows aren't the fixture's.
      case "exec":
      case "execString":
      case "openquery":
      case "openrowset":
      case "openxml":
      case "fulltextTable":
      case "fulltext":
        return false;
      case "call": {
        const name = n.name as string[];
        return !(name.length === 1 && VOLATILE.has(name[0]!.toLowerCase()));
      }
      case "niladic":
      case "odbcCall":
        return !VOLATILE.has((n.name as string).toLowerCase());
      case "odbcLiteral":
        return n.type !== "t";
      case "select":
        return n.forClause?.mode !== "browse";
      default:
        return !randomRows(node);
    }
  });
};

/** Whether a DML statement may pick different rows on two runs: DML TOP, UPDATE … FROM, a MERGE UPDATE. */
const pickedRows = (stmt: DmlStmt): boolean =>
  ("top" in stmt && stmt.top !== undefined) ||
  (stmt.kind === "update" && stmt.from !== undefined) ||
  (stmt.kind === "merge" && stmt.when.some((w) => w.action.type === "update"));

const DML_MARK = "parser-kit-dml-mark";

/**
 * One DML statement's outcome on one server, in a transaction rolled back
 * after it: its plan (QueryHashes and statement types), errors, row count,
 * OUTPUT rows and the contents of t, u and any declared table variable.
 */
const runDml = async (runner: Session, planner: Session, text: string, tree: DmlStmt, declare?: string) => {
  const head = declare !== undefined ? `DECLARE ${declare};\n` : "";
  const plan = await planner.query(`${head}${text}`);
  const showplan = plan.errors.length > 0 ? "" : plan.rows.map((row) => String(row[0] ?? "")).join("");
  const hash = [...showplan.matchAll(/QueryHash="(0x[0-9A-F]+)"/g)].map((m) => m[1]).join(",");
  const types = [...showplan.matchAll(/StatementType="([A-Z ]+)"/g)].map((m) => m[1]).join(",");
  const variables = [...declaredTables(declare)];
  const mark = (n: number) => `SELECT '${DML_MARK}', ${n};`;
  // The first mark reads the statement's @@ROWCOUNT itself: any SELECT before it would reset it.
  const tail = [
    `SELECT '${DML_MARK}', @@ROWCOUNT;`,
    `${mark(1)} SELECT a, b, c, s, d FROM dbo.t;`,
    `${mark(2)} SELECT a, b, c, s, d FROM dbo.u;`,
    ...variables.map((v, k) => `${mark(3 + k)} SELECT * FROM ${v};`),
  ].join("\n");
  expect(await runner.batch("BEGIN TRANSACTION")).toEqual([]);
  const run = await runner.query(`${head}${text};\n${tail}`);
  await runner.batch("IF @@TRANCOUNT > 0 ROLLBACK");
  // Split the rows at the marks: the statement's own (OUTPUT) rows come first.
  const sets: string[][] = [[]];
  let count: unknown;
  for (const row of run.rows) {
    if (row[0] === DML_MARK) {
      if (sets.length === 1) count = row[1];
      sets.push([]);
    } else sets.at(-1)!.push(JSON.stringify(row.map(cell)));
  }
  const [output = [], , ...tables] = sets;
  const picked = pickedRows(tree);
  return {
    errors: run.errors,
    count,
    hash,
    types,
    ...(!picked && { output: output.sort(), tables: tables.map((t) => t.sort()) }),
  };
};

const isQuery = (stmt: Stmt): stmt is Query =>
  stmt.kind === "select" || stmt.kind === "setOperation" || stmt.kind === "parenQuery";

/**
 * Whether a query runs over the fixture: every table it names is the fixture's
 * (one part, or `dbo.` and one) or one of its CTEs, no variable but OPENXML's
 * handle `@d` (runQuery fills it), no assignment (an assigning SELECT returns
 * no rows), no parse-only row source and no FOR BROWSE.
 */
const runnable = (query: Query): boolean => {
  const nodes = nodesOf(query);
  const ctes = new Set(
    nodes.flatMap((node) => ((node as unknown as Query).with ?? []).map((cte) => cte.name.toLowerCase())),
  );
  // OPENXML's document handle `@d`, which runQuery's preamble fills (openxmlRun); no other variable runs.
  const handles = new Set<unknown>(
    nodes.flatMap((node) => {
      const n = node as unknown as TableRef;
      return n.kind === "openxml" && n.table === undefined && n.doc.kind === "variable" && n.doc.name === "@d"
        ? [n.doc]
        : [];
    }),
  );
  return nodes.every((node) => {
    const n = node as unknown as TableRef | { kind: "assign" } | Query;
    if (handles.has(n)) return true;
    switch (n.kind) {
      case "table":
      case "function": {
        const [first, last] = [n.name[0]!.toLowerCase(), n.name.at(-1)!.toLowerCase()];
        const qualified = n.name.length === 1 || (n.name.length === 2 && first === "dbo");
        return qualified && (FIXTURE.has(last) || (n.kind === "table" && n.name.length === 1 && ctes.has(last)));
      }
      // A table variable, or a variable in an expression (rows that need DECLARE stay PARSEONLY's).
      case "variable":
      case "assign":
        return false;
      // Parse-only row sources: a linked server, a provider or files (OPENQUERY, OPENROWSET), or full-text
      // search, which neither image has (FULLTEXTSERVICEPROPERTY('IsFullTextInstalled') is 0).
      case "openquery":
      case "openrowset":
      case "fulltextTable":
        return false;
      // FOR BROWSE returns browse-mode metadata the tedious client never finishes reading.
      case "select":
      case "setOperation":
      case "parenQuery":
        return n.forClause?.mode !== "browse";
      default:
        return true;
    }
  });
};

/** A query's INTO target, as OBJECT_ID reads it, if it has one (tempdb's for a temp table). */
const intoTarget = (query: Query): { name: string; temp: boolean } | undefined => {
  for (const node of nodesOf(query)) {
    const into = (node as unknown as Select).kind === "select" ? (node as unknown as Select).into : undefined;
    if (into !== undefined) {
      const name = into.table.map((part) => `[${part.replace(/]/g, "]]")}]`).join(".");
      const temp = into.table.at(-1)!.startsWith("#");
      return { name: temp ? `tempdb..${name}` : name, temp };
    }
  }
  return undefined;
};

/** A result cell as text: dates as ISO strings, binary as hex. */
const cell = (value: unknown): unknown => {
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Uint8Array) return `0x${Buffer.from(value).toString("hex")}`;
  return value;
};

/**
 * One query's outcome on one server: its errors, its rows (in order under a
 * top-level ORDER BY, sorted otherwise), its result shape and its QueryHashes.
 * A query with INTO runs in a transaction that is rolled back, and gives the
 * row count and the new table's columns.
 */
const runQuery = async (
  runner: Session,
  planner: Session,
  text: string,
  tree: Query,
  into: { name: string; temp: boolean } | undefined,
  declare?: string,
) => {
  const xml = openxmlRun(tree);
  const head =
    (declare !== undefined ? `DECLARE ${declare};\n` : "") +
    (xml ? `EXEC sp_xml_preparedocument @d OUTPUT, ${OPENXML_DOCUMENT};\n` : "");
  const tailText = xml ? ";\nEXEC sp_xml_removedocument @d" : "";
  const plan = await planner.query(`${head}${text}${tailText}`);
  const showplan = plan.errors.length > 0 ? "" : plan.rows.map((row) => String(row[0] ?? "")).join("");
  const hash = [...showplan.matchAll(/QueryHash="(0x[0-9A-F]+)"/g)].map((m) => m[1]).join(",");
  if (into !== undefined) {
    expect(await runner.batch("BEGIN TRANSACTION")).toEqual([]);
    const run = await runner.query(`${head}${text};\nSELECT @@ROWCOUNT${tailText}`);
    const columns = await runner.query(
      "SELECT c.name, TYPE_NAME(c.user_type_id), c.max_length, c.precision, c.scale, c.is_nullable " +
        `FROM ${into.temp ? "tempdb." : ""}sys.columns c WHERE c.object_id = OBJECT_ID(${quoted(into.name)}) ORDER BY c.column_id`,
    );
    await runner.batch("IF @@TRANCOUNT > 0 ROLLBACK");
    return { errors: run.errors, count: run.rows.at(-1)?.[0], columns: columns.rows, hash };
  }
  const run = await runner.query(`${head}${text}${tailText}`);
  // FOR XML's XMLDATA and XMLSCHEMA name their inline schema by a per-session counter (Schema1, SqlRowSet2).
  const rows = run.rows.map((row) => JSON.stringify(row.map(cell)).replace(/\b(Schema|SqlRowSet)\d+\b/g, "$1#"));
  const described = await runner.query(
    "SELECT name, system_type_name, is_nullable, error_number " +
      `FROM sys.dm_exec_describe_first_result_set(${quoted(text)}, ${declare !== undefined ? quoted(declare) : "NULL"}, 0)`,
  );
  return {
    errors: run.errors,
    // A TABLESAMPLE without REPEATABLE samples at random: its rows aren't compared.
    ...(!randomRows(tree) && { rows: tree.orderBy !== undefined ? rows : rows.sort() }),
    shape: described.rows,
    hash,
  };
};

/**
 * The document OPENXML rows read through the handle `@d`: runQuery fills it
 * with sp_xml_preparedocument before the row and frees it after (a row's
 * `declare` is only a DECLARE list, so it can't).
 */
const OPENXML_DOCUMENT = `N'<r><a x="1" y="p"><b>2</b></a><a x="3"/></r>'`;
const openxmlRun = (tree: object): boolean =>
  nodesOf(tree).some((node) => (node as unknown as TableRef).kind === "openxml");

/** Whether a tree samples rows at random: a TABLESAMPLE without REPEATABLE. */
const randomRows = (tree: object): boolean =>
  nodesOf(tree).some((node) => {
    const table = node as unknown as TableRef;
    return table.kind === "table" && table.sample !== undefined && table.sample.repeatable === undefined;
  });

// --- the catalog-snapshot check ---

const SCRATCH = "parser_kit_snapshot";

/** The snapshot query for a server: lines marked `-- 2022` read columns SQL Server 2019's catalog lacks. */
const catalogQuery = (server: "v2022" | "v2019"): string =>
  readFileSync(new URL("./catalog-snapshot.sql", import.meta.url), "utf8")
    .split("\n")
    .filter((line) => server === "v2022" || !line.trimEnd().endsWith("-- 2022"))
    .join("\n");

/** The #temp and ##temp tables a row's statements and its setup create: they live in tempdb. */
const tempNames = (tree: Stmt[], row: StmtRow): string[] => [
  ...tree.flatMap((stmt) =>
    stmt.kind === "createTable" && stmt.name.at(-1)!.startsWith("#") ? [stmt.name.at(-1)!] : [],
  ),
  ...[row.setup ?? []].flat().flatMap((batch) => [...batch.matchAll(/CREATE TABLE (#+\w+)/gi)].map((m) => m[1]!)),
];

/**
 * Names the server makes up per creation, made the same: a default history
 * table's object id, and tempdb's suffix on a local temp table's name (padded
 * with `_` to 116 characters, then 12 hex digits).
 */
const normalise = (value: unknown): unknown => {
  if (typeof value !== "string") return value;
  const temp = /^(#[^#].{114})[0-9A-F]{12}$/s.exec(value);
  if (temp !== null) return temp[1]!.replace(/_+$/, "");
  return value.replace(/MSSQL_TemporalHistoryFor_\d+/g, "MSSQL_TemporalHistoryFor_<id>");
};

/**
 * Empties the scratch database between runs: a fresh database for every run
 * cost 0.11 s to 0.18 s to create, nearly 300 s for the corpus. Tables
 * (system versioning off first, foreign keys before them), partition schemes
 * and functions, types, schema collections, sequences, keys and schemas go;
 * a filegroup can't always (a memory-optimized one never), so a row whose
 * setup adds one, or that makes a ledger table (which can't be dropped
 * outright), asks for a fresh database.
 */
const EMPTY_SCRATCH = `
DECLARE @sql nvarchar(max) = N'';
-- T6b: database triggers, procedures and functions first (a schema-bound function or a READONLY
-- table-type parameter blocks dropping its table or type), and the users rows set up.
SELECT @sql += N'DROP TRIGGER ' + QUOTENAME(name) + N' ON DATABASE;' FROM sys.triggers WHERE parent_class = 0;
SELECT @sql += N'DROP PROCEDURE ' + QUOTENAME(SCHEMA_NAME(schema_id)) + N'.' + QUOTENAME(name) + N';'
  FROM sys.procedures WHERE is_ms_shipped = 0;
SELECT @sql += N'DROP FUNCTION ' + QUOTENAME(SCHEMA_NAME(schema_id)) + N'.' + QUOTENAME(name) + N';'
  FROM sys.objects WHERE is_ms_shipped = 0 AND type IN ('FN', 'IF', 'TF');
SELECT @sql += N'DROP USER ' + QUOTENAME(name) + N';' FROM sys.database_principals
  WHERE principal_id > 4 AND type IN ('S', 'U', 'G') AND is_fixed_role = 0 AND name NOT LIKE '##%';
EXEC (@sql);
SET @sql = N'';
SELECT @sql += N'ALTER TABLE ' + QUOTENAME(SCHEMA_NAME(schema_id)) + N'.' + QUOTENAME(name) + N' SET (SYSTEM_VERSIONING = OFF);'
  FROM sys.tables WHERE temporal_type = 2;
SELECT @sql += N'ALTER TABLE ' + QUOTENAME(OBJECT_SCHEMA_NAME(parent_object_id)) + N'.' + QUOTENAME(OBJECT_NAME(parent_object_id))
  + N' DROP CONSTRAINT ' + QUOTENAME(name) + N';' FROM sys.foreign_keys;
EXEC (@sql);
SET @sql = N'';
SELECT @sql += N'DROP TABLE ' + QUOTENAME(SCHEMA_NAME(schema_id)) + N'.' + QUOTENAME(name) + N';' FROM sys.tables WHERE is_ms_shipped = 0;
SELECT @sql += N'DROP VIEW ' + QUOTENAME(SCHEMA_NAME(schema_id)) + N'.' + QUOTENAME(name) + N';' FROM sys.views WHERE is_ms_shipped = 0;
SELECT @sql += N'DROP PARTITION SCHEME ' + QUOTENAME(name) + N';' FROM sys.partition_schemes;
EXEC (@sql);
SET @sql = N'';
SELECT @sql += N'DROP PARTITION FUNCTION ' + QUOTENAME(name) + N';' FROM sys.partition_functions;
SELECT @sql += N'DROP TYPE ' + QUOTENAME(SCHEMA_NAME(schema_id)) + N'.' + QUOTENAME(name) + N';' FROM sys.types WHERE is_user_defined = 1;
SELECT @sql += N'DROP XML SCHEMA COLLECTION ' + QUOTENAME(SCHEMA_NAME(schema_id)) + N'.' + QUOTENAME(name) + N';'
  FROM sys.xml_schema_collections WHERE xml_collection_id > 1;
SELECT @sql += N'DROP SEQUENCE ' + QUOTENAME(SCHEMA_NAME(schema_id)) + N'.' + QUOTENAME(name) + N';' FROM sys.sequences;
SELECT @sql += N'DROP COLUMN ENCRYPTION KEY ' + QUOTENAME(name) + N';' FROM sys.column_encryption_keys;
EXEC (@sql);
SET @sql = N'';
SELECT @sql += N'DROP COLUMN MASTER KEY ' + QUOTENAME(name) + N';' FROM sys.column_master_keys;
SELECT @sql += N'DROP SCHEMA ' + QUOTENAME(name) + N';' FROM sys.schemas WHERE schema_id BETWEEN 5 AND 16383;
IF EXISTS (SELECT 1 FROM sys.change_tracking_databases WHERE database_id = DB_ID())
  SET @sql += N'ALTER DATABASE CURRENT SET CHANGE_TRACKING = OFF;';
EXEC (@sql);
`;

/** Whether a row needs a database of its own: it adds a filegroup, or makes a ledger table. */
const needsFresh = (row: StmtRow): boolean =>
  /\bFILEGROUP\b|\bLEDGER\b/i.test([row.stmt, ...[row.setup ?? []].flat()].join("\n"));

/** An empty scratch database, current on the session: emptied, or made afresh when asked or when emptying fails. */
const resetScratch = async (session: Session, fresh: boolean): Promise<void> => {
  if (!fresh && (await session.batch(`USE ${SCRATCH}`)).length === 0) {
    const left = await session.query(
      // Anything a row or its setup made that emptying missed: then a fresh database, not a leftover.
      `${EMPTY_SCRATCH}
SELECT name FROM sys.objects WHERE is_ms_shipped = 0 AND type NOT IN ('S', 'IT', 'SQ')
UNION ALL SELECT name FROM sys.types WHERE is_user_defined = 1
UNION ALL SELECT name FROM sys.partition_schemes UNION ALL SELECT name FROM sys.partition_functions
UNION ALL SELECT name FROM sys.xml_schema_collections WHERE xml_collection_id > 1
UNION ALL SELECT name FROM sys.column_encryption_keys UNION ALL SELECT name FROM sys.column_master_keys
UNION ALL SELECT name FROM sys.schemas WHERE schema_id BETWEEN 5 AND 16383
UNION ALL SELECT 'change tracking' FROM sys.change_tracking_databases WHERE database_id = DB_ID()
UNION ALL SELECT name FROM sys.triggers WHERE parent_class = 0
UNION ALL SELECT name FROM sys.database_principals
  WHERE principal_id > 4 AND type IN ('S', 'U', 'G') AND is_fixed_role = 0 AND name NOT LIKE '##%'`,
    );
    if (left.errors.length === 0 && left.rows.length === 0) return;
  }
  await dropScratch(session);
  expect(await session.batch(`CREATE DATABASE ${SCRATCH}`)).toEqual([]);
  expect(await session.batch(`USE ${SCRATCH}`)).toEqual([]);
};

const dropScratch = async (session: Session): Promise<void> => {
  expect(await session.batch("USE master")).toEqual([]);
  const drop = `IF DB_ID('${SCRATCH}') IS NOT NULL DROP DATABASE ${SCRATCH}`;
  if ((await session.batch(drop)).includes(3702)) {
    // Another connection still uses it (3702): take it over, then drop it.
    expect(await session.batch(`ALTER DATABASE ${SCRATCH} SET SINGLE_USER WITH ROLLBACK IMMEDIATE`)).toEqual([]);
    expect(await session.batch(drop)).toEqual([]);
  }
};

/** Creates a row's text in an empty scratch database (a fresh one when `fresh`) after its setup: the errors, and the catalog it leaves. */
const createIn = async (
  session: Session,
  row: StmtRow,
  text: string,
  mode: OracleMode,
  path: string,
  query: string,
  temps: string[],
  fresh: boolean,
): Promise<{ setup: number[]; errors: number[]; catalog: string }> => {
  await resetScratch(session, fresh);
  expect(await session.batch("SET QUOTED_IDENTIFIER ON")).toEqual([]);
  const setup: number[] = [];
  for (const batch of [row.setup ?? []].flat()) {
    setup.push(...(await session.batch(batch.replaceAll("{db}", SCRATCH).replaceAll("{path}", path))));
  }
  if (mode === "QUOTED_IDENTIFIER_OFF") expect(await session.batch("SET QUOTED_IDENTIFIER OFF")).toEqual([]);
  const errors = await session.batch(text);
  expect(await session.batch("SET QUOTED_IDENTIFIER ON")).toEqual([]);
  /** The catalog's rows, each as JSON with made-up names normalised, sorted. */
  const snapshot = async (filter: string): Promise<string[]> => {
    const { rows, errors: failed } = await session.query(query.replaceAll("/*TABLES*/", filter));
    expect(failed, "the catalog snapshot query").toEqual([]);
    return rows.map((row) => JSON.stringify(row.map(normalise))).sort();
  };
  const catalog = await snapshot("");
  if (temps.length > 0) {
    expect(await session.batch("USE tempdb")).toEqual([]);
    const ids = temps.map((name) => `OBJECT_ID(N'tempdb..${name.replace(/'/g, "''")}')`).join(", ");
    catalog.push(...(await snapshot(`AND t.object_id IN (${ids})`)));
    for (const name of temps)
      await session.batch(
        `IF OBJECT_ID(N'tempdb..${name.replace(/'/g, "''")}') IS NOT NULL DROP TABLE [${name.replace(/]/g, "]]")}]`,
      );
    expect(await session.batch(`USE ${SCRATCH}`)).toEqual([]);
  }
  return { setup, errors, catalog: catalog.join("\n") };
};

// --- the objects check (T8) ---

/** The kinds the objects check must run at least OBJECTS_FLOOR rows of, on each server. */
const OBJECTS_FLOOR = 3;
const FLOOR_KINDS = ["createLogin", "createUser", "alterRole", "grant", "deny", "revoke"];

const objectsQuery = (server: "v2022" | "v2019", pattern: string): string =>
  `${readFileSync(new URL("./objects-snapshot.sql", import.meta.url), "utf8").replaceAll("/*SCRATCH*/", pattern)}\n${catalogQuery(server).replaceAll("/*TABLES*/", "")}`;

/**
 * Empties the scratch database as the runner, in the order DROP needs (a user
 * that owns a schema or role, or granted a permission, can't be dropped:
 * 15138, 15284): the schema-bound objects, then permissions granted by or to
 * its principals, role memberships, schemas, roles and users; then the run's
 * logins and databases on the server.
 */
const EMPTY_OBJECTS = `${EMPTY_SCRATCH.replace(
  "DECLARE @sql nvarchar(max) = N'';",
  "DECLARE @sql nvarchar(max) = N'';\nSELECT @sql += N'DROP SYNONYM ' + QUOTENAME(SCHEMA_NAME(schema_id)) + N'.' + QUOTENAME(name) + N';' FROM sys.synonyms;",
)}
SET @sql = N'';
SELECT @sql += N'REVOKE ' + p.permission_name + N' ' +
  CASE p.class WHEN 4 THEN N'ON ' + CASE (SELECT type FROM sys.database_principals WHERE principal_id = p.major_id)
    WHEN 'R' THEN N'ROLE' ELSE N'USER' END + N'::' + QUOTENAME(USER_NAME(p.major_id)) + N' ' ELSE N'' END +
  N'FROM ' + QUOTENAME(USER_NAME(p.grantee_principal_id)) + N' CASCADE AS ' + QUOTENAME(USER_NAME(p.grantor_principal_id)) + N';'
  FROM sys.database_permissions AS p WHERE p.class IN (0, 4) AND p.grantee_principal_id > 4 AND p.state <> 'R'
  AND NOT (p.class = 0 AND p.permission_name = 'CONNECT');
EXEC (@sql);
SET @sql = N'';
SELECT @sql += N'ALTER ROLE ' + QUOTENAME(USER_NAME(role_principal_id)) + N' DROP MEMBER ' + QUOTENAME(USER_NAME(member_principal_id)) + N';'
  FROM sys.database_role_members WHERE member_principal_id > 4;
EXEC (@sql);
SET @sql = N'';
SELECT @sql += N'DROP ROLE ' + QUOTENAME(name) + N';' FROM sys.database_principals WHERE type = 'R' AND is_fixed_role = 0 AND principal_id > 4;
EXEC (@sql);
SET @sql = N'';
SELECT @sql += N'DROP USER ' + QUOTENAME(name) + N';' FROM sys.database_principals WHERE type <> 'R' AND principal_id > 4;
EXEC (@sql);
`;

interface ObjectsCount {
  ran: number;
  failures: string[];
}

const objectsCheck = async (
  server: "v2022" | "v2019",
  url: string,
  secrets: RunSecrets,
  runner: { name: string; password: string },
  grammar: ReturnType<typeof createSqlserverGrammar>,
  printer: ReturnType<typeof createSqlserverPrinter>,
): Promise<ObjectsCount> => {
  const failures: string[] = [];
  const sa = await open(url, { byName: false });
  const scratchNames = `'t8\\_[ld]%\\_${secrets.suffix}' ESCAPE '\\'`;
  /** Drops what this run, or an aborted one, left on the server: exact generated shapes only. */
  const sweep = async (): Promise<string[]> => {
    expect(await sa.batch("USE master")).toEqual([]);
    const { rows } = await saQuery(
      sa,
      "SELECT name, 'login' FROM sys.server_principals UNION ALL SELECT name, 'database' FROM sys.databases",
    );
    const dropped: string[] = [];
    for (const [name, kind] of rows as [string, string][]) {
      if (kind === "database" && (LEFTOVER_DATABASE.test(name) || name === SCRATCH_DB)) {
        await sa.batch(`ALTER DATABASE [${name}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE`);
        expect(await sa.batch(`DROP DATABASE [${name}]`), `drop database ${name}`).toEqual([]);
        dropped.push(name);
      }
    }
    for (const [name, kind] of rows as [string, string][]) {
      if (kind === "login" && (LEFTOVER_LOGIN.test(name) || RUNNER_NAME.test(name))) {
        await sa.batch(
          `DECLARE @k nvarchar(max) = N''; SELECT @k += N'KILL ' + CAST(session_id AS nvarchar(10)) + N';' FROM sys.dm_exec_sessions WHERE login_name = N'${name}'; EXEC (@k);`,
        );
        expect(await sa.batch(`DROP LOGIN [${name}]`), `drop login ${name}`).toEqual([]);
        dropped.push(name);
      }
    }
    return dropped;
  };
  let session: Session | undefined;
  /** A fresh scratch database owned by the runner (with a memory-optimized filegroup when asked), and the runner's session in it. */
  const freshDatabase = async (memoryOptimized: boolean): Promise<Session> => {
    session?.close();
    expect(await sa.batch("USE master")).toEqual([]);
    await sa.batch(
      `IF DB_ID('${SCRATCH_DB}') IS NOT NULL ALTER DATABASE ${SCRATCH_DB} SET SINGLE_USER WITH ROLLBACK IMMEDIATE`,
    );
    expect(await sa.batch(`IF DB_ID('${SCRATCH_DB}') IS NOT NULL DROP DATABASE ${SCRATCH_DB}`)).toEqual([]);
    expect(await sa.batch(`CREATE DATABASE ${SCRATCH_DB}`)).toEqual([]);
    if (memoryOptimized) {
      const [path] = (await saQuery(sa, "SELECT CAST(SERVERPROPERTY('InstanceDefaultDataPath') AS nvarchar(400))"))
        .rows[0]!;
      expect(
        await sa.batch(
          `ALTER DATABASE ${SCRATCH_DB} ADD FILEGROUP mo CONTAINS MEMORY_OPTIMIZED_DATA; ALTER DATABASE ${SCRATCH_DB} ADD FILE (NAME = mo, FILENAME = '${path}${SCRATCH_DB}_mo_${randomBytes(3).toString("hex")}') TO FILEGROUP mo`,
        ),
      ).toEqual([]);
    }
    expect(await sa.batch(`ALTER AUTHORIZATION ON DATABASE::${SCRATCH_DB} TO ${runner.name}`)).toEqual([]);
    const { hostname, port } = new URL(url);
    session = await open(
      `mssql://${encodeURIComponent(runner.name)}:${encodeURIComponent(runner.password)}@${hostname}:${port}/${SCRATCH_DB}`,
      { byName: false },
    );
    return session;
  };
  try {
    expect((await saQuery(sa, "SELECT CAST(SERVERPROPERTY('ProductVersion') AS nvarchar(32))")).rows[0]![0]).toBe(
      servers[server === "v2022" ? 0 : 1].version,
    );
    await sweep();
    expect(
      await sa.batch(`CREATE LOGIN ${runner.name} WITH PASSWORD = '${runner.password}', CHECK_POLICY = OFF`),
    ).toEqual([]);
    expect(await sa.batch(`GRANT CREATE ANY DATABASE, ALTER ANY LOGIN TO ${runner.name}`)).toEqual([]);
    let runnerSession = await freshDatabase(false);
    // The runner's powers, asserted as the runner before any row runs.
    const [sysadmin, perms] = (
      await saQuery(
        runnerSession,
        "SELECT IS_SRVROLEMEMBER('sysadmin'), (SELECT STRING_AGG(permission_name, ', ') WITHIN GROUP (ORDER BY permission_name) FROM fn_my_permissions(NULL, 'SERVER'))",
      )
    ).rows[0]!;
    expect(sysadmin, "the runner is no sysadmin").toBe(0);
    expect(perms, "the runner's server permissions").toBe(RUNNER_PERMISSIONS[server].join(", "));
    const query = objectsQuery(server, scratchNames);
    const counts = new Map<string, number>();
    let ran = 0;
    let dirty = false;
    const runText = async (
      row: StmtRow,
      text: string,
    ): Promise<{ setup: number[]; errors: number[]; snapshot: string }> => {
      if (row.fresh !== undefined || dirty) runnerSession = await freshDatabase(row.fresh !== undefined);
      dirty = row.fresh !== undefined;
      const emptied = await runnerSession.batch(EMPTY_OBJECTS);
      for (const name of (
        await saQuery(sa, `SELECT name FROM sys.server_principals WHERE name LIKE ${scratchNames}`)
      ).rows.flat())
        await sa.batch(`DROP LOGIN [${name}]`);
      for (const name of (
        await saQuery(sa, `SELECT name FROM sys.databases WHERE name LIKE ${scratchNames}`)
      ).rows.flat()) {
        await sa.batch(`ALTER DATABASE [${name}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE`);
        await sa.batch(`DROP DATABASE [${name}]`);
      }
      if (emptied.length > 0) {
        if (process.env.SQLSERVER_ORACLE_DEBUG)
          console.log(`[oracle] emptying failed with ${emptied}: a fresh database`);
        runnerSession = await freshDatabase(row.fresh !== undefined);
      }
      const setup: number[] = [];
      for (const batch of [row.setup ?? []].flat()) setup.push(...(await runnerSession.batch(prepare(batch, secrets))));
      const errors = await runnerSession.batch(text);
      const { rows, errors: failed } = await runnerSession.query(query);
      expect(failed, "the objects snapshot query").toEqual([]);
      const snapshot = rows
        .map((r) =>
          JSON.stringify(
            r.map((v) => (typeof v === "string" ? String(normalise(v)).replaceAll(`_${secrets.suffix}`, "") : v)),
          ),
        )
        .sort()
        .join("\n");
      return { setup, errors, snapshot };
    };
    for (const row of T8_ROWS) {
      if (row.expect !== "accepted" || row.parseOnly !== undefined) continue;
      if (answerOf(row, server, "DEFAULT")?.status === "rejected") continue;
      // The allowlist reads the row and its setup as written (the scratch names, before the run's suffix);
      // nothing of a refused row runs, its setup included.
      const refused = rowProblems(row, (text) => {
        try {
          return grammar.statements.parse(text);
        } catch {
          return [];
        }
      });
      if (refused.length > 0) {
        failures.push(
          `${server} "${row.note}": the allowlist refuses it (${refused.join("; ")}): give it a parseOnly reason`,
        );
        continue;
      }
      const source = prepare(row.stmt, secrets);
      const tree = grammar.statements.parse(source);
      const printed = printer.statements(tree);
      const before = await runText(row, source);
      const after = await runText(row, printed);
      ran++;
      for (const s of tree) counts.set(s.kind, (counts.get(s.kind) ?? 0) + 1);
      const label = `${server} "${row.note}"`;
      const shown = masked(printed, secrets);
      if (before.setup.length > 0) failures.push(`${label}: its setup fails with ${before.setup}`);
      else if (row.snapshot !== undefined) {
        if (before.errors.length === 0)
          failures.push(`${label}: runs, so its snapshot reason (${JSON.stringify(row.snapshot)}) is stale`);
        else if (JSON.stringify(before.errors) !== JSON.stringify(after.errors))
          failures.push(`${label}: fails with ${before.errors}; printed ${shown} fails with ${after.errors}`);
      } else if (before.errors.length > 0) {
        failures.push(`${label}: fails with ${before.errors} (give it a setup, or a snapshot reason)`);
      } else if (after.errors.length > 0) {
        failures.push(`${label}: printed ${shown} fails with ${after.errors}`);
      } else if (before.snapshot !== after.snapshot) {
        failures.push(
          `${label}: the catalog differs from the printed form's: ${shown}\n  ${before.snapshot}\n  ${after.snapshot}`,
        );
      }
    }
    for (const kind of new Set([...FLOOR_KINDS, ...T8_KINDS])) {
      if ((counts.get(kind) ?? 0) < OBJECTS_FLOOR)
        failures.push(`${server}: only ${counts.get(kind) ?? 0} ${kind} rows ran`);
    }
    return { ran, failures: failures.map((f) => masked(f, secrets, runner)) };
  } finally {
    session?.close();
    await sweep();
    const left = await saQuery(
      sa,
      `SELECT name FROM sys.server_principals WHERE name = '${runner.name}' OR name LIKE ${scratchNames} UNION ALL SELECT name FROM sys.databases WHERE name = '${SCRATCH_DB}' OR name LIKE ${scratchNames}`,
    );
    sa.close();
    expect(left.rows, "the objects check leaves nothing behind").toEqual([]);
  }
};

/** The statement kinds T8 adds that the objects check runs (each to the floor). */
const T8_KINDS = [
  "createSchema",
  "alterSchema",
  "createType",
  "createSequence",
  "alterSequence",
  "createSynonym",
  "createDatabase",
  "alterUser",
  "createRole",
  "createLogin",
  "alterLogin",
  "drop",
];

/** A query on a session opened by position: its rows, or a failed expectation naming the query. */
const saQuery = async (session: Session, sql: string): Promise<{ rows: unknown[][] }> => {
  const { rows, errors } = await session.query(sql);
  expect(errors, sql).toEqual([]);
  return { rows };
};

// --- the module checks (T6b) ---

/** What every module row is created after: trigger targets and a table type. */
const MODULE_PREAMBLE = [
  "CREATE TABLE t (a int, b int)",
  "CREATE TABLE u (a int)",
  "CREATE TYPE dbo.tt AS TABLE (a int)",
];

/** For ALTER: a stub of what ALTER can't change (a function's return kind, a trigger's target and class). */
const stubFor = (m: ModuleStmt): string[] => {
  if (!m.kind.startsWith("alter")) return [];
  const name = m.name.map((part) => `[${part.replace(/]/g, "]]")}]`).join(".");
  switch (m.kind) {
    case "alterProcedure":
      return [`CREATE PROCEDURE ${name} AS SELECT 1`];
    case "alterFunction":
      return [
        m.returns.kind === "scalar"
          ? `CREATE FUNCTION ${name}() RETURNS int AS BEGIN RETURN 1 END`
          : m.returns.kind === "table"
            ? `CREATE FUNCTION ${name}() RETURNS TABLE AS RETURN SELECT 1 AS a`
            : `CREATE FUNCTION ${name}() RETURNS @t TABLE (a int) AS BEGIN RETURN END`,
      ];
    case "alterTrigger": {
      const target = targetText(m.target);
      const ddl = typeof m.target === "string";
      return [`CREATE TRIGGER ${name} ON ${target} ${ddl ? "FOR CREATE_SYNONYM" : "AFTER INSERT"} AS SELECT 1`];
    }
    default:
      return [];
  }
};

const targetText = (t: TriggerTarget): string =>
  t === "database"
    ? "DATABASE"
    : t === "allServer"
      ? "ALL SERVER"
      : t.name.map((part) => `[${part.replace(/]/g, "]]")}]`).join(".");

/** The trigger targets and ENABLE / DISABLE targets in a tree, at any depth. */
const targetsIn = (value: unknown, into: TriggerTarget[] = []): TriggerTarget[] => {
  if (Array.isArray(value)) for (const v of value) targetsIn(v, into);
  else if (value !== null && typeof value === "object") {
    const node = value as { kind?: string; target?: TriggerTarget };
    if ((node.kind === "enableTrigger" || node.kind?.endsWith("Trigger")) && node.target !== undefined)
      into.push(node.target);
    for (const v of Object.values(value)) targetsIn(v, into);
  }
  return into;
};

/**
 * Whether running a tree stays in the scratch database: no ALL SERVER target
 * (a server trigger acts on the whole oracle server) and no trigger target
 * with a database part (another database's). Checked on every source and every
 * re-parsed printed form before it runs.
 */
const staysInScratch = (tree: Stmt[]): boolean =>
  targetsIn(tree).every((t) => t !== "allServer" && (t === "database" || t.name.length < 3));

/** A tree of nothing but top-level ENABLE / DISABLE TRIGGER statements that stay in the scratch database. */
const enableOnly = (tree: Stmt[]): boolean =>
  tree.length > 0 &&
  tree.every((s) => s.kind === "enableTrigger") &&
  staysInScratch(tree) &&
  (tree as EnableTrigger[]).every((s) => s.triggers === "all" || s.triggers.every((n) => !n.at(-1)!.startsWith("#")));

/** The module snapshot: modules, parameters, triggers and their events, returned columns, by name. */
const MODULE_SNAPSHOT = [
  `SELECT 'module', SCHEMA_NAME(o.schema_id), o.name, o.type, m.uses_ansi_nulls, m.uses_quoted_identifier,
     m.is_schema_bound, m.uses_native_compilation, m.null_on_null_input, m.is_recompiled,
     CASE m.execute_as_principal_id WHEN -2 THEN 'OWNER' ELSE USER_NAME(m.execute_as_principal_id) END,
     OBJECTPROPERTY(o.object_id, 'IsEncrypted'), OBJECTPROPERTY(o.object_id, 'ExecIsStartup'),
     OBJECTPROPERTY(o.object_id, 'IsReplProc')
   FROM sys.objects o JOIN sys.sql_modules m ON m.object_id = o.object_id
   WHERE o.is_ms_shipped = 0 AND o.type IN ('P', 'FN', 'IF', 'TF', 'TR')`,
  `SELECT 'parameter', OBJECT_NAME(p.object_id), p.parameter_id, p.name, TYPE_NAME(p.user_type_id), p.max_length,
     p.precision, p.scale, p.is_output, p.is_readonly, p.is_nullable, p.is_cursor_ref
   FROM sys.parameters p JOIN sys.objects o ON o.object_id = p.object_id WHERE o.is_ms_shipped = 0`,
  `SELECT 'numbered', OBJECT_NAME(object_id), procedure_number FROM sys.numbered_procedures`,
  `SELECT 'trigger', t.name, t.parent_class, OBJECT_NAME(t.parent_id), t.is_disabled, t.is_instead_of_trigger,
     t.is_not_for_replication FROM sys.triggers t`,
  `SELECT 'event', OBJECT_NAME(e.object_id), e.type_desc FROM sys.trigger_events e`,
  `SELECT 'event', t.name, e.type_desc FROM sys.trigger_events e JOIN sys.triggers t ON t.object_id = e.object_id
   WHERE t.parent_class = 0`,
  `SELECT 'column', OBJECT_NAME(c.object_id), c.column_id, c.name, TYPE_NAME(c.user_type_id), c.max_length,
     c.is_nullable FROM sys.columns c JOIN sys.objects o ON o.object_id = c.object_id
   WHERE o.is_ms_shipped = 0 AND o.type IN ('IF', 'TF', 'V')`,
  `SELECT 'property', ep.class_desc, OBJECT_NAME(ep.major_id), COL_NAME(ep.major_id, ep.minor_id), ep.name,
     CAST(ep.value AS nvarchar(4000)) FROM sys.extended_properties ep`,
];

/** Every trigger's state, for the ENABLE / DISABLE check. */
const TRIGGER_STATES = [`SELECT name, parent_class, is_disabled FROM sys.triggers`];

/**
 * Runs `text` in an emptied scratch database after `setup` (under ON), the
 * text itself under `mode`: the setup's errors, the text's, and the snapshot.
 */
const runModule = async (
  session: Session,
  setup: readonly string[],
  text: string,
  mode: OracleMode,
  fresh: boolean,
  queries: readonly string[] = MODULE_SNAPSHOT,
): Promise<{ setup: number[]; errors: number[]; catalog: string }> => {
  await resetScratch(session, fresh);
  expect(await session.batch("SET QUOTED_IDENTIFIER ON")).toEqual([]);
  const setupErrors: number[] = [];
  for (const batch of setup) setupErrors.push(...(await session.batch(batch)));
  if (mode === "QUOTED_IDENTIFIER_OFF") expect(await session.batch("SET QUOTED_IDENTIFIER OFF")).toEqual([]);
  const errors = await session.batch(text);
  expect(await session.batch("SET QUOTED_IDENTIFIER ON")).toEqual([]);
  return { setup: setupErrors, errors, catalog: await snapshotOf(session, queries) };
};

/** The rows of each snapshot query, each as JSON, sorted. */
const snapshotOf = async (session: Session, queries: readonly string[]): Promise<string> => {
  const out: string[] = [];
  for (const sql of queries) {
    const { rows, errors } = await session.query(sql);
    expect(errors, sql).toEqual([]);
    out.push(...rows.map((r) => JSON.stringify(r)));
  }
  return out.sort().join("\n");
};

/** Runs a script's batches (the splitter's) in a fresh scratch database on a fresh session: errors per batch, and the catalog. */
const runScriptIn = async (
  url: string,
  server: "v2022" | "v2019",
  text: string,
): Promise<{ errors: string[]; catalog: string }> => {
  const session = await open(url, { byName: false });
  try {
    await resetScratch(session, true);
    const lines = new LineTable(text);
    const split = splitter(text, lines);
    const errors: string[] = [];
    for (let slice = split.next(); slice !== null; slice = split.next()) {
      const batch = text.slice(slice.start, slice.end);
      if (batch.trim() === "") continue;
      const found = await session.batch(batch);
      if (found.length > 0) errors.push(`${JSON.stringify(batch.slice(0, 80))}: ${found}`);
    }
    expect(await session.batch("SET QUOTED_IDENTIFIER ON")).toEqual([]);
    const tables = catalogQuery(server).replaceAll("/*TABLES*/", "");
    const { rows, errors: failed } = await session.query(tables);
    expect(failed, "the catalog snapshot query").toEqual([]);
    const catalog = [
      ...rows.map((row) => JSON.stringify(row.map(normalise))),
      ...(await snapshotOf(session, MODULE_SNAPSHOT)).split("\n"),
    ];
    await dropScratch(session);
    return { errors, catalog: catalog.sort().join("\n") };
  } finally {
    session.close();
  }
};
