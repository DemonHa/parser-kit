// SQL Server's modules: CREATE [OR ALTER] | ALTER PROCEDURE, FUNCTION and
// TRIGGER, with parsed headers (T6b) and bodies (T9), and ENABLE | DISABLE
// TRIGGER, as both servers read them (test/sqlserver/module-rows.ts,
// procedural-rows.ts). Its node types are public through ast.ts.
//
// - A procedure's or trigger's body is the statements after AS up to the
//   batch's end, which the script stream answers as end of input (a
//   procedure's may be empty; a trigger's isn't). A function's body is one
//   BEGIN…END (a scalar or table-variable function) or RETURN and a query (an
//   inline one), after an optional AS, then an optional `;` and nothing else
//   in the batch (156 on both servers).
// - Every body is read in body mode (`withinBody`): a SET QUOTED_IDENTIFIER (or
//   ANSI_DEFAULTS) there never switches the lexing, as on both servers (even
//   after a syntax error in the body: probed), and CREATE VIEW, PROCEDURE,
//   FUNCTION, TRIGGER and SCHEMA are refused there (156), never 111.
// - An error in a header, from the module's first word to its AS, first reads
//   the rest of the batch (`drain`), so `diagnose` resumes at the batch's end
//   and never inside the body: no SET there switches, as on the servers after
//   a header's syntax error, an option check (195) or 111. But a name with a
//   database part (166) is different (probed on both servers): their recovery
//   reads the rest as batch statements, a SET there switching, so that error
//   isn't drained (nor is a module inside IF or BEGIN…END, grammar.ts). An
//   error inside a procedure's or trigger's body is recovered from inside the
//   body (grammar.ts's body list, still in body mode); one inside a function's
//   BEGIN…END, which has no recovery of its own, drains the batch.
// - Spellings that change nothing aren't kept: PROC, OUT, FOR (AFTER), the AS
//   before a parameter's type or a function's body, a procedure's
//   parenthesised parameters, the `;` after a function's body.

import { describeFound, type ParseContext, ParseError, type Position, type Span, type Token } from "@parser-kit/core";
import type { DataType, Stmt } from "./grammar";
import { rawName, type SqlserverTokenType } from "./lexer";
import { type ArgValue, argValue, type Block, isVariableName, withinBody } from "./procedural";
import type { Query } from "./select";
import { RESERVED } from "./server-lists";
import type { TableItem } from "./tables";

type Ctx = ParseContext<SqlserverTokenType>;
type Tok = Token<SqlserverTokenType>;

// --- the AST ---

export type ModuleStmt = ProcedureStmt | FunctionStmt | TriggerStmt;

/** An inline function's body: `RETURN query` (T9). */
export interface ReturnQuery {
  kind: "returnQuery";
  /** `RETURN (WITH … query)`: a WITH-led query in parentheses, which only an inline function's RETURN takes. */
  parenthesized?: true;
  query: Query;
  span: Span;
}

/** A parameter: `@name type [VARYING] [NULL | NOT NULL] [= default] [OUTPUT | READONLY]`. */
export interface Parameter {
  name: string;
  type: DataType | { kind: "cursor" };
  varying?: true;
  nullable?: boolean;
  default?: ArgValue;
  output?: true;
  readonly?: true;
  span: Span;
}

export type ModuleOption =
  | {
      kind: "moduleOption";
      name:
        | "recompile"
        | "encryption"
        | "schemabinding"
        | "native_compilation"
        | "returns null on null input"
        | "called on null input";
      span: Span;
    }
  | { kind: "inline"; on: boolean; span: Span }
  | { kind: "executeAs"; as: "caller" | "self" | "owner" | { string: string; national?: true }; span: Span };

interface ModuleHead {
  orAlter?: true;
  /** One or two parts, or three with an empty first. */
  name: string[];
  options: ModuleOption[];
  span: Span;
}

export interface ProcedureStmt extends ModuleHead {
  kind: "createProcedure" | "alterProcedure";
  /** `;n`, a numbered procedure's group number. */
  number?: string;
  parameters: Parameter[];
  forReplication?: true;
  /** The statements after AS, to the batch's end (T9). */
  body: Stmt[];
}

