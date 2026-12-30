// The SQL Server oracle's control-flow run check (T9): the pure parts, tested
// without a server in oracle-control.test.ts. oracle.test.ts runs a row, and
// its printed form, only when `controlProblems` finds none.
//
// Why the check exists: PARSEONLY and module creation can't see a printer that
// changes what a batch does (an ELSE bound to the wrong IF, a statement moved
// out of a TRY or a WHILE, a RETURN that swallows the next statement as its
// value, a label or a GOTO moved), so a row flagged `run: true` is run, and its
// printed form beside it, each on a fresh session in the seeded query database
// (the DML check's, as `sa` on the oracle's own throwaway containers), and the
// two must answer alike.
//
// The gate is an allowlist, on the parsed tree of the row and of its printed
// form, every nested statement included:
// - statements: IF, WHILE, BEGIN…END, BREAK, CONTINUE, GOTO, labels, RETURN,
//   TRY…CATCH, THROW, RAISERROR (a literal severity below 19, no WITH LOG),
//   PRINT, DECLARE (scalars, cursor variables, table variables), SET of a
//   variable (a scalar or a LOCAL cursor), SET NOCOUNT / XACT_ABORT, queries
//   (no INTO but into a `#temp` table), INSERT / UPDATE / DELETE whose target
//   is a table variable or a `#temp` table, CREATE TABLE of a `#temp` table,
//   and LOCAL cursors (DECLARE … CURSOR LOCAL, OPEN, FETCH … INTO, CLOSE,
//   DEALLOCATE of a cursor by name or variable, never GLOBAL; a FETCH
//   without INTO returns its row with cursor metadata, TDS token 0xA4, which
//   tedious 19 can't read: it throws outside the request, as FOR BROWSE does);
// - never: EXEC and EXEC (string) of any kind, transactions (parse-only by
//   the oracle's rule), WAITFOR, EXECUTE AS / REVERT, GLOBAL cursors, and
//   every other kind;
// - every expression and source in every node: tables only the fixture's `t`
//   and `u` (bare or `dbo.`), `#temp` tables, table variables and the row's
//   own CTEs and aliases; no name of more than two parts in a FROM (another
//   database or server) and no column of more than three; no volatile call
//   (the clock, NEWID, RAND …), no ERROR_LINE / ERROR_PROCEDURE (the printer
//   moves lines; a batch has no procedure), no `@@` counter but @@ROWCOUNT,
//   @@ERROR, @@FETCH_STATUS, @@TRANCOUNT and @@NESTLEVEL; no OPENROWSET,
//   OPENQUERY, OPENDATASOURCE, OPENXML, CONTAINSTABLE / FREETEXTTABLE,
//   CONTAINS / FREETEXT, table-valued functions, UPDATE(), or OPENJSON over
//   anything but a literal or a variable.
// A row says `run: true` only when it terminates (no unbounded WHILE); this
// gate is the second check, and the session's 30 s request timeout the third.

import type { Stmt } from "../../src/sqlserver/grammar";

/** The fixture's tables a run may read (oracle-schema.sql). */
const FIXTURE = new Set(["t", "u"]);

/** Volatile calls: two runs would differ. ERROR_LINE and ERROR_PROCEDURE: the printer moves lines. */
const VOLATILE = new Set([
  "getdate",
  "getutcdate",
  "sysdatetime",
  "sysutcdatetime",
  "sysdatetimeoffset",
  "newid",
  "newsequentialid",
  "rand",
  "crypt_gen_random",
  "current_timestamp",
  "now",
  "curdate",
  "curtime",
  "current_date",
  "current_time",
  "error_line",
  "error_procedure",
]);

const GLOBALS = new Set(["@@rowcount", "@@error", "@@fetch_status", "@@trancount", "@@nestlevel"]);

/** Node kinds no run holds, wherever they stand. */
const NEVER = new Set([
  "openquery",
  "openrowset",
  "opendatasource",
  "openxml",
  "fulltextTable",
  "fulltext",
  "function",
  "updated",
]);

const QUERY_KINDS = new Set(["select", "setOperation", "parenQuery"]);

/** Every node (an object with a `kind`) in `value`, depth first. */
const nodesOf = (value: unknown, out: { kind: string }[] = []): { kind: string }[] => {
  if (Array.isArray(value)) for (const v of value) nodesOf(v, out);
  else if (value !== null && typeof value === "object") {
    if (typeof (value as { kind?: unknown }).kind === "string") out.push(value as { kind: string });
    for (const v of Object.values(value)) nodesOf(v, out);
  }
  return out;
};

const isTemp = (name: readonly string[]): boolean => name.length === 1 && name[0]!.startsWith("#");
const fixture = (name: readonly string[]): boolean =>
  (name.length === 1 || (name.length === 2 && name[0]!.toLowerCase() === "dbo")) &&
  FIXTURE.has(name.at(-1)!.toLowerCase());

