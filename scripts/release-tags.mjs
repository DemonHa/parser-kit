// Tags each published package version and creates its GitHub Release. The
// Release workflow runs it after changesets/action on every push to `main`.
//
// Why a script: changesets/action makes tags and releases from changesets'
// "New tag:" lines, which only `changeset publish` prints. This repo publishes
// with `pnpm publish` (see CONTRIBUTING.md), so the action never makes any.
//
// For each public package in packages/, at its current version only:
//
// 1. it checks that `name@version` is on npm. The registry can take minutes
//    to serve a version `pnpm publish` just pushed, so a 404 is retried with
//    backoff until the registry window (4 minutes from the start of the run)
//    closes. The window is shared: once one version has waited it out, the
//    next missing one is checked once, not waited for again;
// 2. it finds the commit on main's first-parent chain that set that version,
//    and requires its subject to be "chore(release): version packages". It
//    never falls back to HEAD: anything it can't place is skipped and reported;
// 3. it creates the lightweight tag `name@version` on that commit, unless the
//    tag exists. A tag at that commit is fine; a tag elsewhere is never moved;
// 4. it creates a GitHub Release for the tag, with latest=false and the notes
//    from the package's CHANGELOG section for that version, unless one exists.
//
// Everything is read at the base commit ($GITHUB_SHA, the pushed `main`), not
// from the working tree or HEAD: in version mode changesets/action leaves the
// checkout on changeset-release/main, with bumps that aren't published.
//
// It is idempotent, so any push to `main` catches up on what an earlier run
// missed. Failures only warn (`::warning::`), the script always exits 0, and
// every network call has a timeout. Without GITHUB_TOKEN it is a dry run that
// creates nothing.
//
// Usage: node scripts/release-tags.mjs
// Environment: GITHUB_SHA (default HEAD), GITHUB_TOKEN, GITHUB_REPOSITORY,
// GITHUB_API_URL, GITHUB_STEP_SUMMARY.

import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const VERSION_COMMIT = /^chore\(release\): version packages\b/;
const FETCH_TIMEOUT_MS = 20_000;
const GIT_TIMEOUT_MS = 30_000;
// How long after the run starts a 404 from the registry is still retried. In
// the first real release (run 53101718336) three of four versions were still
// missing after the old 30 seconds of retries, yet served a minute later; this
// leaves room for a slow day.
const DEFAULT_REGISTRY_WAIT_MS = 4 * 60_000;
// The pauses between registry checks; the last one repeats.
const REGISTRY_BACKOFF_MS = [5_000, 10_000, 20_000, 30_000];
// A cap on checks per version, so a clock that doesn't move can't loop forever.
const REGISTRY_MAX_CHECKS = 20;
// Packages not started by then are skipped. It must leave room after the
// registry window for the tag and release calls (each with its own timeout),
// and the workflow step's timeout-minutes (8) must cover it with margin.
const DEFAULT_DEADLINE_MS = 5 * 60_000;

/**
 * @param {string} root
 * @param {string[]} args
 */
const git = (root, args) =>
  execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    timeout: GIT_TIMEOUT_MS,
    stdio: ["ignore", "pipe", "pipe"],
  });

/**
 * A file's text at a commit, or null if it isn't there.
 * @param {string} root
 * @param {string} rev
 * @param {string} path
 */
const show = (root, rev, path) => {
  try {
    return git(root, ["show", `${rev}:${path}`]);
  } catch {
    return null;
  }
};

/**
 * A manifest's version at a commit, or null.
 * @param {string} root
 * @param {string} rev
 * @param {string} path
 */
const versionAt = (root, rev, path) => {
  const text = show(root, rev, path);
  if (text === null) return null;
  try {
    return JSON.parse(text).version ?? null;
  } catch {
    return null;
  }
};

/**
 * The public packages in packages/ at `base`, with their versions there.
 * @param {string} root
 * @param {string} base
 * @returns {{ name: string; version: string; dir: string }[]}
 */
export function publicPackages(root, base) {
  const entries = git(root, ["ls-tree", "--name-only", `${base}:packages`])
    .split("\n")
    .filter(Boolean);
  /** @type {{ name: string; version: string; dir: string }[]} */
  const packages = [];
  for (const dir of entries.sort()) {
    const text = show(root, base, `packages/${dir}/package.json`);
    if (text === null) continue;
    const manifest = JSON.parse(text);
    if (manifest.private) continue;
    packages.push({ name: manifest.name, version: manifest.version, dir });
  }
  return packages;
}

/**
 * The version-packages commit on `base`'s first-parent chain that set
 * packages/<dir>'s version to `version`, or why there is none.
 * @param {string} root
 * @param {string} base
 * @param {string} dir
 * @param {string} version
 * @returns {{ sha: string; subject: string } | { reason: string }}
 */
