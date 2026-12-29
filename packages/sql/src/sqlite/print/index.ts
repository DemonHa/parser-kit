// The SQLite printer, public only through `sqlite.stringify`, `stringifyScript`
// and `format` (`@parser-kit/sql/sqlite`).
//
// It prints a tree back in the spellings it was written with (operators, the
// NULL-test forms, DISTINCT or ALL, ASC or DESC, number and parameter text,
// each name's quote), keywords upper case, and parenthesises a child by the
// rules in levels.ts: where the grammar would read the text otherwise, and a
// left operand whose head is below its parent's even where it would read back
// (`(a ISNULL) * 2`), since the printer decides without knowing where the
// node sits and `c = (a ISNULL) + 1` needs it. Statements print through
// print/tables.ts (DDL), print/query.ts (queries, L5), print/session.ts (L7) and
// print/dml.ts (DML and triggers, L6); subqueries, EXISTS
// and OVER print through print/query.ts too.

import { type Doc, group, indent, join, line, type Printable } from "@parser-kit/core/print";
import { commaList, firstChar, parenList, parens } from "../../shared/print/docs";
import { NotPrintableError } from "../../shared/print/errors";
import { layoutFor } from "../../shared/print/layout";
import { isDmlStmt } from "../dml";
import {
  BP,
  type Expr,
  type OrderItem,
  type QualifiedName,
  type ScriptItem,
  type Stmt,
  type TypeName,
} from "../grammar";
import type { NamePosition } from "../keywords";
import type { DotCommand } from "../script";
import { isSessionStmt } from "../session";
import { buildDmlPrinter } from "./dml";
import { endsInOpenLike, headOf, isNotAfterIs, rightMin, tailOf } from "./levels";
import { nameIn } from "./names";
import { buildQueryPrinter } from "./query";
import { buildSessionPrinter } from "./session";
import { buildTablesPrinter } from "./tables";

export interface SqlitePrintOptions {
  /** The line width to fit; Infinity (the default) prints one line. */
  width?: number;
  /** Spaces per indent level, or the indent string. Default 2. */
  indent?: number | string;
  /**
   * Which statements `statements` ends with `;`: every one (`"always"`, the
   * default), all but the last (`"between"`), or none (`"never"`).
   */
  semicolons?: "always" | "between" | "never";
}

/** What `stringify` takes: statements (one or a list) or an expression, parsed or built by hand (spans optional). */
export type SqliteStringifyInput = Printable<Stmt> | readonly Printable<Stmt>[] | Printable<Expr>;

export interface SqlitePrinter {
  /** An expression as SQLite text. */
  expr(e: Expr, options?: SqlitePrintOptions): string;
  /** One statement, without its `;`. */
  stmt(s: Stmt, options?: SqlitePrintOptions): string;
  /** Statements, one per line, each ending as `semicolons` says. */
  statements(list: readonly Stmt[], options?: SqlitePrintOptions): string;
  /**
   * A sqlite3 CLI script (`script`'s items): one item per line, each statement
   * ending in `;` (the CLI would read a dot-command after an unfinished
   * statement as SQL), each dot-command as its text.
   */
  script(items: readonly ScriptItem[], options?: SqliteScriptPrintOptions): string;
  /** Statements (one or a list, as `statements`) or an expression (as `expr`), told apart by kind. */
  stringify(node: SqliteStringifyInput, options?: SqlitePrintOptions): string;
}

// Every statement kind, so `stringify` tells a statement from an expression.
// The record's type makes the list exhaustive, and no expression kind may be one.
const STATEMENT_KINDS: ReadonlySet<string> = new Set(
  Object.keys({
    createTable: true,
    createTableAs: true,
    createIndex: true,
    createVirtualTable: true,
    createView: true,
    createTrigger: true,
    alterTable: true,
    dropTable: true,
    dropIndex: true,
    dropView: true,
    dropTrigger: true,
    select: true,
    insert: true,
    update: true,
    delete: true,
    pragma: true,
    attach: true,
    detach: true,
    begin: true,
    commit: true,
    rollback: true,
    savepoint: true,
    release: true,
    vacuum: true,
    analyze: true,
    reindex: true,
    explain: true,
  } satisfies Record<Stmt["kind"], true>),
);
const disjointKinds: [Extract<Expr["kind"], Stmt["kind"]>] extends [never] ? true : false = true;
void disjointKinds;

