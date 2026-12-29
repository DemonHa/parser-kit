// The SQLite lexer against SQLite 3.55.0 itself (the official WASM build, a
// devDependency), over every case in `lexer-cases.ts`. Skipped unless
// SQLITE_ENGINE=1, so `pnpm test` stays engine-free (the build needs Node >= 22):
//
//   SQLITE_ENGINE=1 pnpm exec vitest run packages/sql/test/sqlite/lexer-engine.test.ts
//
// Temporary: L2's oracle (`oracle.test.ts`, both engines, goldens) replaces it,
// and deletes this file in the same PR.
//
// Each case is prepared with `sqlite3_prepare_v3` on a connection with DQS
// off. The engine answers `unrecognized token: "X"` exactly when the lexer
// fails with that message, and then `sqlite3_error_offset` (UTF-8 bytes) is
// the lexer's error start. A misplaced digit separator is SQLite's grammar's
// error, with no offset (-1): there the lexer must lex the case, and
// `separatorError` on one of its number tokens must give the engine's message.

import { createInputStream, ParseError } from "@parser-kit/core";
import { describe, expect, it } from "vitest";
import { createSqliteLexer, separatorError } from "../../src/sqlite/lexer";
import { LEXER_CASES } from "./lexer-cases";

const enabled = process.env.SQLITE_ENGINE === "1";

/** Cases 3.55 refuses and 3.39 reads as a hex number and an alias: the lexer takes 3.39's reading (the union rule). */
const ONLY_339 = new Set(["select 0x1g", "select 0x1_", "select 0x1__2", "select 0x1_0g", "select 0x1g$"]);

/**
 * What the lexer says of `text`: nothing, its error with the start as a UTF-8
 * byte offset, or (offset -1) the separator error of its first number token
 * that has one, once the token after it has been read, as the grammar (L3)
 * will report it.
 */
const lexerVerdict = (text: string): { message: string; offset: number } | null => {
  try {
    const stream = createSqliteLexer().lexer.tokenize(createInputStream(text));
    for (let token = stream.next(); token !== null; token = stream.next()) {
      const separator = token.type === "number" ? separatorError(token.value) : null;
      if (separator === null) continue;
      // SQLite reduces the term, and reports this, after reading one more
      // token: a bad token right after the number is reported first.
      stream.next();
      return { message: separator, offset: -1 };
    }
    return null;
  } catch (e) {
    expect(e).toBeInstanceOf(ParseError);
    const { msg, start } = e as ParseError;
    // Core positions are 1-based rows (split on \n) and 0-based columns in UTF-16 units.
    const lines = text.split("\n");
    const index = lines.slice(0, start.row - 1).reduce((sum, line) => sum + line.length + 1, 0) + start.col;
    return { message: msg, offset: Buffer.byteLength(text.slice(0, index)) };
  }
};

describe.skipIf(!enabled)("the SQLite lexer against SQLite 3.55.0", () => {
  it("fails exactly where the engine's tokenizer does", async () => {
    const { default: init } = await import("@sqlite.org/sqlite-wasm");
    const sqlite3 = await init();
    const { capi, wasm } = sqlite3;
    expect(capi.sqlite3_libversion()).toBe("3.55.0");
    const db = new sqlite3.oo1.DB(":memory:");
    capi.sqlite3_db_config(db.pointer!, capi.SQLITE_DBCONFIG_DQS_DML, 0, 0);
    capi.sqlite3_db_config(db.pointer!, capi.SQLITE_DBCONFIG_DQS_DDL, 0, 0);
    db.exec("create table t(a, b, c)");

    const engineVerdict = (text: string): { message: string; offset: number } | null => {
      const stack = wasm.pstack.pointer;
      try {
        const ppStmt = wasm.pstack.allocPtr() as number;
        const rc = capi.sqlite3_prepare_v3(db.pointer!, text, -1, 0, ppStmt, null);
        const stmt = wasm.peekPtr(ppStmt);
        if (stmt) capi.sqlite3_finalize(stmt);
        if (rc === 0) return null;
        return { message: capi.sqlite3_errmsg(db.pointer!), offset: capi.sqlite3_error_offset(db.pointer!) };
      } finally {
        wasm.pstack.restore(stack);
      }
    };

    const differences: string[] = [];
    let refused = 0;
    for (const text of LEXER_CASES) {
      const engine = engineVerdict(text);
      const lexer = lexerVerdict(text);
      const engineRefuses = engine?.message.startsWith("unrecognized token: ") === true;
      if (engineRefuses) refused++;
      if (ONLY_339.has(text)) {
        if (!engineRefuses || lexer !== null) differences.push(`${JSON.stringify(text)}: not an only-3.39 case`);
        continue;
      }
      const agrees = engineRefuses
        ? lexer !== null && lexer.message === engine.message && (engine.offset === -1 || engine.offset === lexer.offset)
        : lexer === null;
      if (!agrees) {
        differences.push(`${JSON.stringify(text)}: engine ${JSON.stringify(engine)}, lexer ${JSON.stringify(lexer)}`);
      }
    }
    db.close();
    expect(differences).toEqual([]);
    expect(refused).toBeGreaterThan(40);
  });
});
