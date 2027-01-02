// MySQL's DML statements: INSERT and REPLACE, UPDATE, DELETE, LOAD DATA and
// LOAD XML, DO and CALL. Built by `grammar.ts` over its expression rules and
// `select.ts`'s query and table-reference readers.
//
// The parser accepts a text exactly when either server's grammar takes it
// (8.4 or 8.0): what MySQL refuses after parsing (a row of the wrong width, an
// unknown column, ORDER BY on a multi-table UPDATE) parses. Spellings the
// digest keeps are kept as written (INTO, VALUE, `:=`, AS, option lists in
// source order, `t.*` targets, LINES or ROWS, FIELDS or COLUMNS), so the
// printer gives them back; CHARSET folds to CHARACTER SET and a character set
// written as a string to its name, as the digest check's declared rewrites
// already fold them. A function word (COUNT, NOW, …) touching `(` is MySQL's
// function token, never a name, so it can't name a table, a row alias or a
// procedure followed by `(`.

import type { Span } from "@parser-kit/core";
import type { Expr } from "./grammar";
import {
  type Alias,
  type DefaultKeyword,
  type ExportOption,
  type Query,
  type QueryRules,
  readPartitions,
  readPlainString,
  type SelectItem,
  type TableRef,
  tableBeforeParen as tableBefore,
  type With,
} from "./select";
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
  nameBeforeParen as nameBefore,
  readCharsetName,
  readIdentSys,
  readName,
  readPartAfterDot,
  type Tok,
} from "./tokens";

const word = (tok: Tok | null, ...words: string[]): boolean => isWord(tok, ...words);
const punc = (tok: Tok | null, value: string): boolean => isPunc(tok, value);

// --- the AST ---

/** `column = value` in SET and ON DUPLICATE KEY UPDATE: `a`, `t.a` or `db.t.a`. */
export interface Assignment {
  column: string[];
  /** Written `:=` rather than `=`. */
  assign?: ":=";
  value: Expr | DefaultKeyword;
  span: Span;
}

/** `INSERT … VALUES (…), …` or `VALUE (…)`: rows of any width, `()` included. */
export interface InsertValues {
  kind: "insertValues";
  keyword: "values" | "value";
  rows: { items: (Expr | DefaultKeyword)[]; span: Span }[];
  span: Span;
}

/** `INSERT … SET a = 1, …`. */
export interface InsertSet {
  kind: "insertSet";
  assignments: Assignment[];
  span: Span;
}

/**
 * `INSERT` or (`replace`) `REPLACE`. A `VALUES ROW(…)` source is a query (its body a `values`
 * node); a row alias follows only VALUES or SET, and ON DUPLICATE KEY UPDATE only INSERT.
 */
export interface Insert {
  kind: "insert";
  replace?: true;
  /** LOW_PRIORITY, DELAYED or HIGH_PRIORITY, then IGNORE, as written (lower case). */
  options: string[];
  /** Written with INTO. */
  into?: true;
  table: string[];
  partitions?: string[];
  /** The column list, `[]` for `()`. */
  columns?: string[][];
  source: InsertValues | InsertSet | Query;
  /** `AS name [(columns)]` after VALUES or SET. */
  alias?: { name: string; columns?: string[] };
  onDuplicate?: Assignment[];
  /** `table` and `columns[i]` are where those were written (`columns` with a non-empty list only). */
  span: Span & { table?: Span; columns?: Span[] };
}

/** `[WITH …] UPDATE [LOW_PRIORITY] [IGNORE] refs SET … [WHERE] [ORDER BY] [LIMIT n]`. */
export interface Update {
  kind: "update";
  with?: With;
  options: string[];
  tables: TableRef[];
  set: Assignment[];
  where?: Expr;
  orderBy?: { expr: Expr; dir?: "asc" | "desc" }[];
  limit?: Expr;
  span: Span;
}

/** A multi-table DELETE's target: `t`, `db.t`, with `.*` or without. */
export interface DeleteTarget {
  name: string[];
  star?: true;
  /** `name` is where the name was written, without `.*`. */
  span: Span & { name?: Span };
}

