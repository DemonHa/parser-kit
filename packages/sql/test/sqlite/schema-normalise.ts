// The declared normalisation behind the SQLite oracle's schema check (check 3,
// oracle.test.ts): a statement and its printed form must build the same
// schema, but `pragma_table_xinfo` gives a column's declared type and default
// as source text, which printing respaces and recases. So a type is compared
// by its parsed form (words folded and unquoted, sizes as numbers), and a
// default by its value where it has a fixed one (the oracle evaluates
// `SELECT <default>` on the engine) or else by its parsed tree (a word, a
// function call, CURRENT_TIME and the like). schema-normalise.test.ts pins
// this without an engine.

import { createInputStream, stripSpans } from "@parser-kit/core";
import { createSqliteGrammar, type Expr } from "../../src/sqlite/grammar";
import { createSqliteLexer } from "../../src/sqlite/lexer";
import { nameText } from "../../src/sqlite/tokens";

/** A declared type's parsed form: its words, folded and unquoted, and its size as numbers. */
export const normaliseType = (text: string | null): string => {
  if (text === null || text === "") return "";
  const words: string[] = [];
  const size: number[] = [];
  let sign = 1;
  try {
    const stream = createSqliteLexer().parseLexer.tokenize(createInputStream(text));
    for (let token = stream.next(); token !== null; token = stream.next()) {
      if (token.type === "number") {
        size.push(sign * Number(token.value));
        sign = 1;
      } else if (token.type === "op") sign = token.value === "-" ? -1 : 1;
      else if (token.type === "ident" || token.type === "qident" || token.type === "string") {
        words.push(nameText(token).toLowerCase());
      }
    }
  } catch {
    // SQLite keeps a wholly quoted type dequoted (`"a""b"` as a"b), which may not lex: compare it as text.
    return JSON.stringify({ text });
  }
  return JSON.stringify({ words, size });
};

/** Whether a default has one fixed value, so evaluating it compares it: no name, call, CURRENT_* or parameter in it. */
const fixed = (e: Expr): boolean => !JSON.stringify(e).match(/"kind":"(name|call|currentTime|param|raise|inTable)"/);

/**
 * How to compare a column's default (`dflt_value`, source text): `evaluate`
 * where it has one fixed value, else its tree with spans and quotes of
 * keyword case dropped, as JSON. Null for no default.
 */
export const defaultForm = (text: string | null): { evaluate: string } | { tree: string } | null => {
  if (text === null) return null;
  let tree: Expr;
  try {
    tree = createSqliteGrammar().expression.parse(text);
  } catch {
    return { tree: `unparsed: ${text}` };
  }
  return fixed(tree) ? { evaluate: text } : { tree: JSON.stringify(stripSpans(tree)) };
};
