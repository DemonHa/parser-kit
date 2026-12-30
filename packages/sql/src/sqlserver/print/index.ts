// The SQL Server printer. Unexported until the dialect ships.
//
// One printer for every mode: its output reads the same under
// QUOTED_IDENTIFIER ON and OFF (names bracketed where they need quoting,
// strings `'…'` or `N'…'`), so `withMode` will pair each grammar instance with
// this one. `statements` ends every statement with `;` by default, which is
// valid at every T-SQL statement end and never merges two statements; a
// MERGE's own doc ends in its `;` (its required terminator), so `stmt` prints
// it too and `semicolons: "between"` never drops it.

import type { Doc } from "@parser-kit/core/print";
import { NotPrintableError } from "../../shared/print/errors";
import { layoutFor } from "../../shared/print/layout";
import type { Expr, Stmt } from "../grammar";
import type { ModuleStmt } from "../modules";
import type { Batch } from "../script";
import { printDmlStatement } from "./dml";
import { print } from "./expr";
import { printEnableTrigger, printModule } from "./modules";
import { printObjectStatement } from "./objects";
import { printProceduralStatement } from "./procedural";
import { query, view } from "./query";
import { printTableStatement } from "./tables";

export interface SqlserverPrintOptions {
  /** The line width to fit; Infinity (the default) prints one line. */
  width?: number;
  /** Spaces per indent level, or the indent string. Default 2. */
  indent?: number | string;
  /**
   * Which statements `statements` ends with `;`: every one (`"always"`, the
   * default) or all but the last (`"between"`). A MERGE always ends with one.
   */
  semicolons?: "always" | "between";
}

export interface SqlserverPrinter {
  /** An expression or a condition as SQL Server text. */
  expr(e: Expr, options?: SqlserverPrintOptions): string;
  /** One statement, without its `;` (but a MERGE, which needs one: 10713 on the servers). */
  stmt(s: Stmt, options?: SqlserverPrintOptions): string;
  /** Statements, one per line, each ending as `semicolons` says. */
  statements(list: readonly Stmt[], options?: SqlserverPrintOptions): string;
  /**
   * A script: each batch's statements as `statements` prints them, then its
   * GO line (`GO` or `GO n`) when it has one.
   */
  script(batches: readonly Batch<Stmt>[], options?: SqlserverPrintOptions): string;
}

const printStatement = (s: Stmt): Doc => {
  switch (s.kind) {
    case "select":
    case "setOperation":
    case "parenQuery":
      return query(s);
    case "createView":
    case "alterView":
      return view(s);
    case "createTable":
    case "alterTable":
    case "createIndex":
      return printTableStatement(s);
    case "drop":
    case "dropIndex":
    case "createSchema":
    case "alterSchema":
    case "createType":
    case "createSequence":
    case "alterSequence":
    case "createSynonym":
    case "createDatabase":
    case "createUser":
    case "alterUser":
    case "createRole":
    case "alterRole":
    case "createLogin":
    case "alterLogin":
    case "grant":
    case "deny":
    case "revoke":
      return printObjectStatement(s);
    case "setOnOff":
    case "setValue":
    case "setIdentityInsert":
    case "setIsolation":
    case "setVariable":
    case "use":
    case "if":
    case "block":
    case "declare":
    case "declareTable":
    case "exec":
    case "execString":
    case "print":
    case "while":
    case "break":
    case "continue":
    case "goto":
    case "label":
    case "return":
    case "waitfor":
    case "tryCatch":
    case "throw":
    case "raiserror":
    case "beginTransaction":
    case "commit":
    case "rollback":
    case "saveTransaction":
    case "declareCursor":
    case "setCursor":
    case "openCursor":
    case "closeCursor":
    case "deallocateCursor":
    case "fetch":
    case "executeAsStatement":
    case "revert":
    case "setMember":
      return printProceduralStatement(s, printStatement);
    case "createProcedure":
    case "alterProcedure":
    case "createFunction":
    case "alterFunction":
    case "createTrigger":
    case "alterTrigger":
      return printModule(s, printStatement);
    case "enableTrigger":
      return printEnableTrigger(s);
    case "insert":
    case "update":
    case "delete":
    case "merge":
    case "truncateTable":
      return printDmlStatement(s);
    default:
      throw new NotPrintableError((s as { kind: string }).kind);
  }
};

const isModule = (s: Stmt): s is ModuleStmt =>
  s.kind.endsWith("Procedure") || s.kind.endsWith("Function") || s.kind.endsWith("Trigger")
    ? s.kind !== "enableTrigger"
    : false;

/**
 * A module (T6b) is its list's only statement (111 before it; after it, its
 * body would take the rest) and takes no `;`, which would join its body.
 */
const statements = (list: readonly Stmt[], options: SqlserverPrintOptions | undefined): string[] => {
  const layout = layoutFor(options);
  const between = options?.semicolons === "between";
  return list.map((s, i) => {
    if (isModule(s)) {
      if (list.length > 1) throw new NotPrintableError(`${s.kind} with other statements in its batch`);
      return layout(printStatement(s));
    }
    // A MERGE's doc ends in its own `;` (10713 on the servers without one): never doubled, never dropped.
    if (s.kind === "merge") return layout(printStatement(s));
    return layout(!between || i < list.length - 1 ? [printStatement(s), ";"] : printStatement(s));
  });
};

const goLine = (b: Batch<Stmt>): string => {
  if (b.kind !== "batch") throw new NotPrintableError((b as { kind: string }).kind);
  return b.go!.count !== undefined ? `GO ${b.go!.count}` : "GO";
};

const printer: SqlserverPrinter = {
  expr: (e, options) => layoutFor(options)(print(e)),
  stmt: (s, options) => layoutFor(options)(printStatement(s)),
  statements: (list, options) => statements(list, options).join("\n"),
  script: (batches, options) =>
    batches
      .flatMap((b) => {
        if (b.kind !== "batch") throw new NotPrintableError((b as { kind: string }).kind);
        return [...statements(b.statements, options), ...(b.go !== null ? [goLine(b)] : [])];
      })
      .join("\n"),
};

/** A procedure's or trigger's header and `AS`, without its body: `format`'s header unit (not public). */
export const printModuleHeader = (s: ModuleStmt, options?: SqlserverPrintOptions): string =>
  layoutFor(options)(printModule(s, printStatement, true));

/** The SQL Server printer: one for every mode. */
export const createSqlserverPrinter = (): SqlserverPrinter => printer;
