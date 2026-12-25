---
"@parser-kit/dbml": patch
---

The README's known differences now note that a trailing empty field in a ref column draws its ref warning at the field, where `@dbml/core` puts it at the records block's `{`.
