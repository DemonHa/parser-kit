// The root llms.txt (https://llmstxt.org/, v2.1) and context7.json (Context7's
// indexing config, https://context7.com/docs/library-owners) point tools that
// read them at files in this repo, so every entry must name something that
// exists. llms.txt links are absolute raw URLs on main, because the file is
// also read from GitHub's raw host, where a relative link resolves against
// whatever URL it was fetched from.
//
// context7.json follows Context7's documented rules: an `excludeFolders` entry
// without a slash matches a folder of that name at any depth, one with a slash
// matches that path at any depth; `excludeFiles` entries are bare file names
// (the schema's pattern is `^[^/\\]+$`); `folders: []` scans the whole repo,
// and setting either exclude list replaces Context7's defaults. The test keeps
// to plain names and paths (no globs), so it can apply those rules exactly and
// check which Markdown files Context7 would read.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { links, ROOT } from "./markdown";

const RAW = "https://raw.githubusercontent.com/DemonHa/parser-kit/main/";

/** The repo's tracked files, as paths from the root. */
const tracked = execFileSync("git", ["ls-files"], { cwd: ROOT, encoding: "utf8" }).split("\n").filter(Boolean);

/** Problems with an llms.txt, or [] when it's fine. */
/** Raw links serve only committed files, so a link must name a tracked file, not just one on disk. */
const trackedSet = new Set(tracked);

