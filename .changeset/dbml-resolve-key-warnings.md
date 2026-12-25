---
"@parser-kit/dbml": minor
---

`resolve()`'s `warnings` now also cover records keys and refs, as `@dbml/core`'s compiler reports them as infos: a primary key column left out of the records with no default or increment, a `null` primary key, a primary key or unique value repeated across rows, and a ref whose value is `null` or that the records at its other end don't have (core checks the referenced side too under `>`, `<` and `<>`). In a workspace, each warning is in the file of the field or records block it points at, and a ref warning can come from another file's ref.
