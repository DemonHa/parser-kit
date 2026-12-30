// The parse-only SQL Server dialect objects, one per mode set, built lazily.
// Not an entry point: `parser.ts` (`@parser-kit/sql/sqlserver/parser`) exports
// the default one, and `index.ts` (`@parser-kit/sql/sqlserver`) builds the full
// objects over these, so the two entries share their parsing methods.
//
// Nothing is built at import or when an object is made: each method builds its
// grammar or lexer on first use (the factories memoise them per mode set), so
// importing an entry costs nothing and an unused mode set costs one small
// object.

import type { InputStream, Lexer } from "@parser-kit/core";
import type { Diagnosis } from "../dialect";
import { createSqlserverGrammar, type Stmt } from "./grammar";
import { createSqlserverLexer, type SqlserverTokenType } from "./lexer";
import { lexFlags, modeKey, parsingModes, type SqlserverMode } from "./modes";
import type { ScriptItem } from "./script";

/**
 * The SQL Server dialect's parsing half, for one QUOTED_IDENTIFIER setting:
 * parse T-SQL or whole sqlcmd scripts into a typed AST. The methods are plain
 * functions (no `this`), so they can be detached.
 */
export interface SqlServerParser {
  /**
   * Parse one batch as the server receives it: statements separated by `;` or
   * by the next statement's first word (T-SQL needs no `;`). A
   * `SET QUOTED_IDENTIFIER` switches how the rest of the batch reads `"…"`, as
   * the server does. Throws the first `ParseError`.
   */
  readonly parse: (sql: string) => Stmt[];
  /** `parse`, recovering at each `;` and at the next statement's first word. */
  readonly diagnose: (sql: string) => Diagnosis<Stmt[]>;
  /**
   * Parse a script as sqlcmd and SSMS run it: split into batches at `GO`
   * lines (`GO n` keeps its count), each batch parsed as `parse` does, with
   * `SET QUOTED_IDENTIFIER` carried from batch to batch. sqlcmd's `:` commands
   * are refused. Throws the first `ParseError`.
   */
  readonly parseScript: (text: string) => ScriptItem[];
  /**
   * `parseScript`, recovering in each batch as `diagnose` does, and at each `GO` line. A sqlcmd command line is
   * reported and skipped (`reset` also drops the pending batch); `exit` and `quit` end the script, as in sqlcmd.
   */
  readonly diagnoseScript: (text: string) => Diagnosis<ScriptItem[]>;
  /** Tokenizes one batch, comments included (`comment` tokens), names as written, for highlighters and formatters. */
  readonly lexer: Lexer<SqlserverTokenType>;
  /** `lexer` over a whole script, with `GO` lines as `go` tokens. */
  readonly scriptLexer: Lexer<SqlserverTokenType>;
  /**
   * This dialect for another QUOTED_IDENTIFIER setting: `[]` for ON (the
   * default, as SSMS and most drivers connect) or `["QUOTED_IDENTIFIER_OFF"]`,
   * where `"…"` is a string. It sets the modes rather than adding to this
   * object's. Throws on an unknown name. The objects are kept, one per setting.
   */
  readonly withMode: (modes: readonly SqlserverMode[]) => SqlServerParser;
}

/** A lexer built on first use. */
const lazyLexer = (build: () => Lexer<SqlserverTokenType>): Lexer<SqlserverTokenType> => {
  let built: Lexer<SqlserverTokenType> | undefined;
  const lexer = (): Lexer<SqlserverTokenType> => {
    built ??= build();
    return built;
  };
  return Object.freeze({
    tokenize: (input: InputStream) => lexer().tokenize(input),
    get labels() {
      return lexer().labels;
    },
  });
};

const parsers = new Map<string, SqlServerParser>();

/** The parse-only object for a list of mode names: one per QUOTED_IDENTIFIER setting. */
export const parserFor = (names: readonly string[]): SqlServerParser => {
  const key = modeKey(names);
  let parser = parsers.get(key);
  if (parser === undefined) {
    const modes = parsingModes(names);
    const flags = lexFlags(modes);
    let built: ReturnType<typeof createSqlserverGrammar> | undefined;
    const grammar = () => {
      built ??= createSqlserverGrammar(modes);
      return built;
    };
    parser = Object.freeze({
      parse: (sql: string) => grammar().statements.parse(sql),
      diagnose: (sql: string) => grammar().statements.diagnose(sql),
      parseScript: (text: string) => grammar().script.parse(text),
      diagnoseScript: (text: string) => grammar().script.diagnose(text),
      lexer: lazyLexer(() => createSqlserverLexer(flags).lexer),
      scriptLexer: lazyLexer(() => createSqlserverLexer(flags).scriptLexer),
      withMode: (next: readonly SqlserverMode[]) => parserFor(next),
    });
    parsers.set(key, parser);
  }
  return parser;
};
