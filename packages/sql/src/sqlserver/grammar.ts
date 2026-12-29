// The SQL Server 2022 / 2019 expression grammar, and the statement roots it
// sits under. Unexported until the dialect ships.
//
// T-SQL has no boolean values, so a scalar expression and a search condition
// are two grammars over one set of layers, highest first (measured on both
// servers by evaluation, test/sqlserver/expression-rows.ts):
//
//   9 primary     literals, names, calls and special forms, `( … )`
//   8 collate     x COLLATE name                       (postfix, once)
//   7 ~           prefix
//   6 * / %                                            (left)
//   5 + - & ^ | << >>, AT TIME ZONE (right operand at 6), prefix + and -
//                 (their operand read at 6, wherever they stand)      (left)
//   4 predicate   comparisons, [NOT] BETWEEN / IN / LIKE, IS [NOT] NULL,
//                 IS [NOT] DISTINCT FROM                (one step: they don't chain)
//   3 NOT         prefix
//   2 AND, 1 OR                                         (left)
//
// Each node is a scalar or a condition by kind (`isCondition`). The parse
// checks kinds where operators meet operands: scalar operators, predicates,
// call arguments and the select list take scalars; NOT, AND, OR, a searched
// CASE's WHEN and IIF's test take conditions; a parenthesised group holds
// either and becomes whichever it holds. So `((1)) = 1` and `((1 = 1))` parse
// while `(1 < 2) = 1` and `SELECT (1 = 1)` are refused, as on the servers.
//
// The layers are hand-written loops and recursive descent, one stack frame or
// two per layer, so deep nesting stays off the stack's limit (SECURITY.md).
// `createSqlserverGrammar(modes)` builds one grammar per QUOTED_IDENTIFIER
// setting, memoised by mode.
//
// Not parsed yet (T3b): windows (OVER), WITHIN GROUP, IGNORE / RESPECT NULLS,
// JSON_OBJECT / JSON_ARRAY, ODBC escapes, full-text predicates, `::` calls and
// member access after a non-name primary. Subqueries come with SELECT (T5).
// Each croaks "… not supported yet" where it starts. CREATE TABLE, ALTER TABLE
// and CREATE INDEX (T4) are tables.ts's, on these layers.

import {
  custom,
  defineGrammar,
  describeFound,
  type Grammar,
  makeRule,
  type ParseContext,
  ParseError,
  type Rule,
  type Span,
  type Token,
} from "@parser-kit/core";
import { createSqlserverLexer, rawName, type SqlserverTokenType } from "./lexer";
import { lexFlags, modeKey, parsingModes, type SqlserverMode } from "./modes";
import { RESERVED } from "./server-lists";
import { type TableStmt, tableRules } from "./tables";

type Ctx = ParseContext<SqlserverTokenType>;
type Tok = Token<SqlserverTokenType>;
type Pos = ReturnType<Ctx["position"]>;

// --- the AST ---

/** A data type in CAST, CONVERT and PARSE. Column types (T4) grow it. */
export interface DataType {
  kind: "dataType";
  /**
   * The type's name, as written: one or two parts (`int`, `dbo.MyType`); a
   * spelling of several words (`double precision`, `national character
   * varying`) is one part, its words joined by single spaces, lower case.
   */
  name: string[];
  /** Several words, not one name: printed bare as written. */
  words?: true;
  /** `(n)`, `(p, s)` or `(max)`, as written (`max` lower case). */
  args?: string[];
  /** `xml([CONTENT | DOCUMENT] schema_collection)`. */
  xml?: { form?: "content" | "document"; schema: string[] };
  span: Span;
}

/** The comparison operators, as the tree keeps them (`!=` apart from `<>`, as written). */
export const COMPARISONS = ["=", "<>", "!=", "<", ">", "<=", ">=", "!<", "!>"] as const;
export type Comparison = (typeof COMPARISONS)[number];

/** The binary operators of levels 5 and 6. */
export const ADDITIVE = ["+", "-", "&", "^", "|", "<<", ">>"] as const;
export const MULTIPLICATIVE = ["*", "/", "%"] as const;

export type Expr =
  | { kind: "name"; parts: string[]; span: Span }
  | { kind: "number"; raw: string; span: Span }
  | { kind: "money"; raw: string; span: Span }
  | { kind: "hex"; value: string; span: Span }
  | { kind: "string"; value: string; national?: true; span: Span }
  | { kind: "null"; span: Span }
  | { kind: "variable"; name: string; span: Span }
  | { kind: "globalVariable"; name: string; span: Span }
  /** `$IDENTITY`, `$ROWGUID`, `$action`, optionally qualified (`t.$IDENTITY`). */
  | { kind: "dollar"; name: string; qualifier?: string[]; span: Span }
  /** `[database.]$PARTITION.function(args)`. */
  | { kind: "partition"; database?: string; function: string; args: Expr[]; span: Span }
  | { kind: "unary"; op: "-" | "+" | "~" | "not"; operand: Expr; span: Span }
  /** Arithmetic, bitwise and shift operators, comparisons, and `and` / `or`. */
  | { kind: "binary"; op: string; left: Expr; right: Expr; span: Span }
  | { kind: "atTimeZone"; operand: Expr; zone: Expr; span: Span }
  | { kind: "collate"; operand: Expr; collation: string; span: Span }
  | { kind: "between"; operand: Expr; low: Expr; high: Expr; not?: true; span: Span }
  | { kind: "in"; operand: Expr; list: Expr[]; not?: true; span: Span }
  | { kind: "like"; operand: Expr; pattern: Expr; escape?: Expr; not?: true; span: Span }
  | { kind: "isNull"; operand: Expr; not?: true; span: Span }
  | { kind: "distinctFrom"; left: Expr; right: Expr; not?: true; span: Span }
  /**
   * A call: a one-part name as written bare (a quoted one-part name is never a
   * call on the servers), or a qualified name. `star` is `COUNT(*)` and its
   * kin; `quantifier` is DISTINCT or ALL before the arguments.
   */
  | { kind: "call"; name: string[]; args: Expr[]; quantifier?: "distinct" | "all"; star?: true; span: Span }
  /** CURRENT_TIMESTAMP, CURRENT_USER, SESSION_USER, SYSTEM_USER, USER: no parentheses. */
  | { kind: "niladic"; name: string; span: Span }
  | { kind: "case"; operand?: Expr; whens: { when: Expr; result: Expr }[]; else?: Expr; span: Span }
  | { kind: "iif"; condition: Expr; ifTrue: Expr; ifFalse: Expr; span: Span }
  | { kind: "cast"; expr: Expr; type: DataType; try?: true; span: Span }
  | { kind: "convert"; type: DataType; expr: Expr; style?: Expr; try?: true; span: Span }
  | { kind: "parse"; expr: Expr; type: DataType; culture?: Expr; try?: true; span: Span }
  | { kind: "nextValue"; sequence: string[]; span: Span }
  /**
   * TRIM: `TRIM(x)`, `TRIM(chars FROM x)` and 2022's `TRIM(LEADING | TRAILING |
   * BOTH chars FROM x)`. A word LEADING, TRAILING or BOTH with no characters
   * after it is the characters (a column), as 2019 reads `TRIM(BOTH FROM x)`.
   */
  | { kind: "trim"; side?: "leading" | "trailing" | "both"; chars?: Expr; from: Expr; span: Span };

