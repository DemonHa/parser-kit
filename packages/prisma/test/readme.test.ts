import { readFileSync } from "node:fs";
import * as core from "@parser-kit/core";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import * as entry from "../src/index";
import * as printEntry from "../src/print/index";
import * as resolveEntry from "../src/resolve/index";

// Keeps README.md honest: every ```ts block is run against the source. Each `// value` comment line
// after an expression statement is that expression's value (a JavaScript literal, compared deeply), and
// the comment lines after a block that logs (a loop ending in `}`) are what it printed, one per line.
// Editing an example without the parser, or the reverse, fails here.

const README = readFileSync(new URL("../README.md", import.meta.url), "utf8");
const blocks = [...README.matchAll(/```ts\n([\s\S]*?)```/g)].map((match) => match[1]!);

const MODULES: Record<string, object> = {
  "@parser-kit/core": core,
  "@parser-kit/prisma": entry,
  "@parser-kit/prisma/resolve": resolveEntry,
  "@parser-kit/prisma/print": printEntry,
};

interface Check {
  line: number;
  expression: string;
  expected: string;
}

/** The block as a function body: imports become bindings, and each checked value is recorded. */
function instrument(code: string): { body: string; checks: Check[]; printed: string[] } {
  const checks: Check[] = [];
  const printed: string[] = [];
  const lines = code.replace(/\n$/, "").split("\n");
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const imported = /^import \{ (.+) \} from "([^"]+)";$/.exec(line);
    if (imported) {
      const names = imported[1]!
        .split(",")
        .map((name) => name.trim())
        .filter((name) => !name.startsWith("type "));
      out.push(`const { ${names.join(", ")} } = __modules[${JSON.stringify(imported[2])}];`);
      continue;
    }
    const comment = /^\/\/ (.*)$/.exec(line);
    if (comment) {
      const previous = lines[i - 1] ?? "";
      if (/;$/.test(previous) && !/^\s*(const|let|for|if)\b/.test(previous) && !previous.startsWith("//")) {
        const expression = previous.replace(/;$/, "");
        out.pop();
        checks.push({ line: i, expression, expected: comment[1]! });
        out.push(`__check(${checks.length - 1}, () => (${expression}));`);
      } else {
        printed.push(comment[1]!);
      }
      continue;
    }
    out.push(line);
  }
  return { body: out.join("\n"), checks, printed };
}

describe("README examples", () => {
  it("has ts blocks", () => {
    expect(blocks.length).toBeGreaterThanOrEqual(4);
  });

  it.each(blocks.map((code, index) => [index + 1, code] as const))("block %i runs as documented", (_n, code) => {
    const { body, checks, printed } = instrument(code);
    const js = ts.transpileModule(body, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
    const values = new Map<number, unknown>();
    const logged: string[] = [];
    const console = { log: (...args: unknown[]) => logged.push(args.join(" ")) };
    new Function("__modules", "__check", "console", js)(
      MODULES,
      (index: number, get: () => unknown) => values.set(index, get()),
      console,
    );
    for (const [index, check] of checks.entries()) {
      expect(values.has(index), `${check.expression} ran`).toBe(true);
      expect(values.get(index), check.expression).toEqual(new Function(`return (${check.expected});`)());
    }
    expect(logged).toEqual(printed);
    expect(checks.length + printed.length, "the block asserts something").toBeGreaterThan(0);
  });

  it("names the package's differences from the engine and from format", () => {
    for (const id of ["D-1", "D-2", "R-1", "F-1", "F-2", "F-3"]) expect(README).toContain(`**${id}.`);
  });
});
