// Every published entry must load and parse when a bundler rewrites top-level
// `const` to `var`. esbuild does when it bundles ESM (Vite's dev server
// pre-bundles dependencies with it), which turns a forward reference that is a
// TDZ ReferenceError natively into a plain `undefined`. Each entry here is
// bundled from source with @parser-kit/core resolved to source too, written to
// a temporary .mjs file and imported. scripts/verify-packages.sh checks the
// same thing against the packed tarballs.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build, type Plugin } from "esbuild";
import { afterAll, describe, expect, it } from "vitest";

const ROOT = resolve(import.meta.dirname, "../..");
const SOURCES: Record<string, string> = {
  "@parser-kit/core": "packages/core/src/index.ts",
  "@parser-kit/core/print": "packages/core/src/print/index.ts",
  "@parser-kit/sql": "packages/sql/src/index.ts",
  "@parser-kit/dbml": "packages/dbml/src/index.ts",
  "@parser-kit/prisma": "packages/prisma/src/index.ts",
  "@parser-kit/prisma/resolve": "packages/prisma/src/resolve/index.ts",
  "@parser-kit/prisma/print": "packages/prisma/src/print/index.ts",
};
for (const dialect of ["postgres", "mysql", "sqlite", "sqlserver"]) {
  SOURCES[`@parser-kit/sql/${dialect}`] = `packages/sql/src/${dialect}/index.ts`;
  SOURCES[`@parser-kit/sql/${dialect}/parser`] = `packages/sql/src/${dialect}/parser.ts`;
}

const toSource: Plugin = {
  name: "parser-kit-sources",
  setup(b) {
    b.onResolve({ filter: /^@parser-kit\// }, (args) => {
      const path = SOURCES[args.path];
      if (path === undefined) throw new Error(`no source mapped for ${args.path}`);
      return { path: join(ROOT, path) };
    });
  },
};

const outDir = mkdtempSync(join(tmpdir(), "parser-kit-esbuild-"));
afterAll(() => rmSync(outDir, { recursive: true, force: true }));

let counter = 0;
const bundleAndImport = async (contents: string): Promise<Record<string, unknown>> => {
  const result = await build({
    stdin: { contents, resolveDir: ROOT, sourcefile: "entry.ts", loader: "ts" },
    bundle: true,
    format: "esm",
    platform: "node",
    write: false,
    logLevel: "silent",
    plugins: [toSource],
  });
  const code = result.outputFiles[0]!.text;
  const file = join(outDir, `bundle-${counter++}.mjs`);
  writeFileSync(file, code);
  return { code, ...(await import(pathToFileURL(file).href)) };
};

describe("esbuild ESM bundles (const rewritten to var)", () => {
  it("load a grammar whose oneOf has a lazy() branch to a rule defined later", async () => {
    const mod = await bundleAndImport(`
      import { bindTokens, defineGrammar, defineLexer, field, lazy, oneOf, readers, seq, skip, type Rule } from "@parser-kit/core";
      type TT = "num" | "punc";
      const t = bindTokens<TT>();
      const lexer = defineLexer({
        punctuation: { type: "punc", tokens: ["(", ")"] },
        readers: [readers.number("num")],
      });
      type Node = { type: "num"; value: string } | { inner: Node };
      const atom: Rule<Node, TT> = oneOf(t.token("num"), lazy(() => group));
      const group: Rule<Node, TT> = seq(skip(t.token("punc", { values: ["("] })), field("inner", atom), skip(t.token("punc", { values: [")"] })));
      export const result = JSON.stringify(defineGrammar({ lexer, root: atom }).parse("((1))"), (k, v) => (k === "span" ? undefined : v));
    `);
    // The precondition this test exists for: esbuild did rewrite the rules to var.
    expect(mod.code).toMatch(/\bvar atom\b/);
    expect(mod.code).toMatch(/\bvar group\b/);
    expect(JSON.parse(mod.result as string)).toEqual({ inner: { inner: { type: "num", value: "1" } } });
  });

  const STATEMENTS: [entry: string, name: string, text: string][] = [
    ["@parser-kit/sql", "postgres", "select 1;"],
    ["@parser-kit/sql/postgres", "postgres", "select 1;"],
    ["@parser-kit/sql/postgres/parser", "postgres", "select 1;"],
    ["@parser-kit/sql/mysql", "mysql", "select 1;"],
    ["@parser-kit/sql/mysql/parser", "mysql", "select 1;"],
    ["@parser-kit/sql/sqlite", "sqlite", "select 1;"],
    ["@parser-kit/sql/sqlite/parser", "sqlite", "select 1;"],
    ["@parser-kit/sql/sqlserver", "sqlserver", "select 1;"],
    ["@parser-kit/sql/sqlserver/parser", "sqlserver", "select 1;"],
    ["@parser-kit/dbml", "dbml", "Table users {\n  id int [pk]\n}\n"],
    ["@parser-kit/prisma", "prismaSchema", "model User {\n  id Int @id\n}\n"],
  ];
  it.each(STATEMENTS)("load %s and parse one statement", async (entry, name, text) => {
    const mod = await bundleAndImport(`
      import { ${name} } from ${JSON.stringify(entry)};
      export const parsed = ${name}.parse(${JSON.stringify(text)});
    `);
    expect(mod.parsed).toBeTruthy();
  });

  // The other Prisma entries aren't parsers: each is bundled with the parser and used on its tree.
  it("load @parser-kit/prisma/resolve and /print and use them on a parsed schema", async () => {
    const mod = await bundleAndImport(`
      import { prismaSchema } from "@parser-kit/prisma";
      import { resolve } from "@parser-kit/prisma/resolve";
      import { stringify } from "@parser-kit/prisma/print";
      const doc = prismaSchema.parse("model User {\\n  id Int @id\\n}\\n");
      export const models = resolve(doc).model.models.map((model) => model.name).join();
      export const printed = stringify(doc);
    `);
    expect(mod.models).toBe("User");
    expect(mod.printed).toBe("model User {\n  id Int @id\n}\n");
  });
});
