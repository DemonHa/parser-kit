// The MySQL printer, public only through `mysql.stringify`, `stringifyScript`
// and `format` (`../index.ts`).
//
// A printer prints for its own mode set (the target), from a mode-neutral
// AST: the tree records meaning, not spelling, so one tree prints validly in
// any mode. One node is the exception until M10: a trigger's body is text, which
// records the mode set it was read under, and prints only for that one
// (`NotPrintableError("rawBody")` for any other). Concatenation prints `a || b` where the target reads `||` that
// way (PIPES_AS_CONCAT) and `CONCAT(a, b)` elsewhere; OR always prints `OR`;
// strings are always `'…'`, with backslash escapes unless the target has
// NO_BACKSLASH_ESCAPES; names are always backticked, while call names print
// bare where the bare spelling reads back as the same call.

import { createInputStream } from "@parser-kit/core";
import { type Doc, definePrinter, group, indent, join, line, type Printable } from "@parser-kit/core/print";
import { commaList, firstChar, parenList, parens } from "../../shared/print/docs";
import { NotPrintableError } from "../../shared/print/errors";
import { layoutFor } from "../../shared/print/layout";
import { handlersOf, type Shared } from "../../shared/print/registry";
import { CALL_FALLBACK, CALL_FORMS, type CastType, callableName, type Expr, RESERVED_CALLS } from "../grammar";
import { INTRODUCER_CHARSETS, NEVER_NAMES } from "../keywords";
import { createMysqlLexer } from "../lexer";
import { type MysqlMode, modeKey, parsingModes } from "../modes";
import type { ScriptItem } from "../script";
import type { Stmt } from "../tables";
import { accountsFamily } from "./accounts";
import { ddlFamily } from "./ddl";
import { dmlFamily } from "./dml";
import { formatScript } from "./format";
import { BIT, binaryLevel, isLeadingInterval, LEVEL, levelOf, prefixOperandMin, SIMPLE, tailOf } from "./levels";
import { atParts, EXPRESSION_SCOPES, PLAIN, quoteName } from "./names";
import { scriptPrinter } from "./script";
import { queriesFamily } from "./select";
import { sessionFamily } from "./session";
import { tablesFamily } from "./tables";

export interface MysqlPrintOptions {
  /** The line width to fit; Infinity (the default) prints one line. */
  width?: number;
  /** Spaces per indent level, or the indent string. Default 2. */
  indent?: number | string;
  /**
   * Which statements `stringify` (and the printer's `statements`) ends with `;`: every one (`"always"`, the
   * default), all but the last (`"between"`), or none (`"never"`).
   */
  semicolons?: "always" | "between" | "never";
}

/** What `stringify` takes: statements (one or a list) or an expression, parsed or built by hand (spans optional). */
export type MysqlStringifyInput = Printable<Stmt> | readonly Printable<Stmt>[] | Printable<Expr>;

export interface MysqlPrinter {
  /**
   * Statements (a list, or one) as `statements` prints them, or an expression as `expr` does. Statements
   * are told from expressions by kind: no kind is both.
   */
  stringify(node: MysqlStringifyInput, options?: MysqlPrintOptions): string;
  /** An expression as MySQL text, for this printer's mode set. */
  expr(e: Expr, options?: MysqlPrintOptions): string;
  /** One statement, without its `;`. */
  stmt(s: Stmt, options?: MysqlPrintOptions): string;
  /** Statements, one per line, each ending as `semicolons` says. */
  statements(list: readonly Stmt[], options?: MysqlPrintOptions): string;
  /**
   * `parseScript`'s items back as a script the mysql client runs the same way: each statement ended by the
   * current delimiter (or `\g` / `\G` where a `go` / `ego` item follows it), each command on its own line.
   */
  stringifyScript(items: readonly ScriptItem[], options?: MysqlScriptPrintOptions): string;
  /**
   * Format a script, text to text: parse it as `parseScript` does and print it as `stringifyScript` does,
   * keeping its comments (`print/format.ts` says where they go, and how versioned comments are kept). Throws
   * the first `ParseError`.
   */
  format(text: string, options?: MysqlScriptPrintOptions): string;
}

