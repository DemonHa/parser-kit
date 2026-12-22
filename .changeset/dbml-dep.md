---
"@parser-kit/dbml": minor
---

Parse data lineage, `Dep`, as `@dbml/core` 13 reads it:

- the short form `Dep name: raw_orders -> stg_orders [settings]`;
- the long form `Dep name [settings] { a -> b  note: '…'  key: value }`;
- inline `[dep: <- source]` / `[dep: -> target]` settings on tables and columns.

A new `Dep` element (`type: "dep"`) holds `DepEdge` items with endpoints kept as written (`{ path: Ident[] }`), plus notes and `key: value` properties. The exported `Element` union gains `Dep` and the `Setting` union gains `{ kind: "dep", arrow, target }`, so an exhaustive `switch` over either needs a new case.

`dbmlLexer` now emits `->` and `<-` as single punctuation tokens. They used to be two tokens each (`-` and `>`, `<` and `-`). A `[dep: …]` setting that used to be a custom property is now read as lineage, as in `@dbml/core`, except in a table partial, where it stays a custom property. The top-level error message's list of elements now ends in `"records" or "Dep"`.