/** The statements of a row, and theirs, as the allowlist reads them: problems found, none if it may run. */
export const controlProblems = (statements: readonly Stmt[]): string[] => {
  const problems: string[] = [];
  const statement = (s: Stmt): void => {
    const node = s as unknown as Record<string, unknown> & { kind: string };
    switch (node.kind) {
      case "if":
        statement(node.then as Stmt);
        if (node.else !== undefined) statement(node.else as Stmt);
        return;
      case "while":
        statement(node.body as Stmt);
        return;
      case "block":
        for (const x of node.statements as Stmt[]) statement(x);
        return;
      case "tryCatch":
        for (const x of [...(node.try as Stmt[]), ...(node.catch as Stmt[])]) statement(x);
        return;
      case "break":
      case "continue":
      case "goto":
      case "label":
      case "return":
      case "throw":
      case "print":
      case "declare":
      case "declareTable":
      case "setVariable":
        return;
      case "fetch":
        if ((node.into as string[]).length === 0)
          problems.push("a FETCH without INTO (tedious can't read its metadata)");
        if ((node.cursor as { global?: true }).global) problems.push("a GLOBAL cursor in fetch");
        return;
      case "openCursor":
      case "closeCursor":
      case "deallocateCursor":
        if ("cursor" in node && (node.cursor as { global?: true }).global) {
          problems.push(`a GLOBAL cursor in ${node.kind}`);
        }
        return;
      case "raiserror": {
        const severity = node.severity as { kind: string; raw?: string };
        if (severity.kind !== "number" || Number(severity.raw) >= 19)
          problems.push("RAISERROR's severity isn't a literal below 19");
        if ((node.options as string[]).includes("log")) problems.push("RAISERROR WITH LOG");
        return;
      }
      case "setOnOff":
        if (
          (node.group as string | undefined) !== undefined ||
          !(node.options as string[]).every((o) => /^(nocount|xact_abort)$/i.test(o))
        ) {
          problems.push("a SET option other than NOCOUNT or XACT_ABORT");
        }
        return;
      case "declareCursor":
      case "setCursor":
        if (node.kind === "declareCursor" && !(node.options as string[]).includes("local")) {
          problems.push("a cursor that isn't LOCAL");
        }
        if ((node.options as string[]).includes("global")) problems.push("a GLOBAL cursor");
        return;
      case "createTable":
        if (!isTemp(node.name as string[])) problems.push("CREATE TABLE of a table that isn't #temp");
        return;
      case "insert":
      case "update":
      case "delete": {
        const target = node.target as { kind: string; name: string | string[] };
        const ok = target.kind === "variable" || (target.kind === "table" && isTemp(target.name as string[]));
        if (!ok) problems.push(`${node.kind} of a target that isn't a table variable or a #temp table`);
        return;
      }
      default:
        if (QUERY_KINDS.has(node.kind)) {
          for (const q of nodesOf(node)) {
            const into = (q as { into?: { table: string[] } }).into;
            if (q.kind === "select" && into !== undefined && !isTemp(into.table))
              problems.push("SELECT INTO a table that isn't #temp");
          }
          return;
        }
        problems.push(`a ${node.kind} statement, which the run check doesn't read`);
    }
  };
  for (const s of statements) statement(s);

  // Every node: tables, calls, variables and sources.
  const nodes = nodesOf(statements);
  const local = new Set<string>();
  for (const node of nodes) {
    const w = (node as { with?: unknown }).with;
    if (Array.isArray(w)) for (const c of w as { name: string }[]) local.add(c.name.toLowerCase());
    const alias = (node as { alias?: unknown }).alias;
    if (typeof alias === "object" && alias !== null && "name" in alias) {
      local.add(String((alias as { name: string }).name).toLowerCase());
    }
  }
  for (const node of nodes) {
    const n = node as unknown as { kind: string; name?: unknown; parts?: string[]; json?: { kind: string } };
    if (NEVER.has(n.kind)) problems.push(`a ${n.kind}, which reaches outside the fixture or differs by run`);
    switch (n.kind) {
      case "exec":
      case "execString":
        problems.push(`an ${n.kind}`);
        break;
      case "table": {
        const name = n.name as string[];
        if (!(fixture(name) || isTemp(name) || (name.length === 1 && local.has(name[0]!.toLowerCase())))) {
          problems.push(`the table ${name.join(".")}, which isn't the fixture's`);
        }
        break;
      }
      case "name":
        if ((n.parts ?? []).length > 3)
          problems.push(`the name ${(n.parts ?? []).join(".")}, of more than three parts`);
        break;
      case "call": {
        const name = n.name as string[];
        if (name.length > 1 || VOLATILE.has(name[0]!.toLowerCase())) problems.push(`a call to ${name.join(".")}`);
        break;
      }
      case "niladic":
      case "odbcCall":
        if (VOLATILE.has(String(n.name).toLowerCase())) problems.push(`the volatile ${String(n.name)}`);
        break;
      case "globalVariable":
        if (!GLOBALS.has(String(n.name).toLowerCase())) problems.push(`the counter ${String(n.name)}`);
        break;
      case "openjson":
        if (n.json === undefined || !["string", "variable"].includes(n.json.kind))
          problems.push("OPENJSON over a column");
        break;
    }
  }
  return [...new Set(problems)];
};

/** Whether the module check creates a module row: not parse-only (T9: a body naming a principal, a DDL trigger's T9 body). */
export const moduleCreatable = (row: { parseOnly?: string }): boolean => row.parseOnly === undefined;
