import fc from "fast-check";
import { triggerStatement } from "./dml-arbitraries";
import { sessionStatement } from "./session-arbitraries";
import { ddlStatement } from "./table-arbitraries";

// Generated sqlite3 CLI scripts for property.test.ts's script R1: 1 to 4
// statements (DDL, session statements and triggers, from their slices'
// arbitraries), each ended by `;`, with comments of every kind, blank lines,
// and dot-command and `#` lines where the CLI reads them (at column 0 after a
// statement's `;` and a line break). Each script comes with how many items
// (statements and dot-commands) it holds and how many statements.

const statement = fc.oneof(ddlStatement(), sessionStatement(), triggerStatement());

/** What may follow a statement's `;`: spacing and comments, ending in a line break when a CLI line comes next. */
const gap = (lineBreak: boolean) =>
  fc.constantFrom(
    ...(lineBreak
      ? ["\n", "\n\n", " -- trailing\n", " /* trailing */\n", "\r\n", "\n/* own line */\n", "\n-- own line\n"]
      : [" ", "\n", " /* c */ ", " -- c\n", "\n\n"]),
  );

const cliLine = fc.constantFrom(
  ".mode csv",
  ".headers on",
  ".print it's -- not a comment",
  "#a CLI comment",
  "# don't",
);

/** A part: a statement and what follows it, with any CLI lines after it. */
const part = fc.tuple(statement, fc.array(cliLine, { maxLength: 2 })).chain(([text, lines]) =>
  gap(lines.length > 0).map((after) => ({
    text: `${text};${after}${lines.map((line) => `${line}\n`).join("")}`,
    items: 1 + lines.filter((line) => line.startsWith(".")).length,
  })),
);

export const script = (): fc.Arbitrary<{ text: string; items: number; statements: number }> =>
  fc
    .tuple(
      fc.constantFrom("", "-- head\n", "/* head */ ", ".open x.db\n", "#head\n"),
      fc.array(part, { minLength: 1, maxLength: 4 }),
    )
    .map(([head, parts]) => ({
      text: head + parts.map((p) => p.text).join(""),
      items: (head.startsWith(".") ? 1 : 0) + parts.reduce((sum, p) => sum + p.items, 0),
      statements: parts.length,
    }));
