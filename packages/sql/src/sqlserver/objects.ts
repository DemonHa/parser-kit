// SQL Server DROP statements (T6): the kinds scripts drop before re-creating
// them, as both servers read them (test/sqlserver/objects-rows.ts). T8 adds
// the other kinds here. Unexported until the dialect ships.
//
// - DROP TABLE | VIEW | PROC[EDURE] | FUNCTION | TRIGGER [IF EXISTS] name, …:
//   a table's name has at most three parts (117), a module's at most two, or
//   three with an empty first part (`..p`; a database part is 166); a trigger
//   list may end ON DATABASE or ON ALL SERVER.
// - DROP INDEX [IF EXISTS] item, …: `ix ON table [WITH (…)]`, or the legacy
//   `table.ix` (`schema.table.ix`; 159 without a table, 166 past three parts),
//   each with its own options (ALTER TABLE DROP's, and FILESTREAM_ON).

import { describeFound, type ParseContext, type Span, type Token } from "@parser-kit/core";
import { rawName, type SqlserverTokenType } from "./lexer";
import { RESERVED } from "./server-lists";
import { DROP_INDEX_OPTIONS, type Option, type TableRules } from "./tables";

type Ctx = ParseContext<SqlserverTokenType>;
type Tok = Token<SqlserverTokenType>;

// --- the AST ---

export type ObjectStmt = DropObjects | DropIndex;

/** The kinds `DropObjects` drops. */
export type DropKind = "table" | "view" | "procedure" | "function" | "trigger";

/** `DROP TABLE | VIEW | PROCEDURE | FUNCTION | TRIGGER [IF EXISTS] name, … [ON DATABASE | ON ALL SERVER]`. */
export interface DropObjects {
  kind: "drop";
  object: DropKind;
  /** `PROC` was written for PROCEDURE. */
  proc?: true;
  ifExists?: true;
  /** Each name's parts, `""` for an empty one (`..p`). */
  names: string[][];
  /** A database or server trigger's scope. */
  on?: "database" | "all server";
  span: Span;
}

/** `DROP INDEX [IF EXISTS] item, …`. */
export interface DropIndex {
  kind: "dropIndex";
  ifExists?: true;
  indexes: DropIndexItem[];
  span: Span;
}

/** `ix ON table [WITH (…)]`, or the legacy `table.ix [WITH (…)]` (`dotted`). */
export interface DropIndexItem {
  kind: "dropIndexItem";
  name: string;
  table: string[];
  dotted?: true;
  options: Option[];
  span: Span;
}

// --- tokens ---

const isWord = (tok: Tok | null, ...words: string[]): boolean =>
  tok !== null && tok.type === "ident" && words.includes(tok.value);
const isPunc = (tok: Tok | null, value: string): boolean => tok !== null && tok.type === "punc" && tok.value === value;
const isReserved = (tok: Tok): boolean => tok.type === "ident" && RESERVED.has(tok.value.toUpperCase());
const isNameToken = (tok: Tok | null): boolean =>
  tok !== null && (tok.type === "qident" || (tok.type === "ident" && !isReserved(tok)));
const nameText = (tok: Tok): string => (tok.type === "ident" ? rawName(tok) : tok.value);
const expected = (ctx: Ctx, what: string): never =>
  ctx.croak(`Expected ${what} but found ${describeFound(ctx.peek())}`);
const eatPunc = (ctx: Ctx, value: string): boolean => {
  if (!isPunc(ctx.peek(), value)) return false;
  ctx.next();
  return true;
};
const eatWord = (ctx: Ctx, word: string): boolean => {
  if (!isWord(ctx.peek(), word)) return false;
  ctx.next();
  return true;
};

const KINDS: Readonly<Record<string, DropKind>> = {
  table: "table",
  view: "view",
  procedure: "procedure",
  proc: "procedure",
  function: "function",
  trigger: "trigger",
};

/** DROP kinds the servers read that later slices add (T8 and on). */
const DROP_LATER: readonly string[] = [
  "aggregate",
  "application",
  "assembly",
  "asymmetric",
  "availability",
  "broker",
  "certificate",
  "column",
  "contract",
  "credential",
  "cryptographic",
  "database",
  "default",
  "endpoint",
  "event",
  "external",
  "fulltext",
  "login",
  "master",
  "message",
  "partition",
  "queue",
  "remote",
  "resource",
  "role",
  "route",
  "rule",
  "schema",
  "search",
  "security",
  "selective",
  "sensitivity",
  "sequence",
  "server",
  "service",
  "signature",
  "spatial",
  "statistics",
  "symmetric",
  "synonym",
  "type",
  "user",
  "workload",
  "xml",
];

// --- the rules ---

