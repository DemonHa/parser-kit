// The script rows' oracle, the parts that need no server (`acceptance.test.ts`
// and `dump-corpus.test.ts` use them) and the client runner (`oracle.test.ts`).
//
// A script row is run through each server's own `mysql` client (`docker exec`
// into the oracle's containers), as an account with no privileges, with `-v`,
// which echoes each query it sends between `--------------` lines. Rows run in
// batches, one client run per server and mode: each row is preceded by a marker
// query and followed by `\c` and `DELIMITER ;` lines, which reset the client.
// A row that the reset can't isolate runs alone (`runsAlone`). The client's own
// errors are read from its stderr, by line.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createInputStream, type Token } from "@parser-kit/core";
import { createMysqlLexer, type MysqlTokenType } from "../../src/mysql/lexer";
import { lexFlags, modesOfString } from "../../src/mysql/modes";
import { type Piece, type Segment, splitScript } from "../../src/mysql/split";
import type { Answer } from "./oracle.test";
import { rowKey } from "./oracle-corpus";
import { SAFE_COMMANDS, type ScriptRow } from "./script-rows";

/** One client's answer for a script under one mode. */
export interface ScriptAnswer {
  /** What it sent, each trimmed as the server trims a query (comment-only queries left out). For a dump, `hash head`. */
  split: string[];
  /** The client's own errors (not the server's), as `line N: message`. */
  clientErrors: string[];
  /** Per query of our split, the servers' answer for each statement in it, or one for the whole query. */
  segments: Answer[][];
}

export interface ScriptEntry {
  kind: "script";
  /** The script, or `dump:<file>` for a dump fixture. */
  sql: string;
  modes: string[];
  v84: Record<string, ScriptAnswer>;
  v80: Record<string, ScriptAnswer>;
}

export const scriptRowKey = (row: ScriptRow) => rowKey("script", row.script, row.modes ?? ["DEFAULT"]);
export const dumpKey = (file: string) => rowKey("script", `dump:${file}`, ["DEFAULT"]);
export const modesOfRow = (row: ScriptRow) => row.modes ?? ["DEFAULT"];
/** The mode names a mode string stands for, as the grammar takes them. */
export const modeNames = (mode: string): string[] => (mode === "DEFAULT" ? [] : modesOfString(mode));

/** A query as the server keeps it: leading whitespace and trailing whitespace and `;` trimmed (`alloc_query`). */
export const asServerTrims = (sent: string): string => sent.replace(/^\s+/, "").replace(/[\s;]+$/, "");

const tokensOf = (text: string, mode: string): Token<MysqlTokenType>[] => {
  const stream = createMysqlLexer(lexFlags(modeNames(mode))).lexer.tokenize(createInputStream(text));
  const out: Token<MysqlTokenType>[] = [];
  try {
    for (let token = stream.next(); token !== null; token = stream.next()) out.push(token);
  } catch {
    out.push({ type: "ident", value: "?", position: { start: { row: 1, col: 0 }, end: { row: 1, col: 0 } } });
  }
  return out;
};
const TRIVIA: ReadonlySet<string> = new Set(["comment", "vopen", "vnest", "vclose"]);
/** Whether a query holds only comments (and versioned markers) and whitespace. */
export const commentOnly = (text: string, mode: string): boolean =>
  tokensOf(text, mode).every((token) => TRIVIA.has(token.type));

/** Our splitter's queries, as the client would send them, for comparing with a client's split. */
export const ourSplit = (script: string, mode: string): string[] => {
  const { pieces } = splitScript(script, lexFlags(modeNames(mode)).noBackslashEscapes);
  // The client stops at quit or exit; `parseScript` reads on, so the comparison stops there.
  const quit = pieces.findIndex(
    (piece) => piece.kind === "command" && (piece.command === "quit" || piece.command === "exit"),
  );
  return (quit < 0 ? pieces : pieces.slice(0, quit))
    .filter((piece): piece is Segment => piece.kind === "segment" && piece.sent !== "")
    .map((piece) => asServerTrims(piece.sent))
    .filter((sent) => sent !== "" && !commentOnly(sent, mode));
};

/** A dump's split as the golden keeps it: each query's hash and head. */
export const hashed = (sent: string): string =>
  `${createHash("sha256").update(sent).digest("hex").slice(0, 16)} ${sent.replace(/\s+/g, " ").slice(0, 80)}`;

/** Why a row must run alone, or undefined when it can share a batch. */
export const runsAlone = (script: string, mode: string): string | undefined => {
  const { pieces } = splitScript(script, lexFlags(modeNames(mode)).noBackslashEscapes);
  const last = pieces.filter((piece): piece is Segment => piece.kind === "segment").at(-1);
  if (last !== undefined && last.terminator === "end" && last.sent.trim() !== "") {
    return "its last query ends at the end of input (or inside a string or comment)";
  }
  const commands = pieces.flatMap((piece) => (piece.kind === "command" ? [piece.command] : []));
  const stateful = commands.find((c) => ["quit", "exit", "resetconnection", "charset", "warnings"].includes(c));
  if (stateful !== undefined) return `it runs ${stateful}`;
  if (/sql_mode/i.test(script)) return "it may set sql_mode";
  return undefined;
};

