// SQL Server's SET and USE statements (T6), as both servers read them
// (test/sqlserver/script-rows.ts). T9 adds the rest of the procedural
// statements here. Unexported until the dialect ships.
//
// - `SET name [, name …] ON | OFF`: any option name (an unknown one is the
//   servers' 195 check); `SET STATISTICS IO, TIME … ON | OFF` and `SET OFFSETS
//   SELECT, FROM … ON | OFF` are lists of their own. A `SET` that turns
//   QUOTED_IDENTIFIER (or ANSI_DEFAULTS, which sets it too) ON or OFF switches
//   how the rest of the text lexes, where it ends (script.ts).
// - `SET name value`, one option: a word, a name, a string, a variable, or a
//   number, money or binary after an optional minus sign (never a plus).
//   TEXTSIZE, ROWCOUNT, LOCK_TIMEOUT, QUERY_GOVERNOR_COST_LIMIT and FIPS_FLAGGER
//   take less; IDENTITY_INSERT takes a table and ON or OFF; TRANSACTION
//   ISOLATION LEVEL its levels.
// - `SET @v = expr` and the compound assignments (`+=` …): a scalar.
// - `USE name`: one part, never a string.
//
// T6b adds, as both servers read them (test/sqlserver/procedural-rows.ts):
// - `IF condition statement [ELSE statement]`, `;`s allowed before ELSE, and
//   `BEGIN statement … END`: their statements are read by grammar.ts (a view or
//   module there is 156; IF reaches the QUOTED_IDENTIFIER switch through SET).
// - `DECLARE @v [AS] type [= expr], …` or one `@t [AS] TABLE (…)`; cursors are T9's.
// - `EXEC[UTE] [@r =] name [;n] [[@p =] value [OUTPUT], …]` and `EXEC (string + …)`:
//   a value is a literal (a number or money after an optional minus), a variable,
//   DEFAULT or a bare word (any non-reserved word, statement words included: the
//   servers read `EXEC p` ⏎ `THROW …` as an argument); a named argument can't be
//   followed by a positional one (119) and OUTPUT takes a variable (179), checks
//   made here. `… AT`, `… AS USER | LOGIN`, `WITH …` and EXECUTE AS are T9's.
// - `PRINT expr`.

import { describeFound, type ParseContext, type Span, type Token } from "@parser-kit/core";
import type { AssignOp, DataType, Expr, Stmt } from "./grammar";
import { rawName, type SqlserverTokenType } from "./lexer";
import { switchQuotedIdentifier } from "./script";
import { RESERVED } from "./server-lists";
import type { TableItem } from "./tables";

type Ctx = ParseContext<SqlserverTokenType>;
type Tok = Token<SqlserverTokenType>;

// --- the AST ---

export type ProceduralStmt =
  | SetOnOff
  | SetValue
  | SetIdentityInsert
  | SetIsolation
  | SetVariable
  | Use
  | If<Stmt>
  | Block<Stmt>
  | Declare
  | DeclareTable
  | Exec
  | ExecString
  | Print;

/** `IF condition then [ELSE else]`. */
export interface If<S> {
  kind: "if";
  condition: Expr;
  then: S;
  else?: S;
  span: Span;
}

/** `BEGIN statement … END`: at least one statement. */
export interface Block<S> {
  kind: "block";
  statements: S[];
  span: Span;
}

/** One variable of a DECLARE: `@v type [= value]` (`AS` dropped). */
export interface DeclaredVariable {
  name: string;
  type: DataType;
  value?: Expr;
  span: Span;
}

/** `DECLARE @v type [= value], …`. */
export interface Declare {
  kind: "declare";
  variables: DeclaredVariable[];
  span: Span;
}

/** `DECLARE @t TABLE (items)`: alone in its DECLARE. */
export interface DeclareTable {
  kind: "declareTable";
  name: string;
  items: TableItem[];
  span: Span;
}

/**
 * An EXEC argument's or a parameter default's value: a literal (`number`,
 * `money`, `string`, `hex`, `null`, a unary minus over a number or money), a
 * `variable` or `globalVariable`, a one-part `name` (a bare word, sent as a
 * string), or DEFAULT.
 */
export type ArgValue = Expr | { kind: "default"; span: Span };

/** One EXEC argument: `[@name =] value [OUTPUT]`. */
export interface ExecArgument {
  name?: string;
  value: ArgValue;
  output?: true;
  span: Span;
}

