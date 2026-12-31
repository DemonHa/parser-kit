// The Prisma schema oracle's runner: `pnpm oracle:prisma`.
//
// It runs packages/prisma/test/oracle/verdicts.oracle.test.ts, which asks Prisma's schema engine (as
// Prisma 6.19.3 and 7.10.1 ship it: @prisma/prisma-schema-wasm, pinned in prisma-oracle.json and the
// workspace catalog) about every mutant of the corpus, in-process. No Docker, no server, no network.
//
//   node scripts/prisma-oracle.mjs
//       Checks the installed engines against prisma-oracle.json, then runs the oracle test with
//       PRISMA_ORACLE=1: it fails when an answer differs from verdicts.golden.json, or when an engine
//       message isn't in classes.ts.
//   node scripts/prisma-oracle.mjs --update
//       Rewrites verdicts.golden.json from the engines' answers (PRISMA_ORACLE_UPDATE=1), then runs
//       the oracle again against it. It still fails on a pin mismatch, an engine that won't load, an
//       unclassified message or a corpus over the mutant cap, so a passing --update means only
//       verdicts moved.
//   node scripts/prisma-oracle.mjs --tests-ran <vitest JSON report>
//       Exits 1 unless the report shows the oracle test passed or failed, so a skipped oracle (the
//       environment variable lost on the way) never goes green. Both runs above check this too.
//
// Arguments are checked before any engine loads, and --tests-ran reads a JSON file and nothing else:
// packages/prisma/test/oracle/oracle-runner.test.ts runs them under `pnpm test`, on every Node.

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const TEST = "packages/prisma/test/oracle/verdicts.oracle.test.ts";
// The oracle test's title (ORACLE_TEST in that file).
const ORACLE_TEST = "asks both engines about every mutant";

const fail = (message) => {
  console.error(`prisma-oracle: ${message}`);
  process.exit(1);
};

/** Whether a vitest JSON report ran the oracle test (passed or failed, not skipped). */
const testsRan = (path) =>
  JSON.parse(readFileSync(path, "utf8")).testResults.some((file) =>
    file.assertionResults.some(
      (test) => test.title === ORACLE_TEST && (test.status === "passed" || test.status === "failed"),
    ),
  );

/** Fails unless each engine alias packages/prisma installed is the pinned version. */
const checkEngines = () => {
  const config = JSON.parse(readFileSync(join(ROOT, "scripts/prisma-oracle.json"), "utf8"));
  for (const [engine, pin] of Object.entries(config.engines)) {
    let manifest;
    try {
      manifest = JSON.parse(
        readFileSync(join(ROOT, "packages/prisma/node_modules", pin.alias, "package.json"), "utf8"),
      );
    } catch {
      fail(`${pin.alias} isn't installed in packages/prisma: run pnpm install`);
    }
    if (manifest.name !== pin.package || manifest.version !== pin.version)
      fail(`${pin.alias} is ${manifest.name}@${manifest.version}, not ${pin.package}@${pin.version}`);
    console.log(`prisma-oracle: engine ${engine} is ${pin.package}@${pin.version} (Prisma ${pin.prisma})`);
  }
};

/** Runs the oracle test file alone, with a JSON report; fails unless the oracle test ran. Returns vitest's status. */
const runOracle = (update) => {
  const dir = mkdtempSync(join(tmpdir(), "prisma-oracle-"));
  const report = join(dir, "report.json");
  let status;
  let ran = false;
  try {
    status = spawnSync(
      "pnpm",
      ["exec", "vitest", "run", TEST, "--reporter=default", "--reporter=json", `--outputFile=${report}`],
      {
        cwd: ROOT,
        stdio: "inherit",
        // PRISMA_ORACLE_UPDATE only when asked: an exported one must not turn a check into a rewrite.
        env: { ...process.env, PRISMA_ORACLE: "1", PRISMA_ORACLE_UPDATE: update ? "1" : "" },
      },
    ).status;
    ran = testsRan(report);
  } catch {
    // No report (vitest didn't start): the oracle didn't run.
  } finally {
    // Before fail(), whose process.exit would skip a finally.
    rmSync(dir, { recursive: true, force: true });
  }
  if (!ran) fail(`the oracle test didn't run (${TEST})`);
  return status ?? 1;
};

// pnpm passes `pnpm oracle:prisma --update` through as is; tolerate `-- --update` too.
const [mode, argument, ...rest] = process.argv.slice(2).filter((arg) => arg !== "--");
if (mode === "--tests-ran") {
  if (argument === undefined || rest.length > 0) fail("--tests-ran takes one argument, a vitest JSON report");
  if (!testsRan(argument)) fail(`the oracle test didn't run in ${argument}`);
} else if ((mode === undefined || mode === "--update") && argument === undefined) {
  checkEngines();
  process.exit(mode === "--update" ? runOracle(true) || runOracle(false) : runOracle(false));
} else {
  console.error(`prisma-oracle: unknown arguments: ${process.argv.slice(2).join(" ")}`);
  process.exit(2);
}
