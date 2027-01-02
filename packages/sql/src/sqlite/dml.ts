// SQLite's DML and triggers (L6): INSERT and REPLACE (conflict forms, DEFAULT
// VALUES, an AS alias, a column list, a query source, upsert chains,
// RETURNING), UPDATE (OR, AS, INDEXED BY / NOT INDEXED, SET with row-value
// items, FROM, WHERE, RETURNING), DELETE, each after an optional WITH, and
// CREATE TRIGGER with its body steps. After SQLite 3.55's `parse.y` (3.39
// accepted too: what either engine accepts parses). grammar.ts builds it over
// the expression and query rules.
//
// A trigger body step is read by the same readers in trigger mode, which
// refuse what `trigger_cmd` refuses (DEFAULT VALUES, WITH before INSERT,
// UPDATE or DELETE, RETURNING after UPDATE or DELETE) and raise the body's
// checks.
//
// The upsert's ON after INSERT … SELECT … FROM needs no rule here: select.ts's
// FROM reader takes an ON after an item as the join's, as SQLite's LALR parser
// does (`from t on conflict do nothing` fails at DO), so an upsert follows a
// query only after a WHERE, GROUP BY, HAVING, WINDOW, ORDER BY or LIMIT, an
// item's ON or USING, or no FROM at all.
//
// Checks raised from parser actions, mirrored with SQLite's timing (pending
// checks, raised once the token after the reduction is read):
//
// - `N columns assigned M values`: a SET item `(a, …) = e` whose right side
//   isn't a subquery (a subquery is counted at code generation), as the item
//   is reduced (sqlite3ExprListAppendVector); overriding.
// - In a trigger body: INDEXED BY / NOT INDEXED on UPDATE or DELETE (the
//   `tridxby` reduction; overriding), RETURNING on INSERT (`sqlite3AddReturning`;
//   overriding), and, as the step is reduced at its `;`, a qualified target
//   and NULLS in the first upsert's target (both yield to an earlier message
//   on that token).
// - CREATE TEMP TRIGGER with a qualified name (`sqlite3BeginTrigger`, once
//   BEGIN is read; overriding), and `trigger cannot use variables`
//   (`sqlite3FinishTrigger`, at the end; overriding), an end-of-statement rule
//   the tokens alone decide and nothing defers (L4's precedent): any
//   parameter that got a number counts, as in CREATE VIEW.
//
// The rules never backtrack: every decision peeks.

import type { Position, Span } from "@parser-kit/core";
import type { Expr, OrderItem, QualifiedName, Quote } from "./grammar";
import type { NamePosition } from "./keywords";
import { quoteOf } from "./lexer";
import type { From, Queries, Query, SelectItem, With } from "./select";
import { startsQuery } from "./select";
import type { ConflictAction, Name } from "./tables";
import {
  type Ctx,
  eatPunc,
  eatWord,
  expected,
  expectPunc,
  expectWord,
  isOp,
  isPunc,
  isWord,
  nameAt,
  nameText,
  type Tok,
} from "./tokens";

// --- the AST ---

export interface Insert {
  kind: "insert";
  with?: With;
  /** INSERT, or REPLACE (which takes no OR). */
  verb: "insert" | "replace";
  or?: ConflictAction;
  /** One or two parts. */
  table: QualifiedName;
  /** `AS name` (AS is required). */
  alias?: Name;
  columns?: Name[];
  source: { kind: "defaultValues" } | Query;
  upsert?: Upsert[];
  returning?: SelectItem[];
  span: Span;
}

/** `ON CONFLICT [(target) [WHERE …]] DO NOTHING | DO UPDATE SET … [WHERE …]`. */
export interface Upsert {
  target?: { columns: OrderItem[]; where?: Expr };
  action: { kind: "nothing" } | { kind: "update"; set: Assignment[]; where?: Expr };
  span: Span;
}

/** A SET item: `a = e`, or `(a, …) = e` with `list` (kept for one column too). `==` is kept. */
export interface Assignment {
  columns: Name[];
  list?: true;
  op?: "==";
  value: Expr;
  span: Span;
}

export type Indexed = { by: Name } | { not: true };

export interface Update {
  kind: "update";
  with?: With;
  or?: ConflictAction;
  table: QualifiedName;
  alias?: Name;
  indexed?: Indexed;
  set: Assignment[];
  from?: From;
  where?: Expr;
  returning?: SelectItem[];
  span: Span;
}