export type ExprKind = Expr["kind"];

/** One item of a select list. */
export type SelectItem =
  | {
      kind: "expr";
      expr: Expr;
      /** The alias, without its quotes. */
      alias?: string;
      /** How it was written: `expr AS alias`, `expr alias` or `alias = expr`. */
      aliasForm?: "as" | "bare" | "equals";
      /** An alias written as a string (`'x'`, `N'x'`); otherwise a name. */
      aliasString?: true;
      /** A string alias written `N'…'`. */
      aliasNational?: true;
      span: Span;
    }
  /** `*` or `qualifier.*`. */
  | { kind: "star"; qualifier: string[]; span: Span };

/**
 * SELECT, with only its select list so far, the least statement the roots
 * need. T5 adds the other clauses as optional fields of the same node, so
 * these trees stay as they are.
 */
export type SelectStmt = { kind: "select"; items: SelectItem[]; span: Span };

/** A statement: SELECT (T3), and CREATE TABLE, ALTER TABLE and CREATE INDEX (T4, tables.ts). */
export type Stmt = SelectStmt | TableStmt;

// --- word lists ---

/** The words that start a statement, so a statement with no `;` ends before one. Later slices add theirs. */
export const STATEMENT_START: ReadonlySet<string> = new Set(["select", "create", "alter"]);

/** Reserved words a call may name (beside CAST and CONVERT, which have forms of their own). */
export const RESERVED_CALLS: ReadonlySet<string> = new Set(["coalesce", "nullif", "left", "right"]);

/** Reserved words read alone as a value. */
export const NILADIC: ReadonlySet<string> = new Set([
  "current_timestamp",
  "current_user",
  "session_user",
  "system_user",
  "user",
]);

/** Calls that take `*` as their argument. */
export const STAR_CALLS: ReadonlySet<string> = new Set(["count", "count_big", "checksum", "binary_checksum"]);

/** `$` words read as values (`$PARTITION` is a call form of its own). */
export const DOLLAR_VALUES: ReadonlySet<string> = new Set(["$action", "$identity", "$rowguid"]);

/**
 * Type spellings of several words, lower case, each a word path. A path the
 * servers read as one type; the longest match wins.
 */
const TYPE_WORDS: readonly string[][] = [
  ["double", "precision"],
  ["char", "varying"],
  ["character", "varying"],
  ["nchar", "varying"],
  ["binary", "varying"],
  ["national", "character", "varying"],
  ["national", "char", "varying"],
  ["national", "character"],
  ["national", "char"],
  ["national", "text"],
];

/** Types whose length can't be `max` (error 156 on both servers). */
const NO_MAX: ReadonlySet<string> = new Set(["char", "character", "nchar", "binary", "decimal", "numeric", "dec"]);

/** The calls T3a doesn't parse yet, by lower-case one-part name. */
const PENDING_CALLS: Readonly<Record<string, string>> = {
  json_object: "JSON_OBJECT",
  json_array: "JSON_ARRAY",
  contains: "CONTAINS",
  freetext: "FREETEXT",
};

// --- tokens ---

const isWord = (tok: Tok | null, ...words: string[]): tok is Tok & { type: "ident" } =>
  tok !== null && tok.type === "ident" && words.includes(tok.value);
const isPunc = (tok: Tok | null, value: string): tok is Tok & { type: "punc" } =>
  tok !== null && tok.type === "punc" && tok.value === value;
const isOp = (tok: Tok | null, ...ops: string[]): tok is Tok & { type: "op" } =>
  tok !== null && tok.type === "op" && ops.includes(tok.value);
const isReserved = (tok: Tok): boolean => tok.type === "ident" && RESERVED.has(tok.value.toUpperCase());
/** A token that names something: a bracketed or quoted name, or a bare word that isn't reserved. */
const isNameToken = (tok: Tok | null): boolean =>
  tok !== null && (tok.type === "qident" || (tok.type === "ident" && !isReserved(tok)));
const nameText = (tok: Tok): string => (tok.type === "ident" ? rawName(tok) : tok.value);

const expected = (ctx: Ctx, what: string): never =>
  ctx.croak(`Expected ${what} but found ${describeFound(ctx.peek())}`);
const expectPunc = (ctx: Ctx, value: string): Tok =>
  isPunc(ctx.peek(), value) ? ctx.next()! : expected(ctx, `"${value}"`);
const expectWord = (ctx: Ctx, word: string): Tok =>
  isWord(ctx.peek(), word) ? ctx.next()! : expected(ctx, word.toUpperCase());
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
  const tok = ctx.peek();
  return isNameToken(tok) ? nameText(ctx.next()!) : expected(ctx, what);
};

/** Refuses a node already read, at its span. */
const refuse = (message: string, span: Span): never => {
  throw new ParseError(message, span.start, span.end);
};
const pending = (ctx: Ctx, what: string): never => ctx.croak(`${what} not supported yet`);
const pendingSubquery = (ctx: Ctx): never => ctx.croak("subqueries are not supported yet");

// --- scalars and conditions ---

const CONDITION_OPS: ReadonlySet<string> = new Set([...COMPARISONS, "and", "or"]);

/** Whether a node is a search condition (it has no value: SQL Server has no booleans). */
export const isCondition = (e: Expr): boolean => {
  switch (e.kind) {
    case "binary":
      return CONDITION_OPS.has(e.op);
    case "unary":
      return e.op === "not";
    case "between":
    case "in":
    case "like":
    case "isNull":
    case "distinctFrom":
      return true;
    default:
      return false;
  }
};