/** The client commands a script runs that `SAFE_COMMANDS` doesn't allow. */
export const unsafeCommands = (script: string): string[] =>
  splitScript(script)
    .pieces.flatMap((piece) => (piece.kind === "command" ? [piece.command] : []))
    .filter((command) => !SAFE_COMMANDS.has(command));

/**
 * A statement's text within a query, widened to balanced versioned comments: from the `/*!` that opens
 * before its first token to the `*\/` that closes after its last, so the server never gets half a wrapper.
 */
export const balancedSlice = (query: string, start: number, end: number, mode: string): string => {
  const starts = [0];
  for (let i = query.indexOf("\n"); i >= 0; i = query.indexOf("\n", i + 1)) starts.push(i + 1);
  const offset = (p: { row: number; col: number }) => starts[p.row - 1]! + p.col;
  // The wrappers, each from its `/*!` to its `*/`.
  const wrappers: [number, number][] = [];
  let open: number | undefined;
  for (const token of tokensOf(query, mode)) {
    if (token.type === "vopen") open = offset(token.position.start);
    else if (token.type === "vclose" && open !== undefined) {
      wrappers.push([open, offset(token.position.end)]);
      open = undefined;
    }
  }
  let [from, to] = [start, end];
  for (let changed = true; changed; ) {
    changed = false;
    for (const [o, c] of wrappers) {
      const cuts = (o < from && c > from) || (o < to && c > to);
      if (cuts && (o < from || c > to)) {
        [from, to] = [Math.min(from, o), Math.max(to, c)];
        changed = true;
      }
    }
  }
  return query.slice(from, to);
};

/** One client run's result: its sent queries in order, cut at markers, and its own errors by input line. */
interface ClientRun {
  echoes: string[];
  errors: { line: number; message: string }[];
}

const ECHO = /--------------\n([\s\S]*?)\n--------------\n/g;

/** Runs a script through a container's own client as `oracle_split`, under one mode. */
export const runClient = (container: string, input: string, sqlMode: string): ClientRun => {
  const result = spawnSync(
    "docker",
    [
      "exec",
      "-i",
      container,
      "mysql",
      "-h127.0.0.1",
      "-uoracle_split",
      "--comments",
      "--force",
      "-v",
      `--init-command=SET SESSION sql_mode='${sqlMode}'`,
    ],
    { input, encoding: "utf8", maxBuffer: 1 << 28 },
  );
  if (result.error !== undefined) throw result.error;
  const echoes = [...result.stdout.matchAll(ECHO)].map((match) => match[1]!);
  const errors: ClientRun["errors"] = [];
  for (const line of result.stderr.split("\n")) {
    // The server's errors carry an errno (`ERROR 1064 (42000) at line 3: …`); the client's own don't.
    const own = /^ERROR at line (\d+): (.*)$/.exec(line);
    if (own !== null) errors.push({ line: Number(own[1]), message: own[2]! });
  }
  return { echoes, errors };
};

const MARKER = (i: number) => `DO 'oracle script row ${i}'`;

/** Runs scripts through one client under one mode: batched where they can share a run, else alone. */
export const clientSplits = (
  container: string,
  scripts: readonly string[],
  mode: string,
  sqlMode: string,
): { split: string[]; clientErrors: string[] }[] => {
  const results: { split: string[]; clientErrors: string[] }[] = scripts.map(() => ({ split: [], clientErrors: [] }));
  const shareable = scripts.flatMap((script, i) => (runsAlone(script, mode) === undefined ? [i] : []));
  const asAnswer = (run: ClientRun, first = 0, lines?: [number, number]) => ({
    split: run.echoes
      .slice(first)
      .map(asServerTrims)
      .filter((sent) => sent !== "" && !commentOnly(sent, mode)),
    clientErrors: run.errors
      .filter((e) => lines === undefined || (e.line >= lines[0] && e.line < lines[1]))
      .map((e) => `line ${lines === undefined ? e.line : e.line - lines[0] + 1}: ${e.message}`),
  });
  if (shareable.length > 0) {
    let input = "";
    let line = 1;
    const ranges = new Map<number, [number, number]>();
    for (const i of shareable) {
      input += `${MARKER(i)};\n`;
      line++;
      const text = scripts[i]!.endsWith("\n") ? scripts[i]! : `${scripts[i]}\n`;
      const lines = text.split("\n").length - 1;
      ranges.set(i, [line, line + lines]);
      input += `${text}\\c\nDELIMITER ;\n`;
      line += lines + 2;
    }
    const run = runClient(container, input, sqlMode);
    let current: number | undefined;
    const echoes = new Map<number, string[]>();
    for (const echo of run.echoes) {
      const marker = /^DO 'oracle script row (\d+)'$/.exec(echo);
      if (marker !== null) {
        current = Number(marker[1]);
        echoes.set(current, []);
      } else if (current !== undefined) echoes.get(current)!.push(echo);
    }
    for (const i of shareable) {
      results[i] = asAnswer({ echoes: echoes.get(i) ?? [], errors: run.errors }, 0, ranges.get(i));
    }
  }
  scripts.forEach((script, i) => {
    if (!shareable.includes(i)) results[i] = asAnswer(runClient(container, script, sqlMode));
  });
  return results;
};

