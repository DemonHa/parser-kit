// The SQL Server oracle's runner: `pnpm oracle:sqlserver`.
//
// It runs packages/sql/test/sqlserver/oracle.test.ts against SQL Server 2022
// and 2019 and rewrites its goldens from their answers: acceptance.golden.json
// (each corpus row's status under SET PARSEONLY ON) and
// server-lists.golden.json (the reserved words the servers refuse as a name;
// run scripts/sqlserver-keywords.mjs after it moves). The servers and their
// pinned images live in sqlserver-oracle.json, which the oracle test checks
// each server against.
//
// Starting an image accepts Microsoft's SQL Server Developer edition licence
// (ACCEPT_EULA=Y), so this script starts one only when
// SQLSERVER_ORACLE_ACCEPT_EULA=1 says you accept it. Each run uses a throwaway
// `sa` password made here, which reaches docker through the environment, never
// as an argument, and is never written anywhere but the URLs.
//
//   node scripts/sqlserver-oracle.mjs
//       With SQLSERVER_ORACLE_2022 and SQLSERVER_ORACLE_2019 set (servers
//       started another way), only runs the oracle test with -u; its script
//       rows then need SQLSERVER_ORACLE_SQLCMD, a sqlcmd 18 on this machine
//       (with the containers below running, they use each image's own).
//       Otherwise starts both images with docker, runs the test with -u (with
//       SQLSERVER_ORACLE_SECURITY=1: the objects check creates logins and
//       databases only on these throwaway containers), and removes the
//       containers.
//   node scripts/sqlserver-oracle.mjs --start-only
//       Starts both images and leaves them running, appending the two URLs as
//       SQLSERVER_ORACLE_2022=… and SQLSERVER_ORACLE_2019=… lines, and
//       SQLSERVER_ORACLE_SECURITY=1, to the file $GITHUB_ENV names (or
//       printing them). For CI.
//   node scripts/sqlserver-oracle.mjs --snapshot-only-failure <vitest JSON report>
//       Exits 0 only when every failed assertion in the report is a golden's
//       file-snapshot mismatch, so CI uploads regenerated goldens only then
//       (packages/sql/test/sqlserver/oracle-runner.test.ts pins it).

import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { startedEnv } from "./sqlserver-oracle-env.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CONFIG = JSON.parse(readFileSync(join(ROOT, "scripts/sqlserver-oracle.json"), "utf8"));
const TEST = "packages/sql/test/sqlserver/oracle.test.ts";
const ATTEMPTS = 3;
const HEALTH_SECONDS = 120;
const SERVERS = Object.values(CONFIG.servers);

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const seconds = (since) => `${((Date.now() - since) / 1000).toFixed(1)} s`;

/** A throwaway password: hex is URL-safe, and the fixed part meets SQL Server's complexity rule. */
const PASSWORD = `Aa1-${randomBytes(16).toString("hex")}`;
/** The environment docker inherits: `-e NAME` with no value passes the password without putting it in argv. */
const DOCKER_ENV = { ...process.env, MSSQL_SA_PASSWORD: PASSWORD, SQLCMDPASSWORD: PASSWORD };
const docker = (...args) =>
  execFileSync("docker", args, { encoding: "utf8", env: DOCKER_ENV, stdio: ["ignore", "pipe", "pipe"] }).trim();

/** Whether the server in `container` answers a query as `sa`. */
const ready = (server) =>
  spawnSync(
    "docker",
    [
      "exec",
      "-e",
      "SQLCMDPASSWORD",
      server.container,
      server.sqlcmd,
      "-C",
      "-S",
      "localhost",
      "-U",
      CONFIG.user,
      "-b",
      "-Q",
      "SELECT 1",
    ],
    { env: DOCKER_ENV, stdio: "ignore" },
  ).status === 0;

