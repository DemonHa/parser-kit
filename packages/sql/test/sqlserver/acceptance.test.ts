// Holds the SQL Server oracle corpus (oracle-corpus.ts) to the server answers
// pinned in acceptance.golden.json, checks each row's lexer reading under every
// mode it lists, and holds src/sqlserver/server-lists.ts to the reserved words
// pinned in server-lists.golden.json. It needs no server. When a row is added
// or changed, regenerate the goldens with `pnpm oracle:sqlserver` (never with
// a bare `pnpm test -- -u`), then `node scripts/sqlserver-keywords.mjs` if the
// reserved words moved.

import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { render } from "../../../../scripts/sqlserver-keywords.mjs";
import { RESERVED } from "../../src/sqlserver/server-lists";
import { CANDIDATES } from "./keyword-candidates";
import type { GoldenEntry, ServerLists } from "./oracle.test";
import {
  expectOf,
  kindOf,
  lexAll,
  modesOf,
  noteBody,
  ORACLE_MODES,
  ORACLE_ROWS,
  type OracleRow,
  rowKey,
  sentText,
} from "./oracle-corpus";

const read = (name: string) => JSON.parse(readFileSync(new URL(name, import.meta.url), "utf8"));
const GOLDEN: GoldenEntry[] = read("./acceptance.golden.json");
const LISTS: { v2022: ServerLists; v2019: ServerLists } = read("./server-lists.golden.json");
const REGENERATE = "regenerate the golden with `pnpm oracle:sqlserver` (scripts/sqlserver-oracle.mjs)";

const keyOf = (row: OracleRow) => rowKey(kindOf(row), sentText(row), modesOf(row));
const golden = new Map(GOLDEN.map((entry) => [rowKey(entry.kind, entry.sql, entry.modes), entry]));
/** A row's golden entry; throws, naming the script that writes it, when there is none. */
const entryOf = (row: OracleRow): GoldenEntry => {
  const entry = golden.get(keyOf(row));
  if (entry === undefined) throw new Error(`No golden entry for ${JSON.stringify(sentText(row))}: ${REGENERATE}`);
  return entry;
};
const label = (row: OracleRow) => `${row.note} (${JSON.stringify(sentText(row))})`;

