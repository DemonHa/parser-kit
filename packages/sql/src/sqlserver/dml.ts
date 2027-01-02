// SQL Server DML (T7): INSERT, UPDATE, DELETE, MERGE and TRUNCATE TABLE, with
// OUTPUT [INTO], target hints, a WITH before them and OPTION after them.
//
// `dmlRules(deps)` closes over one grammar instance, as tableRules and
// queryRules do, and reuses select.ts's readers (queries, TOP, names, hints,
// FROM, OPTION). What SQL Server 2022 and 2019 answered is in
// packages/sql/AGENTS.md (the `dml.ts` paragraph) and pinned by the rows of
// test/sqlserver/dml-rows.ts.

import { describeFound, type ParseContext, ParseError, type Span, type Token } from "@parser-kit/core";
import type { AssignOp, Expr, SelectItem } from "./grammar";
import { rawName, type SqlserverTokenType } from "./lexer";
import type { Exec, ExecString } from "./procedural";
import type {
  Alias,
  Cte,
  FunctionArg,
  PreWith,
  Query,
  QueryHint,
  QueryRules,
  TableRef,
  Top,
  XmlNamespace,
} from "./select";
import { RESERVED } from "./server-lists";
import type { PartitionRange } from "./tables";

type Tok = Token<SqlserverTokenType>;
type Ctx = ParseContext<SqlserverTokenType>;

// --- the tree ---

/** `DEFAULT` where a value stands (a VALUES item, a SET value, a MERGE insert value). */
export interface DefaultValue {
  kind: "default";
  span: Span;
}

/**
 * A DML target: a table (with its `WITH (…)` hints, never an alias), a table
 * variable, a table-valued function called with constants, OPENQUERY or
 * OPENROWSET (the provider form). TableRef's kinds, so the query printer
 * prints them.
 */
export type DmlTarget = Extract<TableRef, { kind: "table" | "variable" | "function" | "openquery" | "openrowset" }>;

/** The clauses every DML statement may carry before and after it. */
interface DmlHead {
  /** `WITH XMLNAMESPACES ( … )` before the statement. */
  xmlNamespaces?: XmlNamespace[];
  /** CTEs before the statement. */
  with?: Cte[];
  /** `TOP ( n ) [PERCENT]`: always parenthesised, never WITH TIES. */
  top?: Top;
}

/** `OUTPUT items [INTO target [(columns)]] [OUTPUT items]`. */
export interface Output {
  /** Select items: expressions with optional aliases, and qualified stars (`inserted.*`). */
  items: SelectItem[];
  into?: {
    /** A table of up to four parts, or a table variable (`@t`). */
    table?: string[];
    variable?: string;
    /** Column names, each of one or more parts. */
    columns?: string[][];
  };
  /** A second OUTPUT after INTO, which returns rows to the client. */
  next?: SelectItem[];
}

/** WHERE CURRENT OF [GLOBAL] cursor, the cursor a name or a variable (`@c`). */
export interface CurrentOf {
  kind: "currentOf";
  global?: true;
  cursor: string;
}

/** One item of UPDATE's (or MERGE's) SET list. */
export type SetItem =
  | { kind: "column"; column: string[]; op: AssignOp; value: Expr | DefaultValue; span: Span }
  | { kind: "variable"; variable: string; op: AssignOp; value: Expr; span: Span }
  /** `@v = column op= expr`. */
  | { kind: "variableColumn"; variable: string; column: string[]; op: AssignOp; value: Expr; span: Span }
  /** `column.WRITE (expr, offset, length)`, the method's spelling kept. */
  | { kind: "write"; column: string; method: string; args: Expr[]; span: Span }
  /** `column.Method (args)`: a CLR type's mutator. */
  | { kind: "method"; column: string; method: string; args: FunctionArg[]; span: Span };

export type InsertSource =
  | { kind: "values"; rows: (Expr | DefaultValue)[][] }
  | { kind: "query"; query: Query }
  | { kind: "defaultValues" }
  /** `EXEC …` (T6b's EXEC rule): the rows a procedure or a string returns. */
  | { kind: "exec"; exec: Exec | ExecString };

export interface Insert extends DmlHead {
  kind: "insert";
  /** INTO written. */
  into?: true;
  target: DmlTarget;
  /** The column list, each name of one or more parts. */
  columns?: string[][];
  output?: Output;
  source: InsertSource;
  option?: QueryHint[];
  /** `columns[i]` is where that column was written (with a non-empty list only). */
  span: Span & { columns?: Span[] };
}

