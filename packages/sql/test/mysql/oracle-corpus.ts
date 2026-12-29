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

import { createMysqlGrammar } from "../../src/mysql/grammar";
import { lexFlags, modeKey, modesOfString } from "../../src/mysql/modes";
import { ACCOUNT_ROWS, accountKeywordRows } from "./account-rows";
import { DDL_ROWS, ddlKeywordRows, TRIGGER_ROWS } from "./ddl-rows";
import { DML_ROWS } from "./dml-rows";
import { callKeywordRows, HAND_ROWS, keywordRows } from "./expression-rows";
import { QUERY_ROWS } from "./query-rows";
import { SESSION_ROWS, setVariableKeywordRows } from "./session-rows";
import { columnKeywordRows, TABLE_ROWS } from "./table-rows";

/**
 * What a server answered: `accepted` (the digest parsed it), `rejected` (a
 * syntax error, errno 1064 or 1149 when prepared) or `invalid` (the grammar
 * took it and a check MySQL makes while building its tree refused it; the
 * golden records that check's errno).
 */
export type ServerStatus = "accepted" | "rejected" | "invalid";
/** What this package's parser does with a row. */
export type ParserExpect = "accepted" | "rejected";

interface RowBase {
  /**
   * The sql_modes to run it under, each a comma-separated set of individual
   * mode names, or "DEFAULT" (the default when left out): the explicit default
   * string in scripts/mysql-oracle.json. Every mode of an `sql` row must map to
   * the same lexer flags; every mode of an `expr` or `stmt` row to the same `modeKey`.
   */
  modes?: string[];
  /** Where this package is deliberately laxer than the servers, and why: the statuses are then not checked. */
  lax?: string;
  /** MySQL 8.4's digest under the row's first mode, where the digest is what tells the readings apart. */
  digest?: string;
  /**
   * What the row confirms. Unique: tests point at it with `// oracle: <note>`.
   * A row with an `invalid` answer starts it with `check:` (after an optional
   * `sentinel: `), naming the check MySQL makes.
   */
  note: string;
}

/**
 * A whole statement, read by hand. Rows marked `query` are also held to the statement parser under
 * each of their modes (with `lax`, it must parse).
 */
export interface SqlRow extends RowBase {
  sql: string;
  /** The text is a statement the statement parser reads (a query, or a trigger with a lax body): the parser check applies. */
  query?: true;
  /** What this package's reading of MySQL says MySQL 8.4 does, under every listed mode. */
  expect: ServerStatus;
  /** Where MySQL 8.0 gives the other answer, and why. */
  v80?: { expect: ServerStatus; why: string };
  /** The tool lexer's tokens (`type value`) under the row's flags, or the error it throws. */
  lexer: { tokens: string[] } | { error: RegExp };
}

/**
 * An expression, sent as `SELECT 0, <expr> AS v`: the trailing alias makes the
 * row accepted only when the whole text is one expression, and the leading `0,`
 * keeps it out of the first select-list position, where the server reads
 * select options (SQL_NO_CACHE, DISTINCT, …).
 */
export interface ExprRow extends RowBase {
  expr: string;
  /**
   * What this package's parser does: accepted exactly when either server's
   * grammar took the text (its status is `accepted` or `invalid`).
   */
  expect: ParserExpect;
  /** Where just one server accepts: that one. */
  only?: "8.4" | "8.0";
  /** Optional for `expr` rows: the parser check covers the tokens. */
  lexer?: { tokens: string[] } | { error: RegExp };
}

/** A whole statement the grammar parses, sent exactly as written; `expect` and `only` as for `expr` rows. */
export interface StmtRow extends RowBase {
  stmt: string;
  expect: ParserExpect;
  only?: "8.4" | "8.0";
  lexer?: { tokens: string[] } | { error: RegExp };
}

export type OracleRow = SqlRow | ExprRow | StmtRow;
export type RowKind = "sql" | "expr" | "stmt";

