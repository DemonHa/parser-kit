// Holds the SQLite oracle corpus (oracle-corpus.ts) to the engines' answers
// pinned in acceptance.golden.json, holds the lexer to them, and holds
// src/sqlite/engine-lists.ts to engine-lists.golden.json. It loads no engine.
// When a row is added or changed, regenerate the goldens with
// `pnpm oracle:sqlite --update` (never with a bare `pnpm test -- -u`), then
// `node scripts/sqlite-keywords.mjs` if the engine lists moved.

import { readdirSync, readFileSync } from "node:fs";
import { createInputStream, ParseError } from "@parser-kit/core";
import { describe, expect, it } from "vitest";
import { render } from "../../../../scripts/sqlite-keywords.mjs";
import { isDmlStmt } from "../../src/sqlite/dml";
import { KEYWORDS, REFUSED } from "../../src/sqlite/engine-lists";
import { createSqliteGrammar } from "../../src/sqlite/grammar";
import { createSqliteLexer, separatorError } from "../../src/sqlite/lexer";
import { complete, scanScript } from "../../src/sqlite/script";
import { LEXER_CASES } from "./lexer-cases";
import type { EngineLists } from "./oracle.test";
import {
  classify,
  ENGINES,
  type EngineName,
  NOTE_PREFIX,
  parsed,
  type Refusal,
  readAll,
  type Status,
  statementKind,
} from "./oracle-classes";
import {
  type Answer,
  EXPR_PREFIX,
  type ExprRow,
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
  SPLIT_ROWS,
  type SplitEntry,
  type SqlRow,
  type StmtRow,
  splitKey,
  textOf,
} from "./oracle-corpus";

const read = (name: string) => JSON.parse(readFileSync(new URL(name, import.meta.url), "utf8"));
const ALL_ENTRIES: (GoldenEntry | SplitEntry)[] = read("./acceptance.golden.json");
const isSplit = (entry: GoldenEntry | SplitEntry): entry is SplitEntry =>
  entry.kind === "script" || entry.kind === "dump";
const GOLDEN: GoldenEntry[] = ALL_ENTRIES.filter((entry): entry is GoldenEntry => !isSplit(entry));
const SPLITS = new Map(ALL_ENTRIES.filter(isSplit).map((entry) => [rowKey(entry.kind, entry.sql), entry]));
const LISTS: EngineLists = read("./engine-lists.golden.json");
const golden = new Map(GOLDEN.map((entry) => [rowKey(entry.kind, entry.sql), entry]));

const label = (row: OracleRow) => `${row.note} (${JSON.stringify(textOf(row))})`;
const sqlRows = ORACLE_ROWS.filter((row): row is SqlRow => "sql" in row);
const lexRows = ORACLE_ROWS.filter((row): row is LexRow => "lex" in row);
const exprRows = ORACLE_ROWS.filter((row): row is ExprRow => "expr" in row);
const stmtRows = ORACLE_ROWS.filter((row): row is StmtRow => "stmt" in row);

/** A core position (1-based rows split on \n, 0-based UTF-16 columns) as a UTF-8 byte offset into `text`. */
const byteOffset = (text: string, position: { row: number; col: number }): number => {
  const lines = text.split("\n");
  const index = lines.slice(0, position.row - 1).reduce((sum, line) => sum + line.length + 1, 0) + position.col;
  return Buffer.byteLength(text.slice(0, index));
};

/** What the expression parser says of `expr`: null when it parses, else its error. */
const parserVerdict = (expr: string): { message: string; offset: number } | null => {
  try {
    createSqliteGrammar().expression.parse(expr);
    return null;
  } catch (e) {
    expect(e).toBeInstanceOf(ParseError);
    const { msg, start } = e as ParseError;
    return { message: msg, offset: byteOffset(expr, start) };
  }
};

