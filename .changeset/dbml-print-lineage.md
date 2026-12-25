---
"@parser-kit/dbml": minor
---

`stringify` (`@parser-kit/dbml/print`) now prints every DBML construct: the `Dep`, `DiagramView`, `Metadata` and `use` / `reuse` elements, front matter and the `dep:` setting no longer throw `NotPrintableError`. A Dep's bare-word values (`owner: data team`) are written as is, Metadata's known keys in lowercase, and a front-matter value with spaces or a quote at either end in `"…"`, so every one reads back the same. The README has a new "Printing DBML" section.
