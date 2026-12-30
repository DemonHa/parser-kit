import { createInputStream, type Lexer, ParseError, type Position, type Span, type Token } from "@parser-kit/core";
import type { Diagnosis } from "../dialect";
import { createMysqlGrammar } from "./grammar";
import { atScriptPosition, createMysqlLexer, type MysqlLexFlags, type MysqlTokenType } from "./lexer";
import { lexFlags, modeKey } from "./modes";
import { splitScript } from "./split";
import type { Stmt } from "./tables";

// MySQL scripts as the mysql client runs them (`mysql < script.sql`): the
// client splits the text into queries (`split.ts`), runs its own commands
// (DELIMITER, `\G`, `use db` without a delimiter, …) and sends each query to
// the server, which may read several statements from one. So a script reads as
// statements and client commands, each query parsed by the statement grammar
// (`statements`, the server's reading) at its place in the script. One mode set
// reads the whole script: a `SET sql_mode` inside it (mysqldump writes them)
// doesn't change how the rest is read.

/**
 * A mysql client command in a script: `DELIMITER ;;`, `\G`, `use db` with no
 * delimiter, `source f.sql`, … The client runs it itself; the server never
 * sees it.
 */
export type ClientCommand = {
  kind: "clientCommand";
  /** Its long name, lower case: "delimiter", "go", "ego", "use", "source", "quit", … */
  command: string;
  /** The rest of its text as written, trimmed ("" for `\g`, `\G` and the commands that take none). */
  args: string;
  span: Span;
};

/** What `parseScript` returns: statements and client commands, in the order they take effect. */
export type ScriptItem = Stmt | ClientCommand;

export interface MysqlScriptReader {
  /**
   * Parse a script as the mysql client runs it: split as the client splits it
   * (DELIMITER, `\g`, `\G` and its other commands), each query parsed as the
   * server reads it. A statement ended by `\g` or `\G` is followed by a `go` or
   * `ego` item; a command inside a statement comes before it. Throws the first
   * `ParseError`.
   */
  parseScript(text: string): ScriptItem[];
  /** `parseScript`, recovering: each query stops at its first error, as the server stops there, and the next goes on. */
  diagnoseScript(text: string): Diagnosis<ScriptItem[]>;
}

const built = new Map<string, MysqlScriptReader>();

/** The script reader for one set of sql_mode names, built on first use and kept. */
export const createMysqlScript = (modes: Iterable<string> = []): MysqlScriptReader => {
  const names = [...modes];
  const key = modeKey(names);
  let reader = built.get(key);
  if (reader === undefined) {
    const grammar = createMysqlGrammar(names);
    const { noBackslashEscapes } = lexFlags(names);
    const read = (text: string, recover: boolean): Diagnosis<ScriptItem[]> => {
      const { pieces, blanked } = splitScript(text, noBackslashEscapes);
      const at = positions(text);
      const span = (start: number, end: number): Span => ({ start: at(start), end: at(end) });
      const items: ScriptItem[] = [];
      const errors: ParseError[] = [];
      for (const piece of pieces) {
        if (piece.kind === "command") {
          items.push({
            kind: "clientCommand",
            command: piece.command,
            args: piece.args,
            span: span(piece.start, piece.end),
          });
        } else if (piece.kind === "error") {
          const error = new ParseError(piece.message, at(piece.start), at(piece.end));
          if (!recover) throw error;
          errors.push(error);
        } else {
          const start = at(piece.start);
          const query = blanked.slice(piece.start, piece.end);
          atScriptPosition({ ...start, text: blanked }, () => {
            if (!recover) {
              items.push(...grammar.statements.parse(query));
              return;
            }
            const { ast, errors: found } = grammar.statements.diagnose(query);
            const first = found[0];
            if (first === undefined) items.push(...ast);
            else {
              items.push(...ast.filter((stmt) => before(stmt.span.end, first.start)));
              errors.push(first);
            }
          });
        }
      }
      errors.sort((a, b) => a.start.row - b.start.row || a.start.col - b.start.col);
      return { ast: items, errors };
    };
    reader = Object.freeze({
      parseScript: (text: string) => read(text, false).ast,
      diagnoseScript: (text: string) => read(text, true),
    });
    built.set(key, reader);
  }
  return reader;
};

const before = (a: Position, b: Position) => a.row < b.row || (a.row === b.row && a.col <= b.col);

/** Offsets in `text` to positions (1-based rows, LF-separated; 0-based columns), as core counts them. */
export const positions = (text: string): ((offset: number) => Position) => {
  const starts = [0];
  for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) starts.push(i + 1);
  return (offset) => {
    let [low, high] = [0, starts.length - 1];
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (starts[mid]! <= offset) low = mid;
      else high = mid - 1;
    }
    return { row: low + 1, col: offset - starts[low]! };
  };
};

/**
 * The script lexer for one pair of lexing flags: over a script, the tool lexer's tokens of each query (comments
 * included), a `clientcmd` token for each client command (its whole text) and a `delimiter` token for each
 * statement's delimiter, in source order. It reads the whole input first (the split needs it): it doesn't stream.
 * The text a `\c` drops yields no token.
 */
export const createMysqlScriptLexer = (flags: MysqlLexFlags): Lexer<MysqlTokenType> => {
  const { lexer } = createMysqlLexer(flags);
  return {
    labels: lexer.labels,
    tokenize: (input) => {
      let text = "";
      while (!input.eof()) text += input.next();
      const { pieces, blanked } = splitScript(text, flags.noBackslashEscapes);
      const at = positions(text);
      const starts = [0];
      for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) starts.push(i + 1);
      const offset = (position: Position) => starts[position.row - 1]! + position.col;
      const tokens: { offset: number; token: Token<MysqlTokenType> }[] = [];
      let failure: { offset: number; error: ParseError } | undefined;
      const add = (type: MysqlTokenType, start: number, end: number) =>
        tokens.push({
          offset: start,
          token: { type, value: text.slice(start, end), position: { start: at(start), end: at(end) } },
        });
      for (const piece of pieces) {
        if (piece.kind === "command") add("clientcmd", piece.start, piece.end);
        if (piece.kind !== "segment") continue;
        if (typeof piece.terminator === "object") add("delimiter", piece.terminator.start, piece.terminator.end);
        const position = at(piece.start);
        atScriptPosition({ ...position, text: blanked }, () => {
          const stream = lexer.tokenize(createInputStream(blanked.slice(piece.start, piece.end)));
          try {
            for (let token = stream.next(); token !== null; token = stream.next()) {
              tokens.push({ offset: offset(token.position.start), token });
            }
          } catch (error) {
            if (!(error instanceof ParseError)) throw error;
            const where = offset(error.start);
            if (failure === undefined || where < failure.offset) failure = { offset: where, error };
          }
        });
      }
      tokens.sort((a, b) => a.offset - b.offset);
      const ready = failure === undefined ? tokens : tokens.filter((t) => t.offset < failure!.offset);
      let next = 0;
      // The first error is thrown once, then the stream ends: recovery records a lexer error and reads on,
      // so throwing it on every read would loop forever.
      let pending = failure?.error;
      const peek = () => {
        if (next < ready.length) return ready[next]!.token;
        if (pending !== undefined) {
          const error = pending;
          pending = undefined;
          throw error;
        }
        return null;
      };
      return {
        peek,
        next: () => {
          const token = peek();
          if (token !== null) next++;
          return token;
        },
        eof: () => peek() === null,
        croak: (message, start, end) => {
          throw new ParseError(message, start, end);
        },
        position: () => (next < ready.length ? ready[next]!.token.position.start : at(text.length)),
      };
    },
  };
};
