// SQL Server's procedural statements, as both servers read them: SET and USE
// (T6a, test/sqlserver/script-rows.ts), IF, BEGIN…END, DECLARE, EXEC and PRINT
// (T6b, procedural-rows.ts) and the rest (T9, control-rows.ts). Unexported
// until the dialect ships.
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
// - `DECLARE @v [AS] type [= expr], …` or one `@t [AS] TABLE (…)` (T9: or a
//   cursor variable, or one cursor).
// - `EXEC[UTE] [@r =] name [;n] [[@p =] value [OUTPUT], …]` and `EXEC (string + …)`:
//   a value is a literal (a number or money after an optional minus), a variable,
//   DEFAULT or a bare word (any non-reserved word, statement words included: the
//   servers read `EXEC p` ⏎ `THROW …` as an argument); a named argument can't be
//   followed by a positional one (119) and OUTPUT takes a variable (179), checks
//   made here.
// - `PRINT expr`.
//
// T9 adds, as both servers read them (test/sqlserver/control-rows.ts; the
// details are in packages/sql/AGENTS.md):
// - WHILE, BREAK, CONTINUE, GOTO and labels (a label is a lexer token: `lbl:`),
//   RETURN (a value when a scalar starts after it and no statement word does)
//   and WAITFOR DELAY | TIME;
// - BEGIN TRY … END TRY BEGIN CATCH … END CATCH, THROW (no or three
//   arguments; a statement word only where a statement starts, as ENABLE),
//   RAISERROR with its options;
// - BEGIN [DISTRIBUTED] TRAN, COMMIT, ROLLBACK, SAVE TRAN;
// - DECLARE … CURSOR (both forms), cursor variables, `SET @c = CURSOR …`,
//   OPEN, FETCH, CLOSE and DEALLOCATE (OPEN / CLOSE of keys croak);
// - EXEC's `WITH RECOMPILE | RESULT SETS …`, EXEC (string)'s values, AS and AT
//   (INSERT … EXEC refuses RESULT SETS), EXECUTE AS and REVERT;
// - `SET @v.member (…)` and `SET @v.member op value`;
// - body mode (`withinBody`): a module's body is read in it (modules.ts), and
//   the SET rule switches no QUOTED_IDENTIFIER there.

import { describeFound, type ParseContext, type Position, type Span, type Token } from "@parser-kit/core";
import type { AssignOp, DataType, Expr, Stmt } from "./grammar";
import { labelName, rawName, type SqlserverTokenType } from "./lexer";
import { switchQuotedIdentifier } from "./script";
import type { Query } from "./select";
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
  | Print
  | While<Stmt>
  | Break
  | Continue
  | Goto
  | Label
  | Return
  | Waitfor
  | TryCatch<Stmt>
  | Throw
  | Raiserror
  | BeginTransaction
  | Commit
  | Rollback
  | SaveTransaction
  | DeclareCursor
  | SetCursor
  | CursorStatement
  | Fetch
  | ExecuteAs
  | Revert
  | SetMember;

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

/** `WHILE condition body` (T9). */
export interface While<S> {
  kind: "while";
  condition: Expr;
  body: S;
  span: Span;
}

/** `BREAK` (T9). */
export interface Break {
  kind: "break";
  span: Span;
}

/** `CONTINUE` (T9). */
export interface Continue {
  kind: "continue";
  span: Span;
}

/** `GOTO label` (T9): the label as written. */
export interface Goto {
  kind: "goto";
  label: string;
  span: Span;
}

/** `name:`, a label (T9): a statement of its own; the name as written, without its `:`. */
export interface Label {
  kind: "label";
  name: string;
  span: Span;
}

/** `RETURN [value]` (T9). */
export interface Return {
  kind: "return";
  value?: Expr;
  span: Span;
}

/** `WAITFOR DELAY | TIME value` (T9): a string or a variable. */
export interface Waitfor {
  kind: "waitfor";
  mode: "delay" | "time";
  value: Expr;
  span: Span;
}

/** `BEGIN TRY … END TRY BEGIN CATCH … END CATCH` (T9): a TRY of at least one statement; a CATCH may be empty. */
export interface TryCatch<S> {
  kind: "tryCatch";
  try: S[];
  catch: S[];
  span: Span;
}

/** `THROW [error, message, state]` (T9): each a literal or a variable. */
export interface Throw {
  kind: "throw";
  arguments?: { error: Expr; message: Expr; state: Expr };
  span: Span;
}

/** `RAISERROR (message, severity, state [, argument …]) [WITH option, …]` (T9); options as written, repeats kept. */
export interface Raiserror {
  kind: "raiserror";
  message: Expr;
  severity: Expr;
  state: Expr;
  arguments: Expr[];
  options: ("log" | "nowait" | "seterror")[];
  span: Span;
}

/** A transaction's or savepoint's name: a name as written, or a variable. */
export type TransactionName = { name: string } | { variable: string };

/** `BEGIN [DISTRIBUTED] TRAN | TRANSACTION [name [WITH MARK ['description']]]` (T9). */
export interface BeginTransaction {
  kind: "beginTransaction";
  distributed?: true;
  word: "tran" | "transaction";
  name?: TransactionName;
  mark?: { description?: Expr };
  span: Span;
}

/** `COMMIT [TRAN | TRANSACTION [name] | WORK] [WITH (DELAYED_DURABILITY = ON | OFF)]` (T9). */
export interface Commit {
  kind: "commit";
  word?: "tran" | "transaction" | "work";
  name?: TransactionName;
  delayedDurability?: boolean;
  span: Span;
}

/** `ROLLBACK [TRAN | TRANSACTION [name] | WORK]` (T9). */
export interface Rollback {
  kind: "rollback";
  word?: "tran" | "transaction" | "work";
  name?: TransactionName;
  span: Span;
}

/** `SAVE TRAN | TRANSACTION name` (T9). */
export interface SaveTransaction {
  kind: "saveTransaction";
  word: "tran" | "transaction";
  name: TransactionName;
  span: Span;
}

