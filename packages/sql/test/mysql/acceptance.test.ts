// Holds the MySQL oracle corpus (oracle-corpus.ts) to the server answers pinned
// in acceptance.golden.json, and checks each row's lexer reading. It needs no
// server. When a row is added or changed, regenerate the golden with
// `pnpm oracle:mysql` (never with a bare `pnpm test -- -u`).

import { readFileSync } from "node:fs";
import { createInputStream, type Token } from "@parser-kit/core";
import { describe, expect, it } from "vitest";
import { createMysqlLexer, type MysqlTokenType } from "../../src/mysql/lexer";
import type { GoldenEntry } from "./oracle.test";
import { modeFlags, modesOf, ORACLE_ROWS, type OracleRow, rowKey } from "./oracle-corpus";

const GOLDEN: GoldenEntry[] = JSON.parse(readFileSync(new URL("./acceptance.golden.json", import.meta.url), "utf8"));
const REGENERATE = "regenerate the golden with `pnpm oracle:mysql`";

const golden = new Map(GOLDEN.map((entry) => [rowKey(entry.sql, entry.modes), entry]));
const entryOf = (row: OracleRow): GoldenEntry => {
  const entry = golden.get(rowKey(row.sql, modesOf(row)));
  if (entry === undefined) throw new Error(`No golden entry for ${JSON.stringify(row.sql)}: ${REGENERATE}`);
  return entry;
};
const label = (row: OracleRow) => `${row.note} (${JSON.stringify(row.sql)})`;

const lexAll = (sql: string, row: OracleRow): string[] => {
  const stream = createMysqlLexer(modeFlags(modesOf(row)[0]!)).lexer.tokenize(createInputStream(sql));
  const out: string[] = [];
  for (let token: Token<MysqlTokenType> | null = stream.next(); token !== null; token = stream.next()) {
    out.push(`${token.type} ${token.value}`);
  }
  return out;
};

describe("the MySQL oracle corpus", () => {
  it("has sentinels that prove the classifier and the setup", () => {
    const sentinels = ORACLE_ROWS.filter((row) => row.note.startsWith("sentinel:"));
    expect(sentinels.length).toBe(5);
    for (const row of sentinels) {
      const entry = entryOf(row);
      for (const mode of modesOf(row)) {
        expect(entry.v84[mode]?.status, label(row)).toBe(row.expect);
        expect(entry.v80[mode]?.status, label(row)).toBe(row.expect);
      }
    }
  });

  it("has rows with unique keys and notes, valid modes, and one flag pair each", () => {
    const keys = ORACLE_ROWS.map((row) => rowKey(row.sql, modesOf(row)));
    expect(new Set(keys).size).toBe(keys.length);
    const notes = ORACLE_ROWS.map((row) => row.note);
    expect(new Set(notes).size).toBe(notes.length);
    for (const row of ORACLE_ROWS) {
      const flags = modesOf(row).map((mode) => JSON.stringify(modeFlags(mode)));
      expect(new Set(flags).size, label(row)).toBe(1);
    }
  });

  it("matches the golden entry for entry", () => {
    const keys = new Set(ORACLE_ROWS.map((row) => rowKey(row.sql, modesOf(row))));
    for (const row of ORACLE_ROWS) entryOf(row);
    for (const entry of GOLDEN) {
      expect(keys.has(rowKey(entry.sql, entry.modes)), `${JSON.stringify(entry.sql)} has no row: ${REGENERATE}`).toBe(
        true,
      );
    }
  });

  it("agrees with both servers, except where a row is laxer on purpose", () => {
    for (const row of ORACLE_ROWS) {
      const entry = entryOf(row);
      const modes = modesOf(row);
      if (row.digest !== undefined) expect(entry.v84[modes[0]!]?.digest, label(row)).toBe(row.digest);
      if (row.lax !== undefined) continue;
      for (const mode of modes) {
        expect(entry.v84[mode]?.status, `8.4, ${mode}: ${label(row)}`).toBe(row.expect);
        expect(entry.v80[mode]?.status, `8.0, ${mode}: ${label(row)}`).toBe(row.v80?.expect ?? row.expect);
      }
    }
  });

  it("is lexed as each row says", () => {
    for (const row of ORACLE_ROWS) {
      if ("error" in row.lexer) expect(() => lexAll(row.sql, row), label(row)).toThrow(row.lexer.error);
      else expect(lexAll(row.sql, row), label(row)).toEqual(row.lexer.tokens);
    }
  });
});
