// The SQLite engine oracle's runner: `pnpm oracle:sqlite`.
//
// It runs packages/sql/test/sqlite/oracle.test.ts against SQLite 3.55 (the
// official WASM build) and SQLite 3.39 (sql.js 1.8.0), both in-process: no
// Docker, no server. The engines, their versions and the compile options the
// oracle relies on live in sqlite-oracle.json, which this script and the test
// check them against.
//
//   node scripts/sqlite-oracle.mjs
//       Checks Node and the engines, then runs the oracle test with
//       SQLITE_ORACLE=1: it fails when an answer differs from the goldens.
//   node scripts/sqlite-oracle.mjs --update
//       Rewrites acceptance.golden.json and engine-lists.golden.json from the
//       engines' answers (vitest -u, filtered to the recording test, as CI's
//       regenerate step is), then runs the whole oracle test against them, so
//       the deferral check sees new rows too. Run scripts/sqlite-keywords.mjs
//       after engine-lists.golden.json moves.
//   node scripts/sqlite-oracle.mjs --start-only
//       Checks Node and the engines, then appends SQLITE_ORACLE=1 to the file
//       $GITHUB_ENV names (or prints it). For CI: nothing needs starting.
//   node scripts/sqlite-oracle.mjs --snapshot-only-failure <vitest JSON report>
//       Exits 0 only when every failed assertion in the report is a golden's
//       file-snapshot mismatch, so CI uploads regenerated goldens only then.
//   node scripts/sqlite-oracle.mjs --tests-ran <vitest JSON report>
//       Exits 1 when the report has no passed or failed test, so a skipped
//       suite (SQLITE_ORACLE unset) never goes green.
//   node scripts/sqlite-oracle.mjs --dumps
//       The fallback for a machine without the sqlite3 CLI: runs each source in
//       packages/sql/test/sqlite/fixtures/dump/sources/ on a fresh 3.55 database
//       and writes its dump (sqlite-dump.mjs) to fixtures/dump/<name>.sql.
//       The committed dumps are the real CLI's (that folder's README), and
//       oracle.test.ts holds this
//       script's output to them byte for byte, so a regeneration this way must
//       change nothing unless a source changed, and its PR says it was made so.
//
// --snapshot-only-failure and --tests-ran read a JSON file and nothing else:
// oracle-runner.test.ts runs them under `pnpm test` on Node 18 and 20, where the
// engines can't load. --dumps refuses a bad argument before it checks Node or
// loads an engine, so the runner test checks that part on every Node too. So
// this file imports only `node:` modules at the top, and loads the engines
// (devDependencies of packages/sql) only in the modes that check them.

import { spawnSync } from "node:child_process";
import { appendFileSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CONFIG = JSON.parse(readFileSync(join(ROOT, "scripts/sqlite-oracle.json"), "utf8"));
const TEST = "packages/sql/test/sqlite/oracle.test.ts";
const RECORD = "records each engine's answer";

const fail = (message) => {
  console.error(`sqlite-oracle: ${message}`);
  process.exit(1);
};

/** An engine package as packages/sql installed it: its package.json and its entry module's URL. */
const installed = (name) => {
  const dir = join(ROOT, "packages/sql/node_modules", name);
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  } catch {
    fail(`${name} isn't installed in packages/sql: run pnpm install`);
  }
  const entry = manifest.exports?.["."]?.node ?? manifest.exports?.["."]?.import ?? manifest.main;
  return { manifest, url: pathToFileURL(join(dir, entry)).href };
};

/** Fails unless Node and both engines are the pinned ones. */
const checkEngines = async () => {
  const major = Number(process.versions.node.split(".")[0]);
  if (major < CONFIG.nodeMin)
    fail(`needs Node >= ${CONFIG.nodeMin} (the WASM build's engines field); this is ${process.version}`);

  const primary = CONFIG.engines["3.55"];
  const wasm = installed(primary.package);
  if (wasm.manifest.version !== primary.packageVersion)
    fail(`${primary.package} is ${wasm.manifest.version}, not ${primary.packageVersion}`);
  const sqlite3 = await (await import(wasm.url)).default();
  const version = sqlite3.capi.sqlite3_libversion();
  if (version !== primary.version) fail(`${primary.package} reports SQLite ${version}, not ${primary.version}`);

  const floor = CONFIG.engines["3.39"];
  const sqljs = installed(floor.package);
  if (sqljs.manifest.version !== floor.packageVersion)
    fail(`${floor.package} is ${sqljs.manifest.version}, not ${floor.packageVersion}`);
  const SQL = await (await import(sqljs.url)).default();
  const db = new SQL.Database();
  const floorVersion = db.exec("select sqlite_version()")[0].values[0][0];
  db.close();
  if (floorVersion !== floor.version) fail(`${floor.package} reports SQLite ${floorVersion}, not ${floor.version}`);
  console.log(
    `sqlite-oracle: SQLite ${version} (${primary.package}) and ${floorVersion} (${floor.package}), Node ${process.version}`,
  );
};

