// DROP statements (T6; T8 adds the other kinds) as SQL Server text: keywords
// upper case, names bracketed only where they need it, each index item with
// its own options.

import { type Doc, group, indent, line } from "@parser-kit/core/print";
import { NotPrintableError } from "../../shared/print/errors";
import type { DropIndexItem, ObjectStmt } from "../objects";
import { dotted, namePart } from "./expr";
import { withOptions } from "./tables";

const KIND_WORDS: Readonly<Record<string, string>> = {
  table: "TABLE",
  view: "VIEW",
  procedure: "PROCEDURE",
  function: "FUNCTION",
  trigger: "TRIGGER",
};

/** Items after a head, comma-separated, each on a line of its own when the whole doesn't fit. */
const list = (head: string, items: Doc[]): Doc =>
  group([head, indent([line, ...items.flatMap((item, i) => (i === 0 ? [item] : [",", line, item]))])]);

const indexItem = (i: DropIndexItem): Doc => {
  if (i.kind !== "dropIndexItem") throw new NotPrintableError((i as { kind: string }).kind);
  const name = i.dotted ? dotted([...i.table, i.name]) : `${namePart(i.name)} ON ${dotted(i.table)}`;
  const options = withOptions(i.options);
  return options === undefined ? name : [name, " ", options];
};

export const printObjectStatement = (s: ObjectStmt): Doc => {
  switch (s.kind) {
    case "drop": {
      const word = s.proc ? "PROC" : KIND_WORDS[s.object];
      if (word === undefined) throw new NotPrintableError(`drop ${s.object}`);
      const head = `DROP ${word}${s.ifExists ? " IF EXISTS" : ""}`;
      const body = list(
        head,
        s.names.map((n) => dotted(n)),
      );
      return s.on === undefined ? body : [body, s.on === "database" ? " ON DATABASE" : " ON ALL SERVER"];
    }
    case "dropIndex":
      return list(`DROP INDEX${s.ifExists ? " IF EXISTS" : ""}`, s.indexes.map(indexItem));
    default:
      throw new NotPrintableError((s as { kind: string }).kind);
  }
};
