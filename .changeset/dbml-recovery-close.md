---
"@parser-kit/dbml": patch
---

`diagnose` recovers better from a missing `}`: the body now ends at the next line that starts an element (`Expected "}" but found "Table"`), instead of reading the elements after it as its own lines. A `[` or `(` left open now ends at its first line break after a value (`Expected "," or "]" but found a new line`), instead of running to the next brace. `parse` reports these errors at the same places as `diagnose`.