/** `DELETE … FROM t [[AS] alias] [PARTITION (…)]`, which takes ORDER BY and LIMIT. */
export interface DeleteSingle {
  kind: "single";
  table: string[];
  alias?: Alias;
  partitions?: string[];
  /** From the table to its alias or PARTITION list; `table` is where the table was written. */
  span?: Span & { table?: Span };
}

/** `DELETE … targets FROM refs` or (`using`) `DELETE … FROM targets USING refs`. */
export interface DeleteMulti {
  kind: "multi";
  using?: true;
  targets: DeleteTarget[];
  tables: TableRef[];
}

export interface Delete {
  kind: "delete";
  with?: With;
  /** LOW_PRIORITY, QUICK and IGNORE, in any order and repeated, as written (lower case). */
  options: string[];
  from: DeleteSingle | DeleteMulti;
  where?: Expr;
  orderBy?: { expr: Expr; dir?: "asc" | "desc" }[];
  limit?: Expr;
  span: Span;
}

/** A LOAD DATA column: a column (`a`, `t.a`, `db.t.a`) or a user variable. */
export type LoadColumn = { kind: "column"; name: string[]; span: Span } | Extract<Expr, { kind: "userVar" }>;

/** `LOAD {DATA | XML} …`: the clauses in MySQL's order, each once. */
export interface LoadData {
  kind: "loadData";
  format: "data" | "xml";
  priority?: "low_priority" | "concurrent";
  local?: true;
  /** `INFILE`, or the bulk-load `FROM INFILE | URL | S3` (S3 on 8.4 only). */
  source: "infile" | "from infile" | "from url" | "from s3";
  file: string;
  /** The bulk load's `COUNT n`. */
  count?: string;
  /** `IN PRIMARY KEY ORDER`. */
  primaryKeyOrder?: true;
  duplicates?: "replace" | "ignore";
  table: string[];
  partitions?: string[];
  charset?: string;
  rowsIdentifiedBy?: ExportOption["value"];
  fields?: { keyword: "fields" | "columns"; options: ExportOption[] };
  lines?: ExportOption[];
  ignore?: { count: string; unit: "lines" | "rows" };
  /** The column list, `[]` for `()`. */
  columns?: LoadColumn[];
  set?: Assignment[];
  /** 8.4: `PARALLEL = n`. */
  parallel?: string;
  /** 8.4: `MEMORY = size`, a whole number or (`name`) MySQL's IDENT_sys (`1G`, `` `1G` ``). */
  memory?: { value: string; name?: true };
  /** `ALGORITHM = BULK`. */
  bulk?: true;
  span: Span;
}

/** `DO items`: SELECT's item list, without options. */
export interface Do {
  kind: "do";
  items: SelectItem[];
  span: Span;
}

/** `CALL p` or `CALL p(args)`: `args` is absent without parentheses (the digest keeps the difference). */
export interface CallProcedure {
  kind: "callProcedure";
  name: string[];
  args?: Expr[];
  span: Span;
}

export type DmlStmt = Insert | Update | Delete | LoadData | Do | CallProcedure;

// --- the rules ---

export interface DmlBase {
  /** A whole expression, read directly. */
  readExpr: (ctx: Ctx) => Expr;
  /** A literal at the cursor (a string, hex or bit string, …), or null. */
  literal: (ctx: Ctx) => Expr | null;
  queries: QueryRules;
  /**
   * Whether a name token followed by `(` is MySQL's function token rather than a name: a function
   * word touching `(` (or spaced by whitespace alone under IGNORE_SPACE).
   */
  functionSymbol: (name: Tok, next: Tok | null) => boolean;
}

export interface DmlRules {
  /** Whether a DML statement starts at the cursor (WITH aside). */
  starts: (ctx: Ctx) => boolean;
  /** A DML statement, the cursor on its first word. */
  statement: (ctx: Ctx) => DmlStmt;
  /** UPDATE or DELETE after a statement's WITH. */
  afterWith: (ctx: Ctx, start: Span["start"], withClause: With) => DmlStmt;
}

const MAX_ULONGLONG = 2n ** 64n - 1n;

