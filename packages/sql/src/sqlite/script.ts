import type { Span } from "@parser-kit/core";

// --- SQLite scripts: where statements end and which lines are the CLI's ---
//
// SQLite splits text into statements two ways, and they agree on everything a
// grammar reads:
// - `sqlite3_prepare_v3` reads one statement and hands back the rest (its
//   tail): the grammar's own reading (`grammar.ts`'s statement roots);
// - `sqlite3_complete` (3.55's `sqlite3_incomplete`, complete.c) runs a small
//   state machine over the characters to tell whether text ends a statement: a
//   `;` outside quotes and comments, or, once CREATE [TEMP] TRIGGER (after an
//   optional EXPLAIN …) began the statement, a `;` then END then `;`.
//
// The sqlite3 CLI (shell.c's `process_input`) reads `\n`-ended lines and keeps
// adding them to its SQL buffer until `sqlite3_incomplete` says the buffer is
// complete. A line whose first character is `.` while the buffer is empty is a
// dot-command (`.mode csv`), passed whole to the CLI, never to SQLite; one whose
// first character is `#` there is dropped. A line of whitespace and comments
// leaves the buffer empty.
//
// `scanScript` runs that machine and that line reader over a whole text. It is
// the source of the CLI lines the script lexers hand out, of the statement ends
// a diagnosis resumes after, and of `complete`. The machine follows complete.c
// character for character, so it can disagree with `tokenize.c` (the lexer):
// `\v` is "other" here but whitespace to the lexer after another whitespace
// character, and a TCL parameter's `$a(…)` may hold a `;` the machine counts.
// Probed on the 3.55 CLI: `select 1; \v` then `.print x` on the next line makes
// the CLI read `.print x` as SQL.

// The machine's states and tokens, numbered as in complete.c.
enum State {
  Nothing = 0,
  Start = 1,
  Normal = 2,
  Explain = 3,
  Create = 4,
  Trigger = 5,
  Semi = 6,
  End = 7,
}
const SEMI = 0;
const WS = 1;
const OTHER = 2;
const EXPLAIN = 3;
const CREATE = 4;
const TEMP = 5;
const TRIGGER = 6;
const END = 7;

// trans[state][token], complete.c's table.
const TRANS: readonly (readonly State[])[] = [
  /* Nothing */ [1, 0, 2, 3, 4, 2, 2, 2],
  /* Start   */ [1, 1, 2, 3, 4, 2, 2, 2],
  /* Normal  */ [1, 2, 2, 2, 2, 2, 2, 2],
  /* Explain */ [1, 3, 3, 2, 4, 2, 2, 2],
  /* Create  */ [1, 4, 2, 2, 2, 4, 5, 2],
  /* Trigger */ [6, 5, 5, 5, 5, 5, 5, 5],
  /* Semi    */ [6, 6, 5, 5, 5, 5, 5, 7],
  /* End     */ [1, 7, 5, 5, 5, 5, 5, 5],
];

/** complete.c's IdChar: ASCII letters, digits, `_`, `$`, and every non-ASCII unit (each UTF-8 byte of one is). */
const isIdChar = (code: number) =>
  (code >= 0x30 && code <= 0x39) ||
  (code >= 0x41 && code <= 0x5a) ||
  (code >= 0x61 && code <= 0x7a) ||
  code === 0x5f ||
  code === 0x24 ||
  code >= 0x80;

/** The keyword token an ID-character run is, as complete.c matches it (ASCII case-insensitive, whole run). */
const wordToken = (word: string): number => {
  switch (word.toLowerCase()) {
    case "create":
      return CREATE;
    case "trigger":
      return TRIGGER;
    case "temp":
    case "temporary":
      return TEMP;
    case "end":
      return END;
    case "explain":
      return EXPLAIN;
    default:
      return OTHER;
  }
};

/** A line the CLI reads itself: a dot-command, or a `#` line it drops. */
export interface CliLine {
  kind: "dot" | "hash";
  /** 1-based row (rows end at `\n`). */
  row: number;
  /** UTF-16 offsets of the line's first character and of its end (before a `\r\n` or `\n`). */
  start: number;
  end: number;
}

export interface ScriptScan {
  /** The CLI's own lines, in order. */
  lines: CliLine[];
  /** The UTF-16 offset right after each `;` that ends a statement, as `sqlite3_complete` ends one, in order. */
  ends: number[];
  /**
   * Where the CLI runs what it has read: each line start (UTF-16 offset, and
   * its row) after a line end where the CLI's buffer was complete. A statement
   * the CLI reads across one never reaches SQLite whole.
   */
  breaks: { offset: number; row: number }[];
}

/**
 * Runs the machine over `text`. With `cli`, it also reads the text as the
 * sqlite3 CLI does: at each line start where the CLI's buffer is empty (the
 * machine at the start of a statement, nothing open), a `.` or `#` first
 * character makes the line the CLI's, and the machine skips it, as the CLI
 * never passes it to SQLite.
 */
