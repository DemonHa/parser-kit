import { stripSpans } from "@parser-kit/core";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { createMysqlGrammar } from "../../src/mysql/grammar";
import { createMysqlPrinter } from "../../src/mysql/print";
import { createMysqlScript, type ScriptItem } from "../../src/mysql/script";
import { tree } from "../harness/format";
import { run, TIMEOUT } from "../harness/property";
import { mysqlStatements } from "../mysql-adapter";
import { ACCOUNTS } from "./accounts-corpus";
import { trigger } from "./ddl-arbitraries";
import { DDL } from "./ddl-corpus";
import { dml } from "./dml-arbitraries";
import { DML } from "./dml-corpus";
import { MODE_SETS, type ModeSetName } from "./expression-corpus";
import { query } from "./query-arbitraries";
import { QUERIES } from "./select-corpus";
import { session } from "./session-arbitraries";
import { SESSION } from "./session-corpus";
import { STATEMENTS } from "./tables-corpus";

// `stringifyScript`: `parseScript`'s items print back to a script that parses
// to the same items, at every layout and in every mode set. The corpora are
// joined into scripts with every terminator and command (each compound trigger
// in a `DELIMITER ;;` section, as the client needs it); generated scripts check
// `format` too. The golden pins the layouts.

const LAYOUTS = [{}, { width: 60 }, { width: 1, indent: "\t" }] as const;
const strip = (items: ScriptItem[]) => stripSpans(items);

/** The corpus sources in `count` scripts, terminators and commands rotating; one test takes each. */
const joined = (set: ModeSetName, count: number): string[] => {
  const script = createMysqlScript(MODE_SETS[set]);
  const sources = [...new Set([STATEMENTS, QUERIES, DML, SESSION, DDL, ACCOUNTS].flatMap((list) => list[set]))];
  const texts = sources.map((source, i) => {
    for (const text of [
      [`${source};`, `${source}\\g`, `${source}\\G`, `DELIMITER //\n${source}//\nDELIMITER ;`][i % 4]!,
      `DELIMITER ;;\n${source};;\nDELIMITER ;`,
    ]) {
      try {
        script.parseScript(text);
        return text;
      } catch {}
    }
    return "";
  });
  return Array.from({ length: count }, (_, i) => texts.filter((_, j) => j % count === i).join("\n"));
};

describe("mysql stringifyScript", () => {
  for (const set of Object.keys(MODE_SETS) as ModeSetName[]) {
    // One test per layout and part, so each stays well inside the timeout on a slow runner.
    const parts = joined(set, 4);
    for (const options of LAYOUTS) {
      parts.forEach((part, i) => {
        it(`prints the corpora's scripts back to the same items (${set}, ${JSON.stringify(options)}, part ${i + 1})`, () => {
          const script = createMysqlScript(MODE_SETS[set]);
          const printer = createMysqlPrinter(MODE_SETS[set]);
          const items = script.parseScript(part);
          expect(items.length).toBeGreaterThan(150);
          const printed = printer.stringifyScript(items, options);
          expect(strip(script.parseScript(printed))).toEqual(strip(items));
          expect(printer.stringifyScript(script.parseScript(printed), options)).toBe(printed);
        });
      });
    }
  }

  it("prints every command, a statement's \\g and \\G, and a lone go", async () => {
    const { stringifyScript } = createMysqlPrinter();
    const items = createMysqlScript().parseScript(
      "use db\n\\C utf8mb4\nDO 1\\g\nDO 2\\G\n\\g\nDELIMITER $$ -- end\nDO 3$$\ndelimiter ;\nquery_attributes a 1\nwarnings\nDO 4\n",
    );
    const out = stringifyScript(items, {});
    expect(strip(createMysqlScript().parseScript(out))).toEqual(strip(items));
    await expect(`${out}---\n${stringifyScript(items, { width: 1 })}`).toMatchFileSnapshot(
      "../stringify.mysql.script.golden.sql",
    );
  });

  it("prints quit and exit, which share \\q, by name", () => {
    const { stringifyScript } = createMysqlPrinter();
    const items = createMysqlScript().parseScript("quit\nexit\nDO 1;\n");
    expect(strip(createMysqlScript().parseScript(stringifyScript(items)))).toEqual(strip(items));
  });

  it("prints a statement the client would run as its own command as it is", () => {
    // `parse` reads `USE db` as a statement; the client runs it as its `use` command, whatever the delimiter.
    const { stringifyScript } = createMysqlPrinter();
    const out = stringifyScript(createMysqlGrammar().statements.parse("USE db"));
    expect(out).toBe("USE `db`;\n");
    expect(createMysqlScript().parseScript(out)).toMatchObject([
      { kind: "clientCommand", command: "use", args: "`db`" },
    ]);
  });
});

describe("mysql scripts, generated", () => {
  // Statements from the arbitraries, each ended by `;`, `\g`, `\G` or a DELIMITER section, with comments.
  const statement = fc.oneof(query(), dml(), session(), trigger);
  const end = fc.constantFrom(";", "\\g", "\\G", "//", ";;");
  const comment = fc.constantFrom("", " -- c", " /* c */", " # c");
  const scriptOf = fc
    .array(fc.tuple(statement, end, comment), { minLength: 1, maxLength: 4 })
    .map((parts) =>
      parts
        .map(([text, terminator, note]) =>
          terminator === "//" || terminator === ";;"
            ? `DELIMITER ${terminator}\n${text}${terminator}${note}\nDELIMITER ;`
            : `${text}${terminator}${note}`,
        )
        .join("\n"),
    );

  it(
    "print back to the same items, and format keeps them, idempotently",
    () => {
      const d = mysqlStatements([]);
      const script = createMysqlScript();
      const printer = createMysqlPrinter();
      fc.assert(
        fc.property(scriptOf, (text) => {
          let items: ScriptItem[];
          try {
            items = script.parseScript(text);
          } catch {
            // A compound trigger under `;`, say: the client would split it too.
            return;
          }
          for (const options of LAYOUTS) {
            expect(strip(script.parseScript(printer.stringifyScript(items, options)))).toEqual(strip(items));
            const out = printer.format(text, options);
            expect(tree(d, out)).toEqual(tree(d, text));
            expect(printer.format(out, options)).toBe(out);
          }
        }),
        run(40),
      );
    },
    TIMEOUT,
  );
});
