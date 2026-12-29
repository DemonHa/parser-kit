import { readFileSync, writeFileSync } from "node:fs";
import { stripSpans } from "@parser-kit/core";
import { describe, expect, it } from "vitest";
import { createMysqlGrammar } from "../../src/mysql/grammar";
import { createMysqlPrinter } from "../../src/mysql/print";
import { createMysqlScript } from "../../src/mysql/script";
import { type Segment, splitScript } from "../../src/mysql/split";
import type { Stmt } from "../../src/mysql/tables";
import { commentTexts, tree } from "../harness/format";
import { mysqlStatements } from "../mysql-adapter";
import { type DumpOutcome, type DumpRow, MYSQLDUMP_EXPECTATIONS } from "./dump-corpus";
import { commentOnly, DUMP_FILES } from "./script-oracle";

// The mysqldump corpus: the dumps in `dumps/`, made by the oracle's own
// servers from the scripted schemas in `dumps/schemas/` (`oracle.test.ts`
// regenerates them; `acceptance.test.ts` holds their split to the clients').
// Like PostgreSQL's pg-dump corpus, every query's outcome is pinned in
// `dump-corpus.ts`; every statement that parses prints and parses back to the
// same tree; `diagnoseScript` errors in exactly the "fail" queries, which are
// the stored programs and events M10 reads, and reads everything else; a dump
// with no "fail" query parses whole, and `format` keeps it (every comment that
// isn't a versioned marker, the same tree, idempotent).
//
//   MYSQLDUMP_CORPUS_WRITE=1  rewrites `dump-corpus.ts` from the current parser
//                             (review the diff: no row may move to "fail").

const EXPECTATIONS = new URL("./dump-corpus.ts", import.meta.url);
const grammar = createMysqlGrammar();
const printer = createMysqlPrinter();
const script = createMysqlScript();
const head = (sql: string) => sql.replace(/\s+/g, " ").trim().slice(0, 80);

const measured = DUMP_FILES.map((file) => {
  const text = readFileSync(new URL(`./dumps/${file}`, import.meta.url), "utf8");
  const { pieces, blanked } = splitScript(text);
  const rows: DumpRow[] = pieces
    .filter((piece): piece is Segment => piece.kind === "segment")
    .map((piece) => ({ piece, query: blanked.slice(piece.start, piece.end) }))
    .filter(({ query }) => !commentOnly(query, "DEFAULT"))
    .map(({ piece, query }) => {
      let outcome: DumpOutcome = "ok";
      try {
        grammar.statements.parse(query);
      } catch {
        outcome = "fail";
      }
      const offset = piece.start + (query.length - query.trimStart().length);
      return [outcome, text.slice(0, offset).split("\n").length, head(query)];
    });
  return { file, text, rows };
});

if (process.env.MYSQLDUMP_CORPUS_WRITE) {
  const source = readFileSync(EXPECTATIONS, "utf8");
  const marker = "export const MYSQLDUMP_EXPECTATIONS";
  const body = measured
    .map(
      ({ file, rows }) =>
        `  ${JSON.stringify(file)}: [\n${rows.map((row) => `    ${JSON.stringify(row)},`).join("\n")}\n  ],`,
    )
    .join("\n");
  writeFileSync(
    EXPECTATIONS,
    `${source.slice(0, source.indexOf(marker))}${marker}: Record<string, DumpRow[]> = {\n${body}\n};\n`,
  );
}

describe("mysqldump corpus", () => {
  it("has recorded expectations for exactly the fixture files", () => {
    expect(Object.keys(MYSQLDUMP_EXPECTATIONS).sort()).toEqual([...DUMP_FILES].sort());
  });

  it("has 8.4 and 8.0 dumps that differ only in the header's two version lines", () => {
    for (const schema of new Set(DUMP_FILES.map((file) => file.replace(/-8[04]\.sql$/, "")))) {
      const [v84, v80] = ["84", "80"].map((v) =>
        measured.find((m) => m.file === `${schema}-${v}.sql`)!.text.split("\n"),
      );
      expect(v84!.length, schema).toBe(v80!.length);
      const differing = v84!.flatMap((line, i) => (line === v80![i] ? [] : [i + 1]));
      expect(differing, schema).toEqual([1, 5]);
    }
  });

  for (const { file, text, rows } of measured) {
    describe(file, () => {
      const expected = MYSQLDUMP_EXPECTATIONS[file] ?? [];

      it("is valid UTF-8, as the oracle writes it", () => {
        expect(text.includes("\ufffd")).toBe(false);
      });

      it("splits into the recorded queries, each with its recorded outcome", () => {
        expect(rows).toEqual(expected);
      });

      it("refuses only stored programs and events (M10's)", () => {
        for (const [outcome, , sql] of rows) {
          if (outcome === "fail") expect(sql, file).toMatch(/\b(PROCEDURE|FUNCTION|EVENT)\b/);
        }
      });

      it("prints every statement it reads back to the same tree", () => {
        const { ast } = script.diagnoseScript(text);
        const statements = ast.filter((item): item is Stmt => item.kind !== "clientCommand");
        expect(statements.length).toBeGreaterThan(50);
        for (const stmt of statements) {
          const printed = printer.stmt(stmt);
          expect(stripSpans(grammar.statements.parse(printed)), printed).toEqual(stripSpans([stmt]));
        }
      });

      it("errs in exactly the failing queries with diagnoseScript, and reads the rest", () => {
        const { ast, errors } = script.diagnoseScript(text);
        const failing = expected.filter(([o]) => o === "fail").map(([, line]) => line);
        expect(errors.map((error) => error.start.row)).toEqual(failing);
        const ok = expected.filter(([o]) => o === "ok").map(([, line]) => line);
        const starts = new Set(ast.filter((item) => item.kind !== "clientCommand").map((item) => item.span.start.row));
        expect(ok.filter((line) => !starts.has(line))).toEqual([]);
        if (failing.length === 0) expect(() => script.parseScript(text)).not.toThrow();
        else expect(() => script.parseScript(text)).toThrow();
      });

      if (!expected.some(([o]) => o === "fail")) {
        it("formats, keeping the script and every comment but the versioned markers, idempotently", () => {
          const d = mysqlStatements([]);
          for (const options of [{}, { width: 60 }]) {
            const out = d.format(text, options);
            expect(tree(d, out)).toEqual(tree(d, text));
            expect(d.format(out, options)).toBe(out);
            const kept = (t: string) => commentTexts(d, t).filter((c) => !c.startsWith("/*!") && c !== "*/");
            expect(kept(out)).toEqual(kept(text));
          }
        });
      }
    });
  }
});
