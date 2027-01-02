// The SQLite DDL grammar: CREATE TABLE (and, L5, CREATE TABLE … AS), CREATE
// INDEX, CREATE VIRTUAL TABLE, ALTER TABLE, CREATE VIEW and DROP TABLE / INDEX
// / VIEW (L5's views and CTAS read their query through select.ts), after
// SQLite 3.55's `parse.y` (3.39 accepted too: what either engine accepts
// parses). grammar.ts builds it with the
// expression rules it rests on.
//
// Every name is `parse.y`'s `nm` (a quoted name, a string, or a word the
// `column` list doesn't refuse), types and collations are `ids`, a DEFAULT
// word is `id`. A keyword that starts a clause takes that clause first: IF
// right after CREATE TABLE / INDEX / VIRTUAL TABLE or DROP TABLE / INDEX, and
// COLUMN right after ALTER TABLE … ADD / DROP / RENAME / ALTER.
//
// The checks SQLite raises from its parser actions are mirrored in its order
// and with its timing (pending checks, raised by the root: grammar.ts):
//
// - as a constraint or list item is reduced, once the token after it is read:
//   a COLLATE, ASC or DESC in a column-name list (`syntax error after column
//   name "a"`), NULLS in a PRIMARY KEY or UNIQUE list, a DEFAULT that isn't
//   constant, a DEFAULT on a generated column, a generated column with a
//   DEFAULT, a storage word other than STORED or VIRTUAL or a second
//   generated clause, a column FOREIGN
//   KEY naming more than one column, a table FOREIGN KEY whose column counts
//   differ, an unknown table option followed by a comma;
// - at the end of the statement (`sqlite3EndTable`, `sqlite3CreateIndex`,
//   `sqlite3AlterFinishAddColumn`): the shape rules decided by the tokens
//   alone. CREATE TABLE raises at most one, the first in EndTable's order
//   (STRICT, column by column; WITHOUT ROWID's AUTOINCREMENT, then its PRIMARY
//   KEY; a table of generated columns only), and it replaces an unknown last
//   table option, whose check fired in the same reduction (SQLite keeps the
//   last message). ADD COLUMN's PRIMARY KEY / UNIQUE rule comes after the
//   column's own checks and loses to them (FinishAddColumn returns once an
//   error is set). CREATE INDEX refuses NULLS FIRST / LAST.
//
// Checks that depend on names (a table that exists, a duplicate column, an
// unknown column in a key) are the engine's, not the parser's.

import type { Position, Span } from "@parser-kit/core";
import type { CreateTrigger } from "./dml";
import type { Expr, OrderItem, QualifiedName, Quote, TypeName } from "./grammar";
import { quoteOf, sourceBetween } from "./lexer";
import type { Query } from "./select";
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

/** One name part, keeping its quote (a string where `nm` takes one is `'`). */
export interface Name {
  name: string;
  quote?: Quote;
  /**
   * Where the name was written, set on a CTE's name, an INSERT's columns and
   * an INSERT, UPDATE or DELETE alias (absent elsewhere).
   */
  span?: Span;
}

export type ConflictAction = "rollback" | "abort" | "fail" | "ignore" | "replace";
export type RefAction = "set null" | "set default" | "cascade" | "restrict" | "no action";

/** `[NOT] DEFERRABLE [INITIALLY DEFERRED | IMMEDIATE]`. */
export interface Deferrable {
  not?: true;
  initially?: "deferred" | "immediate";
}

/** One of a REFERENCES clause's arguments, in source order (repeats kept: SQLite keeps the last). */
export type RefArg =
  | { kind: "on"; event: "delete" | "update" | "insert"; action: RefAction }
  | { kind: "match"; name: Name };

/** `REFERENCES table [(columns)] args`. */
export interface References {
  table: Name;
  columns?: Name[];
  args: RefArg[];
}

export type ColumnConstraint =
  /** `CONSTRAINT name`, a constraint of its own: it names the next one. */
  | { kind: "constraintName"; name: Name; span: Span }
  /**
   * `DEFAULT value`: a literal, a signed literal (a unary `+`/`-`), a word (a
   * one-part `name`, which SQLite stores as a string, TRUE and FALSE as those
   * constants), or with `parens` any expression.
   */
  | { kind: "default"; value: Expr; parens?: true; span: Span }
  | { kind: "null"; onConflict?: ConflictAction; span: Span }
  | { kind: "notNull"; onConflict?: ConflictAction; span: Span }
  | {
      kind: "primaryKey";
      direction?: "asc" | "desc";
      onConflict?: ConflictAction;
      autoincrement?: true;
      span: Span;
    }
  | { kind: "unique"; onConflict?: ConflictAction; span: Span }
  | { kind: "check"; expr: Expr; span: Span }
  | { kind: "references"; references: References; span: Span }
  /** A standalone `[NOT] DEFERRABLE …`: it applies to the column's last REFERENCES. */
  | { kind: "deferrable"; deferrable: Deferrable; span: Span }
  | { kind: "collate"; collation: Name; span: Span }
  /** `[GENERATED ALWAYS] AS (expr) [STORED | VIRTUAL]`. */
  | { kind: "generated"; always?: true; expr: Expr; storage?: "stored" | "virtual"; span: Span };

export type TableConstraint = (
  | { kind: "constraintName"; name: Name }
  | { kind: "primaryKey"; columns: OrderItem[]; autoincrement?: true; onConflict?: ConflictAction }
  | { kind: "unique"; columns: OrderItem[]; onConflict?: ConflictAction }
  | { kind: "check"; expr: Expr; onConflict?: ConflictAction }
  | { kind: "foreignKey"; columns: Name[]; references: References; deferrable?: Deferrable }
) & {
  /** No comma before it (SQLite takes table constraints with or without one); never on the first. */
  noComma?: true;
  span: Span;
};

export interface ColumnDef {
  name: Name;
  type?: TypeName;
  constraints: ColumnConstraint[];
  span: Span;
}

export type TableOption = "strict" | "without rowid";

