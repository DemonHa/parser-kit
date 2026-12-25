---
"@parser-kit/dbml": minor
---

Print a DBML syntax tree back to DBML text with `stringify` from the new `@parser-kit/dbml/print` entry. The output parses back to the same tree (spans aside), and the tree's own flags decide every spelling: a name's quotes, a string's form, a number's raw text, a Ref's or Note's form. The options, `indent` (default 2 spaces) and `width` (default: never break), change only layout. A hand-built tree no DBML text could produce throws `NotPrintableError`; a name that can't be written bare is quoted. Comments aren't kept. The Dep, DiagramView, Metadata and `use` / `reuse` elements, front matter and the `dep:` setting aren't printed yet: they throw `NotPrintableError` with `reason: "not-yet-printable"`.