/** `EXEC [@result =] procedure [;number] [arguments]`: the procedure a name of up to four parts, or a variable. */
export interface Exec {
  kind: "exec";
  result?: string;
  procedure: string[] | { variable: string };
  number?: string;
  arguments: ExecArgument[];
  span: Span;
}

/** `EXEC (part + …)`: strings and variables. */
export interface ExecString {
  kind: "execString";
  parts: Expr[];
  span: Span;
}

/** `PRINT expr`. */
export interface Print {
  kind: "print";
  value: Expr;
  span: Span;
}

/** `SET name, … ON | OFF`; `group` for `SET STATISTICS …` and `SET OFFSETS …`. Names as written. */
export interface SetOnOff {
  kind: "setOnOff";
  group?: "statistics" | "offsets";
  options: string[];
  on: boolean;
  span: Span;
}

/** `SET name value`: one option and its value (a literal, a name, a variable, a minus sign before a number). */
export interface SetValue {
  kind: "setValue";
  option: string;
  value: Expr;
  span: Span;
}

/** `SET IDENTITY_INSERT table ON | OFF`. */
export interface SetIdentityInsert {
  kind: "setIdentityInsert";
  table: string[];
  on: boolean;
  span: Span;
}

export type IsolationLevel = "read uncommitted" | "read committed" | "repeatable read" | "snapshot" | "serializable";

/** `SET TRANSACTION ISOLATION LEVEL level`; `tran` when TRAN was written. */
export interface SetIsolation {
  kind: "setIsolation";
  tran?: true;
  level: IsolationLevel;
  span: Span;
}

/** `SET @v = expr`, or a compound assignment. */
export interface SetVariable {
  kind: "setVariable";
  name: string;
  op: AssignOp;
  value: Expr;
  span: Span;
}

/** `USE database`. */
export interface Use {
  kind: "use";
  database: string;
  span: Span;
}

// --- tokens ---

const isWord = (tok: Tok | null, ...words: string[]): boolean =>
  tok !== null && tok.type === "ident" && words.includes(tok.value);
const isOp = (tok: Tok | null, ...ops: string[]): boolean =>
  tok !== null && tok.type === "op" && ops.includes(tok.value);
const isPunc = (tok: Tok | null, value: string): boolean => tok !== null && tok.type === "punc" && tok.value === value;
const isReserved = (tok: Tok): boolean => tok.type === "ident" && RESERVED.has(tok.value.toUpperCase());
const isNameToken = (tok: Tok | null): boolean =>
  tok !== null && (tok.type === "qident" || (tok.type === "ident" && !isReserved(tok)));
const nameText = (tok: Tok): string => (tok.type === "ident" ? rawName(tok) : tok.value);
const expected = (ctx: Ctx, what: string): never =>
  ctx.croak(`Expected ${what} but found ${describeFound(ctx.peek())}`);

const ASSIGN: ReadonlySet<string> = new Set(["=", "+=", "-=", "*=", "/=", "%=", "&=", "^=", "|="]);

const LEVELS: readonly (readonly [readonly string[], IsolationLevel])[] = [
  [["read", "uncommitted"], "read uncommitted"],
  [["read", "committed"], "read committed"],
  [["repeatable", "read"], "repeatable read"],
  [["snapshot"], "snapshot"],
  [["serializable"], "serializable"],
];

/** FIPS_FLAGGER's levels, as a plain string (any case; N'…' is 102). */
const FIPS_LEVELS: ReadonlySet<string> = new Set(["entry", "intermediate", "full"]);

/** The options that take ON or OFF only (any other value is 102); an unknown name takes any value (195). */
const ON_OFF_OPTIONS: ReadonlySet<string> = new Set([
  "ansi_defaults",
  "ansi_null_dflt_off",
  "ansi_null_dflt_on",
  "ansi_nulls",
  "ansi_padding",
  "ansi_warnings",
  "arithabort",
  "arithignore",
  "concat_null_yields_null",
  "cursor_close_on_commit",
  "fmtonly",
  "forceplan",
  "implicit_transactions",
  "nocount",
  "noexec",
  "no_browsetable",
  "numeric_roundabort",
  "parseonly",
  "quoted_identifier",
  "remote_proc_transactions",
  "showplan_all",
  "showplan_text",
  "showplan_xml",
  "xact_abort",
]);

