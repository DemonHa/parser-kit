import { createInputStream, type Lexer, ParseError } from "@parser-kit/core";
import { describe, expect, it } from "vitest";
import { mysql } from "../src/mysql/index";
import { postgres } from "../src/postgres/index";
import { sqlite } from "../src/sqlite/index";
import { sqlserver } from "../src/sqlserver/index";
import { bounded } from "./harness/bounded";
import { CONSTRUCTS, PREFIXES } from "./unterminated-cases";

// Each public lexer read as core's `diagnose` recovery reads it: a croak is
// recorded and reading goes on, trusting the lexer to have moved past what it
// croaked on. A lexer that croaks on every read at the same place hangs any
// grammar with recovery built on it, as MySQL's versioned comments did
// (`mysql/unterminated.test.ts`). Each read loop must end, within a time bound,
// with at most one error per character.

const LEXERS: [string, Lexer<string>][] = [
  ["postgres.lexer", postgres.lexer],
  ["postgres.scriptLexer", postgres.scriptLexer],
  ["mysql.lexer", mysql.lexer],
  ["mysql.scriptLexer", mysql.scriptLexer],
  ["sqlite.lexer", sqlite.lexer],
  ["sqlite.scriptLexer", sqlite.scriptLexer],
  ["sqlserver.lexer", sqlserver.lexer],
  ["sqlserver.scriptLexer", sqlserver.scriptLexer],
];

/** Reads `text` to the end as recovery does, through `peek`, `next` and `eof`; the errors it croaked. */
const readRecovering = (lexer: Lexer<string>, text: string): number => {
  const stream = lexer.tokenize(createInputStream(text));
  let errors = 0;
  for (;;) {
    try {
      if (stream.eof() || stream.peek() === null || stream.next() === null) return errors;
    } catch (error) {
      if (!(error instanceof ParseError)) throw error;
      if (++errors > text.length + 1) return errors;
    }
  }
};

describe("every public lexer moves past each error it croaks", () => {
  for (const [name, lexer] of LEXERS) {
    it(name, () => {
      for (const prefix of PREFIXES) {
        for (const construct of CONSTRUCTS) {
          const text = prefix + construct;
          const { result } = bounded(`${name}(${JSON.stringify(text)})`, () => readRecovering(lexer, text));
          expect(result, `${name}(${JSON.stringify(text)})`).toBeLessThanOrEqual(text.length + 1);
        }
      }
    });
  }
});
