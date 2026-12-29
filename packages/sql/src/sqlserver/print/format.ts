// SQL Server's `format`: text to text. The script is parsed as the grammar's `script`
// root parses it and printed as the printer's `script` prints it, and its comments
// are put back by span, as PostgreSQL's `format` does, with the batch as the
// unit: no comment crosses a GO line, so each batch sends the comments it sent.
//
// - a comment that starts on the row a statement ends on trails it, after its
//   `;`, on the same line;
// - any other comment between statements, or before the first, leads the next
//   one on a line of its own; one after a batch's last statement and before its
//   GO line goes on a line of its own before the GO line;
// - a comment inside a statement's span moves to just before the statement, on
//   a line of its own, in source order;
// - a `--` comment on a GO line stays on it (`GO -- c`);
// - comments after the last GO line (no batch) end the output;
// - a procedure's or trigger's body (T9) is a list of statements like a
//   batch's: the header (CREATE through AS) is one unit, its inner comments
//   before CREATE, and each body statement another, placed by the rules above
//   (so a comment on AS's row trails it, and one between AS and the first
//   body statement leads that statement). A function's comments, like any other
//   statement's, move before CREATE.
//
// Comments are copied verbatim (each line break in a block comment written as
// an LF, a line comment without a trailing CR). One blank line is kept where
// the source had at least one between two units. The output ends in a line
// break unless it is empty.

import type { Span } from "@parser-kit/core";
import { collectComments } from "../../shared/lexer/comments";
import { createSqlserverGrammar, type Stmt } from "../grammar";
import type { ModuleStmt } from "../modules";
import { LineTable } from "../script";
import { createSqlserverPrinter, type SqlserverPrintOptions } from "./index";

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
 * Formats a SQL Server script: parses it as the grammar's `script` root does (under `modes`,
 * the starting QUOTED_IDENTIFIER setting) and prints it as the printer's
 * `script` does, keeping its comments (see above for where they go). Throws
 * the first `ParseError`.
 */
export const format = (text: string, options?: SqlserverPrintOptions, modes: readonly string[] = []): string => {
  const grammar = createSqlserverGrammar(modes);
  const printer = createSqlserverPrinter();
  const { result: batches, comments: spans } = collectComments(() => grammar.script.parse(text));
  const lines = new LineTable(text);
  const offset = (span: Span) => [lines.offset(span.start), lines.offset(span.end)] as const;

  // A comment can be reported twice if a lexer re-reads it; keep each once.
  const byStart = new Map<number, Comment>();
  for (const span of spans) {
    const [from, to] = offset(span);
    const raw = text.slice(from, to);
    byStart.set(from, {
      start: from,
      end: to,
      row: span.start.row,
      endRow: span.end.row,
      text: raw.startsWith("--") ? raw.replace(/\r+$/, "") : raw.replace(/\r\n?/g, "\n"),
    });
  }
  const comments = [...byStart.values()].sort((a, b) => a.start - b.start);
  /** Where a header ends: the last character before `body` that is neither a blank nor in a comment. */
  const headerEnd = (body: number): number => {
    let at = body;
    for (;;) {
      while (at > 0 && /\s/.test(text[at - 1]!)) at--;
      const inside = comments.find((c) => c.start < at && c.end >= at);
      if (inside === undefined) return at;
      at = inside.start;
    }
  };
  let next = 0;
  const take = (before: number): Comment[] => {
    const taken: Comment[] = [];
    while (next < comments.length && comments[next]!.start < before) taken.push(comments[next++]!);
    return taken;
  };
  const own = (c: Comment): Unit => ({ text: c.text, row: c.row, endRow: c.endRow });

  const units: Unit[] = [];
  for (const batch of batches) {
    let previous: { unit: Unit; trailing: Comment[]; endRow: number } | undefined;
    const placeBetween = (before: number) => {
      for (const c of take(before)) {
        if (previous !== undefined && c.row === previous.endRow) previous.trailing.push(c);
        else units.push(own(c));
      }
    };
    const finish = () => {
      if (previous === undefined) return;
      const { unit, trailing } = previous;
      unit.text += trailing.map((c) => ` ${c.text}`).join("");
      for (const c of trailing) unit.endRow = Math.max(unit.endRow, c.endRow);
    };
    /** One unit for `stmt` (printed as `print` says, its text from `start` to `end`), its inner comments first. */
    const place = (stmt: Stmt, printed: string, end: number, endRow: number) => {
      const [start] = offset(stmt.span);
      placeBetween(start);
      finish();
      const inner = take(end);
      const unit: Unit = {
        text: [...inner.map((c) => c.text), printed].join("\n"),
        row: Math.min(stmt.span.start.row, ...inner.map((c) => c.row)),
        endRow,
      };
      units.push(unit);
      previous = { unit, trailing: [], endRow };
    };
    const always = { ...options, semicolons: "always" as const };
    for (const stmt of batch.statements) {
      const body = "body" in stmt && Array.isArray(stmt.body) ? (stmt.body as Stmt[]) : [];
      if (body.length === 0) {
        place(stmt, printer.statements([stmt], always), offset(stmt.span)[1], stmt.span.end.row);
        continue;
      }
      // A procedure or trigger with statements: its header, then each body statement, as a batch's.
      const end = headerEnd(offset(body[0]!.span)[0]);
      const header = printer.statements([{ ...(stmt as ModuleStmt), body: [] } as Stmt], always);
      place(stmt, header, end, lines.position(end).row);
      for (const inner of body) {
        place(inner, printer.statements([inner], always), offset(inner.span)[1], inner.span.end.row);
      }
    }
    if (batch.go === null) {
      placeBetween(lines.offset(batch.span.end) + 1);
      finish();
      continue;
    }
    const [goStart, goEnd] = offset(batch.go.span);
    placeBetween(goStart);
    finish();
    // The GO line's own `--` comment, if any, stays on it.
    const onLine = take(goEnd + text.slice(goEnd).search(/\n|$/) + 1).filter((c) => c.row === batch.go!.span.start.row);
    const go = batch.go.count !== undefined ? `GO ${batch.go.count}` : "GO";
    units.push({
      text: [go, ...onLine.map((c) => c.text)].join(" "),
      row: batch.go.span.start.row,
      endRow: batch.go.span.start.row,
    });
  }
  for (const c of take(text.length + 1)) units.push(own(c));

  let out = "";
  units.forEach((unit, i) => {
    if (i > 0) out += unit.row - units[i - 1]!.endRow >= 2 ? "\n\n" : "\n";
    out += unit.text;
  });
  return out === "" ? out : `${out}\n`;
};
