---
"@parser-kit/dbml": patch
---

The README's known differences now note that a trailing empty field in a ref or primary key column draws its warning at the field, one per row, where `@dbml/core` puts it at the records block's `{`, once for all such rows in the block.