export const dmlRules = (base: DmlBase): DmlRules => {
  const q = base.queries;
  const expr = base.readExpr;

  const nameBeforeParen = (ctx: Ctx, what: string): string => nameBefore(ctx, base.functionSymbol, what);
  const tableBeforeParen = (ctx: Ctx): string[] => tableBefore(ctx, base.functionSymbol);

  /** A column: `a`, `t.a` or `db.t.a` (MySQL's simple_ident_nospvar). */
  const readColumn = (ctx: Ctx): string[] => {
    const parts = [readName(ctx, "a column name")];
    for (let i = 0; i < 2 && eatPunc(ctx, "."); i++) parts.push(readPartAfterDot(ctx));
    return parts;
  };

  /** A value that may be DEFAULT (not `DEFAULT(col)`, which is an expression). */
  const valueOrDefault = (ctx: Ctx): Expr | DefaultKeyword => {
    const tok = ctx.peek();
    if (word(tok, "default") && !punc(ctx.peekAhead(1), "(")) {
      ctx.next();
      return { kind: "default", span: tok!.position };
    }
    return expr(ctx);
  };

  const assignments = (ctx: Ctx): Assignment[] => {
    const list: Assignment[] = [];
    do {
      const start = ctx.position();
      const column = readColumn(ctx);
      const tok = ctx.peek();
      let assign: ":=" | undefined;
      if (isOp(tok, ":=")) {
        ctx.next();
        assign = ":=";
      } else if (isOp(tok, "=")) ctx.next();
      else return expected(ctx, '"=" or ":="');
      const value = valueOrDefault(ctx);
      list.push({ column, ...(assign && { assign }), value, span: ctx.spanFrom(start) });
    } while (eatPunc(ctx, ","));
    return list;
  };

  const orderBy = (ctx: Ctx): Update["orderBy"] => {
    if (!(word(ctx.peek(), "order") && word(ctx.peekAhead(1), "by"))) return undefined;
    ctx.next();
    ctx.next();
    return q.orderItems(ctx);
  };

  const whole = (ctx: Ctx, what: string): string => {
    const tok = ctx.peek();
    if (tok?.type !== "number" || !/^\d+$/.test(tok.value) || BigInt(tok.value) > MAX_ULONGLONG) {
      return expected(ctx, what);
    }
    return ctx.next()!.value;
  };

  // --- INSERT and REPLACE ---

  /** Whether `(` at the cursor opens a query rather than a column list. */
  const parenQuery = (ctx: Ctx): boolean => {
    const next = ctx.peekAhead(1);
    return word(next, "select", "with", "table", "values") || punc(next, "(");
  };
  const startsQuery = (ctx: Ctx): boolean =>
    word(ctx.peek(), "select", "with", "table") ||
    (word(ctx.peek(), "values") && word(ctx.peekAhead(1), "row")) ||
    punc(ctx.peek(), "(");

  const insertValues = (ctx: Ctx): InsertValues => {
    const start = ctx.position();
    const keyword = ctx.next()!.value as "values" | "value";
    const rows: InsertValues["rows"] = [];
    do {
      const at = ctx.position();
      expectPunc(ctx, "(");
      const items: (Expr | DefaultKeyword)[] = [];
      if (!punc(ctx.peek(), ")")) {
        do items.push(valueOrDefault(ctx));
        while (eatPunc(ctx, ","));
      }
      expectPunc(ctx, ")");
      rows.push({ items, span: ctx.spanFrom(at) });
    } while (eatPunc(ctx, ","));
    return { kind: "insertValues", keyword, rows, span: ctx.spanFrom(start) };
  };

  const readInsert = (ctx: Ctx): Insert => {
    const start = ctx.position();
    const replace = ctx.next()!.value === "replace";
    const options: string[] = [];
    const priorities = replace ? ["low_priority", "delayed"] : ["low_priority", "delayed", "high_priority"];
    if (word(ctx.peek(), ...priorities)) options.push(ctx.next()!.value);
    if (!replace && word(ctx.peek(), "ignore")) options.push(ctx.next()!.value);
    const node: Omit<Insert, "span" | "source"> = { kind: "insert", options, table: [] };
    if (replace) node.replace = true;
    if (eatWord(ctx, "into")) node.into = true;
    const tableStart = ctx.position();
    node.table = tableBeforeParen(ctx);
    const tableSpan = ctx.spanFrom(tableStart);
    if (eatWord(ctx, "partition")) node.partitions = readPartitions(ctx);
    const columnSpans: Span[] = [];
    if (punc(ctx.peek(), "(") && !parenQuery(ctx)) {
      ctx.next();
      const columns: string[][] = [];
      if (!punc(ctx.peek(), ")")) {
        do {
          const at = ctx.position();
          columns.push(readColumn(ctx));
          columnSpans.push(ctx.spanFrom(at));
        } while (eatPunc(ctx, ","));
      }
      expectPunc(ctx, ")");
      node.columns = columns;
    }
    let source: Insert["source"];
    const tok = ctx.peek();
    if (word(tok, "value") || (word(tok, "values") && !word(ctx.peekAhead(1), "row"))) source = insertValues(ctx);
    else if (node.columns === undefined && word(tok, "set")) {
      const at = ctx.position();
      ctx.next();
      source = { kind: "insertSet", assignments: assignments(ctx), span: ctx.spanFrom(at) };
    } else if (startsQuery(ctx)) source = q.query.parse(ctx);
    else return expected(ctx, node.columns === undefined ? "VALUES, SET or a query" : "VALUES or a query");
    const result: Omit<Insert, "span"> = { ...node, source };
    if (source.kind !== "query" && !replace && eatWord(ctx, "as")) {
      const name = nameBeforeParen(ctx, "a row alias");
      const alias: NonNullable<Insert["alias"]> = { name };
      if (eatPunc(ctx, "(")) {
        const columns = [readName(ctx, "a column name")];
        while (eatPunc(ctx, ",")) columns.push(readName(ctx, "a column name"));
        expectPunc(ctx, ")");
        alias.columns = columns;
      }
      result.alias = alias;
    }
    if (!replace && word(ctx.peek(), "on")) {
      ctx.next();
      expectWord(ctx, "duplicate");
      expectWord(ctx, "key");
      expectWord(ctx, "update");
      result.onDuplicate = assignments(ctx);
    }
    const span = { ...ctx.spanFrom(start), table: tableSpan, ...(columnSpans.length > 0 && { columns: columnSpans }) };
    return { ...result, span };
  };

  // --- UPDATE ---

  const readUpdate = (ctx: Ctx, start: Span["start"], withClause: With | undefined): Update => {
    expectWord(ctx, "update");
    const options: string[] = [];
    if (word(ctx.peek(), "low_priority")) options.push(ctx.next()!.value);
    if (word(ctx.peek(), "ignore")) options.push(ctx.next()!.value);
    const tables = q.readFrom(ctx, false);
    expectWord(ctx, "set");
    const node: Omit<Update, "span"> = { kind: "update", options, tables, set: assignments(ctx) };
    if (withClause) node.with = withClause;
    if (eatWord(ctx, "where")) node.where = expr(ctx);
    const order = orderBy(ctx);
    if (order) node.orderBy = order;
    if (eatWord(ctx, "limit")) node.limit = q.limitValue(ctx);
    return { ...node, span: ctx.spanFrom(start) };
  };

  // --- DELETE ---

  const deleteTarget = (ctx: Ctx): DeleteTarget => {
    const start = ctx.position();
    const name = [readName(ctx, "a table name")];
    let nameSpan = ctx.spanFrom(start);
    while (eatPunc(ctx, ".")) {
      if (isOp(ctx.peek(), "*")) {
        ctx.next();
        return { name, star: true, span: { ...ctx.spanFrom(start), name: nameSpan } };
      }
      // `t` or `db.t`, then `.*` or nothing (MySQL's table_ident_opt_wild).
      if (name.length === 2) return expected(ctx, '"*"');
      name.push(readPartAfterDot(ctx));
      nameSpan = ctx.spanFrom(start);
    }
    return { name, span: { ...ctx.spanFrom(start), name: nameSpan } };
  };
  const deleteTargets = (ctx: Ctx): DeleteTarget[] => {
    const targets = [deleteTarget(ctx)];
    while (eatPunc(ctx, ",")) targets.push(deleteTarget(ctx));
    return targets;
  };

  const readDelete = (ctx: Ctx, start: Span["start"], withClause: With | undefined): Delete => {
    expectWord(ctx, "delete");
    const options: string[] = [];
    // At DELETE's head these words are always options (`DELETE quick.* FROM quick` is a syntax error).
    while (word(ctx.peek(), "low_priority", "quick", "ignore")) options.push(ctx.next()!.value);
    let from: Delete["from"];
    let single = false;
    if (eatWord(ctx, "from")) {
      const first = deleteTarget(ctx);
      if (first.star || punc(ctx.peek(), ",") || word(ctx.peek(), "using")) {
        const targets = [first];
        while (eatPunc(ctx, ",")) targets.push(deleteTarget(ctx));
        expectWord(ctx, "using");
        from = { kind: "multi", using: true, targets, tables: q.readFrom(ctx, false) };
      } else {
        const node: DeleteSingle = { kind: "single", table: first.name };
        const alias = q.readAlias(ctx, false, q.aliasHere);
        if (alias) node.alias = alias;
        if (eatWord(ctx, "partition")) node.partitions = readPartitions(ctx);
        node.span = { ...ctx.spanFrom(first.span.start), table: first.span.name! };
        from = node;
        single = true;
      }
    } else {
      const targets = deleteTargets(ctx);
      expectWord(ctx, "from");
      from = { kind: "multi", targets, tables: q.readFrom(ctx, false) };
    }
    const node: Omit<Delete, "span"> = { kind: "delete", options, from };
    if (withClause) node.with = withClause;
    if (eatWord(ctx, "where")) node.where = expr(ctx);
    if (single) {
      const order = orderBy(ctx);
      if (order) node.orderBy = order;
      if (eatWord(ctx, "limit")) node.limit = q.limitValue(ctx);
    }
    return { ...node, span: ctx.spanFrom(start) };
  };

  // --- LOAD DATA and LOAD XML ---

  const readLoad = (ctx: Ctx): LoadData => {
    const start = ctx.position();
    expectWord(ctx, "load");
    let format: LoadData["format"];
    if (eatWord(ctx, "data")) format = "data";
    else if (eatWord(ctx, "xml")) format = "xml";
    else return expected(ctx, "DATA or XML");
    const node = { kind: "loadData", format } as Omit<LoadData, "span">;
    if (word(ctx.peek(), "low_priority", "concurrent")) {
      node.priority = ctx.next()!.value as LoadData["priority"];
    }
    if (eatWord(ctx, "local")) {
      node.local = true;
      expectWord(ctx, "infile");
      node.source = "infile";
    } else if (eatWord(ctx, "infile")) node.source = "infile";
    else if (eatWord(ctx, "from")) {
      const tok = ctx.peek();
      if (!word(tok, "infile", "url", "s3")) return expected(ctx, "INFILE, URL or S3");
      node.source = `from ${ctx.next()!.value}` as LoadData["source"];
    } else return expected(ctx, "INFILE or FROM");
    node.file = readPlainString(ctx, "a file name");
    if (eatWord(ctx, "count")) node.count = whole(ctx, "a row count");
    if (word(ctx.peek(), "in") && word(ctx.peekAhead(1), "primary")) {
      ctx.next();
      ctx.next();
      expectWord(ctx, "key");
      expectWord(ctx, "order");
      node.primaryKeyOrder = true;
    }
    if (word(ctx.peek(), "replace", "ignore")) node.duplicates = ctx.next()!.value as LoadData["duplicates"];
    expectWord(ctx, "into");
    expectWord(ctx, "table");
    node.table = tableBeforeParen(ctx);
    if (eatWord(ctx, "partition")) node.partitions = readPartitions(ctx);
    if (word(ctx.peek(), "charset") || (word(ctx.peek(), "character", "char") && word(ctx.peekAhead(1), "set"))) {
      if (!eatWord(ctx, "charset")) {
        ctx.next();
        ctx.next();
      }
      node.charset = readCharsetName(ctx);
    }
    if (word(ctx.peek(), "rows") && word(ctx.peekAhead(1), "identified")) {
      ctx.next();
      ctx.next();
      expectWord(ctx, "by");
      node.rowsIdentifiedBy = q.exportValue(ctx);
    }
    if (word(ctx.peek(), "fields", "columns")) {
      const keyword = ctx.next()!.value as "fields" | "columns";
      node.fields = { keyword, options: q.exportOptions(ctx, false) };
    }
    if (eatWord(ctx, "lines")) node.lines = q.exportOptions(ctx, true);
    if (eatWord(ctx, "ignore")) {
      const count = whole(ctx, "a line count");
      const unit = ctx.peek();
      if (!word(unit, "lines", "rows")) return expected(ctx, "LINES or ROWS");
      ctx.next();
      node.ignore = { count, unit: unit!.value as "lines" | "rows" };
    }
    if (eatPunc(ctx, "(")) {
      const columns: LoadColumn[] = [];
      if (!punc(ctx.peek(), ")")) {
        do {
          const tok = ctx.peek();
          if (tok?.type === "uservar") {
            ctx.next();
            columns.push({ kind: "userVar", name: tok.value, span: tok.position });
          } else {
            const at = ctx.position();
            columns.push({ kind: "column", name: readColumn(ctx), span: ctx.spanFrom(at) });
          }
        } while (eatPunc(ctx, ","));
      }
      expectPunc(ctx, ")");
      node.columns = columns;
    }
    if (eatWord(ctx, "set")) node.set = assignments(ctx);
    const option = (name: string): boolean => {
      if (!word(ctx.peek(), name) || !isOp(ctx.peekAhead(1), "=")) return false;
      ctx.next();
      ctx.next();
      return true;
    };
    if (option("parallel")) node.parallel = whole(ctx, "a whole number");
    if (option("memory")) {
      const tok = ctx.peek();
      // MySQL's size_number: a whole number or IDENT_sys (`1G`, `` `1G` ``; no keyword).
      if (tok?.type === "number" && /^\d+$/.test(tok.value)) node.memory = { value: ctx.next()!.value };
      else node.memory = { value: readIdentSys(ctx, "a size"), name: true };
    }
    if (option("algorithm")) {
      if (!word(ctx.peek(), "bulk")) return expected(ctx, "BULK");
      ctx.next();
      node.bulk = true;
    }
    return { ...node, span: ctx.spanFrom(start) };
  };

  // --- DO and CALL ---

  const readDo = (ctx: Ctx): Do => {
    const start = ctx.position();
    expectWord(ctx, "do");
    return { kind: "do", items: q.selectItems(ctx), span: ctx.spanFrom(start) };
  };

  const readCall = (ctx: Ctx): CallProcedure => {
    const start = ctx.position();
    expectWord(ctx, "call");
    const name = [nameBeforeParen(ctx, "a procedure name")];
    if (eatPunc(ctx, ".")) name.push(readPartAfterDot(ctx));
    const node: Omit<CallProcedure, "span"> = { kind: "callProcedure", name };
    if (eatPunc(ctx, "(")) {
      const args: Expr[] = [];
      if (!punc(ctx.peek(), ")")) {
        do args.push(expr(ctx));
        while (eatPunc(ctx, ","));
      }
      expectPunc(ctx, ")");
      node.args = args;
    }
    return { ...node, span: ctx.spanFrom(start) };
  };

  const LEADS = ["insert", "replace", "update", "delete", "load", "do", "call"];
  return {
    starts: (ctx) => word(ctx.peek(), ...LEADS),
    statement: (ctx) => {
      const tok = ctx.peek();
      if (word(tok, "insert", "replace")) return readInsert(ctx);
      if (word(tok, "update")) return readUpdate(ctx, ctx.position(), undefined);
      if (word(tok, "delete")) return readDelete(ctx, ctx.position(), undefined);
      if (word(tok, "load")) return readLoad(ctx);
      if (word(tok, "do")) return readDo(ctx);
      return readCall(ctx);
    },
    afterWith: (ctx, start, withClause) =>
      word(ctx.peek(), "update") ? readUpdate(ctx, start, withClause) : readDelete(ctx, start, withClause),
  };
};
