// Token helpers shared by the MySQL grammar's rule files (`grammar.ts` for
// expressions, `select.ts` for queries, `tables.ts` for CREATE TABLE and
// CREATE INDEX, `dml.ts` for DML, `session.ts` for session statements,
// `ddl.ts` for ALTER and the other DDL), the `@@` system-variable reader
// expressions and SET share, and the account readers: `readUser` (SHOW, a
// DEFINER, the account statements) and `readRole` (role lists).

import { describeFound, type ParseContext, type Span, type Token } from "@parser-kit/core";
import { INTRODUCER_CHARSETS, KEYWORDS_BOTH, NEVER_NAMES, ROLE_REFUSED } from "./keywords";
import { type MysqlTokenType, rawName } from "./lexer";

export type Ctx = ParseContext<MysqlTokenType>;
export type Tok = Token<MysqlTokenType>;

export const isWord = (tok: Tok | null, ...words: string[]): tok is Tok =>
  tok !== null && tok.type === "ident" && words.includes(tok.value);
export const isPunc = (tok: Tok | null, value: string): tok is Tok =>
  tok !== null && tok.type === "punc" && tok.value === value;
export const isOp = (tok: Tok | null, ...ops: string[]): tok is Tok =>
  tok !== null && tok.type === "op" && ops.includes(tok.value);

export const expected = (ctx: Ctx, what: string): never =>
  ctx.croak(`Expected ${what} but found ${describeFound(ctx.peek())}`);
export const expectWord = (ctx: Ctx, word: string): Tok => {
  const tok = ctx.peek();
  if (!isWord(tok, word)) return expected(ctx, word.toUpperCase());
  return ctx.next()!;
};
export const expectPunc = (ctx: Ctx, value: string): Tok => {
  const tok = ctx.peek();
  if (!isPunc(tok, value)) return expected(ctx, `"${value}"`);
  return ctx.next()!;
};
export const eatWord = (ctx: Ctx, word: string): boolean => {
  if (!isWord(ctx.peek(), word)) return false;
  ctx.next();
  return true;
};
export const eatPunc = (ctx: Ctx, value: string): boolean => {
  if (!isPunc(ctx.peek(), value)) return false;
  ctx.next();
  return true;
};

/** A name: a backticked name, or a word no version of MySQL refuses as one (no character-set introducer). */
export const isNameToken = (tok: Tok | null): tok is Tok =>
  tok !== null &&
  (tok.type === "qident" || (tok.type === "ident" && !NEVER_NAMES.has(tok.value.toUpperCase()) && !isIntroducer(tok)));
/** The text a name token stands for, as written. */
export const nameText = (tok: Tok): string => (tok.type === "ident" ? rawName(tok) : tok.value);
export const readName = (ctx: Ctx, what = "a name"): string => {
  const tok = ctx.peek();
  if (!isNameToken(tok)) return expected(ctx, what);
  return nameText(ctx.next()!);
};
/**
 * Whether `(` makes the word at `ctx.peekAhead(offset)` MySQL's function token rather than a name:
 * `functionSymbol` (the grammar's, per mode set) holds for it and the token after it. COUNT, NOW,
 * SUM, … touching `(` (or spaced by whitespace alone under IGNORE_SPACE) are never names there.
 */
