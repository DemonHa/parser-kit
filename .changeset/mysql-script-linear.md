---
"@parser-kit/sql": patch
---

Make MySQL's and SQLite's `parseScript` and `diagnoseScript` (and the MySQL `scriptLexer` and SQLite's `diagnose`) linear in the input's size. The MySQL script splitter searched for a NUL from every line to the end of the input, copied a statement's offsets again on each of its lines, rescanned the whole statement (or an open `/*!` comment, as in mysqldump's triggers) on each line to see whether it held only comments, and searched past a backslash command's line for a delimiter, so a 1 MB mysqldump took several seconds and a 5 MB one about two minutes. SQLite's script reader searched the script's line breaks from the first for every statement, and its recovery (`diagnoseScript` and `diagnose`) rebuilt a set of every statement end for every statement that failed. Output is unchanged.
