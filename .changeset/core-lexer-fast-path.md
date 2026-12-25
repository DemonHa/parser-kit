---
"@parser-kit/core": patch
---

The lexer is faster: a stream from `createInputStream` is scanned directly, string and RegExp character classes answer ASCII characters from a lookup table, single-character punctuation that no longer token starts with skips the trie, and readers whose start is a string or RegExp are skipped for characters they can't start with. Tokens, positions and errors are unchanged. A custom `InputStream` may now see a different sequence of `peek`/`next`/`snapshot`/`reload` calls, and the snapshot slot may hold another position after a token; neither was part of the contract, and a reader must still take its own snapshot before it reloads.