export interface Update extends DmlHead {
  kind: "update";
  target: DmlTarget;
  set: SetItem[];
  output?: Output;
  from?: TableRef[];
  where?: Expr | CurrentOf;
  option?: QueryHint[];
  span: Span;
}

export interface Delete extends DmlHead {
  kind: "delete";
  /** The first FROM written (`DELETE FROM t`). */
  fromWritten?: true;
  target: DmlTarget;
  output?: Output;
  /** The second FROM: the sources the target joins. */
  from?: TableRef[];
  where?: Expr | CurrentOf;
  option?: QueryHint[];
  span: Span;
}

export type MergeAction =
  | { type: "update"; set: SetItem[] }
  | { type: "delete" }
  /** `INSERT [(columns)] VALUES (row)`, or `values: "default"` for DEFAULT VALUES. */
  | { type: "insert"; columns?: string[]; values: (Expr | DefaultValue)[] | "default" };

export interface MergeWhen {
  match: "matched" | "notMatched" | "notMatchedBySource";
  /** `BY TARGET` written (notMatched only). */
  byTarget?: true;
  and?: Expr;
  action: MergeAction;
  span: Span;
}

export interface Merge extends DmlHead {
  kind: "merge";
  into?: true;
  target: DmlTarget;
  /** The target's alias. */
  alias?: Alias;
  source: TableRef;
  on: Expr;
  when: MergeWhen[];
  output?: Output;
  option?: QueryHint[];
  span: Span;
}

export interface TruncateTable {
  kind: "truncateTable";
  name: string[];
  /** `WITH ( PARTITIONS ( n | n TO m, … ) )`. */
  partitions?: PartitionRange[];
  span: Span;
}

export type DmlStmt = Insert | Update | Delete | Merge | TruncateTable;

// --- helpers ---

const isWord = (tok: Tok | null, ...words: string[]): boolean =>
  tok !== null && tok.type === "ident" && words.includes(tok.value);
const isPunc = (tok: Tok | null, value: string): boolean => tok !== null && tok.type === "punc" && tok.value === value;
const isOp = (tok: Tok | null, ...ops: string[]): boolean =>
  tok !== null && tok.type === "op" && ops.includes(tok.value);
const isReserved = (tok: Tok): boolean => tok.type === "ident" && RESERVED.has(tok.value.toUpperCase());
const isNameToken = (tok: Tok | null): boolean =>
  tok !== null && (tok.type === "qident" || (tok.type === "ident" && !isReserved(tok)));
const nameText = (tok: Tok): string => (tok.type === "ident" ? rawName(tok) : tok.value);
const expected = (ctx: Ctx, what: string): never =>
  ctx.croak(`Expected ${what} but found ${describeFound(ctx.peek())}`);
const expectPunc = (ctx: Ctx, value: string): void => {
  if (!isPunc(ctx.peek(), value)) expected(ctx, `"${value}"`);
  ctx.next();
};
const expectWord = (ctx: Ctx, word: string): void => {
  if (!isWord(ctx.peek(), word)) expected(ctx, word.toUpperCase());
  ctx.next();
};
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
const readName = (ctx: Ctx, what = "a name"): string => {
  if (!isNameToken(ctx.peek())) expected(ctx, what);
  return nameText(ctx.next()!);
};
const refuse = (message: string, span: Span): never => {
  throw new ParseError(message, span.start, span.end);
};

const ASSIGN: readonly string[] = ["=", "+=", "-=", "*=", "/=", "%=", "&=", "^=", "|="];

/**
 * The constants a function target takes (both servers: literals, a
 * minus-signed number, a variable, DEFAULT; `+1`, `@@ROWCOUNT`, a call, a
 * name or a parenthesis are 102).
 */
export const isTargetConstant = (a: FunctionArg): boolean => {
  if (a.kind === "unary") return a.op === "-" && (a.operand.kind === "number" || a.operand.kind === "money");
  return ["default", "number", "money", "hex", "string", "null", "variable"].includes(a.kind);
};

/** The span of the first assigning SELECT a query holds, if any (199 in INSERT, a check made here). */
const assigningSelect = (q: Query): Span | undefined => {
  const stack: Query[] = [q];
  for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
    if (node.kind === "select") {
      if (node.items.some((item) => item.kind === "assign")) return node.span;
    } else if (node.kind === "setOperation") stack.push(node.left, node.right);
    else stack.push(node.query);
  }
  return undefined;
};

// --- the rules ---

