// Procedures, functions and triggers as SQL Server text: the header through
// the layout (T6b), then AS on a line of its own, then the body (T9): a
// procedure's or trigger's statements, each on a line of its own with its `;`
// (a MERGE's own, never doubled), at column 0, as a batch's are; a function's
// BEGIN…END or `RETURN query`. A view, module or schema in a body is
// NotPrintableError (156 on the servers). And ENABLE / DISABLE TRIGGER.

import { type Doc, group, hardline, indent, line, softline } from "@parser-kit/core/print";
import { commaList } from "../../shared/print/docs";
import { NotPrintableError } from "../../shared/print/errors";
import type { Stmt } from "../grammar";
import type { EnableTrigger, FunctionStmt, ModuleOption, ModuleStmt, Parameter, TriggerTarget } from "../modules";
import type { ArgValue } from "../procedural";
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

/** The kinds no body holds (156 on the servers): views, modules and schemas. */
const NOT_IN_BODY: ReadonlySet<string> = new Set([
  "createView",
  "alterView",
  "createProcedure",
  "alterProcedure",
  "createFunction",
  "alterFunction",
  "createTrigger",
  "alterTrigger",
  "createSchema",
]);

/**
 * `AS`, then a procedure's or trigger's statements, each on its own line with
 * its `;`. A trigger's body has a statement (`AS` alone is 102), unless only
 * the header is printed (`format`'s header unit).
 */
const asStatements = (body: readonly Stmt[], stmt: (s: Stmt) => Doc, required = false): Doc => {
  if (!Array.isArray(body)) throw new NotPrintableError("a body that isn't a statement list");
  if (required && body.length === 0) throw new NotPrintableError("a trigger with no statement in its body");
  return [
    "AS",
    body.map((x) => {
      if (NOT_IN_BODY.has(x.kind)) throw new NotPrintableError(`${x.kind} in a module's body`);
      // A MERGE's doc ends in its own `;` (print/dml.ts).
      return [hardline, stmt(x), x.kind === "merge" ? "" : ";"];
    }),
  ];
};

/** `AS`, then a function's BEGIN…END or `RETURN query`. */
const asFunctionBody = (body: FunctionStmt["body"], stmt: (s: Stmt) => Doc): Doc => {
  switch (body.kind) {
    case "block":
      if (body.statements.some((x) => NOT_IN_BODY.has(x.kind))) {
        throw new NotPrintableError("a view, module or schema in a function's body");
      }
      return ["AS", hardline, stmt(body)];
    case "returnQuery":
      if (body.parenthesized) {
        return ["AS", hardline, group(["RETURN (", indent([softline, stmt(body.query)]), softline, ")"])];
      }
      return ["AS", hardline, group(["RETURN", indent([line, stmt(body.query)])])];
    default:
      throw new NotPrintableError((body as { kind: string }).kind);
  }
};

const head = (s: ModuleStmt, word: string): string =>
  `${s.kind.startsWith("alter") ? "ALTER" : s.orAlter ? "CREATE OR ALTER" : "CREATE"} ${word} ${dotted(s.name)}`;

/** Header clauses, each on its own line when the header doesn't fit. */
const header = (first: Doc, ...rest: (Doc | undefined | false)[]): Doc =>
  group([first, indent(rest.filter((r): r is Doc => r !== undefined && r !== false).map((r) => [line, r]))]);

/** A module; `headerOnly` prints a procedure's or trigger's header and `AS` alone (`format`, which places the body itself). */
export const printModule = (s: ModuleStmt, stmt: (s: Stmt) => Doc, headerOnly = false): Doc => {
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
        asStatements(headerOnly ? [] : s.body, stmt),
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
      return [
        header([head(s, "FUNCTION"), params], returns, withOptions(s.options)),
        hardline,
        asFunctionBody(s.body, stmt),
      ];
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
        asStatements(headerOnly ? [] : s.body, stmt, !headerOnly),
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