/** The pieces of a script our splitter makes, for the digest checks. */
export const segmentsOf = (script: string, mode: string): { query: string; piece: Piece }[] => {
  const { pieces, blanked } = splitScript(script, lexFlags(modeNames(mode)).noBackslashEscapes);
  return pieces
    .filter((piece): piece is Segment => piece.kind === "segment" && piece.sent !== "")
    .map((piece) => ({ query: blanked.slice(piece.start, piece.end), piece }))
    .filter(({ query }) => !commentOnly(query, mode));
};

/** Whether a query our parser refuses is one statement by a token scan: no `;` outside a BEGIN … END body. */
export const oneStatement = (query: string, mode: string): boolean => {
  const words = tokensOf(query, mode);
  const semicolons = words.filter((t) => t.type === "punc" && t.value === ";");
  if (semicolons.length === 0) return true;
  const begin = words.findIndex((t) => t.type === "ident" && t.value.toLowerCase() === "begin");
  const last = words.filter((t) => !TRIVIA.has(t.type)).at(-1);
  return begin >= 0 && words.indexOf(semicolons[0]!) > begin && last?.value.toLowerCase() === "end";
};

/** The scripted schemas in `dumps/schemas/`, each dumped by both servers into `dumps/<schema>-84.sql` / `-80.sql`. */
export const DUMP_SCHEMAS = ["tables", "triggers", "programs"] as const;
export const DUMP_FILES = DUMP_SCHEMAS.flatMap((schema) => [`${schema}-84.sql`, `${schema}-80.sql`]);

/**
 * Loads a schema into a fresh `oracle_dump` database with the container's own client as root (the password
 * from the container's environment, never from here), and dumps it with the container's own mysqldump. The
 * header's platform (`for Linux (x86_64)`) is normalised, so a run on another architecture matches. Drops the
 * database afterwards.
 */
export const generateDump = (container: string, schema: string): string => {
  const root = 'mysql -uroot -p"$MYSQL_ROOT_PASSWORD"';
  const run = (script: string, input = "") => {
    const result = spawnSync("docker", ["exec", "-i", container, "sh", "-c", script], {
      input,
      encoding: "utf8",
      maxBuffer: 1 << 28,
    });
    if (result.error !== undefined) throw result.error;
    const errors = result.stderr
      .split("\n")
      .filter((line) => line.trim() !== "" && !line.includes("Using a password on the command line"));
    if (result.status !== 0 || errors.length > 0) throw new Error(`${container}: ${errors.join("\n")}`);
    return result.stdout;
  };
  run(`${root} -e "DROP DATABASE IF EXISTS oracle_dump; CREATE DATABASE oracle_dump"`);
  try {
    run(`${root} --default-character-set=utf8mb4 --comments oracle_dump`, schema);
    const dump = run(
      'mysqldump -uroot -p"$MYSQL_ROOT_PASSWORD" --routines --triggers --events --skip-dump-date oracle_dump',
    );
    return dump.replace(/^(-- MySQL dump [^\n]*?Distrib \S+), for [^\n]*$/m, "$1, for Linux (x86_64)");
  } finally {
    run(`${root} -e "DROP DATABASE IF EXISTS oracle_dump"`);
  }
};

/** Whether a container named in mysql-oracle.json is running (the client checks need it). */
export const containerRunning = (container: string): boolean => {
  const result = spawnSync("docker", ["inspect", "-f", "{{.State.Running}}", container], { encoding: "utf8" });
  return result.status === 0 && result.stdout.trim() === "true";
};

type Ask = (sql: string, mode: string) => Promise<Answer>;

/** The servers' answers for each query of our split: per statement where we parse it, else for the query. */
export const segmentAnswers = async (
  script: string,
  mode: string,
  ask: Ask,
  parse: (query: string) => { span: { start: { row: number; col: number }; end: { row: number; col: number } } }[],
  wholeSegment: boolean,
): Promise<Answer[][]> => {
  const out: Answer[][] = [];
  for (const { query } of segmentsOf(script, mode)) {
    let statements: ReturnType<typeof parse> | undefined;
    try {
      statements = parse(query);
    } catch {
      statements = undefined;
    }
    if (statements === undefined) {
      if (!wholeSegment && !oneStatement(query, mode)) {
        throw new Error(`${JSON.stringify(query)}: a refused query must be one statement; split the row`);
      }
      out.push([await ask(query, mode)]);
      continue;
    }
    const starts = [0];
    for (let i = query.indexOf("\n"); i >= 0; i = query.indexOf("\n", i + 1)) starts.push(i + 1);
    const offset = (p: { row: number; col: number }) => starts[p.row - 1]! + p.col;
    const answers: Answer[] = [];
    for (const stmt of statements) {
      answers.push(await ask(balancedSlice(query, offset(stmt.span.start), offset(stmt.span.end), mode), mode));
    }
    out.push(answers);
  }
  return out;
};