/** Options with forms of their own, some of them reserved words. */
const OWN_FORMS: ReadonlySet<string> = new Set([
  "statistics",
  "offsets",
  "identity_insert",
  "textsize",
  "rowcount",
  "lock_timeout",
  "query_governor_cost_limit",
  "fips_flagger",
]);

/** The largest LOCK_TIMEOUT (102 past an int on the servers). */
const INT_MAX = 2147483647;

// --- the rules ---

export interface ProceduralDeps {
  /** A scalar expression. */
  expression: (ctx: Ctx) => Expr;
  /** A search condition. */
  condition: (ctx: Ctx) => Expr;
  /** A data type, as CAST reads it. */
  dataType: (ctx: Ctx) => DataType;
  /** A table type's `( items )`, the cursor on `(` (tables.ts). */
  tableTypeItems: (ctx: Ctx) => TableItem[];
  /** One statement where IF or BEGIN…END holds one (grammar.ts: no view or module there). */
  nestedStatement: (ctx: Ctx) => Stmt;
  /** BEGIN…END's statements up to END (grammar.ts), the cursor after BEGIN. */
  nestedList: (ctx: Ctx) => Stmt[];
}

export interface ProceduralRules {
  /** A SET statement, the cursor on SET. */
  set(ctx: Ctx): ProceduralStmt;
  /** USE, the cursor on USE. */
  use(ctx: Ctx): Use;
  /** IF, the cursor on IF. */
  if(ctx: Ctx): If<Stmt>;
  /** BEGIN…END, the cursor on BEGIN. */
  block(ctx: Ctx): Block<Stmt>;
  /** DECLARE, the cursor on DECLARE. */
  declare(ctx: Ctx): Declare | DeclareTable;
  /** EXEC or EXECUTE, the cursor on it. */
  exec(ctx: Ctx): Exec | ExecString;
  /** PRINT, the cursor on PRINT. */
  print(ctx: Ctx): Print;
}

/** A variable's name token: `@v`, and `@@v` (a system-variable token), which DECLARE and parameters take as a name. */
export const isVariableName = (tok: Tok | null): boolean =>
  tok !== null && (tok.type === "variable" || tok.type === "sysvar");

/**
 * An EXEC argument's or a parameter default's value (see `ArgValue`), the
 * cursor on it.
 */
export const argValue = (ctx: Ctx): ArgValue => {
  const start = ctx.position();
  const tok = ctx.peek();
  if (tok === null) return expected(ctx, "a value");
  if (isWord(tok, "default")) {
    ctx.next();
    return { kind: "default", span: tok.position };
  }
  if (isWord(tok, "null")) {
    ctx.next();
    return { kind: "null", span: tok.position };
  }
  if (isNameToken(tok)) {
    ctx.next();
    return { kind: "name", parts: [nameText(tok)], span: tok.position };
  }
  if (tok.type === "string" || tok.type === "nstring") {
    ctx.next();
    return { kind: "string", value: tok.value, ...(tok.type === "nstring" && { national: true }), span: tok.position };
  }
  if (tok.type === "variable") {
    ctx.next();
    return { kind: "variable", name: tok.value, span: tok.position };
  }
  if (tok.type === "sysvar") {
    ctx.next();
    return { kind: "globalVariable", name: tok.value, span: tok.position };
  }
  if (tok.type === "binary") {
    ctx.next();
    return { kind: "hex", value: tok.value, span: tok.position };
  }
  // A number or money, after an optional minus (never a plus; a binary takes none: 102).
  const negative = isOp(tok, "-");
  if (negative) ctx.next();
  const lit = ctx.peek();
  let literal: Expr;
  if (lit?.type === "number") literal = { kind: "number", raw: lit.value, span: lit.position };
  else if (lit?.type === "money") literal = { kind: "money", raw: lit.value, span: lit.position };
  else return expected(ctx, negative ? "a number" : "a value");
  ctx.next();
  return negative ? { kind: "unary", op: "-", operand: literal, span: ctx.spanFrom(start) } : literal;
};