/** `script`'s options: `statements`', less `semicolons` (every statement in a script ends in `;`). */
export type SqliteScriptPrintOptions = Omit<SqlitePrintOptions, "semicolons">;

/**
 * A dot-command as printed: its text, if it reads back as that one
 * dot-command (a `.` first, no line break, no NUL). The CLI drops one `\r`
 * before a line's `\n`, so a text ending in `\r` gets one more unless it is
 * the script's last line, where nothing follows it.
 */
export const dotCommandText = (item: DotCommand, last: boolean): string => {
  const { text } = item;
  if (typeof text !== "string" || !text.startsWith(".") || /[\n\0]/.test(text)) {
    throw new NotPrintableError(`a dot-command that isn't one line starting with "." (${JSON.stringify(text)})`);
  }
  return text.endsWith("\r") && !last ? `${text}\r` : text;
};

let built: SqlitePrinter | undefined;

/** The printer, built on first use and kept. */
export const createSqlitePrinter = (): SqlitePrinter => {
  if (built === undefined) built = buildPrinter();
  return built;
};

const { not: BP_NOT, and: BP_AND, comparison: BP_COMPARISON, unary: BP_UNARY } = BP;

const str = (value: string): string => `'${value.split("'").join("''")}'`;

/** A qualified name: its first part in `first` (a lone part is an expression), the rest after a dot. */
const qualified = (name: QualifiedName, first: NamePosition): string => {
  if (name.parts.length === 0 || name.parts.length > 3) {
    throw new NotPrintableError(`a name of ${name.parts.length} parts`);
  }
  return name.parts
    .map((part, i) =>
      nameIn(
        part,
        name.quotes?.[i],
        i > 0 ? "member" : name.parts.length > 1 && first === "expr" ? "qualifier" : first,
      ),
    )
    .join(".");
};

/** A type's words and size; with `quoteLast`, its last word double-quoted (a bare one would read otherwise). */
const typeName = (t: TypeName, quoteLast = false): string => {
  if (t.kind !== "typeName") throw new NotPrintableError((t as { kind: string }).kind);
  if (t.words.length === 0) throw new NotPrintableError("a type with no words");
  const words = t.words
    .map((word, i) =>
      quoteLast && i === t.words.length - 1 ? nameIn(word, '"', "type") : nameIn(word, t.quotes?.[i], "type"),
    )
    .join(" ");
  return t.size === undefined ? words : `${words}(${t.size.join(", ")})`;
};

type LeftLed = Extract<
  Expr,
  { kind: "binary" | "like" | "between" | "in" | "inTable" | "inSelect" | "nullTest" | "collate" }
>;
const LEFT_LED: ReadonlySet<string> = new Set([
  "binary",
  "like",
  "between",
  "in",
  "inTable",
  "inSelect",
  "nullTest",
  "collate",
]);
const isLeftLed = (e: Expr): e is LeftLed => LEFT_LED.has(e.kind);
const leftOf = (e: LeftLed): Expr => (e.kind === "binary" ? e.left : e.operand);
/** The slot a left-led node's left operand sits in, and the operator that follows it: both its own binding power. */
const leftSlot = (e: LeftLed): [number, number] => [headOf(e), headOf(e)];

/**
 * Whether a child in a slot read at `min` is wrapped: its head is below
 * `min`, its tail would read the operator at `follow` that the parent prints
 * after it, or an ESCAPE printed after it would attach to a LIKE at its end.
 */
const wraps = (child: Expr, min: number, follow?: number, beforeEscape = false): boolean =>
  headOf(child) < min || (follow !== undefined && tailOf(child) <= follow) || (beforeEscape && endsInOpenLike(child));

