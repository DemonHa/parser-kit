// The MySQL printers' name spellings, shared by the expression, table and query printers.

import { INTRODUCER_CHARSETS } from "../keywords";
import type { User } from "../tokens";

/** A `@@` part's plain spelling: letters, digits, `_` and `$`, as the lexer reads a `@@` name. */
const PLAIN_PART = /^[A-Za-z0-9_$]+$/;
/** The scopes SET reads before `@@`'s name (`@@persist.x`); an expression reads only the first three. */
export const SET_SCOPES: ReadonlySet<string> = new Set(["global", "session", "local", "persist", "persist_only"]);
export const EXPRESSION_SCOPES: ReadonlySet<string> = new Set(["global", "session", "local"]);

/**
 * A `@@` variable's parts after `@@` and any scope, each bare where it reads back as the same part:
 * plain, not a scope word first when there is no scope (it would read as the scope), and not
 * digit-led after a backticked part (`.1` would lex as a number: `` @@`a-b`.`1` ``). Otherwise it is
 * backticked, so a part holding a dot (`` @@x.`y.z` ``) or an empty one (`` @@x.`` ``) stays one part.
 */
export const atParts = (parts: readonly string[], scopeless: boolean, scopes: ReadonlySet<string>): string => {
  const out: string[] = [];
  for (const [i, part] of parts.entries()) {
    const bare =
      PLAIN_PART.test(part) &&
      !(scopeless && i === 0 && scopes.has(part.toLowerCase())) &&
      !(i > 0 && /^\d/.test(part) && out[i - 1]!.startsWith("`"));
    out.push(bare ? part : quoteName(part));
  }
  return out.join(".");
};

/** A name, always backticked (valid in every mode). */
export const quoteName = (name: string): string => `\`${name.replace(/`/g, "``")}\``;

/**
 * A word that can print bare: letters, digits and `_`, and not lexed as a number, or as one and a name
 * (`123`, `1e5`, `1e5x`, `0x41`, `0b1`), and no character-set introducer (`_latin1`); a digit-led name
 * such as `4M` or `1e` stays bare.
 */
export const PLAIN = {
  test: (text: string): boolean =>
    /^[A-Za-z0-9_]+$/.test(text) &&
    !/^(\d+|\d+[eE]\d.*|0x[0-9a-fA-F]+|0b[01]+)$/.test(text) &&
    !(text.startsWith("_") && INTRODUCER_CHARSETS.has(text.slice(1).toLowerCase())),
};

/** An account: a name backticked or a string as written, the host as a string; `str` is the mode's string printer. */
export const printUser = (u: User, str: (value: string) => string): string => {
  if (u.kind === "currentUser") return u.parens ? "CURRENT_USER()" : "CURRENT_USER";
  return `${u.string ? str(u.name) : quoteName(u.name)}${u.host === undefined ? "" : `@${str(u.host)}`}`;
};
