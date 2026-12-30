// The mysql client's script splitter: what `mysql < script.sql` sends to the
// server, and which lines it runs itself. A port of the 8.4 client's line
// reader (`client/mysql.cc`: `read_and_execute`, `find_command`, `add_line`,
// `get_arg`, `com_delimiter`), with comments kept (`--comments`, 8.4's
// default), checked against the 8.4 and 8.0 clients by the oracle's script
// rows. What it models:
//
// - Lines end at LF; a CR before the LF is dropped, a UTF-8 byte order mark at
//   the start too. A blank line with an empty buffer is skipped.
// - The current delimiter (`;` at first) ends a statement outside strings
//   (`'`, `"`, backticks), plain `/* */` comments and `/*+ … */` hints, as a
//   case-sensitive prefix; inside `/*! … */` it ends one too. Spaces after it,
//   and a `#` or `-- ` comment after them on its line, go with the statement.
// - `#` and `--` followed by whitespace (or the line's end) comment to the
//   line's end, hiding a delimiter; one read with an empty buffer is sent on its
//   own. A backslash escapes the next character in `'…'` and `"…"` (under
//   ANSI_QUOTES too: the client doesn't know that mode), but not under
//   NO_BACKSLASH_ESCAPES, nor in backticks.
// - Client commands, in two forms: a line whose first word is a command's name
//   (`DELIMITER //`, `use db`), read while the buffer is empty or holds only
//   comments, and not holding the delimiter or `\g` (unless it is DELIMITER);
//   and `\` with a command's letter anywhere outside strings and plain comments.
//   A buffer that is exactly a command when its delimiter comes (`use db;`) runs
//   as that command too. `\g`/`go` and `\G`/`ego` send the buffer; `\c`/`clear`
//   drops it; `delimiter` changes the delimiter. A backslash command that takes
//   arguments takes the rest of its line, up to and including the next
//   delimiter (inside a `/*!` comment, up to its `*/`). `\N` stays in the text;
//   an unknown letter stays too, with the client's error.
//
// What the client would send isn't always one slice of the source: commands
// and delimiters are cut out of it. So the splitter also returns `blanked`, a
// copy of the text the same length, with every command's text, every
// delimiter, a dropped CR and the text a `clear` drops written as spaces (line
// breaks kept), so positions in it are the source's.

/** One query the client sends, or the comment-only text it reads between statements. */
export interface Segment {
  kind: "segment";
  /** Offsets of its text in the source (and in `blanked`): `blanked.slice(start, end)` is what is parsed. */
  start: number;
  end: number;
  /** What the client sends, as it builds it (before the server trims the end); "" for comment-only text it drops. */
  sent: string;
  /** How it ended: the delimiter's offsets, `go` / `ego` (`\g`, `\G`, or such a line), or the end of input. */
  terminator: { start: number; end: number } | "go" | "ego" | "end";
}

/** A client command: its long name, lower case, the rest of its text as written (trimmed), and its offsets. */
export interface Command {
  kind: "command";
  command: string;
  args: string;
  start: number;
  end: number;
}

/** An error the client reports itself (a bad DELIMITER, an unknown `\` command, a NUL). */
export interface ClientError {
  kind: "error";
  message: string;
  start: number;
  end: number;
}

export type Piece = Segment | Command | ClientError;

export interface Split {
  /** In order of effect: a command inside a statement comes before the statement, which goes when it ends. */
  pieces: Piece[];
  blanked: string;
}

interface CommandDef {
  name: string;
  letter: string;
  params: boolean;
}

// The 8.4 client's command table, as built on Linux (USE_POPEN: edit, nopager, pager).
export const CLIENT_COMMANDS: readonly CommandDef[] = [
  ["?", "?", true],
  ["clear", "c", false],
  ["connect", "r", true],
  ["delimiter", "d", true],
  ["edit", "e", false],
  ["ego", "G", false],
  ["exit", "q", false],
  ["go", "g", false],
  ["help", "h", true],
  ["nopager", "n", false],
  ["notee", "t", false],
  ["pager", "P", true],
  ["print", "p", false],
  ["prompt", "R", true],
  ["quit", "q", false],
  ["rehash", "#", false],
  ["source", ".", true],
  ["status", "s", false],
  ["system", "!", true],
  ["tee", "T", true],
  ["use", "u", true],
  ["charset", "C", true],
  ["warnings", "W", false],
  ["nowarning", "w", false],
  ["resetconnection", "x", false],
  ["query_attributes", "", true],
  ["ssl_session_data_print", "", true],
].map(([name, letter, params]) => ({ name, letter, params }) as CommandDef);