/** `stringifyScript`'s options: `MysqlPrintOptions`'s, less `semicolons` (every statement ends as the script needs). */
export type MysqlScriptPrintOptions = Omit<MysqlPrintOptions, "semicolons">;

const built = new Map<string, MysqlPrinter>();

/** The printer for one set of sql_mode names, built on first use and kept (at most 32 mode sets). */
export const createMysqlPrinter = (modes: Iterable<string> = []): MysqlPrinter => {
  const names = [...modes];
  const key = modeKey(names);
  let printer = built.get(key);
  if (printer === undefined) {
    printer = buildPrinter(parsingModes(names));
    built.set(key, printer);
  }
  return printer;
};

// --- text ---

/** A charset or collation name: bare when plain and no reserved word (BINARY is one), else a string. */
const charsetName = (name: string, str: (value: string) => string): string =>
  PLAIN.test(name) && (!NEVER_NAMES.has(name.toUpperCase()) || name.toUpperCase() === "BINARY") ? name : str(name);

const ESCAPES: Readonly<Record<string, string>> = {
  "\\": "\\\\",
  "'": "''",
  "\0": "\\0",
  "\n": "\\n",
  "\r": "\\r",
  "\x1a": "\\Z",
};

/** Whether a word lexes as exactly one unquoted name: digit-led and non-ASCII names included, numbers not. */
const lexesAsName = (word: string): boolean => {
  try {
    const tokens = createMysqlLexer({ ansiQuotes: false, noBackslashEscapes: false }).lexer.tokenize(
      createInputStream(word),
    );
    const first = tokens.next();
    return first !== null && first.type === "ident" && first.value === word && tokens.next() === null;
  } catch {
    return false;
  }
};

/**
 * Whether a plain call's one-part name may print bare: the grammar reads the
 * bare spelling back as the same plain call. That is its own name rule (any
 * name no version refuses), the reserved words it reads as call names, and the
 * words with a form of their own that fall back to a plain call; not a word it
 * dispatches on to another node, nor an introducer.
 */
const bareCallName = (name: string): boolean => {
  if (!lexesAsName(name)) return false;
  const word = name.toLowerCase();
  if (word.startsWith("_") && INTRODUCER_CHARSETS.has(word.slice(1))) return false;
  if (CALL_FALLBACK.has(word)) return true;
  if (CALL_FORMS.has(word)) return false;
  if (RESERVED_CALLS.has(word)) return true;
  // A keyword MySQL doesn't call reads back as a name before `(`: it is backticked.
  return !NEVER_NAMES.has(name.toUpperCase()) && callableName(name);
};

