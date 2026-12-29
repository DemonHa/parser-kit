// SQLite's keywords, from the engines themselves: KEYWORDS and the refusal
// lists are generated (engine-lists.ts, by scripts/sqlite-keywords.mjs from
// the SQLite oracle's engine-lists.golden.json). A word is refused in a
// position when either engine refuses it there, so printed SQL reads back on
// the 3.39 floor too. Nothing reads these yet but tests; the grammar (L3 on)
// will.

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
