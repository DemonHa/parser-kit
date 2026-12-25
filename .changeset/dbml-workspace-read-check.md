---
"@parser-kit/dbml": patch
---

A workspace host's `read` that returns something other than a string or `undefined` now throws a clear `TypeError` instead of failing inside the lexer (`input.charAt is not a function`). A sync `read` that returns a promise names `dbml.parseWorkspaceAsync` and `dbml.diagnoseWorkspaceAsync`, which take one. The README also says how a relative entry reads a `use` path such as `///.x`.
