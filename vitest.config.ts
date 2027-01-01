import { resolve } from "node:path";
import { defineConfig } from "vitest/config";

// One vitest run covers the whole workspace: core's unit tests, the published
// PostgreSQL grammar (`@parser-kit/sql`), the published DBML grammar
// (`@parser-kit/dbml`), the published Prisma schema grammar
// (`@parser-kit/prisma`) and the js-lite example. The PostgreSQL and js-lite
// grammars double as the kit's genericity/integration guard.
// `@parser-kit/core` resolves to source so tests and benches need no build.
export default defineConfig({
  resolve: {
    // The subpath comes first: aliases match by prefix, first entry wins.
    alias: [
      {
        find: "@parser-kit/core/print/testing",
        replacement: resolve(import.meta.dirname, "packages/core/src/print/testing.ts"),
      },
      { find: "@parser-kit/core/print", replacement: resolve(import.meta.dirname, "packages/core/src/print/index.ts") },
      { find: "@parser-kit/core", replacement: resolve(import.meta.dirname, "packages/core/src/index.ts") },
      // sql and dbml by name, for the agent-skill examples (test/skills), which
      // import them the way a consumer does. Their own tests import relative
      // paths. Subpaths first, as above.
      {
        find: "@parser-kit/sql/postgres/parser",
        replacement: resolve(import.meta.dirname, "packages/sql/src/postgres/parser.ts"),
      },
      {
        find: "@parser-kit/sql/postgres",
        replacement: resolve(import.meta.dirname, "packages/sql/src/postgres/index.ts"),
      },
      {
        find: "@parser-kit/sql/mysql/parser",
        replacement: resolve(import.meta.dirname, "packages/sql/src/mysql/parser.ts"),
      },
      {
        find: "@parser-kit/sql/mysql",
        replacement: resolve(import.meta.dirname, "packages/sql/src/mysql/index.ts"),
      },
      {
        find: "@parser-kit/sql/sqlite/parser",
        replacement: resolve(import.meta.dirname, "packages/sql/src/sqlite/parser.ts"),
      },
      {
        find: "@parser-kit/sql/sqlite",
        replacement: resolve(import.meta.dirname, "packages/sql/src/sqlite/index.ts"),
      },
      {
        find: "@parser-kit/sql/sqlserver/parser",
        replacement: resolve(import.meta.dirname, "packages/sql/src/sqlserver/parser.ts"),
      },
      {
        find: "@parser-kit/sql/sqlserver",
        replacement: resolve(import.meta.dirname, "packages/sql/src/sqlserver/index.ts"),
      },
      { find: "@parser-kit/sql", replacement: resolve(import.meta.dirname, "packages/sql/src/index.ts") },
      {
        find: "@parser-kit/dbml/print",
        replacement: resolve(import.meta.dirname, "packages/dbml/src/print/index.ts"),
      },
      {
        find: "@parser-kit/dbml/resolve",
        replacement: resolve(import.meta.dirname, "packages/dbml/src/resolve/index.ts"),
      },
      { find: "@parser-kit/dbml", replacement: resolve(import.meta.dirname, "packages/dbml/src/index.ts") },
      // prisma by name, subpaths first.
      {
        find: "@parser-kit/prisma/print",
        replacement: resolve(import.meta.dirname, "packages/prisma/src/print/index.ts"),
      },
      {
        find: "@parser-kit/prisma/resolve",
        replacement: resolve(import.meta.dirname, "packages/prisma/src/resolve/index.ts"),
      },
      { find: "@parser-kit/prisma", replacement: resolve(import.meta.dirname, "packages/prisma/src/index.ts") },
    ],
  },
  test: {
    // An event-loop turn after each test, so vitest's worker RPC doesn't time out (see the file).
    setupFiles: ["test/yield.ts"],
    include: [
      "packages/core/src/**/*.test.ts",
      "packages/sql/test/**/*.test.ts",
      "packages/dbml/test/**/*.test.ts",
      "packages/prisma/test/**/*.test.ts",
      "examples/**/*.test.ts",
      // The Claude Code plan review hook (see AGENTS.md).
      ".claude/hooks/*.test.mjs",
      // The agent skills in plugins/parser-kit (examples, frontmatter, links, coverage), the READMEs' links, and llms.txt and context7.json.
      "test/skills/*.test.ts",
      // The Release workflow's tag and GitHub Release step (scripts/release-tags.mjs).
      "test/release/*.test.ts",
      // Every published entry loaded through an esbuild ESM bundle (Vite dev pre-bundling).
      "test/bundlers/*.test.ts",
    ],
  },
});
