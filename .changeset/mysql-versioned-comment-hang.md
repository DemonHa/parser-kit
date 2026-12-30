---
"@parser-kit/sql": patch
---

Stop MySQL's `diagnose` and `diagnoseScript` from hanging on input that ends inside a versioned comment, such as `SELECT 1 /*!50100 x` or a mysqldump cut off in `/*!50100 PARTITION BY …`. Since 0.5.0 they never returned and used memory until the process ran out (`parse` and `parseScript` threw as they should). They now report "Unterminated versioned comment" once, at the comment's start as `parse` does, and keep the statements before it. `mysql.scriptLexer` likewise threw its first error on every read after it, so a grammar with error recovery built on it never finished; it now throws the error once and then ends.
