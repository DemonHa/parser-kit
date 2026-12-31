import { type ParseContext, ParseError, type Position, type Span, type Token } from "@parser-kit/core";
import type { PrismaTokenType } from "../lexer";
import { isDigit } from "../text";
import { report, skipLine } from "./recovery";

// The rules every construct shares: names, expressions, arguments, comments and documentation, and
// the block body reader. They are plain functions over the parse context, called from the `custom()`
// rules of each construct; every decision is made by looking at tokens, never by backtracking.
//
// The grammar reads the lexer's full token stream: line breaks are tokens, and so are comments, which
// stay in the AST.

export type TT = PrismaTokenType;
export type Ctx = ParseContext<TT>;
type Tok = Token<TT>;

// --- AST: names, comments and expressions ---

/** A name as written: a block's, a property's or an argument's. PSL has no quoted names. */
export interface Name {
  value: string;
  span: Span;
}

/**
 * A comment. `text` is what follows `//` or `///` to the end of the line (a `\r` before the line break
 * left out), or what is between `/*` and `*​/`, as written. `doc` marks a `///` comment, `block` a
 * `/* … *​/` one.
 */
export interface Comment {
  type: "comment";
  text: string;
  doc?: true;
  block?: true;
  span: Span;
}

/** `"…"`, decoded; its span covers the quotes. */
export interface StringValue {
  kind: "string";
  value: string;
  span: Span;
}

/**
 * A number, any sign included. `raw` is the literal as written whenever that isn't exactly what
 * `String(value)` gives back for a safe integer: `1.50`, `007`, `-0`.
 */
export interface NumberValue {
  kind: "number";
  value: number;
  raw?: string;
  span: Span;
}

/** A bare path: `true`, `Cascade`, `strict`, `es.next`. `value` is the path as written, dots included. */
export interface ConstantValue {
  kind: "constant";
  value: string;
  span: Span;
}

/** `[a, b]`. */
export interface ArrayValue {
  kind: "array";
  items: Expression[];
  span: Span;
}

/** `name(args)`: `env("URL")`, `config(path: "x")`. `name` is a path as written. */
export interface FunctionValue {
  kind: "function";
  name: string;
  args: Argument[];
  span: Span;
}

/** `{ a: 1, b: "x" }`. The Prisma 7 engine reads it; Prisma 6's rejects it (see the README). */
export interface ObjectValue {
  kind: "object";
  members: ObjectMember[];
  span: Span;
}

export interface ObjectMember {
  name: Name;
  value: Expression;
  span: Span;
}

export type Expression = StringValue | NumberValue | ConstantValue | ArrayValue | FunctionValue | ObjectValue;

/**
 * One argument of a call: positional (`name` null), named (`name: value`), or a name with no value
 * (`name:`, `value` null), which the engine's grammar allows.
 */
export interface Argument {
  name: Name | null;
  value: Expression | null;
  span: Span;
}

// --- Tokens ---

export const isPunc = (token: Tok | null, value: string): boolean =>
  token !== null && token.type === "punc" && token.value === value;

export const isNewline = (token: Tok | null): boolean => isPunc(token, "\n");

export const isComment = (token: Tok | null): boolean =>
  token !== null && (token.type === "comment" || token.type === "docComment" || token.type === "blockComment");

/** A token that may be a name: an identifier, or digits alone (which lex as a number). */
export const isName = (token: Tok | null): token is Tok =>
  token !== null && (token.type === "ident" || (token.type === "number" && /^[0-9]+$/.test(token.value)));

/** How an error message names what it found. */
export const found = (token: Tok | null): string => {
  if (token === null) return "the end of input";
  switch (token.type) {
    case "string":
      return "a string";
    case "comment":
    case "docComment":
    case "blockComment":
      return "a comment";
    default:
      return token.value === "\n" ? "a new line" : `"${token.value}"`;
  }
};

export const spanOf = (token: Tok): Span => ({ start: token.position.start, end: token.position.end });

