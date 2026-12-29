// The SQL Server printer. Unexported until the dialect ships.
//
// One printer for every mode: its output reads the same under
// QUOTED_IDENTIFIER ON and OFF (names bracketed where they need quoting,
// strings `'…'` or `N'…'`), so `withMode` will pair each grammar instance with
// this one. `statements` ends every statement with `;` by default, which is
// valid at every T-SQL statement end and never merges two statements.

import { type Doc, group, indent, line } from "@parser-kit/core/print";
import { commaList } from "../../shared/print/docs";
import { NotPrintableError } from "../../shared/print/errors";
import { layoutFor } from "../../shared/print/layout";
import type { Expr, SelectItem, Stmt } from "../grammar";
import { dotted, print, str } from "./expr";
import { printTableStatement } from "./tables";

export interface SqlserverPrintOptions {
  /** The line width to fit; Infinity (the default) prints one line. */
  width?: number;
  /** Spaces per indent level, or the indent string. Default 2. */
  indent?: number | string;
  /**
   * Which statements `statements` ends with `;`: every one (`"always"`, the
   * default) or all but the last (`"between"`).
   */
  semicolons?: "always" | "between";
}

export interface SqlserverPrinter {
  /** An expression or a condition as SQL Server text. */
  expr(e: Expr, options?: SqlserverPrintOptions): string;
  /** One statement, without its `;`. */
  stmt(s: Stmt, options?: SqlserverPrintOptions): string;
  /** Statements, one per line, each ending as `semicolons` says. */
  statements(list: readonly Stmt[], options?: SqlserverPrintOptions): string;
}

/** An alias: a name, bracketed where it needs it (never `"…"`, a string under QUOTED_IDENTIFIER OFF), or a string. */
const alias = (item: Extract<SelectItem, { kind: "expr" }>): string => {
  const text = item.alias!;
  if (item.aliasString) return str(text, item.aliasNational);
  return dotted([text]);
};

const selectItem = (item: SelectItem): Doc => {
  if (item.kind === "star") return item.qualifier.length === 0 ? "*" : `${dotted(item.qualifier)}.*`;
  if (item.kind !== "expr") throw new NotPrintableError((item as { kind: string }).kind);
  const value = print(item.expr);
  if (item.alias === undefined) return value;
  switch (item.aliasForm) {
    case "equals":
      return group([alias(item), " =", indent([line, value])]);
    case "bare":
      return [value, " ", alias(item)];
    default:
      return [value, " AS ", alias(item)];
  }
};

const printStatement = (s: Stmt): Doc => {
  switch (s.kind) {
    case "select":
      return group(["SELECT", indent([line, commaList(s.items.map(selectItem))])]);
    case "createTable":
    case "alterTable":
    case "createIndex":
      return printTableStatement(s);
    default:
      throw new NotPrintableError((s as { kind: string }).kind);
  }
};

const printer: SqlserverPrinter = {
  expr: (e, options) => layoutFor(options)(print(e)),
  stmt: (s, options) => layoutFor(options)(printStatement(s)),
  statements: (list, options) => {
    const layout = layoutFor(options);
    const between = options?.semicolons === "between";
    return list
      .map((s, i) => layout(!between || i < list.length - 1 ? [printStatement(s), ";"] : printStatement(s)))
      .join("\n");
  },
};

/** The SQL Server printer: one for every mode. */
export const createSqlserverPrinter = (): SqlserverPrinter => printer;