export type AlterAction =
  | { kind: "renameTable"; to: Name }
  /** `column` keeps the COLUMN keyword where it was written. */
  | { kind: "renameColumn"; column?: true; from: Name; to: Name }
  | { kind: "addColumn"; column?: true; def: ColumnDef }
  | { kind: "addCheck"; name?: Name; expr: Expr; onConflict?: ConflictAction }
  | { kind: "dropColumn"; column?: true; name: Name }
  | { kind: "dropConstraint"; name: Name }
  | { kind: "dropNotNull"; column?: true; name: Name }
  | { kind: "setNotNull"; column?: true; name: Name; onConflict?: ConflictAction };

export type TableStmt =
  | {
      kind: "createTable";
      /** TEMP or TEMPORARY, as written. */
      temp?: "temp" | "temporary";
      ifNotExists?: true;
      name: QualifiedName;
      columns: ColumnDef[];
      constraints: TableConstraint[];
      options: TableOption[];
      /** A comma before the first option (`parse.y`'s empty `table_option_set` then COMMA): `(a), STRICT`. */
      optionsComma?: true;
      span: Span;
    }
  | {
      kind: "createIndex";
      unique?: true;
      ifNotExists?: true;
      name: QualifiedName;
      table: Name;
      columns: OrderItem[];
      where?: Expr;
      span: Span;
    }
  | {
      kind: "createVirtualTable";
      ifNotExists?: true;
      name: QualifiedName;
      module: Name;
      /** Each argument's text as written, from its first token to its last (comments inside kept); none without `(`. */
      args?: string[];
      span: Span;
    }
  | { kind: "alterTable"; table: QualifiedName; action: AlterAction; span: Span }
  | { kind: "dropTable"; ifExists?: true; name: QualifiedName; span: Span }
  | { kind: "dropIndex"; ifExists?: true; name: QualifiedName; span: Span }
  /** A query as a statement (L5): SELECT, VALUES or WITH. */
  | { kind: "select"; query: Query; span: Span }
  | {
      kind: "createView";
      /** TEMP or TEMPORARY, as written. */
      temp?: "temp" | "temporary";
      ifNotExists?: true;
      name: QualifiedName;
      columns?: Name[];
      query: Query;
      span: Span;
    }
  | { kind: "dropView"; ifExists?: true; name: QualifiedName; span: Span }
  /** DROP TRIGGER (L6). */
  | { kind: "dropTrigger"; ifExists?: true; name: QualifiedName; span: Span }
  /** `CREATE TABLE … AS query`: no columns, constraints or options. */
  | {
      kind: "createTableAs";
      temp?: "temp" | "temporary";
      ifNotExists?: true;
      name: QualifiedName;
      query: Query;
      span: Span;
    };

export type TableStmtKind = TableStmt["kind"];

// --- what the expression grammar lends ---

/** The expression grammar's rules and its pending-check hook, which grammar.ts passes in. */
export interface ExprKit {
  expr(ctx: Ctx): Expr;
  orderItem(ctx: Ctx): OrderItem;
  /** Records a check on what was just read, to fire once the token after it is read. */
  pend(ctx: Ctx, message: string, span: Span, overrides?: boolean): void;
  /** A number term's own checks (a misplaced digit separator), as an expression atom pends them. */
  numberChecks(ctx: Ctx, tok: Tok, span: Span): void;
  /** A query (L5's select.ts), the cursor on SELECT, VALUES or WITH. */
  query(ctx: Ctx): Query;
  /** How many parameters the expression grammar has numbered so far in this parse (not `?0`, not past the limit). */
  numberedParameters(ctx: Ctx): number;
  /** CREATE TRIGGER (L6's dml.ts), the cursor on TRIGGER, CREATE (and TEMP) read from `start`. */
  trigger(ctx: Ctx, start: Position, temp: "temp" | "temporary" | undefined): CreateTrigger;
}

const DROP_KINDS = { table: "dropTable", view: "dropView", index: "dropIndex", trigger: "dropTrigger" } as const;
const CONFLICT_ACTIONS: readonly ConflictAction[] = ["rollback", "abort", "fail", "ignore", "replace"];
const STD_TYPES = new Set(["INT", "INTEGER", "REAL", "TEXT", "BLOB", "ANY"]);
/** The words that start a table constraint, which no column name can be. */
const TABLE_CONSTRAINT_STARTS = ["constraint", "primary", "unique", "check", "foreign"];

const spanFrom = (start: Position, ctx: Ctx): Span => ({ start, end: ctx.lastEnd() });
const tokenSpan = (tok: Tok): Span => tok.position;

/** The quote of a name token: a quoted name's, a string's, or undefined when bare. */
const quoteOfToken = (tok: Tok): Quote | undefined => (tok.type === "string" ? "'" : quoteOf(tok));
const nameOf = (tok: Tok): Name => {
  const quote = quoteOfToken(tok);
  return quote === undefined ? { name: nameText(tok) } : { name: nameText(tok), quote };
};

/** A token's text as written. */
const rawText = (tok: Tok): string => sourceBetween(tok, tok) ?? tok.value;

/** SQLite's `sqlite3Dequote`: a leading quote is read to its closing quote, doubled quotes undoubled. */
export const dequote = (text: string): string => {
  const open = text[0];
  if (open !== '"' && open !== "'" && open !== "`" && open !== "[") return text;
  const close = open === "[" ? "]" : open;
  let out = "";
  for (let i = 1; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === close) {
      if (text[i + 1] === close) {
        out += ch;
        i++;
      } else break;
    } else out += ch;
  }
  return out;
};

