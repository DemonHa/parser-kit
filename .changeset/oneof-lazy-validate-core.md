---
"@parser-kit/core": patch
---

Fix a load-time crash under esbuild bundles, notably Vite's dev server: `oneOf()` no longer checks its branches for overlapping first sets when it's defined, only when it parses (on its first parse, and again on each later one until the check passes). The definition-time check relied on a forward `lazy()` reference throwing a `ReferenceError`, but a bundler that rewrites top-level `const` to `var` makes it `undefined` instead, and the check threw `Cannot read properties of undefined (reading 'first')` while the grammar's module loaded. An overlap is still reported, now by the first parse that reaches the `oneOf` rather than by the `oneOf()` call.
