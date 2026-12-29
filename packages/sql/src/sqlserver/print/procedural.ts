// SET and USE (T6; T9 adds the rest of the procedural statements) as SQL
// Server text. Option names as written, keywords upper case.

import { type Doc, group, indent, line } from "@parser-kit/core/print";
import { NotPrintableError } from "../../shared/print/errors";
import type { ProceduralStmt } from "../procedural";
import { dotted, namePart, print } from "./expr";

export const printProceduralStatement = (s: ProceduralStmt): Doc => {
  switch (s.kind) {
    case "setOnOff": {
      // One line: an option name is a bare word as written, which no line break may leave alone.
      const head = s.group === undefined ? "SET" : `SET ${s.group.toUpperCase()}`;
      return `${head} ${s.options.join(", ")}${s.on ? " ON" : " OFF"}`;
    }
    case "setValue":
      return ["SET ", s.option, " ", print(s.value)];
    case "setIdentityInsert":
      return ["SET IDENTITY_INSERT ", dotted(s.table), s.on ? " ON" : " OFF"];
    case "setIsolation":
      return `SET ${s.tran ? "TRAN" : "TRANSACTION"} ISOLATION LEVEL ${s.level.toUpperCase()}`;
    case "setVariable":
      return group(["SET ", s.name, " ", s.op, indent([line, print(s.value)])]);
    case "use":
      return `USE ${namePart(s.database)}`;
    default:
      throw new NotPrintableError((s as { kind: string }).kind);
  }
};