export interface Delete {
  kind: "delete";
  with?: With;
  table: QualifiedName;
  alias?: Name;
  indexed?: Indexed;
  where?: Expr;
  returning?: SelectItem[];
  span: Span;
}

/** A trigger body step: a query, or an INSERT, UPDATE or DELETE read in trigger mode. */
export type TriggerStep = Insert | Update | Delete | { kind: "select"; query: Query; span: Span };

export interface CreateTrigger {
  kind: "createTrigger";
  /** TEMP or TEMPORARY, as written. */
  temp?: "temp" | "temporary";
  ifNotExists?: true;
  name: QualifiedName;
  /** BEFORE, AFTER or INSTEAD OF; none when left out. */
  timing?: "before" | "after" | "instead of";
  event: { kind: "insert" | "delete" } | { kind: "update"; columns?: Name[] };
  table: QualifiedName;
  forEachRow?: true;
  when?: Expr;
  body: TriggerStep[];
  span: Span;
}

export type DmlStmt = Insert | Update | Delete | CreateTrigger;
export type DmlKind = DmlStmt["kind"];

const DML_KINDS: ReadonlySet<string> = new Set(["insert", "update", "delete", "createTrigger"]);
/** Whether a statement is one of L6's. */
export const isDmlStmt = (stmt: { kind: string }): stmt is DmlStmt => DML_KINDS.has(stmt.kind);

/** The words that start an INSERT, UPDATE or DELETE (also after WITH). */
export const DML_WORDS: ReadonlySet<string> = new Set(["insert", "replace", "update", "delete"]);

// --- what the expression and query grammars lend ---

export interface DmlKit {
  expr(ctx: Ctx): Expr;
  orderItem(ctx: Ctx): OrderItem;
  pend(ctx: Ctx, message: string, span: Span, overrides?: boolean): void;
  numberedParameters(ctx: Ctx): number;
  /** At the end of input in a trigger body: the virtual `;` ends the step, so its pending checks fire first. */
  endStepAtEnd(ctx: Ctx): void;
  queries: Queries;
}

export interface Dml {
  /** An INSERT, REPLACE, UPDATE or DELETE, the cursor on its first word, with the WITH read before it. */
  statement(ctx: Ctx, w?: With): Insert | Update | Delete;
  /** CREATE TRIGGER, the cursor on TRIGGER, CREATE (and TEMP) read from `start`. */
  createTrigger(ctx: Ctx, start: Position, temp: "temp" | "temporary" | undefined): CreateTrigger;
}

const CONFLICT_ACTIONS: readonly ConflictAction[] = ["rollback", "abort", "replace", "fail", "ignore"];
const QUALIFIED_IN_TRIGGER =
  "qualified table names are not allowed on INSERT, UPDATE, and DELETE statements within triggers";

const spanFrom = (start: Position, ctx: Ctx): Span => ({ start, end: ctx.lastEnd() });
const quoteOfToken = (tok: Tok): Quote | undefined => (tok.type === "string" ? "'" : quoteOf(tok));
const nameOf = (tok: Tok): Name => {
  const quote = quoteOfToken(tok);
  return quote === undefined ? { name: nameText(tok) } : { name: nameText(tok), quote };
};
const qualified = (parts: Name[]): QualifiedName =>
  parts.some((p) => p.quote !== undefined)
    ? { parts: parts.map((p) => p.name), quotes: parts.map((p) => p.quote ?? null) }
    : { parts: parts.map((p) => p.name) };

/** How many values a SET right side gives at parse time: a row value's size, else 1. */
const termsOf = (e: Expr): number => (e.kind === "row" ? e.items.length : 1);