/** The error `Expected <expected> but found <the next token>`, at that token (or at the end of the input). */
export const expected = (ctx: Ctx, what: string, token: Tok | null = ctx.peek()): ParseError => {
  const at = token?.position ?? { start: ctx.lastEnd(), end: ctx.lastEnd() };
  return new ParseError(`Expected ${what} but found ${found(token)}`, at.start, at.end);
};

export const fail = (ctx: Ctx, what: string, token?: Tok | null): never => {
  throw expected(ctx, what, token);
};

/** Consume the punctuation `value`, or fail with `Expected "value" …`. */
export const expectPunc = (ctx: Ctx, value: string): Tok => {
  const token = ctx.peek();
  if (!isPunc(token, value)) fail(ctx, `"${value}"`, token);
  return ctx.next()!;
};

/** True when `b` starts where `a` ends: no space between them. */
export const touches = (a: Tok, b: Tok | null): b is Tok =>
  b !== null && a.position.end.row === b.position.start.row && a.position.end.col === b.position.start.col;

// --- Names ---

export const readName = (ctx: Ctx, what: string): Name => {
  const token = ctx.peek();
  if (!isName(token)) return fail(ctx, what, token);
  ctx.next();
  return { value: token.value, span: spanOf(token) };
};

// --- Comments and documentation ---

export const readComment = (ctx: Ctx): Comment => readCommentToken(ctx.next()!);

const readCommentToken = (token: Tok): Comment => {
  const comment: Comment = { type: "comment", text: token.value, span: spanOf(token) };
  if (token.type === "docComment") comment.doc = true;
  else if (token.type === "blockComment") comment.block = true;
  return comment;
};

/**
 * How the items of a run (a body, or the top level) sit on their lines, for documentation: the line
 * breaks read since the last item, and how many came before each comment. Line breaks are counted as
 * tokens, not rows: rows count `\n` only (as the engines' line numbers do), so a lone `\r` line end
 * would otherwise read as no line break.
 */
export interface Lines {
  breaks: number;
  before: WeakMap<Comment, number>;
}

/** A run starts at the start of a line: the start of the input, or the line after a body's `{`. */
export const newLines = (): Lines => ({ breaks: 1, before: new WeakMap() });

/** Note an item read: a comment remembers the line breaks before it. */
export const noteItem = (lines: Lines, item: object): void => {
  if ((item as Comment).type === "comment") lines.before.set(item as Comment, lines.breaks);
  lines.breaks = 0;
};

/** After a bad line, nothing above it documents what follows. */
export const noteBadLine = (lines: Lines): void => {
  lines.breaks = 2;
};

/**
 * The documentation of the declaration about to be read: the run of `///` comments at the end of
 * `members`, each alone on the line directly above the next, the last directly above the declaration.
 * They are taken off `members`. Anything else between (a blank line, a `//` or `/* *​/` comment) ends
 * the run, and so does a `///` that isn't alone on its line.
 */
export const takeDocumentation = (members: { type: string }[], lines: Lines): Comment[] => {
  const docs: Comment[] = [];
  let gap = lines.breaks;
  for (let last = members[members.length - 1]; last !== undefined; last = members[members.length - 1]) {
    if (gap !== 1 || last.type !== "comment" || (last as Comment).doc !== true) break;
    // A `///` after something else on its line (`} /// d`, `/* c */ /// d`) is not alone on it.
    const before = lines.before.get(last as Comment) ?? 0;
    if (before === 0) break;
    docs.unshift(members.pop() as Comment);
    gap = before;
  }
  return docs;
};

// --- Expressions ---

const decodeNumber = (token: Tok): NumberValue => {
  const value = Number(token.value);
  const number: NumberValue = { kind: "number", value, span: spanOf(token) };
  if (!(Number.isSafeInteger(value) && String(value) === token.value)) number.raw = token.value;
  return number;
};

/**
 * A path: a word, then `.` and an optional word, any number of times, all touching (`a.b`, `a.`,
 * `a..b`, `a.1`), as the engine's atomic `path` rule reads it. Its first word was checked by the caller.
 */