export const modesOf = (row: OracleRow): string[] => row.modes ?? ["DEFAULT"];
export const kindOf = (row: OracleRow): RowKind => ("sql" in row ? "sql" : "expr" in row ? "expr" : "stmt");
/** The text sent to the servers. */
export const sentText = (row: OracleRow): string =>
  "sql" in row ? row.sql : "expr" in row ? `SELECT 0, ${row.expr} AS v` : row.stmt;
/** The text a row's lexer and parser checks read. */
export const sourceText = (row: OracleRow): string => ("sql" in row ? row.sql : "expr" in row ? row.expr : row.stmt);
/** The note without its `sentinel: ` prefix, where a `check:` note is looked for. */
export const noteBody = (row: OracleRow): string => row.note.replace(/^sentinel: /, "");

/** The lexer flags a mode string implies. Throws on an unknown or combined name. */
export const modeFlags = (mode: string) => lexFlags(modesOfString(mode));
/** The parse key a mode string implies. */
export const modeKeyOf = (mode: string) => modeKey(modesOfString(mode));

/** The key a row's golden entry is matched by. */
export const rowKey = (kind: RowKind | "script", sql: string, modes: string[]): string =>
  JSON.stringify([kind, sql, modes]);

const tokens = (...list: string[]) => ({ tokens: list });

