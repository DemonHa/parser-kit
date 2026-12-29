// Holds the MySQL oracle corpus (oracle-corpus.ts) to the server answers pinned
// in acceptance.golden.json, checks each row's lexer reading, and holds
// src/mysql/server-lists.ts to the lists pinned in server-lists.golden.json. It
// needs no server. When a row is added or changed, regenerate the goldens with
// `pnpm oracle:mysql` (never with a bare `pnpm test -- -u`), then
// `node scripts/mysql-keywords.mjs` if the server lists moved.

import { readdirSync, readFileSync } from "node:fs";
import { createInputStream, type Token } from "@parser-kit/core";
import { describe, expect, it } from "vitest";
import { render } from "../../../../scripts/mysql-keywords.mjs";
import { createMysqlGrammar } from "../../src/mysql/grammar";
import { createMysqlLexer, type MysqlTokenType } from "../../src/mysql/lexer";
import { lexFlags } from "../../src/mysql/modes";
import { createMysqlScript } from "../../src/mysql/script";
import { CHARSETS, KEYWORDS_80, KEYWORDS_84 } from "../../src/mysql/server-lists";
import { splitScript } from "../../src/mysql/split";
import type { Answer, GoldenEntry, ServerLists } from "./oracle.test";
import {
  type ExprRow,
  kindOf,
  modeFlags,
  modeKeyOf,
  modesOf,
  noteBody,
  ORACLE_ROWS,
  type OracleRow,
  rowKey,
  type SqlRow,
  type StmtRow,
  sentText,
  sourceText,
} from "./oracle-corpus";
import {
  DUMP_FILES,
  dumpKey,
  hashed,
  modeNames,
  modesOfRow,
  ourSplit,
  runsAlone,
  type ScriptEntry,
  scriptRowKey,
  unsafeCommands,
} from "./script-oracle";
import { SCRIPT_ROWS } from "./script-rows";

const read = (name: string) => JSON.parse(readFileSync(new URL(name, import.meta.url), "utf8"));
const ALL_GOLDEN: (GoldenEntry | ScriptEntry)[] = read("./acceptance.golden.json");
const GOLDEN = ALL_GOLDEN.filter((entry): entry is GoldenEntry => entry.kind !== "script");
const SCRIPT_GOLDEN = new Map(
  ALL_GOLDEN.filter((entry): entry is ScriptEntry => entry.kind === "script").map((entry) => [
    rowKey("script", entry.sql, entry.modes),
    entry,
  ]),
);
const LISTS: { v84: ServerLists; v80: ServerLists } = read("./server-lists.golden.json");
const REGENERATE = "regenerate the golden with `pnpm oracle:mysql`";

const keyOf = (row: OracleRow) => rowKey(kindOf(row), sentText(row), modesOf(row));
const golden = new Map(GOLDEN.map((entry) => [rowKey(entry.kind, entry.sql, entry.modes), entry]));
const entryOf = (row: OracleRow): GoldenEntry => {
  const entry = golden.get(keyOf(row));
  if (entry === undefined) throw new Error(`No golden entry for ${JSON.stringify(sentText(row))}: ${REGENERATE}`);
  return entry;
};
const label = (row: OracleRow) => `${row.note} (${JSON.stringify(sourceText(row))})`;
const sqlRows = ORACLE_ROWS.filter((row): row is SqlRow => "sql" in row);
const exprRows = ORACLE_ROWS.filter((row): row is ExprRow => "expr" in row);
const stmtRows = ORACLE_ROWS.filter((row): row is StmtRow => "stmt" in row);
/** The grammar for a row's (single) mode set. */
const grammarOf = (row: OracleRow) =>
  createMysqlGrammar(modesOf(row)[0] === "DEFAULT" ? [] : modesOf(row)[0]!.split(","));

