// SQL Server's queries (T5a): SELECT with its clauses (TOP, INTO, FROM and
// joins, WHERE, GROUP BY, HAVING, WINDOW), set operations, WITH, the
// query-level ORDER BY / OFFSET / FETCH, subqueries, and CREATE / ALTER VIEW,
// as SQL Server 2022 and 2019 parse them. Unexported until the dialect ships.
//
// `queryRules` closes over one grammar instance's expression layers
// (grammar.ts passes them). What the servers answered is in
// test/sqlserver/select-rows.ts, and packages/sql/AGENTS.md sums it up. In
// short:
// - A query is its body node (a SELECT, a set operation or a parenthesised
//   query) with the whole-query clauses (WITH, ORDER BY, OFFSET, FETCH) on the
//   outermost one, so `SELECT 1` keeps T3a's tree.
// - INTERSECT binds tighter than UNION and EXCEPT, which are left-associative.
//   In a statement's own query ORDER BY ends the whole query only: never
//   before a set operator, never inside a parenthesised operand (156); in a
//   subquery, CTE, derived table or view an operand may take its own.
// - Variable assignment (`@v = x`) and INTO stand only in a statement's own
//   query (parenthesised too), never in a subquery, a derived table or a CTE
//   (102 / 156). WITH stands only at a statement's start and in a view.
// - `( ( …` is decided before anything is read, by what follows the `)` that
//   closes the inner `(`, looked up in a per-parse parenthesis match table
//   filled by one linear scan (no rescans per nesting level: SECURITY.md).
// - Spellings are kept as written (INNER, OUTER, AS, ROW / ROWS, FIRST / NEXT,
//   `INDEX = ix` or `INDEX (ix)`, legacy hints), so a query and its printed
//   form hash alike and the tree round-trips.
// - The forms T5b adds croak "… not supported yet" where they start: PIVOT,
//   UNPIVOT, TABLESAMPLE, FOR SYSTEM_TIME, the OPEN* and full-text row
//   sources, CHANGETABLE, `{oj}`, FOR XML / JSON / BROWSE, OPTION and WITH
//   XMLNAMESPACES.

import { describeFound, type ParseContext, ParseError, type Span, type Token } from "@parser-kit/core";
import type { Comparison, Expr, OrderItem, SelectItem, Window } from "./grammar";
import { rawName, type SqlserverTokenType } from "./lexer";
import { RESERVED } from "./server-lists";
import { TEMP_NAME_LIMIT } from "./tables";

type Ctx = ParseContext<SqlserverTokenType>;
type Tok = Token<SqlserverTokenType>;
type Pos = ReturnType<Ctx["position"]>;

// --- the AST ---

/** `TOP n` or `TOP (expr)`, `[PERCENT] [WITH TIES]`. */
export interface Top {
  value: Expr;
  /** Written `TOP (expr)`; otherwise `TOP n`, a number token. */
  parenthesised?: true;
  percent?: true;
  withTies?: true;
}

/** `INTO table [ON filegroup]`. */
export interface Into {
  table: string[];
  /** The filegroup, a name (a string written there is read as its name). */
  on?: string;
}

/** One GROUP BY item. */
export type GroupItem =
  | { kind: "expr"; expr: Expr }
  /**
   * `(a, b)` or `()`: an element of GROUPING SETS (whose lists also hold
   * ROLLUP and CUBE), ROLLUP or CUBE, or `()` alone.
   */
  | { kind: "list"; items: GroupItem[] }
  | { kind: "rollup" | "cube"; items: GroupItem[] }
  | { kind: "groupingSets"; items: GroupItem[] };

export interface GroupBy {
  all?: true;
  items: GroupItem[];
  /** The legacy `WITH ROLLUP` / `WITH CUBE`. */
  with?: "rollup" | "cube";
}

/** `WINDOW name AS ( … )` (SQL Server 2022). */
export interface NamedWindow {
  name: string;
  spec: Window;
}

/** `OFFSET n ROW | ROWS`. */
export interface Offset {
  count: Expr;
  rows: "row" | "rows";
}

/** `FETCH FIRST | NEXT n ROW | ROWS ONLY`. */
export interface Fetch {
  first: "first" | "next";
  count: Expr;
  rows: "row" | "rows";
}

/** A common table expression. */
export interface Cte {
  name: string;
  columns?: string[];
  query: Query;
  span: Span;
}

/** The clauses that belong to a whole query, on its outermost body node. */
export interface QueryTail {
  with?: Cte[];
  orderBy?: OrderItem[];
  offset?: Offset;
  fetch?: Fetch;
}

/** A query specification: T3a's list-only SELECT, with every other clause optional. */
export interface Select extends QueryTail {
  kind: "select";
  quantifier?: "all" | "distinct";
  top?: Top;
  items: SelectItem[];
  into?: Into;
  from?: TableRef[];
  where?: Expr;
  groupBy?: GroupBy;
  having?: Expr;
  window?: NamedWindow[];
  span: Span;
}

export interface SetOperation extends QueryTail {
  kind: "setOperation";
  op: "union" | "except" | "intersect";
  all?: true;
  left: Query;
  right: Query;
  span: Span;
}

/** `( query )`, kept so written parentheses print as written. */
export interface ParenQuery extends QueryTail {
  kind: "parenQuery";
  query: Query;
  span: Span;
}

export type Query = Select | SetOperation | ParenQuery;

/** A table alias: a name (never a string), with AS or bare. */
export interface Alias {
  name: string;
  as?: true;
}

/** An index a hint names: by id (a number, as written) or by name (`[1]` is the index named 1). */
export type IndexRef = { id: string } | { name: string };

/** One table hint. */
export interface TableHint {
  /** The hint word, lower case (`nolock`, `index`, `forceseek`, `spatial_window_max_cells`). */
  name: string;
  /** `INDEX (a, b)` (`equals` absent) or `INDEX = a`. */
  index?: IndexRef[];
  equals?: true;
  /** `FORCESEEK (index (columns))`. */
  seek?: { index: IndexRef; columns: string[] };
  /** `SPATIAL_WINDOW_MAX_CELLS = n`. */
  value?: string;
  /** Separated from the hint before it by blanks, not a comma. */
  spaced?: true;
}

/** A table's hints: `WITH (…)`, or the legacy `(hint)` before or after the alias. */
export interface TableHints {
  hints: TableHint[];
  /** The legacy form, with no WITH (one hint). */
  legacy?: true;
  /** A legacy hint written right after the name, before the alias. */
  beforeAlias?: true;
}

/** An argument of a table-valued function: an expression, or DEFAULT. */
export type FunctionArg = Expr | { kind: "default"; span: Span };