export const readPath = (ctx: Ctx): { text: string; span: Span } => {
  let last = ctx.next()!;
  const start = last.position.start;
  let text = last.value;
  for (let next = ctx.peek(); isPunc(next, ".") && touches(last, next); next = ctx.peek()) {
    last = ctx.next()!;
    text += ".";
    const part = ctx.peek();
    if (touches(last, part) && (part.type === "ident" || (part.type === "number" && !part.value.startsWith("-")))) {
      last = ctx.next()!;
      text += part.value;
    }
  }
  return { text, span: { start, end: last.position.end } };
};

/**
 * An expression: a number, a string, a path (a constant), a call (a path and its arguments, with or
 * without a space before `(`), an array or an object. As in the engine, a number is tried before a
 * path, so a word that starts with a digit (`1abc`) is not a value: the engine reads `1` and then
 * rejects the rest of the line.
 */
export const readExpression = (ctx: Ctx): Expression => {
  const token = ctx.peek();
  if (token === null) return fail(ctx, "a value", token);
  switch (token.type) {
    case "number":
      ctx.next();
      return decodeNumber(token);
    case "string":
      ctx.next();
      return { kind: "string", value: token.value, span: spanOf(token) };
    case "ident": {
      if (isDigit(token.value[0]!)) return fail(ctx, "a value", token);
      const path = readPath(ctx);
      if (!isPunc(ctx.peek(), "(")) return { kind: "constant", value: path.text, span: path.span };
      const args = readArguments(ctx);
      return { kind: "function", name: path.text, args, span: { start: path.span.start, end: ctx.lastEnd() } };
    }
    case "punc":
      if (token.value === "[") return readArray(ctx);
      if (token.value === "{") return readObject(ctx);
  }
  return fail(ctx, "a value", token);
};

/** `[`, values separated by `,` (no trailing comma), `]`, on one line. */
const readArray = (ctx: Ctx): ArrayValue => {
  const start = ctx.next()!.position.start;
  const items: Expression[] = [];
  if (isPunc(ctx.peek(), "]")) ctx.next();
  else {
    for (;;) {
      if (!startsValue(ctx.peek())) fail(ctx, items.length === 0 ? 'a value or "]"' : "a value");
      items.push(readExpression(ctx));
      if (isPunc(ctx.peek(), "]")) {
        ctx.next();
        break;
      }
      if (!isPunc(ctx.peek(), ",")) fail(ctx, '"," or "]"');
      ctx.next();
    }
  }
  return { kind: "array", items, span: { start, end: ctx.lastEnd() } };
};

/** `{`, `name: value` members separated by `,` (no trailing comma), `}`, on one line. */
const readObject = (ctx: Ctx): ObjectValue => {
  const start = ctx.next()!.position.start;
  const members: ObjectMember[] = [];
  if (isPunc(ctx.peek(), "}")) ctx.next();
  else {
    for (;;) {
      const name = readName(ctx, members.length === 0 ? 'a name or "}"' : "a name");
      expectPunc(ctx, ":");
      if (!startsValue(ctx.peek())) fail(ctx, "a value");
      const value = readExpression(ctx);
      members.push({ name, value, span: { start: name.span.start, end: value.span.end } });
      if (isPunc(ctx.peek(), "}")) {
        ctx.next();
        break;
      }
      if (!isPunc(ctx.peek(), ",")) fail(ctx, '"," or "}"');
      ctx.next();
    }
  }
  return { kind: "object", members, span: { start, end: ctx.lastEnd() } };
};

/** Whether a token can start a value (it may still fail, as `1abc` does). */
const startsValue = (token: Tok | null): boolean =>
  token !== null &&
  (token.type === "number" ||
    token.type === "string" ||
    token.type === "ident" ||
    isPunc(token, "[") ||
    isPunc(token, "{"));

/**
 * `(`, arguments separated by `,`, an optional trailing `,`, `)`, on one line. An argument is
 * `name: value`, `name:` with no value, or a value. `(,)` is an empty list with a trailing comma, as
 * the engine's grammar allows.
 */
