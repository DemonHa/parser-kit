// SQL Server SET options, as the dialect reads them.
//
// QUOTED_IDENTIFIER is the only option that changes how SQL Server parses: ON
// (the default for SSMS and for drivers such as tedious) reads `"x"` as a
// quoted name, OFF as a string. The others (ANSI_NULLS, CONCAT_NULL_YIELDS_NULL
// and the rest) change meaning, not syntax, so they are not modes. A mode list
// names what differs from the default: `QUOTED_IDENTIFIER_OFF`.

import type { SqlserverLexFlags } from "./lexer";

/** The modes that change how SQL Server parses. */
export type SqlserverMode = "QUOTED_IDENTIFIER_OFF";

const PARSING: readonly SqlserverMode[] = ["QUOTED_IDENTIFIER_OFF"];

/** Every mode name this package accepts. */
export const MODE_NAMES: ReadonlySet<string> = new Set(PARSING);

/** The parsing modes in a list of mode names, in a fixed order. Throws on an unknown name. */
export const parsingModes = (names: Iterable<string>): SqlserverMode[] => {
  const found = new Set<string>();
  for (const name of names) {
    if (!MODE_NAMES.has(name)) throw new Error(`Unknown SQL Server mode: ${name}`);
    found.add(name);
  }
  return PARSING.filter((mode) => found.has(mode));
};

/** A canonical key for a mode list: its parsing modes, in a fixed order, joined by commas ("" for none). */
export const modeKey = (names: Iterable<string>): string => parsingModes(names).join(",");

/** The lexer flags a mode list implies. */
export const lexFlags = (names: Iterable<string>): SqlserverLexFlags => ({
  quotedIdentifier: !parsingModes(names).includes("QUOTED_IDENTIFIER_OFF"),
});