const buildPrinter = (modes: readonly MysqlMode[]): MysqlPrinter => {
  const pipes = modes.includes("PIPES_AS_CONCAT");
  const highNot = modes.includes("HIGH_NOT_PRECEDENCE");
  const noBackslash = modes.includes("NO_BACKSLASH_ESCAPES");

  const str = (value: string): string =>
    noBackslash ? `'${value.replace(/'/g, "''")}'` : `'${[...value].map((c) => ESCAPES[c] ?? c).join("")}'`;

  /** Prints a child that needs `min`, wrapped when it doesn't qualify or its open tail would read an operator at `next`. */
  const operand = (child: Expr, min: number, next?: number): Doc => {
    const wrap = levelOf(child, highNot) < min || (next !== undefined && tailOf(child, highNot) <= next);
    return wrap ? parens(print(child)) : print(child);
  };
  /** A prefix operator's operand. */
  const prefixOperand = (child: Expr): Doc => operand(child, prefixOperandMin(child, highNot));

  const kw = (word: string) => word.toUpperCase();

  const binaryDoc = (left: Doc, op: string, right: Doc): Doc => group([left, " ", op, indent([line, right])]);

  const castType = (t: CastType): Doc => {
    if (t.kind !== "castType") throw new NotPrintableError((t as { kind: string }).kind);
    let doc = kw(t.name);
    if (t.size !== undefined) doc += `(${t.size.join(", ")})`;
    if (t.charset !== undefined) doc += ` CHARACTER SET ${charsetName(t.charset, str)}`;
    return doc;
  };

  const callDoc = (name: Doc, args: readonly Doc[]): Doc => [name, parenList(args)];

  /** Flattens a chain of concatenations into CONCAT's arguments. */
  const concatArgs = (e: Expr): Expr[] => (e.kind === "concat" ? [...concatArgs(e.left), ...concatArgs(e.right)] : [e]);

  const print = (e: Expr): Doc => {
    switch (e.kind) {
      case "name":
        return e.parts.map(quoteName).join(".");
      case "star":
        return e.parts.length === 0 ? "*" : `${e.parts.map(quoteName).join(".")}.*`;
      case "number":
        return e.raw;
      case "string":
        return `${e.charset !== undefined ? `_${e.charset}` : ""}${e.national ? "N" : ""}${str(e.value)}`;
      case "hexString":
      case "bitString": {
        const intro = e.charset !== undefined ? `_${e.charset} ` : "";
        const body =
          e.kind === "hexString"
            ? e.form === "x"
              ? `X'${e.value}'`
              : `0x${e.value}`
            : e.form === "b"
              ? `b'${e.value}'`
              : `0b${e.value}`;
        return intro + body;
      }
      case "bool":
        return e.value ? "TRUE" : "FALSE";
      case "null":
        return "NULL";
      case "temporal":
        return e.odbc
          ? `{${e.type === "date" ? "d" : e.type === "time" ? "t" : "ts"} ${str(e.value)}}`
          : `${kw(e.type)} ${str(e.value)}`;
      case "param":
        return "?";
      case "userVar":
        return /^[A-Za-z0-9_$.]+$/.test(e.name) ? `@${e.name}` : `@${quoteName(e.name)}`;
      case "sysVar":
        // Each part as `atParts` prints it, against an expression's three scopes (GLOBAL, SESSION,
        // LOCAL; SET passes its five): a part holding a dot, an empty part or one of those scope
        // words first with no scope is backticked (`` @@`global.x` ``, `` @@x.`y.z` ``, `` @@`global` ``).
        return `@@${e.scope !== undefined ? `${e.scope}.` : ""}${atParts(e.name, e.scope === undefined, EXPRESSION_SCOPES)}`;
      case "assign":
        return group([
          /^[A-Za-z0-9_$.]+$/.test(e.target) ? `@${e.target}` : `@${quoteName(e.target)}`,
          " :=",
          indent([line, operand(e.value, 0)]),
        ]);
      case "binary": {
        if (isLeadingInterval(e)) {
          return binaryDoc(print(e.left), "+", operand(e.right, LEVEL.not));
        }
        const level = binaryLevel(e.op);
        const op = e.op === "div" ? "DIV" : /^[a-z]+$/.test(e.op) ? kw(e.op) : e.op;
        const left = operand(e.left, level, level);
        if (e.right.kind === "interval") return binaryDoc(left, op, print(e.right));
        let right = operand(e.right, level + 1);
        // `a - -b` would print `--`, a comment when a space or a line follows.
        if (e.op === "-" && firstChar(right) === "-") right = parens(print(e.right));
        return binaryDoc(left, op, right);
      }
      case "unary": {
        if (e.op === "not") {
          return ["NOT ", highNot ? prefixOperand(e.operand) : operand(e.operand, LEVEL.not)];
        }
        let inner = prefixOperand(e.operand);
        if (e.op === "!") return [firstChar(inner) === "!" ? "! " : "!", inner];
        if (e.op === "-" && firstChar(inner) === "-") inner = parens(print(e.operand));
        return [e.op, inner];
      }
      case "binaryCast":
        return ["BINARY ", prefixOperand(e.operand)];
      case "collate":
        return [operand(e.operand, LEVEL.collate, LEVEL.collate), " COLLATE ", charsetName(e.collation, str)];
      case "concat":
        if (pipes) {
          return binaryDoc(operand(e.left, LEVEL.concat, LEVEL.concat), "||", operand(e.right, LEVEL.unary));
        }
        return callDoc(
          "CONCAT",
          concatArgs(e).map((arg) => operand(arg, 0)),
        );
      case "between":
        return group([
          operand(e.operand, BIT, LEVEL.predicate),
          e.not ? " NOT BETWEEN" : " BETWEEN",
          indent([line, operand(e.low, BIT, LEVEL.and), " AND ", operand(e.high, LEVEL.predicate)]),
        ]);
      case "in":
        return group([
          operand(e.operand, BIT, LEVEL.predicate),
          e.not ? " NOT IN " : " IN ",
          parenList(e.list.map((item) => operand(item, 0))),
        ]);
      case "like": {
        const op = e.op === "like" ? "LIKE" : e.op === "regexp" ? "REGEXP" : "SOUNDS LIKE";
        const patternMin = e.op === "like" ? SIMPLE : BIT;
        const pattern = operand(e.pattern, patternMin);
        const escapeDoc = e.escape !== undefined ? [" ESCAPE ", operand(e.escape, SIMPLE)] : [];
        return group([
          operand(e.operand, BIT, LEVEL.predicate),
          e.not ? ` NOT ${op}` : ` ${op}`,
          indent([line, pattern, ...escapeDoc]),
        ]);
      }
      case "memberOf":
        return [operand(e.operand, BIT, LEVEL.predicate), " MEMBER OF ", parens(operand(e.json, SIMPLE))];
      case "isNull":
        return [operand(e.operand, LEVEL.boolPri, LEVEL.boolPri), e.not ? " IS NOT NULL" : " IS NULL"];
      case "isTruth":
        // A truth test applies once: an operand that is one is wrapped.
        return [
          e.operand.kind === "isTruth" ? parens(print(e.operand)) : operand(e.operand, LEVEL.boolPri, LEVEL.truth),
          e.not ? " IS NOT " : " IS ",
          kw(e.test),
        ];
      case "jsonExtract":
        return [print(e.column), ` ${e.op} `, print(e.path)];
      case "interval":
        // A row value keeps its own parentheses: `INTERVAL (1, 2) DAY` would read as the INTERVAL() function.
        return [
          "INTERVAL ",
          e.value.kind === "row" && !e.value.keyword ? parens(print(e.value)) : operand(e.value, 0),
          " ",
          kw(e.unit),
        ];
      case "row":
        return e.keyword
          ? callDoc(
              "ROW",
              e.items.map((item) => operand(item, 0)),
            )
          : parenList(e.items.map((item) => operand(item, 0)));
      case "case":
        return group([
          e.operand !== undefined ? ["CASE ", operand(e.operand, 0)] : "CASE",
          indent([
            ...e.whens.flatMap(({ when, result }) => [line, "WHEN ", operand(when, 0), " THEN ", operand(result, 0)]),
            ...(e.else !== undefined ? [line, "ELSE ", operand(e.else, 0)] : []),
          ]),
          line,
          "END",
        ]);
      case "cast":
        return [
          "CAST(",
          operand(e.expr, 0),
          e.atTimeZone !== undefined ? [" AT TIME ZONE ", print(e.atTimeZone)] : "",
          " AS ",
          castType(e.type),
          e.array ? " ARRAY" : "",
          ")",
        ];
      case "convert":
        return e.using !== undefined
          ? ["CONVERT(", operand(e.expr, 0), " USING ", charsetName(e.using, str), ")"]
          : ["CONVERT(", operand(e.expr, 0), ", ", castType(e.type!), ")"];
      case "call": {
        const name =
          e.name.length === 1 && !e.quoted && bareCallName(e.name[0]!) ? e.name[0]! : e.name.map(quoteName).join(".");
        return callDoc(
          name,
          e.args.map((arg) => operand(arg, 0)),
        );
      }
      case "niladic":
        return `${kw(e.name)}${e.parens ? `(${e.precision ?? ""})` : ""}`;
      case "aggregate": {
        const name = kw(e.name);
        if (e.star) return e.over === undefined ? `${name}(*)` : [`${name}(*) `, queries.over(e.over)];
        const parts: Doc[] = [commaList(e.args.map((arg) => operand(arg, 0)))];
        if (e.orderBy !== undefined) {
          parts.push([
            " ORDER BY ",
            join(
              ", ",
              e.orderBy.map(({ expr, desc }) => [operand(expr, 0), desc ? " DESC" : ""]),
            ),
          ]);
        }
        if (e.separator !== undefined) parts.push([" SEPARATOR ", print(e.separator)]);
        const call: Doc = [name, parens([e.distinct ? "DISTINCT " : "", ...parts])];
        return e.over === undefined ? call : [call, " ", queries.over(e.over)];
      }
      case "trim": {
        const head = [
          e.side !== undefined ? `${kw(e.side)} ` : "",
          e.remove !== undefined ? [operand(e.remove, 0), " "] : "",
        ];
        const from = e.side !== undefined || e.remove !== undefined ? "FROM " : "";
        return ["TRIM(", ...head, from, operand(e.from, 0), ")"];
      }
      case "substring":
        return [
          kw(e.name),
          "(",
          operand(e.expr, 0),
          " FROM ",
          operand(e.from, 0),
          e.for !== undefined ? [" FOR ", operand(e.for, 0)] : "",
          ")",
        ];
      case "position":
        return ["POSITION(", operand(e.needle, BIT, LEVEL.predicate), " IN ", operand(e.haystack, 0), ")"];
      case "extract":
        return ["EXTRACT(", kw(e.unit), " FROM ", operand(e.from, 0), ")"];
      case "char":
        return group([
          "CHAR(",
          commaList(e.args.map((arg) => operand(arg, 0))),
          e.using !== undefined ? [" USING ", charsetName(e.using, str)] : "",
          ")",
        ]);
      case "dateAdd":
        return callDoc(kw(e.name), [operand(e.date, 0), print(e.interval)]);
      case "timestampAdd":
        return callDoc(kw(e.name), [kw(e.unit), operand(e.a, 0), operand(e.b, 0)]);
      case "getFormat":
        return callDoc("GET_FORMAT", [kw(e.type), operand(e.format, 0)]);
      case "weightString":
        return [
          "WEIGHT_STRING(",
          operand(e.expr, 0),
          e.as !== undefined ? ` AS ${kw(e.as.type)}(${e.as.length})` : "",
          e.levels !== undefined ? `, ${e.levels.join(", ")}` : "",
          ")",
        ];
      case "match":
        return [
          "MATCH ",
          parenList(e.columns.map(print)),
          " AGAINST ",
          parens([operand(e.against, BIT), e.modifier !== undefined ? ` ${kw(e.modifier)}` : ""]),
        ];
      case "valuesOf":
        return [kw(e.name), "(", print(e.column), ")"];
      case "subquery":
        return parens(queries.query(e.query));
      case "exists":
        return ["EXISTS ", parens(queries.query(e.query))];
      case "inQuery":
        return group([
          operand(e.operand, BIT, LEVEL.predicate),
          e.not ? " NOT IN " : " IN ",
          parens(queries.query(e.query)),
        ]);
      case "quantified":
        return group([
          operand(e.left, LEVEL.boolPri, LEVEL.boolPri),
          ` ${e.op} ${kw(e.quantifier)} `,
          parens(queries.query(e.query)),
        ]);
      case "windowCall":
        return [
          kw(e.name),
          // A one-part name may be a count (`LAG(a, n)`): printed quoted, as an expression's name is.
          parenList(
            e.args.map((arg, i) =>
              // NTH_VALUE's second argument is a simple expression: `(1 + 1)` keeps its parentheses.
              e.name === "nth_value" && i === 1
                ? operand(arg, SIMPLE)
                : arg.kind === "name" && arg.parts.length === 1
                  ? quoteName(arg.parts[0]!)
                  : operand(arg, 0),
            ),
          ),
          e.from === undefined ? "" : ` FROM ${kw(e.from)}`,
          e.nulls === undefined ? "" : ` ${kw(e.nulls)} NULLS`,
          " ",
          queries.over(e.over),
        ];
      default: {
        const never: never = e;
        throw new NotPrintableError((never as { kind: string }).kind);
      }
    }
  };

  // Statements, through the shared family registry. The families and the expression printer call
  // each other only while printing, so their order here doesn't matter.
  const tables = tablesFamily({
    expr: print,
    bitOperand: (e) => operand(e, BIT),
    str,
    name: quoteName,
    highNot,
    query: (q) => queries.query(q),
  });
  const queries = queriesFamily({
    expr: print,
    str,
    endsInString: (doc) => layoutFor(undefined)(doc).endsWith("'"),
    name: quoteName,
    charset: (name) => charsetName(name, str),
    dataType: tables.dataType,
  });
  const dml = dmlFamily({
    expr: print,
    str,
    name: quoteName,
    charset: (name) => charsetName(name, str),
    query: (q) => queries.query(q),
    tableRef: (r) => queries.tableRef(r),
    item: (i) => queries.item(i),
    withClause: (w) => queries.withClause(w),
    orderItems: (items) => queries.orderItems(items),
    limitValue: (e) => queries.limitValue(e),
    exportOption: (o) => queries.exportOption(o),
    alias: (a) => queries.alias(a),
    clause: (keyword, body) => queries.clause(keyword, body),
  });
  const session = sessionFamily({
    expr: print,
    str,
    name: quoteName,
    charset: (name) => charsetName(name, str),
    limitValue: (e) => queries.limitValue(e),
  });
  const ddl = ddlFamily({
    str,
    name: quoteName,
    query: (q) => queries.query(q),
    column: tables.column,
    item: tables.item,
    key: tables.key,
    option: tables.option,
    partitionDef: tables.partitionDef,
    partitioning: tables.partitioning,
    defaultValue: tables.defaultValue,
    charset: tables.charset,
    enforcement: tables.enforcement,
    word: tables.word,
    modes: modes.join(","),
  });
  const accounts = accountsFamily({ str, name: quoteName });
  const families = [tables.family, queries.family, dml.family, session.family, ddl.family, accounts.family] as const;
  const noSharedKinds: Shared<typeof families> extends never ? true : false = true;
  void noSharedKinds;
  // `stringify` tells a statement from an expression by kind, so no kind may be both.
  const disjointKinds: [Extract<Expr["kind"], Stmt["kind"]>] extends [never] ? true : false = true;
  void disjointKinds;
  const handlers = {
    ...handlersOf(tables.family),
    ...handlersOf(queries.family),
    ...handlersOf(dml.family),
    ...handlersOf(session.family),
    ...handlersOf(ddl.family),
    ...handlersOf(accounts.family),
  };
  const printStatement = definePrinter<Stmt>()("kind", handlers);

  // Every statement kind, from the families' handlers; no expression kind is one.
  const statementKinds: ReadonlySet<string> = new Set(Object.keys(handlers));
  const stmt = (s: Stmt, options?: MysqlPrintOptions) => layoutFor(options)(printStatement(s));
  const expr = (e: Expr, options?: MysqlPrintOptions) => layoutFor(options)(print(e));
  const statements = (list: readonly Stmt[], options?: MysqlPrintOptions): string => {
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
    expr,
    stmt,
    statements,
    stringify: (node, options) => {
      // The printers read no span, so a tree without spans prints as one with them.
      if (Array.isArray(node)) return statements(node as readonly Stmt[], options);
      const one = node as Stmt | Expr;
      return statementKinds.has(one.kind) ? statements([one as Stmt], options) : expr(one as Expr, options);
    },
    stringifyScript: scriptPrinter(stmt, noBackslash),
    format: (text, options) => formatScript(modes, stmt, noBackslash, text, options),
  };
};
