// Refreshes only some bench files' entries in bench-baseline.json, keeping the
// rest byte for byte. `pnpm bench:save` re-records every file on the current
// machine, so a PR that adds a bench (a new dialect's) runs this instead:
//
//   pnpm bench:merge packages/sql/bench/mysql.bench.ts
//
// It runs vitest bench on the named files only, makes their paths relative as
// normalize-baseline.mjs does, and replaces those files' entries (or adds
// them, in path order). Every other file's numbers stay as committed.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const BASELINE = "bench-baseline.json";

/**
 * The committed report with each of `fresh`'s files in place of the entry with
 * the same `filepath`, or inserted before the first entry whose path sorts
 * after it. Neither input is changed.
 */
export function mergeBaseline(committed, fresh) {
  const files = [...(committed.files ?? [])];
  for (const file of fresh.files ?? []) {
    const at = files.findIndex((entry) => entry.filepath === file.filepath);
    if (at >= 0) {
      files[at] = file;
      continue;
    }
    const after = files.findIndex((entry) => entry.filepath > file.filepath);
    files.splice(after < 0 ? files.length : after, 0, file);
  }
  return { ...committed, files };
}

/** The report's text as bench:save writes it. */
export const formatBaseline = (report) => `${JSON.stringify(report, null, 2)}\n`;

const main = (paths) => {
  if (paths.length === 0) {
    console.error("usage: pnpm bench:merge <bench file>…");
    process.exit(2);
  }
  const root = process.cwd();
  const dir = mkdtempSync(join(tmpdir(), "bench-merge-"));
  try {
    const out = join(dir, "fresh.json");
    execFileSync("pnpm", ["exec", "vitest", "bench", "--run", ...paths, `--outputJson=${out}`], { stdio: "inherit" });
    const fresh = JSON.parse(readFileSync(out, "utf8"));
    for (const file of fresh.files ?? []) file.filepath = relative(root, file.filepath);
    const wanted = new Set(paths.map((path) => relative(root, resolve(root, path))));
    const missing = [...wanted].filter((path) => !(fresh.files ?? []).some((file) => file.filepath === path));
    if (missing.length > 0) throw new Error(`no results for ${missing.join(", ")}`);
    const committed = JSON.parse(readFileSync(join(root, BASELINE), "utf8"));
    writeFileSync(join(root, BASELINE), formatBaseline(mergeBaseline(committed, fresh)));
    console.log(`merged ${[...wanted].join(", ")} into ${BASELINE}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

// Only when run as a script, so importing mergeBaseline (the tests) starts no bench run.
if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2));
}
