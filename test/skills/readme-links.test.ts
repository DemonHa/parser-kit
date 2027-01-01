// Links in the READMEs must resolve. A package README ships in its npm
// tarball, and npmjs.com resolves a relative link against the repository root,
// not the package folder, so `../../LICENSE` breaks there. A package README may
// therefore link only its own headings (`#…`) and absolute URLs. The root
// README is read on GitHub only, so its relative links must name files that
// exist. In both, a link to this repo on GitHub (github.com/DemonHa/parser-kit)
// must name a file or folder that exists, and a heading it has.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { anchors, anchorsOf, checkGithubLink, links, ROOT } from "./markdown";

interface Readme {
  rel: string;
  path: string;
  text: string;
  /** Published to npm: relative file links break there. */
  published: boolean;
}

const read = (rel: string, published: boolean): Readme => {
  const path = join(ROOT, rel);
  return { rel, path, text: readFileSync(path, "utf8"), published };
};

const readmes: Readme[] = [
  read("README.md", false),
  ...readdirSync(join(ROOT, "packages"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(ROOT, "packages", entry.name, "README.md")))
    .map((entry) => read(`packages/${entry.name}/README.md`, true)),
];

/** Problems with one link target in a README, or [] when it's fine. */
function check(readme: Pick<Readme, "path" | "text" | "published">, target: string): string[] {
  if (target.startsWith("#")) {
    return anchors(readme.text).has(target.slice(1)) ? [] : [`no heading for ${target}`];
  }
  const github = checkGithubLink(target);
  if (github) return github;
  // Other sites (npm, shields.io, the DBML and Prisma docs) aren't checked here.
  if (/^[a-z]+:/i.test(target)) return target.startsWith("https://") ? [] : [`not https: ${target}`];
  if (readme.published) {
    return ["relative link breaks on npmjs.com: use a https://github.com/DemonHa/parser-kit/blob/main/… URL"];
  }
  const [path = "", anchor] = target.split("#");
  const file = resolve(dirname(readme.path), path);
  if (relative(ROOT, file).startsWith("..")) return [`relative link leaves the repo`];
  if (!existsSync(file)) return [`${path} doesn't exist`];
  if (anchor && !anchorsOf(file).has(anchor)) return [`no heading #${anchor} in ${path}`];
  return [];
}

describe.each(readmes.map((readme) => [readme.rel, readme] as const))("%s", (_rel, readme) => {
  it("has working links", () => {
    const problems = links(readme.text).flatMap((target) =>
      check(readme, target).map((problem) => `${target}: ${problem}`),
    );
    expect(problems).toEqual([]);
  });
});

describe("README link checker", () => {
  const published = { path: join(ROOT, "packages/core/README.md"), text: "# Title\n\n## Usage\n", published: true };
  const root = { ...published, path: join(ROOT, "README.md"), published: false };

  const readmeFor = { package: published, root };

  it.each([
    ["package", "../../LICENSE", /breaks on npmjs\.com/],
    ["package", "../../CONTRIBUTING.md", /breaks on npmjs\.com/],
    ["package", "#no-such-heading", /no heading/],
    ["package", "https://github.com/DemonHa/parser-kit/blob/main/no/such/file.ts", /not in the repo/],
    ["package", "https://github.com/DemonHa/parser-kit/blob/main/packages/sql/README.md#nope", /no heading/],
    ["package", "http://example.com", /not https/],
    ["root", "no/such/file.md", /doesn't exist/],
    ["root", "packages/core/README.md#no-such-heading", /no heading/],
    ["root", "../outside.md", /leaves the repo/],
  ] as const)("rejects, in a %s README, %s", (kind, target, problem) => {
    expect(check(readmeFor[kind], target).join()).toMatch(problem);
  });

  it.each([
    ["package", "#usage"],
    ["package", "https://github.com/DemonHa/parser-kit/blob/main/LICENSE"],
    ["root", "packages/core/README.md#printing-parser-kitcoreprint"],
    ["root", "LICENSE"],
  ] as const)("accepts, in a %s README, %s", (kind, target) => {
    expect(check(readmeFor[kind], target)).toEqual([]);
  });

  it("skips link-like text in code spans and fenced blocks", () => {
    // Forms the dbml and sql READMEs hold: an array type in a code span, and a
    // bracketed T-SQL name before a parenthesised size in a code block.
    const text = "A type `int[](1)` here.\n\n```sql\nCREATE TABLE t ([Name] [nvarchar](100))\n```\n";
    expect(links(text)).toEqual([]);
  });
});