/** A cursor's query and options (T9), as DECLARE … CURSOR and `SET @c = CURSOR` hold them. */
export interface CursorDefinition {
  /** The T-SQL options after CURSOR (LOCAL, SCROLL, STATIC …), lower case, in source order. */
  options: string[];
  query: Query;
  /** `FOR UPDATE [OF columns]` (columns of one or more parts) or `FOR READ ONLY`. */
  forUpdate?: { columns: string[][] } | "readOnly";
}

/** `DECLARE name [INSENSITIVE] [SCROLL] CURSOR [options] FOR query [FOR …]` (T9). */
export interface DeclareCursor extends CursorDefinition {
  kind: "declareCursor";
  name: string;
  /** The ISO words before CURSOR, lower case, in source order. */
  iso: ("insensitive" | "scroll")[];
  span: Span;
}

/** `SET @c = CURSOR [options] FOR query [FOR …]` (T9). */
export interface SetCursor extends CursorDefinition {
  kind: "setCursor";
  variable: string;
  span: Span;
}

/** A cursor named by a statement: `[GLOBAL] name` or a cursor variable. */
export type CursorRef = { global?: true; name: string } | { variable: string };

/** `OPEN | CLOSE | DEALLOCATE cursor` (T9). */
export interface CursorStatement {
  kind: "openCursor" | "closeCursor" | "deallocateCursor";
  cursor: CursorRef;
  span: Span;
}

/** `FETCH [[orientation] FROM] cursor [INTO @v, …]` (T9). */
export interface Fetch {
  kind: "fetch";
  orientation?: "next" | "prior" | "first" | "last" | "absolute" | "relative";
  /** ABSOLUTE's and RELATIVE's row: a number (an optional minus) or a variable. */
  offset?: Expr;
  /** FROM was written (kept: `FETCH c` and `FETCH FROM c` both stand). */
  from?: true;
  cursor: CursorRef;
  into: string[];
  span: Span;
}

/** `EXEC[UTE] AS CALLER | LOGIN = 'name' | USER = 'name' [WITH NO REVERT | COOKIE INTO @v]` (T9). */
export interface ExecuteAs {
  kind: "executeAsStatement";
  /** EXEC was written (EXECUTE otherwise). */
  exec?: true;
  as: "caller" | { principal: "login" | "user"; name: Expr };
  noRevert?: true;
  cookie?: string;
  span: Span;
}

/** `REVERT [WITH COOKIE = value]` (T9). */
export interface Revert {
  kind: "revert";
  cookie?: Expr;
  span: Span;
}

/** `SET @v.member (arguments)` (a method) or `SET @v.member op value` (a property): T9. */
export interface SetMember {
  kind: "setMember";
  variable: string;
  /** The member's dotted path (one or more parts), as written. */
  member: string[];
  arguments?: Expr[];
  op?: AssignOp;
  value?: Expr;
  span: Span;
}

/** One column of a result set: `name type [COLLATE c] [NULL | NOT NULL]`. */
export interface ResultColumn {
  name: string;
  type: DataType;
  collate?: string;
  nullable?: boolean;
  span: Span;
}

/** One result set of `WITH RESULT SETS (…)`. */
export type ResultSet =
  | { kind: "columns"; columns: ResultColumn[]; span: Span }
  | { kind: "asObject" | "asType"; name: string[]; span: Span }
  | { kind: "asForXml"; span: Span };

/** One of EXEC's `WITH` options. */
export type ExecOption =
  | { kind: "recompile"; span: Span }
  | { kind: "resultSets"; sets: "undefined" | "none" | ResultSet[]; span: Span };

/** One variable of a DECLARE: `@v type [= value]` (`AS` dropped). */
export interface DeclaredVariable {
  name: string;
  /** A data type, or a cursor variable (T9: no value). */
  type: DataType | { kind: "cursor" };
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
  /** `WITH RECOMPILE | RESULT SETS …, …` (T9). */
  options?: ExecOption[];
  span: Span;
}

/** `EXEC (part + …)`: strings and variables. */
export interface ExecString {
  kind: "execString";
  parts: Expr[];
  /** Values after the string (T9: `EXEC ('… ?', value) AT server` only). */
  arguments?: ExecArgument[];
  /** `AS LOGIN | USER = 'name'` (T9). */
  as?: { principal: "login" | "user"; name: Expr };
  /** `AT server` or `AT DATA_SOURCE name` (T9). */
  at?: { dataSource?: true; name: string };
  /** `WITH RESULT SETS …` (T9; RECOMPILE is 102 here). */
  options?: ExecOption[];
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

// --- module bodies (T9) ---

/**
 * The parse contexts reading a module's body now (modules.ts): a SET there
 * never switches QUOTED_IDENTIFIER, as on both servers.
 */
const bodies = new WeakMap<object, number>();

/** Runs `read` in body mode for `ctx` (nesting counts). */
export const withinBody = <T>(ctx: Ctx, read: () => T): T => {
  bodies.set(ctx, (bodies.get(ctx) ?? 0) + 1);
  try {
    return read();
  } finally {
    const depth = bodies.get(ctx)! - 1;
    if (depth === 0) bodies.delete(ctx);
    else bodies.set(ctx, depth);
  }
};

/** Whether `ctx` is reading a module's body. */
export const inBody = (ctx: Ctx): boolean => bodies.has(ctx);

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
  /** BEGIN…END's statements up to END (grammar.ts, which consumes END), the cursor after BEGIN; `empty` allows none. */
  nestedList: (ctx: Ctx, empty?: boolean) => Stmt[];
  /** A statement's own query (select.ts), as a cursor's FOR reads it. */
  query: (ctx: Ctx) => Query;
}

