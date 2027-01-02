// `postgres.format`: text to text. The script is parsed as `parseScript` parses
// it and printed as `stringifyScript` prints it, and its comments are put back
// around the statements. The AST holds no comments; the parse lexers report
// each one they pass over by span (`collectComments`), and this module places
// them by comparing those spans with the items' spans:
//
// - a comment between two items that starts on the row the previous item ends
//   on trails that item, after its `;`, on the same line, unless a `--`
//   comment trails it already (a COPY with rows goes by psql's LF lines);
// - any other comment between two items, or before the first, leads the next
//   item (or ends the output), on a line of its own;
// - a comment inside an item's span, which the canonical layout has no safe
//   place for, is moved to just before the item, on a line of its own, in
//   source order. So is any comment on a `COPY … FROM STDIN`'s line, or on a
//   later line before its `;`, but the one `--` comment psql allows after its
//   `;`: the one after the `;` in the source, which psql reads to the LF (past
//   a bare CR), or else the last trailing one when no comment on a later line
//   moved ahead.
//
// A line break is an LF, a CRLF or a bare CR. Comments are copied verbatim
// (each line break in a block comment written as an LF), so no comment is
// lost or changed. Every comment ends up outside any statement and is
// followed by a line break, so it can't run into the SQL around it. One blank
// line is kept where the source had at least one between two of these units.
import type { Position, Span } from "@parser-kit/core";
import type { ScriptItem, Stmt } from "../ast";
import { postgresScriptGrammar } from "../grammar";
import { collectComments } from "../lexer";
import { type StringifyScriptOptions, stringify, stringifyScript } from "./index";

/**
 * `format`'s options: `stringifyScript`'s. Every statement ends in `;`, as in
 * a script.
 */
export type FormatOptions = StringifyScriptOptions;

interface Comment {
  start: number;
  end: number;
  row: number;
  endRow: number;
  text: string;
}

/** A run of output lines and the source rows it came from. */
interface Unit {
  text: string;
  row: number;
  endRow: number;
}

/**
 * Formats a PostgreSQL script: parses it as `parseScript` does and prints it
 * as `stringifyScript` does, keeping its comments (see above for where they
 * go). Throws the first `ParseError`. The output ends in a line break unless
 * it is empty.
 */