const SQL_ROWS: SqlRow[] = [
  // --- Sentinels: they prove the classifier and the setup, and come first. ---
  {
    sql: "SELECT 1",
    query: true,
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
    query: true,
    expect: "accepted",
    lexer: tokens("ident SELECT", "ident x", "ident FROM", "ident t"),
    note: "sentinel: the default database is set (otherwise naming a table is rejected)",
  },
  {
    sql: "SELECT 'a\\'",
    query: true,
    expect: "rejected",
    lexer: { error: /Unterminated string/ },
    note: "sentinel: a backslash escapes the closing quote",
  },
  {
    sql: "SELECT 'a\\'",
    query: true,
    modes: ["NO_BACKSLASH_ESCAPES"],
    expect: "accepted",
    lexer: tokens("ident SELECT", "string a\\"),
    note: "sentinel: the text arrives unescaped and the session mode applies",
  },

  // --- Versioned comments ---
  {
    sql: "SELECT /*!080034 1 */",
    query: true,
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
    query: true,
    expect: "accepted",
    digest: "SELECT ?",
    lexer: tokens("ident SELECT", "vopen /*!000000", "number 1", "vclose */"),
    note: "versioned: a 7th digit is content",
  },
  {
    sql: "SELECT /*!40101 /*+ h */ 7 */",
    query: true,
    expect: "accepted",
    digest: "SELECT ?",
    lexer: tokens("ident SELECT", "vopen /*!40101", "comment /*+ h */", "number 7", "vclose */"),
    note: "versioned: a hint inside is a comment",
  },
  {
    sql: "SELECT /*!40101 a /*!50000 b */ FROM t",
    query: true,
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
    query: true,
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
    query: true,
    expect: "accepted",
    digest: "SELECT `a` `b` FROM `t`",
    lexer: tokens("ident SELECT", "vopen /*!", "ident a", "vnest /*!", "ident b", "vclose */", "ident FROM", "ident t"),
    note: "versioned: a nested bare marker",
  },
  {
    sql: "SELECT /*!40101 a /*!99999 b */ FROM t",
    query: true,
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
    query: true,
    expect: "rejected",
    lexer: { error: /Unterminated versioned comment/ },
    note: "versioned: a line comment inside swallows the `*/`",
  },
  {
    sql: "SELECT 1 /*!40101 -- x\n */, 2",
    query: true,
    expect: "accepted",
    digest: "SELECT ?, ...",
    lexer: tokens("ident SELECT", "number 1", "vopen /*!40101", "comment -- x", "vclose */", "punc ,", "number 2"),
    note: "versioned: a line comment inside ends at the line",
  },

  // --- Operators ---
  {
    sql: "SELECT !!1, ! !1",
    query: true,
    expect: "accepted",
    digest: "SELECT ! ? , ! ! ?",
    lexer: tokens("ident SELECT", "op !!", "number 1", "punc ,", "op !", "op !", "number 1"),
    note: "operators: a touching `!!` is one `!`",
  },
  {
    sql: "SELECT 1 !!= 2",
    query: true,
    expect: "rejected",
    lexer: tokens("ident SELECT", "number 1", "op !!", "op =", "number 2"),
    note: "operators: `!!=` is `!!` and `=`",
  },

  // --- Comments ---
  {
    sql: "SELECT 1 -- a\r, 2",
    query: true,
    expect: "accepted",
    digest: "SELECT ?",
    lexer: tokens("ident SELECT", "number 1", "comment -- a\r, 2"),
    note: "comments: a bare CR doesn't end a line comment",
  },
  {
    sql: "SELECT 1 --\x7f, 2",
    query: true,
    expect: "accepted",
    digest: "SELECT ?",
    lexer: tokens("ident SELECT", "number 1", "comment --\x7f, 2"),
    note: "comments: DEL after `--` starts a comment",
  },
  {
    sql: "SELECT 1--2",
    query: true,
    expect: "accepted",
    digest: "SELECT ? - ?",
    lexer: tokens("ident SELECT", "number 1", "op -", "op -", "number 2"),
    note: "comments: `--` with no space is two minuses",
  },
  {
    sql: "SELECT 1 # x\n, 2",
    query: true,
    expect: "accepted",
    digest: "SELECT ?, ...",
    lexer: tokens("ident SELECT", "number 1", "comment # x", "punc ,", "number 2"),
    note: "comments: `#` runs to the end of the line",
  },

  // --- Strings ---
  // MySQL joins adjacent strings in its grammar (`text_literal`), not its
  // scanner, so its digest keeps two literals, as the lexer's tokens do.
  {
    sql: "SELECT 'a'\n  \"c\"",
    query: true,
    expect: "accepted",
    digest: "SELECT ? ?",
    lexer: tokens("ident SELECT", "string a", "string c"),
    note: "strings: adjacent strings join across a newline",
  },
  {
    sql: "SELECT 'a'\n  \"c\"",
    query: true,
    modes: ["ANSI_QUOTES"],
    expect: "accepted",
    digest: "SELECT ? `c`",
    lexer: tokens("ident SELECT", "string a", "qident c"),
    note: "strings: under ANSI_QUOTES a double-quoted string is a name",
  },
  // The server joins these too; the lexer leaves the join across a comment to the grammar.
  {
    sql: "SELECT 'a' /* c */ 'b'",
    query: true,
    expect: "accepted",
    digest: "SELECT ? ?",
    lexer: tokens("ident SELECT", "string a", "comment /* c */", "string b"),
    note: "strings: adjacent strings join across a comment, in the grammar",
  },

  // --- Numbers and digit-led names ---
  {
    sql: "SELECT 1e, 1ea, 0X01, 0xg, 1abc, 123abc FROM t",
    query: true,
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
    query: true,
    expect: "accepted",
    digest: "SELECT ? `abc` , ? `abc`",
    lexer: tokens("ident SELECT", "number 1e3", "ident abc", "punc ,", "number 1.5", "ident abc"),
    note: "numbers: a number with an exponent or a fraction ends before a name",
  },
  {
    sql: "SELECT 1e3.5",
    query: true,
    expect: "rejected",
    lexer: tokens("ident SELECT", "number 1e3", "number .5"),
    note: "numbers: an exponent ends the number before a fraction",
  },
  {
    sql: "SELECT 0x1.5",
    query: true,
    expect: "rejected",
    lexer: tokens("ident SELECT", "hexstring 1", "number .5"),
    note: "numbers: a hex literal ends before a fraction",
  },
  {
    sql: "SELECT 1.5e",
    query: true,
    expect: "rejected",
    lexer: { error: /Invalid number/ },
    note: "numbers: a fraction and an `e` with no exponent is an error",
  },
  {
    sql: "SELECT 1.ea",
    query: true,
    expect: "rejected",
    lexer: { error: /Invalid number/ },
    note: "numbers: `1.` and an `e` with no exponent is an error",
  },
  {
    sql: "SELECT .5e",
    query: true,
    expect: "rejected",
    lexer: { error: /Invalid number/ },
    note: "numbers: `.5` and an `e` with no exponent is an error",
  },
  {
    sql: "SELECT 1.e3, 1.e+3, .5, 1.",
    query: true,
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
    query: true,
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
    query: true,
    expect: "accepted",
    digest: "SELECT `t` . `x` ? FROM `t`",
    lexer: tokens("ident SELECT", "ident t", "punc .", "ident x", "string 41", "ident FROM", "ident t"),
    note: "dots: a literal prefix after a touching dot is a name",
  },
  {
    sql: "SELECT t.n'a' FROM t",
    query: true,
    expect: "accepted",
    digest: "SELECT `t` . `n` ? FROM `t`",
    lexer: tokens("ident SELECT", "ident t", "punc .", "ident n", "string a", "ident FROM", "ident t"),
    note: "dots: an N prefix after a touching dot is a name",
  },
  {
    sql: "SELECT t .x'41' FROM t",
    query: true,
    expect: "accepted",
    digest: "SELECT `t` . `x` ? FROM `t`",
    lexer: tokens("ident SELECT", "ident t", "punc .", "ident x", "string 41", "ident FROM", "ident t"),
    note: "dots: a literal prefix after any touching dot is a name",
  },
  {
    sql: "SELECT t .5 FROM t",
    query: true,
    expect: "rejected",
    lexer: tokens("ident SELECT", "ident t", "number .5", "ident FROM", "ident t"),
    note: "dots: a dot apart from the name starts a number",
  },
  {
    sql: "SELECT t. 1e3 FROM t",
    query: true,
    expect: "rejected",
    lexer: tokens("ident SELECT", "ident t", "punc .", "number 1e3", "ident FROM", "ident t"),
    note: "dots: a word apart from the dot is a number",
  },
  {
    sql: "SELECT a and .5 FROM t",
    query: true,
    expect: "accepted",
    digest: "SELECT `a` AND ? FROM `t`",
    lexer: tokens("ident SELECT", "ident a", "ident and", "number .5", "ident FROM", "ident t"),
    note: "dots: a dot after a keyword starts a number",
  },
  {
    sql: "SELECT `t`.5 FROM t",
    query: true,
    expect: "rejected",
    lexer: tokens("ident SELECT", "qident t", "number .5", "ident FROM", "ident t"),
    note: "dots: after a quoted name a touching dot starts a number",
  },
  {
    sql: 'SELECT "t".5 FROM t',
    query: true,
    modes: ["ANSI_QUOTES"],
    expect: "rejected",
    lexer: tokens("ident SELECT", "qident t", "number .5", "ident FROM", "ident t"),
    note: "dots: after an ANSI-quoted name a touching dot starts a number",
  },
  {
    sql: "SELECT `t`.1col FROM t",
    query: true,
    expect: "rejected",
    lexer: tokens("ident SELECT", "qident t", "number .1", "ident col", "ident FROM", "ident t"),
    note: "dots: after a quoted name a digit-led word splits into a number and a name",
  },
  {
    sql: "SELECT `t`.x, `t`.`x` FROM t",
    query: true,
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
    query: true,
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
    query: true,
    expect: "rejected",
    lexer: tokens("ident SELECT", "punc (", "ident a", "punc )", "number .5", "ident FROM", "ident t"),
    note: "dots: a dot after a parenthesis (rejected either way)",
  },

  // --- Variables and names ---
  {
    sql: "SELECT @ x",
    query: true,
    expect: "accepted",
    digest: "SELECT @? `x`",
    lexer: tokens("ident SELECT", "uservar ", "ident x"),
    note: "variables: a bare `@` is a user variable",
  },
  {
    sql: "SELECT @@global.sql_mode, @@global.`sql_mode`",
    query: true,
    expect: "accepted",
    lexer: tokens("ident SELECT", "sysvar global.sql_mode", "punc ,", "sysvar global.", "qident sql_mode"),
    note: "variables: a scoped system variable, backticked or not",
  },
  {
    sql: "SELECT `` FROM t",
    query: true,
    expect: "accepted",
    digest: "SELECT FROM `t`",
    lexer: tokens("ident SELECT", "qident ", "ident FROM", "ident t"),
    note: "names: an empty backticked name",
  },
  // A trigger's body is kept as written until M10 reads stored programs: a well nested body the
  // servers refuse as a syntax error parses here (the scan checks the nesting, not the statements).
  {
    sql: "CREATE TRIGGER g BEFORE INSERT ON t FOR EACH ROW SELEC 1",
    query: true,
    expect: "rejected",
    lax: "a trigger body stays as written until M10, which reads stored programs; the scan checks only its nesting",
    lexer: tokens(
      "ident CREATE",
      "ident TRIGGER",
      "ident g",
      "ident BEFORE",
      "ident INSERT",
      "ident ON",
      "ident t",
      "ident FOR",
      "ident EACH",
      "ident ROW",
      "ident SELEC",
      "number 1",
    ),
    note: "trigger body: an unknown statement word",
  },
  {
    sql: "CREATE TRIGGER g BEFORE INSERT ON t FOR EACH ROW BEGIN SET @a = ; END",
    query: true,
    expect: "rejected",
    lax: "a trigger body stays as written until M10, which reads stored programs; the scan checks only its nesting",
    lexer: tokens(
      "ident CREATE",
      "ident TRIGGER",
      "ident g",
      "ident BEFORE",
      "ident INSERT",
      "ident ON",
      "ident t",
      "ident FOR",
      "ident EACH",
      "ident ROW",
      "ident BEGIN",
      "ident SET",
      "uservar a",
      "op =",
      "punc ;",
      "ident END",
    ),
    note: "trigger body: a statement missing its value, in a block",
  },
  {
    sql: "CREATE TRIGGER g BEFORE INSERT ON t FOR EACH ROW SET",
    query: true,
    expect: "rejected",
    lax: "a trigger body stays as written until M10, which reads stored programs; the scan checks only its nesting",
    lexer: tokens(
      "ident CREATE",
      "ident TRIGGER",
      "ident g",
      "ident BEFORE",
      "ident INSERT",
      "ident ON",
      "ident t",
      "ident FOR",
      "ident EACH",
      "ident ROW",
      "ident SET",
    ),
    note: "trigger body: SET alone",
  },
  {
    sql: "CREATE TRIGGER g BEFORE INSERT ON t FOR EACH ROW BEGIN NOT ATOMIC; END",
    query: true,
    expect: "rejected",
    lax: "a trigger body stays as written until M10, which reads stored programs; the scan checks only its nesting",
    lexer: tokens(
      "ident CREATE",
      "ident TRIGGER",
      "ident g",
      "ident BEFORE",
      "ident INSERT",
      "ident ON",
      "ident t",
      "ident FOR",
      "ident EACH",
      "ident ROW",
      "ident BEGIN",
      "ident NOT",
      "ident ATOMIC",
      "punc ;",
      "ident END",
    ),
    note: "trigger body: BEGIN NOT ATOMIC",
  },
];

/** How the default-mode parser reads a lone word: a name, something else, or not at all. */
const readWord = (word: string): "name" | "other" | "rejected" => {
  try {
    return createMysqlGrammar().expression.parse(word).kind === "name" ? "name" : "other";
  } catch {
    return "rejected";
  }
};

/** Whether the default-mode parser reads a text as one expression. */
const parsesExpr = (text: string): boolean => {
  try {
    createMysqlGrammar().expression.parse(text);
    return true;
  } catch {
    return false;
  }
};

export const ORACLE_ROWS: OracleRow[] = [
  ...SQL_ROWS,
  ...HAND_ROWS,
  ...keywordRows(readWord),
  ...callKeywordRows(parsesExpr),
  ...TABLE_ROWS,
  ...columnKeywordRows(),
  ...QUERY_ROWS,
  ...DML_ROWS,
  ...SESSION_ROWS,
  ...setVariableKeywordRows(),
  ...DDL_ROWS,
  ...ddlKeywordRows(),
  ...TRIGGER_ROWS,
  ...ACCOUNT_ROWS,
  ...accountKeywordRows(),
];