/** SQLite's `sqlite3DequoteToken`: only a wholly quoted text with no quote character inside. */
const dequoteToken = (text: string): string => {
  if (text.length < 2 || !/^["'`[]/.test(text)) return text;
  if (/["'`[\]]/.test(text.slice(1, -1))) return text;
  return text.slice(1, -1);
};

/**
 * Whether SQLite's `sqlite3ExprIsConstantOrFunction` takes `e` as a column
 * default: literals, operators and any function call without FILTER,
 * nothing that names a column (TRUE and FALSE bare are constants), a
 * parameter or a table, after the folds SQLite makes while it parses: `x IN
 * ()` is 0 (NOT IN 1), and an AND with an integer 0 on either side is 0
 * (`sqlite3ExprAnd`). 3.39 folds the AND whatever the other side; 3.55 not
 * when a side calls a function (`0 and abs(a)` is its check), so by the
 * union rule the fold is 3.39's.
 * RAISE() is refused by 3.55 but taken by 3.39, so (the union rule) it is.
 */
export const isConstantDefault = (e: Expr): boolean => {
  switch (e.kind) {
    case "number":
    case "string":
    case "blob":
    case "null":
    case "currentTime":
    case "raise":
      return e.kind !== "raise" || e.message === undefined || isConstantDefault(e.message);
    case "name":
      return e.parts.length === 1 && e.quotes === undefined && /^(true|false)$/i.test(e.parts[0]!);
    case "param":
    case "inTable":
    case "subquery":
    case "exists":
    case "inSelect":
      return false;
    case "unary":
      return isConstantDefault(e.operand);
    case "binary":
      return foldsToZero(e) || (isConstantDefault(e.left) && isConstantDefault(e.right));
    case "like":
      return [e.operand, e.pattern, ...(e.escape ? [e.escape] : [])].every(isConstantDefault);
    case "between":
      return [e.operand, e.low, e.high].every(isConstantDefault);
    case "in":
      return e.list.length === 0 || [e.operand, ...e.list].every(isConstantDefault);
    case "nullTest":
    case "collate":
      return isConstantDefault(e.operand);
    case "cast":
      return isConstantDefault(e.expr);
    case "case":
      return [
        ...(e.operand ? [e.operand] : []),
        ...e.whens.flatMap(({ when, result }) => [when, result]),
        ...(e.else ? [e.else] : []),
      ].every(isConstantDefault);
    case "row":
      return e.items.every(isConstantDefault);
    case "call":
      // A call with FILTER or OVER is not constant (probed on both engines); ORDER BY and DISTINCT in a call are.
      return (
        e.filter === undefined &&
        e.over === undefined &&
        [...e.args, ...(e.orderBy ?? []).map((item) => item.expr)].every(isConstantDefault)
      );
  }
};

/** Whether SQLite folds `e` to the integer 0 as it parses: an integer literal 0, `x IN ()`, an AND with such a side. */
const foldsToZero = (e: Expr): boolean => {
  switch (e.kind) {
    case "number":
      return /^(0+|0[xX]0+)$/.test(e.raw);
    case "in":
      return e.list.length === 0 && !e.not;
    case "binary":
      return e.op === "and" && (foldsToZero(e.left) || foldsToZero(e.right));
    default:
      return false;
  }
};

/** A column's declared type as SQLite keeps it: the text from its first token to its last, or "" for none. */
interface DeclaredType {
  text: string;
  /** The type's tokens, for the GENERATED ALWAYS trim. */
  tokens: Tok[];
  /** Whether a trailing GENERATED ALWAYS was already taken off (before AS): SQLite trims once. */
  trimmed?: true;
  /** The text before that, which 3.39's trim reads. */
  full?: string;
}

/** Whether SQLite takes a declared type as one of STRICT's six (`sqlite3AddColumn`). */
const standard = (text: string): boolean => text.length >= 3 && STD_TYPES.has(dequoteToken(text).toUpperCase());

/** SQLite's whitespace (`sqlite3Isspace`). */
const TRAILING_SPACE = /[ \t\n\f\r\v]+$/;

/** 3.39's trim: a trailing `always`, then a trailing `generated`, taken off as text, not as tokens. */
const trim339 = (text: string): string => {
  if (text.length < 16 || !/always$/i.test(text)) return text;
  let out = text.slice(0, -6).replace(TRAILING_SPACE, "");
  if (out.length >= 9 && /generated$/i.test(out)) out = out.slice(0, -9).replace(TRAILING_SPACE, "");
  return out;
};

/** The STRICT rule for one column (`sqlite3AddColumn` and `sqlite3EndTable`): its message, or null when it passes. */
export const strictTypeError = (table: string, column: string, type: DeclaredType): string | null => {
  let { text } = type;
  // A trailing bare GENERATED ALWAYS is not part of the type (sqlite3AddColumn's trim).
  const n = type.tokens.length;
  const last = type.tokens[n - 1];
  const second = type.tokens[n - 2];
  if (
    !type.trimmed &&
    text.length >= 16 &&
    /always$/i.test(text) &&
    isWord(last ?? null, "always") &&
    quoteOf(last!) === undefined &&
    isWord(second ?? null, "generated") &&
    quoteOf(second!) === undefined
  ) {
    text = n > 2 ? (sourceBetween(type.tokens[0]!, type.tokens[n - 3]!) ?? "") : "";
  }
  if (standard(text)) return null;
  // The union rule: a type 3.39's own trim passes parses too (3.55's message when neither does).
  if (standard(trim339(type.full ?? type.text))) return null;
  if (text.length === 0) return `missing datatype for ${table}.${column}`;
  return `unknown datatype for ${table}.${column}: "${dequote(text)}"`;
};

// --- the rules ---

export interface Statements {
  /** CREATE, ALTER or DROP: CREATE TRIGGER is dml.ts's, through the kit. */
  statement(ctx: Ctx): TableStmt | CreateTrigger;
  /** A parenthesised list of column names (`eidlist`), with its check: for CTE columns. */
  columnList(ctx: Ctx): Name[];
}

export const buildStatements = (kit: ExprKit): Statements => {
  const { expr, orderItem, pend } = kit;

  /** `nm`: a quoted name, a string, or a word the column list doesn't refuse. */
  const nm = (ctx: Ctx, what = "a name"): Tok => {
    const tok = ctx.peek();
    if (tok === null || !(tok.type === "string" || nameAt(ctx, "column"))) return expected(ctx, what);
    ctx.next();
    return tok;
  };
  /** Whether the token at the cursor is an `nm`. */
  const isNm = (ctx: Ctx): boolean => ctx.peek()?.type === "string" || nameAt(ctx, "column");

  /** `nm [. nm]`. */
  const fullname = (ctx: Ctx): QualifiedName => {
    const first = nameOf(nm(ctx));
    const parts = [first];
    if (eatPunc(ctx, ".")) parts.push(nameOf(nm(ctx)));
    return qualified(parts);
  };
  const qualified = (parts: Name[]): QualifiedName =>
    parts.some((p) => p.quote !== undefined)
      ? { parts: parts.map((p) => p.name), quotes: parts.map((p) => p.quote ?? null) }
      : { parts: parts.map((p) => p.name) };

  const ifNotExists = (ctx: Ctx): boolean => {
    if (!eatWord(ctx, "if")) return false;
    expectWord(ctx, "not");
    expectWord(ctx, "exists");
    return true;
  };
  const ifExists = (ctx: Ctx): boolean => {
    if (!eatWord(ctx, "if")) return false;
    expectWord(ctx, "exists");
    return true;
  };

  /** `ON CONFLICT action`, when there. */
  const onConflict = (ctx: Ctx): ConflictAction | undefined => {
    if (!eatWord(ctx, "on")) return undefined;
    expectWord(ctx, "conflict");
    const tok = ctx.peek();
    if (!isWord(tok, ...CONFLICT_ACTIONS)) return expected(ctx, "ROLLBACK, ABORT, FAIL, IGNORE or REPLACE");
    ctx.next();
    return tok.value as ConflictAction;
  };

  /** A column type: `ids` words, then `(n)` or `(n, m)`; none at all is fine. */
  const columnType = (ctx: Ctx): { type?: TypeName; declared: DeclaredType } => {
    const start = ctx.position();
    const tokens: Tok[] = [];
    for (;;) {
      const tok = ctx.peek();
      if (tok === null || !(tok.type === "string" || nameAt(ctx, "type"))) break;
      ctx.next();
      tokens.push(tok);
    }
    if (tokens.length === 0) return { declared: { text: "", tokens } };
    let size: string[] | undefined;
    let lastTok = tokens[tokens.length - 1]!;
    if (isPunc(ctx.peek(), "(")) {
      ctx.next();
      size = [signedNumber(ctx)];
      if (eatPunc(ctx, ",")) size.push(signedNumber(ctx));
      lastTok = expectPunc(ctx, ")");
    }
    const text = sourceBetween(tokens[0]!, lastTok) ?? "";
    const quotes = tokens.map((tok) => quoteOfToken(tok) ?? null);
    return {
      type: {
        kind: "typeName",
        words: tokens.map(nameText),
        ...(quotes.some((q) => q !== null) && { quotes }),
        ...(size !== undefined && { size }),
        span: spanFrom(start, ctx),
      },
      declared: { text, tokens },
    };
  };

  /** A type size: a signed INTEGER or FLOAT, no digit separators (`parse.y`'s `number`). */
  const signedNumber = (ctx: Ctx): string => {
    let sign = "";
    if (isOp(ctx.peek(), "+", "-")) sign = ctx.next()!.value;
    const tok = ctx.peek();
    if (tok === null || tok.type !== "number" || tok.value.includes("_")) return expected(ctx, "a number");
    ctx.next();
    return sign + tok.value;
  };

  /** `term`: a literal DEFAULT may take, with its checks pended as an expression atom's. */
  const term = (ctx: Ctx): Expr | null => {
    const start = ctx.position();
    const tok = ctx.peek();
    if (tok === null) return null;
    switch (tok.type) {
      case "number": {
        ctx.next();
        const span = spanFrom(start, ctx);
        kit.numberChecks(ctx, tok, span);
        return { kind: "number", raw: tok.value, span };
      }
      case "string":
        ctx.next();
        return { kind: "string", value: tok.value, span: spanFrom(start, ctx) };
      case "blob":
        ctx.next();
        return { kind: "blob", hex: tok.value, span: spanFrom(start, ctx) };
      case "ident":
        if (tok.value === "null") {
          ctx.next();
          return { kind: "null", span: spanFrom(start, ctx) };
        }
        if (tok.value === "current_time" || tok.value === "current_date" || tok.value === "current_timestamp") {
          ctx.next();
          return { kind: "currentTime", name: tok.value, span: spanFrom(start, ctx) };
        }
    }
    return null;
  };

  /** What DEFAULT takes: `(expr)`, a signed or plain literal, or a word (`id`). */
  const defaultValue = (ctx: Ctx): { value: Expr; parens?: true } => {
    const start = ctx.position();
    if (eatPunc(ctx, "(")) {
      const value = expr(ctx);
      expectPunc(ctx, ")");
      return { value, parens: true };
    }
    if (isOp(ctx.peek(), "+", "-")) {
      const op = ctx.next()!.value as "+" | "-";
      const operand = term(ctx);
      if (operand === null) return expected(ctx, "a literal");
      return { value: { kind: "unary", op, operand, span: spanFrom(start, ctx) } };
    }
    const literal = term(ctx);
    if (literal !== null) return { value: literal };
    const tok = ctx.peek();
    if (tok !== null && nameAt(ctx, "default")) {
      ctx.next();
      const quote = quoteOf(tok);
      return {
        value: {
          kind: "name",
          parts: [nameText(tok)],
          ...(quote !== undefined && { quotes: [quote] }),
          span: spanFrom(start, ctx),
        },
      };
    }
    return expected(ctx, "a default value");
  };

  /** `nm [COLLATE ids] [ASC|DESC]` items: a COLLATE or a direction is SQLite's check, raised as the item is reduced. */
  const eidlist = (ctx: Ctx): Name[] => {
    expectPunc(ctx, "(");
    const names: Name[] = [];
    do {
      const tok = nm(ctx, "a column name");
      let extra = false;
      if (eatWord(ctx, "collate")) {
        const collation = ctx.peek();
        if (collation === null || !(collation.type === "string" || nameAt(ctx, "collation"))) {
          return expected(ctx, "a collation name");
        }
        ctx.next();
        extra = true;
      }
      if (isWord(ctx.peek(), "asc", "desc")) {
        ctx.next();
        extra = true;
      }
      if (extra) pend(ctx, `syntax error after column name "${rawText(tok)}"`, tokenSpan(tok));
      names.push(nameOf(tok));
    } while (eatPunc(ctx, ","));
    expectPunc(ctx, ")");
    return names;
  };

  const refAction = (ctx: Ctx): RefAction => {
    if (eatWord(ctx, "set")) {
      if (eatWord(ctx, "null")) return "set null";
      expectWord(ctx, "default");
      return "set default";
    }
    if (eatWord(ctx, "cascade")) return "cascade";
    if (eatWord(ctx, "restrict")) return "restrict";
    if (eatWord(ctx, "no")) {
      expectWord(ctx, "action");
      return "no action";
    }
    return expected(ctx, "SET NULL, SET DEFAULT, CASCADE, RESTRICT or NO ACTION");
  };

  /** `REFERENCES` read: the table, its columns and the arguments; returns the table token too. */
  const references = (ctx: Ctx): { references: References; tableTok: Tok } => {
    const tableTok = nm(ctx, "a table name");
    const columns = isPunc(ctx.peek(), "(") ? eidlist(ctx) : undefined;
    const args: RefArg[] = [];
    for (;;) {
      if (eatWord(ctx, "match")) {
        args.push({ kind: "match", name: nameOf(nm(ctx)) });
      } else if (isWord(ctx.peek(), "on") && isWord(ctx.peekAhead(1), "delete", "update", "insert")) {
        ctx.next();
        const event = ctx.next()!.value as "delete" | "update" | "insert";
        args.push({ kind: "on", event, action: refAction(ctx) });
      } else break;
    }
    return {
      references: { table: nameOf(tableTok), ...(columns !== undefined && { columns }), args },
      tableTok,
    };
  };

  /** `[NOT] DEFERRABLE [INITIALLY DEFERRED|IMMEDIATE]`, the cursor on NOT or DEFERRABLE. */
  const deferrable = (ctx: Ctx): Deferrable => {
    const not = eatWord(ctx, "not");
    expectWord(ctx, "deferrable");
    let initially: "deferred" | "immediate" | undefined;
    if (eatWord(ctx, "initially")) {
      const tok = ctx.peek();
      if (!isWord(tok, "deferred", "immediate")) return expected(ctx, "DEFERRED or IMMEDIATE");
      ctx.next();
      initially = tok.value as "deferred" | "immediate";
    }
    return { ...(not && { not: true as const }), ...(initially !== undefined && { initially }) };
  };

  /** A column definition: its name, type and constraints, with the checks SQLite raises as each is reduced. */
  const columnDef = (ctx: Ctx, nameTok: Tok): { def: ColumnDef; declared: DeclaredType } => {
    const start = nameTok.position.start;
    const name = nameOf(nameTok);
    // The column as SQLite names it in messages: dequoted.
    const column = name.name;
    let { type, declared } = columnType(ctx);
    const constraints: ColumnConstraint[] = [];
    let generated = false;
    let hasDefault = false;
    // A trailing bare GENERATED ALWAYS before AS is the constraint's, not the type's.
    let always = false;
    if (type !== undefined && isWord(ctx.peek(), "as") && type.size === undefined) {
      const n = declared.tokens.length;
      const [second, last] = [declared.tokens[n - 2], declared.tokens[n - 1]];
      if (
        n >= 2 &&
        isWord(second!, "generated") &&
        quoteOf(second!) === undefined &&
        isWord(last!, "always") &&
        quoteOf(last!) === undefined
      ) {
        always = true;
        const tokens = declared.tokens.slice(0, n - 2);
        const text = tokens.length > 0 ? (sourceBetween(tokens[0]!, tokens[tokens.length - 1]!) ?? "") : "";
        declared = { text, tokens, trimmed: true, full: declared.text };
        if (tokens.length === 0) type = undefined;
        else {
          const quotes = type.quotes?.slice(0, n - 2);
          type = {
            kind: "typeName",
            words: type.words.slice(0, n - 2),
            ...(quotes?.some((q) => q !== null) && { quotes }),
            span: { start: type.span.start, end: tokens[tokens.length - 1]!.position.end },
          };
        }
      }
    }
    for (;;) {
      const at = ctx.position();
      const tok = ctx.peek();
      if (tok === null || !(tok.type === "ident")) break;
      let c: ColumnConstraint | undefined;
      switch (tok.value) {
        case "constraint":
          ctx.next();
          c = { kind: "constraintName", name: nameOf(nm(ctx)), span: spanFrom(at, ctx) };
          break;
        case "default": {
          ctx.next();
          const value = defaultValue(ctx);
          c = { kind: "default", ...value, span: spanFrom(at, ctx) };
          // Only `(expr)` can be other than constant: a word is a string to SQLite.
          if (value.parens && !isConstantDefault(value.value))
            pend(ctx, `default value of column [${column}] is not constant`, c.span);
          else if (generated) pend(ctx, "cannot use DEFAULT on a generated column", c.span);
          hasDefault = true;
          break;
        }
        case "null": {
          ctx.next();
          const conflict = onConflict(ctx);
          c = { kind: "null", ...(conflict !== undefined && { onConflict: conflict }), span: spanFrom(at, ctx) };
          break;
        }
        case "not": {
          if (isWord(ctx.peekAhead(1), "deferrable")) {
            c = { kind: "deferrable", deferrable: deferrable(ctx), span: spanFrom(at, ctx) };
            break;
          }
          ctx.next();
          expectWord(ctx, "null");
          const conflict = onConflict(ctx);
          c = { kind: "notNull", ...(conflict !== undefined && { onConflict: conflict }), span: spanFrom(at, ctx) };
          break;
        }
        case "primary": {
          ctx.next();
          expectWord(ctx, "key");
          let direction: "asc" | "desc" | undefined;
          if (isWord(ctx.peek(), "asc", "desc")) direction = ctx.next()!.value as "asc" | "desc";
          const conflict = onConflict(ctx);
          const autoincrement = eatWord(ctx, "autoincrement");
          c = {
            kind: "primaryKey",
            ...(direction !== undefined && { direction }),
            ...(conflict !== undefined && { onConflict: conflict }),
            ...(autoincrement && { autoincrement: true as const }),
            span: spanFrom(at, ctx),
          };
          break;
        }
        case "unique": {
          ctx.next();
          const conflict = onConflict(ctx);
          c = { kind: "unique", ...(conflict !== undefined && { onConflict: conflict }), span: spanFrom(at, ctx) };
          break;
        }
        case "check": {
          ctx.next();
          expectPunc(ctx, "(");
          const e = expr(ctx);
          expectPunc(ctx, ")");
          c = { kind: "check", expr: e, span: spanFrom(at, ctx) };
          break;
        }
        case "references": {
          ctx.next();
          const { references: refs, tableTok } = references(ctx);
          c = { kind: "references", references: refs, span: spanFrom(at, ctx) };
          if (refs.columns !== undefined && refs.columns.length !== 1) {
            pend(
              ctx,
              `foreign key on ${column} should reference only one column of table ${rawText(tableTok)}`,
              tokenSpan(tableTok),
            );
          }
          break;
        }
        case "deferrable":
          c = { kind: "deferrable", deferrable: deferrable(ctx), span: spanFrom(at, ctx) };
          break;
        case "collate": {
          ctx.next();
          const collation = ctx.peek();
          if (collation === null || !(collation.type === "string" || nameAt(ctx, "collation"))) {
            return expected(ctx, "a collation name");
          }
          ctx.next();
          c = { kind: "collate", collation: nameOf(collation), span: spanFrom(at, ctx) };
          break;
        }
        case "generated":
        case "as": {
          let alwaysHere = always;
          always = false;
          if (tok.value === "generated") {
            ctx.next();
            expectWord(ctx, "always");
            alwaysHere = true;
          }
          expectWord(ctx, "as");
          expectPunc(ctx, "(");
          const e = expr(ctx);
          expectPunc(ctx, ")");
          // `parse.y`'s ID(TYPE): STORED or VIRTUAL bare; any other name is the check.
          let storage: "stored" | "virtual" | undefined;
          let bad = false;
          const word = ctx.peek();
          // `ID`: a name, not INDEXED or a JOIN_KW word. That is the `default` position less INDEXED and NULL,
          // which `default` takes as the literal and here starts a NULL constraint.
          if (
            word !== null &&
            nameAt(ctx, "default") &&
            !(word.type === "ident" && (word.value === "indexed" || word.value === "null"))
          ) {
            ctx.next();
            if (word.type === "ident" && (word.value === "stored" || word.value === "virtual")) {
              storage = word.value;
            } else bad = true;
          }
          c = {
            kind: "generated",
            ...(alwaysHere && { always: true as const }),
            expr: e,
            ...(storage !== undefined && { storage }),
            span: spanFrom(at, ctx),
          };
          // sqlite3AddGenerated refuses a bad storage word, a column with a DEFAULT, and a second clause.
          if (bad || hasDefault || generated) pend(ctx, `error in generated column "${column}"`, c.span);
          generated = true;
          break;
        }
      }
      if (c === undefined) break;
      constraints.push(c);
    }
    if (always) return expected(ctx, "AS");
    return {
      def: { name, ...(type !== undefined && { type }), constraints, span: spanFrom(start, ctx) },
      declared,
    };
  };

  /** A PRIMARY KEY or UNIQUE list item's NULLS: SQLite's check, the message naming what was written. */
  const nullsMessage = (items: OrderItem[]): string | null => {
    const item = items.find((i) => i.nulls !== undefined);
    return item === undefined ? null : `unsupported use of NULLS ${item.nulls!.toUpperCase()}`;
  };

  const sortlist = (ctx: Ctx): OrderItem[] => {
    const items = [orderItem(ctx)];
    while (eatPunc(ctx, ",")) items.push(orderItem(ctx));
    return items;
  };

  const tableConstraint = (ctx: Ctx, noComma: boolean): TableConstraint => {
    const at = ctx.position();
    const extra = noComma ? { noComma: true as const } : {};
    const tok = ctx.peek();
    const word = tok?.type === "ident" ? tok.value : "";
    if (word === "constraint") {
      ctx.next();
      return { kind: "constraintName", name: nameOf(nm(ctx)), ...extra, span: spanFrom(at, ctx) };
    }
    if (word === "primary" || word === "unique") {
      ctx.next();
      const primary = word === "primary";
      if (primary) expectWord(ctx, "key");
      expectPunc(ctx, "(");
      const columns = sortlist(ctx);
      const autoincrement = primary && eatWord(ctx, "autoincrement");
      expectPunc(ctx, ")");
      const conflict = onConflict(ctx);
      const span = spanFrom(at, ctx);
      const nulls = nullsMessage(columns);
      if (nulls !== null) pend(ctx, nulls, span);
      const conflictField = conflict !== undefined ? { onConflict: conflict } : {};
      return primary
        ? {
            kind: "primaryKey",
            columns,
            ...(autoincrement && { autoincrement: true as const }),
            ...conflictField,
            ...extra,
            span,
          }
        : { kind: "unique", columns, ...conflictField, ...extra, span };
    }
    if (word === "check") {
      ctx.next();
      expectPunc(ctx, "(");
      const e = expr(ctx);
      expectPunc(ctx, ")");
      const conflict = onConflict(ctx);
      return {
        kind: "check",
        expr: e,
        ...(conflict !== undefined && { onConflict: conflict }),
        ...extra,
        span: spanFrom(at, ctx),
      };
    }
    if (word === "foreign") {
      ctx.next();
      expectWord(ctx, "key");
      const columns = eidlist(ctx);
      expectWord(ctx, "references");
      const { references: refs } = references(ctx);
      const defer =
        isWord(ctx.peek(), "deferrable") || (isWord(ctx.peek(), "not") && isWord(ctx.peekAhead(1), "deferrable"))
          ? deferrable(ctx)
          : undefined;
      const span = spanFrom(at, ctx);
      if (refs.columns !== undefined && refs.columns.length !== columns.length) {
        pend(
          ctx,
          "number of columns in foreign key does not match the number of columns in the referenced table",
          span,
        );
      }
      return {
        kind: "foreignKey",
        columns,
        references: refs,
        ...(defer !== undefined && { deferrable: defer }),
        ...extra,
        span,
      };
    }
    return expected(ctx, "a table constraint");
  };

  /** The first shape rule `sqlite3EndTable` raises, in its order, or null. */
  const endTableRule = (
    table: string,
    columns: { def: ColumnDef; declared: DeclaredType }[],
    constraints: TableConstraint[],
    options: Set<TableOption>,
  ): string | null => {
    if (options.has("strict")) {
      for (const { def, declared } of columns) {
        const message = strictTypeError(table, def.name.name, declared);
        if (message !== null) return message;
      }
    }
    if (options.has("without rowid")) {
      const keys = [
        ...columns.flatMap(({ def }) => def.constraints.filter((c) => c.kind === "primaryKey")),
        ...constraints.filter((c) => c.kind === "primaryKey"),
      ];
      if (keys.some((k) => k.autoincrement)) return "AUTOINCREMENT not allowed on WITHOUT ROWID tables";
      if (keys.length === 0) return `PRIMARY KEY missing on table ${table}`;
    }
    const generated = columns.filter(({ def }) => def.constraints.some((c) => c.kind === "generated"));
    if (generated.length > 0 && generated.length === columns.length) {
      return "must have at least one non-generated column";
    }
    return null;
  };

  const createTable = (ctx: Ctx, start: Position, temp: "temp" | "temporary" | undefined): TableStmt => {
    expectWord(ctx, "table");
    const exists = ifNotExists(ctx);
    const name = fullname(ctx);
    if (eatWord(ctx, "as")) {
      if (!isWord(ctx.peek(), "select", "values", "with")) return expected(ctx, "SELECT, VALUES or WITH");
      return {
        kind: "createTableAs",
        ...(temp !== undefined && { temp }),
        ...(exists && { ifNotExists: true as const }),
        name,
        query: kit.query(ctx),
        span: spanFrom(start, ctx),
      };
    }
    expectPunc(ctx, "(");
    const columns: { def: ColumnDef; declared: DeclaredType }[] = [];
    const constraints: TableConstraint[] = [];
    columns.push(columnDef(ctx, nm(ctx, "a column name")));
    while (eatPunc(ctx, ",")) {
      if (isWord(ctx.peek(), ...TABLE_CONSTRAINT_STARTS)) {
        constraints.push(tableConstraint(ctx, false));
        for (;;) {
          if (eatPunc(ctx, ",")) constraints.push(tableConstraint(ctx, false));
          else if (isWord(ctx.peek(), ...TABLE_CONSTRAINT_STARTS)) constraints.push(tableConstraint(ctx, true));
          else break;
        }
        break;
      }
      columns.push(columnDef(ctx, nm(ctx, "a column name")));
    }
    expectPunc(ctx, ")");
    // Table options: `WITHOUT nm` or `nm`, comma-separated. An unknown one is SQLite's check: raised at once
    // when a comma follows (the parse stops there), else kept for the end, where a shape rule replaces it.
    const options: TableOption[] = [];
    let unknownLast: { message: string; span: Span } | undefined;
    const optionsComma = eatPunc(ctx, ",");
    if (optionsComma || isWord(ctx.peek(), "without") || isNm(ctx)) {
      do {
        const at = ctx.peek()!;
        let option: TableOption | undefined;
        let word: Tok;
        if (isWord(at, "without")) {
          ctx.next();
          word = nm(ctx);
          if (word.type === "ident" && word.value === "rowid") option = "without rowid";
        } else {
          word = nm(ctx, "a table option");
          if (word.type === "ident" && word.value === "strict") option = "strict";
        }
        if (option !== undefined) {
          options.push(option);
          continue;
        }
        const check = { message: `unknown table option: ${rawText(word)}`, span: tokenSpan(word) };
        if (isPunc(ctx.peek(), ",")) pend(ctx, check.message, check.span);
        else unknownLast = check;
      } while (eatPunc(ctx, ","));
    }
    const span = spanFrom(start, ctx);
    const tableName = name.parts[name.parts.length - 1]!;
    const shape = endTableRule(tableName, columns, constraints, new Set(options));
    if (shape !== null) pend(ctx, shape, span);
    else if (unknownLast !== undefined) pend(ctx, unknownLast.message, unknownLast.span);
    return {
      kind: "createTable",
      ...(temp !== undefined && { temp }),
      ...(exists && { ifNotExists: true as const }),
      name,
      columns: columns.map(({ def }) => def),
      constraints,
      options,
      ...(optionsComma && { optionsComma: true as const }),
      span,
    };
  };

  const createIndex = (ctx: Ctx, start: Position, unique: boolean): TableStmt => {
    expectWord(ctx, "index");
    const exists = ifNotExists(ctx);
    const name = fullname(ctx);
    expectWord(ctx, "on");
    const table = nameOf(nm(ctx, "a table name"));
    expectPunc(ctx, "(");
    const columns = sortlist(ctx);
    expectPunc(ctx, ")");
    const where = eatWord(ctx, "where") ? expr(ctx) : undefined;
    const span = spanFrom(start, ctx);
    const nulls = nullsMessage(columns);
    if (nulls !== null) pend(ctx, nulls, span);
    return {
      kind: "createIndex",
      ...(unique && { unique: true as const }),
      ...(exists && { ifNotExists: true as const }),
      name,
      table,
      columns,
      ...(where !== undefined && { where }),
      span,
    };
  };

  /** Module arguments: any tokens with balanced parentheses, split at top-level commas, each kept as written. */
  const moduleArgs = (ctx: Ctx): string[] => {
    expectPunc(ctx, "(");
    const args: string[] = [];
    let first: Tok | undefined;
    let last: Tok | undefined;
    let depth = 0;
    for (;;) {
      const tok = ctx.peek();
      if (tok === null) return expected(ctx, '")"');
      if (depth === 0 && tok.type === "punc" && (tok.value === "," || tok.value === ")")) {
        args.push(first === undefined ? "" : (sourceBetween(first, last!) ?? ""));
        first = last = undefined;
        ctx.next();
        if (tok.value === ")") return args;
        continue;
      }
      if (tok.type === "punc" && tok.value === "(") depth++;
      else if (tok.type === "punc" && tok.value === ")") depth--;
      ctx.next();
      if (first === undefined) first = tok;
      last = tok;
    }
  };

  const createVirtualTable = (ctx: Ctx, start: Position): TableStmt => {
    expectWord(ctx, "virtual");
    expectWord(ctx, "table");
    const exists = ifNotExists(ctx);
    const name = fullname(ctx);
    expectWord(ctx, "using");
    const module = nameOf(nm(ctx, "a module name"));
    const args = isPunc(ctx.peek(), "(") ? moduleArgs(ctx) : undefined;
    return {
      kind: "createVirtualTable",
      ...(exists && { ifNotExists: true as const }),
      name,
      module,
      ...(args !== undefined && { args }),
      span: spanFrom(start, ctx),
    };
  };

  /** CREATE VIEW (L5), the cursor on VIEW. */
  const createView = (ctx: Ctx, start: Position, temp: "temp" | "temporary" | undefined): TableStmt => {
    expectWord(ctx, "view");
    const params = kit.numberedParameters(ctx);
    const exists = ifNotExists(ctx);
    const name = fullname(ctx);
    const columns = isPunc(ctx.peek(), "(") ? eidlist(ctx) : undefined;
    expectWord(ctx, "as");
    if (!isWord(ctx.peek(), "select", "values", "with")) return expected(ctx, "SELECT, VALUES or WITH");
    const stmt: TableStmt = {
      kind: "createView",
      ...(temp !== undefined && { temp }),
      ...(exists && { ifNotExists: true as const }),
      name,
      ...(columns !== undefined && { columns }),
      query: kit.query(ctx),
      span: spanFrom(start, ctx),
    };
    // sqlite3CreateView's first test, as the statement is reduced: any parameter that got a number (`?0` and
    // `?N` past the limit get none). It overrides a message set on the same token.
    if (kit.numberedParameters(ctx) > params) pend(ctx, "parameters are not allowed in views", stmt.span, true);
    return stmt;
  };

  const create = (ctx: Ctx): TableStmt | CreateTrigger => {
    const start = ctx.position();
    expectWord(ctx, "create");
    const tok = ctx.peek();
    if (isWord(tok, "temp", "temporary")) {
      ctx.next();
      const temp = tok.value as "temp" | "temporary";
      if (isWord(ctx.peek(), "view")) return createView(ctx, start, temp);
      if (isWord(ctx.peek(), "trigger")) return kit.trigger(ctx, start, temp);
      if (!isWord(ctx.peek(), "table")) return expected(ctx, "TABLE, VIEW or TRIGGER");
      return createTable(ctx, start, temp);
    }
    if (isWord(tok, "table")) return createTable(ctx, start, undefined);
    if (isWord(tok, "view")) return createView(ctx, start, undefined);
    if (isWord(tok, "trigger")) return kit.trigger(ctx, start, undefined);
    if (isWord(tok, "unique")) {
      ctx.next();
      return createIndex(ctx, start, true);
    }
    if (isWord(tok, "index")) return createIndex(ctx, start, false);
    if (isWord(tok, "virtual")) return createVirtualTable(ctx, start);
    return expected(ctx, "TABLE, VIEW, INDEX, VIRTUAL TABLE or TRIGGER");
  };

  const alter = (ctx: Ctx): TableStmt => {
    const start = ctx.position();
    expectWord(ctx, "alter");
    expectWord(ctx, "table");
    const table = fullname(ctx);
    const finish = (action: AlterAction): TableStmt => ({
      kind: "alterTable",
      table,
      action,
      span: spanFrom(start, ctx),
    });
    const col = (ctx: Ctx) => (eatWord(ctx, "column") ? { column: true as const } : {});
    if (eatWord(ctx, "rename")) {
      if (eatWord(ctx, "to")) return finish({ kind: "renameTable", to: nameOf(nm(ctx)) });
      const column = col(ctx);
      const from = nameOf(nm(ctx, "a column name"));
      expectWord(ctx, "to");
      return finish({ kind: "renameColumn", ...column, from, to: nameOf(nm(ctx, "a column name")) });
    }
    if (eatWord(ctx, "add")) {
      if (isWord(ctx.peek(), "constraint") || isWord(ctx.peek(), "check")) {
        let name: Name | undefined;
        if (eatWord(ctx, "constraint")) name = nameOf(nm(ctx));
        expectWord(ctx, "check");
        expectPunc(ctx, "(");
        const e = expr(ctx);
        expectPunc(ctx, ")");
        const conflict = onConflict(ctx);
        return finish({
          kind: "addCheck",
          ...(name !== undefined && { name }),
          expr: e,
          ...(conflict !== undefined && { onConflict: conflict }),
        });
      }
      const column = col(ctx);
      const { def } = columnDef(ctx, nm(ctx, "a column name"));
      const stmt = finish({ kind: "addColumn", ...column, def });
      // sqlite3AlterFinishAddColumn, after the column's own checks (which win: it returns once one is set).
      if (def.constraints.some((c) => c.kind === "primaryKey")) pend(ctx, "Cannot add a PRIMARY KEY column", stmt.span);
      else if (def.constraints.some((c) => c.kind === "unique")) pend(ctx, "Cannot add a UNIQUE column", stmt.span);
      return stmt;
    }
    if (eatWord(ctx, "drop")) {
      if (eatWord(ctx, "constraint")) return finish({ kind: "dropConstraint", name: nameOf(nm(ctx)) });
      const column = col(ctx);
      return finish({ kind: "dropColumn", ...column, name: nameOf(nm(ctx, "a column name")) });
    }
    if (eatWord(ctx, "alter")) {
      const column = col(ctx);
      const name = nameOf(nm(ctx, "a column name"));
      if (eatWord(ctx, "drop")) {
        expectWord(ctx, "not");
        expectWord(ctx, "null");
        return finish({ kind: "dropNotNull", ...column, name });
      }
      expectWord(ctx, "set");
      expectWord(ctx, "not");
      expectWord(ctx, "null");
      const conflict = onConflict(ctx);
      return finish({ kind: "setNotNull", ...column, name, ...(conflict !== undefined && { onConflict: conflict }) });
    }
    return expected(ctx, "RENAME, ADD, DROP or ALTER");
  };

  const drop = (ctx: Ctx): TableStmt => {
    const start = ctx.position();
    expectWord(ctx, "drop");
    const tok = ctx.peek();
    if (!isWord(tok, "table", "index", "view", "trigger")) return expected(ctx, "TABLE, VIEW, INDEX or TRIGGER");
    ctx.next();
    const exists = ifExists(ctx);
    const name = fullname(ctx);
    return {
      kind: DROP_KINDS[tok.value as keyof typeof DROP_KINDS],
      ...(exists && { ifExists: true as const }),
      name,
      span: spanFrom(start, ctx),
    };
  };

  return {
    statement: (ctx) => {
      const tok = ctx.peek();
      if (isWord(tok, "create")) return create(ctx);
      if (isWord(tok, "alter")) return alter(ctx);
      if (isWord(tok, "drop")) return drop(ctx);
      return expected(ctx, "a statement");
    },
    columnList: eidlist,
  };
};
