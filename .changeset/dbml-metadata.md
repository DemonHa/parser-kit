---
"@parser-kit/dbml": minor
---

Parse `Metadata <Table|Column|TableGroup|Note|Ref|Dep> name { key: value … }` blocks, as `@dbml/core` 13 reads them. A new `Metadata` element (`type: "metadata"`) holds its `target` kind, its `name` as written (one to three parts), and `items` of `{ type: "property", key, value }`; values are those a custom property takes, except that each kind's known keys (`note`, `headercolor`, `color`) take one type, as in `@dbml/core`, and are stored lowercased. Whether the target exists, and a key given twice, are left to `resolve()`, which doesn't apply Metadata yet. The exported `Element` union gains a member, so an exhaustive `switch` over it needs a new case. The top-level error message's list of elements now ends in `"DiagramView" or "Metadata"`.
