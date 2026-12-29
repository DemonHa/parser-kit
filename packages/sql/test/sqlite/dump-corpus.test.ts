// The dump fixtures (fixtures/dump/: the real sqlite3 3.55 CLI's `.dump` of
// each source in fixtures/dump/sources/), checked as PostgreSQL's pg_dump
// corpus is (pg-dump-corpus.test.ts), with no engine: every file parses whole
// as a script; its statements are the ones SQLite's own `sqlite3_complete`
// split finds (recorded by the oracle in acceptance.golden.json), starting and
// ending where that split says; and every statement prints, parses back to the
// same tree and prints the same again at each width. No statement fails: a
// dump the grammar couldn't read would be cut back, with the gap named.
// oracle.test.ts holds the fixtures to the CLI and runs them on the engine.

import { readFileSync } from "node:fs";
import { stripSpans } from "@parser-kit/core";
import { describe, expect, it } from "vitest";
import { createSqliteGrammar, type Statement } from "../../src/sqlite/grammar";
import { createSqlitePrinter } from "../../src/sqlite/print";
import { format } from "../../src/sqlite/print/format";
import { scanScript } from "../../src/sqlite/script";
import { commentTexts } from "../harness/format";
import { sqliteScripts } from "../sqlite-adapter";
import { DUMP_ROWS, dumpText, rowKey, type SplitEntry } from "./oracle-corpus";

// The golden is acceptance.test.ts's, regenerated only by the oracle.
const golden = new Map(
  (JSON.parse(readFileSync(new URL("./acceptance.golden.json", import.meta.url), "utf8")) as SplitEntry[])
    .filter((entry) => entry.kind === "dump")
    .map((entry) => [rowKey("dump", entry.sql), entry]),
);

const utf8 = (text: string, index: number) => Buffer.byteLength(text.slice(0, index));
const offsetOf = (text: string, { row, col }: { row: number; col: number }) => {
  const lines = text.split("\n");
  return utf8(text, lines.slice(0, row - 1).reduce((sum, line) => sum + line.length + 1, 0) + col);
};

describe("the SQLite dump fixtures", () => {
  it("are at least four files, each with the engine's split recorded", () => {
    expect(DUMP_ROWS.map((row) => row.dump)).toEqual(["chinook.sql", "fts.sql", "orm.sql", "triggers.sql"]);
    for (const row of DUMP_ROWS) {
      expect(golden.has(rowKey("dump", row.dump)), `${row.dump}: regenerate with \`pnpm oracle:sqlite --update\``).toBe(
        true,
      );
    }
  });

  for (const { dump: file } of DUMP_ROWS) {
    describe(file, () => {
      const text = dumpText(file);
      const split = golden.get(rowKey("dump", file))?.split ?? [];

      it("parses whole as a script, into the statements SQLite's split finds, where it finds them", () => {
        const { ast, errors } = createSqliteGrammar().script.diagnose(text);
        expect(errors).toEqual([]);
        const items = ast as Statement[];
        expect(items.every((item) => item.kind !== ("dotCommand" as string))).toBe(true);
        expect(items.map((item) => offsetOf(text, item.span.start))).toEqual(split.map(({ range }) => range[0]));
        // Every dump statement ends in `;`, where scanScript ends it too.
        expect(scanScript(text).ends.map((end) => utf8(text, end))).toEqual(split.map(({ range }) => range[1]));
        expect(split.length).toBeGreaterThan(20);
      });

      it("prints each statement, which parses back to the same tree and prints the same again", () => {
        const grammar = createSqliteGrammar();
        const printer = createSqlitePrinter();
        const failures: string[] = [];
        for (const stmt of grammar.script.parse(text) as Statement[]) {
          for (const width of [Number.POSITIVE_INFINITY, 80, 1]) {
            const once = printer.stmt(stmt, { width });
            const back = grammar.statement.parse(once);
            if (JSON.stringify(stripSpans(back)) !== JSON.stringify(stripSpans(stmt)))
              failures.push(`${width}: ${once}`);
            else if (printer.stmt(back, { width }) !== once) failures.push(`${width}, not idempotent: ${once}`);
          }
        }
        expect(failures).toEqual([]);
      });

      it("formats idempotently, keeping its comments", () => {
        const d = sqliteScripts();
        const once = format(text);
        expect(format(once)).toBe(once);
        expect(commentTexts(d, once)).toEqual(commentTexts(d, text));
      });
    });
  }
});
