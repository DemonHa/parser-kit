// Script rows through sqlcmd 18 (T6): the oracle's `script` rows are split by
// the real client, not by this package. `runScript` sends a script, after a
// `SET PARSEONLY ON` batch, to an image's own sqlcmd (`docker exec`), or to a
// sqlcmd on this machine named by SQLSERVER_ORACLE_SQLCMD, with `-C -I -x -X
// -e`: trust the throwaway server's certificate, QUOTED_IDENTIFIER ON (as the
// tedious sessions), no `$(var)` substitution, no `!!` or other unsafe
// commands, and each batch echoed as it is sent. `readOutput` then finds this
// package's batches, in order, in that echo (each batch's text, its last line
// break included, then a line break), and reads the error numbers that follow
// each (`Msg n` or `HResult 0x…`) as that batch's errors. A batch sqlcmd
// didn't send, or sent differently, fails the row by name.
//
// The password comes from the server's URL and reaches sqlcmd through the
// environment (SQLCMDPASSWORD), never its arguments.

import { spawnSync } from "node:child_process";
import { ParseError } from "@parser-kit/core";
import config from "../../../../scripts/sqlserver-oracle.json";
import { LineTable, splitter } from "../../src/sqlserver/script";

/** The `SET PARSEONLY ON` batch sent before every script: two lines, which sqlcmd's line numbers count. */
export const PREAMBLE = "SET PARSEONLY ON\nGO\n";
const PREAMBLE_LINES = 2;

/** What sqlcmd made of a script: each sent batch's error numbers, in order, and the line it refused, if any. */
export interface ScriptAnswerRaw {
  batches: number[][];
  clientError?: number;
}

/**
 * The batches this package's splitter finds that sqlcmd sends (not an empty
 * one), as written, and the row of the line it refuses.
 */
export const sentBatches = (script: string): { texts: string[]; clientError?: number } => {
  const split = splitter(script, new LineTable(script));
  const texts: string[] = [];
  for (;;) {
    let slice: ReturnType<typeof split.next>;
    try {
      slice = split.next();
    } catch (error) {
      if (!(error instanceof ParseError)) throw error;
      return { texts, clientError: error.start.row };
    }
    if (slice === null) return { texts };
    const text = script.slice(slice.start, slice.end);
    if (text !== "") texts.push(text);
  }
};

// sqlcmd prints a server error as `Msg 102, Level 15, …`, or, for some
// errors raised while it parses a batch's text, as `HResult 0x66, Level 15, …`.
const MSG = /^(?:Msg (\d+)|HResult 0x([0-9A-Fa-f]+)), Level \d+, State \d+/gm;
const REFUSED = /Syntax error at line (\d+) near command/;

/** Reads sqlcmd's output for `script` (sent after PREAMBLE); throws when its batches aren't this package's. */
export const readOutput = (script: string, stdout: string, stderr: string): ScriptAnswerRaw => {
  const { texts, clientError } = sentBatches(script);
  // sqlcmd echoes a batch's text, its last line break included, then a line break.
  const echoes = ["SET PARSEONLY ON\n", ...texts].map((text) => `${text}\n`);
  let at = 0;
  const found: number[] = [];
  for (const [i, echo] of echoes.entries()) {
    const index = stdout.indexOf(echo, at);
    if (index === -1) {
      throw new Error(`sqlcmd didn't send batch ${i} as this package splits it: ${JSON.stringify(echo)}`);
    }
    found.push(index);
    at = index + echo.length;
  }
  const between = (i: number): string =>
    stdout.slice(found[i]! + echoes[i]!.length, i + 1 < found.length ? found[i + 1] : stdout.length);
  const numbers = (text: string) =>
    [...text.matchAll(MSG)].map((m) => (m[1] !== undefined ? Number(m[1]) : Number.parseInt(m[2]!, 16)));
  const preamble = numbers(between(0));
  if (preamble.length > 0) throw new Error(`SET PARSEONLY ON failed: ${preamble.join(", ")}`);
  const batches = texts.map((_, i) => numbers(between(i + 1)));
  const refused = REFUSED.exec(stderr);
  const line = refused !== null ? Number(refused[1]) - PREAMBLE_LINES : undefined;
  if (line !== clientError) {
    throw new Error(`sqlcmd refused line ${line ?? "none"}; this package's splitter refuses ${clientError ?? "none"}`);
  }
  const unexpected = stderr
    .replace(REFUSED, "")
    .replace(/Sqlcmd: Error: in file '[^']*'\.?/g, "")
    .trim();
  if (unexpected !== "" && refused === null) throw new Error(`sqlcmd wrote to stderr: ${unexpected}`);
  return { batches, ...(line !== undefined && { clientError: line }) };
};

/** The server a script row runs on: its container (from sqlserver-oracle.json) and its URL. */
export interface ScriptServer {
  container: string;
  sqlcmd: string;
  url: string;
}

/** Whether a container with this name is running. */
const running = (container: string): boolean =>
  spawnSync("docker", ["inspect", "-f", "{{.State.Running}}", container], { encoding: "utf8" }).stdout.trim() ===
  "true";

/**
 * How script rows reach sqlcmd for each server, or why they can't: the image's
 * container running (the local `pnpm oracle:sqlserver` and CI's `--start-only`
 * both leave it so), or a sqlcmd on this machine named by
 * SQLSERVER_ORACLE_SQLCMD for servers you started yourself.
 */
export const sqlcmdProblem = (servers: readonly ScriptServer[]): string | undefined => {
  if (process.env.SQLSERVER_ORACLE_SQLCMD) return undefined;
  const missing = servers.filter((s) => !running(s.container)).map((s) => s.container);
  if (missing.length === 0) return undefined;
  return (
    `Script rows need sqlcmd: the containers ${missing.join(" and ")} aren't running. ` +
    "Run `pnpm oracle:sqlserver` (which starts them), or set SQLSERVER_ORACLE_SQLCMD to a sqlcmd 18 on this machine."
  );
};

/** Sends `script` (after PREAMBLE) through sqlcmd to one server and reads its answer. */
export const runScript = (server: ScriptServer, script: string): ScriptAnswerRaw => {
  const { hostname, port, username, password, pathname } = new URL(server.url);
  const database = pathname.length > 1 ? decodeURIComponent(pathname.slice(1)) : config.database;
  if (database !== config.database) {
    throw new Error(`Script rows run in ${config.database}; this server's URL names ${database}`);
  }
  const host = process.env.SQLSERVER_ORACLE_SQLCMD;
  const flags = ["-C", "-U", decodeURIComponent(username), "-d", database, "-x", "-X", "-I", "-e", "-i", "/dev/stdin"];
  const [command, args] =
    host !== undefined && host !== ""
      ? [host, ["-S", `${hostname},${port}`, ...flags]]
      : [
          "docker",
          ["exec", "-i", "-e", "SQLCMDPASSWORD", server.container, server.sqlcmd, "-S", "localhost", ...flags],
        ];
  const result = spawnSync(command, args, {
    input: PREAMBLE + script,
    encoding: "utf8",
    env: { ...process.env, SQLCMDPASSWORD: decodeURIComponent(password) },
    timeout: 60_000,
  });
  if (result.error !== undefined) throw result.error;
  return readOutput(script, result.stdout, result.stderr);
};
