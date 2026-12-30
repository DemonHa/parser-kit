---
"@parser-kit/sql": patch
---

SQL Server: `diagnoseScript` reads on after a sqlcmd command line (`:setvar`, `:r`, `:on error`, `:connect`, `:out`, `!!`, `ed`, …) instead of losing the rest of the script. The line keeps its error and is skipped, as sqlcmd goes on after running it, so a `sqlpackage /Action:Script` file reads whole; `reset` also drops the pending batch, as sqlcmd does, and `exit`, `quit`, `:exit` and `:quit` still end the script, dropping the batch they stand in. `parseScript` still refuses these lines.
