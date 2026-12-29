// MySQL's `format`: text to text. The script is parsed as `parseScript` parses
// it and printed as `stringifyScript` prints it, and its comments are put back
// around the statements and client commands. The AST holds no comments; the
// parse lexers report each one they pass over by span (`collectComments`), and
// this module places them by comparing those spans with the items' spans, as
// PostgreSQL's `format` does (a MySQL copy, without COPY; one shared placement
// is a later step):
//
// - a comment that starts on the row a statement ends on (its delimiter's row)
//   trails it, after its delimiter (or `\g` / `\G`), on the same line;
// - any other comment between units, or before the first, leads the next unit
//   on a line of its own, and one after the last ends the output;
// - a comment inside a statement's span moves to just before it, on a line of
//   its own, in source order; so does a command inside a statement (`\d`), as
//   `parseScript` orders it;
// - a trigger's body prints as written, comments included, so its comments
//   aren't placed again.
//
// Versioned comments (`/*!NNNNN … */`) are trivia the parse lexer reports like
// comments; the AST doesn't record them. A statement wrapped whole in one (the
// marker before its first token, the `*/` after its last and before its
// delimiter, no other marker inside: `/*!40101 SET NAMES utf8mb4 */;`) keeps
// its wrapper. Markers around part of a statement (`CREATE DATABASE /*!32312
// IF NOT EXISTS*/ db`, mysqldump's view and trigger heads) are dropped when
// every one has a 5-digit version at most 80000 (or none): every server the
// dialect targets runs their content, so the plain statement means the same.
// Otherwise (`/*!80023 INVISIBLE */`, a 6-digit version) the statement is left
// as written, from the marker that opens before its first token to the `*/`
// that closes after its last, so no 8.0 server runs text it would skip; so is
// a trigger with a marker inside its body, whose text joins the gap around a
// marker into one space (comments in it included). An empty wrapper
// (`/*!40000 */`) is kept as a comment.
//
// Comments are copied verbatim (each line break in a block comment written as
// an LF, a line comment without a trailing CR). One blank line is kept where
// the source had at least one between two units. Text a `\c` drops is no
// comment: it goes. The rest of a DELIMITER line after its argument is the
// command's text (`args`), and is kept with it.

import { collectComments } from "../../shared/lexer/comments";
import { createMysqlScript, type ScriptItem } from "../script";
import { type Segment, splitScript } from "../split";
import type { Stmt } from "../tables";
import { delimiterOf, endStatement, printCommand } from "./script";

interface Comment {
  start: number;
  end: number;
  row: number;
  endRow: number;
  text: string;
}

interface Wrapper {
  open: Comment;
  close: Comment;
  nested: Comment[];
}

/** A run of output lines and the source rows it came from. */
interface Unit {
  text: string;
  row: number;
  endRow: number;
}

type Entry =
  | {
      kind: "statement";
      stmt: Stmt;
      start: number;
      end: number;
      /** Where its delimiter (or `\g`) ends, or its span when it has none. */
      after: number;
      /** `\g` / `\G`, when a `go` / `ego` ended it. */
      go?: string;
      /** Where its query ends, when it ends at the end of input (a whole wrapper's `*\/` may come after it). */
      limit?: number;
      delimiter: string;
    }
  | { kind: "command"; text: string; start: number; end: number };

/** Whether the client runs a versioned comment's content on every server from 8.0.0 on. */
const runsOnEvery80 = (marker: Comment): boolean => {
  const digits = /^\/\*!(\d*)/.exec(marker.text)![1]!;
  return digits.length === 0 || (digits.length === 5 && Number(digits) <= 80000);
};

