// SET and USE (T6), IF, BEGIN…END, DECLARE, EXEC and PRINT (T6b; T9 adds the
// rest of the procedural statements) as SQL Server text. Option names as
// written, keywords upper case. Inside IF and BEGIN…END every statement ends
// with `;` (accepted before ELSE and END), but an IF's last branch, which the
// list it stands in ends.

import { type Doc, group, hardline, indent, line } from "@parser-kit/core/print";
import { commaList } from "../../shared/print/docs";
import { NotPrintableError } from "../../shared/print/errors";
import type { Stmt } from "../grammar";
import type { ExecArgument, ProceduralStmt } from "../procedural";
import { dataType, dotted, namePart, print, str } from "./expr";
import { argValue } from "./modules";
import { items } from "./tables";

/** The kinds that can't stand inside IF or BEGIN…END (156 on the servers): views and modules. */
const NOT_NESTED: ReadonlySet<string> = new Set([
  "createView",
  "alterView",
  "createProcedure",
  "alterProcedure",
  "createFunction",
  "alterFunction",
  "createTrigger",
  "alterTrigger",
]);

const nested = (s: Stmt, stmt: (s: Stmt) => Doc): Doc => {
  if (NOT_NESTED.has(s.kind)) throw new NotPrintableError(`${s.kind} inside IF or BEGIN…END`);
  return stmt(s);
};

/** Whether a statement is an IF whose ELSE chain ends in an IF with no ELSE: an ELSE after it would bind there. */
const openIf = (s: Stmt): boolean => {
  let at: Stmt | undefined = s;
  while (at?.kind === "if") {
    if (at.else === undefined) return true;
    at = at.else;
  }
  return false;
};

const argument = (a: ExecArgument): Doc => [
  a.name !== undefined ? `${a.name} = ` : "",
  argValue(a.value),
  a.output ? " OUTPUT" : "",
];

/** SET, USE and the T6b procedural statements; `stmt` prints the statements IF and BEGIN…END hold. */
export const printProceduralStatement = (s: ProceduralStmt, stmt: (s: Stmt) => Doc): Doc => {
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
    case "if": {
      // ELSE binds the nearest IF: a then-branch whose ELSE IF chain ends in an IF without ELSE
      // (`IF b X`, `IF b X ELSE IF c Y`) would take this ELSE when read back.
      if (s.else !== undefined && openIf(s.then)) throw new NotPrintableError("an IF without ELSE before ELSE");
      const head = group(["IF", indent([line, print(s.condition)])]);
      const then = indent([line, nested(s.then, stmt)]);
      if (s.else === undefined) return group([head, then]);
      return group([head, then, ";", line, "ELSE", indent([line, nested(s.else, stmt)])]);
    }
    case "block":
      if (s.statements.length === 0) throw new NotPrintableError("an empty BEGIN…END");
      return ["BEGIN", indent(s.statements.map((x) => [hardline, nested(x, stmt), ";"])), hardline, "END"];
    case "declare":
      return group([
        "DECLARE",
        indent([
          line,
          commaList(
            s.variables.map((v) =>
              v.value === undefined
                ? [v.name, " ", dataType(v.type)]
                : group([v.name, " ", dataType(v.type), " =", indent([line, print(v.value)])]),
            ),
          ),
        ]),
      ]);
    case "declareTable":
      return ["DECLARE ", s.name, " TABLE ", items(s.items)];
    case "exec": {
      const target = Array.isArray(s.procedure) ? dotted(s.procedure) : s.procedure.variable;
      const callee = [
        s.result !== undefined ? `${s.result} = ` : "",
        target,
        s.number !== undefined ? `;${s.number}` : "",
      ];
      if (s.arguments.length === 0) return ["EXEC ", ...callee];
      return group(["EXEC ", ...callee, indent([line, commaList(s.arguments.map(argument))])]);
    }
    case "execString":
      return group([
        "EXEC (",
        s.parts.map((p, i) => [i === 0 ? "" : " + ", p.kind === "string" ? str(p.value, p.national) : print(p)]),
        ")",
      ]);
    case "print":
      return group(["PRINT", indent([line, print(s.value)])]);
    default:
      throw new NotPrintableError((s as { kind: string }).kind);
  }
};
