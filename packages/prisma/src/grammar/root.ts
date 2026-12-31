import { custom, type Position, type Span } from "@parser-kit/core";
import {
  type Comment,
  type Ctx,
  expected,
  isComment,
  isNewline,
  newLines,
  noteBadLine,
  noteItem,
  readComment,
  type TT,
  takeDocumentation,
} from "./common";
import { type Datasource, type Generator, readConfigBlock } from "./config";
import { type Enum, readEnum } from "./enum";
import { type CompositeType, type Model, readModelBlock, type View } from "./model";
import { report, skipToBlock } from "./recovery";

// The top level: a document is a run of blocks, each led by its keyword, with comments and blank
// lines between. A new block kind is one line in `BLOCKS` (and its module).
//
// Keywords are case-sensitive and contextual: a block starts where a top-level item does, which is at
// the start of a line, after a block's `}`, or after a comment on the same line (`} generator b {` and
// `/* c */ datasource db {` are valid, as in the engine). Anywhere else the same words are names.

interface BlockKind {
  keyword: string;
  read: (ctx: Ctx, documentation: Comment[]) => Block;
}

export const BLOCKS: readonly BlockKind[] = [
  { keyword: "datasource", read: readConfigBlock },
  { keyword: "generator", read: readConfigBlock },
  { keyword: "model", read: readModelBlock },
  { keyword: "enum", read: readEnum },
  { keyword: "type", read: readModelBlock },
  { keyword: "view", read: readModelBlock },
];

export type Block = Datasource | Generator | Model | Enum | CompositeType | View;
export type TopMember = Block | Comment;

export interface PrismaDocument {
  type: "document";
  members: TopMember[];
  /** From the first member (its documentation included) to the last; empty, at the end of the input, when there are none. */
  span: Span;
}

// `"datasource", "generator", "model", "enum", "type" or "view"`. Pure, so a bundle that doesn't parse drops it.
const EXPECTED_BLOCK = /* @__PURE__ */ (() =>
  BLOCKS.map((block) => `"${block.keyword}"`)
    .join(", ")
    .replace(/, ([^,]*)$/, " or $1"))();

// Under `diagnose`, a bad line is reported, and parsing resumes at the next line whose first token is
// a block keyword: the lines between (a failed header's body, a `word { … }` block, stray `}` lines)
// are part of that one error, much as the engine reads a `word {` block as one error. Inside the body
// of a failed header (`model A B {`), a keyword resumes only at the very start of its line, up to the
// line that starts with `}` (see `skipToBlock` in recovery.ts).
const startsBlock = (token: { type: string; value: string }): boolean =>
  token.type === "ident" && BLOCKS.some((block) => block.keyword === token.value);

const FIRST = /* @__PURE__ */ (() => BLOCKS.map((block) => ({ type: "ident" as const, value: block.keyword })))();

export const document = /* @__PURE__ */ custom<PrismaDocument, TT>(
  (ctx) => {
    const members: TopMember[] = [];
    const lines = newLines();
    for (;;) {
      try {
        const token = ctx.peek();
        if (token === null) break;
        if (isNewline(token)) {
          ctx.next();
          lines.breaks++;
          continue;
        }
        if (isComment(token)) {
          const comment = readComment(ctx);
          noteItem(lines, comment);
          members.push(comment);
          continue;
        }
        const kind = token.type === "ident" ? BLOCKS.find((block) => block.keyword === token.value) : undefined;
        if (kind === undefined) throw expected(ctx, EXPECTED_BLOCK, token);
        const block = kind.read(ctx, takeDocumentation(members, lines));
        noteItem(lines, block);
        members.push(block);
      } catch (error) {
        if (!report(ctx, error)) throw error;
        skipToBlock(ctx, startsBlock);
        noteBadLine(lines);
      }
    }
    const first = members[0];
    const last = members[members.length - 1];
    const end: Position = ctx.lastEnd();
    return {
      type: "document",
      members,
      span:
        first && last
          ? {
              start: (first.type === "comment" ? first : (first.documentation[0] ?? first)).span.start,
              end: last.span.end,
            }
          : { start: end, end },
    };
  },
  { expected: EXPECTED_BLOCK, first: FIRST },
);
