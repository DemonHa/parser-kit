// Links in the skills and the plugin README must keep working once the files
// leave this repo: Claude Code copies only the plugin folder into its cache,
// and other agents' users copy a single skill folder. So a relative link may
// only point inside its own skill (or, from the plugin README, inside the
// plugin). Anything else is a GitHub URL on main, checked against this repo,
// or a node_modules/@parser-kit/<pkg>/… path, checked against what the
// package publishes.

import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { anchors, links, nodeModulesPaths, ROOT, skills } from "./markdown";

const PLUGIN = join(ROOT, "plugins/parser-kit");
const GITHUB = /^https:\/\/github\.com\/DemonHa\/parser-kit(?:\/(blob|tree)\/main\/([^#?]+))?\/?(?:#(.+))?$/;
/** Files npm adds to every tarball whatever `files` says. */
const ALWAYS_PUBLISHED = new Set(["", "README.md", "package.json", "LICENSE"]);

interface Doc {
  rel: string;
  path: string;
  text: string;
  /** The folder relative links must stay inside. */
  scope: string;
}

const docs: Doc[] = [
  ...skills().flatMap((skill) => skill.files.map((file) => ({ ...file, scope: skill.dir }))),
  {
    rel: "plugins/parser-kit/README.md",
    path: join(PLUGIN, "README.md"),
    text: readFileSync(join(PLUGIN, "README.md"), "utf8"),
    scope: PLUGIN,
  },
];

const anchorsOf = (path: string) => anchors(readFileSync(path, "utf8"));
const inside = (scope: string, path: string) => !relative(scope, path).startsWith("..");

/** Problems with one link target, or [] when it's fine. */
function check(doc: Doc, target: string): string[] {
  if (target.startsWith("#")) {
    return anchorsOf(doc.path).has(target.slice(1)) ? [] : [`no heading for ${target}`];
  }
  const github = GITHUB.exec(target);
  if (github) {
    const [, kind, path = "", anchor] = github;
    const file = join(ROOT, path === "" ? "README.md" : path);
    if (!existsSync(file)) return [`${path} is not in the repo`];
    if (kind === "blob" && !statSync(file).isFile()) return [`blob link to a folder: ${path}`];
    if (kind === "tree" && !statSync(file).isDirectory()) return [`tree link to a file: ${path}`];
    if (anchor && !anchorsOf(file).has(anchor)) return [`no heading #${anchor} in ${path || "README.md"}`];
    return [];
  }
  if (/^[a-z]+:/i.test(target)) {
    // Other sites (npm, agentskills.io, the issue tracker) aren't checked here.
    return target.startsWith("https://") ? [] : [`not https: ${target}`];
  }
  const [path = "", anchor] = target.split("#");
  const file = resolve(dirname(doc.path), path);
  if (!inside(doc.scope, file)) return [`relative link leaves ${relative(ROOT, doc.scope)}: use a GitHub URL`];
  if (!existsSync(file)) return [`${path} doesn't exist`];
  if (anchor && !anchorsOf(file).has(anchor)) return [`no heading #${anchor} in ${path}`];
  return [];
}

/** Problems with a node_modules/@parser-kit/<pkg>/<path> mention. */
function checkPublished(pkg: string, path: string): string[] {
  const dir = join(ROOT, "packages", pkg);
  if (!existsSync(join(dir, "package.json"))) return [`no package @parser-kit/${pkg}`];
  if (ALWAYS_PUBLISHED.has(path)) return [];
  const files: string[] = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).files;
  const top = path.split("/")[0]!;
  const included = files.some((entry) => entry === top || entry === path);
  const excluded = files.some(
    (entry) => entry.startsWith("!") && entry.endsWith("*.test.ts") && path.endsWith(".test.ts"),
  );
  if (!included || excluded) return [`${path} is not published (package.json "files")`];
  // build/ is generated, so it's checked against `files` only, not the disk.
  if (top === "build") return [];
  return existsSync(join(dir, path)) ? [] : [`${path} doesn't exist in packages/${pkg}`];
}

describe.each(docs.map((doc) => [doc.rel, doc] as const))("%s", (_rel, doc) => {
  it("has working links", () => {
    const problems = links(doc.text).flatMap((target) => check(doc, target).map((problem) => `${target}: ${problem}`));
    expect(problems).toEqual([]);
  });

  it("names only published node_modules paths", () => {
    const problems = nodeModulesPaths(doc.text).flatMap(({ pkg, path }) =>
      checkPublished(pkg, path).map((problem) => `node_modules/@parser-kit/${pkg}/${path}: ${problem}`),
    );
    expect(problems).toEqual([]);
  });
});

describe("link checker", () => {
  const doc = docs[0]!;
  it.each([
    ["../../../../AGENTS.md", /leaves/],
    ["missing.md", /doesn't exist/],
    ["#no-such-heading", /no heading/],
    ["https://github.com/DemonHa/parser-kit/blob/main/no/such/file.ts", /not in the repo/],
    ["https://github.com/DemonHa/parser-kit/blob/main/packages/sql/README.md#no-such-heading", /no heading/],
    ["http://example.com", /not https/],
  ])("rejects %s", (target, problem) => {
    expect(check(doc, target).join()).toMatch(problem);
  });

  it.each([
    ["sql", "test/corpus.ts", /not published/],
    ["core", "src/lexer.test.ts", /not published/],
    ["core", "src/no-such-file.ts", /doesn't exist/],
    ["nope", "README.md", /no package/],
  ])("rejects node_modules/@parser-kit/%s/%s", (pkg, path, problem) => {
    expect(checkPublished(pkg, path).join()).toMatch(problem);
  });
});
