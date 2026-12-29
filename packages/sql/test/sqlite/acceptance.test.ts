// Holds the SQLite oracle corpus (oracle-corpus.ts) to the engines' answers
// pinned in acceptance.golden.json, holds the lexer to them, and holds
// src/sqlite/engine-lists.ts to engine-lists.golden.json. It loads no engine.
// When a row is added or changed, regenerate the goldens with
// `pnpm oracle:sqlite --update` (never with a bare `pnpm test -- -u`), then
// `node scripts/sqlite-keywords.mjs` if the engine lists moved.

import { readFileSync } from "node:fs";
import { createInputStream, ParseError } from "@parser-kit/core";
import { describe, expect, it } from "vitest";
import { render } from "../../../../scripts/sqlite-keywords.mjs";
import { KEYWORDS, REFUSED } from "../../src/sqlite/engine-lists";
import { createSqliteLexer, separatorError } from "../../src/sqlite/lexer";
import { LEXER_CASES } from "./lexer-cases";
import type { EngineLists } from "./oracle.test";
import {
  classify,
  ENGINES,
  type EngineName,
  NOTE_PREFIX,
  parsed,
  type Refusal,
  type Status,
  statementKind,
} from "./oracle-classes";
import {
  type Answer,
  entryOf,
  FIXTURE_NAMES,
  type GoldenEntry,
  kindOf,
  LEX_EXTRA_CASES,
  type LexRow,
  ORACLE_ROWS,
  type OracleRow,
  REGENERATE,
  rowKey,
  type SqlRow,
  textOf,
} from "./oracle-corpus";

const read = (name: string) => JSON.parse(readFileSync(new URL(name, import.meta.url), "utf8"));
const GOLDEN: GoldenEntry[] = read("./acceptance.golden.json");
const LISTS: EngineLists = read("./engine-lists.golden.json");
const golden = new Map(GOLDEN.map((entry) => [rowKey(entry.kind, entry.sql), entry]));

const label = (row: OracleRow) => `${row.note} (${JSON.stringify(textOf(row))})`;
const sqlRows = ORACLE_ROWS.filter((row): row is SqlRow => "sql" in row);
const lexRows = ORACLE_ROWS.filter((row): row is LexRow => "lex" in row);

/** The statement an answer came from, and its kind. */
const failingKind = (sql: string, answer: Answer) =>
  statementKind(
    Buffer.from(sql)
      .subarray(answer.at ?? 0)
      .toString(),
  );

/** What the class rules say about an answer: the classes its message may take, or why the row is wrong. */
const classesOf = (engine: EngineName, sql: string, answer: Answer) =>
  answer.message === undefined ? undefined : classify(engine, failingKind(sql, answer), answer.message);

/** The class a row resolves an ambiguous message to, for `engine`. */
const resolutionOf = (row: OracleRow, engine: EngineName): Status | undefined =>
  "sql" in row ? (engine === "3.39" ? (row.v339?.expect ?? row.expect) : row.expect) : row.classes?.[engine];

/**
 * Why a row's answer from `engine` is ill-formed, or null. Every refusal's
 * message must be in oracle-classes.ts with that class; an ambiguous one must
 * be resolved by the row to one of its classes; and the note must carry the
 * prefix the class needs (with the check's name for a `check`).
 */
export const answerProblem = (row: OracleRow, engine: EngineName, answer: Answer): string | null => {
  if (answer.status === "accepted") return answer.message === undefined ? null : "accepted with a message";
  const found = classesOf(engine, textOf(row), answer);
  if (found === undefined) return `no rule in oracle-classes.ts for ${JSON.stringify(answer.message)}`;
  if (!found.classes.includes(answer.status as Refusal)) {
    return `${answer.status} isn't a class of ${JSON.stringify(answer.message)} (${found.classes.join(", ")})`;
  }
  if (found.classes.length > 1 && resolutionOf(row, engine) !== answer.status) {
    return `${JSON.stringify(answer.message)} is ambiguous (${found.classes.join(" or ")}): the row must resolve it`;
  }
  const prefix = NOTE_PREFIX[answer.status];
  if (prefix !== undefined) {
    const wanted = answer.status === "check" ? `${prefix}${found.check}` : prefix;
    if (!row.note.startsWith(wanted))
      return `a ${answer.status} answer needs a note starting ${JSON.stringify(wanted)}`;
  }
  return null;
};

/**
 * What the lexer says of `text`: null when it reads it all, its error with the
 * start as a UTF-8 byte offset, or (offset -1) the separator error of its
 * first number token that has one, as the grammar (L3) will report it, once
 * the token after it has been read.
 */
