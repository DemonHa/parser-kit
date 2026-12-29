// Holds the SQL Server oracle corpus (oracle-corpus.ts) to the server answers
// pinned in acceptance.golden.json, checks each row's lexer reading under every
// mode it lists, and holds src/sqlserver/server-lists.ts to the reserved words
// pinned in server-lists.golden.json. It needs no server. When a row is added
// or changed, regenerate the goldens with `pnpm oracle:sqlserver` (never with
// a bare `pnpm test -- -u`), then `node scripts/sqlserver-keywords.mjs` if the
// reserved words moved.

import { readdirSync, readFileSync } from "node:fs";
import { ParseError } from "@parser-kit/core";
import { describe, expect, it } from "vitest";
import { render } from "../../../../scripts/sqlserver-keywords.mjs";
import { createSqlserverGrammar } from "../../src/sqlserver/grammar";
import { LineTable, splitter } from "../../src/sqlserver/script";
import { RESERVED } from "../../src/sqlserver/server-lists";
import { CANDIDATES } from "./keyword-candidates";
import type { Answer, GoldenEntry, ServerLists } from "./oracle.test";
import {
  expectOf,
  kindOf,
  lexAll,
  modesOf,
  noteBody,
  ORACLE_MODES,
  ORACLE_ROWS,
  type OracleMode,
  type OracleRow,
  parsedText,
  rowKey,
  type ScriptRow,
  type SqlRow,
  sentText,
  sessionChange,
} from "./oracle-corpus";

type ParsedRow = Exclude<OracleRow, SqlRow | ScriptRow>;
const isSql = (row: OracleRow): row is SqlRow => "sql" in row;
const isScript = (row: OracleRow): row is ScriptRow => "script" in row;

/**
 * What the parser does with each batch of a script that sqlcmd sends (not an
 * empty one): rejected when `diagnoseScript` reports an error inside it; and
 * the row of the line the splitter refuses, like sqlcmd.
 */
export const parserBatches = (script: string): { batches: ("accepted" | "rejected")[]; clientError?: number } => {
  const lines = new LineTable(script);
  const split = splitter(script, lines);
  const slices: { start: number; end: number }[] = [];
  let clientError: number | undefined;
  for (;;) {
    try {
      const slice = split.next();
      if (slice === null) break;
      if (slice.end > slice.start) slices.push(slice);
    } catch (error) {
      if (!(error instanceof ParseError)) throw error;
      clientError = error.start.row;
      break;
    }
  }
  const { errors } = createSqlserverGrammar().script.diagnose(script);
  const at = errors.filter((e) => !/^sqlcmd /.test(e.msg)).map((e) => lines.offset(e.start));
  const batches = slices.map((s) => (at.some((o) => o >= s.start && o <= s.end) ? "rejected" : "accepted"));
  return { batches, ...(clientError !== undefined && { clientError }) };
};
/** A row's note names the check SQL Server makes: `check: …`, after an optional `<area>: ` or `sentinel: `. */
const namesCheck = (row: OracleRow) => /^(?:[^:]+: )?check:/.test(noteBody(row));

/**
 * What the union rule says about a parsed row under one mode, or the reasons
 * it breaks: the parser accepts when either server accepted, refuses when both
 * rejected, and otherwise (an `invalid` answer, none accepted) does what
 * `parserCheck` says; `strict` and `lax` are the escapes, one per direction.
 * `only` names the one server whose grammar takes the text, and `errors` /
 * `errors2019` the numbers each server that didn't accept reports.
 */
