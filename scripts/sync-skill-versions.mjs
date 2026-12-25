// Brings the agent skills in plugins/parser-kit/skills in step with the
// package versions. `pnpm changeset:version` runs it right after
// `changeset version`, so it lands in the release PR:
//
// - each skill's `metadata.package-version` becomes its package's version;
// - when that version moved, every "(unreleased)" marker in the skill's
//   Markdown becomes "(since X.Y.Z)" ("(unreleased; details)" keeps its
//   details: "(since X.Y.Z; details)"), so readers on an older release can still
//   tell what is new. Any other spelling of "unreleased" in a skill stops
//   the sync with an error, before it writes anything.
//
// It reads only the final package.json versions (the changeset files are
// already deleted by then), so a dependent bump that has no changeset of its
// own is covered too. Usage: node scripts/sync-skill-versions.mjs [repo root]

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readFrontmatter, setMapEntry } from "./skill-frontmatter.mjs";

export const SKILLS_DIR = "plugins/parser-kit/skills";
export const UNRELEASED = "(unreleased)";
/** The two marker forms: `(unreleased)`, and `(unreleased; details)`, which keeps its details. Not global: safe for `test`. */
export const UNRELEASED_MARKER = /\(unreleased(?=[);])/i;

/**
 * The workspace's publishable packages by name, with their versions.
 * @param {string} root
 * @returns {Map<string, string>}
 */
export function packageVersions(root) {
  /** @type {Map<string, string>} */
  const versions = new Map();
  for (const dir of readdirSync(join(root, "packages"), { withFileTypes: true })) {
    if (!dir.isDirectory()) continue;
    const manifest = JSON.parse(readFileSync(join(root, "packages", dir.name, "package.json"), "utf8"));
    versions.set(manifest.name, manifest.version);
  }
  return versions;
}

/**
 * The Markdown files of one skill: SKILL.md and references/*.md.
 * @param {string} skillDir
 */
export function skillFiles(skillDir) {
  const files = [join(skillDir, "SKILL.md")];
  const references = join(skillDir, "references");
  try {
    for (const name of readdirSync(references).sort()) if (name.endsWith(".md")) files.push(join(references, name));
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code !== "ENOENT") throw error;
  }
  return files;
}

/**
 * Syncs every skill under `root`. Returns what changed, for the log and tests.
 * @param {string} root
 * @returns {{ skill: string, from: string, to: string, markers: number }[]}
 */
export function syncSkillVersions(root) {
  const versions = packageVersions(root);
  const skillsRoot = join(root, SKILLS_DIR);
  // Any other "unreleased" would outlive the release, so refuse before writing anything.
  for (const entry of readdirSync(skillsRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    for (const file of skillFiles(join(skillsRoot, entry.name))) {
      const text = readFileSync(file, "utf8");
      const markers = text.match(new RegExp(UNRELEASED_MARKER.source, "gi"))?.length ?? 0;
      if ((text.match(/unreleased/gi)?.length ?? 0) !== markers) {
        throw new Error(
          `${file}: says "unreleased" in a form the sync can't date; write "${UNRELEASED}" or "(unreleased; …)"`,
        );
      }
    }
  }
  const changes = [];
  for (const entry of readdirSync(skillsRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const skillDir = join(skillsRoot, entry.name);
    const skillPath = join(skillDir, "SKILL.md");
    const text = readFileSync(skillPath, "utf8");
    const metadata = readFrontmatter(text).metadata;
    if (typeof metadata !== "object") throw new Error(`${skillPath}: no metadata map`);
    const pkg = metadata.package;
    const from = metadata["package-version"];
    const to = pkg === undefined ? undefined : versions.get(pkg);
    if (to === undefined || from === undefined) {
      throw new Error(`${skillPath}: metadata.package must name a workspace package, with a package-version`);
    }
    if (from === to) continue;
    writeFileSync(skillPath, setMapEntry(text, "metadata", "package-version", to));
    let markers = 0;
    for (const file of skillFiles(skillDir)) {
      const before = readFileSync(file, "utf8");
      const every = new RegExp(UNRELEASED_MARKER.source, "gi");
      const count = before.match(every)?.length ?? 0;
      if (count === 0) continue;
      markers += count;
      // `(unreleased)` becomes `(since X.Y.Z)`, `(unreleased; details)` `(since X.Y.Z; details)`.
      writeFileSync(file, before.replace(every, `(since ${to}`));
    }
    changes.push({ skill: entry.name, from, to, markers });
  }
  return changes;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(process.argv[2] ?? join(fileURLToPath(import.meta.url), "..", ".."));
  const changes = syncSkillVersions(root);
  if (changes.length === 0) console.log("skills: package versions already in step");
  for (const { skill, from, to, markers } of changes) {
    console.log(`skills: ${skill} ${from} -> ${to}, ${markers} unreleased marker(s) dated`);
  }
}
