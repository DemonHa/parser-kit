import { createInputStream, type Position, type Span, type Token } from "@parser-kit/core";
import type { AnyDialect } from "./dialect";

// The span property: every node's span is a slice of the source that starts
// where a token starts and ends where a token ends, so `source.slice(span)` is
// the node's own text, never part of a token (a string's body without its
// quotes, `N'x` without the closing quote). Tokens are read with the adapter's
// comment-keeping lexer, whose tokens span what the parse lexer's do.

/**
 * A row-and-column position as an offset into `source`: rows are 1-based,
 * split at `\n`; columns are 0-based UTF-16 units.
 */
export const offsetOf = (lineStarts: readonly number[], position: Position): number =>
  lineStarts[position.row - 1]! + position.col;

export const lineStartsOf = (source: string): number[] => {
  const starts = [0];
  for (let index = source.indexOf("\n"); index !== -1; index = source.indexOf("\n", index + 1)) starts.push(index + 1);
  return starts;
};

/** `source` sliced by `span`. */
export const sliceSpan = (source: string, span: Span): string => {
  const lineStarts = lineStartsOf(source);
  return source.slice(offsetOf(lineStarts, span.start), offsetOf(lineStarts, span.end));
};

const isSpan = (value: unknown): value is Span => {
  if (value === null || typeof value !== "object") return false;
  const { start, end } = value as Partial<Span>;
  return typeof start?.row === "number" && typeof end?.row === "number";
};

/** Every object in `tree` that carries a span, outermost first. */
export function spannedNodes(tree: unknown): { kind: string; span: Span; node: Record<string, unknown> }[] {
  const found: { kind: string; span: Span; node: Record<string, unknown> }[] = [];
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) walk(item);
      return;
    }
    if (value === null || typeof value !== "object") return;
    const node = value as Record<string, unknown>;
    if (isSpan(node.span)) found.push({ kind: String(node.kind ?? "?"), span: node.span, node });
    for (const [key, entry] of Object.entries(node)) if (key !== "span") walk(entry);
  };
  walk(tree);
  return found;
}

/**
 * The sources whose tree has a node spanning anything but whole tokens, one
 * line per such node: the source, the node's kind and its sliced text. A
 * source that doesn't parse is reported too: the lists hold parsing SQL.
 * `inner` names the places inside a token where the grammar reads two (the
 * lexer's token is one where the server's scanner reads two), as offsets
 * from the token's start.
 */
export function spanBoundaryFailures(
  d: AnyDialect,
  sources: readonly string[],
  inner: (token: Token<string>) => readonly number[] = () => [],
): string[] {
  const failures: string[] = [];
  for (const source of sources) {
    let tree: unknown;
    try {
      tree = d.parse(source);
    } catch (error) {
      failures.push(`${JSON.stringify(source)} throws: ${(error as Error).message}`);
      continue;
    }
    const lineStarts = lineStartsOf(source);
    const starts = new Set<number>();
    const ends = new Set<number>();
    const stream = d.lexer.tokenize(createInputStream(source));
    for (let token = stream.next(); token !== null; token = stream.next()) {
      const start = offsetOf(lineStarts, token.position.start);
      starts.add(start);
      ends.add(offsetOf(lineStarts, token.position.end));
      for (const offset of inner(token)) {
        starts.add(start + offset);
        ends.add(start + offset);
      }
    }
    failures.push(...treeSpanFailures(source, tree, starts, ends));
  }
  return failures;
}

/**
 * The span failures of one parsed `tree` of `source`, given the offsets where
 * tokens start and end: each node's span, and each of its sub-spans (a `Span`
 * or `Span[]` member of `span` beside `start` and `end`, which locates the
 * node's field of the same name), must start and end at token boundaries; a
 * sub-span must also lie inside its node's span and name a field the node has.
 */
export function treeSpanFailures(
  source: string,
  tree: unknown,
  starts: ReadonlySet<number>,
  ends: ReadonlySet<number>,
): string[] {
  const failures: string[] = [];
  const lineStarts = lineStartsOf(source);
  const at = JSON.stringify(source);
  for (const { kind, span, node } of spannedNodes(tree)) {
    const start = offsetOf(lineStarts, span.start);
    const end = offsetOf(lineStarts, span.end);
    if (!starts.has(start) || !ends.has(end) || start >= end) {
      failures.push(`${at}: ${kind} spans ${JSON.stringify(source.slice(start, end))}`);
    }
    for (const [key, value] of Object.entries(span)) {
      if (key === "start" || key === "end") continue;
      const members = Array.isArray(value) ? value : [value];
      if (node[key] === undefined) failures.push(`${at}: ${kind}'s span.${key} locates no field`);
      for (const member of members) {
        if (!isSpan(member)) {
          failures.push(`${at}: ${kind}'s span.${key} is not a span`);
          continue;
        }
        const from = offsetOf(lineStarts, member.start);
        const to = offsetOf(lineStarts, member.end);
        const text = JSON.stringify(source.slice(from, to));
        if (!starts.has(from) || !ends.has(to) || from >= to) {
          failures.push(`${at}: ${kind}'s span.${key} spans ${text}`);
        } else if (from < start || to > end) {
          failures.push(`${at}: ${kind}'s span.${key} ${text} lies outside its node`);
        }
      }
    }
  }
  return failures;
}