const lexerVerdict = (text: string): { message: string; offset: number } | null => {
  try {
    const stream = createSqliteLexer().lexer.tokenize(createInputStream(text));
    for (let token = stream.next(); token !== null; token = stream.next()) {
      const separator = token.type === "number" ? separatorError(token.value) : null;
      if (separator === null) continue;
      // SQLite reduces the term, and reports this, after reading one more token: a bad token right after it comes first.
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

/** Whether an engine read a row's whole text: every statement, the failing one (if any) `invalid` and last. */
const readAll = (sql: string, answer: Answer): boolean => {
  if (answer.status === "accepted") return true;
  if (answer.status !== "invalid") return false;
  const rest = Buffer.from(sql)
    .subarray(answer.at ?? 0)
    .toString();
  // The failing statement is the last when nothing but a `;`, blanks and comments follows its first `;`.
  return !/;[\s;]*(?:(?:--[^\n]*\n?|\/\*[\s\S]*?\*\/)[\s;]*)*\S/.test(rest.replace(/'[^']*'/g, "''"));
};

describe("the SQLite oracle corpus", () => {
  it("has sentinels that prove the setup and the classifier", () => {
    const sentinels = sqlRows.filter((row) => row.note.includes("sentinel:"));
    expect(sentinels.length).toBe(19);
    // Every class appears among the sentinels, on each engine.
    for (const engine of ENGINES) {
      const statuses = new Set(sentinels.map((row) => entryOf(row, golden)[engine].status));
      expect([...statuses].sort(), engine).toEqual(["accepted", "check", "invalid", "limit", "rejected", "stopped"]);
    }
  });

  it("every row has a golden entry and every entry a row", () => {
    for (const row of ORACLE_ROWS) entryOf(row, golden);
    const keys = new Set(ORACLE_ROWS.map((row) => rowKey(kindOf(row), textOf(row))));
    for (const entry of GOLDEN) {
      expect(keys.has(rowKey(entry.kind, entry.sql)), `${JSON.stringify(entry.sql)} has no row: ${REGENERATE}`).toBe(
        true,
      );
    }
  });

  it("names the regeneration script when a row has no golden entry", () => {
    const row: SqlRow = { sql: "select 'not in the golden'", expect: "accepted", note: "made up" };
    expect(() => entryOf(row, golden)).toThrow(
      "No golden entry for \"select 'not in the golden'\": regenerate the goldens with `pnpm oracle:sqlite --update`",
    );
  });

  it("has well-formed rows: unique keys and notes, a lex row per lexer case, and the extras on real cases", () => {
    const keys = ORACLE_ROWS.map((row) => rowKey(kindOf(row), textOf(row)));
    expect(new Set(keys).size).toBe(keys.length);
    const notes = ORACLE_ROWS.map((row) => row.note);
    expect(new Set(notes).size).toBe(notes.length);
    expect(lexRows.map((row) => row.lex)).toEqual(LEXER_CASES);
    for (const text of LEX_EXTRA_CASES) expect(LEXER_CASES, text).toContain(text);
  });

  it("classes every answer by the rules, with the note its class needs", () => {
    const problems: string[] = [];
    for (const row of ORACLE_ROWS) {
      const entry = entryOf(row, golden);
      for (const engine of ENGINES) {
        const problem = answerProblem(row, engine, entry[engine]);
        if (problem !== null) problems.push(`${engine}: ${problem}: ${label(row)}`);
      }
    }
    expect(problems).toEqual([]);
  });

  it("refuses an ambiguous answer the row doesn't resolve, or resolves outside its classes", () => {
    const answer: Answer = { status: "check", message: "variable number must be between ?1 and ?32766", statements: 0 };
    const lex = (extra: Partial<LexRow>): LexRow => ({
      lex: "select ?0",
      note: "parse-check: variable number; x",
      ...extra,
    });
    expect(answerProblem(lex({ classes: { "3.55": "check" } }), "3.55", answer)).toBeNull();
    expect(answerProblem(lex({}), "3.55", answer)).toMatch(/is ambiguous/);
    expect(answerProblem(lex({ classes: { "3.55": "check" } }), "3.39", answer)).toMatch(/is ambiguous/);
    // A class the message can't take.
    expect(answerProblem(lex({ classes: { "3.55": "stopped" } }), "3.55", { ...answer, status: "stopped" })).toMatch(
      /isn't a class of/,
    );
    // The note must name the check.
    expect(answerProblem(lex({ classes: { "3.55": "check" }, note: "parse-check: frame" }), "3.55", answer)).toMatch(
      /needs a note starting "parse-check: variable number"/,
    );
    // An `sql` row resolves it with `expect`, and `v339` for 3.39.
    const sql: SqlRow = { sql: "select ?32767", expect: "limit", note: "lax: limit; x" };
    const limit: Answer = { ...answer, status: "limit" };
    expect(answerProblem(sql, "3.55", limit)).toBeNull();
    expect(answerProblem(sql, "3.39", limit)).toBeNull();
    expect(answerProblem({ ...sql, v339: { expect: "check", why: "x" } }, "3.39", limit)).toMatch(/is ambiguous/);
    // An unlisted message.
    expect(answerProblem(sql, "3.55", { status: "invalid", message: "something new", statements: 0 })).toMatch(
      /no rule in oracle-classes.ts/,
    );
  });

  it("matches each `sql` row's expected answers", () => {
    for (const row of sqlRows) {
      const entry = entryOf(row, golden);
      expect(entry["3.55"].status, `3.55: ${label(row)}`).toBe(row.expect);
      expect(entry["3.39"].status, `3.39: ${label(row)}`).toBe(row.v339?.expect ?? row.expect);
      // An accepted `sql` row is one statement.
      for (const engine of ENGINES) {
        if (entry[engine].status === "accepted") expect(entry[engine].statements, `${engine}: ${label(row)}`).toBe(1);
      }
    }
  });

  it("creates no fixture name, except on purpose (`stopped:`)", () => {
    expect([...FIXTURE_NAMES].sort()).toEqual(["at", "aux", "ft", "log", "t", "ti", "tr", "u", "v"]);
    for (const row of ORACLE_ROWS) {
      if (row.note.startsWith("stopped: ")) continue;
      const created =
        /^\s*create\s+(?:temp\w*\s+|unique\s+|virtual\s+)*(?:table|index|view|trigger)\s+(?:if\s+not\s+exists\s+)?(?:\w+\.)?["`[]?(\w+)/i.exec(
          textOf(row),
        )?.[1];
      if (created !== undefined) expect(FIXTURE_NAMES.has(created.toLowerCase()), label(row)).toBe(false);
    }
  });
});

describe("the SQLite lexer against the engines", () => {
  it("fails exactly where the engines' tokenizer does, and reads all of what they parse", () => {
    const differences: string[] = [];
    let refused = 0;
    for (const row of lexRows) {
      const entry = entryOf(row, golden);
      const [v355, v339] = [entry["3.55"], entry["3.39"]];
      // An `invalid` statement before others means the engine never read the rest.
      for (const engine of ENGINES) {
        const answer = entry[engine];
        if (answer.status === "invalid" && !readAll(row.lex, answer)) {
          differences.push(`${engine}: an invalid statement hides the rest: ${label(row)}`);
        }
      }
      // The union rule: the lexer reads what either engine parsed; `only` names the one engine, from parsed against refused alone.
      const took = (answer: Answer) => readAll(row.lex, answer) && parsed(answer.status);
      const only = took(v355) === took(v339) ? undefined : took(v355) ? "3.55" : "3.39";
      if (only !== row.only) differences.push(`only should be ${only ?? "absent"}: ${label(row)}`);
      const lexer = lexerVerdict(row.lex);
      if (took(v355) || took(v339)) {
        if (lexer !== null)
          differences.push(`the engines parse it, the lexer says ${JSON.stringify(lexer)}: ${label(row)}`);
        continue;
      }
      if (v355.message?.startsWith("unrecognized token: ")) {
        refused++;
        const agrees =
          lexer !== null && lexer.message === v355.message && (v355.offset === -1 || v355.offset === lexer.offset);
        if (!agrees) {
          differences.push(
            `the engine says ${JSON.stringify({ message: v355.message, offset: v355.offset })}, the lexer ${JSON.stringify(lexer)}: ${label(row)}`,
          );
        }
      } else if (lexer !== null) {
        // A grammar error (or a check): the tokenizer took every token, so the lexer must too.
        differences.push(
          `the engine's tokenizer took it (${v355.message}), the lexer says ${JSON.stringify(lexer)}: ${label(row)}`,
        );
      }
    }
    expect(differences).toEqual([]);
    // L1's floor: the corpus keeps its tokenizer refusals.
    expect(refused).toBeGreaterThan(40);
  });
});

describe("the SQLite engine lists", () => {
  it("are what the engines answered: 147 keywords, 58 refused as a column name and 70 as a bare alias on each", () => {
    expect([...KEYWORDS]).toEqual(LISTS.keywords);
    for (const [position, engines] of Object.entries(LISTS.refused)) {
      for (const [engine, list] of Object.entries(engines)) {
        expect([...REFUSED[position as keyof typeof REFUSED][engine as EngineName]], `${position} ${engine}`).toEqual(
          list,
        );
      }
    }
    expect(LISTS.keywords).toHaveLength(147);
    for (const engine of ENGINES) {
      expect(LISTS.refused.column[engine], engine).toHaveLength(58);
      expect(LISTS.refused.alias[engine], engine).toHaveLength(70);
    }
  });

  it("are what scripts/sqlite-keywords.mjs writes from the golden", () => {
    const committed = readFileSync(new URL("../../src/sqlite/engine-lists.ts", import.meta.url), "utf8");
    expect(committed, "stale: run `node scripts/sqlite-keywords.mjs`").toBe(render(LISTS));
  });
});
