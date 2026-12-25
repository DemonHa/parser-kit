// The plugin's manifests and each skill's frontmatter, held to the Agent
// Skills spec (agentskills.io/specification) and to this repo's rules, plus
// the release-time sync script (scripts/sync-skill-versions.mjs) and the
// frontmatter reader they share.

import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  changesetPackages,
  parseFrontmatter,
  readFrontmatter,
  setMapEntry,
  splitFrontmatter,
} from "../../scripts/skill-frontmatter.mjs";
import {
  packageVersions,
  SKILLS_DIR,
  syncSkillVersions,
  UNRELEASED,
  UNRELEASED_MARKER,
} from "../../scripts/sync-skill-versions.mjs";
import { ROOT, skills } from "./markdown";

const readJson = (path: string) => JSON.parse(readFileSync(join(ROOT, path), "utf8"));

/** The spec's frontmatter fields. Claude Code accepts more, but claude.ai and the API reject them. */
const SPEC_KEYS = new Set(["name", "description", "license", "compatibility", "metadata", "allowed-tools"]);
const MAX_DESCRIPTION = 1024; // the spec's limit
const OUR_MAX_DESCRIPTION = 700; // ours: the listing shows every description in every session
const MAX_SKILL_LINES = 500;

/** Whether one of these changesets releases `pkg`: a `none` bump never moves the version, so it doesn't count. */
const releases = (pkg: string, changesets: string[]) =>
  changesets.some((text) => {
    const bump = changesetPackages(text)[pkg];
    return bump !== undefined && bump !== "none";
  });

describe("marketplace and plugin manifests", () => {
  const marketplace = readJson(".claude-plugin/marketplace.json");
  const plugin = readJson("plugins/parser-kit/.claude-plugin/plugin.json");

  it("the marketplace lists the one plugin by a relative path", () => {
    expect(Object.keys(marketplace).sort()).toEqual(["description", "name", "owner", "plugins"]);
    expect(marketplace.name).toBe("parser-kit");
    expect(marketplace.owner.name).toBeTruthy();
    expect(marketplace.plugins).toHaveLength(1);
    const [entry] = marketplace.plugins;
    expect(entry.source).toBe("./plugins/parser-kit");
    expect(entry.name).toBe(plugin.name);
    expect(readdirSync(join(ROOT, entry.source, "skills")).sort()).toEqual(skills().map((skill) => skill.name));
  });

  it("the plugin manifest has its metadata and no version", () => {
    expect(plugin).toMatchObject({
      name: "parser-kit",
      license: "MIT",
      repository: "https://github.com/DemonHa/parser-kit",
    });
    expect(plugin.description.length).toBeGreaterThan(0);
    // Unversioned on purpose: Claude Code then versions the plugin by commit,
    // so users get every merged change without anyone bumping a number.
    expect("version" in plugin).toBe(false);
    expect(marketplace.plugins.some((entry: object) => "version" in entry)).toBe(false);
  });

  it("the plugin folder holds only the manifest, a README and the skills", () => {
    const entries = readdirSync(join(ROOT, "plugins/parser-kit")).sort();
    expect(entries).toEqual([".claude-plugin", "README.md", "skills"]);
  });
});