/** What the statements parser says of `text`: null when it parses, else its error. */
const statementVerdict = (text: string): { message: string; offset: number } | null => {
  try {
    createSqliteGrammar().statements.parse(text);
    return null;
  } catch (e) {
    expect(e).toBeInstanceOf(ParseError);
    const { msg, start } = e as ParseError;
    return { message: msg, offset: byteOffset(text, start) };
  }
};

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
 * first number token that has one, as the grammar reports it, once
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
    return { message: msg, offset: byteOffset(text, start) };
  }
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
    for (const row of SPLIT_ROWS) expect(SPLITS.has(splitKey(row)), `${row.note}: ${REGENERATE}`).toBe(true);
    const keys = new Set([...ORACLE_ROWS.map((row) => rowKey(kindOf(row), textOf(row))), ...SPLIT_ROWS.map(splitKey)]);
    // The script and dump entries come after every other.
    const firstSplit = ALL_ENTRIES.findIndex(isSplit);
    expect(ALL_ENTRIES.slice(firstSplit).every(isSplit)).toBe(true);
    for (const entry of ALL_ENTRIES) {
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

  it("creates no fixture name, except on purpose (`stopped:`, or refused before the name counts)", () => {
    expect([...FIXTURE_NAMES].sort()).toEqual(["at", "aux", "ft", "log", "t", "ti", "tr", "u", "v"]);
    for (const row of ORACLE_ROWS) {
      if (row.note.startsWith("stopped: ")) continue;
      // A row both engines refuse in the grammar or a check creates nothing: it shows a check fires first.
      const entry = entryOf(row, golden);
      if (ENGINES.every((e) => entry[e].status === "rejected" || entry[e].status === "check")) continue;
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

describe("the SQLite expression grammar against the engines", () => {
  it("parses what either engine's grammar took, and only that, with `only` naming the one engine", () => {
    const differences: string[] = [];
    for (const row of exprRows) {
      const entry = entryOf(row, golden);
      const took = (answer: Answer) => parsed(answer.status);
      const lax =
        row.note.startsWith("lax: limit") && ENGINES.every((e) => took(entry[e]) || entry[e].status === "limit");
      const union = took(entry["3.55"]) || took(entry["3.39"]) || lax ? "accepted" : "rejected";
      if (union !== row.expect) differences.push(`the engines say ${union}: ${label(row)}`);
      const only = took(entry["3.55"]) === took(entry["3.39"]) ? undefined : took(entry["3.55"]) ? "3.55" : "3.39";
      if (only !== row.only) differences.push(`only should be ${only ?? "absent"}: ${label(row)}`);
      const verdict = parserVerdict(row.expr);
      const status = verdict === null ? "accepted" : "rejected";
      if (status !== row.expect)
        differences.push(`the parser says ${JSON.stringify(verdict ?? status)}: ${label(row)}`);
    }
    expect(differences).toEqual([]);
    expect(exprRows.length).toBeGreaterThan(400);
  });

  it("fails as 3.55 does: its message where it isn't a plain syntax error, and at its offset", () => {
    const differences: string[] = [];
    for (const row of exprRows) {
      const answer = entryOf(row, golden)["3.55"];
      const verdict = parserVerdict(row.expr);
      if (verdict === null || parsed(answer.status) || answer.status === "limit") continue;
      const message = answer.message!;
      // `near "#1"` is the grammar's `#` check (expression.test.ts), whose message the parser mirrors.
      const syntax =
        (/^near ".*": syntax error$/s.test(message) && !/^near "#\d/.test(message)) || message === "incomplete input";
      if (
        syntax ? !(verdict.message === message || verdict.message.startsWith("Expected ")) : verdict.message !== message
      ) {
        differences.push(
          `the engine says ${JSON.stringify(message)}, the parser ${JSON.stringify(verdict)}: ${label(row)}`,
        );
        continue;
      }
      if (row.offset !== undefined || answer.offset === -1) continue;
      // An offset past the expression is the appended `AS`: the parser fails at the end of its input.
      const length = Buffer.byteLength(row.expr);
      const at = Math.min(answer.offset! - EXPR_PREFIX, length);
      if (verdict.offset !== at) {
        differences.push(`the engine fails at byte ${at}, the parser at ${verdict.offset}: ${label(row)}`);
      }
    }
    expect(differences).toEqual([]);
  });

  it("is what every `// oracle: <note>` pointer in the tests names", () => {
    const notes = new Set(ORACLE_ROWS.map((row) => row.note));
    const dir = new URL("./", import.meta.url);
    let pointers = 0;
    for (const file of readdirSync(dir).filter((name) => name.endsWith(".test.ts"))) {
      const text = readFileSync(new URL(file, dir), "utf8");
      for (const match of text.matchAll(/\/\/ oracle: ([^\n]+)/g)) {
        const note = match[1]!.trim();
        if (note.startsWith("<note>")) continue;
        pointers++;
        expect(notes.has(note), `${file}: no oracle row has the note ${JSON.stringify(note)}`).toBe(true);
      }
    }
    expect(pointers).toBeGreaterThan(20);
  });

  it("has rows whose statements end where the expression does: no open block comment at the end", () => {
    for (const row of exprRows) expect(/\/\*(?![\s\S]*\*\/)/.test(row.expr), label(row)).toBe(false);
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

/** The statements the oracle steps (check 3's CREATE TABLE … AS, L6's effect and trigger checks), EXPLAIN looked through. */
const STEPPED = new Set(["createTableAs", "insert", "update", "delete", "createTrigger"]);

/**
 * Whether `text` holds a statement the oracle steps with a CTE, anywhere in its
 * tree (subqueries, IN and EXISTS, VALUES rows, SET values, FROM, upserts,
 * trigger body steps), whose query has no LIMIT. Walked without recursion.
 */
const unboundedSteps = (text: string): boolean =>
  createSqliteGrammar()
    .statements.parse(text)
    .map((stmt) => (stmt.kind === "explain" ? stmt.stmt : stmt))
    .some((stmt) => {
      if (!STEPPED.has(stmt.kind)) return false;
      const todo: unknown[] = [stmt];
      while (todo.length > 0) {
        const node = todo.pop();
        if (node === null || typeof node !== "object") continue;
        if (Array.isArray(node)) {
          todo.push(...node);
          continue;
        }
        const ctes = (node as { with?: { ctes: { query: { limit?: unknown } }[] } }).with?.ctes;
        if (ctes?.some((c) => c.query.limit === undefined)) return true;
        for (const [key, child] of Object.entries(node)) if (key !== "span") todo.push(child);
      }
      return false;
    });

/** Whether a statement is L6's DML or a trigger, EXPLAIN looked through. */
const isDmlRow = (text: string): boolean =>
  createSqliteGrammar()
    .statements.parse(text)
    .some((stmt) => isDmlStmt(stmt.kind === "explain" ? stmt.stmt : stmt));

describe("the SQLite statement grammar (DDL and queries) against the engines", () => {
  // An engine that stopped partway (a name check) read too little to say: the union rule counts only the
  // others, and a row both stopped on keeps its hand-written `expect`.
  const said = (answer: Answer) => answer.status !== "stopped";
  const took = (answer: Answer) => parsed(answer.status);

  it("parses what either engine's grammar took, and only that, with `only` naming the one engine", () => {
    const differences: string[] = [];
    for (const row of stmtRows) {
      const entry = entryOf(row, golden);
      const speaking = ENGINES.filter((e) => said(entry[e]));
      if (speaking.length < 2 && !row.note.startsWith("stopped: ")) {
        differences.push(`an engine stopped, so the row needs a "stopped: " note: ${label(row)}`);
      }
      if (speaking.length > 0) {
        const union = speaking.some((e) => took(entry[e])) ? "accepted" : "rejected";
        if (union !== row.expect) differences.push(`the engines say ${union}: ${label(row)}`);
        const only =
          speaking.length < 2 || took(entry["3.55"]) === took(entry["3.39"])
            ? undefined
            : took(entry["3.55"])
              ? "3.55"
              : "3.39";
        if (only !== row.only) differences.push(`only should be ${only ?? "absent"}: ${label(row)}`);
      }
      const verdict = statementVerdict(row.stmt);
      const status = verdict === null ? "accepted" : "rejected";
      if (status !== row.expect)
        differences.push(`the parser says ${JSON.stringify(verdict ?? status)}: ${label(row)}`);
    }
    expect(differences).toEqual([]);
    // L4's DDL rows and L5's query rows: a rows file left out of ORACLE_ROWS fails here.
    expect(stmtRows.length).toBeGreaterThan(1700);
  });

  // Check 3 runs CREATE TABLE … AS rows, which steps their query, and L6's effect and trigger checks run DML and
  // fire triggers: every CTE anywhere in one must stop (a CTE that names itself recurses, RECURSIVE or not), so
  // each carries a LIMIT.
  it("has rows the oracle steps whose every CTE carries a LIMIT", () => {
    const loop = "with c(x) as (select 1 union all select x+1 from c)";
    expect(unboundedSteps(`create table z as ${loop} select * from c`)).toBe(true);
    expect(unboundedSteps("create table z as with c(x) as (select 1 limit 1) select * from c")).toBe(false);
    expect(unboundedSteps(`create table z as select * from (${loop} select * from c)`)).toBe(true);
    expect(unboundedSteps(`update t set a = (${loop} select x from c)`)).toBe(true);
    expect(unboundedSteps(`insert into t ${loop} select x, x, x from c`)).toBe(true);
    expect(unboundedSteps(`${loop} delete from t`)).toBe(true);
    expect(unboundedSteps(`create trigger z after insert on t begin ${loop} select * from c; end`)).toBe(true);
    expect(unboundedSteps(`explain create trigger z after insert on t begin ${loop} select * from c; end`)).toBe(true);
    expect(unboundedSteps(`${loop} select * from c`)).toBe(false);
    expect(unboundedSteps("select 1")).toBe(false);
    const unbounded = stmtRows.filter((row) => row.expect === "accepted" && unboundedSteps(row.stmt)).map(label);
    expect(unbounded).toEqual([]);
  });

  // L6's effect and trigger checks run each DML or trigger row alone on the fixture tables.
  it("has DML and trigger rows of one statement each", () => {
    expect(isDmlRow("delete from t")).toBe(true);
    expect(isDmlRow("explain create trigger z after insert on t begin select 1; end")).toBe(true);
    expect(isDmlRow("select 1")).toBe(false);
    const parse = (text: string) => createSqliteGrammar().statements.parse(text);
    const mixed = stmtRows
      .filter((row) => row.expect === "accepted" && isDmlRow(row.stmt) && parse(row.stmt).length !== 1)
      .map(label);
    expect(mixed).toEqual([]);
  });

  it("fails as 3.55 does: its message where it isn't a plain syntax error, and at its offset", () => {
    const differences: string[] = [];
    for (const row of stmtRows) {
      const answer = entryOf(row, golden)["3.55"];
      const verdict = statementVerdict(row.stmt);
      if (verdict === null || parsed(answer.status) || answer.status === "limit" || answer.status === "stopped") {
        continue;
      }
      const message = answer.message!;
      const syntax = /^near ".*": syntax error$/s.test(message) || message === "incomplete input";
      if (
        syntax ? !(verdict.message === message || verdict.message.startsWith("Expected ")) : verdict.message !== message
      ) {
        differences.push(
          `the engine says ${JSON.stringify(message)}, the parser ${JSON.stringify(verdict)}: ${label(row)}`,
        );
        continue;
      }
      if (row.offset !== undefined || answer.offset === -1) continue;
      if (verdict.offset !== answer.offset) {
        differences.push(`the engine fails at byte ${answer.offset}, the parser at ${verdict.offset}: ${label(row)}`);
      }
    }
    expect(differences).toEqual([]);
  });
});

// L8: the `script` rows, split by SQLite 3.55 itself (prepare's tail, else `sqlite3_complete`) and
// prepared statement by statement (oracle.test.ts), against `complete`,
// `scanScript` and the `script` root.
describe("SQLite scripts against the engines", () => {
  const scripts = SPLIT_ROWS.flatMap((row) => ("script" in row ? [row] : []));
  const entryFor = (row: (typeof scripts)[number]) => SPLITS.get(splitKey(row))!;
  const utf8 = (text: string, index: number) => Buffer.byteLength(text.slice(0, index));
  /**
   * The statement ends `scanScript` finds at a `;` token (complete.c also ends one at a `;` inside a token, a
   * TCL parameter's `$a(;)`, where the script root never resumes), as UTF-8 byte offsets after each `;`,
   * empty statements left out.
   */
  const scanEnds = (text: string): number[] => {
    const out: number[] = [];
    const semicolons = new Set<number>();
    const lines = [0];
    for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) lines.push(i + 1);
    const stream = createSqliteLexer().lexer.tokenize(createInputStream(text));
    for (;;) {
      let token: ReturnType<typeof stream.next>;
      try {
        token = stream.next();
      } catch {
        // A tokenizer error: the lexer consumed the bad character, so reading goes on after it.
        continue;
      }
      if (token === null) break;
      if (token.type === "punc" && token.value === ";") {
        semicolons.add(lines[token.position.end.row - 1]! + token.position.end.col);
      }
    }
    let previous = 0;
    for (const end of scanScript(text).ends.filter((end) => semicolons.has(end))) {
      const statement = text
        .slice(previous, end - 1)
        .replace(/--[^\n]*(\n|$)|\/\*[\s\S]*?(\*\/|$)/g, " ")
        .trim();
      if (statement !== "") out.push(utf8(text, end));
      previous = end;
    }
    return out;
  };
  const parsedBy = (answer: Answer | undefined) => answer !== undefined && parsed(answer.status);

  it("has rows, each with its split and its completeness answers", () => {
    expect(scripts.length).toBeGreaterThan(90);
    for (const row of scripts) {
      const entry = entryFor(row);
      expect(entry.complete?.length, row.note).toBe((row.script.match(/;/g) ?? []).length + 1);
    }
  });

  it("calls a text complete exactly where sqlite3_complete does: every prefix that ends at a `;`, and the whole", () => {
    const differences: string[] = [];
    for (const row of scripts) {
      const answers = entryFor(row).complete!;
      const ours: boolean[] = [];
      for (let k = row.script.indexOf(";"); k >= 0; k = row.script.indexOf(";", k + 1)) {
        ours.push(complete(row.script.slice(0, k + 1)));
      }
      ours.push(complete(row.script));
      if (JSON.stringify(ours) !== JSON.stringify(answers)) {
        differences.push(`${row.note}: engine ${JSON.stringify(answers)}, ours ${JSON.stringify(ours)}`);
      }
    }
    expect(differences).toEqual([]);
  });

  it("ends statements where the engine's split does (scanScript)", () => {
    const differences: string[] = [];
    for (const row of scripts) {
      const { split } = entryFor(row);
      // The incomplete rest (no `;` ended it) ends no statement, whatever its last character.
      const engine = split
        .filter(({ rest }) => rest === undefined)
        .filter(
          ({ range: [, end] }) =>
            Buffer.from(row.script)
              .subarray(end - 1, end)
              .toString() === ";",
        )
        .map(({ range: [, end] }) => end);
      const ours = scanEnds(row.script);
      if (JSON.stringify(ours) !== JSON.stringify(engine)) {
        differences.push(`${row.note}: engine ${JSON.stringify(engine)}, ours ${JSON.stringify(ours)}`);
      }
    }
    expect(differences).toEqual([]);
  });

  it("reads the statements the engines split, each from where it starts, when every one parses", () => {
    const differences: string[] = [];
    let checked = 0;
    for (const row of scripts) {
      const { split } = entryFor(row);
      if (!split.every((one) => ENGINES.some((e) => parsedBy(one[e])))) continue;
      checked++;
      const items = createSqliteGrammar().script.parse(row.script);
      const starts = items.map((item) => byteOffset(row.script, item.span.start));
      const engine = split.map(({ range: [start] }) => start);
      if (JSON.stringify(starts) !== JSON.stringify(engine)) {
        differences.push(`${row.note}: engine ${JSON.stringify(engine)}, ours ${JSON.stringify(starts)}`);
      }
    }
    expect(checked).toBeGreaterThan(40);
    expect(differences).toEqual([]);
  });

  it("diagnoses one error in each statement both engines refuse, at 3.55's offset, and reads the rest", () => {
    const differences: string[] = [];
    let failing = 0;
    for (const row of scripts) {
      const { split } = entryFor(row);
      const { ast, errors } = createSqliteGrammar().script.diagnose(row.script);
      const refused = split.map((one) => !ENGINES.some((e) => parsedBy(one[e])));
      failing += refused.filter(Boolean).length;
      // Each error belongs to the statement whose range holds it (the last one starting at or before it).
      const at = errors.map((error) => byteOffset(row.script, error.start));
      const owner = at.map((offset) => {
        let found = -1;
        split.forEach(({ range: [start] }, i) => {
          if (start <= offset) found = i;
        });
        return found;
      });
      const expected = refused.flatMap((no, i) => (no ? [i] : []));
      if (JSON.stringify(owner) !== JSON.stringify(expected)) {
        differences.push(
          `${row.note}: errors in statements ${JSON.stringify(owner)}, refused ${JSON.stringify(expected)}`,
        );
        continue;
      }
      owner.forEach((i, n) => {
        const answer = split[i]!["3.55"]!;
        if (answer.offset === undefined || answer.offset < 0) return;
        const wanted = split[i]!.range[0] + answer.offset;
        if (at[n] !== wanted)
          differences.push(`${row.note}: the engine fails at byte ${wanted}, the parser at ${at[n]}`);
      });
      const read = (ast as unknown[]).length;
      if (read !== refused.filter((no) => !no).length) {
        differences.push(
          `${row.note}: read ${read} statements, the engines parse ${refused.filter((no) => !no).length}`,
        );
      }
    }
    expect(failing).toBeGreaterThan(5);
    expect(differences).toEqual([]);
  });
});
