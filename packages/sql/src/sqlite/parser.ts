import type { InputStream, Lexer } from "@parser-kit/core";
import type { Diagnosis } from "../dialect";
import type { ScriptItem, Stmt } from "./ast";
import { createSqliteGrammar } from "./grammar";
import { createSqliteLexer, type SqliteTokenType } from "./lexer";
import { complete } from "./script";

// The `@parser-kit/sql/sqlite/parser` entry point: the SQLite dialect without
// its printer, for bundles that only parse. Its `sqlite` object has every
// method of the full one (`@parser-kit/sql/sqlite`) but `stringify`,
// `stringifyScript` and `format`, and the same AST types. The full object is
// built from this one, so the two share their parsing methods. Nothing is
// built until a method is first called (the grammar and lexers are memoised
// factories).

export type { Diagnosis } from "../dialect";
export type * from "./ast";
export type { SqliteTokenType } from "./lexer";

/**
 * The SQLite dialect's parsing half: parse SQL or whole sqlite3 CLI scripts
 * into a typed AST. The methods are plain functions (no `this`), so they can
 * be detached.
 */
export interface SqliteParser {
  /** Parse SQL as SQLite reads it: statements separated by `;`. Throws the first `ParseError`. */
  readonly parse: (sql: string) => Stmt[];
  /**
   * Parse SQL as SQLite reads it, recovering: each failed statement reports
   * its first error, and reading resumes after the statement's end as
   * `sqlite3_complete` finds it (for a trigger, the `;` after its END).
   */
  readonly diagnose: (sql: string) => Diagnosis<Stmt[]>;
  /**
   * Parse a sqlite3 CLI script, `.dump` output included: statements, the
   * CLI's dot-command lines (`dotCommand` items, kept as written) and its `#`
   * lines (comments). A statement the CLI would run in pieces (a line it
   * reads as complete inside it) is refused. Throws the first `ParseError`.
   */
  readonly parseScript: (text: string) => ScriptItem[];
  /** `parseScript`, recovering after each failed statement as `diagnose` does, and at each dot-command. */
  readonly diagnoseScript: (text: string) => Diagnosis<ScriptItem[]>;
  /**
   * Whether `text` ends a complete statement, as SQLite's `sqlite3_complete`
   * says (the sqlite3 CLI's test): a `;` outside quotes and comments, and for
   * CREATE TRIGGER the `;` after its END. Empty or blank text is not complete.
   */
  readonly complete: (text: string) => boolean;
  /**
   * Tokenizes SQL, comments included (`comment` tokens), names as written,
   * for highlighters and formatters.
   */
  readonly lexer: Lexer<SqliteTokenType>;
  /** `lexer` plus the CLI's dot-command lines (`dotcommand` tokens) and `#` lines (`comment` tokens). */
  readonly scriptLexer: Lexer<SqliteTokenType>;
}

/** A lexer built on first use. */
const lazyLexer = (pick: () => Lexer<SqliteTokenType>): Lexer<SqliteTokenType> =>
  Object.freeze({
    tokenize: (input: InputStream) => pick().tokenize(input),
    get labels() {
      return pick().labels;
    },
  });

/** SQLite 3.55 (and what 3.39 accepts), parse-only. */
export const sqlite: SqliteParser = /* @__PURE__ */ Object.freeze({
  parse: (sql: string) => createSqliteGrammar().statements.parse(sql),
  diagnose: (sql: string) => createSqliteGrammar().statementsDiagnosis.diagnose(sql),
  parseScript: (text: string) => createSqliteGrammar().script.parse(text),
  diagnoseScript: (text: string) => createSqliteGrammar().script.diagnose(text),
  complete: (text: string) => complete(text),
  lexer: lazyLexer(() => createSqliteLexer().lexer),
  scriptLexer: lazyLexer(() => createSqliteLexer().scriptLexer),
});
