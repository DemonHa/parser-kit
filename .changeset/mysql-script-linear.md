---
"@parser-kit/sql": patch
---

Make MySQL's `parseScript` and `diagnoseScript` (and the MySQL `scriptLexer`) linear in the input's size. The script splitter searched for a NUL from every line to the end of the input, copied a statement's offsets again on each of its lines, rescanned the whole statement for "only comments so far" on each line, and searched past a backslash command's line for a delimiter, so a 1 MB mysqldump took several seconds and a 5 MB one about two minutes. SQLite's `parseScript` and `diagnoseScript` searched the script's line breaks from the first for every statement, which was quadratic too. Output is unchanged.