export interface ProceduralRules {
  /** A SET statement, the cursor on SET. */
  set(ctx: Ctx): ProceduralStmt;
  /** USE, the cursor on USE. */
  use(ctx: Ctx): Use;
  /** IF, the cursor on IF. */
  if(ctx: Ctx): If<Stmt>;
  /** BEGIN…END, BEGIN TRY…END CATCH or BEGIN [DISTRIBUTED] TRAN, the cursor on BEGIN. */
  block(ctx: Ctx): Block<Stmt> | TryCatch<Stmt> | BeginTransaction;
  /** DECLARE, the cursor on DECLARE. */
  declare(ctx: Ctx): Declare | DeclareTable | DeclareCursor;
  /** EXEC or EXECUTE, the cursor on it; `insert` for INSERT … EXEC (no RESULT SETS: 102). */
  exec(ctx: Ctx, insert?: boolean): Exec | ExecString;
  /** EXEC[UTE] AS or REVERT, the cursor on EXEC, EXECUTE or REVERT. */
  context(ctx: Ctx): ExecuteAs | Revert;
  /** OPEN, CLOSE, DEALLOCATE or FETCH, the cursor on it. */
  cursor(ctx: Ctx): CursorStatement | Fetch;
  /** PRINT, the cursor on PRINT. */
  print(ctx: Ctx): Print;
  /** WHILE, the cursor on WHILE. */
  while(ctx: Ctx): While<Stmt>;
  /** BREAK, CONTINUE, GOTO, a label, RETURN, WAITFOR, THROW or RAISERROR, the cursor on its first token. */
  simple(ctx: Ctx): Break | Continue | Goto | Label | Return | Waitfor | Throw | Raiserror;
  /** COMMIT, ROLLBACK or SAVE, the cursor on it. */
  transaction(ctx: Ctx): Commit | Rollback | SaveTransaction;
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
  query,
}: ProceduralDeps): ProceduralRules => {
  /** ON or OFF, the switch made where it ends when `switches` says which setting it sets. */
  const onOff = (ctx: Ctx, switches?: "quoted_identifier"): boolean => {
    const tok = ctx.peek();
    if (!isWord(tok, "on", "off")) return expected(ctx, "ON or OFF");
    ctx.next();
    const on = tok!.value === "on";
    // Never inside a module's body (T9): the servers switch nothing there, even after an error.
    if (switches !== undefined && !inBody(ctx)) switchQuotedIdentifier(tok!, on);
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
      if (isPunc(ctx.peek(), ".")) return setMember(ctx, start, tok.value);
      const op = ctx.peek();
      if (op?.type !== "op" || !ASSIGN.has(op.value)) return expected(ctx, '"=" or a compound assignment');
      ctx.next();
      if (isWord(ctx.peek(), "cursor")) {
        // `+= CURSOR` is 156 on both servers.
        if (op.value !== "=") return expected(ctx, "an expression");
        ctx.next();
        return { kind: "setCursor", variable: tok.value, ...cursorDefinition(ctx), span: ctx.spanFrom(start) };
      }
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

  /** BEGIN's statements no slice reads yet (Service Broker, native compilation). */
  const BEGIN_LATER: Readonly<Record<string, string>> = {
    dialog: "BEGIN DIALOG",
    conversation: "BEGIN CONVERSATION",
    atomic: "BEGIN ATOMIC",
  };

  /** `BEGIN [DISTRIBUTED] TRAN | TRANSACTION …`, the cursor on TRAN, TRANSACTION or DISTRIBUTED. */
  const beginTransaction = (ctx: Ctx, start: Position): BeginTransaction => {
    const distributed = eatWordHere(ctx, "distributed");
    const word = tranWord(ctx);
    if (word === undefined) return expected(ctx, "TRAN or TRANSACTION");
    const name = transactionName(ctx);
    let mark: BeginTransaction["mark"];
    if (isWord(ctx.peek(), "with") && isWord(ctx.peekAhead(1), "mark")) {
      ctx.next();
      ctx.next();
      const tok = ctx.peek();
      mark =
        tok?.type === "string" || tok?.type === "nstring" || tok?.type === "variable"
          ? { description: simpleValue(ctx, "a description") }
          : {};
    }
    return {
      kind: "beginTransaction",
      ...(distributed && { distributed: true as const }),
      word,
      ...(name !== undefined && { name }),
      ...(mark !== undefined && { mark }),
      span: ctx.spanFrom(start),
    };
  };

  /** `BEGIN TRY … END TRY BEGIN CATCH … END CATCH`, the cursor on TRY. */
  const tryCatch = (ctx: Ctx, start: Position): TryCatch<Stmt> => {
    ctx.next();
    const tried = nestedList(ctx);
    expectWordHere(ctx, "try");
    expectWordHere(ctx, "begin");
    expectWordHere(ctx, "catch");
    const caught = nestedList(ctx, true);
    expectWordHere(ctx, "catch");
    return { kind: "tryCatch", try: tried, catch: caught, span: ctx.spanFrom(start) };
  };

  const block = (ctx: Ctx): Block<Stmt> | TryCatch<Stmt> | BeginTransaction => {
    const start = ctx.position();
    ctx.next();
    const tok = ctx.peek();
    if (isWord(tok, "try")) return tryCatch(ctx, start);
    if (isWord(tok, "tran", "transaction", "distributed")) return beginTransaction(ctx, start);
    if (tok?.type === "ident" && Object.hasOwn(BEGIN_LATER, tok.value)) {
      return ctx.croak(`${BEGIN_LATER[tok.value]} is not supported yet`);
    }
    const statements = nestedList(ctx);
    return { kind: "block", statements, span: ctx.spanFrom(start) };
  };

  // --- WHILE, the jumps, RETURN, WAITFOR, THROW and RAISERROR (T9) ---

  const whileStatement = (ctx: Ctx): While<Stmt> => {
    const start = ctx.position();
    ctx.next();
    const cond = condition(ctx);
    const body = nestedStatement(ctx);
    return { kind: "while", condition: cond, body, span: ctx.spanFrom(start) };
  };

  /**
   * A literal (a number or money after an optional minus, a string, a binary)
   * or a variable: what THROW, RAISERROR and WAITFOR take (an operator or a
   * call there is 102 on both servers).
   */
  const simpleValue = (ctx: Ctx, what: string): Expr => {
    const tok = ctx.peek();
    if (tok?.type === "string" || tok?.type === "nstring") {
      ctx.next();
      return {
        kind: "string",
        value: tok.value,
        ...(tok.type === "nstring" && { national: true }),
        span: tok.position,
      };
    }
    if (tok?.type === "variable") {
      ctx.next();
      return { kind: "variable", name: tok.value, span: tok.position };
    }
    if (tok?.type === "binary") {
      ctx.next();
      return { kind: "hex", value: tok.value, span: tok.position };
    }
    const start = ctx.position();
    const negative = isOp(tok, "-");
    if (negative) ctx.next();
    const lit = ctx.peek();
    let literal: Expr;
    if (lit?.type === "number") literal = { kind: "number", raw: lit.value, span: lit.position };
    else if (lit?.type === "money") literal = { kind: "money", raw: lit.value, span: lit.position };
    else return expected(ctx, negative ? "a number" : what);
    ctx.next();
    return negative ? { kind: "unary", op: "-", operand: literal, span: ctx.spanFrom(start) } : literal;
  };

  /** One of THROW's arguments: a variable, or a number (an optional minus) or a string as `kind` says. */
  const throwValue = (ctx: Ctx, kind: "number" | "string", what: string): Expr => {
    const tok = ctx.peek();
    if (tok?.type === "variable") return simpleValue(ctx, what);
    if (
      kind === "string" ? tok?.type === "string" || tok?.type === "nstring" : tok?.type === "number" || isOp(tok, "-")
    ) {
      const value = simpleValue(ctx, what);
      if (value.kind === "unary" && value.operand.kind !== "number") return expected(ctx, "a number");
      return value;
    }
    return expected(ctx, what);
  };

  /** Whether RETURN takes a value starting at `tok`: anything that starts a scalar, statement words aside. */
  const startsReturnValue = (tok: Tok | null): boolean => {
    if (tok === null) return false;
    switch (tok.type) {
      case "ident":
        return !isReserved(tok) || RETURN_WORDS.has(tok.value);
      case "punc":
        return tok.value === "(" || tok.value === "{";
      case "op":
        return tok.value === "-" || tok.value === "+" || tok.value === "~";
      case "label":
      case "comment":
      case "go":
        return false;
      default:
        return true;
    }
  };

  const simple = (ctx: Ctx): Break | Continue | Goto | Label | Return | Waitfor | Throw | Raiserror => {
    const start = ctx.position();
    const tok = ctx.next()!;
    if (tok.type === "label") {
      // A reserved word is no label (`select:` is 102 on both servers).
      if (RESERVED.has(labelName(tok).toUpperCase())) {
        return ctx.croak(`Expected a statement but found "${tok.value}"`, tok.position.start, tok.position.end);
      }
      return { kind: "label", name: labelName(tok, true), span: tok.position };
    }
    switch (tok.value) {
      case "break":
        return { kind: "break", span: tok.position };
      case "continue":
        return { kind: "continue", span: tok.position };
      case "goto": {
        const target = ctx.peek();
        // A bare name (`GOTO [lbl]` is 102 on both servers).
        if (target?.type !== "ident" || isReserved(target)) return expected(ctx, "a label");
        ctx.next();
        return { kind: "goto", label: rawName(target), span: ctx.spanFrom(start) };
      }
      case "return": {
        if (!startsReturnValue(ctx.peek())) return { kind: "return", span: tok.position };
        const value = expression(ctx);
        return { kind: "return", value, span: ctx.spanFrom(start) };
      }
      case "waitfor": {
        const mode = ctx.peek();
        if (isPunc(mode, "(")) return ctx.croak("WAITFOR (RECEIVE | GET CONVERSATION GROUP …) is not supported yet");
        if (!isWord(mode, "delay", "time")) return expected(ctx, "DELAY or TIME");
        ctx.next();
        const value = ctx.peek();
        if (value?.type !== "string" && value?.type !== "nstring" && value?.type !== "variable") {
          return expected(ctx, "a string or a variable");
        }
        return {
          kind: "waitfor",
          mode: mode!.value as "delay" | "time",
          value: simpleValue(ctx, "a string"),
          span: ctx.spanFrom(start),
        };
      }
      case "throw": {
        if (!startsThrowArgument(ctx.peek())) return { kind: "throw", span: tok.position };
        // Each a variable, or a number (after an optional minus) / a string for the message: no money,
        // binary or NULL (102 / 156 on both servers).
        const error = throwValue(ctx, "number", "an error number");
        expectPunc(ctx, ",");
        const message = throwValue(ctx, "string", "a message");
        expectPunc(ctx, ",");
        const state = throwValue(ctx, "number", "a state");
        return { kind: "throw", arguments: { error, message, state }, span: ctx.spanFrom(start) };
      }
      default: {
        // RAISERROR (message, severity, state [, argument …]) [WITH LOG | NOWAIT | SETERROR, …]
        expectPunc(ctx, "(");
        const message = simpleValue(ctx, "a message");
        expectPunc(ctx, ",");
        const severity = simpleValue(ctx, "a severity");
        expectPunc(ctx, ",");
        const state = simpleValue(ctx, "a state");
        const args: Expr[] = [];
        while (isPunc(ctx.peek(), ",")) {
          ctx.next();
          args.push(simpleValue(ctx, "an argument"));
        }
        expectPunc(ctx, ")");
        const options: Raiserror["options"] = [];
        // WITH and a word is RAISERROR's options (another word is the servers' 195), unless a CTE
        // follows (`WITH c AS (` or `WITH c (`), which the statement list refuses without a `;` (319).
        const after = ctx.peekAhead(2);
        if (
          isWord(ctx.peek(), "with") &&
          ctx.peekAhead(1)?.type === "ident" &&
          !isWord(after, "as") &&
          !isPunc(after, "(")
        ) {
          ctx.next();
          for (;;) {
            const option = ctx.peek();
            if (!isWord(option, "log", "nowait", "seterror")) return expected(ctx, "LOG, NOWAIT or SETERROR");
            ctx.next();
            options.push(option!.value as "log" | "nowait" | "seterror");
            if (!isPunc(ctx.peek(), ",")) break;
            ctx.next();
          }
        }
        return { kind: "raiserror", message, severity, state, arguments: args, options, span: ctx.spanFrom(start) };
      }
    }
  };

  // --- transactions (T9) ---

  /** TRAN or TRANSACTION, if the cursor is on one (consumed). */
  const tranWord = (ctx: Ctx): "tran" | "transaction" | undefined => {
    const tok = ctx.peek();
    if (!isWord(tok, "tran", "transaction")) return undefined;
    ctx.next();
    return tok!.value as "tran" | "transaction";
  };

  /** A transaction's or savepoint's name, if one stands at the cursor: a name (not reserved) or a variable. */
  const transactionName = (ctx: Ctx): TransactionName | undefined => {
    const tok = ctx.peek();
    if (tok?.type === "variable") {
      ctx.next();
      return { variable: tok.value };
    }
    if (!isNameToken(tok)) return undefined;
    ctx.next();
    return { name: nameText(tok!) };
  };

  const transaction = (ctx: Ctx): Commit | Rollback | SaveTransaction => {
    const start = ctx.position();
    const verb = ctx.next()!.value;
    if (verb === "save") {
      const word = tranWord(ctx);
      if (word === undefined) return expected(ctx, "TRAN or TRANSACTION");
      const name = transactionName(ctx);
      if (name === undefined) return expected(ctx, "a savepoint name");
      return { kind: "saveTransaction", word, name, span: ctx.spanFrom(start) };
    }
    let word: Commit["word"] = tranWord(ctx);
    let name: TransactionName | undefined;
    if (word !== undefined) name = transactionName(ctx);
    else if (eatWordHere(ctx, "work")) word = "work";
    const head = { ...(word !== undefined && { word }), ...(name !== undefined && { name }) };
    if (verb === "rollback") return { kind: "rollback", ...head, span: ctx.spanFrom(start) };
    let delayedDurability: boolean | undefined;
    // WITH ( starts COMMIT's option; WITH before a name is the next statement's CTE (319 without `;`).
    if (isWord(ctx.peek(), "with") && isPunc(ctx.peekAhead(1), "(")) {
      ctx.next();
      ctx.next();
      expectWordHere(ctx, "delayed_durability");
      if (!isOp(ctx.peek(), "=")) return expected(ctx, '"="');
      ctx.next();
      const value = ctx.peek();
      if (!isWord(value, "on", "off")) return expected(ctx, "ON or OFF");
      ctx.next();
      delayedDurability = value!.value === "on";
      expectPunc(ctx, ")");
    }
    return {
      kind: "commit",
      ...head,
      ...(delayedDurability !== undefined && { delayedDurability }),
      span: ctx.spanFrom(start),
    };
  };

  // --- DECLARE ---

  const declare = (ctx: Ctx): Declare | DeclareTable | DeclareCursor => {
    const start = ctx.position();
    ctx.next();
    const variables: DeclaredVariable[] = [];
    for (;;) {
      const vstart = ctx.position();
      const tok = ctx.peek();
      // `DECLARE name [INSENSITIVE] [SCROLL] CURSOR …`: a cursor, alone in its DECLARE (102 / 156 in a list).
      if (variables.length === 0 && isNameToken(tok) && cursorAhead(ctx)) return declareCursor(ctx, start);
      if (!isVariableName(tok)) return expected(ctx, "a variable");
      ctx.next();
      eatWordHere(ctx, "as");
      if (isWord(ctx.peek(), "cursor")) {
        // A cursor variable: no value, no options (102 / 156 on both servers).
        ctx.next();
        variables.push({ name: tok!.value, type: { kind: "cursor" }, span: ctx.spanFrom(vstart) });
        if (!isPunc(ctx.peek(), ",")) break;
        ctx.next();
        continue;
      }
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

  // --- SET on a variable's member (T9) ---

  /** `SET @v.member(args)` or `SET @v.member op value`, the cursor on the first `.`. */
  const setMember = (ctx: Ctx, start: Position, variable: string): SetMember => {
    const member: string[] = [];
    while (isPunc(ctx.peek(), ".")) {
      ctx.next();
      const tok = ctx.peek();
      if (!isNameToken(tok)) return expected(ctx, "a member name");
      member.push(nameText(ctx.next()!));
    }
    if (isPunc(ctx.peek(), "(")) {
      ctx.next();
      const args: Expr[] = [];
      if (!isPunc(ctx.peek(), ")")) {
        do args.push(expression(ctx));
        while (isPunc(ctx.peek(), ",") && ctx.next() !== null);
      }
      expectPunc(ctx, ")");
      // A method takes no assignment after it (102 on both servers).
      return { kind: "setMember", variable, member, arguments: args, span: ctx.spanFrom(start) };
    }
    const op = ctx.peek();
    if (op?.type !== "op" || !ASSIGN.has(op.value)) return expected(ctx, '"=", a compound assignment or "("');
    ctx.next();
    const value = expression(ctx);
    return { kind: "setMember", variable, member, op: op.value as AssignOp, value, span: ctx.spanFrom(start) };
  };

  // --- cursors (T9) ---

  /** The T-SQL cursor options (any order: conflicts are the servers' 1048 / 1049 checks, left to them). */
  const CURSOR_OPTIONS: ReadonlySet<string> = new Set([
    "local",
    "global",
    "forward_only",
    "scroll",
    "static",
    "keyset",
    "dynamic",
    "fast_forward",
    "read_only",
    "scroll_locks",
    "optimistic",
    "type_warning",
  ]);

  /** Whether `name [INSENSITIVE] [SCROLL] CURSOR` starts at the cursor (on the name). */
  const cursorAhead = (ctx: Ctx): boolean => {
    let at = 1;
    while (isWord(ctx.peekAhead(at), "insensitive", "scroll")) at++;
    return isWord(ctx.peekAhead(at), "cursor");
  };

  /** A column list after FOR UPDATE OF: names of one or more parts. */
  const columnPaths = (ctx: Ctx): string[][] => {
    const out: string[][] = [];
    do {
      const parts: string[] = [];
      for (;;) {
        const tok = ctx.peek();
        if (!isNameToken(tok)) return expected(ctx, "a column name");
        parts.push(nameText(ctx.next()!));
        if (!isPunc(ctx.peek(), ".")) break;
        ctx.next();
      }
      out.push(parts);
    } while (isPunc(ctx.peek(), ",") && ctx.next() !== null);
    return out;
  };

  /**
   * The options, FOR, the query and its FOR UPDATE / FOR READ ONLY, the cursor
   * after CURSOR. FOR UPDATE is read by token checks here, never by a
   * recovering rule (UPDATE is a recovery point: T7's note).
   */
  const cursorDefinition = (ctx: Ctx): CursorDefinition => {
    const options: string[] = [];
    for (;;) {
      const tok = ctx.peek();
      if (isWord(tok, "for")) break;
      // An unknown option is the servers' 155, a check made here.
      if (tok?.type !== "ident" || !CURSOR_OPTIONS.has(tok.value)) return expected(ctx, "a cursor option or FOR");
      ctx.next();
      options.push(tok.value);
    }
    ctx.next();
    const q = query(ctx);
    let forUpdate: CursorDefinition["forUpdate"];
    if (isWord(ctx.peek(), "for") && isWord(ctx.peekAhead(1), "update")) {
      ctx.next();
      ctx.next();
      forUpdate = { columns: eatWordHere(ctx, "of") ? columnPaths(ctx) : [] };
    } else if (isWord(ctx.peek(), "for") && isWord(ctx.peekAhead(1), "read") && isWord(ctx.peekAhead(2), "only")) {
      ctx.next();
      ctx.next();
      ctx.next();
      forUpdate = "readOnly";
    }
    return { options, query: q, ...(forUpdate !== undefined && { forUpdate }) };
  };

  const declareCursor = (ctx: Ctx, start: Position): DeclareCursor => {
    const name = nameText(ctx.next()!);
    const iso: DeclareCursor["iso"] = [];
    while (isWord(ctx.peek(), "insensitive", "scroll")) iso.push(ctx.next()!.value as "insensitive" | "scroll");
    ctx.next();
    return { kind: "declareCursor", name, iso, ...cursorDefinition(ctx), span: ctx.spanFrom(start) };
  };

  /** `[GLOBAL] name | @variable`: GLOBAL is the scope only when a name follows it (`OPEN global` names a cursor). */
  const cursorRef = (ctx: Ctx): CursorRef => {
    const tok = ctx.peek();
    if (tok?.type === "variable") {
      ctx.next();
      return { variable: tok.value };
    }
    const global = isWord(tok, "global") && isNameToken(ctx.peekAhead(1));
    if (global) ctx.next();
    const name = ctx.peek();
    // `GLOBAL @c` is 102 on both servers.
    if (!isNameToken(name)) return expected(ctx, "a cursor");
    ctx.next();
    return { ...(global && { global: true as const }), name: nameText(name!) };
  };

  const FETCH_ORIENTATIONS: ReadonlySet<string> = new Set(["next", "prior", "first", "last", "absolute", "relative"]);

  const cursor = (ctx: Ctx): CursorStatement | Fetch => {
    const start = ctx.position();
    const verb = ctx.next()!.value;
    const next = ctx.peek();
    // OPEN / CLOSE of keys (encryption, post-ship): SYMMETRIC and MASTER are keywords after them (102 alone).
    if ((verb === "open" || verb === "close") && isWord(next, "symmetric", "master")) {
      return ctx.croak(`${verb.toUpperCase()} ${next!.value.toUpperCase()} KEY is not supported yet`);
    }
    if (verb === "close" && isWord(next, "all") && isWord(ctx.peekAhead(1), "symmetric")) {
      return ctx.croak("CLOSE ALL SYMMETRIC KEYS is not supported yet");
    }
    if (verb !== "fetch") {
      const kind = verb === "open" ? "openCursor" : verb === "close" ? "closeCursor" : "deallocateCursor";
      return { kind, cursor: cursorRef(ctx), span: ctx.spanFrom(start) };
    }
    let orientation: Fetch["orientation"];
    let offset: Expr | undefined;
    // An orientation word needs FROM after it (`FETCH NEXT c` is 102); a word before FROM is one.
    if (orientationAhead(ctx) || (isWord(next, "absolute", "relative") && isWord(ctx.peekAhead(1), "from"))) {
      ctx.next();
      orientation = next!.value as Fetch["orientation"];
      if (orientation === "absolute" || orientation === "relative") {
        const tok = ctx.peek();
        // A number (an optional minus) or a variable: no money, binary or string (102); none is 153.
        if (tok?.type === "variable") offset = simpleValue(ctx, "a row number");
        else if (tok?.type === "number" || (isOp(tok, "-") && ctx.peekAhead(1)?.type === "number")) {
          offset = simpleValue(ctx, "a row number");
        } else return expected(ctx, "a row number");
      }
      if (!isWord(ctx.peek(), "from")) return expected(ctx, "FROM");
    }
    const from = eatWordHere(ctx, "from");
    const ref = cursorRef(ctx);
    const into: string[] = [];
    if (eatWordHere(ctx, "into")) {
      do {
        const tok = ctx.peek();
        if (tok?.type !== "variable") return expected(ctx, "a variable");
        into.push(ctx.next()!.value);
      } while (isPunc(ctx.peek(), ",") && ctx.next() !== null);
    }
    return {
      kind: "fetch",
      ...(orientation !== undefined && { orientation }),
      ...(offset !== undefined && { offset }),
      ...(from && { from: true as const }),
      cursor: ref,
      into,
      span: ctx.spanFrom(start),
    };
  };

  /**
   * Whether the word at the cursor is FETCH's orientation: FROM follows it, or
   * a row number ABSOLUTE's or RELATIVE's (else it names the cursor: `FETCH
   * next`; `FETCH NEXT c` is then 102, as on both servers).
   */
  const orientationAhead = (ctx: Ctx): boolean => {
    const tok = ctx.peek();
    if (tok?.type !== "ident" || !FETCH_ORIENTATIONS.has(tok.value)) return false;
    const after = ctx.peekAhead(1);
    if (isWord(after, "from")) return true;
    return (
      isWord(tok, "absolute", "relative") &&
      after !== null &&
      (after.type === "number" || after.type === "variable" || isOp(after, "-") || isWord(after, "from"))
    );
  };

  // --- EXECUTE AS and REVERT (T9) ---

  const context = (ctx: Ctx): ExecuteAs | Revert => {
    const start = ctx.position();
    const verb = ctx.next()!.value;
    if (verb === "revert") {
      let cookie: Expr | undefined;
      // WITH COOKIE = value; WITH and anything else is the next statement's CTE (156 on both servers).
      if (isWord(ctx.peek(), "with") && isWord(ctx.peekAhead(1), "cookie")) {
        ctx.next();
        ctx.next();
        if (!isOp(ctx.peek(), "=")) return expected(ctx, '"="');
        ctx.next();
        const tok = ctx.peek();
        cookie = tok?.type === "sysvar" ? (argValue(ctx) as Expr) : simpleValue(ctx, "a cookie");
      }
      return { kind: "revert", ...(cookie !== undefined && { cookie }), span: ctx.spanFrom(start) };
    }
    ctx.next(); // AS
    let as: ExecuteAs["as"];
    if (eatWordHere(ctx, "caller")) as = "caller";
    else {
      const who = ctx.peek();
      if (!isWord(who, "login", "user")) return expected(ctx, "CALLER, LOGIN or USER");
      ctx.next();
      if (!isOp(ctx.peek(), "=")) return expected(ctx, '"="');
      ctx.next();
      const name = ctx.peek();
      // A string or a variable; a bare name is the servers' 128, a check made here.
      if (name?.type !== "string" && name?.type !== "nstring" && name?.type !== "variable") {
        return expected(ctx, "a principal's name as a string or a variable");
      }
      as = { principal: who!.value as "login" | "user", name: simpleValue(ctx, "a name") };
    }
    let noRevert = false;
    let cookie: string | undefined;
    if (isWord(ctx.peek(), "with") && isWord(ctx.peekAhead(1), "no", "cookie")) {
      ctx.next();
      if (eatWordHere(ctx, "no")) {
        expectWordHere(ctx, "revert");
        noRevert = true;
      } else {
        ctx.next();
        expectWordHere(ctx, "into");
        const tok = ctx.peek();
        if (tok?.type !== "variable") return expected(ctx, "a variable");
        cookie = ctx.next()!.value;
      }
    }
    return {
      kind: "executeAsStatement",
      ...(verb === "exec" && { exec: true as const }),
      as,
      ...(noRevert && { noRevert: true as const }),
      ...(cookie !== undefined && { cookie }),
      span: ctx.spanFrom(start),
    };
  };

  // --- EXEC ---

  /** `name type [COLLATE c] [NULL | NOT NULL]`, one result column. */
  const resultColumn = (ctx: Ctx): ResultColumn => {
    const start = ctx.position();
    const tok = ctx.peek();
    if (!isNameToken(tok)) return expected(ctx, "a column name");
    ctx.next();
    const type = dataType(ctx);
    let collate: string | undefined;
    if (eatWordHere(ctx, "collate")) {
      const c = ctx.peek();
      if (c?.type !== "ident") return expected(ctx, "a collation name");
      collate = rawName(ctx.next()!);
    }
    let nullable: boolean | undefined;
    if (eatWordHere(ctx, "null")) nullable = true;
    else if (isWord(ctx.peek(), "not") && isWord(ctx.peekAhead(1), "null")) {
      ctx.next();
      ctx.next();
      nullable = false;
    }
    return {
      name: nameText(tok!),
      type,
      ...(collate !== undefined && { collate }),
      ...(nullable !== undefined && { nullable }),
      span: ctx.spanFrom(start),
    };
  };

  /** A dotted name of up to `max` parts (117 past them, a check made here). */
  const dottedName = (ctx: Ctx, max: number, what: string): string[] => {
    const start = ctx.position();
    const parts: string[] = [];
    for (;;) {
      if (!isNameToken(ctx.peek())) return expected(ctx, what);
      parts.push(nameText(ctx.next()!));
      if (!isPunc(ctx.peek(), ".")) break;
      ctx.next();
    }
    if (parts.length > max)
      ctx.croak(`A ${what.replace(/^an? /, "")} has at most ${max} parts here`, start, ctx.lastEnd());
    return parts;
  };

  /** One result set inside `RESULT SETS (…)`. */
  const resultSet = (ctx: Ctx): ResultSet => {
    const start = ctx.position();
    if (eatWordHere(ctx, "as")) {
      if (eatWordHere(ctx, "object"))
        return { kind: "asObject", name: dottedName(ctx, 4, "an object name"), span: ctx.spanFrom(start) };
      if (eatWordHere(ctx, "type"))
        return { kind: "asType", name: dottedName(ctx, 2, "a type name"), span: ctx.spanFrom(start) };
      expectWordHere(ctx, "for");
      expectWordHere(ctx, "xml");
      return { kind: "asForXml", span: ctx.spanFrom(start) };
    }
    expectPunc(ctx, "(");
    const columns: ResultColumn[] = [];
    do columns.push(resultColumn(ctx));
    while (isPunc(ctx.peek(), ",") && ctx.next() !== null);
    expectPunc(ctx, ")");
    return { kind: "columns", columns, span: ctx.spanFrom(start) };
  };

  /** `RESULT SETS UNDEFINED | NONE | (set, …)`, the cursor on RESULT. */
  const resultSets = (ctx: Ctx): ExecOption => {
    const start = ctx.position();
    ctx.next();
    expectWordHere(ctx, "sets");
    let sets: "undefined" | "none" | ResultSet[];
    if (eatWordHere(ctx, "undefined")) sets = "undefined";
    else if (eatWordHere(ctx, "none")) sets = "none";
    else {
      expectPunc(ctx, "(");
      sets = [];
      do sets.push(resultSet(ctx));
      while (isPunc(ctx.peek(), ",") && ctx.next() !== null);
      expectPunc(ctx, ")");
    }
    return { kind: "resultSets", sets, span: ctx.spanFrom(start) };
  };

  /**
   * EXEC's `WITH` options, the cursor on WITH: RECOMPILE and RESULT SETS, each
   * once (102 twice), RECOMPILE only for a procedure call (`string` refuses
   * it), RESULT SETS never in INSERT … EXEC (102 on both servers).
   */
  const execOptions = (ctx: Ctx, string: boolean, insert: boolean): ExecOption[] => {
    ctx.next();
    const out: ExecOption[] = [];
    for (;;) {
      const tok = ctx.peek();
      if (!string && isWord(tok, "recompile") && !out.some((o) => o.kind === "recompile")) {
        ctx.next();
        out.push({ kind: "recompile", span: tok!.position });
      } else if (!insert && isWord(tok, "result") && !out.some((o) => o.kind === "resultSets")) {
        out.push(resultSets(ctx));
      } else {
        const allowed = [
          ...(!string && !out.some((o) => o.kind === "recompile") ? ["RECOMPILE"] : []),
          ...(!insert && !out.some((o) => o.kind === "resultSets") ? ["RESULT SETS"] : []),
        ];
        return expected(ctx, allowed.length > 0 ? allowed.join(" or ") : "the end of EXEC's options");
      }
      if (!isPunc(ctx.peek(), ",")) break;
      ctx.next();
    }
    return out;
  };

  /** Whether EXEC's own WITH starts at the cursor: WITH and RECOMPILE or RESULT (else a CTE's WITH: 319). */
  const execWithAhead = (ctx: Ctx): boolean =>
    isWord(ctx.peek(), "with") && isWord(ctx.peekAhead(1), "recompile", "result");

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

  const execString = (ctx: Ctx, start: ReturnType<Ctx["position"]>, insert: boolean): ExecString => {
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
    // Values after the string, for AT's `?` markers (102 without AT, checked below).
    const args: ExecArgument[] = [];
    const argsStart = ctx.position();
    while (isPunc(ctx.peek(), ",")) {
      ctx.next();
      const astart = ctx.position();
      const value = argValue(ctx);
      const output = isWord(ctx.peek(), "output", "out");
      if (output) ctx.next();
      args.push({ value, ...(output && { output: true as const }), span: ctx.spanFrom(astart) });
    }
    if (!isPunc(ctx.peek(), ")")) return expected(ctx, '")"');
    ctx.next();
    let as: ExecString["as"];
    if (isWord(ctx.peek(), "as")) {
      ctx.next();
      const who = ctx.peek();
      if (!isWord(who, "login", "user")) return expected(ctx, "LOGIN or USER");
      ctx.next();
      if (!isOp(ctx.peek(), "=")) return expected(ctx, '"="');
      ctx.next();
      const name = ctx.peek();
      // A string only (a variable is 102 here).
      if (name?.type !== "string" && name?.type !== "nstring") return expected(ctx, "a principal's name as a string");
      as = { principal: who!.value as "login" | "user", name: simpleValue(ctx, "a name") };
    }
    let at: ExecString["at"];
    if (isWord(ctx.peek(), "at")) {
      ctx.next();
      const dataSource = isWord(ctx.peek(), "data_source") && isNameToken(ctx.peekAhead(1));
      if (dataSource) ctx.next();
      const name = ctx.peek();
      // One name part (a string or a dotted name is 102).
      if (!isNameToken(name)) return expected(ctx, "a linked server's name");
      ctx.next();
      if (isPunc(ctx.peek(), ".")) return expected(ctx, "the end of AT");
      at = { ...(dataSource && { dataSource: true as const }), name: nameText(name!) };
    }
    if (args.length > 0 && at === undefined) {
      ctx.croak("EXECUTE (…) takes values only with AT", argsStart, ctx.lastEnd());
    }
    const options = execWithAhead(ctx) ? execOptions(ctx, true, insert) : undefined;
    return {
      kind: "execString",
      parts,
      ...(args.length > 0 && { arguments: args }),
      ...(as !== undefined && { as }),
      ...(at !== undefined && { at }),
      ...(options !== undefined && { options }),
      span: ctx.spanFrom(start),
    };
  };

  const exec = (ctx: Ctx, insert = false): Exec | ExecString => {
    const start = ctx.position();
    ctx.next();
    // EXECUTE AS is grammar.ts's (dispatched before this rule); after INSERT it is 156 on both servers.
    if (isWord(ctx.peek(), "as")) return expected(ctx, "a procedure name");
    if (isPunc(ctx.peek(), "(")) return execString(ctx, start, insert);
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
    const options = execWithAhead(ctx) ? execOptions(ctx, false, insert) : undefined;
    return {
      kind: "exec",
      ...(result !== undefined && { result }),
      procedure,
      ...(number !== undefined && { number }),
      arguments: args,
      ...(options !== undefined && { options }),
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

  return {
    set,
    use,
    if: ifStatement,
    block,
    declare,
    exec,
    print,
    while: whileStatement,
    simple,
    transaction,
    context,
    cursor,
  };
};

/** Whether an EXEC argument starts at `tok`: a value, a name or a sign (a reserved word other than NULL / DEFAULT ends the call). */
const startsArgument = (tok: Tok | null): boolean => {
  if (tok === null) return false;
  if (isWord(tok, "null", "default")) return true;
  if (isNameToken(tok)) return true;
  return ["string", "nstring", "variable", "sysvar", "binary", "number", "money"].includes(tok.type) || isOp(tok, "-");
};

/** Reserved words that start a RETURN's value (a scalar): NULL, CASE, the conversions, the niladic words and the reserved calls. */
const RETURN_WORDS: ReadonlySet<string> = new Set([
  "null",
  "case",
  "cast",
  "convert",
  "coalesce",
  "nullif",
  "left",
  "right",
  "current_timestamp",
  "current_user",
  "session_user",
  "system_user",
  "user",
]);

/** Whether THROW's arguments start at `tok` (THROW alone otherwise: the next statement, or the list's end). */
const startsThrowArgument = (tok: Tok | null): boolean =>
  tok !== null && (["number", "money", "string", "nstring", "variable", "binary"].includes(tok.type) || isOp(tok, "-"));

const expectWordHere = (ctx: Ctx, word: string): void => {
  if (!eatWordHere(ctx, word)) expected(ctx, word.toUpperCase());
};

const expectPunc = (ctx: Ctx, value: string): void => {
  if (!isPunc(ctx.peek(), value)) expected(ctx, `"${value}"`);
  ctx.next();
};

const eatWordHere = (ctx: Ctx, word: string): boolean => {
  if (!isWord(ctx.peek(), word)) return false;
  ctx.next();
  return true;
};

/** Every node kind SET and USE add. */
export type ProceduralKind = ProceduralStmt["kind"];
