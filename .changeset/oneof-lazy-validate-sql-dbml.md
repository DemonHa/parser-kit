---
"@parser-kit/sql": patch
"@parser-kit/dbml": patch
---

Load under esbuild bundles, notably Vite's dev server: `import "@parser-kit/sql/postgres"` (and the root and `/postgres/parser` entries) no longer fails with `Cannot read properties of undefined (reading 'first')`, so an `optimizeDeps.exclude` workaround is no longer needed. The fix is in `@parser-kit/core`; every SQL entry and `@parser-kit/dbml` are now checked to load and parse through an esbuild ESM bundle before each release.