export interface ObjectRules {
  /** A DROP statement, the cursor on DROP. */
  drop(ctx: Ctx, tables: TableRules): ObjectStmt;
}

export const objectRules = (): ObjectRules => {
  /** A dotted name, `""` for an empty leading or middle part. */
  const parts = (ctx: Ctx, what: string): string[] => {
    const out: string[] = [];
    for (;;) {
      if (isPunc(ctx.peek(), ".")) out.push("");
      else {
        if (!isNameToken(ctx.peek())) return expected(ctx, what);
        out.push(nameText(ctx.next()!));
        if (!isPunc(ctx.peek(), ".")) return out;
      }
      ctx.next();
    }
  };

  /** A module's name: two parts, or three with an empty first (error 166 on the servers otherwise, a check made here). */
  const moduleName = (ctx: Ctx, what: string): string[] => {
    const start = ctx.position();
    const name = parts(ctx, what);
    if (name.length > 3 || (name.length === 3 && name[0] !== "")) {
      ctx.croak("A module's name can't name a database", start, ctx.lastEnd());
    }
    return name;
  };

  const dropIndex = (ctx: Ctx, tables: TableRules, start: ReturnType<Ctx["position"]>): DropIndex => {
    const ifExists = isWord(ctx.peek(), "if") && isWord(ctx.peekAhead(1), "exists");
    if (ifExists) {
      ctx.next();
      ctx.next();
    }
    const indexes: DropIndexItem[] = [];
    do {
      const istart = ctx.position();
      if (isNameToken(ctx.peek()) && isWord(ctx.peekAhead(1), "on")) {
        const name = nameText(ctx.next()!);
        ctx.next();
        const table = tables.tableName(ctx);
        const options = tables.withList(ctx, DROP_INDEX_OPTIONS);
        indexes.push({ kind: "dropIndexItem", name, table, options, span: ctx.spanFrom(istart) });
        continue;
      }
      const name = parts(ctx, "an index name");
      // Errors 159 (no table) and 166 (a database part) on the servers: checks made here.
      if (name.length < 2 || name[name.length - 2] === "") {
        ctx.croak("The legacy DROP INDEX form names the table: table.index", istart, ctx.lastEnd());
      }
      if (name.length > 3) ctx.croak("An index name has at most three parts here", istart, ctx.lastEnd());
      // The legacy form takes no options (102).
      indexes.push({
        kind: "dropIndexItem",
        name: name[name.length - 1]!,
        table: name.slice(0, -1),
        dotted: true,
        options: [],
        span: ctx.spanFrom(istart),
      });
    } while (eatPunc(ctx, ","));
    return { kind: "dropIndex", ...(ifExists && { ifExists: true as const }), indexes, span: ctx.spanFrom(start) };
  };

  const drop = (ctx: Ctx, tables: TableRules): ObjectStmt => {
    const start = ctx.position();
    ctx.next();
    const tok = ctx.peek();
    if (isWord(tok, "index")) {
      ctx.next();
      return dropIndex(ctx, tables, start);
    }
    const object = tok?.type === "ident" && Object.hasOwn(KINDS, tok.value) ? KINDS[tok.value] : undefined;
    if (object === undefined) {
      if (tok?.type === "ident" && DROP_LATER.includes(tok.value)) {
        return ctx.croak(`DROP ${tok.value.toUpperCase()} is not supported yet`);
      }
      return expected(ctx, "TABLE, INDEX, VIEW, PROCEDURE, FUNCTION or TRIGGER");
    }
    const proc = isWord(tok, "proc");
    ctx.next();
    const ifExists = isWord(ctx.peek(), "if") && isWord(ctx.peekAhead(1), "exists");
    if (ifExists) {
      ctx.next();
      ctx.next();
    }
    const what = `a ${object === "procedure" ? "procedure" : object} name`;
    const names: string[][] = [];
    do names.push(object === "table" ? tables.tableName(ctx) : moduleName(ctx, what));
    while (eatPunc(ctx, ","));
    let on: DropObjects["on"];
    if (object === "trigger" && eatWord(ctx, "on")) {
      if (eatWord(ctx, "database")) on = "database";
      else if (eatWord(ctx, "all")) {
        if (!eatWord(ctx, "server")) expected(ctx, "SERVER");
        on = "all server";
      } else expected(ctx, "DATABASE or ALL SERVER");
    }
    return {
      kind: "drop",
      object,
      ...(proc && { proc: true as const }),
      ...(ifExists && { ifExists: true as const }),
      names,
      ...(on !== undefined && { on }),
      span: ctx.spanFrom(start),
    };
  };

  return { drop };
};

/** Every node kind the DROP statements add. */
export type ObjectKind = ObjectStmt["kind"] | DropIndexItem["kind"];