const lexAll = (row: OracleRow): string[] => {
  const stream = createMysqlLexer(modeFlags(modesOf(row)[0]!)).lexer.tokenize(createInputStream(sourceText(row)));
  const out: string[] = [];
  for (let token: Token<MysqlTokenType> | null = stream.next(); token !== null; token = stream.next()) {
    out.push(`${token.type} ${token.value}`);
  }
  return out;
};

describe("the MySQL oracle corpus", () => {
  it("has sentinels that prove the classifier and the setup", () => {
    // Each sentinel's answer on both servers, by note: what proves the classifier and the setup.
    const expected: Readonly<Record<string, { status: string; errno?: number }>> = {
      "sentinel: a statement is accepted": { status: "accepted" },
      "sentinel: a syntax error is rejected": { status: "rejected" },
      "sentinel: the default database is set (otherwise naming a table is rejected)": { status: "accepted" },
      "sentinel: a backslash escapes the closing quote": { status: "rejected" },
      "sentinel: the text arrives unescaped and the session mode applies": { status: "accepted" },
      // A check, whose errno PREPARE reports.
      "sentinel: check: column length limit (1074)": { status: "invalid", errno: 1074 },
      // The digest refuses a `?`: PREPARE alone classes it, in the query database.
      "sentinel: a placeholder is classed through PREPARE alone": { status: "accepted" },
      // The result check's fixtures exist and the query reads them (the result check also requires it to run).
      "sentinel: the result check reads the fixtures": { status: "accepted" },
      // The effect check's statement runs over the fixtures (the effect check also requires it to run).
      "sentinel: the effect check runs a statement over the fixtures": { status: "accepted" },
      // A session statement parses (M6b), and a placeholder in a statement PREPARE can't prepare is a
      // check after the parse (1295), not a refusal the classifier can't read.
      "sentinel: a session statement is accepted": { status: "accepted" },
      "sentinel: check: not preparable: a placeholder in SHOW WARNINGS (1295)": { status: "invalid", errno: 1295 },
    };
    const sentinels = ORACLE_ROWS.filter((row) => row.note.startsWith("sentinel:"));
    expect(sentinels.map((row) => row.note).sort()).toEqual(Object.keys(expected).sort());
    for (const row of sentinels) {
      const entry = entryOf(row);
      const want = expected[row.note]!;
      for (const mode of modesOf(row)) {
        for (const answer of [entry.v84[mode], entry.v80[mode]]) {
          expect({ status: answer?.status, errno: answer?.errno }, label(row)).toEqual({ errno: undefined, ...want });
        }
      }
    }
  });

  it("has well-formed rows: unique keys and notes, valid modes, the fields of their kind", () => {
    const keys = ORACLE_ROWS.map(keyOf);
    expect(new Set(keys).size).toBe(keys.length);
    const notes = ORACLE_ROWS.map((row) => row.note);
    expect(new Set(notes).size).toBe(notes.length);
    for (const row of sqlRows) {
      // An `sql` row is lexed with one flag pair; `only` belongs to `expr` rows.
      expect(new Set(modesOf(row).map((mode) => JSON.stringify(modeFlags(mode)))).size, label(row)).toBe(1);
      expect("only" in row, label(row)).toBe(false);
    }
    for (const row of stmtRows) {
      // A `stmt` row is parsed with one grammar; `v80` belongs to `sql` rows, `lax` to the older kinds.
      expect(new Set(modesOf(row).map(modeKeyOf)).size, label(row)).toBe(1);
      expect("v80" in row, label(row)).toBe(false);
      expect("lax" in row, label(row)).toBe(false);
    }
    for (const row of exprRows) {
      // An `expr` row is parsed with one grammar; `v80` belongs to `sql` rows.
      expect(new Set(modesOf(row).map(modeKeyOf)).size, label(row)).toBe(1);
      expect("v80" in row, label(row)).toBe(false);
      // A trailing comment would comment out the ` AS v` the server is sent.
      expect(/(--|#)[^\n]*$/.test(row.expr), label(row)).toBe(false);
    }
  });

  it("holds `sql` rows marked `query` to the statement parser, under each of their modes", () => {
    const failures: string[] = [];
    for (const row of sqlRows.filter((r) => r.query)) {
      for (const mode of modesOf(row)) {
        const took = [row.expect, row.v80?.expect ?? row.expect].some((s) => s === "accepted" || s === "invalid");
        const want = took || row.lax !== undefined;
        let parsed = true;
        try {
          createMysqlGrammar(mode === "DEFAULT" ? [] : mode.split(",")).statement.parse(row.sql);
        } catch {
          parsed = false;
        }
        if (parsed !== want) failures.push(`${label(row)} under ${mode}: ${parsed ? "parses" : "refused"}`);
      }
    }
    expect(failures).toEqual([]);
  });

  it("marks every `sql` row that is a query, both ways", () => {
    // Not queries though they parse or start like one: a SET statement in a versioned comment.
    const exceptions: ReadonlySet<string> = new Set(["versioned: the version runs straight into the content"]);
    const startsQuery = (row: SqlRow): boolean => {
      try {
        const stream = createMysqlLexer(modeFlags(modesOf(row)[0]!)).parseLexer.tokenize(createInputStream(row.sql));
        const first = stream.next();
        return first !== null && (["select", "with", "table", "values"].includes(first.value) || first.value === "(");
      } catch {
        return /^\s*select\b/i.test(row.sql);
      }
    };
    const parses = (row: SqlRow): boolean => {
      try {
        createMysqlGrammar(modesOf(row)[0] === "DEFAULT" ? [] : modesOf(row)[0]!.split(",")).statement.parse(row.sql);
        return true;
      } catch {
        return false;
      }
    };
    const unmarked = sqlRows.filter(
      (row) => !row.query && !exceptions.has(row.note) && (startsQuery(row) || parses(row)),
    );
    expect(unmarked.map(label)).toEqual([]);
  });

  it("matches the golden entry for entry", () => {
    const keys = new Set(ORACLE_ROWS.map(keyOf));
    for (const row of ORACLE_ROWS) entryOf(row);
    for (const entry of GOLDEN) {
      const key = rowKey(entry.kind, entry.sql, entry.modes);
      expect(keys.has(key), `${JSON.stringify(entry.sql)} has no row: ${REGENERATE}`).toBe(true);
    }
  });

  it("agrees with both servers, except where a row is laxer on purpose", () => {
    for (const row of ORACLE_ROWS) {
      const entry = entryOf(row);
      const modes = modesOf(row);
      if (row.digest !== undefined) expect(entry.v84[modes[0]!]?.digest, label(row)).toBe(row.digest);
      if (row.lax !== undefined) continue;
      for (const mode of modes) {
        const v84 = entry.v84[mode]?.status;
        const v80 = entry.v80[mode]?.status;
        // A row with an `invalid` answer names the check MySQL makes.
        if (v84 === "invalid" || v80 === "invalid") {
          expect(noteBody(row).startsWith("check:"), `${mode}, a check: needs a \`check:\` note: ${label(row)}`).toBe(
            true,
          );
        }
        if ("sql" in row) {
          expect(v84, `8.4, ${mode}: ${label(row)}`).toBe(row.expect);
          expect(v80, `8.0, ${mode}: ${label(row)}`).toBe(row.v80?.expect ?? row.expect);
        } else {
          // The union rule: the parser accepts exactly what either server's grammar took (`accepted` or
          // `invalid`), and `only` names the one server that accepts, from acceptance alone.
          const took = (status: string | undefined) => status === "accepted" || status === "invalid";
          const union = took(v84) || took(v80) ? "accepted" : "rejected";
          const only = (v84 === "accepted") === (v80 === "accepted") ? undefined : v84 === "accepted" ? "8.4" : "8.0";
          expect(union, `${mode}: ${label(row)}`).toBe(row.expect);
          expect(only, `${mode}, only: ${label(row)}`).toBe(row.only);
        }
      }
    }
  });

  it("is parsed as each `expr` row says: `expect` is what the parser does", () => {
    for (const row of exprRows) {
      let status: "accepted" | "rejected" = "accepted";
      try {
        grammarOf(row).expression.parse(row.expr);
      } catch {
        status = "rejected";
      }
      expect(status, label(row)).toBe(row.expect);
    }
  });

  it("is parsed as each `stmt` row says: one statement, as the digest takes it", () => {
    for (const row of stmtRows) {
      let status: "accepted" | "rejected" = "accepted";
      try {
        grammarOf(row).statement.parse(row.stmt);
      } catch {
        status = "rejected";
      }
      expect(status, label(row)).toBe(row.expect);
    }
  });

  it("is what every `// oracle: <note>` pointer in the tests names", () => {
    const notes = new Set([...ORACLE_ROWS, ...SCRIPT_ROWS].map((row) => row.note));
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

  it("is lexed as each row says", () => {
    for (const row of ORACLE_ROWS) {
      if (row.lexer === undefined) continue;
      if ("error" in row.lexer) expect(() => lexAll(row), label(row)).toThrow(row.lexer.error);
      else expect(lexAll(row), label(row)).toEqual(row.lexer.tokens);
    }
  });
});

describe("the server lists", () => {
  it("match the servers' keyword and character-set lists", () => {
    const words = (list: readonly (readonly [string, boolean])[]) => list.map(([w, r]) => (r ? `${w}*` : w));
    const stale = "stale: run `node scripts/mysql-keywords.mjs`";
    expect(words(KEYWORDS_84), stale).toEqual(LISTS.v84.keywords);
    expect(words(KEYWORDS_80), stale).toEqual(LISTS.v80.keywords);
    expect([...CHARSETS], stale).toEqual(LISTS.v84.charsets);
  });

  it("are what scripts/mysql-keywords.mjs writes from the golden", () => {
    const committed = readFileSync(new URL("../../src/mysql/server-lists.ts", import.meta.url), "utf8");
    expect(committed, "run `node scripts/mysql-keywords.mjs`").toBe(render(LISTS));
  });
});

const scriptEntryOf = (key: string, what: string): ScriptEntry => {
  const entry = SCRIPT_GOLDEN.get(key);
  if (entry === undefined) throw new Error(`No golden entry for ${what}: ${REGENERATE}`);
  return entry;
};
const accepted = (answer: Answer | undefined) => answer?.status === "accepted" || answer?.status === "invalid";

describe("the MySQL script rows", () => {
  it("has well-formed rows: unique keys and notes, safe commands, one lexing flag per mode", () => {
    const keys = SCRIPT_ROWS.map(scriptRowKey);
    expect(new Set(keys).size).toBe(keys.length);
    const notes = [...ORACLE_ROWS, ...SCRIPT_ROWS].map((row) => row.note);
    expect(new Set(notes).size).toBe(notes.length);
    for (const row of SCRIPT_ROWS) {
      expect(unsafeCommands(row.script), row.note).toEqual([]);
      for (const mode of modesOfRow(row)) modeNames(mode);
    }
  });

  it("runs every sql_mode-setting, stateful or end-of-input script row alone", () => {
    expect(runsAlone("SET sql_mode = 'ANSI_QUOTES';\n", "DEFAULT")).toBeDefined();
    expect(runsAlone("SET @@session.SQL_MODE = '';\n", "DEFAULT")).toBeDefined();
    for (const command of ["\\x", "\\C utf8mb4", "\\W", "quit", "exit", "\\q"]) {
      expect(runsAlone(`DO 1;\n${command}\nDO 2;\n`, "DEFAULT"), command).toBeDefined();
    }
    expect(runsAlone("DO 1;\nDO 2", "DEFAULT")).toBeDefined();
    expect(runsAlone("DO 'a\n", "DEFAULT")).toBeDefined();
    expect(runsAlone("DO 1;\n", "DEFAULT")).toBeUndefined();
  });

  it("has a golden entry for each row and dump, and no other", () => {
    const keys = new Set([...SCRIPT_ROWS.map(scriptRowKey), ...DUMP_FILES.map(dumpKey)]);
    for (const row of SCRIPT_ROWS) scriptEntryOf(scriptRowKey(row), row.note);
    for (const file of DUMP_FILES) scriptEntryOf(dumpKey(file), file);
    for (const [key, entry] of SCRIPT_GOLDEN) {
      expect(keys.has(key), `${JSON.stringify(entry.sql.slice(0, 80))} has no row: ${REGENERATE}`).toBe(true);
    }
  });

  it("splits each row as the 8.4 client does (and 8.0, but where a row says why not)", () => {
    for (const row of SCRIPT_ROWS) {
      const entry = scriptEntryOf(scriptRowKey(row), row.note);
      for (const mode of modesOfRow(row)) {
        const ours = ourSplit(row.script, mode);
        expect(ours, `${row.note} under ${mode}: 8.4's client`).toEqual(entry.v84[mode]!.split);
        if (row.v80Split === undefined)
          expect(ours, `${row.note} under ${mode}: 8.0's client`).toEqual(entry.v80[mode]!.split);
        else
          expect(entry.v80[mode]!.split, `${row.note}: v80Split, but 8.0 splits alike`).not.toEqual(
            entry.v84[mode]!.split,
          );
      }
    }
  });

  it("reports the client's own errors where the clients do", () => {
    for (const row of SCRIPT_ROWS) {
      const entry = scriptEntryOf(scriptRowKey(row), row.note);
      for (const mode of modesOfRow(row)) {
        const ours = splitScript(row.script, lexFlags(modeNames(mode)).noBackslashEscapes).pieces.flatMap((piece) =>
          piece.kind === "error"
            ? [`line ${row.script.slice(0, piece.start).split("\n").length}: ${piece.message}`]
            : [],
        );
        expect(ours, `${row.note} under ${mode}`).toEqual(entry.v84[mode]!.clientErrors);
        expect(entry.v80[mode]!.clientErrors, `${row.note} under ${mode}: 8.0`).toEqual(entry.v84[mode]!.clientErrors);
      }
    }
  });

  it("parses a row exactly when the client and either server take every query", () => {
    for (const row of SCRIPT_ROWS) {
      const entry = scriptEntryOf(scriptRowKey(row), row.note);
      for (const mode of modesOfRow(row)) {
        const { v84, v80 } = { v84: entry.v84[mode]!, v80: entry.v80[mode]! };
        const servers = v84.segments.every((answers, i) =>
          answers.every((answer, j) => accepted(answer) || accepted(v80.segments[i]?.[j])),
        );
        const expected = v84.clientErrors.length === 0 && servers;
        let parses = true;
        try {
          createMysqlScript(modeNames(mode)).parseScript(row.script);
        } catch {
          parses = false;
        }
        if (row.lax === undefined) expect(parses, `${row.note} under ${mode}`).toBe(expected);
      }
    }
  });

  it("splits each dump as its own server's client does", () => {
    for (const file of DUMP_FILES) {
      const entry = scriptEntryOf(dumpKey(file), file);
      const text = readFileSync(new URL(`./dumps/${file}`, import.meta.url), "utf8");
      const answer = (file.endsWith("-84.sql") ? entry.v84 : entry.v80).DEFAULT!;
      expect(ourSplit(text, "DEFAULT").map(hashed), file).toEqual(answer.split);
      expect(answer.clientErrors, file).toEqual([]);
      // Every query the dump holds is one both servers take: what we refuse is stored programs (M10).
      for (const answers of answer.segments) for (const a of answers) expect(accepted(a), file).toBe(true);
    }
  });
});