const buildPrinter = (): SqlitePrinter => {
  /** A child in a slot read at `min`, parenthesised where `wraps` says. */
  const operand = (child: Expr, min: number, follow?: number, beforeEscape = false): Doc =>
    wraps(child, min, follow, beforeEscape) ? parens(print(child)) : print(child);
  /** A child in its own delimited slot (an argument, a list item, a CASE part). */
  const free = (child: Expr): Doc => print(child);

  const binaryDoc = (left: Doc, op: string, right: Doc): Doc => group([left, ` ${op}`, indent([line, right])]);

  /**
   * A node led by its left operand (an infix or postfix form), printed down
   * its left spine in a loop rather than by recursion: a chain of thousands of
   * terms stays off the stack.
   */
  const leftLed = (e: LeftLed): Doc => {
    const spine: LeftLed[] = [];
    for (let node: LeftLed = e; ; ) {
      spine.push(node);
      const child = leftOf(node);
      const [min, follow] = leftSlot(node);
      if (!isLeftLed(child) || wraps(child, min, follow)) break;
      node = child;
    }
    const bottom = spine[spine.length - 1]!;
    let doc = operand(leftOf(bottom), ...leftSlot(bottom));
    for (let i = spine.length - 1; i >= 0; i--) doc = assemble(spine[i]!, doc);
    return doc;
  };

  /** A left-led node around its printed left operand. */
  const assemble = (e: LeftLed, left: Doc): Doc => {
    switch (e.kind) {
      case "binary": {
        const op = /^[a-z ]+$/.test(e.op) ? e.op.toUpperCase() : e.op;
        const right = isNotAfterIs(e) ? parens(print(e.right)) : operand(e.right, rightMin(e.op));
        return binaryDoc(left, op, right);
      }
      case "like": {
        const op = `${e.not ? "NOT " : ""}${e.op.toUpperCase()}`;
        const pattern = operand(e.pattern, BP_COMPARISON, undefined, e.escape !== undefined);
        const escapeDoc = e.escape === undefined ? [] : [" ESCAPE ", operand(e.escape, BP_COMPARISON)];
        return group([left, " ", op, indent([line, pattern, ...escapeDoc])]);
      }
      case "between":
        return group([
          left,
          e.not ? " NOT BETWEEN" : " BETWEEN",
          // The low bound is read at NOT's level and stops before AND.
          indent([line, operand(e.low, BP_NOT, BP_AND), " AND ", operand(e.high, BP_COMPARISON)]),
        ]);
      case "in":
        return group([left, e.not ? " NOT IN " : " IN ", parenList(e.list.map(free))]);
      case "inSelect":
        return group([left, e.not ? " NOT IN " : " IN ", parens(queries.query(e.query))]);
      case "inTable": {
        if (e.table.parts.length > 2) throw new NotPrintableError("an IN table of more than two parts");
        const table = qualified(e.table, "intable");
        return group([
          left,
          e.not ? " NOT IN " : " IN ",
          e.args === undefined ? table : [table, parenList(e.args.map(free))],
        ]);
      }
      case "nullTest":
        return [left, ` ${e.form.toUpperCase()}`];
      case "collate":
        return [left, " COLLATE ", nameIn(e.collation, e.quote, "collation")];
    }
  };

  const orderItem = (item: OrderItem): Doc => [
    free(item.expr),
    item.direction === undefined ? "" : ` ${item.direction.toUpperCase()}`,
    item.nulls === undefined ? "" : ` NULLS ${item.nulls.toUpperCase()}`,
  ];

  const print = (e: Expr): Doc => {
    switch (e.kind) {
      case "name":
        return qualified(e, "expr");
      case "number":
        return e.raw;
      case "string":
        return str(e.value);
      case "blob":
        return `X'${e.hex}'`;
      case "null":
        return "NULL";
      case "currentTime":
        return e.name.toUpperCase();
      case "param":
        return e.text;
      case "unary": {
        if (e.op === "not") return ["NOT ", operand(e.operand, BP_NOT)];
        const inner = operand(e.operand, BP_UNARY);
        // `- -1` would print `--1`, a comment.
        return e.op === "-" && firstChar(inner) === "-" ? ["- ", inner] : [e.op, inner];
      }
      case "binary":
      case "like":
      case "between":
      case "in":
      case "inTable":
      case "inSelect":
      case "nullTest":
      case "collate":
        return leftLed(e);
      case "subquery":
        return parens(queries.query(e.query));
      case "exists":
        return ["EXISTS ", parens(queries.query(e.query))];
      case "cast":
        return ["CAST(", free(e.expr), " AS", e.type === undefined ? "" : [" ", typeName(e.type)], ")"];
      case "case":
        return group([
          e.operand !== undefined ? ["CASE ", free(e.operand)] : "CASE",
          indent([
            ...e.whens.flatMap(({ when, result }) => [line, "WHEN ", free(when), " THEN ", free(result)]),
            ...(e.else !== undefined ? [line, "ELSE ", free(e.else)] : []),
          ]),
          line,
          "END",
        ]);
      case "row":
        if (e.items.length < 2) throw new NotPrintableError("a row value of fewer than two items");
        return parenList(e.items.map(free));
      case "raise":
        if (e.action === "ignore") return "RAISE(IGNORE)";
        if (e.message === undefined) throw new NotPrintableError(`RAISE(${e.action.toUpperCase()}) without a message`);
        return [`RAISE(${e.action.toUpperCase()}, `, free(e.message), ")"];
      case "call": {
        const name = nameIn(e.name, e.quote, "function");
        let args: Doc;
        if (e.star) args = "(*)";
        else {
          const parts: Doc[] = [];
          if (e.quantifier !== undefined) parts.push(e.quantifier.toUpperCase());
          if (e.args.length > 0) parts.push(commaList(e.args.map(free)));
          if (e.orderBy !== undefined) parts.push(["ORDER BY ", join(", ", e.orderBy.map(orderItem))]);
          args = parens(join(" ", parts));
        }
        const call: Doc = [name, args];
        if (e.filter === undefined && e.over === undefined) return call;
        return group([
          call,
          e.filter === undefined ? "" : [" FILTER (WHERE ", free(e.filter), ")"],
          e.over === undefined ? "" : [" OVER ", queries.over(e.over)],
        ]);
      }
      default: {
        const never: never = e;
        throw new NotPrintableError((never as { kind: string }).kind);
      }
    }
  };

  const queries = buildQueryPrinter({ expr: print, orderItem });
  const printTables = buildTablesPrinter({ expr: print, typeName, orderItem, query: queries.query });
  const oneLine = layoutFor({});
  const printSession = buildSessionPrinter({
    expr: print,
    exprText: (e) => oneLine(print(e)),
    statement: (s) => printStatement(s),
  });
  const printDml = buildDmlPrinter({ expr: print, orderItem, queries });
  const printStatement = (s: Stmt): Doc =>
    isSessionStmt(s) ? printSession(s) : isDmlStmt(s) ? printDml(s) : printTables(s);

  const statements = (list: readonly Stmt[], options?: SqlitePrintOptions): string => {
    const layout = layoutFor(options);
    const semicolons = options?.semicolons ?? "always";
    return list
      .map((s, i) =>
        layout(
          semicolons === "always" || (semicolons === "between" && i < list.length - 1)
            ? [printStatement(s), ";"]
            : printStatement(s),
        ),
      )
      .join("\n");
  };
  return {
    expr: (e, options) => layoutFor(options)(print(e)),
    stmt: (s, options) => layoutFor(options)(printStatement(s)),
    statements,
    stringify: (node, options) => {
      // The printers read no span, so a tree without spans prints as one with them.
      if (Array.isArray(node)) return statements(node as readonly Stmt[], options);
      const one = node as Stmt | Expr;
      return STATEMENT_KINDS.has(one.kind)
        ? statements([one as Stmt], options)
        : layoutFor(options)(print(one as Expr));
    },
    script: (items, options) => {
      const layout = layoutFor(options);
      return items
        .map((item, i) =>
          item.kind === "dotCommand"
            ? dotCommandText(item, i === items.length - 1)
            : layout([printStatement(item), ";"]),
        )
        .join("\n");
    },
  };
};