/** Starts one server and waits until it answers; returns its URL. Retries the pull and the start. */
const start = async (server) => {
  for (let attempt = 1; ; attempt++) {
    try {
      spawnSync("docker", ["rm", "-f", server.container], { stdio: "ignore" });
      let since = Date.now();
      docker("pull", "--quiet", server.image);
      console.error(`[oracle] ${server.container}: pulled in ${seconds(since)}`);
      since = Date.now();
      docker(
        "run",
        "-d",
        "--name",
        server.container,
        "-p",
        "127.0.0.1::1433",
        "-e",
        "ACCEPT_EULA=Y",
        "-e",
        "MSSQL_PID=Developer",
        "-e",
        "MSSQL_SA_PASSWORD",
        "-e",
        `MSSQL_MEMORY_LIMIT_MB=${CONFIG.memoryLimitMb}`,
        "-e",
        `MSSQL_LCID=${CONFIG.lcid}`,
        server.image,
      );
      const deadline = Date.now() + HEALTH_SECONDS * 1000;
      while (!ready(server)) {
        if (Date.now() > deadline) throw new Error(`${server.container} didn't answer within ${HEALTH_SECONDS} s`);
        await sleep(2000);
      }
      console.error(`[oracle] ${server.container}: answered in ${seconds(since)}`);
      const port = docker("port", server.container, "1433/tcp").split("\n")[0].split(":").pop();
      return `mssql://${CONFIG.user}:${encodeURIComponent(PASSWORD)}@127.0.0.1:${port}`;
    } catch (error) {
      console.error(`Starting ${server.image} failed (attempt ${attempt} of ${ATTEMPTS}): ${error.message}`);
      if (attempt === ATTEMPTS) throw error;
      await sleep(5000);
    }
  }
};

/** Stops with the licence message unless the user said they accept it. */
const requireEula = () => {
  if (process.env[CONFIG.eulaEnv] === "1") return;
  console.error(
    `Starting the SQL Server images accepts Microsoft's SQL Server Developer edition licence (ACCEPT_EULA=Y). ` +
      `Set ${CONFIG.eulaEnv}=1 to accept it, or set ${SERVERS.map((s) => s.env).join(" and ")} to servers you started yourself.`,
  );
  process.exit(2);
};

const startAll = async () => {
  requireEula();
  const urls = {};
  for (const server of SERVERS) urls[server.env] = await start(server);
  return urls;
};

const removeAll = () => {
  for (const server of SERVERS) spawnSync("docker", ["rm", "-f", server.container], { stdio: "ignore" });
};

/** Runs the oracle test with -u, only that file: a bare -u would let any drifted golden be rewritten silently. */
const runOracle = (env) =>
  spawnSync("pnpm", ["exec", "vitest", "run", TEST, "-u"], {
    cwd: ROOT,
    stdio: "inherit",
    env: { ...process.env, ...env },
  }).status ?? 1;

/** Whether every failed assertion in a vitest JSON report is a file-snapshot mismatch. */
const snapshotOnlyFailure = (reportPath) => {
  const report = JSON.parse(readFileSync(reportPath, "utf8"));
  const failures = report.testResults.flatMap((file) => {
    const failed = file.assertionResults.filter((test) => test.status === "failed");
    // A file that failed outside any test (an import or setup error) has a message but no failed test.
    if (file.status === "failed" && failed.length === 0) return [file.message ?? "a file failed outside its tests"];
    return failed.flatMap((test) => test.failureMessages);
  });
  return failures.length > 0 && failures.every((message) => /\bSnapshot\b.*\bmismatched\b/.test(message));
};

const [mode, argument] = process.argv.slice(2);
if (mode === "--snapshot-only-failure") {
  process.exit(snapshotOnlyFailure(argument) ? 0 : 1);
} else if (mode === "--start-only") {
  const urls = await startAll();
  if (process.env.GITHUB_ENV) {
    // Mask the password in the log before it reaches the environment file.
    console.log(`::add-mask::${PASSWORD}`);
    console.log(`::add-mask::${encodeURIComponent(PASSWORD)}`);
    for (const line of startedEnv(urls)) appendFileSync(process.env.GITHUB_ENV, `${line}\n`);
  } else {
    for (const line of startedEnv(urls)) console.log(line);
  }
} else if (mode === undefined) {
  if (SERVERS.every((server) => process.env[server.env])) process.exit(runOracle({}));
  let status = 1;
  try {
    // The containers are this script's own, so the objects check may create logins and databases there.
    status = runOracle(
      Object.fromEntries(startedEnv(await startAll()).map((line) => line.split(/=(.*)/s).slice(0, 2))),
    );
  } finally {
    removeAll();
  }
  process.exit(status);
} else {
  console.error(`Unknown option ${mode}`);
  process.exit(2);
}
