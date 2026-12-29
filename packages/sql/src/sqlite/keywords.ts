// SQLite's keywords, from the engines themselves: KEYWORDS and the refusal
// lists are generated (engine-lists.ts, by scripts/sqlite-keywords.mjs from
// the SQLite oracle's engine-lists.golden.json). A word is refused in a
// position when either engine refuses it there, so printed SQL reads back on
// the 3.39 floor too; the grammar refuses a bare word only where both engines
// do (the union rule: what either engine accepts parses). The expression
// grammar (grammar.ts) and printer (print/names.ts) read the per-position sets
// below.

import { KEYWORDS as ENGINE_KEYWORDS, REFUSED } from "./engine-lists";

/** The 147 words `sqlite3_keyword_name` lists on SQLite 3.55.0, upper case. */
export const KEYWORDS: readonly string[] = ENGINE_KEYWORDS;

const either = (lists: Record<string, readonly string[]>): ReadonlySet<string> => new Set(Object.values(lists).flat());

/**
 * The keywords an engine refuses as a column name (`create table z(<word> int)`
 * is a syntax error): 58 on both. The other 89 fall back to a name through
 * `parse.y`'s `%fallback ID`, though not in every position (see `JOIN_KW`).
 */
export const NOT_COLUMN_NAMES: ReadonlySet<string> = either(REFUSED.column);

/**
 * The keywords an engine refuses as a bare result-column alias (`select 1
 * <word>` doesn't name the column `<word>`): 70 on both, the 58 above plus the
 * `JOIN_KW` words, INDEXED, and LIKE, GLOB, REGEXP and MATCH, which after an
 * expression are read as operators.
 */
export const NOT_BARE_ALIASES: ReadonlySet<string> = either(REFUSED.alias);

/**
 * `parse.y`'s JOIN_KW words: names as a column (probed), but a bare alias after
 * a table is read as a join (`from t left` is incomplete), so they alias only
 * with AS. A grammar class, written by hand.
 */
export const JOIN_KW: ReadonlySet<string> = new Set(["CROSS", "FULL", "INNER", "LEFT", "NATURAL", "OUTER", "RIGHT"]);

/** A name position the oracle records (engine-lists.golden.json). */
export type NamePosition = keyof typeof REFUSED;

const both = (lists: Record<string, readonly string[]>): ReadonlySet<string> => {
  const [first, ...rest] = Object.values(lists);
  return new Set(first!.filter((word) => rest.every((list) => list.includes(word))));
};

const byPosition = (pick: (lists: Record<string, readonly string[]>) => ReadonlySet<string>) =>
  Object.fromEntries(Object.entries(REFUSED).map(([position, lists]) => [position, pick(lists)])) as Record<
    NamePosition,
    ReadonlySet<string>
  >;

/**
 * The keywords the grammar refuses as a bare name in each position: those
 * both engines refuse there (upper case). `function` differs from the
 * printer's set: 3.55 calls the JOIN_KW words (`left(1)`), 3.39 doesn't.
 */
export const PARSER_REFUSES: Readonly<Record<NamePosition, ReadonlySet<string>>> = byPosition(both);

/**
 * The keywords the printer quotes in each position: those either engine
 * refuses there (upper case). A DEFAULT word adds NULL and the CURRENT_*
 * words by hand: the probe prepares them, but as the literals, not words.
 */
export const PRINTER_QUOTES: Readonly<Record<NamePosition, ReadonlySet<string>>> = (() => {
  const sets = byPosition(either);
  return {
    ...sets,
    default: new Set([...sets.default, "NULL", "CURRENT_DATE", "CURRENT_TIME", "CURRENT_TIMESTAMP"]),
  };
})();
