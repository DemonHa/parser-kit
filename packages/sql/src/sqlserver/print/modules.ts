// Procedures, functions and triggers (T6b) as SQL Server text: the header
// through the layout, then AS on a line of its own, then the body as written
// (T9 prints bodies as statements). And ENABLE / DISABLE TRIGGER.
//
// A body's first line goes on the line after AS, unless sqlcmd would read it
// there as a GO line or one of its own commands (from a clean state: inside a
// comment or string it reads none): then it goes on AS's line.

import { type Doc, group, hardline, indent, line, softline } from "@parser-kit/core/print";
import { commaList } from "../../shared/print/docs";
import { NotPrintableError } from "../../shared/print/errors";
import type { EnableTrigger, ModuleOption, ModuleStmt, OpaqueBody, Parameter, TriggerTarget } from "../modules";
import type { ArgValue } from "../procedural";
import { sqlcmdLineIn } from "../script";
import { dataType, dotted, print, str } from "./expr";
import { items } from "./tables";

/** A parameter default's or EXEC argument's value. */
export const argValue = (v: ArgValue): Doc => (v.kind === "default" ? "DEFAULT" : print(v));

const parameter = (p: Parameter): Doc => {
  const type = p.type.kind === "cursor" ? "CURSOR" : dataType(p.type);
  const words: Doc[] = [p.name, " ", type];
  if (p.varying) words.push(" VARYING");
  if (p.nullable !== undefined) words.push(p.nullable ? " NULL" : " NOT NULL");
  if (p.default !== undefined) words.push(" = ", argValue(p.default));
  if (p.output) words.push(" OUTPUT");
  if (p.readonly) words.push(" READONLY");
  return words;
};

const option = (o: ModuleOption): string => {
  switch (o.kind) {
    case "moduleOption":
      return o.name.toUpperCase();
    case "inline":
      return `INLINE = ${o.on ? "ON" : "OFF"}`;
    case "executeAs":
      return `EXECUTE AS ${typeof o.as === "string" ? o.as.toUpperCase() : str(o.as.string, o.as.national)}`;
    default:
      throw new NotPrintableError((o as { kind: string }).kind);
  }
};

const withOptions = (list: readonly ModuleOption[]): Doc | undefined =>
  list.length === 0 ? undefined : group(["WITH", indent([line, commaList(list.map(option))])]);

const target = (t: TriggerTarget): string => {
  if (t === "database") return "DATABASE";
  if (t === "allServer") return "ALL SERVER";
  if (t.kind !== "object") throw new NotPrintableError((t as { kind: string }).kind);
  return dotted(t.name);
};

/** `AS`, then the body (on the next line unless sqlcmd would read its first line as a command there). */
const asBody = (b: OpaqueBody): Doc => {
  if (b.kind !== "opaqueBody") throw new NotPrintableError((b as { kind: string }).kind);
  if (b.text === "") return "AS";
  return sqlcmdLineIn(b.text) === 1 ? `AS ${b.text}` : ["AS", hardline, b.text];
};

const head = (s: ModuleStmt, word: string): string =>
  `${s.kind.startsWith("alter") ? "ALTER" : s.orAlter ? "CREATE OR ALTER" : "CREATE"} ${word} ${dotted(s.name)}`;

/** Header clauses, each on its own line when the header doesn't fit. */
const header = (first: Doc, ...rest: (Doc | undefined | false)[]): Doc =>
  group([first, indent(rest.filter((r): r is Doc => r !== undefined && r !== false).map((r) => [line, r]))]);

export const printModule = (s: ModuleStmt): Doc => {
  switch (s.kind) {
    case "createProcedure":
    case "alterProcedure":
      return [
        header(
          [head(s, "PROCEDURE"), s.number !== undefined ? `;${s.number}` : ""],
          s.parameters.length > 0 && commaList(s.parameters.map(parameter)),
          withOptions(s.options),
          s.forReplication === true && "FOR REPLICATION",
        ),
        hardline,
        asBody(s.body),
      ];
    case "createFunction":
    case "alterFunction": {
      const returns =
        s.returns.kind === "scalar"
          ? ["RETURNS ", dataType(s.returns.type)]
          : s.returns.kind === "table"
            ? "RETURNS TABLE"
            : ["RETURNS ", s.returns.variable, " TABLE ", items(s.returns.items)];
      const params = group(["(", indent([softline, commaList(s.parameters.map(parameter))]), softline, ")"]);
      return [header([head(s, "FUNCTION"), params], returns, withOptions(s.options)), hardline, asBody(s.body)];
    }
    case "createTrigger":
    case "alterTrigger":
      return [
        header(
          [head(s, "TRIGGER"), " ON ", target(s.target)],
          withOptions(s.options),
          [s.timing === "after" ? "AFTER " : "INSTEAD OF ", s.events.map((e) => e.toUpperCase()).join(", ")],
          s.notForReplication === true && "NOT FOR REPLICATION",
        ),
        hardline,
        asBody(s.body),
      ];
    default:
      throw new NotPrintableError((s as { kind: string }).kind);
  }
};

export const printEnableTrigger = (s: EnableTrigger): Doc => {
  if (s.kind !== "enableTrigger") throw new NotPrintableError((s as { kind: string }).kind);
  const names = s.triggers === "all" ? "ALL" : s.triggers.map(dotted).join(", ");
  return group([`${s.enable ? "ENABLE" : "DISABLE"} TRIGGER `, names, indent([line, `ON ${target(s.target)}`])]);
};

/** Whether a module's body holds a line, after its first, that sqlcmd would read as GO or a command. */
export const bodyBreaksScript = (s: ModuleStmt): boolean => {
  const row = sqlcmdLineIn(s.body.text);
  return row !== undefined && row > 1;
};
