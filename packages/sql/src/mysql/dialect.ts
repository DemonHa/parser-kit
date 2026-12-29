// The parse-only MySQL dialect objects, one per mode set, built lazily. Not an
// entry point: `parser.ts` (`@parser-kit/sql/mysql/parser`) exports the
// default one, and `index.ts` (`@parser-kit/sql/mysql`) builds the full objects
// over these, so the two entries share their parsing methods.
//
// Nothing is built at import or when an object is made: each method builds its
// grammar, script reader or lexer on first use (the factories memoise them per
// mode set), so importing an entry costs nothing and an unused mode set costs
// one small object.

import type { InputStream, Lexer } from "@parser-kit/core";
import type { Diagnosis } from "../dialect";
import { createMysqlGrammar } from "./grammar";
import { createMysqlLexer, type MysqlTokenType } from "./lexer";
import { lexFlags, type MysqlSqlMode, modeKey, parsingModes } from "./modes";
import { createMysqlScript, createMysqlScriptLexer, type ScriptItem } from "./script";
import type { Stmt } from "./tables";

/**
 * The MySQL dialect's parsing half, for one sql_mode: parse SQL or whole
 * mysql client scripts into a typed AST. The methods are plain functions (no
 * `this`), so they can be detached.
 */
export interface MysqlParser {
  /** Parse SQL as the server receives it: statements separated by `;`. Throws the first `ParseError`. */
  readonly parse: (sql: string) => Stmt[];
  /** Parse SQL as the server receives it, recovering at each `;`. */
  readonly diagnose: (sql: string) => Diagnosis<Stmt[]>;
  /**
   * Parse a script as the mysql client runs it, mysqldump output included:
   * split as the client splits it (DELIMITER, `\g`, `\G` and its other
   * commands, as `clientCommand` items), each query parsed as the server
   * reads it. Throws the first `ParseError`.
   */
  readonly parseScript: (text: string) => ScriptItem[];
  /** `parseScript`, recovering: each query stops at its first error, as the server stops there, and the next goes on. */
  readonly diagnoseScript: (text: string) => Diagnosis<ScriptItem[]>;
  /**
   * Tokenizes SQL, comments and versioned-comment markers included, names as
   * written, for highlighters and formatters.
   */
  readonly lexer: Lexer<MysqlTokenType>;
  /** `lexer` plus the mysql client's commands (`clientcmd` tokens) and statement delimiters (`delimiter` tokens). */
  readonly scriptLexer: Lexer<MysqlTokenType>;
  /**
   * This dialect for another sql_mode: a list of individual mode names, as
   * `SET sql_mode = …` takes them. It sets the mode rather than adding to this
   * object's. Five names change parsing (ANSI_QUOTES, HIGH_NOT_PRECEDENCE,
   * IGNORE_SPACE, NO_BACKSLASH_ESCAPES, PIPES_AS_CONCAT); the others are
   * accepted and change nothing. Throws on an unknown or combined name
   * (ANSI, TRADITIONAL). The objects are kept, one per set of parsing modes.
   */
  readonly withMode: (modes: readonly MysqlSqlMode[]) => MysqlParser;
}

/** A lexer built on first use. */
const lazyLexer = (build: () => Lexer<MysqlTokenType>): Lexer<MysqlTokenType> => {
  let built: Lexer<MysqlTokenType> | undefined;
  const lexer = (): Lexer<MysqlTokenType> => {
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

const parsers = new Map<string, MysqlParser>();

/** The parse-only object for a list of sql_mode names: one per set of parsing modes. */
export const parserFor = (names: readonly string[]): MysqlParser => {
  const key = modeKey(names);
  let parser = parsers.get(key);
  if (parser === undefined) {
    const modes = parsingModes(names);
    const flags = lexFlags(modes);
    let grammar: ReturnType<typeof createMysqlGrammar> | undefined;
    let script: ReturnType<typeof createMysqlScript> | undefined;
    const statements = () => {
      grammar ??= createMysqlGrammar(modes);
      return grammar.statements;
    };
    const reader = () => {
      script ??= createMysqlScript(modes);
      return script;
    };
    parser = Object.freeze({
      parse: (sql: string) => statements().parse(sql),
      diagnose: (sql: string) => statements().diagnose(sql),
      parseScript: (text: string) => reader().parseScript(text),
      diagnoseScript: (text: string) => reader().diagnoseScript(text),
      lexer: lazyLexer(() => createMysqlLexer(flags).lexer),
      scriptLexer: lazyLexer(() => createMysqlScriptLexer(flags)),
      withMode: (next: readonly MysqlSqlMode[]) => parserFor(next),
    });
    parsers.set(key, parser);
  }
  return parser;
};
