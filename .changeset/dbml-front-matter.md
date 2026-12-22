---
"@parser-kit/dbml": minor
---

Parse front matter: `key: value` lines between two `---` lines at the very start of a file. They land in a new optional `frontMatter` field on the document (`{ type: "frontMatter", entries, span }`), read the way `@dbml/core` reads them. An architecture file (`diagram_type: arch` or `architecture`) still fails, now at its first element with `Expected a schema element but found an architecture file (diagram_type: …)`, and `diagnose` reports that once. `resolve()`'s model gains `frontMatter`: each key's last value, or `null`, as `@dbml/core` keeps it.

`DbmlTokenType` gains `"frontMatter"`: `dbmlLexer` emits the block at the start of a file as one token, where it used to emit `-` punctuation. An exhaustive `switch` over token types needs a new case.
