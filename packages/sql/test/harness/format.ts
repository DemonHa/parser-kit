import { createInputStream, stripSpans, type Token } from "@parser-kit/core";
import { expect } from "vitest";
import { collectComments } from "../../src/shared/lexer/comments";
import type { AnyDialect, FormatsWith } from "./dialect";

// `format`'s check, for any dialect: the output parses back to the same
// script, formatting it again changes nothing, and every comment is kept word
// for word. Plus the helpers that build a source with a comment before every
// token, and that read the comments a script holds as `format` must keep them.

/** Whether `text` parses as a script. */
export const parsesScript = (d: AnyDialect, text: string): boolean => {
  try {
    d.parseScript(text);
    return true;
  } catch {
    return false;
  }
};

/**
 * The text of every comment in a script, sorted, as `format` keeps it: a block
 * comment's line breaks (CRLF, bare CR) as LFs, a line comment without a trailing `\r`.
 */
export const commentTexts = (d: AnyDialect, text: string): string[] => {
  const lines = [0];
  for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) lines.push(i + 1);
  const { comments } = collectComments(() => d.parseScript(text));
  const seen = new Map<number, string>();
  for (const { start, end } of comments) {
    const from = lines[start.row - 1]! + start.col;
    const raw = text.slice(from, lines[end.row - 1]! + end.col);
    seen.set(from, raw.startsWith("--") ? raw.replace(/\r+$/, "") : raw.replace(/\r\n?/g, "\n"));
  }
  return [...seen.values()].sort();
};

/**
 * `sql` with a comment before every token that starts plainly (`d.plain`),
 * alternating block and line comments. Null when `sql` doesn't lex.
 */
export const withComments = (d: AnyDialect, sql: string): string | null => {
  const tokens: Token<string>[] = [];
  try {
    const stream = d.lexer.tokenize(createInputStream(sql));
    for (let token = stream.next(); token !== null; token = stream.next()) tokens.push(token);
  } catch {
    return null;
  }
  const lines = [0];
  for (let i = sql.indexOf("\n"); i !== -1; i = sql.indexOf("\n", i + 1)) lines.push(i + 1);
  let out = "";
  let last = 0;
  tokens.forEach((token, i) => {
    if (i === 0 || !d.plain.has(token.type)) return;
    const start = lines[token.position.start.row - 1]! + token.position.start.col;
    out += sql.slice(last, start) + (i % 2 === 0 ? ` /* c${i} */ ` : ` -- c${i}\n`);
    last = start;
  });
  return out + sql.slice(last);
};

/** A script's tree, spans aside, as `format` must keep it. */
export const tree = (d: AnyDialect, text: string): unknown[] => {
  const items = stripSpans(d.parseScript(text)) as unknown[];
  const normalise = d.normaliseScriptItem;
  return normalise === undefined ? items : items.map((item) => normalise(item));
};

/** What is wrong with `format` on `text` at `options`, or undefined. */
export const problem = <F>(d: FormatsWith<F>, text: string, options: F): string | undefined => {
  const out = d.format(text, options);
  const label = `${JSON.stringify(options)} ${JSON.stringify(text.slice(0, 300))}\n  -> ${JSON.stringify(out.slice(0, 300))}`;
  try {
    expect(tree(d, out)).toStrictEqual(tree(d, text));
  } catch {
    return `${label}\n  parses to a different script`;
  }
  if (d.format(out, options) !== out) return `${label}\n  is not idempotent`;
  const [before, after] = [commentTexts(d, text), commentTexts(d, out)];
  if (JSON.stringify(before) !== JSON.stringify(after)) {
    return `${label}\n  comments ${JSON.stringify(before)} became ${JSON.stringify(after)}`;
  }
  return undefined;
};

/** `problem` for every text at one layout: the failures. */
export const formatInvariants = <F>(d: FormatsWith<F>, texts: readonly string[], options: F): string[] => {
  const failures: string[] = [];
  for (const text of texts) {
    const found = problem(d, text, options);
    if (found !== undefined) failures.push(found);
  }
  return failures;
};

/**
 * Each source with a comment before every token, where both the source and
 * the commented text parse as scripts.
 */
export const commentedPairs = (d: AnyDialect, sources: readonly string[]): { source: string; text: string }[] =>
  sources.flatMap((source) => {
    const text = withComments(d, source);
    return text !== null && parsesScript(d, text) && parsesScript(d, source) ? [{ source, text }] : [];
  });

/** The pairs whose commented text parses to a different script than its source. */
export const sameTrees = (d: AnyDialect, pairs: readonly { source: string; text: string }[]): string[] => {
  const failures: string[] = [];
  for (const { source, text } of pairs) {
    try {
      expect(tree(d, text)).toStrictEqual(tree(d, source));
    } catch {
      failures.push(`${JSON.stringify(source.slice(0, 300))}\n  with comments: ${JSON.stringify(text.slice(0, 300))}`);
    }
  }
  return failures;
};
