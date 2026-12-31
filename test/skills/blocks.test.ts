// Runs the code in the agent skills. Every ```ts block in a skill's SKILL.md
// or references/*.md is a complete module: it is type-checked against the
// packages' source and executed, and its `// → value` and
// `// throws: message` comments are asserted. An example that drifts from the
// API fails here.
//
// A block fenced ```ts fragment is an illustration (a shape with `…` in it):
// it must still parse, but isn't type-checked or run. Fragments are capped so
// they stay the exception.

import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { beforeAll, describe, expect, it } from "vitest";
import { type CodeBlock, codeBlocks, ROOT, skills } from "./markdown";
import { notRun } from "./runtime";

const GENERATED = join(ROOT, "test/skills/.generated");
const RUNTIME = join(ROOT, "test/skills/runtime.ts");
const MAX_FRAGMENTS = 4;
/** Fence languages a skill may use besides `ts`; only `ts` blocks are run. */
const OTHER_LANGS = new Set(["sh", "json", "sql", "dbml", "prisma", "markdown", "text"]);

/** The import specifiers consumers can use: every package's `exports`, but `./package.json`. */
const PUBLIC_ENTRIES = new Set(
  ["core", "sql", "dbml", "prisma"].flatMap((dir) => {
    const manifest = JSON.parse(readFileSync(join(ROOT, "packages", dir, "package.json"), "utf8"));
    return Object.keys(manifest.exports)
      .filter((key) => key !== "./package.json")
      .map((key) => (key === "." ? manifest.name : `${manifest.name}/${key.slice(2)}`));
  }),
);

/**
 * Rewrites the assertion comments into calls the runtime checks. Returns the
 * module and the label of each assertion, so the test can tell that every one
 * of them ran.
 */