describe("the SQL Server oracle corpus", () => {
  it("has sentinels that prove the setup and the classifier", () => {
    const sentinels = ORACLE_ROWS.filter((row) => row.note.startsWith("sentinel:"));
    expect(sentinels.map((row) => row.note)).toEqual([
      "sentinel: a batch is accepted",
      "sentinel: a syntax error is rejected",
      "sentinel: PARSEONLY is on (otherwise a missing table is error 208)",
      "sentinel: check: an undeclared variable (error 137) is invalid, not rejected",
      "sentinel: the mode applies, and the reset before the next mode works",
    ]);
    const answers = sentinels.map((row) => {
      const entry = entryOf(row);
      return [entry.v2022, entry.v2019];
    });
    for (const [v2022, v2019] of answers) expect(v2019, "both servers").toEqual(v2022);
    expect(answers.map(([v2022]) => v2022)).toEqual([
      { DEFAULT: { status: "accepted" } },
      { DEFAULT: { status: "rejected", errors: [102] } },
      { DEFAULT: { status: "accepted" } },
      { DEFAULT: { status: "invalid", errors: [137] } },
      // OFF first, then DEFAULT on the same connection: accepted only if the reset to ON worked.
      { QUOTED_IDENTIFIER_OFF: { status: "rejected", errors: [102] }, DEFAULT: { status: "accepted" } },
    ]);
    expect(modesOf(sentinels[4]!)).toEqual(["QUOTED_IDENTIFIER_OFF", "DEFAULT"]);
  });

  it("has well-formed rows: unique keys and notes, known modes, a reading per mode, no session changes", () => {
    const keys = ORACLE_ROWS.map(keyOf);
    expect(new Set(keys).size).toBe(keys.length);
    const notes = ORACLE_ROWS.map((row) => row.note);
    expect(new Set(notes).size).toBe(notes.length);
    for (const row of ORACLE_ROWS) {
      const modes = modesOf(row);
      expect(new Set(modes).size, label(row)).toBe(modes.length);
      for (const mode of modes) {
        expect(ORACLE_MODES, label(row)).toContain(mode);
        expect(expectOf(row, mode), `${mode}: ${label(row)}`).toBeDefined();
      }
      expect(Object.keys(row.lexer).sort(), label(row)).toEqual([...modes].sort());
      if (typeof row.expect !== "string") expect(Object.keys(row.expect).sort(), label(row)).toEqual([...modes].sort());
      // A row that set PARSEONLY or NOEXEC would change how every later row is answered.
      expect(/\b(PARSEONLY|NOEXEC)\b/i.test(row.sql), label(row)).toBe(false);
    }
  });

  it("matches the golden entry for entry", () => {
    const keys = new Set(ORACLE_ROWS.map(keyOf));
    for (const row of ORACLE_ROWS) entryOf(row);
    for (const entry of GOLDEN) {
      const key = rowKey(entry.kind, entry.sql, entry.modes);
      expect(keys.has(key), `${JSON.stringify(entry.sql)} has no row: ${REGENERATE}`).toBe(true);
    }
  });

  it("fails on a row with no golden entry, naming the script that writes it", () => {
    const row: OracleRow = { sql: "SELECT 'not in the golden'", expect: "accepted", lexer: {}, note: "x" };
    expect(() => entryOf(row)).toThrow(
      `No golden entry for "SELECT 'not in the golden'": regenerate the golden with \`pnpm oracle:sqlserver\``,
    );
  });

  it("agrees with both servers", () => {
    for (const row of ORACLE_ROWS) {
      const entry = entryOf(row);
      for (const mode of modesOf(row)) {
        const v2022 = entry.v2022[mode];
        const v2019 = entry.v2019[mode];
        // A row with an `invalid` answer names the check SQL Server makes.
        if (v2022?.status === "invalid" || v2019?.status === "invalid") {
          expect(noteBody(row).startsWith("check:"), `${mode}, a check: needs a \`check:\` note: ${label(row)}`).toBe(
            true,
          );
        }
        expect(v2022?.status, `2022, ${mode}: ${label(row)}`).toBe(expectOf(row, mode));
        expect(v2019?.status, `2019, ${mode}: ${label(row)}`).toBe(row.v2019?.expect ?? expectOf(row, mode));
        if (row.errors !== undefined) {
          expect(v2022?.errors, `2022, ${mode}, errors: ${label(row)}`).toEqual(row.errors);
          if (row.v2019 === undefined)
            expect(v2019?.errors, `2019, ${mode}, errors: ${label(row)}`).toEqual(row.errors);
        }
      }
    }
  });

  it("is lexed as each row says, under every mode it lists", () => {
    for (const row of ORACLE_ROWS) {
      for (const mode of modesOf(row)) {
        const reading = row.lexer[mode]!;
        if ("error" in reading) expect(() => lexAll(row.sql, mode), `${mode}: ${label(row)}`).toThrow(reading.error);
        else expect(lexAll(row.sql, mode), `${mode}: ${label(row)}`).toEqual(reading.tokens);
      }
    }
  });

  it("is what every `// oracle: <note>` pointer in the tests names", () => {
    const notes = new Set(ORACLE_ROWS.map((row) => row.note));
    const dir = new URL("./", import.meta.url);
    for (const file of readdirSync(dir).filter((name) => name.endsWith(".test.ts"))) {
      const text = readFileSync(new URL(file, dir), "utf8");
      for (const match of text.matchAll(/\/\/ (?:[^\n]*?\. )?oracle: ([^\n]+)/g)) {
        const note = match[1]!.trim();
        if (note.startsWith("<note>")) continue;
        expect(notes.has(note), `${file}: no oracle row has the note ${JSON.stringify(note)}`).toBe(true);
      }
    }
  });
});

describe("the reserved words", () => {
  it("are the probe's answer, the same on both servers, and every one a candidate", () => {
    expect(LISTS.v2019.reserved).toEqual(LISTS.v2022.reserved);
    for (const word of LISTS.v2022.reserved) expect(CANDIDATES).toContain(word);
    expect([...RESERVED].sort(), "stale: run `node scripts/sqlserver-keywords.mjs`").toEqual(LISTS.v2022.reserved);
  });

  it("are what scripts/sqlserver-keywords.mjs writes from the golden", () => {
    const committed = readFileSync(new URL("../../src/sqlserver/server-lists.ts", import.meta.url), "utf8");
    expect(committed, "run `node scripts/sqlserver-keywords.mjs`").toBe(render(LISTS));
  });
});