const scan = (text: string, cli: boolean): ScriptScan & { complete: boolean } => {
  const lines: CliLine[] = [];
  const ends: number[] = [];
  const breaks: { offset: number; row: number }[] = [];
  let state = State.Nothing;
  // Whether the CLI's buffer holds more than whitespace and comments.
  let dark = false;
  let row = 1;
  const n = text.length;
  let i = 0;
  while (i < n) {
    const c = text.charCodeAt(i);
    if (c === 0) break;
    if (cli && (i === 0 || text.charCodeAt(i - 1) === 0x0a)) {
      // A line start. The CLI empties its buffer at a line end where the
      // buffer is complete, or is only whitespace (\v counts there, as
      // isspace) and comments.
      if (state === State.Start && i > 0) breaks.push({ offset: i, row });
      if (state === State.Start || !dark) {
        state = State.Nothing;
        dark = false;
      }
      if (state === State.Nothing && (c === 0x2e || c === 0x23)) {
        const lf = text.indexOf("\n", i);
        const lineEnd = lf < 0 ? n : lf;
        const end = lf >= 0 && lineEnd > i && text.charCodeAt(lineEnd - 1) === 0x0d ? lineEnd - 1 : lineEnd;
        lines.push({ kind: c === 0x2e ? "dot" : "hash", row, start: i, end });
        state = State.Nothing;
        if (lf < 0) break;
        i = lf + 1;
        row++;
        continue;
      }
      // Into an empty buffer the CLI copies a line without its leading
      // whitespace (isspace: \v too), so a \v there is no "other".
      if (state === State.Nothing) {
        let j = i;
        while (j < n && /[ \t\v\f\r]/.test(text[j]!)) j++;
        if (j > i) {
          i = j;
          continue;
        }
      }
    }
    let token: number;
    switch (c) {
      case 0x3b: // ;
        token = SEMI;
        break;
      case 0x0a:
        row++;
        token = WS;
        break;
      case 0x20:
      case 0x0d:
      case 0x09:
      case 0x0c:
        token = WS;
        break;
      case 0x2f: {
        // /* … */
        if (text.charCodeAt(i + 1) !== 0x2a) {
          token = OTHER;
          break;
        }
        const close = text.indexOf("*/", i + 2);
        if (close < 0) return { lines, ends, breaks, complete: false };
        row += newlines(text, i, close);
        i = close + 1;
        token = WS;
        break;
      }
      case 0x2d: {
        // -- to the end of the line (its \n is read next, as whitespace)
        if (text.charCodeAt(i + 1) !== 0x2d) {
          token = OTHER;
          break;
        }
        const lf = text.indexOf("\n", i + 2);
        if (lf < 0) return { lines, ends, breaks, complete: false };
        i = lf - 1;
        token = WS;
        break;
      }
      case 0x5b: // [ … ]
      case 0x60: // ` … `
      case 0x22: // " … "
      case 0x27: {
        // ' … '
        const close = text.indexOf(c === 0x5b ? "]" : text[i]!, i + 1);
        if (close < 0) return { lines, ends, breaks, complete: false };
        row += newlines(text, i, close);
        i = close;
        token = OTHER;
        break;
      }
      default: {
        if (!isIdChar(c)) {
          token = OTHER;
          break;
        }
        let j = i + 1;
        while (j < n && isIdChar(text.charCodeAt(j))) j++;
        token = wordToken(text.slice(i, j));
        i = j - 1;
        break;
      }
    }
    if (token !== WS && c !== 0x0b) dark = true;
    state = TRANS[state]![token]!;
    if (token === SEMI && state === State.Start) ends.push(i + 1);
    i++;
  }
  return { lines, ends, breaks, complete: state === State.Start };
};

/** The \n characters in `text` from `from` to `to`. */
const newlines = (text: string, from: number, to: number): number => {
  let count = 0;
  for (let at = text.indexOf("\n", from); at >= 0 && at < to; at = text.indexOf("\n", at + 1)) count++;
  return count;
};

/**
 * Whether `sqlite3_complete` says `text` is complete: it ends a statement
 * (`;`, or `;END;` after CREATE TRIGGER) with no quote or comment left open,
 * a `--` comment included (3.55 wants its line break). Empty or blank text is
 * not. A NUL ends the text, as it ends the C string.
 */
export const complete = (text: string): boolean => scan(text, false).complete;

/**
 * Reads `text` as the sqlite3 CLI does: its dot-command and `#` lines, and
 * where its statements end, by `sqlite3_complete`'s machine (see above).
 */
export const scanScript = (text: string): ScriptScan => {
  const { lines, ends, breaks } = scan(text, true);
  return { lines, ends, breaks };
};

/**
 * Where `sqlite3_complete`'s machine ends statements in `text`, read as SQL
 * alone (no CLI lines): the scan `sqlite.diagnose` resumes by.
 */
export const statementEnds = (text: string): ScriptScan => ({ lines: [], ends: scan(text, false).ends, breaks: [] });

/** A CLI dot-command in a script, kept as written: SQLite never sees it. */
export interface DotCommand {
  kind: "dotCommand";
  /** The line from its `.` to its end (before a `\r\n` or `\n`), as the CLI hands it to `do_meta_command`. */
  text: string;
  span: Span;
}