describe.each(skills().map((skill) => [skill.name, skill] as const))("skill %s", (name, skill) => {
  const [main] = skill.files;
  const data = readFrontmatter(main!.text);

  it("has only spec frontmatter fields, with a valid name", () => {
    expect(Object.keys(data).filter((key) => !SPEC_KEYS.has(key))).toEqual([]);
    expect(data.name).toBe(name);
    expect(name).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    expect(name.length).toBeLessThanOrEqual(64);
    expect(name.startsWith("parser-kit-")).toBe(true);
  });

  it("has a description within limits that says when to use it", () => {
    const description = data.description;
    expect(typeof description).toBe("string");
    expect((description as string).length).toBeGreaterThan(0);
    expect((description as string).length).toBeLessThanOrEqual(Math.min(MAX_DESCRIPTION, OUR_MAX_DESCRIPTION));
    expect(description).toMatch(/Use when /);
  });

  it("is MIT and names its package at the package's current version", () => {
    expect(data.license).toBe("MIT");
    const metadata = data.metadata as Record<string, string>;
    expect(Object.keys(metadata).sort()).toEqual(["package", "package-version"]);
    const versions = packageVersions(ROOT);
    expect(versions.has(metadata.package!)).toBe(true);
    expect(metadata["package-version"]).toBe(versions.get(metadata.package!));
    expect(name).toBe(`parser-kit-${metadata.package!.replace("@parser-kit/", "")}`);
  });

  it("keeps SKILL.md short and its files one level deep", () => {
    expect(main!.text.split("\n").length).toBeLessThanOrEqual(MAX_SKILL_LINES);
    const entries = readdirSync(skill.dir, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name).slice(skill.dir.length + 1))
      .sort();
    expect(entries.filter((path) => path !== "SKILL.md" && !/^references\/[a-z0-9-]+\.md$/.test(path))).toEqual([]);
  });

  it(`marks unreleased API "${UNRELEASED}" only while a changeset for its package is pending`, () => {
    // Every form the release sync dates: `(unreleased)` and `(unreleased; details)`.
    const marked = skill.files.filter((file) => UNRELEASED_MARKER.test(file.text)).map((file) => file.rel);
    if (marked.length === 0) return;
    const pkg = (data.metadata as Record<string, string>).package!;
    const changesets = readdirSync(join(ROOT, ".changeset"))
      .filter((file) => file.endsWith(".md") && file !== "README.md")
      .map((file) => readFileSync(join(ROOT, ".changeset", file), "utf8"));
    const pending = releases(pkg, changesets);
    expect(pending, `${marked.join(", ")} mark ${UNRELEASED} API, but no pending changeset names ${pkg}`).toBe(true);
  });

  it(`writes "unreleased" only as a marker the release sync dates`, () => {
    for (const file of skill.files) {
      const words = file.text.match(/unreleased/gi)?.length ?? 0;
      const markers = file.text.match(new RegExp(UNRELEASED_MARKER.source, "gi"))?.length ?? 0;
      expect(markers, `${file.rel}: write the marker as "${UNRELEASED}" or "(unreleased; …)"`).toBe(words);
    }
  });
});

describe("skill-frontmatter.mjs", () => {
  it("reads flat keys, quoted values and one nested map", () => {
    const text =
      '---\nname: a-b\ndescription: "Use when: it\'s needed"\nlicense: MIT\nmetadata:\n  package: "@x/y"\n  package-version: \'1.0.0\'\n---\nbody\n';
    expect(readFrontmatter(text)).toEqual({
      name: "a-b",
      description: "Use when: it's needed",
      license: "MIT",
      metadata: { package: "@x/y", "package-version": "1.0.0" },
    });
    expect(splitFrontmatter(text).body).toBe("body\n");
  });

  it.each([
    ["a list", "tools:\n  - a\n"],
    ["a block scalar", "description: >\n  folded\n"],
    ["an unquoted value with a colon", "description: Use when: x\n"],
    ["a duplicate key", "name: a\nname: b\n"],
    ["deeper nesting", "metadata:\n  a:\n    b: c\n"],
    ["an empty map", "metadata:\nname: a\n"],
    ["an unquoted boolean", "flag: true\n"],
    ["an unquoted null", "value: null\n"],
    ["an unquoted tilde", "value: ~\n"],
    ["an unquoted number", "metadata:\n  package-version: 1.10\n"],
    ["an unquoted integer", "version: 1\n"],
    ["a value that YAML reads as a comment", "value: #x\n"],
  ])("rejects %s", (_what, frontmatter) => {
    expect(() => parseFrontmatter(frontmatter)).toThrow();
  });

  it("requires the fences", () => {
    expect(() => splitFrontmatter("name: a\n")).toThrow(/no frontmatter/);
  });

  it("counts only changesets that move the package's version", () => {
    const sql = '---\n"@parser-kit/sql": patch\n---\n';
    const none = '---\n"@parser-kit/core": none\n---\n';
    expect(releases("@parser-kit/sql", [none, sql])).toBe(true);
    expect(releases("@parser-kit/core", [none, sql])).toBe(false);
  });

  it("reads a changeset's quoted package keys", () => {
    expect(changesetPackages("---\n\"@parser-kit/sql\": patch\n'@parser-kit/core': minor\n---\n\nText.\n")).toEqual({
      "@parser-kit/sql": "patch",
      "@parser-kit/core": "minor",
    });
    expect(() => changesetPackages('---\n"@parser-kit/sql": huge\n---\n')).toThrow(/bump/);
  });

  it("sets one map entry and leaves every other byte alone", () => {
    const text =
      '---\n# the skill\nname: x\nmetadata:\n  package: "@p/x"\n  package-version: "0.1.0"\nlicense: MIT\n---\n# Body\n';
    expect(setMapEntry(text, "metadata", "package-version", "0.2.0")).toBe(text.replace('"0.1.0"', '"0.2.0"'));
    expect(() => setMapEntry(text, "metadata", "missing", "1")).toThrow();
  });
});

