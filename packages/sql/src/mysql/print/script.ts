// `stringifyScript`: `parseScript`'s items back as a script the mysql client
// runs the same way. Each statement ends with the current delimiter (`;`, then
// whatever the script's DELIMITER commands set), or with `\g` / `\G` where a
// `go` / `ego` item follows it; each command prints on a line of its own.
//
// A printed statement the client wouldn't send whole under the current
// delimiter (a trigger body's `;` under `;`, from a tree that didn't come from
// `parseScript`) is wrapped in `DELIMITER ;;` … `DELIMITER <current>`, as
// mysqldump does, with the first of `;;`, `//` and `$$` that keeps it whole. A
// statement the client would run as one of its own commands whatever the
// delimiter (`USE db`, which `parse` reads as a statement and `parseScript` as
// the client's `use`) prints as it is: the client runs it as that command.

import type { ClientCommand, ScriptItem } from "../script";
import { CLIENT_COMMANDS, firstArg, type Segment, splitScript } from "../split";
import type { Stmt } from "../tables";

/**
 * Prints one command: by its letter, which the client reads anywhere (the named form needs an empty buffer),
 * but DELIMITER, a command with no letter, and one whose letter reads back as another (`\q` is `exit`, so
 * `quit` prints by name), which print by name.
 */
export const printCommand = (item: ClientCommand): string => {
  if (item.command === "delimiter") return `DELIMITER ${item.args}`;
  const letter = CLIENT_COMMANDS.find((c) => c.name === item.command)?.letter ?? "";
  // The letter reads back as the first command that has it (`\q` is `exit`, never `quit`).
  const byLetter = CLIENT_COMMANDS.find((c) => c.letter === letter);
  const head = letter === "" || byLetter?.name !== item.command ? item.command : `\\${letter}`;
  return item.args === "" ? head : `${head} ${item.args}`;
};

/** The delimiter a DELIMITER command sets, or null when the client refuses it. */
export const delimiterOf = (item: ClientCommand): string | null => {
  const arg = firstArg(`d ${item.args}`);
  return arg === null || arg.includes("\\") ? null : arg;
};

/** Whether the client sends `text` + `delimiter` as exactly one query holding `text`. */
const wholeUnder = (text: string, delimiter: string, noBackslashEscapes: boolean): boolean => {
  const { pieces } = splitScript(`${text}${delimiter}\n`, noBackslashEscapes, delimiter);
  const queries = pieces.filter((p): p is Segment => p.kind === "segment" && p.sent.trim() !== "");
  return (
    pieces.every((p) => p.kind === "segment") &&
    queries.length === 1 &&
    queries[0]!.sent.trim() === text.trim() &&
    typeof queries[0]!.terminator === "object"
  );
};

/**
 * A printed statement as script lines, ended by `delimiter` (after a space where the two would run together,
 * as `*\/` and `//` do); wrapped in `DELIMITER` lines when the client wouldn't send it whole under
 * `delimiter` either way (the text and its delimiter are the last line but one, then).
 */
export const endStatement = (text: string, delimiter: string, noBackslashEscapes: boolean): string[] => {
  if (wholeUnder(text, delimiter, noBackslashEscapes)) return [`${text}${delimiter}`];
  if (wholeUnder(`${text} `, delimiter, noBackslashEscapes)) return [`${text} ${delimiter}`];
  const other = [";;", "//", "$$"].find((d) => wholeUnder(text, d, noBackslashEscapes));
  return other === undefined
    ? [`${text}${delimiter}`]
    : [`DELIMITER ${other}`, `${text}${other}`, `DELIMITER ${delimiter}`];
};

export const scriptPrinter =
  <O>(stmt: (s: Stmt, options?: O) => string, noBackslashEscapes: boolean) =>
  (items: readonly ScriptItem[], options?: O): string => {
    const out: string[] = [];
    let delimiter = ";";
    for (let i = 0; i < items.length; i++) {
      const item = items[i]!;
      if (item.kind === "clientCommand") {
        out.push(item.command === "go" ? "\\g" : item.command === "ego" ? "\\G" : printCommand(item));
        if (item.command === "delimiter") delimiter = delimiterOf(item) ?? delimiter;
        continue;
      }
      const text = stmt(item, options);
      const next = items[i + 1];
      if (next?.kind === "clientCommand" && (next.command === "go" || next.command === "ego")) {
        out.push(`${text}${next.command === "go" ? "\\g" : "\\G"}`);
        i++;
        continue;
      }
      out.push(...endStatement(text, delimiter, noBackslashEscapes));
    }
    return out.length === 0 ? "" : `${out.join("\n")}\n`;
  };