export type TableRef =
  | { kind: "table"; name: string[]; alias?: Alias; hints?: TableHints; span: Span }
  | { kind: "variable"; name: string; alias?: Alias; span: Span }
  | { kind: "derived"; query: Query; alias: Alias; columns?: string[]; span: Span }
  | { kind: "values"; rows: Expr[][]; alias: Alias; columns?: string[]; span: Span }
  | { kind: "function"; name: string[]; args: FunctionArg[]; alias?: Alias; columns?: string[]; span: Span }
  | {
      kind: "join";
      type: "inner" | "left" | "right" | "full" | "cross";
      /** INNER written (absent for a bare JOIN). */
      inner?: true;
      /** OUTER written after LEFT, RIGHT or FULL. */
      outer?: true;
      hint?: "loop" | "hash" | "merge" | "remote";
      left: TableRef;
      right: TableRef;
      on?: Expr;
      span: Span;
    }
  | { kind: "apply"; type: "cross" | "outer"; left: TableRef; right: TableRef; span: Span }
  | { kind: "parenJoin"; join: TableRef; span: Span };

/** CREATE [OR ALTER] VIEW and ALTER VIEW. */
export interface ViewStmt {
  kind: "createView" | "alterView";
  orAlter?: true;
  /** One or two parts (a database part is 166 on the servers). */
  name: string[];
  columns?: string[];
  /** SCHEMABINDING, ENCRYPTION, VIEW_METADATA, lower case, as written. */
  options?: ("schemabinding" | "encryption" | "view_metadata")[];
  query: Query;
  checkOption?: true;
  span: Span;
}

/** The subquery expression kinds, which grammar.ts's `Expr` union holds. */
export type SubqueryExpr =
  | { kind: "subquery"; query: Query; span: Span }
  | { kind: "exists"; query: Query; span: Span }
  | { kind: "inSubquery"; operand: Expr; query: Query; not?: true; span: Span }
  | { kind: "quantified"; op: Comparison; quantifier: "all" | "any" | "some"; left: Expr; query: Query; span: Span };

// --- tokens ---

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

/** The set operators. */
export const SET_OPERATORS: ReadonlySet<string> = new Set(["union", "except", "intersect"]);
const isSetOperator = (tok: Tok | null): boolean => isWord(tok, "union", "except", "intersect");

// --- the parenthesis match table ---

interface Matches {
  /** The absolute token index the scan started at. */
  start: number;
  /** The next absolute index to scan. */
  scanned: number;
  /** Open parentheses not yet matched, by absolute index. */
  open: number[];
  /** Each matched `(`'s `)`, by absolute index. */
  close: Map<number, number>;
  /** The scan reached the end of input: an unmatched `(` stays unmatched. */
  done: boolean;
}
const MATCHES = new WeakMap<Ctx, Matches>();

/**
 * The token after the `)` that closes the `(` at `peekAhead(offset)`, or null
 * when that `(` is never closed. One forward scan per parse fills the table as
 * far as lookups need it, so each token is scanned once however deep the
 * parentheses nest; an unclosed `(` costs one scan to the end, once.
 */
export const afterMatch = (ctx: Ctx, offset: number): Tok | null => {
  const base = ctx.consumed();
  const at = base + offset;
  let m = MATCHES.get(ctx);
  if (m === undefined || at < m.start) {
    m = { start: at, scanned: at, open: [], close: new Map(), done: false };
    MATCHES.set(ctx, m);
  } else if (m.scanned < base) {
    // The parser has read past the scan: lookups never reach back, so the scan
    // resumes at the cursor, and a `)` closing a `(` already read closes nothing.
    m.scanned = base;
    m.open = [];
  }
  for (;;) {
    const found = m.close.get(at);
    if (found !== undefined) return ctx.peekAhead(found - base + 1);
    if (m.done) return null;
    const tok = ctx.peekAhead(m.scanned - base);
    if (tok === null) {
      m.done = true;
      return null;
    }
    if (isPunc(tok, "(")) m.open.push(m.scanned);
    else if (isPunc(tok, ")")) {
      const opened = m.open.pop();
      if (opened !== undefined) m.close.set(opened, m.scanned);
    }
    m.scanned++;
  }
};

/** Per parse: whether the `(` at an absolute token index opens a query (`opensQuery`). */
const QUERIES = new WeakMap<Ctx, Map<number, boolean>>();

/**
 * Whether the `(` at `peekAhead(offset)` holds a query: SELECT right inside,
 * or a `(` holding a query that a set operator or this `(`'s own `)` follows
 * (`((SELECT 1 a))`, `((SELECT 1 a) UNION SELECT 2)`); otherwise, in FROM, it
 * holds a join (`((t JOIN u ON 1 = 1))`, `((SELECT 1 a) x CROSS JOIN t)`).
 * Each `(` is decided once per parse, from the innermost of a run outward, so
 * deep runs stay linear.
 */
export const opensQuery = (ctx: Ctx, offset: number): boolean => {
  const base = ctx.consumed();
  let memo = QUERIES.get(ctx);
  if (memo === undefined) {
    memo = new Map();
    QUERIES.set(ctx, memo);
  }
  const run: number[] = [];
  for (let i = offset; isPunc(ctx.peekAhead(i), "(") && !memo.has(base + i); i++) run.push(i);
  for (const at of run.reverse()) {
    const next = ctx.peekAhead(at + 1);
    let query = isWord(next, "select");
    if (isPunc(next, "(") && memo.get(base + at + 1) === true) {
      const after = afterMatch(ctx, at + 1);
      query = isSetOperator(after) || isPunc(after, ")");
    }
    memo.set(base + at, query);
  }
  return memo.get(base + offset) ?? false;
};

// --- the rules ---

export interface QueryDeps {
  /** A scalar expression. */
  expression: (ctx: Ctx) => Expr;
  /** A search condition. */
  condition: (ctx: Ctx) => Expr;
  /** `ORDER BY item, …`, the cursor on ORDER. */
  orderBy: (ctx: Ctx) => OrderItem[];
  /** A window specification `( … )`, the cursor on `(`. */
  windowSpec: (ctx: Ctx) => Window;
  /** One select item; `assign` allows `@v = expr`. */
  selectItem: (ctx: Ctx, assign: boolean) => SelectItem;
}

export interface QueryRules {
  /** A statement's query (WITH, assignment and INTO allowed), the cursor on SELECT, WITH or `(`. */
  statementQuery(ctx: Ctx): Query;
  /** A subquery's query (no WITH, assignment or INTO), the cursor on SELECT or `(`. */
  subquery(ctx: Ctx): Query;
  /** `( query )` after IN, EXISTS, ANY / SOME / ALL, the cursor on `(`. */
  parenSubquery(ctx: Ctx): Query;
  /** CREATE [OR ALTER] VIEW or ALTER VIEW, the cursor on CREATE or ALTER. */
  view(ctx: Ctx): ViewStmt;
}

