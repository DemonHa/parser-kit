import { createInputStream } from "@parser-kit/core";
import { mysql } from "../../src/mysql/index";
import type { Stmt } from "../../src/mysql/parser";

// Each statement of a mysql client script as its own text, cut from the script
// by the parser's spans (1-based rows, 0-based columns) and widened to balanced
// versioned comments: mysqldump wraps parts of a statement (`/*!50001 CREATE
// … */ /*!50013 DEFINER=… */`, `/*!50100 PARTITION BY … */`), and a span ends
// at the statement's last token, inside a marker. The markers are the script
// lexer's `vopen` and `vclose` tokens, so text inside strings never counts.
// The MySQL bench times node-sql-parser and this package on these.
export const dumpStatements = (text: string): string[] => {
  const rows = text.split("\n");
  const offset = (p: { row: number; col: number }) =>
    rows.slice(0, p.row - 1).reduce((n, line) => n + line.length + 1, 0) + p.col;
  const markers: { at: number; end: number; open: boolean }[] = [];
  const tokens = mysql.scriptLexer.tokenize(createInputStream(text));
  for (let token = tokens.next(); token !== null; token = tokens.next()) {
    if (token.type === "vopen" || token.type === "vclose") {
      markers.push({ at: offset(token.position.start), end: offset(token.position.end), open: token.type === "vopen" });
    }
  }
  return mysql
    .parseScript(text)
    .filter((item): item is Stmt => item.kind !== "clientCommand")
    .map((stmt) => {
      let start = offset(stmt.span.start);
      let end = offset(stmt.span.end);
      // Widen until every marker inside is matched: an unmatched closer pulls the
      // start back to its opener, an unmatched opener the end on to its closer.
      for (let changed = true; changed; ) {
        changed = false;
        let depth = 0;
        let firstOpen = -1;
        for (const [i, m] of markers.entries()) {
          if (m.at < start || m.end > end) continue;
          if (m.open) {
            if (depth === 0) firstOpen = i;
            depth++;
          } else if (depth === 0) {
            start = markers
              .slice(0, i)
              .filter((o) => o.open)
              .at(-1)!.at;
            changed = true;
            break;
          } else depth--;
        }
        if (!changed && depth > 0) {
          end = markers.slice(firstOpen).find((c) => !c.open && c.at >= end)!.end;
          changed = true;
        }
      }
      return text.slice(start, end);
    });
};