export function findVersionCommit(root, base, dir, version) {
  const path = `packages/${dir}/package.json`;
  const log = git(root, ["log", "--first-parent", "--format=%H%x09%s", base, "--", path]);
  for (const line of log.split("\n").filter(Boolean)) {
    const tab = line.indexOf("\t");
    const sha = line.slice(0, tab);
    const subject = line.slice(tab + 1);
    if (versionAt(root, sha, path) !== version) continue;
    if (versionAt(root, `${sha}^1`, path) === version) continue;
    if (!VERSION_COMMIT.test(subject)) {
      return { reason: `version ${version} was set by ${sha.slice(0, 7)} "${subject}", not a version-packages commit` };
    }
    return { sha, subject };
  }
  return { reason: `no commit on the first-parent chain of ${base.slice(0, 7)} sets version ${version}` };
}

/**
 * The body of a CHANGELOG's `## <version>` section, trimmed, or null.
 * @param {string} text
 * @param {string} version
 */
export function changelogSection(text, version) {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((line) => line.trim() === `## ${version}`);
  if (start === -1) return null;
  let end = lines.findIndex((line, i) => i > start && /^##\s/.test(line));
  if (end === -1) end = lines.length;
  return lines
    .slice(start + 1, end)
    .join("\n")
    .trim();
}

/**
 * The commit a tag on `origin` points at (peeled, for an annotated tag), or
 * null if there is no such tag.
 * @param {string} root
 * @param {string} tag
 */
export function remoteTag(root, tag) {
  const ref = `refs/tags/${tag}`;
  const out = git(root, ["ls-remote", "--tags", "origin", ref, `${ref}^{}`]);
  /** @type {Map<string, string>} */
  const refs = new Map();
  for (const line of out.split("\n").filter(Boolean)) {
    const [sha, name] = line.split("\t");
    if (sha && name) refs.set(name, sha);
  }
  return refs.get(`${ref}^{}`) ?? refs.get(ref) ?? null;
}

/**
 * @param {unknown} error
 */
const message = (error) => (error instanceof Error ? error.message : String(error));

/**
 * @param {{ status: number; json: unknown }} res
 */
const apiError = (res) => {
  const json = /** @type {{ message?: string; errors?: unknown } | null} */ (res.json);
  const detail = json?.message ?? "";
  const errors = json?.errors ? ` ${JSON.stringify(json.errors)}` : "";
  return `HTTP ${res.status}${detail ? `: ${detail}` : ""}${errors}`;
};

/**
 * @param {import("./release-tags.d.mts").RunOptions} options
 * @returns {Promise<import("./release-tags.d.mts").Report>}
 */
export async function run(options) {
  const { root, base, repo, api, isPublished, sleep, now, dryRun = false } = options;
  const start = now();
  const deadline = start + (options.deadlineMs ?? DEFAULT_DEADLINE_MS);
  const registryUntil = Math.min(deadline, start + (options.registryWaitMs ?? DEFAULT_REGISTRY_WAIT_MS));
  const log = options.log ?? (() => {});
  /** @type {import("./release-tags.d.mts").Report} */
  const report = { base, dryRun, tags: [], releases: [], skipped: [], warnings: [] };
  /** @param {string} text */
  const warn = (text) => {
    report.warnings.push(text);
    log(`::warning::${text}`);
  };

  /** @type {Set<string> | null | undefined} undefined until listed, null if listing failed */
  let releaseTags;
  const listReleases = async () => {
    /** @type {Set<string>} */
    const tags = new Set();
    for (let page = 1; ; page++) {
      const res = await api("GET", `releases?per_page=100&page=${page}`);
      if (res.status !== 200 || !Array.isArray(res.json)) throw new Error(`listing releases: ${apiError(res)}`);
      for (const release of res.json) tags.add(release.tag_name);
      if (res.json.length < 100) return tags;
    }
  };

  for (const pkg of publicPackages(root, base)) {
    const tag = `${pkg.name}@${pkg.version}`;
    if (now() >= deadline) {
      report.skipped.push({ tag, reason: "out of time" });
      continue;
    }

    // 1. On npm?
    let published;
    try {
      published = await isPublished(pkg.name, pkg.version);
      for (let check = 1; !published && check < REGISTRY_MAX_CHECKS; check++) {
        const left = registryUntil - now();
        if (left <= 0) break;
        const pause = REGISTRY_BACKOFF_MS[Math.min(check, REGISTRY_BACKOFF_MS.length) - 1] ?? 0;
        await sleep(Math.min(pause, left));
        published = await isPublished(pkg.name, pkg.version);
      }
    } catch (error) {
      warn(`${tag}: couldn't check the npm registry: ${message(error)}`);
      continue;
    }
    if (!published) {
      report.skipped.push({ tag, reason: "not on npm" });
      continue;
    }

    // 2. The version commit.
    const found = findVersionCommit(root, base, pkg.dir, pkg.version);
    if ("reason" in found) {
      report.skipped.push({ tag, reason: found.reason });
      continue;
    }

    // 3. The tag.
    try {
      const existing = await options.remoteTag(tag);
      if (existing === found.sha) {
        report.tags.push({ tag, sha: found.sha, status: "exists" });
      } else if (existing !== null) {
        report.skipped.push({
          tag,
          reason: `the tag already points at ${existing.slice(0, 7)}, not the version commit ${found.sha.slice(0, 7)}; left as it is`,
        });
        continue;
      } else if (dryRun) {
        report.tags.push({ tag, sha: found.sha, status: "would create" });
      } else {
        const res = await api("POST", "git/refs", { ref: `refs/tags/${tag}`, sha: found.sha });
        if (res.status !== 201) {
          warn(`${tag}: couldn't create the tag: ${apiError(res)}`);
          continue;
        }
        report.tags.push({ tag, sha: found.sha, status: "created" });
      }
    } catch (error) {
      warn(`${tag}: couldn't create the tag: ${message(error)}`);
      continue;
    }

    // 4. The release.
    if (releaseTags === undefined) {
      try {
        releaseTags = await listReleases();
      } catch (error) {
        warn(`couldn't list the GitHub Releases, so none are created this run: ${message(error)}`);
        releaseTags = null;
      }
    }
    if (releaseTags === null) continue;
    if (releaseTags.has(tag)) {
      report.releases.push({ tag, status: "exists" });
      continue;
    }
    const changelogPath = `packages/${pkg.dir}/CHANGELOG.md`;
    let body = changelogSection(show(root, found.sha, changelogPath) ?? "", pkg.version);
    if (body === null) {
      warn(`${tag}: no CHANGELOG section for ${pkg.version}; the release links to the CHANGELOG instead`);
      body = `See [CHANGELOG.md](https://github.com/${repo}/blob/${found.sha}/${changelogPath}).`;
    }
    if (dryRun) {
      report.releases.push({ tag, status: "would create" });
      continue;
    }
    try {
      const res = await api("POST", "releases", { tag_name: tag, name: tag, body, make_latest: "false" });
      if (res.status !== 201) {
        warn(`${tag}: couldn't create the release: ${apiError(res)}`);
        continue;
      }
      releaseTags.add(tag);
      report.releases.push({ tag, status: "created" });
    } catch (error) {
      warn(`${tag}: couldn't create the release: ${message(error)}`);
    }
  }
  return report;
}

/**
 * The report as Markdown, for the log and the step summary.
 * @param {import("./release-tags.d.mts").Report} report
 */
export function formatReport(report) {
  const lines = [`## Release tags${report.dryRun ? " (dry run: nothing was created)" : ""}`, ""];
  lines.push(`Base: \`${report.base}\``, "");
  for (const t of report.tags) lines.push(`- tag \`${t.tag}\` at \`${t.sha.slice(0, 7)}\`: ${t.status}`);
  for (const r of report.releases) lines.push(`- release \`${r.tag}\`: ${r.status}`);
  for (const s of report.skipped) lines.push(`- skipped \`${s.tag}\`: ${s.reason}`);
  for (const w of report.warnings) lines.push(`- warning: ${w}`);
  if (lines.length === 4) lines.push("- nothing to do");
  return `${lines.join("\n")}\n`;
}

/**
 * The GitHub REST API for one repository, with a timeout on every request.
 * @param {string} apiUrl
 * @param {string} repo
 * @param {string | undefined} token
 * @returns {import("./release-tags.d.mts").Api}
 */
const githubApi = (apiUrl, repo, token) => async (method, path, body) => {
  /** @type {Record<string, string>} */
  const headers = { accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28" };
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(`${apiUrl}/repos/${repo}/${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { message: text.slice(0, 200) };
  }
  return { status: res.status, json };
};

/**
 * Whether `name@version` is on the npm registry. Throws on anything but 200 or 404.
 * @param {string} name
 * @param {string} version
 */
const npmHasVersion = async (name, version) => {
  const res = await fetch(`https://registry.npmjs.org/${name.replace("/", "%2F")}/${encodeURIComponent(version)}`, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (res.status === 200) return true;
  if (res.status === 404) return false;
  throw new Error(`registry answered HTTP ${res.status}`);
};

/**
 * The CLI. Always resolves to exit code 0: failures are warnings.
 * @param {import("./release-tags.d.mts").MainOptions} [deps]
 */
export async function main(deps = {}) {
  const env = deps.env ?? process.env;
  const log = deps.log ?? ((/** @type {string} */ line) => console.log(line));
  const root = deps.root ?? fileURLToPath(new URL("../", import.meta.url));
  try {
    const repo = env.GITHUB_REPOSITORY ?? "DemonHa/parser-kit";
    const token = env.GITHUB_TOKEN || undefined;
    const base = git(root, ["rev-parse", "--verify", `${env.GITHUB_SHA || "HEAD"}^{commit}`]).trim();
    /** @type {import("./release-tags.d.mts").RunOptions} */
    const options = {
      root,
      base,
      repo,
      dryRun: !token,
      api: githubApi(env.GITHUB_API_URL ?? "https://api.github.com", repo, token),
      isPublished: npmHasVersion,
      remoteTag: async (tag) => remoteTag(root, tag),
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      now: () => Date.now(),
      log,
      ...deps.overrides,
    };
    if (options.dryRun) log("No GITHUB_TOKEN: dry run, nothing will be created.");
    const report = await (deps.run ?? run)(options);
    const text = formatReport(report);
    log(text);
    if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, text);
  } catch (error) {
    log(`::warning::release tags: ${message(error)}`);
  }
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = await main();
}