export const buildDml = (kit: DmlKit): Dml => {
  const { expr, orderItem, pend, queries } = kit;

  const nm = (ctx: Ctx, position: NamePosition, what = "a name"): Name => {
    const tok = ctx.peek();
    if (tok === null || !(tok.type === "string" || nameAt(ctx, position))) return expected(ctx, what);
    ctx.next();
    return nameOf(tok);
  };
  /** `nm [. nm]`, the first part in `position`. */
  const fullname = (ctx: Ctx, position: NamePosition = "column", what = "a table name"): QualifiedName => {
    const parts = [nm(ctx, position, what)];
    if (eatPunc(ctx, ".")) parts.push(nm(ctx, "column", what));
    return qualified(parts);
  };
  /** `idlist`: plain names, the cursor on `(`; `located` (INSERT's) gives each its span. */
  const idlist = (ctx: Ctx, located = false): Name[] => {
    expectPunc(ctx, "(");
    const names: Name[] = [];
    do {
      const at = ctx.position();
      const name = nm(ctx, "column", "a column name");
      names.push(located ? { ...name, span: spanFrom(at, ctx) } : name);
    } while (eatPunc(ctx, ","));
    expectPunc(ctx, ")");
    return names;
  };
  const conflict = (ctx: Ctx): ConflictAction | undefined => {
    if (!eatWord(ctx, "or")) return undefined;
    const tok = ctx.peek();
    if (!isWord(tok, ...CONFLICT_ACTIONS)) return expected(ctx, "ROLLBACK, ABORT, REPLACE, FAIL or IGNORE");
    ctx.next();
    return tok.value as ConflictAction;
  };
  /** `AS nm`, the only alias form DML takes. */
  /** `AS nm`, with where the name was written. */
  const asAlias = (ctx: Ctx): Name | undefined => {
    if (!eatWord(ctx, "as")) return undefined;
    const at = ctx.position();
    return { ...nm(ctx, "column", "an alias"), span: spanFrom(at, ctx) };
  };
  /** A DML target: `fullname`, with where it was written. */
  const target = (ctx: Ctx): QualifiedName => {
    const at = ctx.position();
    return { ...fullname(ctx), span: spanFrom(at, ctx) };
  };
  const indexed = (ctx: Ctx): Indexed | undefined => {
    if (eatWord(ctx, "indexed")) {
      expectWord(ctx, "by");
      return { by: nm(ctx, "column", "an index name") };
    }
    if (isWord(ctx.peek(), "not")) {
      ctx.next();
      expectWord(ctx, "indexed");
      return { not: true };
    }
    return undefined;
  };
  const returning = (ctx: Ctx): SelectItem[] | undefined => {
    if (!eatWord(ctx, "returning")) return undefined;
    const items = [queries.selectItem(ctx)];
    while (eatPunc(ctx, ",")) items.push(queries.selectItem(ctx));
    return items;
  };

  const assignment = (ctx: Ctx): Assignment => {
    const start = ctx.position();
    const list = isPunc(ctx.peek(), "(");
    const columns = list ? idlist(ctx) : [nm(ctx, "column", "a column name")];
    const eq = ctx.peek();
    if (!isOp(eq, "=", "==")) return expected(ctx, '"="');
    ctx.next();
    const value = expr(ctx);
    const item: Assignment = {
      columns,
      ...(list && { list: true as const }),
      ...(eq.value === "==" && { op: "==" as const }),
      value,
      span: spanFrom(start, ctx),
    };
    // sqlite3ExprListAppendVector, as the item is reduced: a subquery is counted at code generation.
    if (list && value.kind !== "subquery" && termsOf(value) !== columns.length) {
      pend(ctx, `${columns.length} columns assigned ${termsOf(value)} values`, item.span, true);
    }
    return item;
  };
  const setList = (ctx: Ctx): Assignment[] => {
    expectWord(ctx, "set");
    const items = [assignment(ctx)];
    while (eatPunc(ctx, ",")) items.push(assignment(ctx));
    return items;
  };
  const where = (ctx: Ctx): Expr | undefined => (eatWord(ctx, "where") ? expr(ctx) : undefined);

  const upsert = (ctx: Ctx): Upsert => {
    const start = ctx.position();
    expectWord(ctx, "on");
    expectWord(ctx, "conflict");
    let target: Upsert["target"];
    if (eatPunc(ctx, "(")) {
      const columns = [orderItem(ctx)];
      while (eatPunc(ctx, ",")) columns.push(orderItem(ctx));
      expectPunc(ctx, ")");
      const w = where(ctx);
      target = { columns, ...(w !== undefined && { where: w }) };
    }
    expectWord(ctx, "do");
    let action: Upsert["action"];
    if (eatWord(ctx, "nothing")) action = { kind: "nothing" };
    else if (isWord(ctx.peek(), "update")) {
      ctx.next();
      const set = setList(ctx);
      const w = where(ctx);
      action = { kind: "update", set, ...(w !== undefined && { where: w }) };
    } else return expected(ctx, "NOTHING or UPDATE");
    return { ...(target !== undefined && { target }), action, span: spanFrom(start, ctx) };
  };

  const insert = (ctx: Ctx, start: Position, w: With | undefined, trigger: boolean): Insert => {
    let verb: Insert["verb"] = "insert";
    let or: ConflictAction | undefined;
    if (eatWord(ctx, "replace")) verb = "replace";
    else {
      expectWord(ctx, "insert");
      or = conflict(ctx);
    }
    expectWord(ctx, "into");
    const table = target(ctx);
    const alias = asAlias(ctx);
    const columns = isPunc(ctx.peek(), "(") ? idlist(ctx, true) : undefined;
    let source: Insert["source"];
    if (!trigger && isWord(ctx.peek(), "default")) {
      ctx.next();
      expectWord(ctx, "values");
      source = { kind: "defaultValues" };
    } else if (startsQuery(ctx.peek())) source = queries.query(ctx);
    else return expected(ctx, trigger ? "SELECT, VALUES or WITH" : "SELECT, VALUES, WITH or DEFAULT VALUES");
    let ups: Upsert[] | undefined;
    if (source.kind === "query") {
      while (isWord(ctx.peek(), "on")) {
        const u = upsert(ctx);
        (ups ??= []).push(u);
        if (u.target === undefined) break;
      }
    }
    const ret = returning(ctx);
    const stmt: Insert = {
      kind: "insert",
      ...(w !== undefined && { with: w }),
      verb,
      ...(or !== undefined && { or }),
      table,
      ...(alias !== undefined && { alias }),
      ...(columns !== undefined && { columns }),
      source,
      ...(ups !== undefined && { upsert: ups }),
      ...(ret !== undefined && { returning: ret }),
      span: spanFrom(start, ctx),
    };
    if (trigger && ret !== undefined) pend(ctx, "cannot use RETURNING in a trigger", stmt.span, true);
    return stmt;
  };

  const update = (ctx: Ctx, start: Position, w: With | undefined, trigger: boolean): Update => {
    expectWord(ctx, "update");
    const or = conflict(ctx);
    const table = target(ctx);
    const alias = asAlias(ctx);
    const idxStart = ctx.position();
    const idx = indexed(ctx);
    if (trigger && idx !== undefined) pend(ctx, indexedInTrigger(idx), spanFrom(idxStart, ctx), true);
    const set = setList(ctx);
    const from = eatWord(ctx, "from") ? queries.from(ctx) : undefined;
    const wh = where(ctx);
    const ret = trigger ? undefined : returning(ctx);
    return {
      kind: "update",
      ...(w !== undefined && { with: w }),
      ...(or !== undefined && { or }),
      table,
      ...(alias !== undefined && { alias }),
      ...(idx !== undefined && { indexed: idx }),
      set,
      ...(from !== undefined && { from }),
      ...(wh !== undefined && { where: wh }),
      ...(ret !== undefined && { returning: ret }),
      span: spanFrom(start, ctx),
    };
  };

  const del = (ctx: Ctx, start: Position, w: With | undefined, trigger: boolean): Delete => {
    expectWord(ctx, "delete");
    expectWord(ctx, "from");
    const table = target(ctx);
    const alias = asAlias(ctx);
    const idxStart = ctx.position();
    const idx = indexed(ctx);
    if (trigger && idx !== undefined) pend(ctx, indexedInTrigger(idx), spanFrom(idxStart, ctx), true);
    const wh = where(ctx);
    const ret = trigger ? undefined : returning(ctx);
    return {
      kind: "delete",
      ...(w !== undefined && { with: w }),
      table,
      ...(alias !== undefined && { alias }),
      ...(idx !== undefined && { indexed: idx }),
      ...(wh !== undefined && { where: wh }),
      ...(ret !== undefined && { returning: ret }),
      span: spanFrom(start, ctx),
    };
  };

  const dml = (ctx: Ctx, start: Position, w: With | undefined, trigger: boolean): Insert | Update | Delete => {
    const tok = ctx.peek();
    if (isWord(tok, "insert", "replace")) return insert(ctx, start, w, trigger);
    if (isWord(tok, "update")) return update(ctx, start, w, trigger);
    if (isWord(tok, "delete")) return del(ctx, start, w, trigger);
    return expected(ctx, "INSERT, REPLACE, UPDATE or DELETE");
  };

  /** One body step, the cursor on its first word; its step checks are raised at its `;`. */
  const step = (ctx: Ctx): TriggerStep => {
    const start = ctx.position();
    const tok = ctx.peek();
    if (startsQuery(tok)) return { kind: "select", query: queries.query(ctx), span: spanFrom(start, ctx) };
    if (tok === null || tok.type !== "ident" || !DML_WORDS.has(tok.value)) {
      return expected(ctx, "SELECT, VALUES, WITH, INSERT, REPLACE, UPDATE or DELETE");
    }
    const s = dml(ctx, start, undefined, true);
    // sqlite3Trigger{Insert,Update,Delete}Step, as the step is reduced at its `;`: they yield to an earlier error.
    if (s.table.parts.length > 1) pend(ctx, QUALIFIED_IN_TRIGGER, s.span);
    else if (s.kind === "insert") {
      const nulls = s.upsert?.[0]?.target?.columns.find((c) => c.nulls !== undefined)?.nulls;
      if (nulls !== undefined) pend(ctx, `unsupported use of NULLS ${nulls.toUpperCase()}`, s.span);
    }
    return s;
  };

  const createTrigger = (ctx: Ctx, start: Position, temp: "temp" | "temporary" | undefined): CreateTrigger => {
    const params = kit.numberedParameters(ctx);
    expectWord(ctx, "trigger");
    let ifNotExists = false;
    if (isWord(ctx.peek(), "if")) {
      ctx.next();
      expectWord(ctx, "not");
      expectWord(ctx, "exists");
      ifNotExists = true;
    }
    // After IF NOT EXISTS the name is an `nm` (IF is a name there); right after TRIGGER it is not (`head`).
    const name = fullname(ctx, ifNotExists ? "column" : "head", "a trigger name");
    let timing: CreateTrigger["timing"];
    if (eatWord(ctx, "before")) timing = "before";
    else if (eatWord(ctx, "after")) timing = "after";
    else if (eatWord(ctx, "instead")) {
      expectWord(ctx, "of");
      timing = "instead of";
    }
    let event: CreateTrigger["event"];
    const ev = ctx.peek();
    if (isWord(ev, "insert", "delete")) {
      ctx.next();
      event = { kind: ev.value as "insert" | "delete" };
    } else if (isWord(ev, "update")) {
      ctx.next();
      event = eatWord(ctx, "of") ? { kind: "update", columns: idListBare(ctx) } : { kind: "update" };
    } else return expected(ctx, "DELETE, INSERT or UPDATE");
    expectWord(ctx, "on");
    const table = fullname(ctx);
    let forEachRow = false;
    if (eatWord(ctx, "for")) {
      expectWord(ctx, "each");
      expectWord(ctx, "row");
      forEachRow = true;
    }
    const when = eatWord(ctx, "when") ? expr(ctx) : undefined;
    // sqlite3BeginTrigger, as the header is reduced once BEGIN is read, before it looks the table up.
    if (temp !== undefined && name.parts.length > 1) {
      pend(ctx, "temporary trigger may not have qualified name", spanFrom(start, ctx), true);
    }
    expectWord(ctx, "begin");
    const body: TriggerStep[] = [];
    do {
      body.push(step(ctx));
      kit.endStepAtEnd(ctx);
      expectPunc(ctx, ";");
    } while (!isWord(ctx.peek(), "end"));
    ctx.next();
    const stmt: CreateTrigger = {
      kind: "createTrigger",
      ...(temp !== undefined && { temp }),
      ...(ifNotExists && { ifNotExists: true as const }),
      name,
      ...(timing !== undefined && { timing }),
      event,
      table,
      ...(forEachRow && { forEachRow: true as const }),
      ...(when !== undefined && { when }),
      body,
      span: spanFrom(start, ctx),
    };
    // sqlite3FinishTrigger, at the end: any parameter that got a number.
    if (kit.numberedParameters(ctx) > params) pend(ctx, "trigger cannot use variables", stmt.span, true);
    return stmt;
  };

  /** UPDATE OF's column names (`idlist` without parentheses). */
  const idListBare = (ctx: Ctx): Name[] => {
    const names = [nm(ctx, "column", "a column name")];
    while (eatPunc(ctx, ",")) names.push(nm(ctx, "column", "a column name"));
    return names;
  };

  return {
    statement: (ctx, w) => dml(ctx, w?.span.start ?? ctx.position(), w, false),
    createTrigger,
  };
};

const indexedInTrigger = (idx: Indexed): string =>
  `the ${"by" in idx ? "INDEXED BY" : "NOT INDEXED"} clause is not allowed on UPDATE or DELETE statements within triggers`;