// The first command with a letter wins (`\q` is exit), as `get_command_index` finds it.
const byLetter = (letter: string): CommandDef | undefined =>
  letter === "" ? undefined : CLIENT_COMMANDS.find((c) => c.letter === letter);

const isSpace = (c: string | undefined) =>
  c === " " || c === "\t" || c === "\n" || c === "\r" || c === "\v" || c === "\f";
// `my_isgraph`: what `remove_cntrl` keeps at the end of a query (non-ASCII counts as text).
const isGraph = (c: string) => c > " " && c !== "\x7f";

/** `get_arg(line, false)`: the first argument after the command word (or `\x`), quotes and backslashes as the client reads them. */
export const firstArg = (line: string): string | null => {
  let i = 0;
  while (isSpace(line[i])) i++;
  if (line[i] === "\\") i += 2;
  else while (i < line.length && !isSpace(line[i])) i++;
  if (i >= line.length) return null;
  while (isSpace(line[i])) i++;
  let quote = "";
  if (line[i] === "'" || line[i] === '"' || line[i] === "`") quote = line[i++]!;
  let out = "";
  for (; i < line.length; i++) {
    const c = line[i]!;
    if (!quote && c === "\\" && i + 1 < line.length) out += line[++i];
    else if ((!quote && c === " ") || (quote && c === quote)) break;
    else out += c;
  }
  return out === "" ? null : out;
};

/** `find_command(name)` on a line or a buffer: the named command it is, or undefined. */
const namedCommand = (text: string, delimiter: string): CommandDef | undefined => {
  let i = 0;
  while (isSpace(text[i])) i++;
  const name = text.slice(i);
  const isDelimiter = name.slice(0, 9).toLowerCase() === "delimiter";
  if (name.includes("\\g") || (name.includes(delimiter) && !isDelimiter)) return undefined;
  const cut = name.search(/[ \t]/);
  const word = (cut < 0 ? name : name.slice(0, cut)).toLowerCase();
  const hasArgs = cut >= 0 && name.slice(cut).trim() !== "" && /[^ \t\n\r\v\f]/.test(name.slice(cut));
  return CLIENT_COMMANDS.find((c) => c.name === word && (!hasArgs || c.params));
};

/**
 * `skip_over_comments_and_space`, quirks kept: the offset in `text` past leading whitespace and `/* … *\/`
 * comments (its scan for the end stops at any `*` or at any character before a `/`).
 */
const pastComments = (text: string): number => scanComments(text).past;

/** Where `scanComments` stands: at an offset, and whether inside a comment's body (looking for its end). */
interface ScanPoint {
  at: number;
  inBody: boolean;
}

/**
 * `pastComments`, starting inside a comment's body or not, and where a later scan of the text with more appended
 * can resume: the last point more than two characters before the end where the scan was about to read on (at
 * the start of its outer loop, in a run of whitespace, or in a comment's body: restarting there reads on the same
 * way). Every bound check before that point held, and they only compare with the end, so a longer text with the
 * same start is scanned the same way up to there. `past` more than two characters before the end is final the
 * same way: more text can't move it.
 */
const scanComments = (text: string, inBody = false): { past: number; resume: ScanPoint } => {
  const end = text.length;
  let p = 0;
  let resume: ScanPoint = { at: 0, inBody };
  do {
    if (!inBody) {
      if (p + 2 < end) resume = { at: p, inBody: false };
      while (p < end && isSpace(text[p])) {
        p++;
        if (p + 2 < end) resume = { at: p, inBody: false };
      }
      if (p + 2 < end && text[p] === "/" && text[p + 1] === "*") {
        p += 2;
        inBody = true;
      }
    }
    if (inBody) {
      inBody = false;
      // The end's search, quirk kept: it stops at any `*`, or before any `/`.
      while (p + 2 < end) {
        resume = { at: p, inBody: true };
        if (text[p] === "*" || text[p + 1] === "/") break;
        p++;
      }
      if (p + 2 < end && text[p] === "*" && text[p + 1] === "/") p += 2;
    }
  } while (p < end && (isSpace(text[p]) || (p + 2 < end && text[p] === "/" && text[p + 1] === "*")));
  return { past: p, resume };
};