export const functionTokenAt = (
  ctx: Ctx,
  functionSymbol: (name: Tok, next: Tok | null) => boolean,
  offset = 0,
): boolean => {
  const tok = ctx.peekAhead(offset);
  return isNameToken(tok) && functionSymbol(tok, ctx.peekAhead(offset + 1));
};
/** A name that `(` may follow (a CTE's, `INSERT … AS row(a)`'s): refused where `(` makes it a function token. */
export const nameBeforeParen = (
  ctx: Ctx,
  functionSymbol: (name: Tok, next: Tok | null) => boolean,
  what: string,
): string => (functionTokenAt(ctx, functionSymbol) ? expected(ctx, what) : readName(ctx, what));
/** MySQL's IDENT_sys: a backticked name or a plain word that is no keyword (`ngram`, `4M`, not `comment`). */
export const readIdentSys = (ctx: Ctx, what: string): string => {
  const tok = ctx.peek();
  if (
    tok === null ||
    !(
      tok.type === "qident" ||
      (tok.type === "ident" && !KEYWORDS_BOTH.has(tok.value.toUpperCase()) && !isIntroducer(tok))
    )
  ) {
    return expected(ctx, what);
  }
  return nameText(ctx.next()!);
};
/** After a dot every word is a name, reserved or not (`t.select`). */
export const readPartAfterDot = (ctx: Ctx): string => {
  const tok = ctx.peek();
  if (tok === null || (tok.type !== "ident" && tok.type !== "qident")) return expected(ctx, "a name");
  return nameText(ctx.next()!);
};
/** Whether a token can be a charset or collation name (MySQL's `ident_or_text | BINARY`): not a reserved word. */
export const isCharsetNameToken = (tok: Tok | null): tok is Tok =>
  tok !== null &&
  (tok.type === "string" || (tok.type === "ident" && tok.value === "binary") || isNameToken(tok as Tok | null));
/** A charset or collation name: a name or a string (`utf8mb4`, `'utf8mb4'`), or BINARY; no reserved word. */
export const readCharsetName = (ctx: Ctx): string => {
  const tok = ctx.peek();
  if (isCharsetNameToken(tok)) {
    ctx.next();
    return tok.type === "ident" ? rawName(tok) : tok.value;
  }
  return expected(ctx, "a character set or collation name");
};
export const readNumber = (ctx: Ctx): string => {
  const tok = ctx.peek();
  if (tok === null || tok.type !== "number") return expected(ctx, "a number");
  return ctx.next()!.value;
};

/** Whether an ident token is a character-set introducer (`_utf8mb4`), which is never a name. */
export const isIntroducer = (tok: Tok | null): boolean =>
  tok !== null && tok.type === "ident" && tok.value.startsWith("_") && INTRODUCER_CHARSETS.has(tok.value.slice(1));

/** `X'41'` against `0x41` (and `b'1'` against `0b1`): the token's width tells them apart. */
export const literalForm = (tok: Tok): "quoted" | "prefixed" =>
  tok.position.end.col - tok.position.start.col === tok.value.length + 3 ? "quoted" : "prefixed";

/** The scopes SET may name before a system variable (`SET GLOBAL x`, `SET @@persist.x`). */
export const SYSVAR_SCOPES: ReadonlySet<string> = new Set(["global", "session", "local", "persist", "persist_only"]);
/** The scopes an expression's `@@` takes: `SELECT @@persist.x` names the variable `persist.x`. */
const EXPRESSION_SCOPES: ReadonlySet<string> = new Set(["global", "session", "local"]);
export type SysVarScope = "global" | "session" | "local" | "persist" | "persist_only";
/** The scopes that can't be the first of two name parts, bare or backticked (`@@global.local.x`). */
const NOT_FIRST_OF_TWO = new Set(["global", "session", "local"]);

/**
 * A `@@` system variable at the cursor (a `sysvar` or `qsysvar` token), as MySQL reads it: an
 * optional scope, then one or two name parts (`@@x`, `@@global.x`, `@@x.y`, `` @@global.`a`.b ``).
 * A bare scope word first is the scope; a name backticked right after `@@` never is. After a dot
 * the next part may be a separate token (`` @@global.`x` ``, `@@global. x`), and the dot too
 * (`@@global .x`, `@@x .y`). GLOBAL, SESSION and
 * LOCAL are never the first of two parts, and a scope alone names nothing (`@@global`). SET
 * (`set`) takes all five scopes; an expression only GLOBAL, SESSION and LOCAL.
 */