/** The words that start a T5b form in FROM, each croaking where it stands. */
const FROM_LATER: Readonly<Record<string, string>> = {
  pivot: "PIVOT",
  unpivot: "UNPIVOT",
  tablesample: "TABLESAMPLE",
};
const ROWSET_LATER: ReadonlySet<string> = new Set([
  "openjson",
  "openrowset",
  "openquery",
  "opendatasource",
  "openxml",
  "containstable",
  "freetexttable",
  "changetable",
]);

/** The table hints the servers know, lower case: a word in `t (word)` is a legacy hint only if it is one of these. */
export const TABLE_HINTS: ReadonlySet<string> = new Set([
  "forcescan",
  "forceseek",
  "holdlock",
  "nolock",
  "nowait",
  "paglock",
  "readcommitted",
  "readcommittedlock",
  "readpast",
  "readuncommitted",
  "repeatableread",
  "rowlock",
  "serializable",
  "snapshot",
  "tablock",
  "tablockx",
  "updlock",
  "xlock",
  "noexpand",
  "keepidentity",
  "keepdefaults",
  "ignore_constraints",
  "ignore_triggers",
]);

/** Hints with arguments of their own, beside the plain words. */
const HINTS_WITH_ARGS: ReadonlySet<string> = new Set(["index", "spatial_window_max_cells"]);

/** Words that can't be a bare table alias: they continue the FROM clause or end it. */
const NOT_TABLE_ALIAS: ReadonlySet<string> = new Set(["with"]);

/** What a query may hold: assignment (`@v = x`) and INTO. */
interface Allow {
  assign: boolean;
  into: boolean;
}
const NONE: Allow = { assign: false, into: false };