/** Splits a script as the mysql client does, under NO_BACKSLASH_ESCAPES or not, starting with `delimiter`. */
export const splitScript = (source: string, noBackslashEscapes = false, delimiter = ";"): Split => {
  const pieces: Piece[] = [];
  const blank = new Uint8Array(source.length);
  const blankRange = (from: number, to: number) => blank.fill(1, from, to);
  // The statement buffer: its text and, per character, its source offset (-1 for an added line break).
  let buffer = "";
  let offsets: number[] = [];
  let inString = "";
  let mlComment = false;
  // Whether the buffer holds only comments and whitespace, kept as lines come in: asking `pastComments(buffer)`
  // on every line would rescan (and flatten) the whole buffer each time, quadratic in a statement's size. Once
  // the scan stops more than two characters before the end, text that isn't a comment was found, for good;
  // until then `scanTail` holds the buffer from the scan's resume point (`scanComments`, which moves on through
  // whitespace and comments, a `/*!` one open over many lines included), so each check reads only the text added
  // since.
  let hasText = false;
  let scanTail = "";
  let scanInBody = false;
  const clearBuffer = () => {
    buffer = "";
    offsets = [];
    hasText = false;
    scanTail = "";
    scanInBody = false;
  };
  const onlyComments = (): boolean => {
    if (hasText) return false;
    const { past, resume } = scanComments(scanTail, scanInBody);
    if (past + 2 < scanTail.length) {
      hasText = true;
      scanTail = "";
      return false;
    }
    const done = past >= scanTail.length;
    scanTail = scanTail.slice(resume.at);
    scanInBody = resume.inBody;
    return done;
  };

  const command = (def: CommandDef, args: string, start: number, end: number) => {
    pieces.push({ kind: "command", command: def.name, args: args.trim(), start, end });
    if (def.name === "delimiter") {
      const arg = firstArg(args === "" ? "d" : `d ${args}`);
      const fail = (message: string) => pieces.push({ kind: "error", message, start, end });
      if (arg === null) fail("DELIMITER must be followed by a 'delimiter' character or string");
      else if (arg.includes("\\")) fail("DELIMITER cannot contain a backslash character");
      else delimiter = arg;
    }
  };
  const region = (list: readonly number[]) => {
    const real = list.filter((at) => at >= 0);
    return real.length === 0 ? null : { start: real[0]!, end: real.at(-1)! + 1 };
  };
  // `com_go`: send the buffer (after trimming its end), or nothing when it is empty.
  const send = (terminator: Segment["terminator"]) => {
    let length = buffer.length;
    while (length > 0 && !isGraph(buffer[length - 1]!)) length--;
    const span = region(offsets);
    if (length > 0 && span !== null) {
      pieces.push({ kind: "segment", ...span, sent: buffer, terminator });
    } else if (span !== null) {
      // Whitespace only: no query, but its text is no command's.
      pieces.push({ kind: "segment", ...span, sent: "", terminator });
    }
    clearBuffer();
  };
  /** The buffer's text when it holds only comments and whitespace (the client drops them before a command line). */
  const dropComments = () => {
    const span = region(offsets);
    if (span !== null) pieces.push({ kind: "segment", ...span, sent: "", terminator: "end" });
    clearBuffer();
  };
  /** A command found in the buffer at a delimiter or at the end (`use db;`): `go`/`ego` send it, others run on it. */
  const bufferCommand = (def: CommandDef, terminator: Segment["terminator"]) => {
    const skip = pastComments(buffer);
    const text = buffer.slice(skip);
    const span = region(offsets.slice(skip)) ?? { start: 0, end: 0 };
    if (def.name === "go" || def.name === "ego") {
      // `com_go` on the buffer itself sends its text (`go;` sends `go`).
      buffer = text;
      offsets = offsets.slice(skip);
      send(terminator);
      return;
    }
    if (def.name === "clear") blankRange(span.start, span.end);
    else {
      const head = region(offsets.slice(0, skip));
      if (head !== null) pieces.push({ kind: "segment", ...head, sent: "", terminator: "end" });
      blankRange(span.start, span.end);
      const at = text.search(/[ \t]/);
      command(def, at < 0 ? "" : text.slice(at), span.start, span.end);
    }
    clearBuffer();
  };

  // The first NUL at or after the current line, found once (a search per line would rescan the rest of the
  // input each time, quadratic in its size); -1 when there is none.
  let nul = source.indexOf("\0");
  let lineStart = 0;
  for (let lineNo = 0; lineStart <= source.length; lineNo++) {
    if (lineStart === source.length && lineNo > 0) break;
    let lineEnd = source.indexOf("\n", lineStart);
    const hasNewline = lineEnd >= 0;
    if (!hasNewline) lineEnd = source.length;
    let from = lineStart;
    let to = lineEnd;
    if (hasNewline && to > from && source[to - 1] === "\r") {
      to--;
      blankRange(to, to + 1);
    }
    if (lineNo === 0 && source.startsWith("\ufeff")) {
      blankRange(0, 1);
      from = 1;
    }
    const nextLine = lineEnd + 1;
    if (!hasNewline && from === to) break;
    if (nul >= 0 && nul < from) nul = source.indexOf("\0", from);
    if (nul >= 0 && nul < to) {
      pieces.push({
        kind: "error",
        message:
          "ASCII '\\0' appeared in the statement, but this is not allowed unless option --binary-mode is enabled",
        start: nul,
        end: nul + 1,
      });
      blankRange(nul, source.length);
      break;
    }
    const line = source.slice(from, to);

    // A command line: the buffer is empty or holds only comments, outside a comment or string.
    if (!mlComment && !inString && (buffer === "" || onlyComments())) {
      const skip = pastComments(line);
      const def = namedCommand(line.slice(skip), delimiter);
      if (def !== undefined) {
        if (buffer !== "") dropComments();
        if (line.slice(0, skip).trim() !== "") {
          // Comments before the command on its line: comment-only text the client drops.
          pieces.push({ kind: "segment", start: from, end: from + skip, sent: "", terminator: "end" });
        }
        const rest = line.slice(skip).trimStart();
        const name = rest.search(/[ \t]/);
        const start = from + skip + (line.slice(skip).length - rest.length);
        blankRange(start, to);
        command(def, name < 0 ? "" : rest.slice(name), start, to);
        if (def.name === "go" || def.name === "ego") send(def.name);
        if (buffer === "") inString = "";
        lineStart = nextLine;
        continue;
      }
    }
    addLine(line, from, to, hasNewline ? lineEnd : -1);
    lineStart = nextLine;
  }

  // At the end of input, the client sends what is left (or runs it, if it is a command).
  let length = buffer.length;
  while (length > 0 && !isGraph(buffer[length - 1]!)) length--;
  if (length > 0) {
    const def = namedCommand(buffer.slice(pastComments(buffer)), delimiter);
    if (def !== undefined) bufferCommand(def, "end");
    else send("end");
  } else if (buffer !== "") {
    send("end");
  }

  let blanked = "";
  let last = 0;
  for (let i = 0; i < source.length; i++) {
    if (blank[i] === 1 && source[i] !== "\n") {
      blanked += `${source.slice(last, i)} `;
      last = i + 1;
    }
  }
  blanked += source.slice(last);
  return { pieces, blanked };

  // `add_line`: one line into the buffer, sending and running as it goes.
  function addLine(line: string, from: number, to: number, newlineAt: number): void {
    // The first `needle` in the source starting at or after `at` and before the line's end (`to`), or -1. A search
    // of the rest of the input for each backslash command would be quadratic: only the line, and the few characters
    // where a match starting in it could run past its end, are read. A match inside the line starts before any
    // that runs past its end.
    const findBefore = (needle: string, at: number): number => {
      const inLine = line.indexOf(needle, at - from);
      if (inLine >= 0) return from + inLine;
      const start = Math.max(at, to - needle.length + 1);
      const across = source.slice(start, to + needle.length - 1).indexOf(needle);
      return across < 0 || start + across >= to ? -1 : start + across;
    };
    if (line === "" && buffer === "") return;
    let ssComment: "" | "conditional" | "hint" = "";
    // Characters kept since the last flush, and their offsets.
    let out = "";
    let outOffsets: number[] = [];
    const flush = () => {
      buffer += out;
      if (!hasText) scanTail += out;
      for (const at of outOffsets) offsets.push(at);
      out = "";
      outOffsets = [];
    };
    const keep = (at: number) => {
      out += source[at];
      outOffsets.push(at);
    };
    for (let i = from; i < to; i++) {
      const c = source[i]!;
      if (!mlComment && c === "\\" && !(inString && noBackslashEscapes)) {
        const letter = source[i + 1];
        if (i + 1 >= to) {
          // A backslash ending the line is dropped.
          blankRange(i, i + 1);
          break;
        }
        if (inString || letter === "N") {
          keep(i);
          if (letter === "`" && inString === "`") continue;
          keep(++i);
          continue;
        }
        const def = byLetter(letter!);
        if (def === undefined) {
          pieces.push({ kind: "error", message: `Unknown command '\\${letter}'.`, start: i, end: i + 2 });
          keep(i);
          keep(++i);
          continue;
        }
        flush();
        const start = i;
        let end = i + 2;
        if (def.params) {
          if (ssComment !== "") {
            const close = findBefore("*/", end);
            end = close < 0 || close >= to ? to : close;
          } else {
            // The arguments run to the next delimiter (the new one, after `\d`), which they take.
            const args = source.slice(end, to);
            const asRead = def.name === "delimiter" ? firstArg(`\\d${args}`) : null;
            const current = asRead !== null && !asRead.includes("\\") ? asRead : delimiter;
            const at = findBefore(current, end);
            end = at < 0 || at >= to ? to : at + current.length;
          }
        }
        blankRange(start, end);
        const args = source.slice(start + 2, end);
        if (def.name === "go" || def.name === "ego") {
          send(def.name);
          command(def, "", start, end);
        } else if (def.name === "clear") {
          const span = region(offsets);
          if (span !== null) blankRange(span.start, span.end);
          clearBuffer();
          command(def, "", start, end);
        } else {
          // `quit` and `exit` stop the client, which then sends what its buffer holds, as at the end of input.
          if (def.name === "quit" || def.name === "exit") send("end");
          command(def, def.params ? args : "", start, end);
        }
        i = end - 1;
        continue;
      }
      if (!mlComment && !inString && ssComment !== "hint" && source.startsWith(delimiter, i)) {
        const delimiterEnd = i + delimiter.length;
        blankRange(i, delimiterEnd);
        let j = delimiterEnd;
        while (j < to && isSpace(source[j])) keep(j++);
        flush();
        // A `#` or `-- ` comment after it on its line goes with the statement (`--` at the line's end doesn't).
        if (source[j] === "#" || (source[j] === "-" && source[j + 1] === "-" && j + 2 < to && isSpace(source[j + 2]))) {
          for (; j < to; j++) keep(j);
          flush();
        }
        i = j - 1;
        const def = namedCommand(buffer.slice(pastComments(buffer)), delimiter);
        if (def !== undefined) bufferCommand(def, { start: delimiterEnd - delimiter.length, end: delimiterEnd });
        else send({ start: delimiterEnd - delimiter.length, end: delimiterEnd });
        continue;
      }
      if (
        !mlComment &&
        ssComment !== "hint" &&
        !inString &&
        (c === "#" || (c === "-" && source[i + 1] === "-" && (isSpace(source[i + 2]) || i + 2 >= to)))
      ) {
        flush();
        const startedEmpty = buffer === "";
        out = source.slice(i, to);
        outOffsets = [];
        for (let k = i; k < to; k++) outOffsets.push(k);
        flush();
        if (startedEmpty) send("end");
        i = to;
        break;
      }
      if (
        !inString &&
        c === "/" &&
        source[i + 1] === "*" &&
        source[i + 2] !== "!" &&
        source[i + 2] !== "+" &&
        ssComment !== "hint"
      ) {
        keep(i);
        keep(++i);
        mlComment = true;
        continue;
      }
      if (mlComment && ssComment === "" && c === "*" && source[i + 1] === "/") {
        keep(i);
        keep(++i);
        mlComment = false;
        continue;
      }
      if (!inString && c === "/" && source[i + 1] === "*") {
        if (source[i + 2] === "!") ssComment = "conditional";
        else if (source[i + 2] === "+") ssComment = "hint";
      } else if (!inString && ssComment !== "" && c === "*" && source[i + 1] === "/") {
        ssComment = "";
      }
      if (c === inString) inString = "";
      else if (!mlComment && !inString && ssComment !== "hint" && (c === "'" || c === '"' || c === "`")) inString = c;
      keep(i);
    }
    if (out !== "" || buffer !== "") {
      // A line break after the line, unless the kept text since the last flush is a DELIMITER command.
      if (!(out.slice(0, 9).toLowerCase() === "delimiter" && out.length >= 9) || inString || mlComment) {
        out += "\n";
        outOffsets.push(newlineAt);
      }
      flush();
    }
  }
};
