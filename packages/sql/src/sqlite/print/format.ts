// SQLite's `format`: text to text. The script is parsed as the `script` root
// parses it (statements, the sqlite3 CLI's dot-commands and `#` lines) and
// printed as the printer's `script` prints it, and its comments are put back
// around the items. The AST holds no comments; the script parse lexer reports
// each one it passes over by span (`collectComments`), `#` lines included, and
// this module places them by comparing those spans with the items' spans.
//
// The placement is PostgreSQL's (src/postgres/print/format.ts, its source),
// less its COPY and psql rules, which SQLite has no counterpart for. One
// placement shared by every dialect is a follow-up (the parent plan's S5):
//
// - a comment between two items that starts on the row the previous statement
//   ends on trails it, after its `;`, on the same line (a dot-command takes
//   its whole line, so nothing trails one);
// - any other comment between two items, or before the first, leads the next
//   item (or ends the output), on a line of its own;
// - a comment inside a statement's span, which the canonical layout has no
//   safe place for, moves to just before the statement, on a line of its own,
//   in source order, except inside a virtual table's module arguments, which
//   the tree keeps as written, comments included: those stay where they are.
//
// A line break is an LF, a CRLF or a bare CR. Comments are copied verbatim
// (each line break in a block comment written as an LF; a `--` comment's or a
// `#` line's trailing CRs dropped), so no comment is lost or changed. Every
// comment ends up outside any statement and is followed by a line break, so it
// can't run into the SQL around it, except an unterminated block comment,
// which runs to the end, so the output then ends without a line break (as it
// does after a last dot-command ending in a bare `\r`; one that isn't last
// gets one more `\r`, the one the CLI drops before a line break); a `#` line, which starts its row, always
// stands on a line of its own at column 0, where the CLI drops it again. One
// blank line is kept where the source had at least one between two units.
import { createInputStream, type Position, type Span } from "@parser-kit/core";
import { collectComments } from "../../shared/lexer/comments";
import { createSqliteGrammar, type ScriptItem, type Statement } from "../grammar";
import { createSqliteLexer } from "../lexer";
import { createSqlitePrinter, dotCommandText, type SqliteScriptPrintOptions } from "./index";

/** `format`'s options: the printer's `script` options (every statement ends in `;`). */
export type SqliteFormatOptions = SqliteScriptPrintOptions;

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

/** The statement under any EXPLAIN. */
const underExplain = (s: Statement): Statement => (s.kind === "explain" ? s.stmt : s);

/**
 * The ranges, in `text`, of a CREATE VIRTUAL TABLE's module arguments between
 * `from` and `to`: each from its first token's start to its last token's end,
 * as the tree keeps it (comments inside kept, those around it not).
 */
const moduleArgRanges = (text: string, from: number, to: number): [number, number][] => {
  const source = text.slice(from, to);
  const lines = [0];
  for (let i = source.indexOf("\n"); i !== -1; i = source.indexOf("\n", i + 1)) lines.push(i + 1);
  const at = (p: Position) => from + lines[p.row - 1]! + p.col;
  const stream = createSqliteLexer().lexer.tokenize(createInputStream(source));
  const ranges: [number, number][] = [];
  let seen = 0;
  let depth = 0;
  let arg: [number, number] | undefined;
  for (let token = stream.next(); token !== null; token = stream.next()) {
    if (token.type === "comment") continue;
    const punc = token.type === "punc" ? token.value : "";
    if (seen < 3) {
      // USING, the module's name, then its `(`.
      if (seen === 0 && token.type === "ident" && token.value.toLowerCase() === "using") seen = 1;
      else if (seen === 1) seen = 2;
      else if (seen === 2) {
        if (punc !== "(") return [];
        seen = 3;
      }
      continue;
    }
    if (depth === 0 && (punc === "," || punc === ")")) {
      if (arg !== undefined) ranges.push(arg);
      arg = undefined;
      if (punc === ")") return ranges;
      continue;
    }
    if (punc === "(") depth++;
    else if (punc === ")") depth--;
    const start = at(token.position.start);
    const end = at(token.position.end);
    arg = arg === undefined ? [start, end] : [arg[0], end];
  }
  return ranges;
};

/**
 * Formats a SQLite script: parses it as the `script` root does and prints it
 * as the printer's `script` does, keeping its comments (see above for where
 * they go). Throws the first `ParseError`. The output ends in a line break
 * unless it is empty.
 */