export type FunctionReturns =
  | { kind: "scalar"; type: DataType }
  | { kind: "table" }
  | { kind: "tableVariable"; variable: string; items: TableItem[] };

export interface FunctionStmt extends ModuleHead {
  kind: "createFunction" | "alterFunction";
  parameters: Parameter[];
  returns: FunctionReturns;
  /** One BEGIN…END (scalar and table-variable functions) or RETURN and a query (inline ones) (T9). */
  body: Block<Stmt> | ReturnQuery;
}

export type TriggerTarget = { kind: "object"; name: string[] } | "database" | "allServer";

export interface TriggerStmt extends ModuleHead {
  kind: "createTrigger" | "alterTrigger";
  target: TriggerTarget;
  timing: "after" | "insteadOf";
  /** INSERT / UPDATE / DELETE, or DDL events and groups: lower case. */
  events: string[];
  notForReplication?: true;
  /** The statements after AS, to the batch's end: at least one (T9). */
  body: Stmt[];
}

/** `ENABLE | DISABLE TRIGGER names | ALL ON target`. */
export interface EnableTrigger {
  kind: "enableTrigger";
  enable: boolean;
  triggers: string[][] | "all";
  target: TriggerTarget;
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
const eatWord = (ctx: Ctx, word: string): boolean => {
  if (!isWord(ctx.peek(), word)) return false;
  ctx.next();
  return true;
};
const expectWord = (ctx: Ctx, word: string): void => {
  if (!eatWord(ctx, word)) expected(ctx, word.toUpperCase());
};
const eatPunc = (ctx: Ctx, value: string): boolean => {
  if (!isPunc(ctx.peek(), value)) return false;
  ctx.next();
  return true;
};
const refuseAt = (ctx: Ctx, message: string, span: { start: Position; end: Position }): never =>
  ctx.croak(message, span.start, span.end);

const KIND_WORDS: Readonly<Record<string, "procedure" | "function" | "trigger">> = {
  proc: "procedure",
  procedure: "procedure",
  function: "function",
  trigger: "trigger",
};

/** The module kind starting at the cursor (CREATE [OR ALTER] | ALTER PROC | PROCEDURE | FUNCTION | TRIGGER), or undefined. */
export const moduleAhead = (ctx: Ctx): "procedure" | "function" | "trigger" | undefined => {
  const first = ctx.peek();
  let at: number;
  if (isWord(first, "alter")) at = 1;
  else if (isWord(first, "create")) at = isWord(ctx.peekAhead(1), "or") && isWord(ctx.peekAhead(2), "alter") ? 3 : 1;
  else return undefined;
  const kind = ctx.peekAhead(at);
  return kind?.type === "ident" && Object.hasOwn(KIND_WORDS, kind.value) ? KIND_WORDS[kind.value] : undefined;
};

/**
 * Reads the rest of the batch as a body is read (lexed, never parsed): after an
 * error in a module, so `diagnose` resumes at the batch's end, never inside the
 * body. A lexer error on the way is stepped past, as core's `recover()` does
 * (the lexer consumes the character it croaks at), and not reported.
 */
export const drain = (ctx: Ctx): void => {
  for (;;) {
    try {
      if (ctx.eof()) return;
      ctx.next();
    } catch (error) {
      if (!(error instanceof ParseError)) throw error;
    }
  }
};

// --- the rules ---

/** Errors after which the servers read the rest of the batch as statements: not drained. */
const undrained = new WeakSet<ParseError>();

export interface ModuleDeps {
  dataType: (ctx: Ctx) => DataType;
  /** A table's name (tables.ts: at most three parts). */
  tableName: (ctx: Ctx) => string[];
  /** A table type's `( items )` (tables.ts). */
  tableTypeItems: (ctx: Ctx) => TableItem[];
  /** A procedure's or trigger's statements to the batch's end, recovering under `diagnose` (grammar.ts). */
  bodyList: (ctx: Ctx) => Stmt[];
  /** BEGIN…END's statements, the cursor after BEGIN, END consumed (grammar.ts). */
  nestedList: (ctx: Ctx) => Stmt[];
  /** A view's query (select.ts). */
  viewQuery: (ctx: Ctx) => Query;
}

export interface ModuleRules {
  /**
   * A module, the cursor on CREATE or ALTER (`moduleAhead` says which kind). An
   * error that reaches it drains the batch first (a header's, a function
   * body's; a procedure's or trigger's body recovers inside itself under
   * `diagnose`), unless the servers read on (166).
   */
  module(ctx: Ctx): ModuleStmt;
  /** ENABLE or DISABLE TRIGGER, the cursor on ENABLE or DISABLE. */
  enableTrigger(ctx: Ctx): EnableTrigger;
}

const PROCEDURE_OPTIONS = ["recompile", "encryption", "native_compilation", "schemabinding"] as const;
const FUNCTION_OPTIONS = ["encryption", "schemabinding", "native_compilation"] as const;
const TRIGGER_OPTIONS = ["encryption", "native_compilation", "schemabinding"] as const;

export const moduleRules = ({
  dataType,
  tableName,
  tableTypeItems,
  bodyList,
  nestedList,
  viewQuery,
}: ModuleDeps): ModuleRules => {
  /** A module's name: two parts, or three with an empty first (error 166 otherwise, a check made here). */
  const moduleName = (ctx: Ctx, what: string): string[] => {
    const start = ctx.position();
    const out: string[] = [];
    for (;;) {
      if (isPunc(ctx.peek(), ".")) out.push("");
      else {
        if (!isNameToken(ctx.peek())) return expected(ctx, what);
        out.push(nameText(ctx.next()!));
        if (!isPunc(ctx.peek(), ".")) break;
      }
      ctx.next();
    }
    if (out.length > 3 || (out.length === 3 && out[0] !== "")) {
      try {
        ctx.croak("A module's name can't name a database", start, ctx.lastEnd());
      } catch (error) {
        if (error instanceof ParseError) undrained.add(error);
        throw error;
      }
    }
    return out;
  };

  /** One parameter; `fn` for a function's (no VARYING, OUTPUT, DEFAULT or cursor). */
  const parameter = (ctx: Ctx, fn: boolean): Parameter => {
    const start = ctx.position();
    const tok = ctx.peek();
    if (!isVariableName(tok)) return expected(ctx, "a parameter");
    ctx.next();
    eatWord(ctx, "as");
    let type: Parameter["type"];
    let varying = false;
    if (isWord(ctx.peek(), "cursor")) {
      const cursor = ctx.next()!;
      // Error 5306 on the servers (a check, made here).
      if (fn) refuseAt(ctx, "A function's parameter can't be a cursor", cursor.position);
      type = { kind: "cursor" };
      varying = eatWord(ctx, "varying");
    } else type = dataType(ctx);
    let nullable: boolean | undefined;
    if (isWord(ctx.peek(), "null")) {
      ctx.next();
      nullable = true;
    } else if (isWord(ctx.peek(), "not") && isWord(ctx.peekAhead(1), "null")) {
      ctx.next();
      ctx.next();
      nullable = false;
    }
    let value: ArgValue | undefined;
    if (isOp(ctx.peek(), "=")) {
      ctx.next();
      if (fn && isWord(ctx.peek(), "default")) return expected(ctx, "a value");
      value = argValue(ctx);
    }
    let output = false;
    let readonly = false;
    if (isWord(ctx.peek(), "output", "out")) {
      const out = ctx.next()!;
      // Error 181 on the servers (a check, made here).
      if (fn) refuseAt(ctx, "A function's parameter can't be OUTPUT", out.position);
      output = true;
    } else if (eatWord(ctx, "readonly")) readonly = true;
    return {
      name: tok!.value,
      type,
      ...(varying && { varying: true as const }),
      ...(nullable !== undefined && { nullable }),
      ...(value !== undefined && { default: value }),
      ...(output && { output: true as const }),
      ...(readonly && { readonly: true as const }),
      span: ctx.spanFrom(start),
    };
  };

  /** Parameters, checking names are distinct (error 134 on the servers, a check made here). */
  const distinct = (ctx: Ctx, params: Parameter[]): Parameter[] => {
    const seen = new Set<string>();
    for (const p of params) {
      const key = p.name.toLowerCase();
      if (seen.has(key)) refuseAt(ctx, `The parameter ${p.name} is declared twice`, p.span);
      seen.add(key);
    }
    return params;
  };

  /** `WITH option, …`, of the options `allowed` (195 for another, 1039 for one twice: checks made here). */
  const options = (ctx: Ctx, allowed: readonly string[], what: string): ModuleOption[] => {
    const out: ModuleOption[] = [];
    if (!eatWord(ctx, "with")) return out;
    do {
      const start = ctx.position();
      const tok = ctx.peek();
      let option: ModuleOption;
      if (isWord(tok, "execute") && isWord(ctx.peekAhead(1), "as")) {
        ctx.next();
        ctx.next();
        const who = ctx.peek();
        let as: Extract<ModuleOption, { kind: "executeAs" }>["as"];
        if (isWord(who, "caller", "self", "owner")) as = ctx.next()!.value as "caller" | "self" | "owner";
        else if (who?.type === "string" || who?.type === "nstring") {
          ctx.next();
          as = { string: who.value, ...(who.type === "nstring" && { national: true as const }) };
        } else return expected(ctx, "CALLER, SELF, OWNER or a user's name as a string");
        option = { kind: "executeAs", as, span: ctx.spanFrom(start) };
        // 102 on the servers: EXECUTE AS twice.
        if (out.some((o) => o.kind === "executeAs")) refuseAt(ctx, "EXECUTE AS is written once", option.span);
      } else if (isWord(tok, "inline") && allowed.includes("inline")) {
        ctx.next();
        if (!isOp(ctx.peek(), "=")) return expected(ctx, '"="');
        ctx.next();
        const value = ctx.peek();
        if (!isWord(value, "on", "off")) return expected(ctx, "ON or OFF");
        ctx.next();
        option = { kind: "inline", on: value!.value === "on", span: ctx.spanFrom(start) };
      } else if (isWord(tok, "returns", "called") && allowed.includes("returns null on null input")) {
        const words =
          tok!.value === "returns" ? ["returns", "null", "on", "null", "input"] : ["called", "on", "null", "input"];
        for (const w of words) expectWord(ctx, w);
        option = {
          kind: "moduleOption",
          name: tok!.value === "returns" ? "returns null on null input" : "called on null input",
          span: ctx.spanFrom(start),
        };
      } else if (tok?.type === "ident" && !isReserved(tok)) {
        ctx.next();
        if (!allowed.includes(tok.value)) {
          // Errors 195 / 487 on the servers (checks, made here): an option this module doesn't take.
          refuseAt(ctx, `${tok.value.toUpperCase()} isn't an option of ${what}`, tok.position);
        }
        option = { kind: "moduleOption", name: tok.value as "recompile", span: tok.position };
      } else return expected(ctx, "an option");
      const key = option.kind === "moduleOption" ? option.name : option.kind;
      // INLINE may be written twice (both servers accept it; the last one counts).
      if (
        option.kind !== "executeAs" &&
        option.kind !== "inline" &&
        out.some((o) => (o.kind === "moduleOption" ? o.name : o.kind) === key)
      ) {
        // Error 1039 on the servers (a check, made here).
        refuseAt(ctx, "An option is written once", option.span);
      }
      out.push(option);
    } while (eatPunc(ctx, ","));
    return out;
  };

  const has = (opts: ModuleOption[], name: string): ModuleOption | undefined =>
    opts.find((o) => (o.kind === "moduleOption" ? o.name : o.kind) === name);

  /** SCHEMABINDING on a procedure or trigger needs NATIVE_COMPILATION (error 10796, a check made here). */
  const schemabinding = (ctx: Ctx, opts: ModuleOption[]): void => {
    const bound = has(opts, "schemabinding");
    if (bound !== undefined && has(opts, "native_compilation") === undefined) {
      refuseAt(ctx, "SCHEMABINDING here needs NATIVE_COMPILATION", bound.span);
    }
  };

  /** A procedure's or trigger's body: its statements to the batch's end. */
  const statements = (ctx: Ctx, required: boolean): Stmt[] => {
    const head = ctx.peek();
    if (isWord(head, "external") && isWord(ctx.peekAhead(1), "name")) {
      return ctx.croak("CLR modules are not supported yet");
    }
    if (required) {
      // A trigger's body has a statement: `AS`, `AS ;` and `AS ;;` are 102 on both servers.
      let at = 0;
      while (isPunc(ctx.peekAhead(at), ";")) at++;
      if (ctx.peekAhead(at) === null) {
        for (let i = 0; i < at - 1; i++) ctx.next();
        return expected(ctx, "a statement");
      }
    }
    return withinBody(ctx, () => bodyList(ctx));
  };

  /** A function's body: BEGIN…END, or RETURN and a query for an inline one; then an optional `;` and the batch's end. */
  const functionBody = (ctx: Ctx, inline: boolean): Block<Stmt> | ReturnQuery => {
    const start = ctx.position();
    const head = ctx.peek();
    if (isWord(head, "external") && isWord(ctx.peekAhead(1), "name")) {
      return ctx.croak("CLR modules are not supported yet");
    }
    let body: Block<Stmt> | ReturnQuery;
    if (inline) {
      if (!isWord(head, "return")) return expected(ctx, "RETURN");
      ctx.next();
      // `RETURN (WITH …)`: both servers take a WITH-led query in parentheses here (no other query does).
      const withLed = isPunc(ctx.peek(), "(") && isWord(ctx.peekAhead(1), "with");
      if (withLed) ctx.next();
      const query = withinBody(ctx, () => viewQuery(ctx));
      if (withLed && !eatPunc(ctx, ")")) return expected(ctx, '")"');
      body = {
        kind: "returnQuery",
        ...(withLed && { parenthesized: true as const }),
        query,
        span: ctx.spanFrom(start),
      };
    } else {
      // A plain BEGIN…END: BEGIN TRY or BEGIN TRAN isn't a function's body (102 on both servers).
      if (!isWord(head, "begin")) return expected(ctx, "BEGIN");
      if (isWord(ctx.peekAhead(1), "try", "tran", "transaction", "distributed")) {
        return ctx.croak("A function's body is one plain BEGIN…END");
      }
      ctx.next();
      const statements = withinBody(ctx, () => nestedList(ctx));
      body = { kind: "block", statements, span: ctx.spanFrom(start) };
    }
    while (eatPunc(ctx, ";"));
    // 156 on both servers: nothing follows a function's body in its batch.
    if (!ctx.eof()) return expected(ctx, "the end of the batch after the function's body");
    return body;
  };

  const procedure = (ctx: Ctx, start: Position, alter: boolean, orAlter: boolean): ProcedureStmt => {
    const name = moduleName(ctx, "a procedure name");
    let number: string | undefined;
    if (isPunc(ctx.peek(), ";") && ctx.peekAhead(1)?.type === "number") {
      ctx.next();
      number = ctx.next()!.value;
    }
    const parameters: Parameter[] = [];
    if (eatPunc(ctx, "(")) {
      do parameters.push(parameter(ctx, false));
      while (eatPunc(ctx, ","));
      if (!eatPunc(ctx, ")")) expected(ctx, '")"');
    } else if (isVariableName(ctx.peek())) {
      do parameters.push(parameter(ctx, false));
      while (eatPunc(ctx, ","));
    }
    distinct(ctx, parameters);
    const opts = options(ctx, PROCEDURE_OPTIONS, "a procedure");
    schemabinding(ctx, opts);
    let forReplication = false;
    if (eatWord(ctx, "for")) {
      expectWord(ctx, "replication");
      forReplication = true;
    }
    expectWord(ctx, "as");
    const b = statements(ctx, false);
    return {
      kind: alter ? "alterProcedure" : "createProcedure",
      ...(orAlter && { orAlter: true as const }),
      name,
      ...(number !== undefined && { number }),
      parameters,
      options: opts,
      ...(forReplication && { forReplication: true as const }),
      body: b,
      span: ctx.spanFrom(start),
    };
  };

  const func = (ctx: Ctx, start: Position, alter: boolean, orAlter: boolean): FunctionStmt => {
    const nameStart = ctx.position();
    const name = moduleName(ctx, "a function name");
    if (name[name.length - 1]!.startsWith("#")) {
      // Error 1074 on the servers (a check, made here).
      ctx.croak("A function can't be temporary", nameStart, ctx.lastEnd());
    }
    if (!eatPunc(ctx, "(")) expected(ctx, '"("');
    const parameters: Parameter[] = [];
    if (!isPunc(ctx.peek(), ")")) {
      do parameters.push(parameter(ctx, true));
      while (eatPunc(ctx, ","));
    }
    if (!eatPunc(ctx, ")")) expected(ctx, '")"');
    distinct(ctx, parameters);
    expectWord(ctx, "returns");
    let returns: FunctionReturns;
    const tok = ctx.peek();
    if (isWord(tok, "table")) {
      ctx.next();
      returns = { kind: "table" };
    } else if (tok?.type === "variable" && isWord(ctx.peekAhead(1), "table")) {
      ctx.next();
      ctx.next();
      returns = { kind: "tableVariable", variable: tok.value, items: tableTypeItems(ctx) };
    } else returns = { kind: "scalar", type: dataType(ctx) };
    const allowed: string[] =
      returns.kind === "scalar"
        ? [...FUNCTION_OPTIONS, "inline", "returns null on null input"]
        : returns.kind === "table"
          ? ["encryption", "schemabinding"]
          : [...FUNCTION_OPTIONS];
    const opts = options(ctx, allowed, returns.kind === "scalar" ? "a scalar function" : "a table-valued function");
    if (returns.kind === "table") {
      // Error 487 on the servers (a check, made here): an inline function takes no EXECUTE AS.
      const executeAs = has(opts, "executeAs");
      if (executeAs !== undefined) refuseAt(ctx, "An inline function takes no EXECUTE AS", executeAs.span);
    }
    const nulls = opts.filter((o) => o.kind === "moduleOption" && o.name.endsWith("null input"));
    if (
      nulls.length > 1 &&
      nulls[0]!.kind === "moduleOption" &&
      nulls[1]!.kind === "moduleOption" &&
      nulls[0]!.name !== nulls[1]!.name
    ) {
      // Error 1052 on the servers (a check, made here).
      refuseAt(ctx, "RETURNS NULL ON NULL INPUT and CALLED ON NULL INPUT conflict", nulls[1]!.span);
    }
    eatWord(ctx, "as");
    const b = functionBody(ctx, returns.kind === "table");
    return {
      kind: alter ? "alterFunction" : "createFunction",
      ...(orAlter && { orAlter: true as const }),
      name,
      parameters,
      returns,
      options: opts,
      body: b,
      span: ctx.spanFrom(start),
    };
  };

  /** `ON table | DATABASE | ALL SERVER`, the cursor after ON. */
  const target = (ctx: Ctx): TriggerTarget => {
    const tok = ctx.peek();
    if (isWord(tok, "database")) {
      ctx.next();
      return "database";
    }
    if (isWord(tok, "all")) {
      ctx.next();
      expectWord(ctx, "server");
      return "allServer";
    }
    return { kind: "object", name: tableName(ctx) };
  };

  const trigger = (ctx: Ctx, start: Position, alter: boolean, orAlter: boolean): TriggerStmt => {
    const nameStart = ctx.position();
    const name = moduleName(ctx, "a trigger name");
    const nameEnd = ctx.lastEnd();
    expectWord(ctx, "on");
    const on = target(ctx);
    const ddl = on === "database" || on === "allServer";
    if (ddl && name.length > 1) {
      // Error 1094 on the servers (a check, made here).
      ctx.croak("A database or server trigger's name has no schema", nameStart, nameEnd);
    }
    const opts = options(ctx, TRIGGER_OPTIONS, "a trigger");
    schemabinding(ctx, opts);
    let timing: TriggerStmt["timing"];
    if (eatWord(ctx, "for") || eatWord(ctx, "after")) timing = "after";
    else if (isWord(ctx.peek(), "instead")) {
      const instead = ctx.next()!;
      expectWord(ctx, "of");
      // 102 on the servers.
      if (ddl) refuseAt(ctx, "A database or server trigger can't be INSTEAD OF", instead.position);
      timing = "insteadOf";
    } else return expected(ctx, "FOR, AFTER or INSTEAD OF");
    const events: string[] = [];
    do {
      const tok = ctx.peek();
      if (tok?.type !== "ident") return expected(ctx, ddl ? "an event" : "INSERT, UPDATE or DELETE");
      const dml = isWord(tok, "insert", "update", "delete");
      if (ddl && dml) {
        // Error 1098 on the servers (a check, made here).
        refuseAt(ctx, "A database or server trigger fires on DDL events", tok.position);
      }
      if (!ddl && !dml) return expected(ctx, "INSERT, UPDATE or DELETE");
      if (ddl && isReserved(tok)) return expected(ctx, "an event");
      ctx.next();
      const event = tok.value.toLowerCase();
      if (!ddl && events.includes(event)) {
        // Error 1034 on the servers (a check, made here).
        refuseAt(ctx, `${event.toUpperCase()} is written once`, tok.position);
      }
      events.push(event);
    } while (eatPunc(ctx, ","));
    if (isWord(ctx.peek(), "with") && isWord(ctx.peekAhead(1), "append")) {
      // Error 195 on the servers (a check, made here).
      return ctx.croak("WITH APPEND isn't supported by SQL Server");
    }
    let notForReplication = false;
    if (isWord(ctx.peek(), "not")) {
      const not = ctx.next()!;
      expectWord(ctx, "for");
      expectWord(ctx, "replication");
      // Error 195 on the servers (a check, made here).
      if (ddl) refuseAt(ctx, "A database or server trigger takes no NOT FOR REPLICATION", not.position);
      notForReplication = true;
    }
    expectWord(ctx, "as");
    const b = statements(ctx, true);
    return {
      kind: alter ? "alterTrigger" : "createTrigger",
      ...(orAlter && { orAlter: true as const }),
      name,
      target: on,
      timing,
      events,
      ...(notForReplication && { notForReplication: true as const }),
      options: opts,
      body: b,
      span: ctx.spanFrom(start),
    };
  };

  const moduleBody = (ctx: Ctx): ModuleStmt => {
    const start = ctx.position();
    const alter = ctx.next()!.value === "alter";
    let orAlter = false;
    if (!alter && isWord(ctx.peek(), "or")) {
      ctx.next();
      ctx.next();
      orAlter = true;
    }
    const kind = KIND_WORDS[ctx.next()!.value]!;
    if (kind === "procedure") return procedure(ctx, start, alter, orAlter);
    if (kind === "function") return func(ctx, start, alter, orAlter);
    return trigger(ctx, start, alter, orAlter);
  };

  const module = (ctx: Ctx): ModuleStmt => {
    try {
      return moduleBody(ctx);
    } catch (error) {
      if (error instanceof ParseError && !undrained.has(error)) drain(ctx);
      throw error;
    }
  };

  const enableTrigger = (ctx: Ctx): EnableTrigger => {
    const start = ctx.position();
    const enable = ctx.next()!.value === "enable";
    expectWord(ctx, "trigger");
    let triggers: EnableTrigger["triggers"];
    const namesStart = ctx.position();
    if (eatWord(ctx, "all")) triggers = "all";
    else {
      triggers = [];
      do triggers.push(moduleName(ctx, "a trigger name"));
      while (eatPunc(ctx, ","));
    }
    const namesEnd = ctx.lastEnd();
    expectWord(ctx, "on");
    const on = target(ctx);
    if ((on === "database" || on === "allServer") && triggers !== "all" && triggers.some((n) => n.length > 1)) {
      // Error 1094 on the servers (a check, made here).
      ctx.croak("A database or server trigger's name has no schema", namesStart, namesEnd);
    }
    return { kind: "enableTrigger", enable, triggers, target: on, span: ctx.spanFrom(start) };
  };

  return { module, enableTrigger };
};

/** Every node kind the modules add. */
export type ModuleKind = ModuleStmt["kind"] | EnableTrigger["kind"] | ReturnQuery["kind"];
