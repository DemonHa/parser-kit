---
"@parser-kit/dbml": patch
---

Fix settings named after `Object.prototype` members. A settings list read `constructor` and `__proto__` through the prototype of its own lookup tables, so `[constructor]` produced a setting with no `kind`, `[__proto__]` threw a plain `TypeError` from `dbml.parse` and `dbml.diagnose` instead of a `ParseError`, and `[constructor: 1]` was rejected. These words now read like any other unknown word in every settings context: an unknown flag is a `ParseError`, and a `key: value` is a custom property where the context takes them. This is a robustness fix for untrusted input (see `SECURITY.md`): `parse` throws only `ParseError`s, `diagnose` never throws, and neither builds malformed nodes on these inputs.
