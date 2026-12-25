---
"@parser-kit/dbml": minor
---

`resolve()` returns `warnings` beside `errors`: records values that don't fit their column, at the field. They cover a value of the wrong type, more digits than a real type's precision or scale, a string longer than its type's length, a value outside an enum, and `null` in a `not null` column with no default. `@dbml/core`'s compiler reports the same as infos. `warnings` is always present (`ParseError[]` for a document, `FileError[]` for a workspace), so code that spreads or compares the whole result sees a new key; no existing field changes.