export const readArguments = (ctx: Ctx): Argument[] => {
  ctx.next();
  const args: Argument[] = [];
  if (isPunc(ctx.peek(), ",")) {
    ctx.next();
    expectPunc(ctx, ")");
    return args;
  }
  while (!isPunc(ctx.peek(), ")")) {
    args.push(readArgument(ctx, 'an argument or ")"'));
    if (isPunc(ctx.peek(), ")")) break;
    if (!isPunc(ctx.peek(), ",")) fail(ctx, '"," or ")"');
    ctx.next();
  }
  ctx.next();
  return args;
};

const readArgument = (ctx: Ctx, what: string): Argument => {
  const token = ctx.peek();
  if (isName(token) && isPunc(ctx.peekAhead(1), ":")) {
    const name = readName(ctx, what);
    const colon = ctx.next()!;
    const next = ctx.peek();
    if (isPunc(next, ",") || isPunc(next, ")"))
      return { name, value: null, span: { start: name.span.start, end: colon.position.end } };
    if (!startsValue(next)) fail(ctx, "a value", next);
    const value = readExpression(ctx);
    return { name, value, span: { start: name.span.start, end: value.span.end } };
  }
  if (!startsValue(token)) fail(ctx, what, token);
  const value = readExpression(ctx);
  return { name: null, value, span: value.span };
};

// --- Lines and bodies ---

/**
 * What may end an item's line: one comment (it may run onto later lines if it is a block comment),
 * then a line break, or the end of the input. Returns the comment. The line break is left for the
 * caller's loop. Anything else is `Expected a new line but found …`: two items on one line.
 */
export const readLineEnd = (ctx: Ctx): Comment | null => {
  const comment = isComment(ctx.peek()) ? readComment(ctx) : null;
  const next = ctx.peek();
  if (next !== null && !isNewline(next)) {
    const error = expected(ctx, "a new line", next);
    // After a block comment that runs onto later lines, the engine rejects the item's own line first.
    if (comment !== null && spansLines(comment)) throw new ParseError(error.msg, comment.span.start, error.end);
    throw error;
  }
  return comment;
};

/** Whether a (block) comment runs over more than one line; read from its text, as rows miss a lone `\r`. */
const spansLines = (comment: Comment): boolean => /[\n\r]/.test(comment.text);

/**
 * The rest of a `{` line: nothing, or one comment, which is returned. The engine drops this line up to
 * its first line break silently (README difference D-1), so the line is read to its end first:
 *
 * - a block comment on it that runs onto the next line is reported at its first line break (README
 *   difference D-2). The engine's next line starts inside the comment there, and it reads the rest of
 *   the comment as schema lines: it rejects the first of them that isn't valid PSL, on this line or a
 *   later one, and accepts a rest that happens to read as valid lines;
 * - otherwise anything but one comment is `Expected a new line after "{" but found …` (D-1), a token
 *   the lexer can't read included.
 */
const readOpenLine = (ctx: Ctx): Comment | null => {
  const items: Tok[] = [];
  let unreadable: ParseError | null = null;
  for (;;) {
    let token: Tok | null;
    try {
      token = ctx.peek();
    } catch (error) {
      if (!(error instanceof ParseError)) throw error;
      unreadable ??= error;
      continue;
    }
    if (token === null || isNewline(token)) break;
    ctx.next();
    if (token.type === "blockComment" && /[\n\r]/.test(token.value)) {
      throw new ParseError(
        `Expected the comment after "{" to end on its line`,
        afterFirstBreak(token),
        token.position.end,
      );
    }
    items.push(token);
  }
  const extra = items.find((token, i) => i > 0 || !isComment(token));
  if (unreadable !== null && (extra === undefined || before(unreadable.start, extra.position.start)))
    throw new ParseError(
      `Expected a new line after "{" but found text that isn't valid PSL (${unreadable.msg})`,
      unreadable.start,
      unreadable.end,
    );
  if (extra !== undefined) throw expected(ctx, 'a new line after "{"', extra);
  const [first] = items;
  if (first === undefined) return null;
  return readCommentToken(first);
};

const before = (a: Position, b: Position): boolean => a.row < b.row || (a.row === b.row && a.col < b.col);

