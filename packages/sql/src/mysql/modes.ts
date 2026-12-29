// MySQL sql_mode names, as the dialect reads them.
//
// Five modes change how MySQL parses: ANSI_QUOTES and NO_BACKSLASH_ESCAPES
// (the lexer), PIPES_AS_CONCAT and HIGH_NOT_PRECEDENCE (the operator table),
// and IGNORE_SPACE (without it, a space between some builtins' names and `(`
// makes a call to a stored function of that name). The other individual modes
// change meaning, not syntax (REAL_AS_FLOAT, for example: the AST keeps
// `real`), so they are accepted and ignored too. Combined modes (ANSI,
// TRADITIONAL) are refused, so none can imply a flag unseen.

import type { MysqlLexFlags } from "./lexer";

/** The modes that change how MySQL parses. */
export type MysqlMode =
  | "ANSI_QUOTES"
  | "NO_BACKSLASH_ESCAPES"
  | "PIPES_AS_CONCAT"
  | "HIGH_NOT_PRECEDENCE"
  | "IGNORE_SPACE";

const PARSING: readonly MysqlMode[] = [
  "ANSI_QUOTES",
  "HIGH_NOT_PRECEDENCE",
  "IGNORE_SPACE",
  "NO_BACKSLASH_ESCAPES",
  "PIPES_AS_CONCAT",
];

/** Individual modes that are accepted and change nothing here. */
const IGNORED_NAMES = [
  "ALLOW_INVALID_DATES",
  "ERROR_FOR_DIVISION_BY_ZERO",
  "NO_AUTO_VALUE_ON_ZERO",
  "NO_DIR_IN_CREATE",
  "NO_ENGINE_SUBSTITUTION",
  "NO_UNSIGNED_SUBTRACTION",
  "NO_ZERO_DATE",
  "NO_ZERO_IN_DATE",
  "ONLY_FULL_GROUP_BY",
  "PAD_CHAR_TO_FULL_LENGTH",
  "REAL_AS_FLOAT",
  "STRICT_ALL_TABLES",
  "STRICT_TRANS_TABLES",
  "TIME_TRUNCATE_FRACTIONAL",
] as const;

/**
 * The individual sql_mode names `mysql.withMode` takes: the five that change parsing and the ones accepted
 * and ignored. Combined modes (ANSI, TRADITIONAL) aren't among them.
 */
export type MysqlSqlMode = MysqlMode | (typeof IGNORED_NAMES)[number];

const IGNORED: ReadonlySet<string> = new Set(IGNORED_NAMES);

/** Every individual mode name this package accepts. */
export const MODE_NAMES: ReadonlySet<string> = new Set([...PARSING, ...IGNORED]);

/** The parsing modes in a list of mode names. Throws on an unknown or combined name. */
export const parsingModes = (names: Iterable<string>): MysqlMode[] => {
  const found = new Set<MysqlMode>();
  for (const name of names) {
    if (!MODE_NAMES.has(name)) throw new Error(`Unknown or combined sql_mode name: ${name}`);
    if ((PARSING as readonly string[]).includes(name)) found.add(name as MysqlMode);
  }
  return PARSING.filter((mode) => found.has(mode));
};

/** A canonical key for a mode list: its parsing modes, sorted, joined by commas ("" for none). */
export const modeKey = (names: Iterable<string>): string => parsingModes(names).join(",");

/** The parsing modes of an sql_mode string: "DEFAULT", or comma-separated individual names. */
export const modesOfString = (mode: string): MysqlMode[] => parsingModes(mode === "DEFAULT" ? [] : mode.split(","));

/** The lexer flags a mode list implies. */
export const lexFlags = (names: Iterable<string>): MysqlLexFlags => {
  const modes = parsingModes(names);
  return { ansiQuotes: modes.includes("ANSI_QUOTES"), noBackslashEscapes: modes.includes("NO_BACKSLASH_ESCAPES") };
};