export const format = (text: string, options?: SqliteFormatOptions): string => {
  const grammar = createSqliteGrammar();
  const printer = createSqlitePrinter();
  const { result: items, comments: spans, semicolons } = collectComments(() => grammar.script.parse(text));
  // Spans count lines by LF, as the lexer does (lineStarts). Placement counts
  // rows, whose breaks are an LF, a CRLF or a bare CR (rowStarts).
  const lineStarts = [0];
  const rowStarts = [0];
  for (const { index, 0: newline } of text.matchAll(/\r\n?|\n/g)) {
    rowStarts.push(index + newline.length);
    if (newline !== "\r") lineStarts.push(index + newline.length);
  }
  const offset = (position: Position) => lineStarts[position.row - 1]! + position.col;

  // The 1-based row of an offset: the number of row starts at or before it.
  const rowOf = (at: number) => {
    let [low, high] = [1, rowStarts.length];
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (rowStarts[mid - 1]! <= at) low = mid;
      else high = mid - 1;
    }
    return low;
  };
  // A comment can be reported twice if the lexer re-reads it; keep each once.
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
      text: raw.startsWith("--") || raw.startsWith("#") ? raw.replace(/\r+$/, "") : raw.replace(/\r\n?/g, "\n"),
    });
  }
  const comments = [...byStart.values()].sort((a, b) => a.start - b.start);
  const commentAt = new Map(comments.map((c) => [c.start, c]));
  // Where an item really starts: scan from the end of the item before, past
  // whitespace, `;` and comments, in case its span begins after its first word.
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
  let previous: { item: ScriptItem; endRow: number; trailing: Comment[] } | undefined;

  const take = (before: number) => {
    const taken: Comment[] = [];
    while (next < comments.length && comments[next]!.start < before) taken.push(comments[next++]!);
    return taken;
  };
  const between = (before: number) => {
    for (const c of take(before)) {
      // A `--` comment ends its row, so nothing follows one on it.
      if (previous !== undefined && previous.item.kind !== "dotCommand" && c.row === previous.endRow) {
        previous.trailing.push(c);
      } else {
        units.push({ text: c.text, row: c.row, endRow: c.endRow });
      }
    }
  };

  const pending: { item: ScriptItem; inner: Comment[]; trailing: Comment[]; unit: Unit; endRow: number }[] = [];
  const ends = semicolons.map((semicolon) => offset(semicolon.end)).sort((a, b) => a - b);
  let boundary = 0;
  let nextEnd = 0;
  items.forEach((item, i) => {
    const span = item.span as Span;
    const start = Math.min(startFrom(boundary), offset(span.start));
    between(start);
    const end = offset(span.end);
    // Comments inside a virtual table's module argument stay in the printed argument.
    const verbatim =
      item.kind !== "dotCommand" && underExplain(item).kind === "createVirtualTable"
        ? moduleArgRanges(text, start, end)
        : [];
    const inner = take(end).filter((c) => !verbatim.some(([from, to]) => c.start > from && c.end < to));
    const entry = {
      item,
      inner,
      trailing: [] as Comment[],
      unit: { text: "", row: rowOf(start), endRow: 0 },
      endRow: rowOf(end),
    };
    // Trailing comments go by the row the statement ends on.
    previous = { item, endRow: entry.endRow, trailing: entry.trailing };
    pending.push(entry);
    units.push(entry.unit);
    // The item ends at its `;`, if one comes before the next item.
    const following = items[i + 1]?.span;
    const limit = following === undefined ? text.length : offset(following.start);
    while (nextEnd < ends.length && ends[nextEnd]! <= end) nextEnd++;
    const semicolon = ends[nextEnd] !== undefined && ends[nextEnd]! <= limit ? ends[nextEnd] : undefined;
    boundary = semicolon ?? end;
  });
  between(text.length + 1);

  const lastItem = items.at(-1);
  const finalUnit = units.at(-1);
  for (const { item, inner, trailing, unit, endRow } of pending) {
    unit.endRow = endRow;
    for (const c of trailing) unit.endRow = Math.max(unit.endRow, c.endRow);
    // A dot-command ending in `\r` gets the one the CLI drops before a line break, unless it ends the output.
    const printed =
      item.kind === "dotCommand" ? dotCommandText(item, unit === finalUnit) : printer.script([item], options);
    const body = printed + trailing.map((c) => ` ${c.text}`).join("");
    unit.text = [...inner.map((c) => c.text), body].join("\n");
  }

  let out = "";
  units.forEach((unit, i) => {
    if (i > 0) out += unit.row - units[i - 1]!.endRow >= 2 ? "\n\n" : "\n";
    out += unit.text;
  });
  // An unterminated block comment runs to the end: a line break after it would join it. A last dot-command
  // ending in a bare `\r` keeps it only with no line break after it (the CLI drops a `\r` before a `\n`).
  const last = comments.at(-1);
  if (last?.text.startsWith("/*") && !/\*\/$/.test(last.text.slice(2)) && last.end === text.length) {
    return out;
  }
  if (lastItem?.kind === "dotCommand" && lastItem.text.endsWith("\r") && units.at(-1)?.text === lastItem.text) {
    return out;
  }
  return out === "" ? out : `${out}\n`;
};
