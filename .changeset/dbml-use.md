---
"@parser-kit/dbml": minor
---

Parse `use` and `reuse` imports, as `@dbml/core` 13 reads them: `use * from './base'`, `use { table users as u  enum status } from './base'` (one specifier per line; the kinds `table`, `enum`, `tablepartial`, `note`, `schema` and `tablegroup`, in any case), and `reuse` to pass the imports on. A new `Use` element (`type: "use"`) holds `reexport`, `imports` (`null` for `*`) and the `path` as written. `dbml.parse` reads the statements only; loading the files they name comes with the multi-file API. The exported `Element` union gains a member, so an exhaustive `switch` over it needs a new case. The top-level error message's list of elements now ends in `"use" or "reuse"`.
