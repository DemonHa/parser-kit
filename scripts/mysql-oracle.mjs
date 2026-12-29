// The MySQL server oracle's runner: `pnpm oracle:mysql`.
//
// It runs packages/sql/test/mysql/oracle.test.ts against MySQL 8.4 and 8.0 and
// rewrites its goldens from their answers: acceptance.golden.json (each corpus
// row's status) and server-lists.golden.json (the servers' keyword and
// character-set lists; run scripts/mysql-keywords.mjs after it moves). The same
// run checks the printer against the servers: expressions evaluate alike,
// statements digest alike, tables created from a statement and from its
// printed form show alike, a query and its printed form return the same rows,
// and a DML statement and its printed form leave the same tables (each run in
// a transaction that is rolled back). The table checks work in a scratch
// database (`scratchDatabase` in mysql-oracle.json) and the query and DML
// checks in another (`queryDatabase`), which
// each server's oracle user is granted when this script starts it, with the
// grants the account check needs (CREATE USER, CREATE ROLE, DROP ROLE and
// ROLE_ADMIN globally, SELECT on mysql.*, GRANT OPTION on the scratch database);
// bring-your-own servers need the same grants, and should be dedicated ones.
// The servers, their pinned images and their flags live in mysql-oracle.json,
// which the oracle test checks each server against. The script rows' client
// checks and the mysqldump fixtures run each container's own `mysql` and
// `mysqldump` (root inside the container), so they need the containers this
// script starts; with bring-your-own servers they are skipped with a note, and
// their committed golden entries and dumps are kept.
//
//   node scripts/mysql-oracle.mjs
//       With MYSQL_ORACLE_84 and MYSQL_ORACLE_80 set (servers started another
//       way), only runs the oracle test with -u. Otherwise starts both images
//       with docker, runs the test with -u, and removes the containers.
//   node scripts/mysql-oracle.mjs --start-only
//       Starts both images and leaves them running, appending the two URLs as
//       MYSQL_ORACLE_84=… and MYSQL_ORACLE_80=… lines to the file $GITHUB_ENV
//       names (or printing them). For CI.
//   node scripts/mysql-oracle.mjs --snapshot-only-failure <vitest JSON report>
//       Exits 0 only when every failed assertion in the report is a golden's
//       file-snapshot mismatch, so CI uploads regenerated goldens only then
//       (packages/sql/test/mysql/oracle-runner.test.ts pins it).

import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CONFIG = JSON.parse(readFileSync(join(ROOT, "scripts/mysql-oracle.json"), "utf8"));
const TEST = "packages/sql/test/mysql/oracle.test.ts";
const ATTEMPTS = 3;
const HEALTH_SECONDS = 120;

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const docker = (...args) =>
  execFileSync("docker", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

/** Whether the server in `container` answers over TCP as the oracle user (the image's init server doesn't listen on TCP). */
const ready = (container) =>
  spawnSync("docker", [
    "exec",
    container,
    "mysql",
    `-u${CONFIG.user}`,
    `-p${CONFIG.password}`,
    "-h127.0.0.1",
    CONFIG.database,
    "-e",
    "SELECT 1",
  ]).status === 0;

/** Starts one server and waits until it answers; returns its URL. Retries the pull and the start. */
const start = async (server) => {
  for (let attempt = 1; ; attempt++) {
    try {
      spawnSync("docker", ["rm", "-f", server.container], { stdio: "ignore" });
      docker(
        "run",
        "-d",
        "--name",
        server.container,
        "-p",
        "127.0.0.1::3306",
        "-e",
        `MYSQL_ROOT_PASSWORD=${CONFIG.password}`,
        "-e",
        `MYSQL_DATABASE=${CONFIG.database}`,
        "-e",
        `MYSQL_USER=${CONFIG.user}`,
        "-e",
        `MYSQL_PASSWORD=${CONFIG.password}`,
        server.image,
        ...CONFIG.serverFlags,
      );
      const deadline = Date.now() + HEALTH_SECONDS * 1000;
      while (!ready(server.container)) {
        if (Date.now() > deadline) throw new Error(`${server.container} didn't answer within ${HEALTH_SECONDS} s`);
        await sleep(2000);
      }
      // The execution and result checks create and drop scratch databases; the image grants the oracle user its own
      // only. The account check creates, changes and drops scratch accounts (an allowlist the test enforces), so the
      // oracle user may also create users and roles, grant roles and the scratch database's privileges, and read
      // the grant tables (SHOW CREATE USER and SHOW GRANTS FOR another account need it). Never SYSTEM_USER: root and
      // the mysql.* accounts hold it, so the server refuses to change them for the oracle user.
      docker(
        "exec",
        server.container,
        "mysql",
        "-uroot",
        `-p${CONFIG.password}`,
        "-e",
        [
          `GRANT ALL ON ${CONFIG.scratchDatabase}.* TO '${CONFIG.user}'@'%' WITH GRANT OPTION`,
          `GRANT ALL ON ${CONFIG.queryDatabase}.* TO '${CONFIG.user}'@'%'`,
          `GRANT CREATE USER, CREATE ROLE, DROP ROLE ON *.* TO '${CONFIG.user}'@'%'`,
          `GRANT ROLE_ADMIN ON *.* TO '${CONFIG.user}'@'%'`,
          `GRANT SELECT ON mysql.* TO '${CONFIG.user}'@'%'`,
        ].join("; "),
      );
      const port = docker("port", server.container, "3306/tcp").split("\n")[0].split(":").pop();
      return `mysql://${CONFIG.user}:${CONFIG.password}@127.0.0.1:${port}/${CONFIG.database}`;
    } catch (error) {
      console.error(`Starting ${server.image} failed (attempt ${attempt} of ${ATTEMPTS}): ${error.message}`);
      if (attempt === ATTEMPTS) throw error;
      await sleep(5000);
    }
  }
};

const startAll = async () => {
  const urls = {};
  for (const server of Object.values(CONFIG.servers)) urls[server.env] = await start(server);
  return urls;
};

const removeAll = () => {
  for (const server of Object.values(CONFIG.servers))
    spawnSync("docker", ["rm", "-f", server.container], { stdio: "ignore" });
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
  const lines = Object.entries(urls).map(([name, url]) => `${name}=${url}\n`);
  if (process.env.GITHUB_ENV) for (const line of lines) appendFileSync(process.env.GITHUB_ENV, line);
  else process.stdout.write(lines.join(""));
} else if (mode === undefined) {
  const envs = Object.values(CONFIG.servers).map((server) => server.env);
  if (envs.every((name) => process.env[name])) process.exit(runOracle({}));
  let status = 1;
  try {
    status = runOracle(await startAll());
  } finally {
    removeAll();
  }
  process.exit(status);
} else {
  console.error(`Unknown option ${mode}`);
  process.exit(2);
}
