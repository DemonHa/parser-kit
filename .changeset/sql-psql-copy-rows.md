---
"@parser-kit/sql": minor
---

Read the rows after a psql `\copy … from stdin` meta-command in scripts. psql reads them from the script itself, as it does after `COPY … FROM stdin;`, and also after `\copy … from stdout`.

- `parseScript` / `diagnoseScript` put the rows on the `psqlMeta` item's new `data?: string`, verbatim, up to the `\.` line, as `Copy.data`. A line takes rows as psql's `\copy` reads it: an optional `binary`, a table with at most one `.` part, an optional column list, then `from stdin` or `from stdout`, unquoted and in any case. `\copy (query) …` takes none.
- `stringifyScript` and `format` print the rows after the line, ended by `\.`. A hand-built `\copy … from stdin` item with no `data` now prints an empty `\.` block, as a `COPY … FROM STDIN` does, and `data` on any other meta-command throws a `TypeError`.
- A script whose `\copy … from stdin` line isn't followed by rows ended by a `\.` line is now an error (`COPY data is not terminated by a "\." line`), since psql reads the rest of the script as its rows. Those lines used to parse as SQL.