/** Runs the oracle test (only that file: a bare -u would let any drifted golden be rewritten). */
const runOracle = (update) =>
  spawnSync("pnpm", ["exec", "vitest", "run", TEST, ...(update ? ["-t", RECORD, "-u"] : [])], {
    cwd: ROOT,
    stdio: "inherit",
    env: { ...process.env, SQLITE_ORACLE: "1" },
  }).status ?? 1;

const DUMPS = join(ROOT, "packages/sql/test/sqlite/fixtures/dump");

/** Writes each source's dump, by sqlite-dump.mjs over the 3.55 WASM build. */
const writeDumps = async () => {
  const { dump } = await import("./sqlite-dump.mjs");
  const sqlite3 = await (await import(installed(CONFIG.engines["3.55"].package).url)).default();
  const { capi } = sqlite3;
  for (const file of readdirSync(join(DUMPS, "sources"))
    .filter((name) => name.endsWith(".sql"))
    .sort()) {
    const db = new sqlite3.oo1.DB(":memory:");
    try {
      db.exec(readFileSync(join(DUMPS, "sources", file), "utf8"));
      const text = dump({
        rows: (sql) => db.exec({ sql, rowMode: "array", returnValue: "resultRows" }),
        isKeyword: (name) => capi.sqlite3_keyword_check(name, Buffer.byteLength(name)) !== 0,
      });
      writeFileSync(join(DUMPS, file), text);
      console.log(`sqlite-oracle: wrote ${join("packages/sql/test/sqlite/fixtures/dump", file)}`);
    } finally {
      db.close();
    }
  }
};

const readReport = (path) => JSON.parse(readFileSync(path, "utf8"));

/** Whether every failed assertion in a vitest JSON report is a file-snapshot mismatch. */
const snapshotOnlyFailure = (path) => {
  const failures = readReport(path).testResults.flatMap((file) => {
    const failed = file.assertionResults.filter((test) => test.status === "failed");
    // A file that failed outside any test (an import or setup error) has a message but no failed test.
    if (file.status === "failed" && failed.length === 0) return [file.message ?? "a file failed outside its tests"];
    return failed.flatMap((test) => test.failureMessages);
  });
  return failures.length > 0 && failures.every((message) => /\bSnapshot\b.*\bmismatched\b/.test(message));
};

/** Whether a vitest JSON report ran any test (passed or failed). */
const testsRan = (path) =>
  readReport(path).testResults.some((file) =>
    file.assertionResults.some((test) => test.status === "passed" || test.status === "failed"),
  );

// pnpm passes `pnpm oracle:sqlite --update` through as is; tolerate `-- --update` too.
const [mode, argument] = process.argv.slice(2).filter((arg) => arg !== "--");
if (mode === "--snapshot-only-failure") {
  process.exit(snapshotOnlyFailure(argument) ? 0 : 1);
} else if (mode === "--tests-ran") {
  if (testsRan(argument)) process.exit(0);
  fail(`no test ran in ${argument}: the oracle was skipped (is SQLITE_ORACLE=1 set?)`);
} else if (mode === "--start-only") {
  await checkEngines();
  if (process.env.GITHUB_ENV) appendFileSync(process.env.GITHUB_ENV, "SQLITE_ORACLE=1\n");
  else process.stdout.write("SQLITE_ORACLE=1\n");
} else if (mode === "--dumps") {
  // The arguments first, before the Node check and any engine: oracle-runner.test.ts runs this on every Node.
  if (argument !== undefined) fail(`--dumps takes no argument (got ${argument})`);
  await checkEngines();
  await writeDumps();
} else if (mode === undefined || mode === "--update") {
  await checkEngines();
  const status = mode === "--update" ? runOracle(true) || runOracle(false) : runOracle(false);
  process.exit(status);
} else {
  console.error(`Unknown option ${mode}`);
  process.exit(2);
}
