---
"@parser-kit/dbml": minor
---

A Project property key that is an element keyword other than `Note` (`table:`, `ref:`, `dep:`, `Project:`, `indexes:`, …) is now a parse error, as in `@dbml/core`, which reads it as an element that can't appear in a project. These keys parsed as custom properties before.