export const queryRules = (deps: QueryDeps): QueryRules => {
  const { expression, condition } = deps;

  // --- names ---

  /** A table's name: one to four parts, empty leading and middle ones kept as `""`; a local temp name ≤ 116 characters (193). */
  const objectName = (ctx: Ctx, max: number, what: string): string[] => {
    const start = ctx.position();
    const parts: string[] = [];
    for (;;) {
      if (isPunc(ctx.peek(), ".")) parts.push("");
      else {
        const tok = ctx.peek();
        if (!isNameToken(tok)) return expected(ctx, what);
        parts.push(nameText(ctx.next()!));
        if (!isPunc(ctx.peek(), ".")) {
          const name = parts[parts.length - 1]!;
          if (name.startsWith("#") && !name.startsWith("##") && name.length > TEMP_NAME_LIMIT) {
            refuse(`A local temp table name has at most ${TEMP_NAME_LIMIT} characters`, tok!.position);
          }
          break;
        }
      }
      ctx.next();
    }
    if (parts.length > max) {
      // Error 117 on the servers (a check, made here): too many prefixes.
      ctx.croak(`${what[0]!.toUpperCase()}${what.slice(1)} has at most ${max} parts`, start, ctx.position());
    }
    return parts;
  };

  /** `( name, … )`, the cursor on `(`. */
  const nameList = (ctx: Ctx, what: string): string[] => {
    expectPunc(ctx, "(");
    const names = [readName(ctx, what)];
    while (eatPunc(ctx, ",")) names.push(readName(ctx, what));
    expectPunc(ctx, ")");
    return names;
  };

  /** Whether `window name AS (` starts at the cursor: the WINDOW clause, not an alias spelled window. */
  const windowClauseAhead = (ctx: Ctx): boolean =>
    isWord(ctx.peek(), "window") &&
    isNameToken(ctx.peekAhead(1)) &&
    isWord(ctx.peekAhead(2), "as") &&
    isPunc(ctx.peekAhead(3), "(");

  /** A table alias at the cursor: `AS name` or a bare name (never a string, never a word that continues the clause). */
  const tableAlias = (ctx: Ctx): Alias | undefined => {
    if (eatWord(ctx, "as")) return { name: readName(ctx, "an alias"), as: true };
    const tok = ctx.peek();
    if (!isNameToken(tok) || (tok!.type === "ident" && NOT_TABLE_ALIAS.has(tok!.value))) return undefined;
    if (windowClauseAhead(ctx)) return undefined;
    return { name: nameText(ctx.next()!) };
  };

  // --- TOP, INTO ---

  const readTop = (ctx: Ctx): Top => {
    ctx.next();
    let top: Top;
    if (
      isPunc(ctx.peek(), "(") &&
      (isWord(ctx.peekAhead(1), "select") || (isPunc(ctx.peekAhead(1), "(") && isSetOperator(afterMatch(ctx, 1))))
    ) {
      // `TOP (SELECT …)`, `TOP ((SELECT 1) UNION SELECT 2)`: the parentheses are the subquery's own.
      const start = ctx.position();
      const query = parenSubquery(ctx);
      top = { value: { kind: "subquery", query, span: ctx.spanFrom(start) }, parenthesised: true };
    } else if (eatPunc(ctx, "(")) {
      // Any scalar.
      const value = expression(ctx);
      expectPunc(ctx, ")");
      top = { value, parenthesised: true };
    } else {
      // `TOP n`: an unsigned number token only (`TOP -1`, `TOP @n`, `TOP $5` are 102).
      const tok = ctx.peek();
      if (tok?.type !== "number") return expected(ctx, "a number or `(`");
      ctx.next();
      top = { value: { kind: "number", raw: tok.value, span: tok.position } };
    }
    if (eatWord(ctx, "percent")) top.percent = true;
    if (isWord(ctx.peek(), "with") && isWord(ctx.peekAhead(1), "ties")) {
      ctx.next();
      ctx.next();
      top.withTies = true;
    }
    return top;
  };

  const readInto = (ctx: Ctx): Into => {
    ctx.next();
    if (ctx.peek()?.type === "variable") return expected(ctx, "a table name");
    const table = objectName(ctx, 3, "a table name");
    if (!eatWord(ctx, "on")) return { table };
    const tok = ctx.peek();
    if (tok?.type === "string" || tok?.type === "nstring") {
      ctx.next();
      if (tok.value === "") refuse("A filegroup name can't be empty", tok.position);
      return { table, on: tok.value };
    }
    return { table, on: readName(ctx, "a filegroup name") };
  };

  // --- FROM ---

  /** One hint inside `WITH ( … )`, the cursor on it. */
  const hint = (ctx: Ctx): TableHint => {
    const tok = ctx.peek();
    if (tok?.type !== "ident") return expected(ctx, "a table hint");
    const word = tok.value;
    if (!TABLE_HINTS.has(word) && !HINTS_WITH_ARGS.has(word)) {
      // Error 321 on the servers (a check, made here): not a table hint.
      return ctx.croak(`${rawName(tok)} isn't a table hint`, tok.position.start, tok.position.end);
    }
    ctx.next();
    if (word === "index") {
      if (eatOp(ctx, "=")) return { name: word, index: [indexRef(ctx)], equals: true };
      expectPunc(ctx, "(");
      const index = [indexRef(ctx)];
      while (eatPunc(ctx, ",")) index.push(indexRef(ctx));
      expectPunc(ctx, ")");
      return { name: word, index };
    }
    if (word === "spatial_window_max_cells") {
      if (!eatOp(ctx, "=")) expected(ctx, '"="');
      const n = ctx.peek();
      if (n?.type !== "number" || !/^\d+$/.test(n.value)) return expected(ctx, "a whole number");
      ctx.next();
      return { name: word, value: n.value };
    }
    if (word === "forceseek" && isPunc(ctx.peek(), "(")) {
      ctx.next();
      const index = indexRef(ctx);
      const columns = nameList(ctx, "a column name");
      expectPunc(ctx, ")");
      return { name: word, seek: { index, columns } };
    }
    return { name: word };
  };

  /** An index named in a hint: a whole number (its id) or a name. */
  const indexRef = (ctx: Ctx): IndexRef => {
    const tok = ctx.peek();
    if (tok?.type === "number" && /^\d+$/.test(tok.value)) return { id: ctx.next()!.value };
    return { name: readName(ctx, "an index name or number") };
  };

  const eatOp = (ctx: Ctx, op: string): boolean => {
    if (!isOp(ctx.peek(), op)) return false;
    ctx.next();
    return true;
  };

  /** `WITH ( hint [,] … )`, the cursor on WITH. */
  const withHints = (ctx: Ctx): TableHints => {
    ctx.next();
    expectPunc(ctx, "(");
    const hints = [hint(ctx)];
    for (;;) {
      if (eatPunc(ctx, ",")) hints.push(hint(ctx));
      else if (ctx.peek()?.type === "ident") hints.push({ ...hint(ctx), spaced: true });
      else break;
    }
    expectPunc(ctx, ")");
    return { hints };
  };

  /** Whether `( word )` at the cursor is a legacy hint: one known hint word. */
  const legacyHintAhead = (ctx: Ctx): boolean => {
    const word = ctx.peekAhead(1);
    // One hint word and its `)` (anything more is a function's arguments: `t (nolock, x)`, `t (nolock + 1)`),
    // or INDEX, which needs WITH (1018); SPATIAL_WINDOW_MAX_CELLS alone is a function's argument.
    if (!isPunc(ctx.peek(), "(") || word?.type !== "ident") return false;
    return word.value === "index" || (TABLE_HINTS.has(word.value) && isPunc(ctx.peekAhead(2), ")"));
  };

  /** The legacy `(hint)`, the cursor on `(`: one plain hint word (two, or INDEX, need WITH: 1018). */
  const legacyHint = (ctx: Ctx): TableHints => {
    ctx.next();
    const tok = ctx.peek()!;
    if (HINTS_WITH_ARGS.has(tok.value) || !isPunc(ctx.peekAhead(1), ")")) {
      // Error 1018 on the servers (a check, made here).
      return ctx.croak("More than one table hint, or INDEX, needs WITH ( … )", tok.position.start, tok.position.end);
    }
    ctx.next();
    ctx.next();
    return { hints: [{ name: tok.value }], legacy: true };
  };

  /** A table's alias and hints after its name: `[legacy] [alias] [WITH (…) | legacy]`. */
  const tableTail = (ctx: Ctx, name: string[], start: Pos): TableRef => {
    let hints: TableHints | undefined;
    if (legacyHintAhead(ctx)) hints = { ...legacyHint(ctx), beforeAlias: true };
    const alias = tableAlias(ctx);
    if (hints === undefined) {
      if (isWord(ctx.peek(), "with") && isPunc(ctx.peekAhead(1), "(")) hints = withHints(ctx);
      else if (alias !== undefined && isPunc(ctx.peek(), "(")) {
        const word = ctx.peekAhead(1);
        if (word?.type === "ident" && !TABLE_HINTS.has(word.value) && !HINTS_WITH_ARGS.has(word.value)) {
          // Error 321 on the servers (a check, made here): after an alias, `(word)` can only be a hint.
          return ctx.croak(`${rawName(word)} isn't a table hint`, word.position.start, word.position.end);
        }
        if (word?.type === "ident") hints = legacyHint(ctx);
      }
    }
    return {
      kind: "table",
      name,
      ...(alias !== undefined && { alias }),
      ...(hints !== undefined && { hints }),
      span: ctx.spanFrom(start),
    };
  };

  /** A function's arguments: expressions or DEFAULT, the cursor on `(`. */
  const functionArgs = (ctx: Ctx): FunctionArg[] => {
    ctx.next();
    const args: FunctionArg[] = [];
    if (!isPunc(ctx.peek(), ")")) {
      do {
        const tok = ctx.peek();
        if (isWord(tok, "default")) {
          ctx.next();
          args.push({ kind: "default", span: tok!.position });
        } else if (isWord(tok, "holdlock") && (isPunc(ctx.peekAhead(1), ",") || isPunc(ctx.peekAhead(1), ")"))) {
          // The servers read the reserved HOLDLOCK alone as a column here (`t (nolock, holdlock)`).
          ctx.next();
          args.push({ kind: "name", parts: [rawName(tok!)], span: tok!.position });
        } else args.push(expression(ctx));
      } while (eatPunc(ctx, ","));
    }
    expectPunc(ctx, ")");
    return args;
  };

  /** `[AS] alias [(columns)]`, required after a derived table or VALUES. */
  const requiredAlias = (ctx: Ctx): { alias: Alias; columns?: string[] } => {
    const alias = tableAlias(ctx);
    if (alias === undefined) return expected(ctx, "an alias");
    const columns = isPunc(ctx.peek(), "(") ? nameList(ctx, "a column name") : undefined;
    return { alias, ...(columns !== undefined && { columns }) };
  };

  /** One table source, the cursor on its first token. */
  const factor = (ctx: Ctx): TableRef => {
    const start = ctx.position();
    const tok = ctx.peek();
    if (tok === null) return expected(ctx, "a table");
    if (isPunc(tok, "(")) return parenFactor(ctx, start);
    if (isPunc(tok, "{")) return ctx.croak("{oj …} is not supported yet");
    if (tok.type === "variable") {
      ctx.next();
      const alias = tableAlias(ctx);
      return { kind: "variable", name: tok.value, ...(alias !== undefined && { alias }), span: ctx.spanFrom(start) };
    }
    if (tok.type === "ident" && ROWSET_LATER.has(tok.value) && isPunc(ctx.peekAhead(1), "(")) {
      return ctx.croak(`${tok.value.toUpperCase()} is not supported yet`);
    }
    const name = objectName(ctx, 4, "a table name");
    if (isPunc(ctx.peek(), "(") && !legacyHintAhead(ctx)) {
      if (name.length > 3) {
        // Error 4122 on the servers (a check, made here): a function has at most three parts.
        ctx.croak("A table-valued function's name has at most 3 parts", start, ctx.position());
      }
      if (name.includes("")) ctx.croak("A called name has no empty parts", start, ctx.position());
      const args = functionArgs(ctx);
      const alias = tableAlias(ctx);
      const columns = alias !== undefined && isPunc(ctx.peek(), "(") ? nameList(ctx, "a column name") : undefined;
      return {
        kind: "function",
        name,
        args,
        ...(alias !== undefined && { alias }),
        ...(columns !== undefined && { columns }),
        span: ctx.spanFrom(start),
      };
    }
    return tableTail(ctx, name, start);
  };

  /** A source in parentheses: a derived table, VALUES, or a parenthesised join. */
  const parenFactor = (ctx: Ctx, start: Pos): TableRef => {
    const next = ctx.peekAhead(1);
    let query = isWord(next, "select");
    if (isWord(next, "with")) return ctx.croak("A derived table takes no WITH (only a statement or a view does)");
    if (isWord(next, "values")) {
      ctx.next();
      ctx.next();
      const rows: Expr[][] = [];
      do {
        expectPunc(ctx, "(");
        const row = [expression(ctx)];
        while (eatPunc(ctx, ",")) row.push(expression(ctx));
        expectPunc(ctx, ")");
        rows.push(row);
      } while (eatPunc(ctx, ","));
      expectPunc(ctx, ")");
      return { kind: "values", rows, ...requiredAlias(ctx), span: ctx.spanFrom(start) };
    }
    // `((`: a query, or a join that starts with a parenthesis (decided before reading).
    if (isPunc(next, "(")) query = opensQuery(ctx, 0);
    if (query) {
      const q = parenSubquery(ctx);
      return { kind: "derived", query: q, ...requiredAlias(ctx), span: ctx.spanFrom(start) };
    }
    ctx.next();
    const join = joinChain(ctx);
    if (join.kind !== "join" && join.kind !== "apply" && join.kind !== "parenJoin") {
      // `(t)` and `((t))` are 102 on the servers: parentheses hold a join (`((t JOIN u ON …))` too).
      return refuse("Parentheses in FROM hold a join or a query", join.span);
    }
    expectPunc(ctx, ")");
    return { kind: "parenJoin", join, span: ctx.spanFrom(start) };
  };

  /** The join word at the cursor, read, or null with nothing read. */
  const joinHead = (
    ctx: Ctx,
  ):
    | { apply: "cross" | "outer" }
    | { type: "inner" | "left" | "right" | "full" | "cross"; inner?: true; outer?: true; hint?: string }
    | null => {
    const tok = ctx.peek();
    if (isWord(tok, "cross", "outer") && isWord(ctx.peekAhead(1), "apply")) {
      ctx.next();
      ctx.next();
      return { apply: tok!.value as "cross" | "outer" };
    }
    if (isWord(tok, "cross") && isWord(ctx.peekAhead(1), "join")) {
      ctx.next();
      ctx.next();
      return { type: "cross" };
    }
    if (isWord(tok, "join")) {
      ctx.next();
      return { type: "inner" };
    }
    let i = 0;
    let type: "inner" | "left" | "right" | "full";
    let outer = false;
    if (isWord(tok, "inner")) type = "inner";
    else if (isWord(tok, "left", "right", "full")) {
      type = tok!.value as "left" | "right" | "full";
      if (isWord(ctx.peekAhead(1), "outer")) {
        outer = true;
        i = 1;
      }
    } else return null;
    i++;
    const hintTok = ctx.peekAhead(i);
    const hint = isWord(hintTok, "loop", "hash", "merge", "remote") ? hintTok!.value : undefined;
    if (hint !== undefined) i++;
    if (!isWord(ctx.peekAhead(i), "join")) {
      // LEFT / RIGHT as calls belong to expressions, never here: a join word needs JOIN.
      for (let k = 0; k < i; k++) ctx.next();
      return expected(ctx, "JOIN");
    }
    for (let k = 0; k <= i; k++) ctx.next();
    return {
      type,
      ...(type === "inner" && { inner: true as const }),
      ...(outer && { outer: true as const }),
      ...(hint !== undefined && { hint }),
    };
  };

  /** A source and the joins after it; joins waiting for their ON sit on an explicit stack. */
  const joinChain = (ctx: Ctx): TableRef => {
    type Head = Exclude<ReturnType<typeof joinHead>, null | { apply: string }>;
    const pending: { left: TableRef; head: Head }[] = [];
    let current = factor(ctx);
    for (;;) {
      if (isWord(ctx.peek(), "pivot", "unpivot", "tablesample")) {
        return ctx.croak(`${FROM_LATER[ctx.peek()!.value]} is not supported yet`);
      }
      if (isWord(ctx.peek(), "for") && isWord(ctx.peekAhead(1), "system_time")) {
        return ctx.croak("FOR SYSTEM_TIME is not supported yet");
      }
      const head = joinHead(ctx);
      if (head !== null) {
        if ("apply" in head) {
          const right = factor(ctx);
          current = {
            kind: "apply",
            type: head.apply,
            left: current,
            right,
            span: { start: current.span.start, end: right.span.end },
          };
          continue;
        }
        if (head.type === "cross") {
          const right = factor(ctx);
          current = {
            kind: "join",
            type: "cross",
            left: current,
            right,
            span: { start: current.span.start, end: right.span.end },
          };
          continue;
        }
        pending.push({ left: current, head });
        current = factor(ctx);
        continue;
      }
      const frame = pending.at(-1);
      if (frame === undefined) return current;
      if (!isWord(ctx.peek(), "on")) return expected(ctx, "ON");
      ctx.next();
      pending.pop();
      const on = condition(ctx);
      current = {
        kind: "join",
        ...frame.head,
        left: frame.left,
        right: current,
        on,
        span: ctx.spanFrom(frame.left.span.start),
      } as TableRef;
    }
  };

  const readFrom = (ctx: Ctx): TableRef[] => {
    ctx.next();
    const refs = [joinChain(ctx)];
    while (eatPunc(ctx, ",")) refs.push(joinChain(ctx));
    return refs;
  };

  // --- GROUP BY ---

  /** A GROUP BY expression: ROLLUP and CUBE are items there, never calls inside one (102 on the servers). */
  const groupExpression = (ctx: Ctx): Expr => {
    const e = expression(ctx);
    const stack: unknown[] = [e];
    for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
      if (Array.isArray(node)) stack.push(...node);
      else if (node !== null && typeof node === "object") {
        const call = node as { kind?: unknown; name?: unknown; span?: Span };
        if (call.kind === "call" && Array.isArray(call.name)) {
          const last = String(call.name.at(-1)).toLowerCase();
          if (last === "rollup" || last === "cube") refuse("ROLLUP and CUBE stand only as GROUP BY items", call.span!);
        }
        for (const value of Object.values(node)) if (typeof value === "object") stack.push(value);
      }
    }
    return e;
  };

  /** Whether `ROLLUP (` or `CUBE (` starts at the cursor. */
  const rollupAhead = (ctx: Ctx): boolean => isWord(ctx.peek(), "rollup", "cube") && isPunc(ctx.peekAhead(1), "(");

  /**
   * A `( … )` list at the cursor, if one stands there (what follows its `)` is a
   * `,` or the enclosing `)`): the items `item` reads, or the one item alone.
   * Otherwise null, nothing read (an expression that starts with `(`).
   */
  const groupList = (ctx: Ctx, item: (ctx: Ctx) => GroupItem): GroupItem | null => {
    if (!isPunc(ctx.peek(), "(")) return null;
    const after = afterMatch(ctx, 0);
    if (!isPunc(after, ",") && !isPunc(after, ")")) return null;
    ctx.next();
    const items = [item(ctx)];
    while (eatPunc(ctx, ",")) items.push(item(ctx));
    expectPunc(ctx, ")");
    return items.length === 1 ? items[0]! : { kind: "list", items };
  };

  const exprItem = (ctx: Ctx): GroupItem => ({ kind: "expr", expr: groupExpression(ctx) });

  /** `ROLLUP ( … )` or `CUBE ( … )`, the cursor on the word: expressions and `(lists)` of them. */
  const rollupItem = (ctx: Ctx): GroupItem => {
    const kind = ctx.next()!.value as "rollup" | "cube";
    expectPunc(ctx, "(");
    const element = (c: Ctx): GroupItem => groupList(c, exprItem) ?? exprItem(c);
    const items = [element(ctx)];
    while (eatPunc(ctx, ",")) items.push(element(ctx));
    expectPunc(ctx, ")");
    return { kind, items };
  };

  /** An item of a GROUPING SETS list: an expression, ROLLUP or CUBE. */
  const setListItem = (ctx: Ctx): GroupItem => (rollupAhead(ctx) ? rollupItem(ctx) : exprItem(ctx));

  /** An element of GROUPING SETS: `()`, a `(list)` of expressions, ROLLUP and CUBE, or one of those alone. */
  const setElement = (ctx: Ctx): GroupItem => {
    if (isPunc(ctx.peek(), "(") && isPunc(ctx.peekAhead(1), ")")) {
      ctx.next();
      ctx.next();
      return { kind: "list", items: [] };
    }
    return groupList(ctx, setListItem) ?? setListItem(ctx);
  };

  /** One top-level GROUP BY item. */
  const groupItem = (ctx: Ctx): GroupItem => {
    const tok = ctx.peek();
    if (isWord(tok, "grouping") && isWord(ctx.peekAhead(1), "sets")) {
      ctx.next();
      ctx.next();
      expectPunc(ctx, "(");
      const items = [setElement(ctx)];
      while (eatPunc(ctx, ",")) items.push(setElement(ctx));
      expectPunc(ctx, ")");
      return { kind: "groupingSets", items };
    }
    if (isWord(tok, "rollup", "cube")) {
      // 102 on the servers: ROLLUP and CUBE aren't columns here.
      if (!isPunc(ctx.peekAhead(1), "(")) {
        ctx.next();
        return expected(ctx, '"("');
      }
      return rollupItem(ctx);
    }
    if (isPunc(tok, "(") && isPunc(ctx.peekAhead(1), ")")) {
      ctx.next();
      ctx.next();
      return { kind: "list", items: [] };
    }
    return exprItem(ctx);
  };

  const readGroupBy = (ctx: Ctx): GroupBy => {
    ctx.next();
    ctx.next();
    const all = eatWord(ctx, "all");
    const items = [groupItem(ctx)];
    while (eatPunc(ctx, ",")) items.push(groupItem(ctx));
    let withWord: "rollup" | "cube" | undefined;
    if (isWord(ctx.peek(), "with") && isWord(ctx.peekAhead(1), "rollup", "cube")) {
      ctx.next();
      withWord = ctx.next()!.value as "rollup" | "cube";
    }
    return { ...(all && { all: true as const }), items, ...(withWord !== undefined && { with: withWord }) };
  };

  // --- SELECT ---

  /** One query specification; `allow` says whether assignment and INTO may stand in it. */
  const readSelect = (ctx: Ctx, allow: Allow): Select => {
    const start = ctx.position();
    expectWord(ctx, "select");
    const quantifier = isWord(ctx.peek(), "all", "distinct") ? (ctx.next()!.value as "all" | "distinct") : undefined;
    const top = isWord(ctx.peek(), "top") ? readTop(ctx) : undefined;
    const items = [deps.selectItem(ctx, allow.assign)];
    while (eatPunc(ctx, ",")) items.push(deps.selectItem(ctx, allow.assign));
    const assigning = items.map((item) => item.kind === "assign");
    if (assigning.includes(true) && assigning.includes(false)) {
      // Error 141 on the servers (a check, made here).
      ctx.croak("A SELECT that assigns to variables assigns in every item", start, ctx.position());
    }
    // `node.items` stays first after kind: T3a's trees are `{ kind, items, span }`.
    const out: Omit<Select, "span"> = {
      kind: "select",
      ...(quantifier !== undefined && { quantifier }),
      ...(top !== undefined && { top }),
      items,
    };
    if (isWord(ctx.peek(), "into")) {
      if (!allow.into) return ctx.croak("INTO stands only in a statement's own query (not in a subquery, CTE or view)");
      if (assigning[0]) {
        // Error 194 on the servers (a check, made here).
        return ctx.croak("A SELECT that assigns to variables takes no INTO");
      }
      out.into = readInto(ctx);
    }
    if (isWord(ctx.peek(), "from")) out.from = readFrom(ctx);
    if (eatWord(ctx, "where")) out.where = condition(ctx);
    if (isWord(ctx.peek(), "group") && isWord(ctx.peekAhead(1), "by")) out.groupBy = readGroupBy(ctx);
    if (eatWord(ctx, "having")) out.having = condition(ctx);
    if (windowClauseAhead(ctx) || (isWord(ctx.peek(), "window") && (out.where ?? out.groupBy ?? out.having))) {
      ctx.next();
      const windows: NamedWindow[] = [];
      do {
        const name = readName(ctx, "a window name");
        expectWord(ctx, "as");
        windows.push({ name, spec: deps.windowSpec(ctx) });
      } while (eatPunc(ctx, ","));
      out.window = windows;
    }
    return { ...out, span: ctx.spanFrom(start) } as Select;
  };

  /**
   * An operand: a SELECT, or a parenthesised query read under the same rules
   * (`statement`: inside a statement's own parentheses no operand takes its
   * own ORDER BY either, 156).
   */
  const operand = (ctx: Ctx, allow: Allow, statement = false): Query => {
    const start = ctx.position();
    if (isWord(ctx.peek(), "select")) return readSelect(ctx, allow);
    if (isPunc(ctx.peek(), "(")) {
      ctx.next();
      if (isWord(ctx.peek(), "with")) return ctx.croak("A parenthesised query takes no WITH");
      const query = readQuery(ctx, allow, false, statement, false);
      expectPunc(ctx, ")");
      return { kind: "parenQuery", query, span: ctx.spanFrom(start) };
    }
    return expected(ctx, "SELECT or `(`");
  };

  /** Whether an operand assigns to variables (141 in a set operation, a check made here). */
  const assigns = (q: Query): boolean => q.kind === "select" && q.items.some((item) => item.kind === "assign");
  const noAssign = (q: Query): void => {
    if (assigns(q)) refuse("A SELECT that assigns to variables can't be part of a set operation", q.span);
  };

  /**
   * 156 on the servers: in a statement's own query, a set operation's
   * parenthesised operand takes no ORDER BY, even with TOP (a subquery's,
   * a CTE's, a derived table's and a view's may).
   */
  const ordered = (q: Query): void => {
    for (let node: Query = q; node.kind === "parenQuery"; node = node.query) {
      if (node.query.orderBy !== undefined || node.query.offset !== undefined) {
        refuse("A set operation's operand takes no ORDER BY, even in parentheses", q.span);
      }
    }
  };

  /** Where a set chain stands: what its operands may hold, and whether it is a statement's own query. */
  interface Chain {
    allow: Allow;
    statement: boolean;
  }

  /** 156 on the servers: an assigning SELECT with no FROM takes no ORDER BY, parenthesised or not. */
  const assignOrder = (ctx: Ctx, body: Query): void => {
    if (!isWord(ctx.peek(), "order")) return;
    let node: Query = body;
    while (node.kind === "parenQuery") node = node.query;
    if (node.kind === "select" && node.from === undefined && node.items.some((item) => item.kind === "assign")) {
      ctx.croak("A SELECT that assigns to variables takes ORDER BY only with FROM");
    }
  };

  /**
   * An operand, and outside a statement's own query its own ORDER BY, OFFSET
   * and FETCH (both servers take `SELECT TOP 1 a FROM t ORDER BY a UNION
   * SELECT 1` in a subquery, a CTE, a derived table or a view). The last
   * operand's are its own too, as the servers run them: in a derived table,
   * `… UNION ALL SELECT b FROM u ORDER BY b OFFSET 1 ROWS` skips a row of u only.
   */
  const operandIn = (ctx: Ctx, chain: Chain): Query => {
    const q = operand(ctx, chain.allow, chain.statement);
    if (chain.statement || q.kind !== "select" || !isWord(ctx.peek(), "order")) return q;
    assignOrder(ctx, q);
    return tail(ctx, q, q.span.start, undefined);
  };

  const combine = (ctx: Ctx, chain: Chain, op: SetOperation["op"], left: Query, right: () => Query): Query => {
    const all = eatWord(ctx, "all");
    if (all && op !== "union") {
      // Error 324 on the servers.
      ctx.croak(`${op.toUpperCase()} takes no ALL`);
    }
    if (isWord(ctx.peek(), "distinct")) expected(ctx, "SELECT or `(`");
    noAssign(left);
    if (chain.statement) ordered(left);
    const r = right();
    noAssign(r);
    if (chain.statement) ordered(r);
    return {
      kind: "setOperation",
      op,
      ...(all && { all: true as const }),
      left,
      right: r,
      span: { start: left.span.start, end: r.span.end },
    };
  };

  const intersects = (ctx: Ctx, first: Query, chain: Chain): Query => {
    let left = first;
    while (isWord(ctx.peek(), "intersect")) {
      ctx.next();
      left = combine(ctx, chain, "intersect", left, () => operandIn(ctx, chain));
    }
    return left;
  };

  const setChain = (ctx: Ctx, first: Query, chain: Chain): Query => {
    let left = intersects(ctx, first, chain);
    while (isWord(ctx.peek(), "union", "except")) {
      const op = ctx.next()!.value as "union" | "except";
      left = combine(ctx, chain, op, left, () => intersects(ctx, operandIn(ctx, chain), chain));
    }
    return left;
  };

  /** ORDER BY, OFFSET and FETCH after a query's body. */
  const tail = (ctx: Ctx, body: Query, start: Pos, withClause: Cte[] | undefined): Query => {
    const extra: QueryTail = {};
    if (withClause !== undefined) extra.with = withClause;
    if (isWord(ctx.peek(), "order") && isWord(ctx.peekAhead(1), "by")) {
      extra.orderBy = deps.orderBy(ctx);
      if (isWord(ctx.peek(), "offset")) {
        ctx.next();
        const count = expression(ctx);
        if (!isWord(ctx.peek(), "row", "rows")) expected(ctx, "ROW or ROWS");
        extra.offset = { count, rows: ctx.next()!.value as "row" | "rows" };
        if (isWord(ctx.peek(), "fetch")) {
          ctx.next();
          if (!isWord(ctx.peek(), "first", "next")) expected(ctx, "FIRST or NEXT");
          const first = ctx.next()!.value as "first" | "next";
          const n = expression(ctx);
          if (!isWord(ctx.peek(), "row", "rows")) expected(ctx, "ROW or ROWS");
          const rows = ctx.next()!.value as "row" | "rows";
          expectWord(ctx, "only");
          extra.fetch = { first, count: n, rows };
        }
      } else if (isWord(ctx.peek(), "fetch")) {
        // Error 153 on the servers (a check, made here).
        ctx.croak("FETCH needs OFFSET before it");
      }
    } else if (isWord(ctx.peek(), "offset")) {
      // 102 on the servers: OFFSET needs ORDER BY.
      ctx.croak("OFFSET needs ORDER BY before it");
    }
    if (isWord(ctx.peek(), "for") && isWord(ctx.peekAhead(1), "xml", "json", "browse")) {
      ctx.croak(`FOR ${ctx.peekAhead(1)!.value.toUpperCase()} is not supported yet`);
    }
    if (isWord(ctx.peek(), "option") && isPunc(ctx.peekAhead(1), "(")) ctx.croak("OPTION ( … ) is not supported yet");
    if (Object.keys(extra).length === 0) return body;
    if (extra.offset !== undefined) {
      const top = topOf(body);
      if (top !== undefined) {
        // Error 10741 on the servers (a check, made here).
        refuse("A query with OFFSET takes no TOP", body.span);
      }
    }
    // The tail goes on the outermost body node, after its own fields.
    const { span: _, ...rest } = body;
    return { ...rest, ...extra, span: ctx.spanFrom(start) } as Query;
  };
  /** The TOP of a query's body, through its parentheses (10741 with OFFSET either way). */
  const topOf = (q: Query): Top | undefined => {
    let node = q;
    while (node.kind === "parenQuery") node = node.query;
    return node.kind === "select" ? node.top : undefined;
  };

  /**
   * WITH TIES needs the ORDER BY of the query it ends (1062 on the servers, a
   * check made here): its own, or one after the parentheses around it; a set
   * operand has none. Checked once per whole query, with an explicit stack
   * (set chains are left-deep).
   */
  const checkTies = (q: Query): void => {
    const stack: [Query, boolean][] = [[q, false]];
    for (let next = stack.pop(); next !== undefined; next = stack.pop()) {
      const [node, outer] = next;
      const ordered = outer || node.orderBy !== undefined;
      if (node.kind === "select") {
        if (node.top?.withTies && !ordered) refuse("TOP … WITH TIES needs ORDER BY", node.span);
      } else if (node.kind === "setOperation") {
        stack.push([node.left, false], [node.right, false]);
      } else stack.push([node.query, ordered]);
    }
  };

  /**
   * A query. `allowWith` lets it start with WITH (a statement's or a view's);
   * `statement` marks a statement's own query (and the inside of its
   * parenthesised operands, read under the same rules), the only one whose
   * parenthesised body ORDER BY may follow (156 elsewhere); `whole` marks a
   * whole query (not the inside of a parenthesised operand), where WITH TIES
   * is checked.
   */
  function readQuery(ctx: Ctx, allow: Allow, allowWith: boolean, statement = false, whole = true): Query {
    const start = ctx.position();
    let withClause: Cte[] | undefined;
    if (isWord(ctx.peek(), "with")) {
      if (!allowWith) return ctx.croak("WITH stands only at a statement's start (or a view's)");
      withClause = readWith(ctx);
    }
    const chain: Chain = { allow, statement };
    const first = operandIn(ctx, chain);
    const body = setChain(ctx, first, chain);
    assignOrder(ctx, body);
    if (statement) {
      // 156 on the servers: a statement's own parenthesised query holds no ORDER BY, at any depth
      // (a view's, a derived table's or a subquery's may).
      for (let node: Query = body; node.kind === "parenQuery"; node = node.query) {
        if (node.query.orderBy !== undefined || node.query.offset !== undefined) {
          refuse("A statement's parenthesised query takes no ORDER BY inside", body.span);
        }
      }
    }
    if (!statement && isWord(ctx.peek(), "order", "offset")) {
      // 156 on the servers: outside a statement's own query every bare operand has taken its own ORDER BY
      // (operandIn), so one still here follows a parenthesised body or last operand, which takes none.
      ctx.croak("ORDER BY follows a parenthesised query only in a statement's own query");
    }
    const query = tail(ctx, body, start, withClause);
    if (whole) checkTies(query);
    return query;
  }

  const readWith = (ctx: Ctx): Cte[] => {
    ctx.next();
    if (isWord(ctx.peek(), "xmlnamespaces") && isPunc(ctx.peekAhead(1), "(")) {
      return ctx.croak("WITH XMLNAMESPACES is not supported yet");
    }
    const ctes: Cte[] = [];
    do {
      const at = ctx.position();
      const name = readName(ctx, "a CTE name");
      const columns = isPunc(ctx.peek(), "(") ? nameList(ctx, "a column name") : undefined;
      expectWord(ctx, "as");
      expectPunc(ctx, "(");
      if (isWord(ctx.peek(), "with")) ctx.croak("A CTE takes no WITH of its own");
      const query = readQuery(ctx, NONE, false);
      expectPunc(ctx, ")");
      ctes.push({ name, ...(columns !== undefined && { columns }), query, span: ctx.spanFrom(at) });
    } while (eatPunc(ctx, ","));
    return ctes;
  };

  /** A subquery's query, the cursor on SELECT or `(`. */
  const subquery = (ctx: Ctx): Query => {
    if (isWord(ctx.peek(), "with")) return ctx.croak("A subquery takes no WITH");
    return readQuery(ctx, NONE, false);
  };

  /** `( query )`, the cursor on `(`: the query inside, its own parentheses kept where doubled. */
  const parenSubquery = (ctx: Ctx): Query => {
    expectPunc(ctx, "(");
    if (isWord(ctx.peek(), "with")) return ctx.croak("A subquery takes no WITH");
    if (!isWord(ctx.peek(), "select") && !isPunc(ctx.peek(), "(")) return expected(ctx, "a query");
    const query = readQuery(ctx, NONE, false);
    expectPunc(ctx, ")");
    return query;
  };

  // --- views ---

  const VIEW_OPTIONS = ["schemabinding", "encryption", "view_metadata"] as const;

  const view = (ctx: Ctx): ViewStmt => {
    const start = ctx.position();
    const alter = ctx.next()!.value === "alter";
    let orAlter = false;
    if (!alter && isWord(ctx.peek(), "or")) {
      ctx.next();
      expectWord(ctx, "alter");
      orAlter = true;
    }
    expectWord(ctx, "view");
    const nameStart = ctx.position();
    const nameTok = ctx.peek();
    const name = objectName(ctx, 3, "a view name");
    if (name.length > 2) {
      // Error 166 on the servers (a check, made here): a view is created in the current database.
      ctx.croak("A view's name has at most 2 parts (no database)", nameStart, ctx.position());
    }
    if (name.at(-1)!.startsWith("#") && nameTok !== null) {
      // Error 4103 on the servers (a check, made here).
      ctx.croak("A view can't be temporary", nameStart, ctx.position());
    }
    const columns = isPunc(ctx.peek(), "(") ? nameList(ctx, "a column name") : undefined;
    let options: ViewStmt["options"];
    if (eatWord(ctx, "with")) {
      options = [];
      do {
        const tok = ctx.peek();
        if (tok?.type !== "ident" || !(VIEW_OPTIONS as readonly string[]).includes(tok.value)) {
          // Error 195 on the servers (a check, made here): not a view option.
          return ctx.croak(
            `Expected SCHEMABINDING, ENCRYPTION or VIEW_METADATA but found ${tok?.type === "ident" ? `"${rawName(tok)}"` : describeFound(tok)}`,
            tok?.position.start,
            tok?.position.end,
          );
        }
        options.push(ctx.next()!.value as (typeof VIEW_OPTIONS)[number]);
      } while (eatPunc(ctx, ","));
    }
    expectWord(ctx, "as");
    // The servers parse an assignment in a view (it fails as an undeclared variable, 137), never INTO (156).
    const query = readQuery(ctx, { assign: true, into: false }, true);
    let checkOption = false;
    if (isWord(ctx.peek(), "with") && isWord(ctx.peekAhead(1), "check")) {
      ctx.next();
      ctx.next();
      expectWord(ctx, "option");
      checkOption = true;
    }
    return {
      kind: alter ? "alterView" : "createView",
      ...(orAlter && { orAlter: true as const }),
      name,
      ...(columns !== undefined && { columns }),
      ...(options !== undefined && { options }),
      query,
      ...(checkOption && { checkOption: true as const }),
      span: ctx.spanFrom(start),
    };
  };

  return {
    statementQuery: (ctx) => readQuery(ctx, { assign: true, into: true }, true, true),
    subquery,
    parenSubquery,
    view,
  };
};