export function instrument(code: string, where: string, fromDir: string): { code: string; assertions: string[] } {
  const assertions: string[] = [];
  const lines = code.split("\n").map((line, index) => {
    const label = `${where}, block line ${index + 1}`;
    const at = JSON.stringify(label);
    if (/^\s*[)\]}`]/.test(line) && /\/\/ (→|throws:)/.test(line)) {
      throw new Error(
        `${where}: block line ${index + 1}: put the assertion on a line of its own expression (bind a multi-line call to a const first)`,
      );
    }
    const value = /^(\s*)(.+?);\s*\/\/ → (.+)$/.exec(line);
    if (value) {
      assertions.push(label);
      return `${value[1]}__check(${at}, () => (${value[2]}), (${value[3]}));`;
    }
    const throws = /^(\s*)(.+?);\s*\/\/ throws: (.+)$/.exec(line);
    if (throws) {
      assertions.push(label);
      return `${throws[1]}__throws(${at}, () => { ${throws[2]}; }, ${JSON.stringify(throws[3])});`;
    }
    if (/\/\/ (→|throws:)/.test(line))
      throw new Error(`${where}: an assertion comment must end an expression statement`);
    return line;
  });
  const runtime = relative(fromDir, RUNTIME).replace(/\.ts$/, "");
  const from = JSON.stringify(runtime.startsWith(".") ? runtime : `./${runtime}`);
  return { code: `import { __check, __throws } from ${from};\n${lines.join("\n")}\n`, assertions };
}

interface Runnable {
  where: string;
  file: string;
  block: CodeBlock;
  /** Filled in when the module is generated. */
  assertions: string[];
}

const runnable: Runnable[] = [];
const fragments: { where: string; block: CodeBlock }[] = [];
for (const skill of skills()) {
  for (const file of skill.files) {
    for (const block of codeBlocks(file.text)) {
      const where = `${file.rel}:${block.line}`;
      if (block.lang === "ts" && block.flags.includes("fragment")) fragments.push({ where, block });
      else if (block.lang === "ts") {
        const name = `${basename(file.path, ".md")}-L${block.line}.ts`;
        runnable.push({ where, file: join(GENERATED, skill.name, name), block, assertions: [] });
      }
    }
  }
}

describe("skill code blocks", () => {
  it("use only known fence languages", () => {
    const unknown = skills().flatMap((skill) =>
      skill.files.flatMap((file) =>
        codeBlocks(file.text)
          .filter((block) => block.lang !== "ts" && !OTHER_LANGS.has(block.lang))
          .map((block) => `${file.rel}:${block.line} ${JSON.stringify(block.lang)}`),
      ),
    );
    expect(unknown).toEqual([]);
  });

  it("exist, and fragments stay few", () => {
    expect(runnable.length).toBeGreaterThan(0);
    expect(fragments.length).toBeLessThanOrEqual(MAX_FRAGMENTS);
  });

  it.each(fragments.map((fragment) => [fragment.where, fragment.block] as const))("%s parses", (_where, block) => {
    const { diagnostics } = ts.transpileModule(block.code, { reportDiagnostics: true });
    expect(diagnostics?.map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"))).toEqual([]);
  });

  it.each(runnable.map((entry) => [entry.where, entry.block] as const))(
    "%s imports only public entries",
    (_where, block) => {
      const specifiers = [
        ...block.code.matchAll(
          /^\s*(?:import|export)\b[^;]*?\bfrom\s+["']([^"']+)["']|\bimport\s*\(\s*["']([^"']+)["']/gm,
        ),
      ].map((match) => match[1] ?? match[2]!);
      expect(specifiers.filter((specifier) => !PUBLIC_ENTRIES.has(specifier))).toEqual([]);
    },
  );
});

describe("the assertion harness", () => {
  it("reports an assertion comment that never ran", async () => {
    const dir = join(GENERATED, "self-test");
    mkdirSync(dir, { recursive: true });
    const file = join(dir, "never-runs.ts");
    const { code, assertions } = instrument("const f = () => {\n  1 + 1; // → 2\n};\n2 + 2; // → 4", "self-test", dir);
    writeFileSync(file, code);
    await import(pathToFileURL(file).href);
    expect(notRun(assertions)).toEqual(["self-test, block line 2"]);
    expect(assertions).toHaveLength(2);
  });
});

describe("skill code blocks compile and run", () => {
  const diagnostics = new Map<string, string[]>();

  beforeAll(() => {
    rmSync(GENERATED, { recursive: true, force: true });
    for (const entry of runnable) {
      mkdirSync(dirname(entry.file), { recursive: true });
      const { code, assertions } = instrument(entry.block.code, entry.where, dirname(entry.file));
      entry.assertions = assertions;
      writeFileSync(entry.file, code);
    }

    const configPath = join(ROOT, "test/skills/tsconfig.json");
    const config = ts.getParsedCommandLineOfConfigFile(
      configPath,
      {},
      { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => {} },
    );
    if (!config) throw new Error("could not read test/skills/tsconfig.json");
    // The root's strict options, except that an example may bind a value only
    // to show it.
    const options: ts.CompilerOptions = {
      ...config.options,
      noEmit: true,
      noUnusedLocals: false,
      noUnusedParameters: false,
    };
    const program = ts.createProgram(
      runnable.map((entry) => entry.file),
      options,
    );
    for (const entry of runnable) {
      const source = program.getSourceFile(entry.file);
      const found = source ? ts.getPreEmitDiagnostics(program, source) : [];
      diagnostics.set(
        entry.file,
        found.map((diagnostic) => {
          const line =
            diagnostic.file && diagnostic.start !== undefined
              ? diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start).line
              : -1;
          return `block line ${line}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n")}`;
        }),
      );
    }
  }, 180_000);

  it.each(runnable.map((entry) => [entry.where, entry.file] as const))("%s type-checks", (_where, file) => {
    expect(diagnostics.get(file)).toEqual([]);
  });

  it.each(runnable.map((entry) => [entry.where, entry] as const))(
    "%s runs, and every assertion runs and holds",
    async (_where, entry) => {
      await import(pathToFileURL(entry.file).href);
      expect(notRun(entry.assertions)).toEqual([]);
    },
    30_000,
  );
});