const NOT_A_VALUE = "a condition can't be a value here (SQL Server has no boolean values)";
const NOT_A_CONDITION = "a value isn't a condition here (SQL Server has no boolean values)";
const scalarOnly = (e: Expr): Expr => (isCondition(e) ? refuse(NOT_A_VALUE, e.span) : e);
const conditionOnly = (e: Expr): Expr => (isCondition(e) ? e : refuse(NOT_A_CONDITION, e.span));

/** Words and operators that continue a condition after a scalar: what a scalar position refuses after it. */
const PREDICATE_WORDS: ReadonlySet<string> = new Set(["not", "between", "in", "like", "is", "and", "or"]);
const COMPARISON_STARTS: ReadonlySet<string> = new Set(["=", "<>", "!=", "<", ">", "<=", ">=", "!<", "!>", "!"]);
const startsConditionOperator = (tok: Tok | null): boolean =>
  tok !== null &&
  ((tok.type === "ident" && PREDICATE_WORDS.has(tok.value)) || (tok.type === "op" && COMPARISON_STARTS.has(tok.value)));

/** The pairs the servers join into one comparison across blanks and comments (`> =`, `! <`). */
const JOINED: Readonly<Record<string, readonly string[]>> = {
  ">": ["="],
  "<": ["=", ">"],
  "!": ["=", "<", ">"],
};

// --- the grammar factory ---

export interface SqlserverGrammar {
  /** One scalar expression and the end of input. */
  expression: Grammar<Expr, SqlserverTokenType>;
  /** One search condition and the end of input. */
  condition: Grammar<Expr, SqlserverTokenType>;
  /** The scalar expression rule itself, for statement rules built on it. */
  expr: Rule<Expr, SqlserverTokenType>;
  /** The search condition rule itself. */
  cond: Rule<Expr, SqlserverTokenType>;
  /** One statement, an optional `;`, and the end of input. */
  statement: Grammar<Stmt, SqlserverTokenType>;
  /**
   * Statements, each ended by `;` or by the next statement's first word (T-SQL
   * needs no `;`). An empty statement yields nothing; `diagnose` recovers at
   * each `;` and at a statement's first word.
   */
  statements: Grammar<Stmt[], SqlserverTokenType>;
}

const built = new Map<string, SqlserverGrammar>();

/** The grammar for one mode list, built on first use and kept (two at most: QUOTED_IDENTIFIER ON and OFF). */
export const createSqlserverGrammar = (modes: Iterable<string> = []): SqlserverGrammar => {
  const names = [...modes];
  const key = modeKey(names);
  let grammar = built.get(key);
  if (grammar === undefined) {
    grammar = buildGrammar(parsingModes(names));
    built.set(key, grammar);
  }
  return grammar;
};

