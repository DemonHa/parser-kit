// Reads the agent skills in plugins/parser-kit and the repo's READMEs: their
// files, fenced code blocks, headings, links and inline code, and checks links
// to this repo on GitHub. Shared by the tests in this folder.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { SKILLS_DIR, skillFiles } from "../../scripts/sync-skill-versions.mjs";

export const ROOT = fileURLToPath(new URL("../../", import.meta.url));
export const SKILLS_ROOT = join(ROOT, SKILLS_DIR);

export interface Skill {
  /** The skill's directory name, which is also its `name`. */
  name: string;
  dir: string;
  /** SKILL.md first, then references/*.md. */
  files: { path: string; rel: string; text: string }[];
}

export const skills = (): Skill[] =>
  readdirSync(SKILLS_ROOT, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
    .map((name) => {
      const dir = join(SKILLS_ROOT, name);
      return {
        name,
        dir,
        files: skillFiles(dir).map((path) => ({ path, rel: relative(ROOT, path), text: readFileSync(path, "utf8") })),
      };
    });

export interface CodeBlock {
  /** The fence's language, e.g. "ts". */
  lang: string;
  /** Words after the language on the fence line, e.g. ["fragment"]. */
  flags: string[];
  code: string;
  /** 1-based line of the opening fence. */
  line: number;
}

/** The fenced code blocks of a Markdown text. */
export function codeBlocks(text: string): CodeBlock[] {
  const blocks: CodeBlock[] = [];
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const open = /^(\s*)(`{3,}|~{3,})(\S*)(.*)$/.exec(lines[i]!);
    if (!open) continue;
    const [, indent, fence, lang, rest] = open;
    const body: string[] = [];
    let j = i + 1;
    while (j < lines.length && !lines[j]!.trim().startsWith(fence!)) {
      body.push(lines[j]!.startsWith(indent!) ? lines[j]!.slice(indent!.length) : lines[j]!);
      j++;
    }
    if (j === lines.length) throw new Error(`unclosed code fence at line ${i + 1}`);
    blocks.push({ lang: lang!, flags: rest!.trim().split(/\s+/).filter(Boolean), code: body.join("\n"), line: i + 1 });
    i = j;
  }
  return blocks;
}

/** The text with every fenced code block blanked out (line numbers kept). */
export function withoutCodeBlocks(text: string): string {
  const lines = text.split("\n");
  let fence: string | null = null;
  return lines
    .map((line) => {
      const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
      if (fence === null && marker) {
        fence = marker;
        return "";
      }
      if (fence !== null) {
        if (line.trim().startsWith(fence)) fence = null;
        return "";
      }
      return line;
    })
    .join("\n");
}

/** Inline code spans outside fenced blocks. */
export const inlineCode = (text: string): string[] =>
  [...withoutCodeBlocks(text).matchAll(/(`+)([^`\n]|[^`\n][\s\S]*?[^`\n])\1(?!`)/g)].map((match) => match[2]!.trim());

/** GitHub's anchor for a heading: lower case, punctuation dropped, spaces to hyphens. */
export const slug = (heading: string): string =>
  heading
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[`*_]/g, (char) => (char === "_" ? "_" : ""))
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .replace(/\s/g, "-");

/** The anchors a Markdown text's headings get on GitHub (duplicates numbered). */
export function anchors(text: string): Set<string> {
  const seen = new Map<string, number>();
  const out = new Set<string>();
  for (const match of withoutCodeBlocks(text).matchAll(/^#{1,6}\s+(.+?)\s*#*\s*$/gm)) {
    const base = slug(match[1]!);
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    out.add(count === 0 ? base : `${base}-${count}`);
  }
  return out;
}

/** Link targets outside code: `[text](target)` and `<https://…>`. */
export const links = (text: string): string[] => {
  const prose = withoutCodeBlocks(text).replace(/`[^`\n]*`/g, "");
  return [
    ...[...prose.matchAll(/\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)].map((match) => match[1]!),
    ...[...prose.matchAll(/<(https?:\/\/[^>\s]+)>/g)].map((match) => match[1]!),
  ];
};

/** Every `node_modules/@parser-kit/<pkg>/<path>` mentioned anywhere, code included. */
export const nodeModulesPaths = (text: string): { pkg: string; path: string }[] =>
  [...text.matchAll(/node_modules\/@parser-kit\/([a-z-]+)(?:\/([^\s`)\]"',;]*))?/g)].map((match) => ({
    pkg: match[1]!,
    path: (match[2] ?? "").replace(/[.:]+$/, ""),
  }));

/** A link to this repo on GitHub, on main: the repo root, or `blob/main/…` or `tree/main/…`. */
const GITHUB = /^https:\/\/github\.com\/DemonHa\/parser-kit(?:\/(blob|tree)\/main\/([^#?]+))?\/?(?:#(.+))?$/;

/** The anchors of a Markdown file's headings. */
export const anchorsOf = (path: string): Set<string> => anchors(readFileSync(path, "utf8"));

/**
 * Problems with a link to this repo on GitHub, checked against the checkout: the file or folder exists, `blob`
 * names a file and `tree` a folder, and the anchor is a heading of the file. Null when the target isn't such a
 * link.
 */
export function checkGithubLink(target: string): string[] | null {
  const github = GITHUB.exec(target);
  if (!github) return null;
  const [, kind, path = "", anchor] = github;
  const file = join(ROOT, path === "" ? "README.md" : path);
  if (!existsSync(file)) return [`${path} is not in the repo`];
  if (kind === "blob" && !statSync(file).isFile()) return [`blob link to a folder: ${path}`];
  if (kind === "tree" && !statSync(file).isDirectory()) return [`tree link to a file: ${path}`];
  if (anchor && !anchorsOf(file).has(anchor)) return [`no heading #${anchor} in ${path || "README.md"}`];
  return [];
}