export interface DmlDeps {
  /** A scalar expression. */
  expression: (ctx: Ctx) => Expr;
  /** A search condition. */
  condition: (ctx: Ctx) => Expr;
  /** A scalar that stops before AND (TRUNCATE's partition bounds before TO). */
  scalar: (ctx: Ctx) => Expr;
  /** One OUTPUT item: a select item with no `alias = expr`, no assignment and no bare `*`. */
  outputItem: (ctx: Ctx) => SelectItem;
  /** EXEC (procedural.ts, T6b), the cursor on EXEC or EXECUTE. */
  exec: (ctx: Ctx) => Exec | ExecString;
  queries: QueryRules;
}

export interface DmlRules {
  /** INSERT, the cursor on INSERT; `pre` is a WITH read before it. */
  insert(ctx: Ctx, pre?: PreWith): Insert;
  update(ctx: Ctx, pre?: PreWith): Update;
  delete(ctx: Ctx, pre?: PreWith): Delete;
  merge(ctx: Ctx, pre?: PreWith): Merge;
  /** TRUNCATE TABLE, the cursor on TRUNCATE. */
  truncate(ctx: Ctx): TruncateTable;
}

export const dmlRules = (deps: DmlDeps): DmlRules => {
  const { expression, condition, queries } = deps;

  const head = (pre: PreWith | undefined): DmlHead => ({
    ...(pre?.namespaces !== undefined && { xmlNamespaces: pre.namespaces }),
    ...(pre?.ctes !== undefined && { with: pre.ctes }),
  });

  /** `TOP ( n ) [PERCENT]`, the cursor on TOP: DML's TOP is parenthesised (102) and takes no WITH TIES (156). */
  const top = (ctx: Ctx): Top | undefined => {
    if (!isWord(ctx.peek(), "top")) return undefined;
    if (!isPunc(ctx.peekAhead(1), "(")) {
      ctx.next();
      return expected(ctx, '"(" (DML\'s TOP is parenthesised)');
    }
    const start = ctx.position();
    const t = queries.readTop(ctx);
    if (t.withTies) ctx.croak("DML's TOP takes no WITH TIES", start, ctx.position());
    return t;
  };

  /** Whether `( name [. name …], … )` or `()` stands at the cursor (`(`): a column list, not a call's arguments. */
  const namesAhead = (ctx: Ctx): boolean => {
    let i = 1;
    if (isPunc(ctx.peekAhead(i), ")")) return true;
    for (;;) {
      if (!isNameToken(ctx.peekAhead(i))) return false;
      i++;
      if (isPunc(ctx.peekAhead(i), ".")) {
        i++;
        continue;
      }
      if (isPunc(ctx.peekAhead(i), ")")) return true;
      if (!isPunc(ctx.peekAhead(i), ",")) return false;
      i++;
    }
  };

  /** A name of one or more parts (no empty part). */
  const dotted = (ctx: Ctx, what: string): string[] => {
    const parts = [readName(ctx, what)];
    while (eatPunc(ctx, ".")) parts.push(readName(ctx, what));
    return parts;
  };

  /** `( name, … )` of names of one or more parts, the cursor on `(`; `empty` allows `()`. */
  const columnList = (ctx: Ctx, empty: boolean, spans?: Span[]): string[][] => {
    expectPunc(ctx, "(");
    const columns: string[][] = [];
    if (empty && eatPunc(ctx, ")")) return columns;
    do {
      const at = ctx.position();
      columns.push(dotted(ctx, "a column name"));
      spans?.push(ctx.spanFrom(at));
    } while (eatPunc(ctx, ","));
    expectPunc(ctx, ")");
    return columns;
  };

  /**
   * The target, the cursor on its first token. `columns`: INSERT, where a
   * parenthesis of bare names (or nothing) after a name is the column list,
   * not a call.
   */
  const target = (ctx: Ctx, columns: boolean): DmlTarget => {
    const start = ctx.position();
    const tok = ctx.peek();
    if (tok?.type === "variable") {
      ctx.next();
      return { kind: "variable", name: tok.value, span: ctx.spanFrom(start) };
    }
    if (isWord(tok, "openquery", "openrowset") && isPunc(ctx.peekAhead(1), "(")) {
      return queries.rowsetTarget(ctx) as DmlTarget;
    }
    if (isWord(tok, "opendatasource") && isPunc(ctx.peekAhead(1), "(")) {
      return ctx.croak("OPENDATASOURCE is not supported yet");
    }
    const name = queries.objectName(ctx, 4, "a table name");
    if (columns && isPunc(ctx.peek(), "(") && isWord(ctx.peekAhead(1), "select")) {
      // 156 on the servers: `INSERT t (SELECT …)`.
      return ctx.croak("A parenthesised query follows a column list: INSERT t (columns) (SELECT …)");
    }
    if (isPunc(ctx.peek(), "(") && !(columns && namesAhead(ctx))) {
      if (name.length > 3) {
        // Error 4122 on the servers (a check, made here): a function has at most three parts.
        ctx.croak("A table-valued function's name has at most 3 parts", start, ctx.position());
      }
      if (name.includes("")) ctx.croak("A called name has no empty parts", start, ctx.position());
      const args = queries.functionArgs(ctx);
      for (const a of args) {
        // 102 on the servers: a function target takes constants only.
        if (!isTargetConstant(a)) refuse("A function target takes only constants and variables", a.span);
      }
      return { kind: "function", name, args, span: ctx.spanFrom(start) };
    }
    const nameSpan = ctx.spanFrom(start);
    if (isWord(ctx.peek(), "with") && isPunc(ctx.peekAhead(1), "(")) {
      const hints = queries.withHints(ctx);
      return { kind: "table", name, hints, span: { ...ctx.spanFrom(start), name: nameSpan } };
    }
    return { kind: "table", name, span: { ...ctx.spanFrom(start), name: nameSpan } };
  };

  /** OUTPUT items, … [INTO target [(columns)] [OUTPUT items, …]], the cursor on OUTPUT. */
  const output = (ctx: Ctx): Output | undefined => {
    if (!isWord(ctx.peek(), "output")) return undefined;
    const items = (): SelectItem[] => {
      ctx.next();
      const list = [deps.outputItem(ctx)];
      while (eatPunc(ctx, ",")) list.push(deps.outputItem(ctx));
      return list;
    };
    const out: Output = { items: items() };
    if (eatWord(ctx, "into")) {
      const tok = ctx.peek();
      const into: NonNullable<Output["into"]> = {};
      if (tok?.type === "variable") {
        ctx.next();
        into.variable = tok.value;
      } else into.table = queries.objectName(ctx, 4, "a table name");
      // A `(` after the INTO target is always its column list (156 on the servers for a query there).
      if (isPunc(ctx.peek(), "(")) into.columns = columnList(ctx, false);
      out.into = into;
      if (isWord(ctx.peek(), "output")) out.next = items();
    }
    if (isWord(ctx.peek(), "output")) {
      // 102 on the servers: a second OUTPUT follows OUTPUT … INTO only.
      return ctx.croak("A second OUTPUT follows only an OUTPUT … INTO");
    }
    if (out.next !== undefined && eatWord(ctx, "into")) {
      return ctx.croak("Only the first OUTPUT takes INTO");
    }
    return out;
  };

  /** WHERE condition | WHERE CURRENT OF [GLOBAL] cursor, the cursor after WHERE. */
  const where = (ctx: Ctx): Expr | CurrentOf => {
    if (isWord(ctx.peek(), "current") && isWord(ctx.peekAhead(1), "of")) {
      ctx.next();
      ctx.next();
      const tok = ctx.peek();
      if (tok?.type === "variable") {
        ctx.next();
        return { kind: "currentOf", cursor: tok.value };
      }
      // GLOBAL isn't reserved: `CURRENT OF global` is a local cursor named global.
      const global = isWord(tok, "global") && isNameToken(ctx.peekAhead(1));
      if (global) ctx.next();
      const cursor = readName(ctx, "a cursor name");
      return { kind: "currentOf", ...(global && { global: true as const }), cursor };
    }
    return condition(ctx);
  };

  /** A SET value: an expression, or DEFAULT alone (`DEFAULT + 1` is 102 on the servers). */
  const setValue = (ctx: Ctx): Expr | DefaultValue => {
    const tok = ctx.peek();
    if (isWord(tok, "default")) {
      ctx.next();
      return { kind: "default", span: tok!.position };
    }
    return expression(ctx);
  };

  /** Whether a dotted name and then an assignment operator stand at `offset`. */
  const columnAssignAhead = (ctx: Ctx, offset: number): boolean => {
    let i = offset;
    for (;;) {
      if (!isNameToken(ctx.peekAhead(i))) return false;
      i++;
      if (!isPunc(ctx.peekAhead(i), ".")) break;
      i++;
    }
    return isOp(ctx.peekAhead(i), ...ASSIGN);
  };

  /** One SET item, the cursor on it. */
  const setItem = (ctx: Ctx): SetItem => {
    const start = ctx.position();
    const tok = ctx.peek();
    if (tok?.type === "variable") {
      ctx.next();
      if (!isOp(ctx.peek(), ...ASSIGN)) return expected(ctx, "an assignment operator");
      const op = ctx.next()!.value as AssignOp;
      if (op === "=" && columnAssignAhead(ctx, 0)) {
        // `@v = column op= expr`.
        const column = dotted(ctx, "a column name");
        const op2 = ctx.next()!.value as AssignOp;
        const value = expression(ctx);
        return { kind: "variableColumn", variable: tok.value, column, op: op2, value, span: ctx.spanFrom(start) };
      }
      const value = expression(ctx);
      return { kind: "variable", variable: tok.value, op, value, span: ctx.spanFrom(start) };
    }
    const column = dotted(ctx, "a column or a variable");
    if (isPunc(ctx.peek(), "(")) {
      // `column.WRITE (…)` or a CLR mutator `column.Method (…)`: on a one-part column only (102 on the servers).
      if (column.length !== 2) return ctx.croak(".WRITE and a CLR method follow a one-part column");
      const [name, method] = column as [string, string];
      if (method.toLowerCase() === "write") {
        expectPunc(ctx, "(");
        const args = [expression(ctx)];
        while (eatPunc(ctx, ",")) args.push(expression(ctx));
        expectPunc(ctx, ")");
        return { kind: "write", column: name, method, args, span: ctx.spanFrom(start) };
      }
      const args = queries.functionArgs(ctx);
      return { kind: "method", column: name, method, args, span: ctx.spanFrom(start) };
    }
    if (!isOp(ctx.peek(), ...ASSIGN)) return expected(ctx, "an assignment operator");
    const op = ctx.next()!.value as AssignOp;
    if (op !== "=" && isWord(ctx.peek(), "default")) {
      // Error 10708 on the servers (a check, made here): DEFAULT follows `=` only.
      return ctx.croak("DEFAULT follows `=` only, never a compound assignment");
    }
    const value = op === "=" ? setValue(ctx) : expression(ctx);
    return { kind: "column", column, op, value, span: ctx.spanFrom(start) };
  };

  const setList = (ctx: Ctx): SetItem[] => {
    expectWord(ctx, "set");
    const items = [setItem(ctx)];
    while (eatPunc(ctx, ",")) items.push(setItem(ctx));
    return items;
  };

  const option = (ctx: Ctx): { option?: QueryHint[] } =>
    queries.optionAhead(ctx) ? { option: queries.readOption(ctx) } : {};

  /** A VALUES row `( value, … )`, each an expression or DEFAULT, the cursor on `(`. */
  const row = (ctx: Ctx): (Expr | DefaultValue)[] => {
    expectPunc(ctx, "(");
    const values = [setValue(ctx)];
    while (eatPunc(ctx, ",")) values.push(setValue(ctx));
    expectPunc(ctx, ")");
    return values;
  };

  // --- INSERT ---

  const insert = (ctx: Ctx, pre?: PreWith): Insert => {
    const start = pre?.start ?? ctx.position();
    ctx.next();
    const node: Omit<Insert, "span" | "source" | "target"> = { kind: "insert", ...head(pre) };
    const t = top(ctx);
    if (t !== undefined) node.top = t;
    if (eatWord(ctx, "into")) node.into = true;
    const tgt = target(ctx, true);
    const columnSpans: Span[] = [];
    if (isPunc(ctx.peek(), "(") && namesAhead(ctx)) {
      (node as Insert).columns = columnList(ctx, true, columnSpans);
    }
    const out = output(ctx);
    let source: InsertSource;
    const tok = ctx.peek();
    if (isWord(tok, "values")) {
      ctx.next();
      const rows = [row(ctx)];
      while (eatPunc(ctx, ",")) rows.push(row(ctx));
      source = { kind: "values", rows };
    } else if (isWord(tok, "default") && isWord(ctx.peekAhead(1), "values")) {
      ctx.next();
      ctx.next();
      source = { kind: "defaultValues" };
    } else if (isWord(tok, "exec", "execute")) {
      if (out !== undefined) {
        // Error 483 on the servers (a check, made here).
        return ctx.croak("INSERT … EXEC takes no OUTPUT clause");
      }
      source = { kind: "exec", exec: deps.exec(ctx) };
    } else if (isWord(tok, "select") || (isPunc(tok, "(") && (node as Insert).columns !== undefined)) {
      const query = queries.sourceQuery(ctx);
      const assigning = assigningSelect(query);
      if (assigning !== undefined) {
        // Error 199 on the servers (a check, made here).
        refuse("An INSERT's query can't assign to variables", assigning);
      }
      source = { kind: "query", query };
    } else if (isPunc(tok, "(")) {
      // `INSERT t (SELECT …)`: a parenthesised source needs a column list before it (156 on the servers).
      return expected(ctx, "VALUES, SELECT or DEFAULT VALUES (a parenthesised query follows a column list)");
    } else return expected(ctx, "VALUES, SELECT, EXEC or DEFAULT VALUES");
    return {
      ...node,
      target: tgt,
      ...(out !== undefined && { output: out }),
      source,
      // 156 on the servers: no OPTION after EXEC.
      ...(source.kind === "exec" ? {} : option(ctx)),
      span: { ...ctx.spanFrom(start), ...(columnSpans.length > 0 && { columns: columnSpans }) },
    } as Insert;
  };

  // --- UPDATE ---

  const update = (ctx: Ctx, pre?: PreWith): Update => {
    const start = pre?.start ?? ctx.position();
    ctx.next();
    if (isWord(ctx.peek(), "statistics")) return ctx.croak("UPDATE STATISTICS is not supported yet");
    const t = top(ctx);
    const tgt = target(ctx, false);
    const set = setList(ctx);
    const out = output(ctx);
    const from = isWord(ctx.peek(), "from") ? queries.readFrom(ctx) : undefined;
    const w = eatWord(ctx, "where") ? where(ctx) : undefined;
    return {
      kind: "update",
      ...head(pre),
      ...(t !== undefined && { top: t }),
      target: tgt,
      set,
      ...(out !== undefined && { output: out }),
      ...(from !== undefined && { from }),
      ...(w !== undefined && { where: w }),
      ...option(ctx),
      span: ctx.spanFrom(start),
    };
  };

  // --- DELETE ---

  const del = (ctx: Ctx, pre?: PreWith): Delete => {
    const start = pre?.start ?? ctx.position();
    ctx.next();
    const t = top(ctx);
    const fromWritten = eatWord(ctx, "from");
    const tgt = target(ctx, false);
    const out = output(ctx);
    const from = isWord(ctx.peek(), "from") ? queries.readFrom(ctx) : undefined;
    const w = eatWord(ctx, "where") ? where(ctx) : undefined;
    return {
      kind: "delete",
      ...head(pre),
      ...(t !== undefined && { top: t }),
      ...(fromWritten && { fromWritten: true as const }),
      target: tgt,
      ...(out !== undefined && { output: out }),
      ...(from !== undefined && { from }),
      ...(w !== undefined && { where: w }),
      ...option(ctx),
      span: ctx.spanFrom(start),
    };
  };

  // --- MERGE ---

  /** The actions each WHEN takes (10710 / 10711 on the servers otherwise, a check made here). */
  const ACTIONS: Readonly<Record<MergeWhen["match"], readonly string[]>> = {
    matched: ["update", "delete"],
    notMatched: ["insert"],
    notMatchedBySource: ["update", "delete"],
  };
  const MATCH_WORDS: Readonly<Record<MergeWhen["match"], string>> = {
    matched: "WHEN MATCHED",
    notMatched: "WHEN NOT MATCHED",
    notMatchedBySource: "WHEN NOT MATCHED BY SOURCE",
  };

  /** MERGE's target alias: `AS name` or a bare name, never `using` (102 on the servers either way). */
  const mergeAlias = (ctx: Ctx): Alias | undefined => {
    if (isWord(ctx.peek(), "as")) {
      ctx.next();
      if (isWord(ctx.peek(), "using")) return ctx.croak(USING_MESSAGE);
      const at = ctx.position();
      return { name: readName(ctx, "an alias"), as: true, span: ctx.spanFrom(at) };
    }
    const tok = ctx.peek();
    if (!isNameToken(tok) || isWord(tok, "using", "with")) return undefined;
    ctx.next();
    return { name: nameText(tok!), span: tok!.position };
  };

  const whenClause = (ctx: Ctx, seen: Set<string>): MergeWhen => {
    const start = ctx.position();
    ctx.next();
    let match: MergeWhen["match"];
    let byTarget = false;
    if (eatWord(ctx, "matched")) match = "matched";
    else {
      expectWord(ctx, "not");
      expectWord(ctx, "matched");
      if (eatWord(ctx, "by")) {
        if (eatWord(ctx, "target")) {
          match = "notMatched";
          byTarget = true;
        } else if (eatWord(ctx, "source")) match = "notMatchedBySource";
        else return expected(ctx, "TARGET or SOURCE");
      } else match = "notMatched";
    }
    const and = eatWord(ctx, "and") ? condition(ctx) : undefined;
    expectWord(ctx, "then");
    const actionTok = ctx.peek();
    if (!isWord(actionTok, "update", "delete", "insert")) return expected(ctx, "UPDATE, DELETE or INSERT");
    const word = actionTok!.value;
    if (!ACTIONS[match].includes(word)) {
      // Errors 10710 / 10711 on the servers (a check, made here).
      ctx.croak(
        `${MATCH_WORDS[match]} takes ${match === "notMatched" ? "INSERT" : "UPDATE or DELETE"}, not ${word.toUpperCase()}`,
        actionTok!.position.start,
        actionTok!.position.end,
      );
    }
    const key = `${match} ${word}`;
    if (seen.has(key)) {
      // Error 10714 on the servers (a check, made here).
      ctx.croak(
        `${MATCH_WORDS[match]} … THEN ${word.toUpperCase()} stands once`,
        actionTok!.position.start,
        actionTok!.position.end,
      );
    }
    seen.add(key);
    let action: MergeAction;
    if (word === "delete") {
      ctx.next();
      action = { type: "delete" };
    } else if (word === "update") {
      ctx.next();
      action = { type: "update", set: setList(ctx) };
    } else {
      ctx.next();
      let columns: string[] | undefined;
      if (isPunc(ctx.peek(), "(")) {
        const listStart = ctx.position();
        const list = columnList(ctx, false);
        if (list.some((c) => c.length > 1)) {
          // Error 10739 on the servers (a check, made here).
          refuse("A MERGE's INSERT column list takes one-part names", ctx.spanFrom(listStart));
        }
        columns = list.map((c) => c[0]!);
      }
      if (isWord(ctx.peek(), "default")) {
        ctx.next();
        expectWord(ctx, "values");
        action = { type: "insert", ...(columns !== undefined && { columns }), values: "default" };
      } else {
        expectWord(ctx, "values");
        action = { type: "insert", ...(columns !== undefined && { columns }), values: row(ctx) };
      }
    }
    return {
      match,
      ...(byTarget && { byTarget: true as const }),
      ...(and !== undefined && { and }),
      action,
      span: ctx.spanFrom(start),
    };
  };

  /**
   * Words that start a statement, which never stand inside a MERGE except
   * where `before` says (its own THEN UPDATE | DELETE | INSERT and UPDATE SET,
   * a MERGE join hint, OPTION's MERGE hints).
   */
  const STOP_WORDS: Readonly<Record<string, readonly string[]>> = {
    insert: ["then"],
    update: ["then"],
    delete: ["then"],
    set: ["update"],
    merge: ["inner", "left", "right", "full", "outer", "(", ","],
    truncate: [],
    create: [],
    alter: [],
    drop: [],
    use: [],
    declare: [],
    exec: [],
    execute: [],
    if: [],
    while: [],
    begin: [],
    print: [],
    return: [],
    grant: [],
    deny: [],
    revoke: [],
  };

  /** Whether the token `i` ahead starts another statement: a stop word, or SELECT / WITH before a name outside parentheses. */
  const nextStatement = (ctx: Ctx, i: number, top: boolean): boolean => {
    const tok = ctx.peekAhead(i);
    if (tok?.type !== "ident") return false;
    if (top && tok.value === "select") return true;
    if (top && tok.value === "with") return isNameToken(ctx.peekAhead(i + 1));
    const before = Object.hasOwn(STOP_WORDS, tok.value) ? STOP_WORDS[tok.value]! : undefined;
    if (before === undefined) return false;
    const prev = ctx.peekAhead(i - 1);
    return !(prev !== null && before.includes(prev.value.toLowerCase()));
  };

  const USING_MESSAGE = "Inside MERGE, a bare `using` is the keyword: bracket a name so spelled ([using])";

  /**
   * 102 on the servers: from MERGE to its end, `using` is a keyword wherever it
   * stands bare (a name, an alias, a column's part, a join's source), except
   * inside a parenthesised query; the first one is the keyword. One scan
   * ahead, the cursor on MERGE, finds the others, as token indexes; the MERGE
   * rule refuses the first that falls inside the statement once it is read
   * (one past its end, before a missing `;`, belongs to the next statement:
   * the servers answer 10713 there).
   */
  const extraUsing = (ctx: Ctx): { index: number; tok: Tok }[] => {
    const out: { index: number; tok: Tok }[] = [];
    const base = ctx.consumed();
    let seen = false;
    // Open parentheses, each marked whether it holds a query (where `using` is a name again): `(SELECT`
    // does; `((` is pending until its inner parenthesis closes, and holds a query when that one did and a
    // set operator or `)` follows it (`((SELECT 1) UNION SELECT …)`), never when anything else does
    // (`((SELECT 1) + using.a)`, `((SELECT 1), using.a)`: 102 on the servers).
    const open: (boolean | null)[] = [];
    let inQuery = 0;
    for (let i = 1; ; i++) {
      const tok = ctx.peekAhead(i);
      if (tok === null || (open.length === 0 && isPunc(tok, ";"))) return out;
      // The scan ends where the next statement starts, so a batch of MERGEs with no `;` is read in linear time.
      if (nextStatement(ctx, i, open.length === 0)) return out;
      if (isPunc(tok, "(")) {
        const next = ctx.peekAhead(i + 1);
        const query = isWord(next, "select") ? true : isPunc(next, "(") ? null : false;
        open.push(query);
        if (query === true) inQuery++;
      } else if (isPunc(tok, ")")) {
        const inner = open.pop();
        if (inner === true) inQuery--;
        if (open.length > 0 && open[open.length - 1] === null) {
          const after = ctx.peekAhead(i + 1);
          const query = inner === true && (isWord(after, "union", "except", "intersect") || isPunc(after, ")"));
          open[open.length - 1] = query;
          if (query) inQuery++;
        }
      } else if (inQuery === 0 && isWord(tok, "using")) {
        if (seen) out.push({ index: base + i, tok });
        seen = true;
      }
    }
  };

  const merge = (ctx: Ctx, pre?: PreWith): Merge => {
    const start = pre?.start ?? ctx.position();
    const extra = extraUsing(ctx);
    ctx.next();
    const t = top(ctx);
    const into = eatWord(ctx, "into");
    const tgt = target(ctx, false);
    const alias = mergeAlias(ctx);
    expectWord(ctx, "using");
    // 102 on the servers: `MERGE t using USING u` reads the first `using` as the keyword, and no source is so named.
    if (isWord(ctx.peek(), "using")) return ctx.croak(USING_MESSAGE);
    const source = queries.joinChain(ctx);
    expectWord(ctx, "on");
    const on = condition(ctx);
    const seen = new Set<string>();
    const when: MergeWhen[] = [];
    if (!isWord(ctx.peek(), "when")) expected(ctx, "WHEN");
    while (isWord(ctx.peek(), "when")) when.push(whenClause(ctx, seen));
    const out = output(ctx);
    const opt = option(ctx);
    const inside = extra.find((u) => u.index < ctx.consumed());
    if (inside !== undefined) ctx.croak(USING_MESSAGE, inside.tok.position.start, inside.tok.position.end);
    if (!isPunc(ctx.peek(), ";")) {
      // Error 10713 on the servers (a check, made here): MERGE ends with `;`, before the next
      // statement and at the end of the batch alike.
      ctx.croak("A MERGE statement ends with `;`");
    }
    return {
      kind: "merge",
      ...head(pre),
      ...(t !== undefined && { top: t }),
      ...(into && { into: true as const }),
      target: tgt,
      ...(alias !== undefined && { alias }),
      source,
      on,
      when,
      ...(out !== undefined && { output: out }),
      ...opt,
      span: ctx.spanFrom(start),
    };
  };

  // --- TRUNCATE TABLE ---

  const truncate = (ctx: Ctx): TruncateTable => {
    const start = ctx.position();
    ctx.next();
    expectWord(ctx, "table");
    const name = queries.objectName(ctx, 4, "a table name");
    if (!(isWord(ctx.peek(), "with") && isPunc(ctx.peekAhead(1), "("))) {
      return { kind: "truncateTable", name, span: ctx.spanFrom(start) };
    }
    ctx.next();
    ctx.next();
    expectWord(ctx, "partitions");
    expectPunc(ctx, "(");
    const partitions: PartitionRange[] = [];
    do {
      const from = deps.scalar(ctx);
      const to = eatWord(ctx, "to") ? deps.scalar(ctx) : undefined;
      partitions.push({ from, ...(to !== undefined && { to }) });
    } while (eatPunc(ctx, ","));
    expectPunc(ctx, ")");
    expectPunc(ctx, ")");
    return { kind: "truncateTable", name, partitions, span: ctx.spanFrom(start) };
  };

  return { insert, update, delete: del, merge, truncate };
};