/** Formats a script under one mode set (see above). Throws the first `ParseError`. */
export const formatScript = <O>(
  modes: readonly string[],
  stmt: (s: Stmt, options?: O) => string,
  noBackslashEscapes: boolean,
  text: string,
  options?: O,
): string => {
  const { result: items, comments: spans } = collectComments(() => createMysqlScript(modes).parseScript(text));
  const { pieces, blanked } = splitScript(text, noBackslashEscapes);
  const starts = [0];
  for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) starts.push(i + 1);
  const offset = (p: { row: number; col: number }) => starts[p.row - 1]! + p.col;
  const rowOf = (at: number) => {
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
    const line = raw.startsWith("--") || raw.startsWith("#");
    byStart.set(from, {
      start: from,
      end: to,
      row: rowOf(from),
      endRow: rowOf(to),
      text: line ? raw.replace(/\r+$/, "") : raw.replace(/\r\n?/g, "\n"),
    });
  }
  let comments = [...byStart.values()].sort((a, b) => a.start - b.start);

  // Versioned comments: pair each `/*!` with its `*/`; a `/*!` inside one is a nested marker.
  const wrappers: Wrapper[] = [];
  let open: Wrapper | undefined;
  for (const c of comments) {
    if (c.text.startsWith("/*!")) {
      if (open === undefined) open = { open: c, close: c, nested: [] };
      else open.nested.push(c);
    } else if (c.text === "*/" && open !== undefined) {
      open.close = c;
      wrappers.push(open);
      open = undefined;
    }
  }

  // The statements and commands, in the order they take effect, with each statement's delimiter.
  const entries: Entry[] = [];
  let delimiter = ";";
  let next = 0;
  for (const piece of pieces) {
    if (piece.kind === "command") {
      const item = items[next++] as ScriptItem & { kind: "clientCommand" };
      const last = entries.at(-1);
      if ((item.command === "go" || item.command === "ego") && last?.kind === "statement" && last.go === "pending") {
        last.go = item.command === "go" ? "\\g" : "\\G";
        last.after = piece.end;
        continue;
      }
      if (item.command === "delimiter") delimiter = delimiterOf(item) ?? delimiter;
      entries.push({
        kind: "command",
        text: item.command === "go" ? "\\g" : item.command === "ego" ? "\\G" : printCommand(item),
        start: piece.start,
        end: piece.end,
      });
    } else if (piece.kind === "segment") {
      const own: Entry[] = [];
      while (next < items.length && items[next]!.kind !== "clientCommand") {
        const s = items[next] as Stmt;
        if (offset(s.span.start) >= piece.end) break;
        own.push({
          kind: "statement",
          stmt: s,
          start: offset(s.span.start),
          end: offset(s.span.end),
          after: offset(s.span.end),
          delimiter,
        });
        next++;
      }
      const last = own.at(-1) as (Entry & { kind: "statement" }) | undefined;
      const terminator = (piece as Segment).terminator;
      if (last !== undefined && typeof terminator === "object") last.after = terminator.end;
      if (last !== undefined && terminator === "end") last.limit = piece.end;
      if (last !== undefined && (terminator === "go" || terminator === "ego")) last.go = "pending";
      entries.push(...own);
    }
  }

  // What each statement prints: plain, inside its whole wrapper, or as written; and the comments it uses up.
  const used = new Set<Comment>();
  const shape = new Map<Entry, { from: number; to: number; text?: string; wrapper?: Wrapper }>();
  // Statements a statement left as written takes in (one wrapper over several): they print within it.
  const absorbed = new Set<Entry>();
  let coveredTo = -1;
  entries.forEach((entry, i) => {
    if (entry.kind !== "statement") return;
    if (entry.start < coveredTo) {
      absorbed.add(entry);
      return;
    }
    const touching = wrappers.filter((w) => w.open.start < entry.end && w.close.end > entry.start);
    // A trigger's body prints as written, comments included; its text joins a gap that crosses a marker
    // into one space, so a body with a marker inside it leaves its statement as written.
    const body = (entry.stmt as { kind: string; body?: { kind: string; span: { start: never; end: never } } }).body;
    const bodyRange =
      entry.stmt.kind === "createTrigger" && body?.kind === "rawBody"
        ? [offset(body.span.start), offset(body.span.end)]
        : undefined;
    const markerInBody =
      bodyRange !== undefined &&
      touching.some((w) =>
        [w.open, w.close, ...w.nested].some((m) => m.start >= bodyRange[0]! && m.start < bodyRange[1]!),
      );
    const before =
      i === 0
        ? 0
        : entries[i - 1]!.kind === "statement"
          ? (entries[i - 1] as { after: number }).after
          : entries[i - 1]!.end;
    const whole = touching[0];
    if (
      touching.length === 1 &&
      whole !== undefined &&
      whole.nested.length === 0 &&
      whole.open.start >= before &&
      whole.open.end <= entry.start &&
      whole.close.start >= entry.end &&
      whole.close.end <= (entry.limit ?? entry.after)
    ) {
      used.add(whole.open).add(whole.close);
      entry.after = Math.max(entry.after, whole.close.end);
      shape.set(entry, { from: whole.open.start, to: whole.close.end, wrapper: whole });
    } else if (touching.length > 0) {
      const markers = touching.flatMap((w) => [w.open, w.close, ...w.nested]);
      if (!markerInBody && touching.every((w) => [w.open, ...w.nested].every(runsOnEvery80))) {
        for (const m of markers) used.add(m);
        shape.set(entry, { from: entry.start, to: entry.end });
      } else {
        const from = Math.min(entry.start, ...touching.map((w) => w.open.start));
        let to = Math.max(entry.end, ...touching.map((w) => w.close.end));
        // The range may cover later statements of the query: it takes them in, and ends as the last does.
        for (const later of entries.slice(i + 1)) {
          if (later.kind !== "statement" || later.start >= to) break;
          const theirs = wrappers.filter((w) => w.open.start < later.end && w.close.end > later.start);
          to = Math.max(to, later.end, ...theirs.map((w) => w.close.end));
          entry.after = later.after;
          entry.go = later.go;
        }
        coveredTo = to;
        for (const c of comments) if (c.start >= from && c.start < to) used.add(c);
        // Without what the client cuts out (a command, printed before it; a CR before an LF), as it sends it.
        let kept = "";
        for (let i = from; i < to; i++) if (blanked[i] === text[i] || text[i] === "\n") kept += text[i];
        shape.set(entry, { from, to, text: kept });
      }
    } else {
      shape.set(entry, { from: entry.start, to: entry.end });
    }
    if (bodyRange !== undefined) {
      for (const c of comments) if (c.start >= bodyRange[0]! && c.start < bodyRange[1]!) used.add(c);
    }
  });
  // An empty wrapper is kept as one comment; any other marker left is kept as it is.
  for (const w of wrappers) {
    if (used.has(w.open)) continue;
    const inside = comments.filter((c) => c.start > w.open.start && c.start < w.close.start);
    if (entries.some((e) => e.start >= w.open.end && e.start < w.close.start)) continue;
    for (const c of [w.close, ...inside]) used.add(c);
    w.open.text = text.slice(w.open.start, w.close.end).replace(/\r\n?/g, "\n");
    w.open.end = w.close.end;
    w.open.endRow = w.close.endRow;
  }
  comments = comments.filter((c) => !used.has(c));

  const units: Unit[] = [];
  const renders: (() => void)[] = [];
  let taken = 0;
  let previous: { endRow: number; trailing: Comment[] } | undefined;
  const take = (upTo: number) => {
    const out: Comment[] = [];
    while (taken < comments.length && comments[taken]!.start < upTo) out.push(comments[taken++]!);
    return out;
  };
  const between = (upTo: number) => {
    for (const c of take(upTo)) {
      if (previous !== undefined && c.row === previous.endRow) previous.trailing.push(c);
      else units.push({ text: c.text, row: c.row, endRow: c.endRow });
    }
  };
  for (const entry of entries) {
    if (absorbed.has(entry)) continue;
    if (entry.kind === "command") {
      between(entry.start);
      units.push({ text: entry.text, row: rowOf(entry.start), endRow: rowOf(entry.end) });
      previous = undefined;
      continue;
    }
    const { from, to, text: asWritten, wrapper } = shape.get(entry)!;
    between(from);
    const inner = take(to);
    const trailing: Comment[] = [];
    const unit: Unit = { text: "", row: rowOf(from), endRow: rowOf(entry.after) };
    units.push(unit);
    previous = { endRow: unit.endRow, trailing };
    // Rendered once every comment is placed: trailing ones are known only after the next unit starts.
    const render = () => {
      let body = asWritten ?? stmt(entry.stmt, options);
      if (wrapper !== undefined) body = `${wrapper.open.text} ${body} */`;
      const lines =
        entry.go !== undefined ? [`${body}${entry.go}`] : endStatement(body, entry.delimiter, noBackslashEscapes);
      const at = lines.length === 3 ? 1 : 0;
      lines[at] += trailing.map((c) => ` ${c.text}`).join("");
      for (const c of trailing) unit.endRow = Math.max(unit.endRow, c.endRow);
      unit.text = [...inner.map((c) => c.text), ...lines].join("\n");
    };
    renders.push(render);
  }
  between(text.length + 1);
  for (const render of renders) render();

  let out = "";
  units.forEach((unit, i) => {
    if (i > 0) out += unit.row - units[i - 1]!.endRow >= 2 ? "\n\n" : "\n";
    out += unit.text;
  });
  return out === "" ? out : `${out}\n`;
};
