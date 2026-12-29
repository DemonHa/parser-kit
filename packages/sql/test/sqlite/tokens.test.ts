// The token helpers in src/sqlite/tokens.ts, which the grammar's rule files
// use from L3 on: word, punctuation and operator tests on the parse stream,
// and a name token's text as written.

import { createInputStream, type Token } from "@parser-kit/core";
import { describe, expect, it } from "vitest";
import { createSqliteLexer, type SqliteTokenType } from "../../src/sqlite/lexer";
import { isOp, isPunc, isWord, nameText } from "../../src/sqlite/tokens";

const tokens = (sql: string): Token<SqliteTokenType>[] => {
  const stream = createSqliteLexer().parseLexer.tokenize(createInputStream(sql));
  const out: Token<SqliteTokenType>[] = [];
  for (let token = stream.next(); token !== null; token = stream.next()) out.push(token);
  return out;
};

describe("the SQLite token helpers", () => {
  it("match folded words, punctuation and operators by type", () => {
    const [select, quoted, dot, op] = tokens('SELECT "select" . ||');
    expect(isWord(select!, "from", "select")).toBe(true);
    // A quoted name is never a keyword.
    expect(isWord(quoted!, "select")).toBe(false);
    expect(isPunc(dot!, ".")).toBe(true);
    expect(isOp(dot!, ".")).toBe(false);
    expect(isOp(op!, "||")).toBe(true);
    expect(isWord(null, "select")).toBe(false);
  });

  it("give a name's text as written: an unquoted one unfolded, a quoted one unquoted", () => {
    expect(tokens('MyCol "My""Col" [My Col] `x`').map(nameText)).toEqual(["MyCol", 'My"Col', "My Col", "x"]);
  });
});
