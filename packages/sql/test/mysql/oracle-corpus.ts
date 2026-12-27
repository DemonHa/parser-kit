// The MySQL server oracle's corpus: whole statements whose acceptance by
// MySQL 8.4 and 8.0 confirms how this package reads MySQL.
//
// oracle.test.ts asks both servers about every row (STATEMENT_DIGEST_TEXT under
// each of the row's sql_modes) and writes their answers to
// acceptance.golden.json; acceptance.test.ts, which needs no server, holds the
// rows to those answers and checks each row's lexer reading. So a row both pins
// what the server does and fails the ordinary suite when this package stops
// reading the row that way. Tests marked `// oracle: <note>` in lexer.test.ts
// point at the row with that note.

import type { MysqlLexFlags } from "../../src/mysql/lexer";

export type OracleStatus = "accepted" | "rejected";

export interface OracleRow {
  /** A whole statement. */
  sql: string;
  /**
   * The sql_modes to run it under, each a comma-separated set of individual
   * mode names, or "DEFAULT" (the default when left out): the explicit default
   * string in scripts/mysql-oracle.json. Every mode of a row must map to the
   * same lexer flags.
   */
  modes?: string[];
  /** What this package's reading of MySQL says MySQL 8.4 does, under every listed mode. */
  expect: OracleStatus;
  /** Where MySQL 8.0 gives the other answer, and why. */
  v80?: { expect: OracleStatus; why: string };
  /** Where this package is deliberately laxer than the servers, and why: `expect` and `v80` are then not checked. */
  lax?: string;
  /** MySQL 8.4's digest under the row's first mode, where the digest is what tells the readings apart. */
  digest?: string;
  /** The tool lexer's tokens (`type value`) under the row's flags, or the error it throws. */
  lexer: { tokens: string[] } | { error: RegExp };
  /** What the row confirms. Unique: lexer tests point at it with `// oracle: <note>`. */
  note: string;
}

/** The individual mode names a row may use. Combined modes (ANSI, TRADITIONAL) are left out on purpose, so none can imply a flag unseen. */
export const MODE_NAMES = new Set([
  "ALLOW_INVALID_DATES",
  "ANSI_QUOTES",
  "ERROR_FOR_DIVISION_BY_ZERO",
  "HIGH_NOT_PRECEDENCE",
  "IGNORE_SPACE",
  "NO_AUTO_VALUE_ON_ZERO",
  "NO_BACKSLASH_ESCAPES",
  "NO_DIR_IN_CREATE",
  "NO_ENGINE_SUBSTITUTION",
  "NO_UNSIGNED_SUBTRACTION",
  "NO_ZERO_DATE",
  "NO_ZERO_IN_DATE",
  "ONLY_FULL_GROUP_BY",
  "PAD_CHAR_TO_FULL_LENGTH",
  "PIPES_AS_CONCAT",
  "REAL_AS_FLOAT",
  "STRICT_ALL_TABLES",
  "STRICT_TRANS_TABLES",
  "TIME_TRUNCATE_FRACTIONAL",
]);

export const modesOf = (row: OracleRow): string[] => row.modes ?? ["DEFAULT"];

/** The lexer flags a mode string implies. Throws on a name outside MODE_NAMES. */
export const modeFlags = (mode: string): MysqlLexFlags => {
  const names = mode === "DEFAULT" ? [] : mode.split(",");
  for (const name of names) if (!MODE_NAMES.has(name)) throw new Error(`Unknown or combined sql_mode name: ${name}`);
  return { ansiQuotes: names.includes("ANSI_QUOTES"), noBackslashEscapes: names.includes("NO_BACKSLASH_ESCAPES") };
};

/** The key a row's golden entry is matched by. */
export const rowKey = (sql: string, modes: string[]): string => JSON.stringify([sql, modes]);

const tokens = (...list: string[]) => ({ tokens: list });

