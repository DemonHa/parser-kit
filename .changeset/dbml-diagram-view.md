---
"@parser-kit/dbml": minor
---

Parse `DiagramView name { Tables { … }  Notes { … }  TableGroups { … }  Schemas { … } }`, as `@dbml/core` 13 reads it. Each block lists one name per line, or `*` for everything in its category; a `*` line in the view's own body shows everything; a view or block may be empty. A new `DiagramView` element (`type: "diagramView"`) holds `blocks`: `{ type: "block", category, entries }`, or `{ type: "all" }` for a `*` line. The exported `Element` union gains a member, so an exhaustive `switch` over it needs a new case. The top-level error message's list of elements now ends in `"records" or "DiagramView"`.