function checkLlmsTxt(text: string, fileExists = (path: string) => trackedSet.has(path)): string[] {
  const problems: string[] = [];
  const lines = text.split("\n");
  if (!/^# \S/.test(lines[0] ?? "")) problems.push("the first line isn't an H1");
  const firstOther = lines.slice(1).find((line) => line.trim() !== "");
  if (!firstOther?.startsWith("> ")) problems.push("no blockquote summary after the H1");
  if (lines.slice(1).some((line) => /^# /.test(line))) problems.push("more than one H1");
  // Under an H2, every non-blank line is a file-list item: `- [name](url)` with optional `: notes`.
  let inSection = false;
  for (const line of lines) {
    if (line.startsWith("## ")) inSection = true;
    else if (inSection && line.trim() !== "" && !/^- \[[^\]]+\]\([^)\s]+\)(?::\s.+)?$/.test(line)) {
      problems.push(`not a file-list item: ${line}`);
    }
  }
  const targets = links(text);
  if (targets.length === 0) problems.push("no links");
  for (const target of targets) {
    if (!target.startsWith(RAW)) {
      problems.push(`${target}: not an absolute ${RAW}… link`);
      continue;
    }
    const path = target.slice(RAW.length);
    if (path.includes("#") || path.includes("?")) problems.push(`${target}: raw links take no anchor or query`);
    else if (!fileExists(path)) problems.push(`${target}: ${path} is not a file in the repo`);
  }
  return problems;
}

interface Context7 {
  folders?: string[];
  excludeFolders?: string[];
  excludeFiles?: string[];
  [key: string]: unknown;
}

const KNOWN = new Set([
  "$schema",
  "projectTitle",
  "description",
  "branch",
  "folders",
  "excludeFolders",
  "excludeFiles",
  "includeExtensions",
  "rules",
  "disallow",
  "redirect",
  "previousVersions",
  "url",
  "public_key",
]);

/** True when `pattern` (a folder name or a slash-separated path) names a folder on `file`'s path, at any depth. */
const folderMatches = (pattern: string, file: string): boolean => {
  const want = pattern.split("/");
  const dirs = file.split("/").slice(0, -1);
  for (let i = 0; i + want.length <= dirs.length; i++) {
    if (want.every((part, j) => dirs[i + j] === part)) return true;
  }
  return false;
};

/** The tracked files context7.json lets Context7 read (before its own format filter). */
function context7Files(config: Context7, files: string[] = tracked): string[] {
  const folders = config.folders ?? [];
  return files.filter((file) => {
    const name = file.split("/").pop()!;
    if ((config.excludeFiles ?? []).includes(name)) return false;
    if ((config.excludeFolders ?? []).some((pattern) => folderMatches(pattern, file))) return false;
    if (folders.length === 0) return true;
    // With `folders` set, Context7 still reads the README files at the root.
    return /^README[^/]*$/.test(file) || folders.some((folder) => file.startsWith(`${folder}/`));
  });
}

/** Problems with a context7.json, or [] when it's fine. */
function checkContext7(config: Context7, files: string[] = tracked): string[] {
  const problems: string[] = [];
  for (const key of Object.keys(config)) if (!KNOWN.has(key)) problems.push(`unknown field ${key}`);
  const title = config.projectTitle;
  if (typeof title !== "string" || title.length < 1 || title.length > 100) problems.push("projectTitle: 1–100 chars");
  const description = config.description;
  if (typeof description !== "string" || description.length < 10 || description.length > 500) {
    problems.push("description: 10–500 chars");
  }
  const glob = /[*?[\]{}]/;
  for (const folder of config.folders ?? []) {
    if (glob.test(folder)) problems.push(`folders: ${folder}: no globs, so this test can check it`);
    else if (!files.some((file) => file.startsWith(`${folder}/`))) problems.push(`folders: ${folder} doesn't exist`);
  }
  for (const pattern of config.excludeFolders ?? []) {
    if (glob.test(pattern)) problems.push(`excludeFolders: ${pattern}: no globs, so this test can check it`);
    else if (!files.some((file) => folderMatches(pattern, file))) {
      problems.push(`excludeFolders: ${pattern} matches no folder`);
    }
  }
  for (const name of config.excludeFiles ?? []) {
    if (/[/\\]/.test(name)) problems.push(`excludeFiles: ${name}: a file name, not a path`);
    else if (!files.some((file) => file.split("/").pop() === name))
      problems.push(`excludeFiles: ${name} matches no file`);
  }
  return problems;
}

describe("llms.txt", () => {
  const text = readFileSync(join(ROOT, "llms.txt"), "utf8");

  it("follows the format, and every link names a file in the repo", () => {
    expect(checkLlmsTxt(text)).toEqual([]);
  });

  it("links every package README and every skill", () => {
    const linked = new Set(links(text).map((target) => target.slice(RAW.length)));
    const wanted = tracked.filter((file) =>
      /^(packages\/[^/]+\/README\.md|plugins\/parser-kit\/skills\/[^/]+\/SKILL\.md)$/.test(file),
    );
    expect(wanted.length).toBeGreaterThan(0);
    expect(wanted.filter((file) => !linked.has(file))).toEqual([]);
  });

  it.each([
    ["a missing file", `# x\n\n> y\n\n## Docs\n\n- [x](${RAW}packages/nope/README.md)\n`, /not a file in the repo/],
    ["a relative link", "# x\n\n> y\n\n## Docs\n\n- [x](packages/sql/README.md)\n", /not an absolute/],
    [
      "a blob URL",
      "# x\n\n> y\n\n## Docs\n\n- [x](https://github.com/DemonHa/parser-kit/blob/main/README.md)\n",
      /not an absolute/,
    ],
    ["an anchor", `# x\n\n> y\n\n## Docs\n\n- [x](${RAW}README.md#why)\n`, /no anchor/],
    ["a folder", `# x\n\n> y\n\n## Docs\n\n- [x](${RAW}packages/sql)\n`, /not a file/],
    ["no H1", `> y\n\n## Docs\n\n- [x](${RAW}README.md)\n`, /H1/],
    ["no summary", `# x\n\nText.\n\n## Docs\n\n- [x](${RAW}README.md)\n`, /blockquote/],
    ["prose in a section", `# x\n\n> y\n\n## Docs\n\nSee [x](${RAW}README.md).\n`, /not a file-list item/],
  ])("rejects %s", (_name, bad, problem) => {
    expect(checkLlmsTxt(bad).join("\n")).toMatch(problem);
  });

  it("rejects a file that is on disk but not committed", () => {
    // pnpm writes this on install; it is gitignored, so raw.githubusercontent.com would 404.
    const path = "node_modules/.modules.yaml";
    expect(existsSync(join(ROOT, path))).toBe(true);
    expect(checkLlmsTxt(`# x\n\n> y\n\n## Docs\n\n- [x](${RAW}${path})\n`).join("\n")).toMatch(
      /not a file in the repo/,
    );
  });
});

describe("context7.json", () => {
  const config = JSON.parse(readFileSync(join(ROOT, "context7.json"), "utf8")) as Context7;

  it("names only folders and files that exist", () => {
    expect(checkContext7(config)).toEqual([]);
  });

  it("lets Context7 read the READMEs, the skills, CONTRIBUTING.md and SECURITY.md", () => {
    const read = new Set(context7Files(config));
    const wanted = tracked.filter((file) =>
      /^(README\.md|CONTRIBUTING\.md|SECURITY\.md|llms\.txt|packages\/[^/]+\/README\.md|plugins\/parser-kit\/(README\.md|skills\/.+\.md))$/.test(
        file,
      ),
    );
    expect(wanted.filter((file) => !read.has(file))).toEqual([]);
  });

  it("keeps source, tests, benches, changelogs and agent instructions out", () => {
    const docs = context7Files(config).filter((file) => /\.(md|mdx|txt|rst)$/.test(file));
    expect(docs.filter((file) => /(^|\/)(AGENTS|CLAUDE|CHANGELOG)\.md$/.test(file))).toEqual([]);
    const code = context7Files(config).filter((file) => /(^|\/)(src|test|bench|test-support)\//.test(file));
    expect(code).toEqual([]);
  });

  it.each([
    ["a missing folder", { excludeFolders: ["no-such-folder"] }, /matches no folder/],
    ["a path in excludeFiles", { excludeFiles: ["packages/sql/AGENTS.md"] }, /a file name, not a path/],
    ["a missing file", { excludeFiles: ["NOPE.md"] }, /matches no file/],
    ["a glob", { excludeFolders: ["**/test"] }, /no globs/],
    ["a missing include folder", { folders: ["docs"] }, /doesn't exist/],
    ["an unknown field", { excludeFolder: ["src"] }, /unknown field/],
  ])("rejects %s", (_name, change, problem) => {
    expect(checkContext7({ ...config, ...change } as Context7).join("\n")).toMatch(problem);
  });

  it("matches folder paths at any depth, as Context7 does", () => {
    const files = ["packages/sql/test/a.md", "test/b.md", "packages/sql/README.md"];
    expect(context7Files({ excludeFolders: ["sql/test"] }, files)).toEqual(["test/b.md", "packages/sql/README.md"]);
    expect(context7Files({ excludeFolders: ["test"] }, files)).toEqual(["packages/sql/README.md"]);
    expect(context7Files({ folders: ["plugins"] }, ["README.md", "CONTRIBUTING.md", "plugins/x.md"])).toEqual([
      "README.md",
      "plugins/x.md",
    ]);
  });
});