export const ORACLE_ROWS: OracleRow[] = [
  // --- Sentinels: they prove the classifier and the setup, and come first. ---
  {
    sql: "SELECT 1",
    expect: "accepted",
    digest: "SELECT ?",
    lexer: tokens("ident SELECT", "number 1"),
    note: "sentinel: a statement is accepted",
  },
  {
    sql: "SELEC 1",
    expect: "rejected",
    lexer: tokens("ident SELEC", "number 1"),
    note: "sentinel: a syntax error is rejected",
  },
  {
    sql: "SELECT x FROM t",
    expect: "accepted",
    lexer: tokens("ident SELECT", "ident x", "ident FROM", "ident t"),
    note: "sentinel: the default database is set (otherwise naming a table is rejected)",
  },
  {
    sql: "SELECT 'a\\'",
    expect: "rejected",
    lexer: { error: /Unterminated string/ },
    note: "sentinel: a backslash escapes the closing quote",
  },
  {
    sql: "SELECT 'a\\'",
    modes: ["NO_BACKSLASH_ESCAPES"],
    expect: "accepted",
    lexer: tokens("ident SELECT", "string a\\"),
    note: "sentinel: the text arrives unescaped and the session mode applies",
  },

  // --- Versioned comments ---
  {
    sql: "SELECT /*!080034 1 */",
    expect: "accepted",
    v80: { expect: "rejected", why: "8.0 reads 5 version digits, leaving `4 1` as the content" },
    digest: "SELECT ?",
    lexer: tokens("ident SELECT", "vopen /*!080034", "number 1", "vclose */"),
    note: "versioned: a 6-digit version",
  },
  {
    sql: "/*!40101SET @a = 1*/",
    expect: "accepted",
    digest: "SET @? = ?",
    lexer: tokens("vopen /*!40101", "ident SET", "uservar a", "op =", "number 1", "vclose */"),
    note: "versioned: the version runs straight into the content",
  },
  {
    sql: "SELECT /*!0000001 */",
    expect: "accepted",
    digest: "SELECT ?",
    lexer: tokens("ident SELECT", "vopen /*!000000", "number 1", "vclose */"),
    note: "versioned: a 7th digit is content",
  },
  {
    sql: "SELECT /*!40101 /*+ h */ 7 */",
    expect: "accepted",
    digest: "SELECT ?",
    lexer: tokens("ident SELECT", "vopen /*!40101", "comment /*+ h */", "number 7", "vclose */"),
    note: "versioned: a hint inside is a comment",
  },
  {
    sql: "SELECT /*!40101 a /*!50000 b */ FROM t",
    expect: "accepted",
    digest: "SELECT `a` `b` FROM `t`",
    lexer: tokens(
      "ident SELECT",
      "vopen /*!40101",
      "ident a",
      "vnest /*!50000",
      "ident b",
      "vclose */",
      "ident FROM",
      "ident t",
    ),
    note: "versioned: a nested marker's content is read",
  },
  {
    sql: "SELECT /*!40101 a /*!50000 b */ c */ FROM t",
    expect: "rejected",
    lexer: tokens(
      "ident SELECT",
      "vopen /*!40101",
      "ident a",
      "vnest /*!50000",
      "ident b",
      "vclose */",
      "ident c",
      "op *",
      "op /",
      "ident FROM",
      "ident t",
    ),
    note: "versioned: a nested marker's content is read and its `*/` closes both",
  },
  {
    sql: "SELECT /*! a /*! b */ FROM t",
    expect: "accepted",
    digest: "SELECT `a` `b` FROM `t`",
    lexer: tokens("ident SELECT", "vopen /*!", "ident a", "vnest /*!", "ident b", "vclose */", "ident FROM", "ident t"),
    note: "versioned: a nested bare marker",
  },
  {
    sql: "SELECT /*!40101 a /*!99999 b */ FROM t",
    expect: "accepted",
    lax: "the servers reject a nested marker above their version; this package reads its content like any nested marker's",
    lexer: tokens(
      "ident SELECT",
      "vopen /*!40101",
      "ident a",
      "vnest /*!99999",
      "ident b",
      "vclose */",
      "ident FROM",
      "ident t",
    ),
    note: "versioned: a nested marker above the server's version",
  },
  {
    sql: "SELECT 1 /*!40101 -- x */",
    expect: "rejected",
    lexer: { error: /Unterminated versioned comment/ },
    note: "versioned: a line comment inside swallows the `*/`",
  },
  {
    sql: "SELECT 1 /*!40101 -- x\n */, 2",
    expect: "accepted",
    digest: "SELECT ?, ...",
    lexer: tokens("ident SELECT", "number 1", "vopen /*!40101", "comment -- x", "vclose */", "punc ,", "number 2"),
    note: "versioned: a line comment inside ends at the line",
  },

  // --- Comments ---
  {
    sql: "SELECT 1 -- a\r, 2",
    expect: "accepted",
    digest: "SELECT ?",
    lexer: tokens("ident SELECT", "number 1", "comment -- a\r, 2"),
    note: "comments: a bare CR doesn't end a line comment",
  },
  {
    sql: "SELECT 1 --\x7f, 2",
    expect: "accepted",
    digest: "SELECT ?",
    lexer: tokens("ident SELECT", "number 1", "comment --\x7f, 2"),
    note: "comments: DEL after `--` starts a comment",
  },
  {
    sql: "SELECT 1--2",
    expect: "accepted",
    digest: "SELECT ? - ?",
    lexer: tokens("ident SELECT", "number 1", "op -", "op -", "number 2"),
    note: "comments: `--` with no space is two minuses",
  },
  {
    sql: "SELECT 1 # x\n, 2",
    expect: "accepted",
    digest: "SELECT ?, ...",
    lexer: tokens("ident SELECT", "number 1", "comment # x", "punc ,", "number 2"),
    note: "comments: `#` runs to the end of the line",
  },

  // --- Strings ---
  // MySQL joins adjacent strings in its grammar (`text_literal`), not its
  // scanner, so its digest keeps two literals; the lexer's join reads the same.
  {
    sql: "SELECT 'a'\n  \"c\"",
    expect: "accepted",
    digest: "SELECT ? ?",
    lexer: tokens("ident SELECT", "string ac"),
    note: "strings: adjacent strings join across a newline",
  },
  {
    sql: "SELECT 'a'\n  \"c\"",
    modes: ["ANSI_QUOTES"],
    expect: "accepted",
    digest: "SELECT ? `c`",
    lexer: tokens("ident SELECT", "string a", "qident c"),
    note: "strings: under ANSI_QUOTES a double-quoted string is a name",
  },
  // The server joins these too; the lexer leaves the join across a comment to the grammar.
  {
    sql: "SELECT 'a' /* c */ 'b'",
    expect: "accepted",
    digest: "SELECT ? ?",
    lexer: tokens("ident SELECT", "string a", "comment /* c */", "string b"),
    note: "strings: adjacent strings join across a comment, in the grammar",
  },

  // --- Numbers and digit-led names ---
  {
    sql: "SELECT 1e, 1ea, 0X01, 0xg, 1abc, 123abc FROM t",
    expect: "accepted",
    digest: "SELECT `1e` , `1ea` , `0X01` , `0xg` , `1abc` , `123abc` FROM `t`",
    lexer: tokens(
      "ident SELECT",
      "ident 1e",
      "punc ,",
      "ident 1ea",
      "punc ,",
      "ident 0X01",
      "punc ,",
      "ident 0xg",
      "punc ,",
      "ident 1abc",
      "punc ,",
      "ident 123abc",
      "ident FROM",
      "ident t",
    ),
    note: "numbers: a digit-led word is a name",
  },
  {
    sql: "SELECT 1e3abc, 1.5abc",
    expect: "accepted",
    digest: "SELECT ? `abc` , ? `abc`",
    lexer: tokens("ident SELECT", "number 1e3", "ident abc", "punc ,", "number 1.5", "ident abc"),
    note: "numbers: a number with an exponent or a fraction ends before a name",
  },
  {
    sql: "SELECT 1e3.5",
    expect: "rejected",
    lexer: tokens("ident SELECT", "number 1e3", "number .5"),
    note: "numbers: an exponent ends the number before a fraction",
  },
  {
    sql: "SELECT 0x1.5",
    expect: "rejected",
    lexer: tokens("ident SELECT", "hexstring 1", "number .5"),
    note: "numbers: a hex literal ends before a fraction",
  },
  {
    sql: "SELECT 1.5e",
    expect: "rejected",
    lexer: { error: /Invalid number/ },
    note: "numbers: a fraction and an `e` with no exponent is an error",
  },
  {
    sql: "SELECT 1.ea",
    expect: "rejected",
    lexer: { error: /Invalid number/ },
    note: "numbers: `1.` and an `e` with no exponent is an error",
  },
  {
    sql: "SELECT .5e",
    expect: "rejected",
    lexer: { error: /Invalid number/ },
    note: "numbers: `.5` and an `e` with no exponent is an error",
  },
  {
    sql: "SELECT 1.e3, 1.e+3, .5, 1.",
    expect: "accepted",
    lexer: tokens(
      "ident SELECT",
      "number 1.e3",
      "punc ,",
      "number 1.e+3",
      "punc ,",
      "number .5",
      "punc ,",
      "number 1.",
    ),
    note: "numbers: decimal forms",
  },

  // --- After a dot ---
  {
    sql: "SELECT t.1col, t.123, t.1e3 FROM t",
    expect: "accepted",
    digest: "SELECT `t` . `1col` , `t` . `123` , `t` . `1e3` FROM `t`",
    lexer: tokens(
      "ident SELECT",
      "ident t",
      "punc .",
      "ident 1col",
      "punc ,",
      "ident t",
      "punc .",
      "ident 123",
      "punc ,",
      "ident t",
      "punc .",
      "ident 1e3",
      "ident FROM",
      "ident t",
    ),
    note: "dots: a name and a touching dot make the next word a name",
  },
  {
    sql: "SELECT t.x'41' FROM t",
    expect: "accepted",
    digest: "SELECT `t` . `x` ? FROM `t`",
    lexer: tokens("ident SELECT", "ident t", "punc .", "ident x", "string 41", "ident FROM", "ident t"),
    note: "dots: a literal prefix after a touching dot is a name",
  },
  {
    sql: "SELECT t.n'a' FROM t",
    expect: "accepted",
    digest: "SELECT `t` . `n` ? FROM `t`",
    lexer: tokens("ident SELECT", "ident t", "punc .", "ident n", "string a", "ident FROM", "ident t"),
    note: "dots: an N prefix after a touching dot is a name",
  },
  {
    sql: "SELECT t .x'41' FROM t",
    expect: "accepted",
    digest: "SELECT `t` . `x` ? FROM `t`",
    lexer: tokens("ident SELECT", "ident t", "punc .", "ident x", "string 41", "ident FROM", "ident t"),
    note: "dots: a literal prefix after any touching dot is a name",
  },
  {
    sql: "SELECT t .5 FROM t",
    expect: "rejected",
    lexer: tokens("ident SELECT", "ident t", "number .5", "ident FROM", "ident t"),
    note: "dots: a dot apart from the name starts a number",
  },
  {
    sql: "SELECT t. 1e3 FROM t",
    expect: "rejected",
    lexer: tokens("ident SELECT", "ident t", "punc .", "number 1e3", "ident FROM", "ident t"),
    note: "dots: a word apart from the dot is a number",
  },
  {
    sql: "SELECT a and .5 FROM t",
    expect: "accepted",
    digest: "SELECT `a` AND ? FROM `t`",
    lexer: tokens("ident SELECT", "ident a", "ident and", "number .5", "ident FROM", "ident t"),
    note: "dots: a dot after a keyword starts a number",
  },
  {
    sql: "SELECT `t`.5 FROM t",
    expect: "rejected",
    lexer: tokens("ident SELECT", "qident t", "number .5", "ident FROM", "ident t"),
    note: "dots: after a quoted name a touching dot starts a number",
  },
  {
    sql: 'SELECT "t".5 FROM t',
    modes: ["ANSI_QUOTES"],
    expect: "rejected",
    lexer: tokens("ident SELECT", "qident t", "number .5", "ident FROM", "ident t"),
    note: "dots: after an ANSI-quoted name a touching dot starts a number",
  },
  {
    sql: "SELECT `t`.1col FROM t",
    expect: "rejected",
    lexer: tokens("ident SELECT", "qident t", "number .1", "ident col", "ident FROM", "ident t"),
    note: "dots: after a quoted name a digit-led word splits into a number and a name",
  },
  {
    sql: "SELECT `t`.x, `t`.`x` FROM t",
    expect: "accepted",
    digest: "SELECT `t` . `x` , `t` . `x` FROM `t`",
    lexer: tokens(
      "ident SELECT",
      "qident t",
      "punc .",
      "ident x",
      "punc ,",
      "qident t",
      "punc .",
      "qident x",
      "ident FROM",
      "ident t",
    ),
    note: "dots: a quoted name and a touching dot qualify a name",
  },
  {
    sql: 'SELECT "t".x FROM t',
    modes: ["ANSI_QUOTES"],
    expect: "accepted",
    digest: "SELECT `t` . `x` FROM `t`",
    lexer: tokens("ident SELECT", "qident t", "punc .", "ident x", "ident FROM", "ident t"),
    note: "dots: an ANSI-quoted name and a touching dot qualify a name",
  },
  // Rejected under either reading (`(a)` and the number `.5`, or `(a)` and the
  // qualifier `.5`), so the server can't tell them apart; the row pins that.
  {
    sql: "SELECT (a).5 FROM t",
    expect: "rejected",
    lexer: tokens("ident SELECT", "punc (", "ident a", "punc )", "number .5", "ident FROM", "ident t"),
    note: "dots: a dot after a parenthesis (rejected either way)",
  },

  // --- Variables and names ---
  {
    sql: "SELECT @ x",
    expect: "accepted",
    digest: "SELECT @? `x`",
    lexer: tokens("ident SELECT", "uservar ", "ident x"),
    note: "variables: a bare `@` is a user variable",
  },
  {
    sql: "SELECT @@global.sql_mode, @@global.`sql_mode`",
    expect: "accepted",
    lexer: tokens("ident SELECT", "sysvar global.sql_mode", "punc ,", "sysvar global.sql_mode"),
    note: "variables: a scoped system variable, backticked or not",
  },
  {
    sql: "SELECT `` FROM t",
    expect: "accepted",
    digest: "SELECT FROM `t`",
    lexer: tokens("ident SELECT", "qident ", "ident FROM", "ident t"),
    note: "names: an empty backticked name",
  },
];
