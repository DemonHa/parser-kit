import type { ScriptItem, Stmt } from "../src/postgres/ast";
import { type FormatOptions, postgres, type StringifyOptions } from "../src/postgres/index";
import type { SqlTokenType } from "../src/postgres/lexer";
import type { DialectUnderTest } from "./harness/dialect";

// PostgreSQL as the runners in `harness/` see it. Imports nothing from the
// other test modules, so any of them may import it.

// Token types whose span starts where the token does. A quoted token's span
// covers its body only, so no comment is put right before one.
export const PLAIN: ReadonlySet<SqlTokenType> = new Set(["ident", "number", "op", "punc", "param"]);

export const pg: DialectUnderTest<Stmt, ScriptItem, StringifyOptions, FormatOptions, SqlTokenType> = {
  ...postgres,
  name: "PostgreSQL",
  plain: PLAIN,
  // A trailing `COPY … FROM STDIN` with neither `;` nor rows has `data`
  // undefined; `format`, like `stringifyScript`, gives it an empty block.
  normaliseScriptItem: (item) =>
    item.kind === "copy" && item.data === undefined && item.direction === "from" && item.location.kind === "stdin"
      ? { ...item, data: "" }
      : item,
};