const buildGrammar = (modes: readonly SqlserverMode[]): SqlserverGrammar => {
  // --- names ---

  /**
   * A dotted name from its first token (a name or a `.`): its parts, `""` for
   * an empty one (`a..b`, `.a`). Stops before `.*` and before a `$` word after
   * a dot, which the caller reads.
   */
  const dottedParts = (ctx: Ctx): string[] => {
    const parts: string[] = [];
    if (isPunc(ctx.peek(), ".")) parts.push("");
    else parts.push(nameText(ctx.next()!));
    while (isPunc(ctx.peek(), ".")) {
      const after = ctx.peekAhead(1);
      if (isOp(after, "*") || after?.type === "dollar") break;
      ctx.next();
      const tok = ctx.peek();
      if (isNameToken(tok)) parts.push(nameText(ctx.next()!));
      else if (isPunc(tok, ".")) parts.push("");
      else return expected(ctx, "a name");
    }
    return parts;
  };

  /** A qualified object name of at most `max` parts, no empty ones (a sequence, a type). */
  const objectName = (ctx: Ctx, max: number, what: string): string[] => {
    const start = ctx.position();
    const parts = [readName(ctx, what)];
    while (eatPunc(ctx, ".")) parts.push(readName(ctx, "a name"));
    if (parts.length > max) {
      // Error 117 on the servers (a check, made here): too many prefixes.
      ctx.croak(`${what[0]!.toUpperCase()}${what.slice(1)} has at most ${max} parts`, start, ctx.position());
    }
    return parts;
  };

  // --- data types ---

  const dataType = (ctx: Ctx): DataType => {
    const start = ctx.position();
    const tok = ctx.peek();
    let name: string[] | undefined;
    let words = false;
    if (tok?.type === "ident") {
      // The longest word path that matches.
      let best: string[] | undefined;
      for (const path of TYPE_WORDS) {
        if (
          path.every((word, i) => isWord(ctx.peekAhead(i), word)) &&
          (best === undefined || path.length > best.length)
        )
          best = path;
      }
      if (best !== undefined) {
        for (const _ of best) ctx.next();
        name = [best.join(" ")];
        words = true;
      }
    }
    name ??= objectName(ctx, 2, "a type name");
    const node: DataType = {
      kind: "dataType",
      name,
      ...(words && { words: true as const }),
      span: ctx.spanFrom(start),
    };
    // A one-part name, bracketed or not: `[char](max)` is refused as `char(max)` is.
    const single = name.length === 1 ? name[0]!.toLowerCase() : undefined;
    // `xml(schema)` takes a schema collection; `xml(1)` and `xml(max)` are lengths, as for any type.
    const after = ctx.peekAhead(1);
    const lengthNext = after?.type === "number" || (isWord(after, "max") && isPunc(ctx.peekAhead(2), ")"));
    if (single === "xml" && isPunc(ctx.peek(), "(") && !lengthNext) {
      ctx.next();
      // CONTENT and DOCUMENT are keywords there: `xml(content)` is error 102.
      const form = isWord(ctx.peek(), "content", "document") ? ctx.next()!.value : undefined;
      const schema = objectName(ctx, 2, "an xml schema collection name");
      expectPunc(ctx, ")");
      node.xml = { ...(form !== undefined && { form: form as "content" | "document" }), schema };
    } else if (isPunc(ctx.peek(), "(")) {
      ctx.next();
      const args: string[] = [];
      if (isWord(ctx.peek(), "max") && isPunc(ctx.peekAhead(1), ")")) {
        if (single !== undefined && NO_MAX.has(single)) ctx.croak(`${single.toUpperCase()} takes no MAX length`);
        ctx.next();
        args.push("max");
      } else {
        args.push(typeNumber(ctx));
        if (eatPunc(ctx, ",")) args.push(typeNumber(ctx));
      }
      expectPunc(ctx, ")");
      node.args = args;
    }
    return { ...node, span: ctx.spanFrom(start) };
  };

  /** A type's length, precision or scale: an unsigned integer as written. */
  const typeNumber = (ctx: Ctx): string => {
    const tok = ctx.peek();
    if (tok?.type !== "number" || !/^\d+$/.test(tok.value)) return expected(ctx, "a whole number");
    return ctx.next()!.value;
  };

  // --- the layers ---

  // The layers refer to each other through these: plain functions and direct
  // calls keep each nesting level's stack short.

  /** Level 9 and its postfixes, then COLLATE (level 8). */
  const postfix = (ctx: Ctx): Expr => {
    const start = ctx.position();
    let e = primary(ctx);
    // After a name every dot is read; a dot here follows a value or a call.
    const tok = ctx.peek();
    if (isPunc(tok, ".")) pending(ctx, "member access after a value is");
    if (isOp(tok, "::")) pending(ctx, "`::` calls are");
    if (isWord(ctx.peek(), "collate")) {
      scalarOnly(e);
      ctx.next();
      const collation = collationName(ctx);
      e = { kind: "collate", operand: e, collation, span: ctx.spanFrom(start) };
      if (isWord(ctx.peek(), "collate")) ctx.croak("COLLATE doesn't follow COLLATE (parenthesise the first)");
    }
    return e;
  };

  /** A collation: a bare name only (no quotes, brackets or dots on the servers). */
  const collationName = (ctx: Ctx): string => {
    const tok = ctx.peek();
    if (tok?.type !== "ident" || isReserved(tok)) return expected(ctx, "a collation name");
    return rawName(ctx.next()!);
  };

  /** Prefix `+`, `-` (their operand read at level 6) and `~` (level 7), or a postfix expression. */
  const unary = (ctx: Ctx): Expr => {
    const tok = ctx.peek();
    if (isOp(tok, "-", "+")) {
      const start = ctx.position();
      ctx.next();
      const operand = scalarOnly(scalar(ctx, 6));
      return { kind: "unary", op: tok.value as "-" | "+", operand, span: ctx.spanFrom(start) };
    }
    if (isOp(tok, "~")) {
      const start = ctx.position();
      ctx.next();
      const operand = scalarOnly(unary(ctx));
      return { kind: "unary", op: "~", operand, span: ctx.spanFrom(start) };
    }
    return postfix(ctx);
  };

  /** The binary operator at the cursor, with its level, or null. */
  const binaryAt = (ctx: Ctx): { op: string; level: number } | null => {
    const tok = ctx.peek();
    if (tok === null) return null;
    if (tok.type === "op") {
      if ((MULTIPLICATIVE as readonly string[]).includes(tok.value)) return { op: tok.value, level: 6 };
      if ((ADDITIVE as readonly string[]).includes(tok.value)) return { op: tok.value, level: 5 };
      return null;
    }
    if (isWord(tok, "at") && isWord(ctx.peekAhead(1), "time") && isWord(ctx.peekAhead(2), "zone")) {
      return { op: "at time zone", level: 5 };
    }
    return null;
  };

  /** Levels 5 to 9: left-associative climbing from `min` (5 or 6). */
  const scalar = (ctx: Ctx, min = 5): Expr => {
    const start = ctx.position();
    let left = unary(ctx);
    for (let found = binaryAt(ctx); found !== null && found.level >= min; found = binaryAt(ctx)) {
      if (isCondition(left)) ctx.croak(NOT_A_VALUE);
      const { op, level } = found;
      ctx.next();
      if (op === "at time zone") {
        ctx.next();
        ctx.next();
      }
      const right = scalarOnly(scalar(ctx, level + 1));
      left =
        op === "at time zone"
          ? { kind: "atTimeZone", operand: left, zone: right, span: ctx.spanFrom(start) }
          : { kind: "binary", op, left, right, span: ctx.spanFrom(start) };
    }
    return left;
  };

  /** A comparison operator at the cursor, joined from two pieces where the servers join them, or null. */
  const comparisonAt = (ctx: Ctx): { op: Comparison; width: number } | null => {
    const tok = ctx.peek();
    if (tok === null || tok.type !== "op") return null;
    const second = ctx.peekAhead(1);
    const joins = JOINED[tok.value];
    if (joins !== undefined && second?.type === "op" && joins.includes(second.value)) {
      return { op: (tok.value + second.value) as Comparison, width: 2 };
    }
    if ((COMPARISONS as readonly string[]).includes(tok.value)) return { op: tok.value as Comparison, width: 1 };
    return null;
  };

  /** One predicate step after a scalar operand, or the operand when none follows. */
  const predicate = (ctx: Ctx): Expr => {
    const start = ctx.position();
    const left = scalar(ctx);
    const step = predicateTail(ctx, left, start);
    if (step !== left) {
      // Comparisons and predicates don't chain (102 / 156 on the servers).
      if (
        comparisonAt(ctx) !== null ||
        isWord(ctx.peek(), "between", "in", "like", "is") ||
        (isWord(ctx.peek(), "not") && isWord(ctx.peekAhead(1), "between", "in", "like"))
      ) {
        ctx.croak("comparisons and predicates don't chain (parenthesise one and compare its value)");
      }
    }
    return step;
  };

  const predicateTail = (ctx: Ctx, left: Expr, start: Pos): Expr => {
    const tok = ctx.peek();
    if (tok === null) return left;
    if (isOp(tok, "!") && comparisonAt(ctx) === null) ctx.croak('Expected "=", "<" or ">" after "!"');
    const comparison = comparisonAt(ctx);
    const not = isWord(tok, "not") && isWord(ctx.peekAhead(1), "between", "in", "like");
    const word = not ? ctx.peekAhead(1) : tok;
    if (comparison === null && !isWord(word, "between", "in", "like", "is")) return left;
    if (isCondition(left)) ctx.croak("comparisons and predicates don't chain (parenthesise one and compare its value)");
    const close = <T extends { kind: string }>(node: T): Expr =>
      ({ ...node, ...(not && { not: true }), span: ctx.spanFrom(start) }) as unknown as Expr;
    if (comparison !== null) {
      for (let i = 0; i < comparison.width; i++) ctx.next();
      if (isWord(ctx.peek(), "any", "some", "all") && isPunc(ctx.peekAhead(1), "(")) pendingSubquery(ctx);
      const right = scalarOnly(scalar(ctx));
      return { kind: "binary", op: comparison.op, left, right, span: ctx.spanFrom(start) };
    }
    if (not) ctx.next();
    const keyword = ctx.next()!.value;
    switch (keyword) {
      case "between": {
        const low = scalarOnly(scalar(ctx));
        expectWord(ctx, "and");
        const high = scalarOnly(scalar(ctx));
        return close({ kind: "between", operand: left, low, high });
      }
      case "in": {
        expectPunc(ctx, "(");
        if (isWord(ctx.peek(), "select", "with")) pendingSubquery(ctx);
        const list = [scalarOnly(expression(ctx))];
        while (eatPunc(ctx, ",")) list.push(scalarOnly(expression(ctx)));
        expectPunc(ctx, ")");
        return close({ kind: "in", operand: left, list });
      }
      case "like": {
        const pattern = scalarOnly(scalar(ctx));
        const escaped = eatWord(ctx, "escape") ? scalarOnly(scalar(ctx)) : undefined;
        return close({ kind: "like", operand: left, pattern, ...(escaped !== undefined && { escape: escaped }) });
      }
      default: {
        // IS [NOT] NULL | IS [NOT] DISTINCT FROM
        const isNot = eatWord(ctx, "not");
        if (eatWord(ctx, "null")) {
          return { kind: "isNull", operand: left, ...(isNot && { not: true as const }), span: ctx.spanFrom(start) };
        }
        if (!isWord(ctx.peek(), "distinct")) return expected(ctx, "NULL or DISTINCT FROM");
        ctx.next();
        expectWord(ctx, "from");
        const right = scalarOnly(scalar(ctx));
        return { kind: "distinctFrom", left, right, ...(isNot && { not: true as const }), span: ctx.spanFrom(start) };
      }
    }
  };

  /** Level 3: prefix NOT, or a predicate (EXISTS pending). */
  const notLevel = (ctx: Ctx): Expr => {
    const tok = ctx.peek();
    if (isWord(tok, "not")) {
      const start = ctx.position();
      ctx.next();
      const operand = conditionOnly(notLevel(ctx));
      return { kind: "unary", op: "not", operand, span: ctx.spanFrom(start) };
    }
    if (isWord(tok, "exists")) pendingSubquery(ctx);
    return predicate(ctx);
  };

  /** Levels 1 and 2: AND over OR, left-associative climbing. A scalar comes back as it is. */
  const logical = (ctx: Ctx, min = 1): Expr => {
    const start = ctx.position();
    let left = notLevel(ctx);
    for (let tok = ctx.peek(); isWord(tok, "or", "and"); tok = ctx.peek()) {
      const level = tok.value === "or" ? 1 : 2;
      if (level < min) break;
      conditionOnly(left);
      ctx.next();
      const right = conditionOnly(logical(ctx, level + 1));
      left = { kind: "binary", op: tok.value, left, right, span: ctx.spanFrom(start) };
    }
    return left;
  };

  /** A scalar expression: no condition, and none may follow it. */
  const expression = (ctx: Ctx): Expr => {
    const e = scalarOnly(scalar(ctx));
    if (startsConditionOperator(ctx.peek())) ctx.croak(NOT_A_VALUE);
    return e;
  };
  /** A search condition. */
  const condition = (ctx: Ctx): Expr => conditionOnly(logical(ctx));

  // --- primaries ---

  const exprList = (ctx: Ctx): Expr[] => {
    const items = [expression(ctx)];
    while (eatPunc(ctx, ",")) items.push(expression(ctx));
    return items;
  };

  /** `( … )`: a condition or a scalar, or a pending subquery. */
  const parenthesised = (ctx: Ctx): Expr => {
    ctx.next();
    if (isWord(ctx.peek(), "select", "with")) pendingSubquery(ctx);
    const inner = logical(ctx);
    expectPunc(ctx, ")");
    return inner;
  };

  const primary = (ctx: Ctx): Expr => {
    const tok = ctx.peek();
    if (tok === null) return expected(ctx, "an expression");
    const start = ctx.position();
    switch (tok.type) {
      case "number":
        ctx.next();
        return { kind: "number", raw: tok.value, span: tok.position };
      case "money":
        ctx.next();
        return { kind: "money", raw: tok.value, span: tok.position };
      case "binary":
        ctx.next();
        return { kind: "hex", value: tok.value, span: tok.position };
      case "string":
        ctx.next();
        return { kind: "string", value: tok.value, span: tok.position };
      case "nstring":
        ctx.next();
        return { kind: "string", value: tok.value, national: true, span: tok.position };
      case "variable":
        ctx.next();
        return { kind: "variable", name: tok.value, span: tok.position };
      case "sysvar":
        ctx.next();
        return { kind: "globalVariable", name: tok.value, span: tok.position };
      case "dollar":
        return dollar(ctx, start);
      case "punc":
        if (tok.value === "(") return parenthesised(ctx);
        if (tok.value === "{") return pending(ctx, "ODBC escapes are");
        if (tok.value === ".") return nameOrCall(ctx, start);
        break;
      case "qident":
        return nameOrCall(ctx, start);
      case "ident":
        return wordAtom(ctx, tok, start);
    }
    return expected(ctx, "an expression");
  };

  /** `$IDENTITY` and kin, or `$PARTITION.f(args)`, the cursor on the `$` word. */
  const dollar = (ctx: Ctx, start: Pos, qualifier?: string[]): Expr => {
    const tok = ctx.next()!;
    if (tok.value === "$partition") {
      if (qualifier !== undefined && qualifier.length > 1)
        ctx.croak("$PARTITION takes at most a database name before it");
      expectPunc(ctx, ".");
      const fn = readName(ctx, "a partition function name");
      expectPunc(ctx, "(");
      const args = exprList(ctx);
      expectPunc(ctx, ")");
      return {
        kind: "partition",
        ...(qualifier !== undefined && { database: qualifier[0]! }),
        function: fn,
        args,
        span: ctx.spanFrom(start),
      };
    }
    if (!DOLLAR_VALUES.has(tok.value)) {
      // Error 126 on the servers (a check, made here): an unknown pseudocolumn.
      return ctx.croak(`Unknown $ word ${rawName(tok)}`, tok.position.start, tok.position.end);
    }
    return {
      kind: "dollar",
      name: rawName(tok),
      ...(qualifier !== undefined && { qualifier }),
      span: ctx.spanFrom(start),
    };
  };

  /** A name, a qualified `$` word, or a call by a qualified or quoted name, the cursor on its first token. */
  const nameOrCall = (ctx: Ctx, start: Pos): Expr => {
    const first = ctx.peek()!;
    const parts = dottedParts(ctx);
    if (isPunc(ctx.peek(), ".") && ctx.peekAhead(1)?.type === "dollar") {
      ctx.next();
      return dollar(ctx, start, parts);
    }
    if (isPunc(ctx.peek(), ".") && isOp(ctx.peekAhead(1), "*")) {
      return ctx.croak("`qualifier.*` stands only in a select list or COUNT(*)");
    }
    if (isPunc(ctx.peek(), "(")) {
      if (parts.length === 1 && first.type === "qident") {
        ctx.croak("A quoted one-part name can't be called (only a bare one or a qualified one)");
      }
      if (parts.includes("")) ctx.croak("A called name has no empty parts");
      return call(ctx, parts, start);
    }
    return { kind: "name", parts, span: ctx.spanFrom(start) };
  };

  /** A plain call's arguments, the cursor on `(`. */
  const call = (ctx: Ctx, name: string[], start: Pos): Expr => {
    ctx.next();
    const one = name.length === 1 ? name[0]!.toLowerCase() : undefined;
    const node: { kind: "call"; name: string[]; args: Expr[]; quantifier?: "distinct" | "all"; star?: true } = {
      kind: "call",
      name,
      args: [],
    };
    if (isOp(ctx.peek(), "*") && one !== undefined && STAR_CALLS.has(one)) {
      ctx.next();
      node.star = true;
    } else if (!isPunc(ctx.peek(), ")")) {
      if (isWord(ctx.peek(), "distinct", "all")) node.quantifier = ctx.next()!.value as "distinct" | "all";
      node.args = exprList(ctx);
    }
    expectPunc(ctx, ")");
    if (one === "coalesce" && node.args.length < 2)
      ctx.croak("COALESCE takes at least 2 arguments", start, ctx.position());
    if (one === "nullif" && node.args.length !== 2) ctx.croak("NULLIF takes 2 arguments", start, ctx.position());
    afterCall(ctx);
    return { ...node, span: ctx.spanFrom(start) };
  };

  /** What T3a doesn't read after a call yet. */
  const afterCall = (ctx: Ctx): void => {
    const tok = ctx.peek();
    if (isWord(tok, "over")) pending(ctx, "windows (OVER) are");
    if (isWord(tok, "within") && isWord(ctx.peekAhead(1), "group")) pending(ctx, "WITHIN GROUP is");
    if (isWord(tok, "ignore", "respect") && isWord(ctx.peekAhead(1), "nulls"))
      pending(ctx, "IGNORE NULLS and RESPECT NULLS are");
  };

  /** An atom that starts with a word. */
  const wordAtom = (ctx: Ctx, tok: Tok, start: Pos): Expr => {
    const word = tok.value;
    const next = ctx.peekAhead(1);
    const opens = isPunc(next, "(");
    switch (word) {
      case "null":
        ctx.next();
        return { kind: "null", span: tok.position };
      case "case":
        return caseExpr(ctx, start);
      case "cast":
      case "try_cast":
        if (opens) return castExpr(ctx, start);
        break;
      case "convert":
      case "try_convert":
        if (opens) return convertExpr(ctx, start);
        break;
      case "parse":
      case "try_parse":
        if (opens) return parseExpr(ctx, start);
        break;
      case "iif":
        if (opens) return iifExpr(ctx, start);
        break;
      case "trim":
        if (opens) return trimExpr(ctx, start);
        break;
      case "next":
        if (isWord(next, "value") && isWord(ctx.peekAhead(2), "for")) return nextValue(ctx, start);
        break;
      case "exists":
        return pendingSubquery(ctx);
    }
    if (opens && PENDING_CALLS[word] !== undefined) return pending(ctx, `${PENDING_CALLS[word]} is`);
    if (NILADIC.has(word)) {
      if (opens) ctx.croak(`${word.toUpperCase()} takes no parentheses`, next!.position.start, next!.position.end);
      ctx.next();
      return { kind: "niladic", name: rawName(tok), span: tok.position };
    }
    if (isReserved(tok)) {
      if (opens && RESERVED_CALLS.has(word)) {
        ctx.next();
        return call(ctx, [rawName(tok)], start);
      }
      return expected(ctx, "an expression");
    }
    return nameOrCall(ctx, start);
  };

  const caseExpr = (ctx: Ctx, start: Pos): Expr => {
    ctx.next();
    // `CASE END` and `CASE 1 ELSE 2 END` lack their WHEN (156 on the servers).
    if (isWord(ctx.peek(), "end", "else")) return expected(ctx, "WHEN");
    const operand = isWord(ctx.peek(), "when") ? undefined : expression(ctx);
    const whens: { when: Expr; result: Expr }[] = [];
    while (eatWord(ctx, "when")) {
      const when = operand === undefined ? condition(ctx) : expression(ctx);
      expectWord(ctx, "then");
      whens.push({ when, result: expression(ctx) });
    }
    if (whens.length === 0) return expected(ctx, "WHEN");
    const otherwise = eatWord(ctx, "else") ? expression(ctx) : undefined;
    expectWord(ctx, "end");
    return {
      kind: "case",
      ...(operand !== undefined && { operand }),
      whens,
      ...(otherwise !== undefined && { else: otherwise }),
      span: ctx.spanFrom(start),
    };
  };

  const isTry = (ctx: Ctx): boolean => ctx.peek()!.value.startsWith("try_");

  const castExpr = (ctx: Ctx, start: Pos): Expr => {
    const tried = isTry(ctx);
    ctx.next();
    ctx.next();
    const e = expression(ctx);
    expectWord(ctx, "as");
    const type = dataType(ctx);
    expectPunc(ctx, ")");
    return { kind: "cast", expr: e, type, ...(tried && { try: true as const }), span: ctx.spanFrom(start) };
  };

  const convertExpr = (ctx: Ctx, start: Pos): Expr => {
    const tried = isTry(ctx);
    ctx.next();
    ctx.next();
    const type = dataType(ctx);
    expectPunc(ctx, ",");
    const e = expression(ctx);
    const style = eatPunc(ctx, ",") ? expression(ctx) : undefined;
    expectPunc(ctx, ")");
    return {
      kind: "convert",
      type,
      expr: e,
      ...(style !== undefined && { style }),
      ...(tried && { try: true as const }),
      span: ctx.spanFrom(start),
    };
  };

  const parseExpr = (ctx: Ctx, start: Pos): Expr => {
    const tried = isTry(ctx);
    ctx.next();
    ctx.next();
    const e = expression(ctx);
    expectWord(ctx, "as");
    const type = dataType(ctx);
    const culture = eatWord(ctx, "using") ? expression(ctx) : undefined;
    expectPunc(ctx, ")");
    return {
      kind: "parse",
      expr: e,
      type,
      ...(culture !== undefined && { culture }),
      ...(tried && { try: true as const }),
      span: ctx.spanFrom(start),
    };
  };

  const iifExpr = (ctx: Ctx, start: Pos): Expr => {
    ctx.next();
    ctx.next();
    const test = condition(ctx);
    expectPunc(ctx, ",");
    const ifTrue = expression(ctx);
    expectPunc(ctx, ",");
    const ifFalse = expression(ctx);
    expectPunc(ctx, ")");
    return { kind: "iif", condition: test, ifTrue, ifFalse, span: ctx.spanFrom(start) };
  };

  /** TRIM's side form, `LEADING | TRAILING | BOTH chars FROM x )`, the cursor on the side word. */
  const trimSide = makeRule<Expr, SqlserverTokenType>({
    parse: (ctx) => {
      const start = ctx.position();
      const side = ctx.next()!.value as "leading" | "trailing" | "both";
      const chars = expression(ctx);
      expectWord(ctx, "from");
      const from = expression(ctx);
      expectPunc(ctx, ")");
      return { kind: "trim", side, chars, from, span: ctx.spanFrom(start) };
    },
    first: () => [],
    expected: () => "LEADING, TRAILING or BOTH",
  });

  const trimExpr = (ctx: Ctx, start: Pos): Expr => {
    ctx.next();
    ctx.next();
    // A side word is the side where characters and FROM follow it (2022's
    // reading, `TRIM(LEADING -1 FROM x)` included); otherwise it is a column,
    // as 2019 reads `TRIM(BOTH FROM x)` and `TRIM(LEADING -1)`.
    if (isWord(ctx.peek(), "leading", "trailing", "both") && startsCharacters(ctx.peekAhead(1))) {
      // Before a sign or `(` the word may still be a column or a call (`TRIM(LEADING -1)`,
      // `TRIM(LEADING(1))`, as 2019 reads them): it is the side only where a FROM follows at
      // the TRIM's own depth, which a scan ahead decides (once per TRIM, so nested ones stay
      // cheap). Elsewhere it is the side form, whose own error stands.
      // A parenthesis that is empty or holds a top-level comma is a call's arguments
      // (`TRIM(LEADING(1, 2) FROM x)`), never the side's one expression.
      const next = ctx.peekAhead(1);
      const ambiguous = isOp(next, "-", "+") || isPunc(next, "(");
      if (!ambiguous || (fromFollows(ctx) && !(isPunc(next, "(") && argumentList(ctx)))) {
        const { span: _, ...node } = trimSide.parse(ctx) as Extract<Expr, { kind: "trim" }>;
        return { ...node, span: ctx.spanFrom(start) };
      }
    }
    const first = expression(ctx);
    let chars: Expr | undefined;
    let from = first;
    if (eatWord(ctx, "from")) {
      chars = first;
      from = expression(ctx);
    }
    expectPunc(ctx, ")");
    return {
      kind: "trim",
      ...(chars !== undefined && { chars }),
      from,
      span: ctx.spanFrom(start),
    };
  };

  /** Whether a FROM stands at depth 0 before the `)` that closes TRIM, the cursor on its side word. */
  const fromFollows = (ctx: Ctx): boolean => {
    let depth = 0;
    for (let i = 1; ; i++) {
      const tok = ctx.peekAhead(i);
      if (tok === null) return false;
      if (isPunc(tok, "(")) depth++;
      else if (isPunc(tok, ")")) {
        if (depth === 0) return false;
        depth--;
      } else if (depth === 0 && isWord(tok, "from")) return true;
    }
  };

  /** Whether the parenthesis after TRIM's side word is empty or holds a comma at its own depth. */
  const argumentList = (ctx: Ctx): boolean => {
    if (isPunc(ctx.peekAhead(2), ")")) return true;
    let depth = 1;
    for (let i = 2; ; i++) {
      const tok = ctx.peekAhead(i);
      if (tok === null) return false;
      if (isPunc(tok, "(")) depth++;
      else if (isPunc(tok, ")")) {
        if (--depth === 0) return false;
      } else if (depth === 1 && isPunc(tok, ",")) return true;
    }
  };

  /** Whether a token after TRIM's side word may start its characters. */
  const startsCharacters = (tok: Tok | null): boolean => {
    if (tok === null) return false;
    switch (tok.type) {
      case "ident":
        return !isWord(tok, "from", "collate", "at", "as");
      case "punc":
        return tok.value === "(" || tok.value === "{" || tok.value === ".";
      case "op":
        return tok.value === "-" || tok.value === "+" || tok.value === "~";
      default:
        return true;
    }
  };

  const nextValue = (ctx: Ctx, start: Pos): Expr => {
    ctx.next();
    ctx.next();
    ctx.next();
    const sequence = objectName(ctx, 3, "a sequence name");
    if (isWord(ctx.peek(), "over")) pending(ctx, "NEXT VALUE FOR … OVER is");
    return { kind: "nextValue", sequence, span: ctx.spanFrom(start) };
  };

  // --- the SELECT list ---

  /** Whether a token can be an alias written bare or after AS: a name, never a statement's first word. */
  const isAliasToken = (tok: Tok | null): boolean =>
    isNameToken(tok) && !(tok!.type === "ident" && STATEMENT_START.has(tok!.value));

  const selectItem = (ctx: Ctx): SelectItem => {
    const start = ctx.position();
    const tok = ctx.peek();
    // `*`
    if (isOp(tok, "*")) {
      ctx.next();
      return { kind: "star", qualifier: [], span: ctx.spanFrom(start) };
    }
    // `alias = expr`: a one-token alias, then `=`.
    if (
      tok !== null &&
      (isAliasToken(tok) || tok.type === "string" || tok.type === "nstring") &&
      isOp(ctx.peekAhead(1), "=")
    ) {
      ctx.next();
      ctx.next();
      const expr = expression(ctx);
      return {
        kind: "expr",
        expr,
        alias: nameText(tok),
        aliasForm: "equals",
        ...(tok.type !== "ident" && tok.type !== "qident" && { aliasString: true as const }),
        ...(tok.type === "nstring" && { aliasNational: true as const }),
        span: ctx.spanFrom(start),
      };
    }
    // `qualifier.*`
    if (isNameToken(tok) || isPunc(tok, ".")) {
      const star = qualifiedStar(ctx, start);
      if (star !== null) return star;
    }
    const expr = expression(ctx);
    const as = eatWord(ctx, "as");
    const alias = ctx.peek();
    if (alias !== null && (isAliasToken(alias) || alias.type === "string" || alias.type === "nstring")) {
      ctx.next();
      return {
        kind: "expr",
        expr,
        alias: nameText(alias),
        aliasForm: as ? "as" : "bare",
        ...(alias.type !== "ident" && alias.type !== "qident" && { aliasString: true as const }),
        ...(alias.type === "nstring" && { aliasNational: true as const }),
        span: ctx.spanFrom(start),
      };
    }
    if (as) return expected(ctx, "an alias");
    return { kind: "expr", expr, span: ctx.spanFrom(start) };
  };

  /** `a.b.*`, read only when the dotted name ends in `.*`; null (nothing consumed) otherwise. */
  const qualifiedStar = (ctx: Ctx, start: Pos): SelectItem | null => {
    // Look ahead over [name] ( . [name] )* . *
    let i = isNameToken(ctx.peekAhead(0)) ? 1 : 0;
    for (;;) {
      if (!isPunc(ctx.peekAhead(i), ".")) return null;
      if (isOp(ctx.peekAhead(i + 1), "*")) break;
      i++;
      if (isNameToken(ctx.peekAhead(i))) i++;
    }
    const qualifier = dottedParts(ctx);
    ctx.next();
    ctx.next();
    if (qualifier.length > 3) {
      // Error 117 on the servers (a check, made here).
      ctx.croak("A star's qualifier has at most 3 parts", start, ctx.position());
    }
    return { kind: "star", qualifier, span: ctx.spanFrom(start) };
  };

  const selectStatement = (ctx: Ctx): Stmt => {
    const start = ctx.position();
    expectWord(ctx, "select");
    const items = [selectItem(ctx)];
    while (eatPunc(ctx, ",")) items.push(selectItem(ctx));
    return { kind: "select", items, span: ctx.spanFrom(start) };
  };

  // --- table statements (tables.ts) ---

  const tables = tableRules({
    // The scalar layers without `expression`'s trailing check: a DEFAULT stops before NOT NULL.
    scalar: (ctx) => scalarOnly(scalar(ctx)),
    condition,
    dataType,
  });

  // --- rules and roots ---

  const exprRule = makeRule<Expr, SqlserverTokenType>({
    parse: expression,
    first: () => [],
    expected: () => "an expression",
  });
  const condRule = makeRule<Expr, SqlserverTokenType>({
    parse: condition,
    first: () => [],
    expected: () => "a condition",
  });
  const statementRule = makeRule<Stmt, SqlserverTokenType>({
    parse: (ctx) => {
      const tok = ctx.peek();
      if (isWord(tok, "select")) return selectStatement(ctx);
      if (isWord(tok, "create")) return tables.create(ctx);
      if (isWord(tok, "alter")) return tables.alter(ctx);
      return expected(ctx, "a statement");
    },
    first: () => [...STATEMENT_START].map((value) => ({ type: "ident" as const, value })),
    expected: () => "a statement",
  });

  const lexers = createSqlserverLexer(lexFlags(modes));
  const common = { errorReporting: { propagateLexerErrors: true }, strictDelimited: true } as const;
  const whole = (rule: (ctx: Ctx) => Expr, what: string) =>
    defineGrammar<SqlserverTokenType, Rule<Expr, SqlserverTokenType>>({
      lexer: lexers.parseLexer,
      root: makeRule<Expr, SqlserverTokenType>({
        parse: (ctx) => {
          const value = rule(ctx);
          if (!ctx.eof()) return expected(ctx, `the end of the ${what}`);
          return value;
        },
        first: () => [],
        expected: () => (what === "expression" ? "an expression" : "a condition"),
      }),
      ...common,
    });

  const statement = defineGrammar<SqlserverTokenType, Rule<Stmt, SqlserverTokenType>>({
    lexer: lexers.parseLexer,
    root: makeRule<Stmt, SqlserverTokenType>({
      parse: (ctx) => {
        const value = statementRule.parse(ctx);
        eatPunc(ctx, ";");
        if (!ctx.eof()) return expected(ctx, "the end of the statement");
        return value;
      },
      first: () => statementRule.first(),
      expected: () => "a statement",
    }),
    ...common,
  });

  // A statement ends at `;`, at the end of input, or where the next statement's
  // first word stands; anything else after it is an error there. `;` and a
  // statement's first word are the recovery points.
  const startsStatement = (tok: Tok | null): boolean =>
    tok !== null && tok.type === "ident" && STATEMENT_START.has(tok.value);
  const oneOrEmpty = (ctx: Ctx): Stmt | null => {
    if (eatPunc(ctx, ";")) return null;
    const value = statementRule.parse(ctx);
    if (!ctx.eof() && !eatPunc(ctx, ";") && !startsStatement(ctx.peek())) {
      expected(ctx, '";" or the next statement');
    }
    return value;
  };
  // core's `repeat` measures progress from the error, so a sync point it stops
  // on without consuming (a statement's first word) would be skipped; this
  // loop measures it from where the statement began.
  const list = custom<Stmt[], SqlserverTokenType>(
    (ctx) => {
      const out: Stmt[] = [];
      while (!ctx.eof()) {
        const before = ctx.consumed();
        try {
          const stmt = oneOrEmpty(ctx);
          if (stmt !== null) out.push(stmt);
        } catch (error) {
          if (!(error instanceof ParseError) || !ctx.recover(error)) throw error;
          if (ctx.consumed() === before && !ctx.eof()) ctx.next();
        }
      }
      return out;
    },
    { expected: "a statement", first: [...statementRule.first(), { type: "punc", value: ";" }] },
  );
  const statements = defineGrammar<SqlserverTokenType, Rule<Stmt[], SqlserverTokenType>>({
    lexer: lexers.parseLexer,
    root: list,
    recovery: {
      sync: [
        { type: "punc", value: ";", consume: true },
        ...[...STATEMENT_START].map((value) => ({ type: "ident" as const, value })),
      ],
    },
    ...common,
  });

  return {
    expression: whole(expression, "expression"),
    condition: whole(condition, "condition"),
    expr: exprRule,
    cond: condRule,
    statement,
    statements,
  };
};
