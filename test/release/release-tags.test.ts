// Tests for scripts/release-tags.mjs, the Release workflow step that tags each
// published package version on the version-packages commit that set it and
// creates its GitHub Release. Git is real (temporary repositories); GitHub and
// the npm registry are fakes.

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  type Api,
  type ApiResponse,
  changelogSection,
  findVersionCommit,
  main,
  publicPackages,
  type RunOptions,
  remoteTag,
  run,
} from "../../scripts/release-tags.mjs";

// CI runners have no git identity, and a signing setup would prompt.
const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.com",
};

const git = (cwd: string, ...args: string[]) =>
  execFileSync(
    "git",
    ["-c", "commit.gpgsign=false", "-c", "tag.gpgsign=false", "-c", "push.negotiate=false", ...args],
    {
      cwd,
      env: GIT_ENV,
      encoding: "utf8",
    },
  ).trim();

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "release-tags-"));
  dirs.push(dir);
  return dir;
};

const writePackage = (root: string, dir: string, manifest: Record<string, unknown>, changelog?: string) => {
  mkdirSync(join(root, "packages", dir), { recursive: true });
  writeFileSync(join(root, "packages", dir, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  if (changelog !== undefined) writeFileSync(join(root, "packages", dir, "CHANGELOG.md"), changelog);
};

const commit = (root: string, message: string) => {
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", message);
  return git(root, "rev-parse", "HEAD");
};

const FOO_CHANGELOG = `# @x/foo

## 0.2.0

### Minor Changes

- Added the bar.

## 0.1.0

### Minor Changes

- First.
`;

/**
 * A repo whose history looks like parser-kit's: a scaffold commit introduces
 * @x/foo at 0.1.0, a version-packages commit bumps it to 0.2.0, an unrelated
 * commit follows (the base, i.e. the pushed `main`), and then a
 * changeset-release branch with an unpublished 0.3.0 is checked out, which is
 * where changesets/action leaves the checkout in version mode.
 */
const fixture = () => {
  const root = tempDir();
  git(root, "init", "-q", "-b", "main");
  writePackage(root, "foo", { name: "@x/foo", version: "0.1.0" }, "# @x/foo\n");
  writePackage(root, "internal", { name: "@x/internal", version: "1.0.0", private: true });
  const scaffold = commit(root, "chore(foo): scaffold the package (#1)");
  writePackage(root, "foo", { name: "@x/foo", version: "0.2.0" }, FOO_CHANGELOG);
  const version = commit(root, "chore(release): version packages (#2)");
  writeFileSync(join(root, "README.md"), "hello\n");
  const base = commit(root, "docs: a readme (#3)");
  git(root, "checkout", "-q", "-b", "changeset-release/main");
  writePackage(root, "foo", { name: "@x/foo", version: "0.3.0" }, `# @x/foo\n\n## 0.3.0\n\n- Unpublished.\n`);
  const unpublished = commit(root, "chore(release): version packages");
  return { root, scaffold, version, base, unpublished };
};

interface Call {
  method: string;
  path: string;
  body?: unknown;
}

/** A fake GitHub REST API: answers from `routes` ("METHOD path" → response or error), records every call. */
const fakeApi = (routes: Record<string, ApiResponse | Error | ((body: unknown) => ApiResponse)> = {}) => {
  const calls: Call[] = [];
  const api: Api = async (method, path, body) => {
    calls.push({ method, path, body });
    const route = routes[`${method} ${path}`];
    if (route instanceof Error) throw route;
    if (typeof route === "function") return route(body);
    if (route) return route;
    if (method === "GET" && path.startsWith("releases?")) return { status: 200, json: [] };
    if (method === "POST") return { status: 201, json: {} };
    return { status: 404, json: { message: "Not Found" } };
  };
  return { api, calls };
};

const baseOptions = (root: string, base: string, overrides: Partial<RunOptions> = {}): RunOptions => ({
  root,
  base,
  repo: "owner/repo",
  api: fakeApi().api,
  isPublished: async () => true,
  remoteTag: async () => null,
  sleep: async () => {},
  now: () => 0,
  log: () => {},
  ...overrides,
});

const posts = (calls: Call[], path: string) => calls.filter((c) => c.method === "POST" && c.path === path);

describe("findVersionCommit", () => {
  it("finds the version-packages commit that set the version, not HEAD or the base", () => {
    const { root, version, base } = fixture();
    expect(findVersionCommit(root, base, "foo", "0.2.0")).toEqual({
      sha: version,
      subject: "chore(release): version packages (#2)",
    });
  });

  it("skips a version set by a commit that isn't a version-packages commit", () => {
    const { root, scaffold } = fixture();
    const found = findVersionCommit(root, scaffold, "foo", "0.1.0");
    expect(found).not.toHaveProperty("sha");
    expect(found).toHaveProperty("reason", expect.stringContaining("chore(foo): scaffold the package (#1)"));
  });

  it("skips a version that no commit set", () => {
    const { root, base } = fixture();
    const found = findVersionCommit(root, base, "foo", "9.9.9");
    expect(found).not.toHaveProperty("sha");
    expect(found).toHaveProperty("reason");
  });

  it("skips a version set by a merge commit", () => {
    const root = tempDir();
    git(root, "init", "-q", "-b", "main");
    writePackage(root, "foo", { name: "@x/foo", version: "0.1.0" });
    commit(root, "chore(release): version packages (#1)");
    git(root, "checkout", "-q", "-b", "side");
    writePackage(root, "foo", { name: "@x/foo", version: "0.2.0" });
    const side = commit(root, "chore(release): version packages");
    git(root, "checkout", "-q", "main");
    writeFileSync(join(root, "README.md"), "x\n");
    commit(root, "docs: readme");
    git(root, "merge", "-q", "--no-ff", "-m", "Merge branch 'side'", "side");
    const merge = git(root, "rev-parse", "HEAD");
    const found = findVersionCommit(root, merge, "foo", "0.2.0");
    expect(found).not.toHaveProperty("sha");
    expect(found).not.toEqual({ sha: side, subject: expect.any(String) });
    expect(found).toHaveProperty("reason");
  });
});

describe("publicPackages", () => {
  it("reads the packages at the base commit, not the checkout, and skips private ones", () => {
    const { root, base } = fixture();
    expect(publicPackages(root, base)).toEqual([{ name: "@x/foo", version: "0.2.0", dir: "foo" }]);
  });
});

describe("changelogSection", () => {
  it("takes the section between its heading and the next", () => {
    expect(changelogSection(FOO_CHANGELOG, "0.2.0")).toBe("### Minor Changes\n\n- Added the bar.");
  });

  it("takes the last section up to the end", () => {
    expect(changelogSection(FOO_CHANGELOG, "0.1.0")).toBe("### Minor Changes\n\n- First.");
  });

  it("returns null for a version with no section", () => {
    expect(changelogSection(FOO_CHANGELOG, "0.3.0")).toBeNull();
    // A prefix isn't a match.
    expect(changelogSection(FOO_CHANGELOG, "0.2")).toBeNull();
  });
});

describe("remoteTag", () => {
  it("resolves lightweight and annotated tags to the commit they point at", () => {
    const { root, version } = fixture();
    const origin = tempDir();
    git(origin, "init", "-q", "--bare");
    git(root, "remote", "add", "origin", origin);
    git(root, "tag", "@x/foo@0.2.0", version);
    git(root, "tag", "-a", "-m", "by hand", "@x/foo@0.1.0", version);
    git(root, "push", "-q", "origin", "--tags");
    expect(remoteTag(root, "@x/foo@0.2.0")).toBe(version);
    expect(remoteTag(root, "@x/foo@0.1.0")).toBe(version);
    expect(remoteTag(root, "@x/foo@0.3.0")).toBeNull();
  });
});

describe("run", () => {
  it("tags the version commit at the base and creates a release with latest=false and the CHANGELOG notes", async () => {
    const { root, base, version } = fixture();
    const { api, calls } = fakeApi();
    const report = await run(baseOptions(root, base, { api }));
    expect(posts(calls, "git/refs").map((c) => c.body)).toEqual([{ ref: "refs/tags/@x/foo@0.2.0", sha: version }]);
    expect(posts(calls, "releases").map((c) => c.body)).toEqual([
      {
        tag_name: "@x/foo@0.2.0",
        name: "@x/foo@0.2.0",
        body: "### Minor Changes\n\n- Added the bar.",
        make_latest: "false",
      },
    ]);
    // The tag name never goes into a URL path.
    expect(calls.every((c) => !c.path.includes("@x"))).toBe(true);
    expect(report.tags).toEqual([{ tag: "@x/foo@0.2.0", sha: version, status: "created" }]);
    expect(report.releases).toEqual([{ tag: "@x/foo@0.2.0", status: "created" }]);
    expect(report.skipped).toEqual([]);
    expect(report.warnings).toEqual([]);
  });

  /** A fake clock that `sleep` moves forward, and a registry that answers 404 for the first `misses` checks per version. */
  const lateRegistry = (misses: number) => {
    let clock = 0;
    const sleeps: number[] = [];
    const checks = new Map<string, number>();
    return {
      sleeps,
      checks,
      time: () => clock,
      overrides: {
        now: () => clock,
        sleep: async (ms: number) => {
          sleeps.push(ms);
          clock += ms;
        },
        isPublished: async (name: string, version: string) => {
          const key = `${name}@${version}`;
          const n = (checks.get(key) ?? 0) + 1;
          checks.set(key, n);
          return n > misses;
        },
      } satisfies Partial<RunOptions>,
    };
  };

  it("keeps checking the registry with backoff, and tags a version that shows up minutes late", async () => {
    const { root, base, version } = fixture();
    // Six 404s: past the old two retries 15 seconds apart.
    const registry = lateRegistry(6);
    const { api, calls } = fakeApi();
    const report = await run(baseOptions(root, base, { api, ...registry.overrides }));
    expect(report.tags).toEqual([{ tag: "@x/foo@0.2.0", sha: version, status: "created" }]);
    expect(report.skipped).toEqual([]);
    expect(posts(calls, "git/refs")).toHaveLength(1);
    expect(registry.checks.get("@x/foo@0.2.0")).toBe(7);
    // Backoff: the pauses never shrink.
    expect(registry.sleeps).toEqual([...registry.sleeps].sort((a, b) => a - b));
    expect(registry.time()).toBeLessThan(4 * 60_000);
  });

  it("skips a version that never reaches npm as not on npm, after about 4 minutes and within the deadline", async () => {
    const { root, base } = fixture();
    const registry = lateRegistry(Number.POSITIVE_INFINITY);
    const { api, calls } = fakeApi();
    const report = await run(baseOptions(root, base, { api, ...registry.overrides }));
    expect(report.skipped).toEqual([{ tag: "@x/foo@0.2.0", reason: "not on npm" }]);
    expect(posts(calls, "git/refs")).toEqual([]);
    // It waited out the registry window (4 minutes by default), and no longer.
    expect(registry.time()).toBeGreaterThanOrEqual(3.5 * 60_000);
    expect(registry.time()).toBeLessThanOrEqual(4 * 60_000);
    // Inside the default 5-minute deadline.
    expect(registry.time()).toBeLessThan(5 * 60_000);
  });

  it("shares the registry window between packages instead of waiting it out for each", async () => {
    const { root, base } = fixture();
    git(root, "checkout", "-q", base);
    writePackage(root, "bar", { name: "@x/bar", version: "1.0.0" });
    const head = commit(root, "chore(release): version packages (#4)");
    const registry = lateRegistry(Number.POSITIVE_INFINITY);
    const report = await run(baseOptions(root, head, { ...registry.overrides }));
    expect(report.skipped).toEqual([
      { tag: "@x/bar@1.0.0", reason: "not on npm" },
      { tag: "@x/foo@0.2.0", reason: "not on npm" },
    ]);
    // The second package is checked once, after the first used up the window.
    expect(registry.checks.get("@x/foo@0.2.0")).toBe(1);
    expect(registry.time()).toBeLessThanOrEqual(4 * 60_000);
  });

  it("never waits on the registry past the deadline", async () => {
    const { root, base } = fixture();
    const registry = lateRegistry(Number.POSITIVE_INFINITY);
    const report = await run(baseOptions(root, base, { deadlineMs: 60_000, ...registry.overrides }));
    expect(report.skipped).toEqual([{ tag: "@x/foo@0.2.0", reason: "not on npm" }]);
    expect(registry.time()).toBeLessThanOrEqual(60_000);
  });

  it("stops checking after a bounded number of tries even if the clock doesn't move", async () => {
    const { root, base } = fixture();
    let checks = 0;
    const report = await run(
      baseOptions(root, base, {
        isPublished: async () => {
          checks++;
          return false;
        },
      }),
    );
    expect(report.skipped).toEqual([{ tag: "@x/foo@0.2.0", reason: "not on npm" }]);
    expect(checks).toBeGreaterThan(1);
    expect(checks).toBeLessThanOrEqual(20);
  });

  it("warns and skips when the registry can't be reached", async () => {
    const { root, base } = fixture();
    const report = await run(
      baseOptions(root, base, {
        isPublished: async () => {
          throw new Error("registry down");
        },
      }),
    );
    expect(report.tags).toEqual([]);
    expect(report.warnings).toEqual([expect.stringContaining("registry down")]);
  });

  it("leaves a tag already at the version commit alone and still creates a missing release", async () => {
    const { root, base, version } = fixture();
    const { api, calls } = fakeApi();
    const report = await run(baseOptions(root, base, { api, remoteTag: async () => version }));
    expect(posts(calls, "git/refs")).toEqual([]);
    expect(posts(calls, "releases")).toHaveLength(1);
    expect(report.tags).toEqual([{ tag: "@x/foo@0.2.0", sha: version, status: "exists" }]);
  });

  it("leaves an existing release alone", async () => {
    const { root, base, version } = fixture();
    const { api, calls } = fakeApi({
      "GET releases?per_page=100&page=1": { status: 200, json: [{ tag_name: "@x/foo@0.2.0" }] },
    });
    const report = await run(baseOptions(root, base, { api, remoteTag: async () => version }));
    expect(posts(calls, "releases")).toEqual([]);
    expect(report.releases).toEqual([{ tag: "@x/foo@0.2.0", status: "exists" }]);
  });

  it("pages through the release list", async () => {
    const { root, base, version } = fixture();
    const page1 = Array.from({ length: 100 }, (_, i) => ({ tag_name: `other@${i}` }));
    const { api, calls } = fakeApi({
      "GET releases?per_page=100&page=1": { status: 200, json: page1 },
      "GET releases?per_page=100&page=2": { status: 200, json: [{ tag_name: "@x/foo@0.2.0" }] },
    });
    await run(baseOptions(root, base, { api, remoteTag: async () => version }));
    expect(posts(calls, "releases")).toEqual([]);
  });

  it("never moves a tag that points somewhere else", async () => {
    const { root, base, scaffold } = fixture();
    const { api, calls } = fakeApi();
    const report = await run(baseOptions(root, base, { api, remoteTag: async () => scaffold }));
    expect(calls.filter((c) => c.method === "POST")).toEqual([]);
    expect(report.skipped).toEqual([{ tag: "@x/foo@0.2.0", reason: expect.stringContaining(scaffold.slice(0, 7)) }]);
  });

  it("warns and goes on when a ruleset or tag protection refuses the tag", async () => {
    const { root, base } = fixture();
    // A second package, set by its own version commit on top of the base.
    git(root, "checkout", "-q", base);
    writePackage(root, "bar", { name: "@x/bar", version: "1.0.0" });
    const barVersion = commit(root, "chore(release): version packages (#4)");
    const { api, calls } = fakeApi({
      "POST git/refs": (body) =>
        (body as { ref: string }).ref === "refs/tags/@x/bar@1.0.0"
          ? { status: 422, json: { message: "Repository rule violations found" } }
          : { status: 201, json: {} },
    });
    const report = await run(baseOptions(root, barVersion, { api }));
    expect(report.warnings).toEqual([expect.stringContaining("Repository rule violations found")]);
    expect(report.tags.map((t) => t.tag)).toEqual(["@x/foo@0.2.0"]);
    // No release for a tag that couldn't be made.
    expect(posts(calls, "releases").map((c) => (c.body as { tag_name: string }).tag_name)).toEqual(["@x/foo@0.2.0"]);
  });

  it("warns on an API error or a timed-out request and still does the other packages", async () => {
    const { root, base } = fixture();
    git(root, "checkout", "-q", base);
    writePackage(root, "bar", { name: "@x/bar", version: "1.0.0" });
    const head = commit(root, "chore(release): version packages (#4)");
    const abort = Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" });
    let refs = 0;
    const { api } = fakeApi({
      "POST git/refs": () => {
        refs++;
        if (refs === 1) throw abort;
        return { status: 201, json: {} };
      },
      "POST releases": { status: 500, json: { message: "Server Error" } },
    });
    const report = await run(baseOptions(root, head, { api }));
    // Packages go in directory order: bar's tag request times out, foo's goes through.
    expect(report.tags.map((t) => t.tag)).toEqual(["@x/foo@0.2.0"]);
    expect(report.warnings.some((w) => w.includes("aborted due to timeout"))).toBe(true);
    expect(report.warnings.some((w) => w.includes("Server Error"))).toBe(true);
  });

  it("warns and skips releases when they can't be listed, but still tags", async () => {
    const { root, base } = fixture();
    const { api, calls } = fakeApi({ "GET releases?per_page=100&page=1": new Error("network down") });
    const report = await run(baseOptions(root, base, { api }));
    expect(report.tags).toHaveLength(1);
    expect(posts(calls, "releases")).toEqual([]);
    expect(report.warnings).toEqual([expect.stringContaining("network down")]);
  });

  it("links the CHANGELOG by commit and warns when the version has no section", async () => {
    const root = tempDir();
    git(root, "init", "-q", "-b", "main");
    writePackage(root, "foo", { name: "@x/foo", version: "1.0.0" }, "# @x/foo\n");
    const version = commit(root, "chore(release): version packages (#1)");
    const { api, calls } = fakeApi();
    const report = await run(baseOptions(root, version, { api }));
    expect(posts(calls, "releases").map((c) => (c.body as { body: string }).body)).toEqual([
      `See [CHANGELOG.md](https://github.com/owner/repo/blob/${version}/packages/foo/CHANGELOG.md).`,
    ]);
    expect(report.warnings).toEqual([expect.stringContaining("no CHANGELOG section")]);
  });

  it("skips what it can't start before the deadline, and still reports", async () => {
    const { root, base } = fixture();
    git(root, "checkout", "-q", base);
    writePackage(root, "bar", { name: "@x/bar", version: "1.0.0" });
    const head = commit(root, "chore(release): version packages (#4)");
    let clock = 0;
    const report = await run(
      baseOptions(root, head, {
        deadlineMs: 1000,
        now: () => clock,
        isPublished: async () => {
          clock += 5000;
          return true;
        },
      }),
    );
    expect(report.tags).toHaveLength(1);
    expect(report.skipped).toEqual([{ tag: expect.any(String), reason: "out of time" }]);
  });

  it("makes no POST in a dry run, and reports what it would do", async () => {
    const { root, base, version } = fixture();
    const { api, calls } = fakeApi();
    const report = await run(baseOptions(root, base, { api, dryRun: true }));
    expect(calls.filter((c) => c.method === "POST")).toEqual([]);
    expect(report.tags).toEqual([{ tag: "@x/foo@0.2.0", sha: version, status: "would create" }]);
    expect(report.releases).toEqual([{ tag: "@x/foo@0.2.0", status: "would create" }]);
  });
});

describe("main", () => {
  it("exits 0 and warns when run throws", async () => {
    const lines: string[] = [];
    const code = await main({
      env: {},
      log: (line) => void lines.push(line),
      run: async () => {
        throw new Error("packages/ unreadable");
      },
    });
    expect(code).toBe(0);
    expect(lines.some((l) => l.startsWith("::warning::") && l.includes("packages/ unreadable"))).toBe(true);
  });

  it("exits 0 when the API fails for every package, and writes the step summary", async () => {
    const { root, base } = fixture();
    const summary = join(tempDir(), "summary.md");
    writeFileSync(summary, "");
    const lines: string[] = [];
    const code = await main({
      env: { GITHUB_TOKEN: "t", GITHUB_REPOSITORY: "owner/repo", GITHUB_SHA: base, GITHUB_STEP_SUMMARY: summary },
      root,
      log: (line) => void lines.push(line),
      overrides: {
        api: async () => {
          throw new Error("api down");
        },
        isPublished: async () => true,
        remoteTag: async () => null,
        sleep: async () => {},
      },
    });
    expect(code).toBe(0);
    expect(lines.some((l) => l.startsWith("::warning::") && l.includes("api down"))).toBe(true);
    expect(readFileSync(summary, "utf8")).toContain("@x/foo@0.2.0");
  });

  it("is a dry run without a token", async () => {
    const { root, base } = fixture();
    const { api, calls } = fakeApi();
    const lines: string[] = [];
    const code = await main({
      env: { GITHUB_REPOSITORY: "owner/repo", GITHUB_SHA: base },
      root,
      log: (line) => void lines.push(line),
      overrides: { api, isPublished: async () => true, remoteTag: async () => null },
    });
    expect(code).toBe(0);
    expect(calls.filter((c) => c.method === "POST")).toEqual([]);
    expect(lines.join("\n")).toContain("dry run");
  });
});
