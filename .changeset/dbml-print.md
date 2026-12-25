---
"@parser-kit/dbml": minor
---

Print a DBML syntax tree back to DBML text with `stringify` from the new `@parser-kit/dbml/print` entry. Every construct prints, the `Dep`, `DiagramView`, `Metadata` and `use` / `reuse` elements, front matter and the `dep:` setting included. The output parses back to the same tree (spans aside), and the tree's own flags decide every spelling but keywords' case: a name's quotes, a string's form, a number's raw text, a Ref's, Dep's or Note's form. A Dep's bare-word values (`owner: data team`) are written as is, Metadata's known keys in lowercase, and a front-matter value with whitespace or a quote at either end in `"…"`, so every one reads back the same. The options, `indent` (default 2 spaces) and `width` (default: never break), change only layout. A hand-built tree no DBML text could produce throws `NotPrintableError`; a name that can't be written bare is quoted. Comments aren't kept. The README has a new "Printing DBML" section.