/** Where the line after a block comment's first line break starts: rows count `\n` only, as the engines' lines do. */
const afterFirstBreak = (token: Tok): Position => {
  const { row, col } = token.position.start;
  const at = token.value.search(/[\n\r]/);
  const text = token.value;
  if (text[at] === "\n" || text[at + 1] === "\n") return { row: row + 1, col: 0 };
  return { row, col: col + 2 + at + 1 };
};

/** A body's contents: the comment after its `{`, its members, and whether its `}` was found. */
export interface Body<M> {
  comment: Comment | null;
  members: (M | Comment)[];
  /** The `}`, or null when the input ended first. */
  close: Tok | null;
}

/**
 * A `{ … }` body, its `{` (`open`) just consumed. This is the one body reader: every block (config
 * blocks, models, views, composite types and enums, through `readBlock`) passes its member reader.
 *
 * - After `{`, only one comment may follow on its line (README difference D-1: the engine drops any
 *   text there silently). A block comment there must end on that line (D-2).
 * - Lines hold comments, blank lines, and one member each. `readMember` reads a member from its first
 *   token to the end of its line (not the line break) and gets the documentation taken off the
 *   comments above it.
 * - `}` closes the body only as the first item of a line (comments may come before it); after it the
 *   caller's loop goes on on the same line.
 * - A bad line is one error, and the body goes on at the next line.
 * - A body that reaches the end of the input is `Expected "}" to close this block …`, reported on its
 *   `{`: the engine reads such a block's header line as its first bad line. To keep that order under
 *   `parse` too, the body holds its errors and reports them when it ends, the unclosed error first.
 */
export const readBody = <M extends { type: string; span: Span }>(
  ctx: Ctx,
  open: Tok,
  readMember: (ctx: Ctx, documentation: Comment[]) => M,
): Body<M> => {
  const errors: ParseError[] = [];
  const members: (M | Comment)[] = [];
  let comment: Comment | null = null;
  let close: Tok | null = null;
  const lines = newLines();
  const fault = (error: unknown) => {
    if (!(error instanceof ParseError)) throw error;
    errors.push(error);
    skipLine(ctx);
    noteBadLine(lines);
  };

  try {
    comment = readOpenLine(ctx);
  } catch (error) {
    fault(error);
  }

  for (;;) {
    try {
      const token = ctx.peek();
      if (token === null) break;
      if (isNewline(token)) {
        ctx.next();
        lines.breaks++;
      } else if (isComment(token)) {
        const comment = readComment(ctx);
        noteItem(lines, comment);
        members.push(comment);
      } else if (isPunc(token, "}")) {
        close = ctx.next()!;
        break;
      } else {
        // A block attribute takes no documentation: the engine documents none (see AGENTS.md).
        const member = readMember(ctx, isPunc(token, "@@") ? [] : takeDocumentation(members, lines));
        noteItem(lines, member);
        members.push(member);
      }
    } catch (error) {
      fault(error);
    }
  }

  if (close === null)
    errors.unshift(
      new ParseError(
        `Expected "}" to close this block but found the end of input`,
        open.position.start,
        open.position.end,
      ),
    );
  for (const error of errors) if (!report(ctx, error)) throw error;
  return { comment, members, close };
};

/** What every block reads: its keyword, name, the comment after `{`, its members and its span. */
export interface BlockParts<M> {
  keyword: string;
  name: Name;
  comment: Comment | null;
  members: (M | Comment)[];
  /** From the keyword to the `}` (or the last member, or the `{`, when the `}` is missing). */
  span: Span;
}

/**
 * A block from its keyword (the next token): `<keyword> <name> {`, then its body through `readBody`
 * with `readMember`.
 */
export const readBlock = <M extends { type: string; span: Span }>(
  ctx: Ctx,
  readMember: (ctx: Ctx, documentation: Comment[]) => M,
): BlockParts<M> => {
  const keyword = ctx.next()!;
  const name = readName(ctx, "a name");
  const open = expectPunc(ctx, "{");
  const body = readBody(ctx, open, readMember);
  const last = body.close ?? body.members[body.members.length - 1] ?? open;
  const end = "position" in last ? last.position.end : last.span.end;
  return {
    keyword: keyword.value,
    name,
    comment: body.comment,
    members: body.members,
    span: { start: keyword.position.start, end },
  };
};