export const format = (text: string, options?: FormatOptions): string => {
  const { result: items, comments: spans, semicolons } = collectComments(() => postgresScriptGrammar.parse(text));
  // Spans count lines by LF, as psql reads them (lineStarts). Placement counts
  // rows, whose breaks are an LF, a CRLF or a bare CR (rowStarts).
  const lineStarts = [0];
  const rowStarts = [0];
  for (const { index, 0: newline } of text.matchAll(/\r\n?|\n/g)) {
    rowStarts.push(index + newline.length);
    if (newline !== "\r") lineStarts.push(index + newline.length);
  }
  const offset = (position: Position) => lineStarts[position.row - 1]! + position.col;

  // The 1-based row of an offset: the number of row (or, given lineStarts,
  // line) starts at or before it.
  const rowOf = (at: number, starts = rowStarts) => {
    let [low, high] = [1, starts.length];
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (starts[mid - 1]! <= at) low = mid;
      else high = mid - 1;
    }
    return low;
  };
  // A comment can be reported twice if a lexer re-reads it; keep each once.
  const byStart = new Map<number, Comment>();
  for (const { start, end } of spans) {
    const from = offset(start);
    const to = offset(end);
    const raw = text.slice(from, to);
    byStart.set(from, {
      start: from,
      end: to,
      row: rowOf(from),
      endRow: rowOf(to),
      text: raw.startsWith("--") ? raw.replace(/\r+$/, "") : raw.replace(/\r\n?/g, "\n"),
    });
  }
  const comments = [...byStart.values()].sort((a, b) => a.start - b.start);
  const commentAt = new Map(comments.map((c) => [c.start, c]));
  // Where an item really starts: scan from the end of the item before, past
  // whitespace, `;` and comments. A statement's span begins at its first token
  // (`CREATE`, `WITH`, `(`), so this only ever moves the start to that token.
  const startFrom = (from: number) => {
    let at = from;
    for (;;) {
      const c = commentAt.get(at);
      if (c !== undefined) at = c.end;
      else if (/[\s;]/.test(text[at] ?? "")) at++;
      else return at;
    }
  };

  const units: Unit[] = [];
  let next = 0;
  // The item before, whose trailing comments are being collected.
  let previous:
    | {
        item: ScriptItem;
        endRow: number;
        trailing: Comment[];
        copyAt?: number;
        copyLine?: number;
        copyAfter: Comment[];
        moved: Comment[];
      }
    | undefined;

  const take = (before: number) => {
    const taken: Comment[] = [];
    while (next < comments.length && comments[next]!.start < before) taken.push(comments[next++]!);
    return taken;
  };
  const between = (before: number) => {
    for (const c of take(before)) {
      // The comment after a `COPY … FROM STDIN;` (before its rows) is read to
      // the LF, past any bare CR, so only that place can hold it.
      if (
        previous?.copyAt !== undefined &&
        c.start >= previous.copyAt &&
        rowOf(c.start, lineStarts) === previous.copyLine
      ) {
        previous.copyAfter.push(c);
        continue;
      }
      // A `--` comment ends its row, so nothing follows one on it. A COPY's
      // trailing comments, all moved before it but one, go by psql's lines, so
      // none lands past its rows.
      if (
        previous !== undefined &&
        previous.item.kind !== "psqlMeta" &&
        (previous.copyAt !== undefined ? rowOf(c.start, lineStarts) : c.row) === previous.endRow
      ) {
        previous.trailing.push(c);
      } else if (previous?.copyAt !== undefined && c.start < previous.copyAt) {
        // On a later line before a COPY's `;`: psql takes every line after
        // the `;` as rows, so before the statement is the only place left.
        previous.moved.push(c);
      } else {
        units.push({ text: c.text, row: c.row, endRow: c.endRow });
      }
    }
  };

  const pending: {
    item: ScriptItem;
    inner: Comment[];
    trailing: Comment[];
    copyAfter: Comment[];
    moved: Comment[];
    unit: Unit;
    endRow: number;
  }[] = [];
  // Where a COPY's rows end in the source: the end of the first line after its
  // `;` (or after its `\copy` line) that is exactly `\.`.
  const rowsEnd = (from: number) => {
    for (let row = rowOf(from, lineStarts) + 1; row <= lineStarts.length; row++) {
      const lineEnd = row < lineStarts.length ? lineStarts[row]! - 1 : text.length;
      const line = text.slice(lineStarts[row - 1], lineEnd);
      if (line === "\\." || line === "\\.\r") return lineEnd;
    }
    return text.length;
  };
  const ends = semicolons.map((semicolon) => offset(semicolon.end)).sort((a, b) => a - b);
  let boundary = 0;
  let nextEnd = 0;
  items.forEach((item, i) => {
    const span = item.span as Span;
    const start = Math.min(startFrom(boundary), offset(span.start));
    between(start);
    const end = offset(span.end);
    const entry = {
      item,
      inner: take(end),
      trailing: [] as Comment[],
      copyAfter: [] as Comment[],
      moved: [] as Comment[],
      unit: { text: "", row: rowOf(start), endRow: 0 },
      endRow: rowOf(end),
    };
    // Trailing comments go by the row the statement ends on.
    previous = { item, endRow: entry.endRow, trailing: entry.trailing, copyAfter: entry.copyAfter, moved: entry.moved };
    pending.push(entry);
    units.push(entry.unit);
    // The item ends at its `;`, if one comes before the next item.
    const following = items[i + 1]?.span;
    const limit = following === undefined ? text.length : offset(following.start);
    while (nextEnd < ends.length && ends[nextEnd]! <= end) nextEnd++;
    const semicolon = ends[nextEnd] !== undefined && ends[nextEnd]! <= limit ? ends[nextEnd] : undefined;
    boundary = semicolon ?? end;
    if ((item.kind === "copy" || item.kind === "psqlMeta") && item.data !== undefined) {
      if (item.kind === "copy" && semicolon !== undefined) {
        previous.copyAt = semicolon;
        previous.copyLine = rowOf(semicolon, lineStarts);
        previous.endRow = rowOf(end, lineStarts);
      }
      boundary = rowsEnd(boundary);
      entry.endRow = rowOf(boundary);
    }
  });
  between(text.length + 1);

  for (const { item, inner, trailing, copyAfter, moved, unit, endRow } of pending) {
    unit.endRow = endRow;
    if (item.kind === "psqlMeta") {
      unit.text = stringifyScript([item], options);
      continue;
    }
    const statement = stringify(item as Stmt, { ...options, semicolons: "always" });
    const whole = stringifyScript([item], options);
    if (!whole.startsWith(statement)) throw new Error("format: a statement printed differently in a script");
    const copyIn = item.kind === "copy" && whole.length > statement.length;
    // psql allows only a `--` comment after a `COPY … FROM STDIN;`: the one
    // there in the source if any, else the last trailing one if it is a `--`
    // comment and no own-line comment before the `;` moved ahead (it would
    // then print before that one, out of order). The rest move before the
    // statement, in source order.
    const last = moved.length > 0 ? [] : trailing.slice(-1);
    const after = !copyIn ? trailing : copyAfter.length > 0 ? copyAfter : last.filter((c) => c.text.startsWith("--"));
    inner.push(...trailing.filter((c) => !after.includes(c)), ...moved);
    inner.sort((a, b) => a.start - b.start);
    for (const c of trailing) unit.endRow = Math.max(unit.endRow, c.endRow);
    const body = statement + after.map((c) => ` ${c.text}`).join("") + whole.slice(statement.length);
    unit.text = [...inner.map((c) => c.text), body].join("\n");
  }

  let out = "";
  units.forEach((unit, i) => {
    if (i > 0) out += unit.row - units[i - 1]!.endRow >= 2 ? "\n\n" : "\n";
    out += unit.text;
  });
  return out === "" ? out : `${out}\n`;
};