export const unionProblems = (row: ParsedRow, v2022: Answer | undefined, v2019: Answer | undefined): string[] => {
  const problems: string[] = [];
  if (v2022 === undefined || v2019 === undefined) return ["no answer from a server"];
  const statuses = [v2022.status, v2019.status];
  let parser: "accepted" | "rejected";
  if (statuses.includes("accepted")) parser = row.strict !== undefined ? "rejected" : "accepted";
  else if (statuses.every((s) => s === "rejected")) parser = row.lax !== undefined ? "accepted" : "rejected";
  else parser = row.parserCheck ? "rejected" : "accepted";
  if (row.expect !== parser) problems.push(`the parser should have ${parser} it, the row says ${row.expect}`);
  if (statuses.includes("invalid") && !namesCheck(row)) problems.push("an `invalid` answer needs a `check:` note");
  if (row.parserCheck && (statuses.includes("accepted") || !statuses.includes("invalid"))) {
    problems.push("`parserCheck` is only for an `invalid` answer that no server accepted");
  }
  if (row.parserCheck && row.errors === undefined) problems.push("a `parserCheck` row pins its `errors`");
  if (row.lax !== undefined && "stmt" in row) problems.push("`lax` is never on a `stmt` row");
  const took = statuses.map((s) => s !== "rejected");
  const only = took[0] && !took[1] ? "2022" : took[1] && !took[0] ? "2019" : undefined;
  if (row.only !== only) problems.push(`\`only\` should be ${only ?? "absent"}, the row says ${row.only ?? "absent"}`);
  if (
    v2022.status !== "accepted" &&
    row.errors !== undefined &&
    JSON.stringify(v2022.errors) !== JSON.stringify(row.errors)
  ) {
    problems.push(`2022 reported ${JSON.stringify(v2022.errors)}, the row says ${JSON.stringify(row.errors)}`);
  }
  const errors2019 = row.errors2019 ?? row.errors;
  if (
    v2019.status !== "accepted" &&
    errors2019 !== undefined &&
    JSON.stringify(v2019.errors) !== JSON.stringify(errors2019)
  ) {
    problems.push(`2019 reported ${JSON.stringify(v2019.errors)}, the row says ${JSON.stringify(errors2019)}`);
  }
  return problems;
};