describe("sync-skill-versions.mjs", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  /** A fixture repo: three packages at the given versions and a copy of the real skills. */
  const fixture = (versions: Record<string, string>) => {
    const root = mkdtempSync(join(tmpdir(), "skills-sync-"));
    dirs.push(root);
    for (const [dir, version] of Object.entries(versions)) {
      mkdirSync(join(root, "packages", dir), { recursive: true });
      writeFileSync(
        join(root, "packages", dir, "package.json"),
        JSON.stringify({ name: `@parser-kit/${dir}`, version }),
      );
    }
    cpSync(join(ROOT, SKILLS_DIR), join(root, SKILLS_DIR), { recursive: true });
    return root;
  };
  const current = Object.fromEntries(
    [...packageVersions(ROOT)].map(([name, version]) => [name.replace("@parser-kit/", ""), version]),
  );
  const read = (root: string, path: string) => readFileSync(join(root, SKILLS_DIR, path), "utf8");

  it("refuses to release a skill that says unreleased in a form it can't date", () => {
    for (const stray of [
      "(unreleased API)",
      "(Unreleased in 0.3)",
      "(unreleased-ish)",
      "not yet released, unreleased",
    ]) {
      const root = fixture({ ...current, sql: "9.0.1" });
      const sqlSkill = "parser-kit-sql/SKILL.md";
      writeFileSync(join(root, SKILLS_DIR, sqlSkill), `${read(root, sqlSkill)}\nA new method ${stray}.\n`);
      expect(() => syncSkillVersions(root), stray).toThrow("can't date");
    }
  });

  it("changes nothing when the versions already match", () => {
    const root = fixture(current);
    expect(syncSkillVersions(root)).toEqual([]);
    for (const skill of skills()) {
      for (const file of skill.files) expect(read(root, file.rel.slice(SKILLS_DIR.length + 1))).toBe(file.text);
    }
  });

  it("dates markers and bumps package-version for the packages that moved, dependents included", () => {
    // A release where core gets a minor bump and sql only a dependent patch
    // (no changeset of its own); dbml doesn't move.
    const root = fixture({ ...current, core: "9.1.0", sql: "9.0.1" });
    const coreRecipes = "parser-kit-core/references/recipes.md";
    const sqlSkill = "parser-kit-sql/SKILL.md";
    const dbmlSkill = "parser-kit-dbml/SKILL.md";
    writeFileSync(
      join(root, SKILLS_DIR, coreRecipes),
      `${read(root, coreRecipes)}\n- \`newThing\` ${UNRELEASED}\n- \`other\` ${UNRELEASED}\n`,
    );
    writeFileSync(
      join(root, SKILLS_DIR, sqlSkill),
      `${read(root, sqlSkill)}\nA new method ${UNRELEASED}.\n\`"kind"\` (unreleased; \`a\` or \`b\`)\n`,
    );
    const dbmlBefore = read(root, dbmlSkill);
    // The markers the skills already hold on main count too: a pending
    // changeset's skill note is dated in the same release.
    const held = (skill: string) =>
      skills()
        .flatMap((s) => s.files)
        .filter((f) => f.rel.startsWith(`${SKILLS_DIR}/${skill}/`))
        .reduce((n, f) => n + (f.text.match(new RegExp(UNRELEASED_MARKER.source, "gi"))?.length ?? 0), 0);

    expect(syncSkillVersions(root)).toEqual([
      { skill: "parser-kit-core", from: current.core, to: "9.1.0", markers: 2 + held("parser-kit-core") },
      { skill: "parser-kit-sql", from: current.sql, to: "9.0.1", markers: 2 + held("parser-kit-sql") },
    ]);
    expect(read(root, coreRecipes)).toContain("- `newThing` (since 9.1.0)\n- `other` (since 9.1.0)\n");
    expect(read(root, coreRecipes)).not.toContain(UNRELEASED);
    expect(readFrontmatter(read(root, "parser-kit-core/SKILL.md")).metadata).toEqual({
      package: "@parser-kit/core",
      "package-version": "9.1.0",
    });
    expect(read(root, sqlSkill)).toContain('A new method (since 9.0.1).\n`"kind"` (since 9.0.1; `a` or `b`)\n');
    expect(read(root, sqlSkill)).not.toMatch(UNRELEASED_MARKER);
    expect((readFrontmatter(read(root, sqlSkill)).metadata as Record<string, string>)["package-version"]).toBe("9.0.1");
    expect(read(root, dbmlSkill)).toBe(dbmlBefore);
    // Run again: already in step.
    expect(syncSkillVersions(root)).toEqual([]);
  });

  it("fails loudly on a skill whose package isn't in the workspace", () => {
    const { core: _core, ...rest } = current;
    const root = fixture(rest as Record<string, string>);
    expect(() => syncSkillVersions(root)).toThrow(/metadata.package must name a workspace package/);
  });
});