export const readSysVarParts = (ctx: Ctx, set: boolean): { scope?: SysVarScope; parts: string[] } => {
  const scopes = set ? SYSVAR_SCOPES : EXPRESSION_SCOPES;
  const tok = ctx.peek();
  if (tok === null || (tok.type !== "sysvar" && tok.type !== "qsysvar")) return expected(ctx, "a system variable");
  const fail = (): never => ctx.croak(`Expected a variable name but found ${describeFound(tok)}`);
  ctx.next();
  let scope: SysVarScope | undefined;
  const parts: string[] = [];
  let open = false;
  if (tok.type === "qsysvar") parts.push(tok.value);
  else {
    const segments = tok.value.split(".");
    open = segments.length > 1 && segments.at(-1) === "";
    if (open) segments.pop();
    if (segments.some((segment) => segment === "")) fail();
    // A dot after the token, spaced (`@@global .x`), continues the name as the token's own dot does.
    if (!open && isPunc(ctx.peek(), ".")) {
      ctx.next();
      open = true;
    }
    if (scopes.has(segments[0]!.toLowerCase())) {
      // A scope alone names nothing: `@@global` is a syntax error.
      if (segments.length === 1 && !open) return fail();
      scope = segments.shift()!.toLowerCase() as SysVarScope;
    }
    for (const segment of segments) parts.push(segment);
  }
  // A part after a dot: the token's own trailing dot, or a `.` token after a part (spaced or after a
  // backticked one); more parts than two are refused below.
  for (;;) {
    if (!open) {
      if (!isPunc(ctx.peek(), ".")) break;
      ctx.next();
    }
    const next = ctx.peek();
    if (next === null || (next.type !== "ident" && next.type !== "qident")) return fail();
    ctx.next();
    parts.push(next.type === "qident" ? next.value : rawName(next));
    open = false;
  }
  if (parts.length === 0 || parts.length > 2) return fail();
  if (parts.length === 2 && NOT_FIRST_OF_TWO.has(parts[0]!.toLowerCase())) return fail();
  return scope === undefined ? { parts } : { scope, parts };
};

/** An account: `name [@host]` (a name or a string, `string` keeping which), or `CURRENT_USER [()]`. */
export type User =
  | { kind: "user"; name: string; string?: true; host?: string; span: Span }
  | { kind: "currentUser"; parens?: true; span: Span };

/** An account at the cursor: `CURRENT_USER [()]`, or a name or a string, then the host as MySQL's `@` token after it. */
export const readUser = (ctx: Ctx): User => {
  const start = ctx.position();
  const tok = ctx.peek();
  if (tok?.type === "ident" && tok.value === "current_user") {
    ctx.next();
    if (!isPunc(ctx.peek(), "(")) return { kind: "currentUser", span: ctx.spanFrom(start) };
    ctx.next();
    expectPunc(ctx, ")");
    return { kind: "currentUser", parens: true, span: ctx.spanFrom(start) };
  }
  let node: Omit<Extract<User, { kind: "user" }>, "span">;
  if (tok?.type === "string") {
    ctx.next();
    node = { kind: "user", name: tok.value, string: true };
  } else if (isNameToken(tok)) {
    ctx.next();
    node = { kind: "user", name: nameText(tok) };
  } else return expected(ctx, "a user name");
  // The host is MySQL's `@` straight after the name: our lexer's user-variable token (`@'h'`, `@h`).
  if (ctx.peek()?.type === "uservar") node.host = ctx.next()!.value;
  return { ...node, span: ctx.spanFrom(start) };
};

/** A role name token: MySQL's `role_ident`, a name less the keywords it refuses (`ROLE_REFUSED`). */
export const isRoleNameToken = (tok: Tok | null): tok is Tok =>
  isNameToken(tok) && !(tok.type === "ident" && ROLE_REFUSED.has(tok.value));

/**
 * A role at the cursor: `name [@host]`, a role name (`isRoleNameToken`) or a string, as `readUser` reads
 * an account but with no CURRENT_USER. The same shape as an account's, so one printer prints both.
 */
export const readRole = (ctx: Ctx): Extract<User, { kind: "user" }> => {
  const start = ctx.position();
  const tok = ctx.peek();
  let node: Omit<Extract<User, { kind: "user" }>, "span">;
  if (tok?.type === "string") {
    ctx.next();
    node = { kind: "user", name: tok.value, string: true };
  } else if (isRoleNameToken(tok)) {
    ctx.next();
    node = { kind: "user", name: nameText(tok) };
  } else return expected(ctx, "a role name");
  if (ctx.peek()?.type === "uservar") node.host = ctx.next()!.value;
  return { ...node, span: ctx.spanFrom(start) };
};
