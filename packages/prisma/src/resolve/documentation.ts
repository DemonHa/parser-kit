// The engine's documentation (DMMF `documentation`), computed from the AST's comments. The AST's own
// `documentation` is syntactic (the `///` run directly above); the engine's reaches further. Its parser
// (prisma-engines' schema-ast) reads comment lines into runs ("comment blocks"): comment lines one after
// another, with no blank line between. A run's text is its `///` lines (the text after `///`, its
// leading space dropped) and its `/* */` comments (trimmed; see `blockText` for a later one's quirk), joined with
// `\n`; `//` lines count for
// nothing, and a run of only `//` lines has no text.
//
// - In a body, the last run before a field or an enum value documents it, across blank lines and block
//   attributes; a field takes the run, so the next field starts afresh. A trailing `///` or `/* */`
//   comment is appended on a new line.
// - At the top level, a run directly followed by a block (on the next line) is pending; the next
//   model, view, type or enum takes it. A datasource or generator doesn't take it, so it passes to the
//   block after them; a run followed by a blank line is free-floating and changes nothing.

import type { Comment, PrismaDocument } from "../ast";

/** A run's text, or null when it has none. */
const runText = (run: readonly Comment[]): string | null => {
  const lines: string[] = [];
  run.forEach((comment, i) => {
    if (comment.doc === true) lines.push(comment.text.trimStart());
    else if (comment.block === true) lines.push(blockText(comment, i === 0));
  });
  return lines.length === 0 ? null : lines.join("\n");
};

/**
 * A `/* … *​/` line's text. The engine cuts two characters off each end of what its rule matched and
 * trims the rest. For a run's first comment that is the comment itself, so its text, trimmed; for a
 * later one the match starts at its line's indentation, so the cut leaves the `/*` (or part of it) in.
 */
const blockText = (comment: Comment, first: boolean): string => {
  const indent = first ? 0 : comment.span.start.col;
  return `${" ".repeat(indent)}/*${comment.text}*/`.slice(2, -2).trim();
};

/** Comments in source order, grouped into runs of consecutive lines. */
const runsOf = (comments: readonly Comment[]): Comment[][] => {
  const sorted = [...comments].sort(
    (a, b) => a.span.start.row - b.span.start.row || a.span.start.col - b.span.start.col,
  );
  const runs: Comment[][] = [];
  for (const comment of sorted) {
    const run = runs[runs.length - 1];
    const last = run?.[run.length - 1];
    if (last !== undefined && comment.span.start.row <= last.span.end.row + 1) run!.push(comment);
    else runs.push([comment]);
  }
  return runs;
};

/** The text of a trailing comment, as the engine appends it (null for a `//` one). */
const trailingText = (comment: Comment | null): string | null => (comment === null ? null : runText([comment]));

const join = (a: string | null, b: string | null): string | null => (a === null ? b : b === null ? a : `${a}\n${b}`);

/** Something documented in a body: its first row, and its own comments (syntactic documentation and trailing). */
export interface BodyItem {
  row: number;
  documentation: readonly Comment[];
  comment: Comment | null;
}

/**
 * The documentation of each documented item of a body (fields or enum values), in order. `comments`
 * are the body's comment members; `items` its fields or values, in order.
 */
export const bodyDocumentation = (comments: readonly Comment[], items: readonly BodyItem[]): (string | null)[] => {
  const runs = runsOf([...comments, ...items.flatMap((item) => item.documentation)]);
  const result: (string | null)[] = [];
  let next = 0;
  let pending: Comment[] | null = null;
  for (const item of items) {
    while (next < runs.length && runs[next]![0]!.span.start.row < item.row) pending = runs[next++]!;
    result.push(join(pending === null ? null : runText(pending), trailingText(item.comment)));
    pending = null;
  }
  return result;
};

/** The documentation of each top-level block, in member order (null for config blocks too). */
export const topDocumentation = (document: PrismaDocument): Map<object, string | null> => {
  const comments: Comment[] = [];
  for (const member of document.members) {
    if (member.type === "comment") comments.push(member);
    else comments.push(...member.documentation);
  }
  // The first run that ends on each row: a block's documentation run ends on the row above it.
  const endingOn = new Map<number, Comment[]>();
  for (const run of runsOf(comments)) {
    const row = run[run.length - 1]!.span.end.row;
    if (!endingOn.has(row)) endingOn.set(row, run);
  }
  const result = new Map<object, string | null>();
  let pending: Comment[] | null = null;
  for (const member of document.members) {
    if (member.type === "comment") continue;
    const run = endingOn.get(member.span.start.row - 1);
    if (run !== undefined) pending = run;
    if (member.type === "datasource" || member.type === "generator") continue;
    result.set(member, pending === null ? null : runText(pending));
    pending = null;
  }
  return result;
};
