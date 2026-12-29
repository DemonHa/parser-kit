// How the SQLite printer spells names. A parsed name keeps its quote (SQLite
// gives quotes meaning: an unknown `"x"` falls back to the string 'x' where
// DQS is on, `[x]` and `` `x` `` never do, and a bare `true` is the constant
// where `"true"` is a column). A name with no quote prints bare where its
// position takes the bare word on both engines, else double-quoted.

import type { Quote } from "../grammar";
import { type NamePosition, PRINTER_QUOTES } from "../keywords";

/** Lexes as one unquoted name (tokenize.c's IdChar, not a digit or `$` first): every non-ASCII unit is a name character. */
const BARE = /^[A-Za-z_\u0080-\uffff][0-9A-Za-z_$\u0080-\uffff]*$/;

const doubled = (text: string, quote: string) => text.split(quote).join(quote + quote);

/** A name in `position`, in its own quote when it has one. */
export const nameIn = (name: string, quote: Quote | null | undefined, position: NamePosition): string => {
  switch (quote) {
    case '"':
      return `"${doubled(name, '"')}"`;
    case "`":
      return `\`${doubled(name, "`")}\``;
    case "[":
      // `[…]` has no escape: a built name with `]` in it takes the other non-DQS quote.
      return name.includes("]") ? `\`${doubled(name, "`")}\`` : `[${name}]`;
    case "'":
      // A string is a name only where SQLite's `nm` or `ids` takes one; a lone part is an expression's string.
      return position === "expr" ? `"${doubled(name, '"')}"` : `'${doubled(name, "'")}'`;
    default:
      return BARE.test(name) && !PRINTER_QUOTES[position].has(name.toUpperCase()) ? name : `"${doubled(name, '"')}"`;
  }
};