export const proceduralRules = ({
  expression,
  condition,
  dataType,
  tableTypeItems,
  nestedStatement,
  nestedList,
}: ProceduralDeps): ProceduralRules => {
  /** ON or OFF, the switch made where it ends when `switches` says which setting it sets. */
  const onOff = (ctx: Ctx, switches?: "quoted_identifier"): boolean => {
    const tok = ctx.peek();
    if (!isWord(tok, "on", "off")) return expected(ctx, "ON or OFF");
    ctx.next();
    const on = tok!.value === "on";
    if (switches !== undefined) switchQuotedIdentifier(tok!, on);
    return on;
  };

  /** A number token, after an optional minus sign, as an expression; `test` checks its digits. */
  const number = (ctx: Ctx, what: string, { minus = true, test = /^(\d+\.?\d*|\.\d+)$/ } = {}): Expr => {
    const start = ctx.position();
    const negative = minus && isOp(ctx.peek(), "-");
    if (negative) ctx.next();
    const tok = ctx.peek();
    if (tok?.type !== "number" || !test.test(tok.value)) return expected(ctx, what);
    ctx.next();
    const literal: Expr = { kind: "number", raw: tok.value, span: tok.position };
    return negative ? { kind: "unary", op: "-", operand: literal, span: ctx.spanFrom(start) } : literal;
  };

  /** A generic option's value: a word or name, a string, a variable, or a literal number, money or binary after an optional minus. */
  const value = (ctx: Ctx): Expr => {
    const start = ctx.position();
    const tok = ctx.peek();
    if (tok === null) return expected(ctx, "a value");
    if (isNameToken(tok)) {
      ctx.next();
      return { kind: "name", parts: [nameText(tok)], span: tok.position };
    }
    if (tok.type === "string" || tok.type === "nstring") {
      ctx.next();
      return {
        kind: "string",
        value: tok.value,
        ...(tok.type === "nstring" && { national: true }),
        span: tok.position,
      };
    }
    if (tok.type === "variable") {
      ctx.next();
      return { kind: "variable", name: tok.value, span: tok.position };
    }
    const negative = isOp(tok, "-");
    if (negative) ctx.next();
    const lit = ctx.peek();
    let literal: Expr;
    if (lit?.type === "number") literal = { kind: "number", raw: lit.value, span: lit.position };
    else if (lit?.type === "money") literal = { kind: "money", raw: lit.value, span: lit.position };
    else if (lit?.type === "binary") literal = { kind: "hex", value: lit.value, span: lit.position };
    else return expected(ctx, negative ? "a number" : "a value");
    ctx.next();
    return negative ? { kind: "unary", op: "-", operand: literal, span: ctx.spanFrom(start) } : literal;
  };

  /** `name, … ON | OFF`, the cursor on the first name. */
  const onOffList = (ctx: Ctx, start: ReturnType<Ctx["position"]>, group?: SetOnOff["group"]): SetOnOff => {
    const options: string[] = [];
    let switches = false;
    for (;;) {
      const tok = ctx.peek();
      // A bare word only (`[ANSI_NULLS]` is 102): a name, or for OFFSETS a keyword (SELECT, FROM, …).
      if (tok?.type !== "ident" || (group !== "offsets" && isReserved(tok))) expected(ctx, "an option name");
      ctx.next();
      options.push(nameText(tok!));
      if (group === undefined && isWord(tok, "quoted_identifier", "ansi_defaults")) switches = true;
      if (!isPunc(ctx.peek(), ",")) break;
      ctx.next();
    }
    const on = onOff(ctx, switches ? "quoted_identifier" : undefined);
    return { kind: "setOnOff", ...(group !== undefined && { group }), options, on, span: ctx.spanFrom(start) };
  };

  /** IDENTITY_INSERT's table: at most four parts (error 117 past them, a check made here), empty ones kept. */
  const identityTable = (ctx: Ctx): string[] => {
    const start = ctx.position();
    const parts: string[] = [];
    for (;;) {
      if (isPunc(ctx.peek(), ".")) parts.push("");
      else {
        if (!isNameToken(ctx.peek())) return expected(ctx, "a table name");
        parts.push(nameText(ctx.next()!));
        if (!isPunc(ctx.peek(), ".")) break;
      }
      ctx.next();
    }
    if (parts.length > 4) ctx.croak("A table name has at most 4 parts here", start, ctx.lastEnd());
    return parts;
  };

  const set = (ctx: Ctx): ProceduralStmt => {
    const start = ctx.position();
    ctx.next();
    const tok = ctx.peek();
    if (tok?.type === "variable") {
      ctx.next();
      if (isPunc(ctx.peek(), ".")) return ctx.croak("SET on a variable's property or method is not supported yet");
      const op = ctx.peek();
      if (op?.type !== "op" || !ASSIGN.has(op.value)) return expected(ctx, '"=" or a compound assignment');
      ctx.next();
      if (isWord(ctx.peek(), "cursor")) return ctx.croak("SET @variable = CURSOR is not supported yet");
      const valueExpr = expression(ctx);
      return {
        kind: "setVariable",
        name: tok.value,
        op: op.value as AssignOp,
        value: valueExpr,
        span: ctx.spanFrom(start),
      };
    }
    if (isWord(tok, "transaction", "tran") && isWord(ctx.peekAhead(1), "isolation")) {
      const tran = tok!.value === "tran";
      ctx.next();
      ctx.next();
      if (!isWord(ctx.peek(), "level")) expected(ctx, "LEVEL");
      ctx.next();
      for (const [words, level] of LEVELS) {
        if (words.every((w, i) => isWord(ctx.peekAhead(i), w))) {
          for (const _ of words) ctx.next();
          return { kind: "setIsolation", ...(tran && { tran: true as const }), level, span: ctx.spanFrom(start) };
        }
      }
      return expected(ctx, "an isolation level");
    }
    if (tok?.type !== "ident" || (isReserved(tok) && !OWN_FORMS.has(tok.value))) {
      return expected(ctx, "an option name or a variable");
    }
    const next = ctx.peekAhead(1);
    if (isWord(tok, "statistics", "offsets") && next?.type === "ident" && !isWord(next, "on", "off")) {
      ctx.next();
      return onOffList(ctx, start, tok.value as "statistics" | "offsets");
    }
    // TEXTSIZE and ROWCOUNT take a value of their own, never ON or OFF (156 there).
    if (
      ((isPunc(next, ",") || isWord(next, "on", "off")) && !isWord(tok, "textsize", "rowcount")) ||
      ON_OFF_OPTIONS.has(tok.value)
    ) {
      return onOffList(ctx, start);
    }
    ctx.next();
    const option = rawName(tok);
    switch (tok.value) {
      case "identity_insert": {
        const table = identityTable(ctx);
        return { kind: "setIdentityInsert", table, on: onOff(ctx), span: ctx.spanFrom(start) };
      }
      case "textsize":
        return { kind: "setValue", option, value: number(ctx, "a number"), span: ctx.spanFrom(start) };
      case "query_governor_cost_limit":
        return { kind: "setValue", option, value: number(ctx, "a number"), span: ctx.spanFrom(start) };
      case "lock_timeout": {
        const v = number(ctx, "a whole number", { test: /^\d+$/ });
        const digits = v.kind === "unary" ? (v.operand as { raw: string }).raw : (v as { raw: string }).raw;
        if (Number(digits) > INT_MAX) ctx.croak("LOCK_TIMEOUT takes an int", v.span.start, v.span.end);
        return { kind: "setValue", option, value: v, span: ctx.spanFrom(start) };
      }
      case "rowcount": {
        const v = ctx.peek();
        let valueExpr: Expr;
        if (v?.type === "variable") {
          ctx.next();
          valueExpr = { kind: "variable", name: v.value, span: v.position };
        } else valueExpr = number(ctx, "a number or a variable", { minus: false });
        return { kind: "setValue", option, value: valueExpr, span: ctx.spanFrom(start) };
      }
      case "fips_flagger": {
        const v = ctx.peek();
        if (v?.type !== "string" || !FIPS_LEVELS.has(v.value.toLowerCase())) {
          return expected(ctx, "OFF or 'ENTRY', 'INTERMEDIATE' or 'FULL'");
        }
        ctx.next();
        return {
          kind: "setValue",
          option,
          value: { kind: "string", value: v.value, span: v.position },
          span: ctx.spanFrom(start),
        };
      }
      default:
        return { kind: "setValue", option, value: value(ctx), span: ctx.spanFrom(start) };
    }
  };

  const use = (ctx: Ctx): Use => {
    const start = ctx.position();
    ctx.next();
    const tok = ctx.peek();
    if (!isNameToken(tok)) return expected(ctx, "a database name");
    ctx.next();
    return { kind: "use", database: nameText(tok!), span: ctx.spanFrom(start) };
  };

  // --- IF and BEGIN…END ---

  const ifStatement = (ctx: Ctx): If<Stmt> => {
    const start = ctx.position();
    ctx.next();
    const cond = condition(ctx);
    const then = nestedStatement(ctx);
    // `;`s right before ELSE belong to the IF; with no ELSE after them, the list reads them.
    let k = 0;
    while (isPunc(ctx.peekAhead(k), ";")) k++;
    if (!isWord(ctx.peekAhead(k), "else")) return { kind: "if", condition: cond, then, span: ctx.spanFrom(start) };
    for (let i = 0; i <= k; i++) ctx.next();
    const otherwise = nestedStatement(ctx);
    return { kind: "if", condition: cond, then, else: otherwise, span: ctx.spanFrom(start) };
  };

  /** BEGIN's other statements (T9's): BEGIN TRAN, TRY, … */
  const BEGIN_LATER: Readonly<Record<string, string>> = {
    tran: "BEGIN TRANSACTION",
    transaction: "BEGIN TRANSACTION",
    distributed: "BEGIN DISTRIBUTED TRANSACTION",
    try: "BEGIN TRY",
    catch: "BEGIN CATCH",
    dialog: "BEGIN DIALOG",
    conversation: "BEGIN CONVERSATION",
    atomic: "BEGIN ATOMIC",
  };

  const block = (ctx: Ctx): Block<Stmt> => {
    const start = ctx.position();
    ctx.next();
    const tok = ctx.peek();
    if (tok?.type === "ident" && Object.hasOwn(BEGIN_LATER, tok.value)) {
      return ctx.croak(`${BEGIN_LATER[tok.value]} is not supported yet`);
    }
    const statements = nestedList(ctx);
    return { kind: "block", statements, span: ctx.spanFrom(start) };
  };

  // --- DECLARE ---

  const declare = (ctx: Ctx): Declare | DeclareTable => {
    const start = ctx.position();
    ctx.next();
    const variables: DeclaredVariable[] = [];
    for (;;) {
      const vstart = ctx.position();
      const tok = ctx.peek();
      if (
        isWord(ctx.peekAhead(1), "cursor") ||
        (isWord(ctx.peekAhead(1), "as") && isWord(ctx.peekAhead(2), "cursor"))
      ) {
        return ctx.croak("DECLARE … CURSOR is not supported yet");
      }
      if (!isVariableName(tok)) return expected(ctx, "a variable");
      ctx.next();
      eatWordHere(ctx, "as");
      if (isWord(ctx.peek(), "table")) {
        // A table variable stands alone in its DECLARE (102 after a list, or with `, …` after it).
        if (variables.length > 0) return expected(ctx, "a data type");
        ctx.next();
        const items = tableTypeItems(ctx);
        return { kind: "declareTable", name: tok!.value, items, span: ctx.spanFrom(start) };
      }
      const type = dataType(ctx);
      let value: Expr | undefined;
      if (isOp(ctx.peek(), "=")) {
        ctx.next();
        value = expression(ctx);
      }
      variables.push({ name: tok!.value, type, ...(value !== undefined && { value }), span: ctx.spanFrom(vstart) });
      if (!isPunc(ctx.peek(), ",")) break;
      ctx.next();
    }
    return { kind: "declare", variables, span: ctx.spanFrom(start) };
  };

  // --- EXEC ---

  /** A procedure's name: up to four parts, empty ones kept (`..p`); five is 117, a check made here. */
  const procedureName = (ctx: Ctx): string[] => {
    const start = ctx.position();
    const parts: string[] = [];
    for (;;) {
      if (isPunc(ctx.peek(), ".")) parts.push("");
      else {
        if (!isNameToken(ctx.peek())) return expected(ctx, "a procedure name");
        parts.push(nameText(ctx.next()!));
        if (!isPunc(ctx.peek(), ".")) break;
      }
      ctx.next();
    }
    if (parts.length > 4) ctx.croak("A procedure's name has at most 4 parts", start, ctx.lastEnd());
    return parts;
  };

  const execString = (ctx: Ctx, start: ReturnType<Ctx["position"]>): ExecString => {
    ctx.next();
    const parts: Expr[] = [];
    for (;;) {
      const tok = ctx.peek();
      if (tok?.type === "string" || tok?.type === "nstring") {
        ctx.next();
        parts.push({
          kind: "string",
          value: tok.value,
          ...(tok.type === "nstring" && { national: true }),
          span: tok.position,
        });
      } else if (tok?.type === "variable") {
        ctx.next();
        parts.push({ kind: "variable", name: tok.value, span: tok.position });
      } else return expected(ctx, "a string or a variable");
      if (!isOp(ctx.peek(), "+")) break;
      ctx.next();
    }
    if (!isPunc(ctx.peek(), ")")) return expected(ctx, '")"');
    ctx.next();
    if (isWord(ctx.peek(), "at", "as"))
      return ctx.croak(`EXECUTE (…) ${ctx.peek()!.value.toUpperCase()} is not supported yet`);
    return { kind: "execString", parts, span: ctx.spanFrom(start) };
  };

  const exec = (ctx: Ctx): Exec | ExecString => {
    const start = ctx.position();
    ctx.next();
    if (isWord(ctx.peek(), "as")) return ctx.croak("EXECUTE AS is not supported yet");
    if (isPunc(ctx.peek(), "(")) return execString(ctx, start);
    let result: string | undefined;
    // `@r =` (and `@@r =`, a name too: both servers read it so).
    if (isVariableName(ctx.peek()) && isOp(ctx.peekAhead(1), "=")) {
      result = ctx.next()!.value;
      ctx.next();
    }
    let procedure: Exec["procedure"];
    const target = ctx.peek();
    if (target?.type === "variable") {
      ctx.next();
      procedure = { variable: target.value };
    } else procedure = procedureName(ctx);
    // `;` then a number is the procedure's group number, not a statement's end.
    let number: string | undefined;
    if (isPunc(ctx.peek(), ";") && ctx.peekAhead(1)?.type === "number") {
      ctx.next();
      number = ctx.next()!.value;
    }
    const args: ExecArgument[] = [];
    if (startsArgument(ctx.peek())) {
      let named = false;
      for (;;) {
        const astart = ctx.position();
        let name: string | undefined;
        if (isVariableName(ctx.peek()) && isOp(ctx.peekAhead(1), "=")) {
          name = ctx.next()!.value;
          ctx.next();
          named = true;
        } else if (named) {
          // Error 119 on the servers (a check, made here).
          ctx.croak("A positional argument can't follow a named one");
        }
        const value = argValue(ctx);
        let output = false;
        if (isWord(ctx.peek(), "output", "out")) {
          const out = ctx.next()!;
          output = true;
          if (value.kind !== "variable") {
            // Error 179 on the servers (a check, made here).
            ctx.croak("OUTPUT takes a variable", out.position.start, out.position.end);
          }
        }
        args.push({
          ...(name !== undefined && { name }),
          value,
          ...(output && { output: true as const }),
          span: ctx.spanFrom(astart),
        });
        if (!isPunc(ctx.peek(), ",")) break;
        ctx.next();
      }
    }
    // EXEC's own WITH options (RECOMPILE, RESULT SETS …); WITH before a CTE's name starts a statement.
    if (isWord(ctx.peek(), "with") && isWord(ctx.peekAhead(1), "recompile", "result")) {
      return ctx.croak("EXECUTE … WITH is not supported yet");
    }
    return {
      kind: "exec",
      ...(result !== undefined && { result }),
      procedure,
      ...(number !== undefined && { number }),
      arguments: args,
      span: ctx.spanFrom(start),
    };
  };

  // --- PRINT ---

  const print = (ctx: Ctx): Print => {
    const start = ctx.position();
    ctx.next();
    const value = expression(ctx);
    return { kind: "print", value, span: ctx.spanFrom(start) };
  };

  return { set, use, if: ifStatement, block, declare, exec, print };
};

/** Whether an EXEC argument starts at `tok`: a value, a name or a sign (a reserved word other than NULL / DEFAULT ends the call). */
const startsArgument = (tok: Tok | null): boolean => {
  if (tok === null) return false;
  if (isWord(tok, "null", "default")) return true;
  if (isNameToken(tok)) return true;
  return ["string", "nstring", "variable", "sysvar", "binary", "number", "money"].includes(tok.type) || isOp(tok, "-");
};

const eatWordHere = (ctx: Ctx, word: string): boolean => {
  if (!isWord(ctx.peek(), word)) return false;
  ctx.next();
  return true;
};

/** Every node kind SET and USE add. */
export type ProceduralKind = ProceduralStmt["kind"];