/** Whether this package's parser reads a parsed row's text, through the row's root, under `mode`. */
const parserReads = (row: ParsedRow, mode: OracleMode): boolean => {
  const grammar = createSqlserverGrammar(mode === "DEFAULT" ? [] : [mode]);
  const root = "expr" in row ? grammar.expression : "cond" in row ? grammar.condition : grammar.statements;
  try {
    root.parse(parsedText(row));
    return true;
  } catch {
    return false;
  }
};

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
  it("has sentinels that prove the sqlcmd path", () => {
    const sentinels = ORACLE_ROWS.filter((row) => row.note.startsWith("sentinel:") && isScript(row));
    expect(sentinels.map((row) => row.note)).toEqual([
      "sentinel: sqlcmd: two batches are found and accepted",
      "sentinel: sqlcmd: a syntax error is rejected in its own batch",
      "sentinel: sqlcmd: PARSEONLY is on (otherwise 208)",
      "sentinel: sqlcmd: -I sets QUOTED_IDENTIFIER ON",
    ]);
    const answers = sentinels.map((row) => entryOf(row).scripts!);
    for (const { v2022, v2019 } of answers) expect(v2019, "both servers").toEqual(v2022);
    expect(answers.map(({ v2022 }) => v2022)).toEqual([
      { batches: [{ status: "accepted" }, { status: "accepted" }] },
      { batches: [{ status: "rejected", errors: [102] }, { status: "accepted" }] },
      { batches: [{ status: "accepted" }] },
      { batches: [{ status: "accepted" }] },
    ]);
  });

  it("has sentinels that prove the setup and the classifier", () => {
    const sentinels = ORACLE_ROWS.filter((row) => row.note.startsWith("sentinel:") && !isScript(row));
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
      if (isScript(row)) {
        expect(sessionChange(row), label(row)).toBeUndefined();
        continue;
      }
      const modes = modesOf(row);
      expect(new Set(modes).size, label(row)).toBe(modes.length);
      for (const mode of modes) {
        expect(ORACLE_MODES, label(row)).toContain(mode);
        expect(expectOf(row, mode), `${mode}: ${label(row)}`).toBeDefined();
      }
      if (isSql(row)) {
        expect(Object.keys(row.lexer).sort(), label(row)).toEqual([...modes].sort());
        if (typeof row.expect !== "string") {
          expect(Object.keys(row.expect).sort(), label(row)).toEqual([...modes].sort());
        }
      }
      // A row that set PARSEONLY or NOEXEC would change how every later row is answered.
      expect(sessionChange(row), label(row)).toBeUndefined();
    }
  });

  it("refuses rows that change the oracle session", () => {
    const stmt = (text: string): OracleRow => ({ stmt: text, expect: "accepted", note: "x" });
    const script = (text: string): OracleRow => ({ script: text, batches: [], note: "x" });
    for (const word of ["PARSEONLY", "NOEXEC", "FMTONLY", "SHOWPLAN_XML", "FIPS_FLAGGER", "OFFSETS"]) {
      expect(sessionChange(stmt(`SET ${word} ON`)), word).toBe(`set ${word}`);
      expect(sessionChange(script(`SET ${word} ON`)), word).toBe(`set ${word}`);
    }
    for (const word of ["QUOTED_IDENTIFIER", "ANSI_DEFAULTS"]) {
      expect(sessionChange(stmt(`SET ${word} OFF`)), word).toBe(`set ${word}`);
      expect(sessionChange(script(`SET ${word} OFF`)), word).toBeUndefined();
    }
    expect(sessionChange(stmt("USE tempdb"))).toBe("use a database other than master");
    expect(sessionChange(stmt("USE [master]"))).toBeUndefined();
    expect(sessionChange(script("SELECT 1\nexit\n"))).toBe("hold a sqlcmd command line (exit)");
    expect(sessionChange(script("SELECT 1\n:setvar x 1\n"))).toBe("hold a sqlcmd command line (:setvar x 1)");
    expect(sessionChange(script("SELECT 1\nGO 3\n"))).toBe("send a batch more than twice (GO 3)");
    expect(sessionChange(script("SELECT 1\nGO 2\n"))).toBeUndefined();
  });

  it("gives table and object rows setups that set no session state, and exemptions that name their reason", () => {
    // Of the table rows, only FILESTREAM is parse-only on SQL Server on Linux (the dialect plan's spike, T0b):
    // every other snapshot exemption is an error the servers give when they build the table, named by its
    // number. T8's object rows may also be parse-only, never run (`parseOnly`): a reason, not an answer.
    for (const row of ORACLE_ROWS) {
      if (!("stmt" in row)) continue;
      for (const batch of [row.setup ?? []].flat()) {
        expect(/\b(PARSEONLY|NOEXEC)\b/i.test(batch), `a setup sets PARSEONLY or NOEXEC: ${label(row)}`).toBe(false);
      }
      if (row.parseOnly !== undefined) {
        expect(row.parseOnly.trim().length, `an empty parseOnly reason: ${label(row)}`).toBeGreaterThan(5);
      }
      const reasons = typeof row.snapshot === "string" ? [row.snapshot] : Object.values(row.snapshot ?? {});
      for (const reason of reasons) {
        expect(reason.trim().length, `an empty snapshot reason: ${label(row)}`).toBeGreaterThan(5);
        if (reason === "FILESTREAM") {
          expect(/FILESTREAM/i.test(row.stmt), `a FILESTREAM exemption on a row without it: ${label(row)}`).toBe(true);
        } else {
          expect(reason, `an exemption starts with the servers' error number: ${label(row)}`).toMatch(
            /^\d+( and \d+)*: /,
          );
        }
      }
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
      if (isScript(row)) {
        const answers = entry.scripts;
        expect(answers, `no script answers: ${label(row)}`).toBeDefined();
        for (const [server, answer] of [
          ["2022", answers!.v2022],
          ["2019", answers!.v2019],
        ] as const) {
          expect(answer.batches.length, `${server}, batches sent: ${label(row)}`).toBe(row.batches.length);
          expect(answer.clientError, `${server}, refused line: ${label(row)}`).toBe(row.clientError);
        }
        for (const [i, batch] of row.batches.entries()) {
          const asRow = {
            ...batch,
            stmt: "",
            note: batch.check !== undefined ? `check: ${batch.check}` : row.note,
          } as ParsedRow;
          expect(
            unionProblems(asRow, answers!.v2022.batches[i], answers!.v2019.batches[i]),
            `batch ${i + 1}: ${label(row)}`,
          ).toEqual([]);
        }
        continue;
      }
      if (!isSql(row)) {
        for (const mode of modesOf(row)) {
          expect(unionProblems(row, entry.v2022[mode], entry.v2019[mode]), `${mode}: ${label(row)}`).toEqual([]);
        }
        continue;
      }
      for (const mode of modesOf(row)) {
        const v2022 = entry.v2022[mode];
        const v2019 = entry.v2019[mode];
        // A row with an `invalid` answer names the check SQL Server makes.
        if (v2022?.status === "invalid" || v2019?.status === "invalid") {
          expect(namesCheck(row), `${mode}, a check: needs a \`check:\` note: ${label(row)}`).toBe(true);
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

  it("holds the union rule's checks to fixture rows that break them", () => {
    const row = (more: Partial<ParsedRow>): ParsedRow =>
      ({ expr: "1", expect: "accepted", note: "x", ...more }) as ParsedRow;
    const ok: Answer = { status: "accepted" };
    const rejected: Answer = { status: "rejected", errors: [102] };
    const invalid: Answer = { status: "invalid", errors: [195] };
    expect(unionProblems(row({ expect: "rejected" }), ok, ok)).toEqual([
      "the parser should have accepted it, the row says rejected",
    ]);
    expect(unionProblems(row({}), rejected, rejected)).toEqual([
      "the parser should have rejected it, the row says accepted",
    ]);
    expect(unionProblems(row({ note: "x: check: 195" }), ok, rejected)).toEqual([
      "`only` should be 2022, the row says absent",
    ]);
    expect(unionProblems(row({ note: "check: 195", expect: "rejected" }), invalid, invalid)).toEqual([
      "the parser should have accepted it, the row says rejected",
    ]);
    expect(
      unionProblems(row({ note: "x", parserCheck: true, errors: [195], expect: "rejected" }), invalid, invalid),
    ).toEqual(["an `invalid` answer needs a `check:` note"]);
    expect(unionProblems(row({ note: "check: x", parserCheck: true, expect: "rejected" }), invalid, invalid)).toEqual([
      "a `parserCheck` row pins its `errors`",
    ]);
    expect(unionProblems(row({ errors: [156] }), invalid, invalid)).toEqual([
      "an `invalid` answer needs a `check:` note",
      "2022 reported [195], the row says [156]",
      "2019 reported [195], the row says [156]",
    ]);
    expect(unionProblems(row({ expect: "rejected", strict: "why" }), ok, ok)).toEqual([]);
    expect(unionProblems(row({ lax: "why" }), rejected, rejected)).toEqual([]);
  });

  it("is read by the parser as each row says, under every mode it lists", () => {
    for (const row of ORACLE_ROWS) {
      if (isSql(row)) continue;
      if (isScript(row)) {
        expect(parserBatches(row.script), label(row)).toEqual({
          batches: row.batches.map((b) => b.expect),
          ...(row.clientError !== undefined && { clientError: row.clientError }),
        });
        continue;
      }
      for (const mode of modesOf(row)) {
        expect(parserReads(row, mode), `${mode}: ${label(row)}`).toBe(row.expect === "accepted");
      }
    }
  });

  it("is lexed as each row says, under every mode it lists", () => {
    for (const row of ORACLE_ROWS) {
      if (!isSql(row)) continue;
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
