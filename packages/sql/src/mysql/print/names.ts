// The MySQL printers' name spellings, shared by the expression, table and query printers.

import { INTRODUCER_CHARSETS } from "../keywords";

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
