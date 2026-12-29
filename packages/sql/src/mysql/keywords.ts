// Which words MySQL lets a name be, from the servers' own keyword lists
// (server-lists.ts, generated). The dialect targets MySQL 8.4 and accepts what
// 8.0 accepts too, so a word is a name unless every version rejects it.

import { CHARSETS, KEYWORDS_80, KEYWORDS_84 } from "./server-lists";

const reserved = (list: readonly (readonly [string, boolean])[]) =>
  new Set(list.filter(([, isReserved]) => isReserved).map(([word]) => word));

/** Reserved in MySQL 8.4. */
export const RESERVED_84: ReadonlySet<string> = reserved(KEYWORDS_84);
/** Reserved in MySQL 8.0. */
export const RESERVED_80: ReadonlySet<string> = reserved(KEYWORDS_80);

/**
 * Keywords in both versions, reserved or not: never MySQL's IDENT_sys (a plain word that is no keyword,
 * or a backticked name), which some positions take instead of a name (WITH PARSER, a size).
 */
export const KEYWORDS_BOTH: ReadonlySet<string> = new Set(
  KEYWORDS_84.map(([word]) => word).filter((word) => KEYWORDS_80.some(([other]) => other === word)),
);

/** Keywords in either version: what a printer backticks where MySQL takes IDENT_sys. */
export const KEYWORDS_ANY: ReadonlySet<string> = new Set([...KEYWORDS_84, ...KEYWORDS_80].map(([word]) => word));

export interface NotName {
  word: string;
  /** The versions whose servers refuse the word as a name. */
  refusedBy: readonly ("8.4" | "8.0")[];
  why: string;
}

/**
 * Words a server refuses as a name although that version doesn't list them as
 * reserved. Found by sending every keyword to both servers as
 * `SELECT 1 + <word> AS v`. A name is refused only when every version refuses
 * it; the rows for the others carry `only`.
 */
export const NOT_NAMES: readonly NotName[] = [
  { word: "CUBE", refusedBy: ["8.4", "8.0"], why: "reserved in 8.0; refused by 8.4 though not reserved there" },
  { word: "MANUAL", refusedBy: ["8.4"], why: "refused by 8.4 though not reserved there; 8.0 takes it as a name" },
  { word: "PARALLEL", refusedBy: ["8.4"], why: "refused by 8.4 though not reserved there; 8.0 takes it as a name" },
  { word: "QUALIFY", refusedBy: ["8.4"], why: "refused by 8.4 though not reserved there; 8.0 takes it as a name" },
  { word: "TABLESAMPLE", refusedBy: ["8.4"], why: "refused by 8.4 though not reserved there; 8.0 takes it as a name" },
];

/** Refused as a name by every version: reserved in both, or in `NOT_NAMES` for both. */
export const NEVER_NAMES: ReadonlySet<string> = new Set([
  ...[...RESERVED_84].filter((word) => RESERVED_80.has(word)),
  ...NOT_NAMES.filter(({ refusedBy }) => refusedBy.length === 2).map(({ word }) => word),
]);

/** The character sets an introducer may name, lower case. */
export const INTRODUCER_CHARSETS: ReadonlySet<string> = new Set(CHARSETS);

/**
 * The non-reserved keywords MySQL's `role_ident` refuses (`ident_keywords_ambiguous_1_roles_and_labels`
 * and `…_3_roles`, the same in 8.4 and 8.0): a role name is a name less these. The role keyword
 * sweeps confirm each on both servers.
 */
export const ROLE_REFUSED: ReadonlySet<string> = new Set([
  "execute",
  "restart",
  "shutdown",
  "event",
  "file",
  "none",
  "process",
  "proxy",
  "reload",
  "replication",
  "resource",
  "super",
]);

/**
 * The non-reserved keywords MySQL's `label_ident` refuses (`ident_keywords_ambiguous_1_roles_and_labels`
 * and `…_2_labels`, the same in 8.4 and 8.0): a stored-program label is a name less these.
 */
export const LABEL_REFUSED: ReadonlySet<string> = new Set([
  "execute",
  "restart",
  "shutdown",
  ...["ascii", "begin", "byte", "cache", "charset", "checksum", "clone", "comment", "commit", "contains"],
  ...["deallocate", "do", "end", "flush", "follows", "handler", "help", "import", "install", "language"],
  ...["no", "precedes", "prepare", "repair", "reset", "rollback", "savepoint", "signed", "slave", "start"],
  ...["stop", "truncate", "unicode", "uninstall", "xa"],
]);
