import { describe, expect, it } from "vitest";
import { createMysqlScript } from "../../src/mysql/script";
import { commentedPairs, commentTexts, sameTrees, tree } from "../harness/format";
import { mysqlStatements } from "../mysql-adapter";
import { ACCOUNTS } from "./accounts-corpus";
import { DDL } from "./ddl-corpus";
import { DML } from "./dml-corpus";
import { MODE_SETS, type ModeSetName } from "./expression-corpus";
import { QUERIES } from "./select-corpus";
import { SESSION } from "./session-corpus";
import { STATEMENTS } from "./tables-corpus";

// MySQL's `format`: text to text, keeping comments. Over every MySQL print
// corpus (each source as a script, a compound trigger inside a `DELIMITER ;;`
// section, as the client needs it), each as written and again with a comment
// before every token, at several layouts and in every mode set, it must
//   1. parse back to the same script (`parseScript`, spans aside),
//   2. be idempotent, and
//   3. keep every comment that isn't a versioned comment's marker, word for word.
// Versioned comments have their own cases in `format.test.ts`: kept whole around
// a whole statement, dropped around part of one when every version is at most
// 8.0.0, else the statement is left as written.
//
// The suite runs once per mode set, each from its own
// `format-corpus.<set>.test.ts`: as one file it ran for over 60 s on CI without
// returning to the event loop, which timed out vitest's worker RPC.

const LAYOUTS = [{}, { width: 60 }, { width: 1, indent: "\t" }] as const;
const MARKER = (text: string) => text.startsWith("/*!") || text === "*/";

/** A source as a script: as it is when the client sends it whole, else inside a `DELIMITER ;;` section. */
const asScript = (source: string, modes: readonly string[]): string | undefined => {
  const script = createMysqlScript(modes);
  for (const text of [source, `DELIMITER ;;\n${source};;\nDELIMITER ;\n`]) {
    try {
      script.parseScript(text);
      return text;
    } catch {}
  }
  return undefined;
};

const sourcesOf = (set: ModeSetName): { scripts: string[]; dropped: string[] } => {
  const modes = MODE_SETS[set];
  const all = [...new Set([STATEMENTS, QUERIES, DML, SESSION, DDL, ACCOUNTS].flatMap((list) => list[set]))];
  const scripts = all.flatMap((source) => asScript(source, modes) ?? []);
  return { scripts, dropped: all.filter((source) => asScript(source, modes) === undefined) };
};

/** What is wrong with `format` on `text`, or undefined (the three rules above). */
export const problem = (set: ModeSetName, text: string, options: object): string | undefined => {
  const d = mysqlStatements(MODE_SETS[set]);
  const out = d.format(text, options);
  const label = `${set} ${JSON.stringify(options)} ${JSON.stringify(text.slice(0, 300))}\n  -> ${JSON.stringify(out.slice(0, 300))}`;
  if (JSON.stringify(tree(d, out)) !== JSON.stringify(tree(d, text))) return `${label}\n  parses to a different script`;
  if (d.format(out, options) !== out) return `${label}\n  is not idempotent`;
  const [before, after] = [
    commentTexts(d, text).filter((c) => !MARKER(c)),
    commentTexts(d, out).filter((c) => !MARKER(c)),
  ];
  if (JSON.stringify(before) !== JSON.stringify(after))
    return `${label}\n  comments ${JSON.stringify(before)} became ${JSON.stringify(after)}`;
  return undefined;
};

/** `list` in `count` slices, so each test takes one and stays well inside the timeout on a slow runner. */
const slices = <T>(list: readonly T[], count: number): T[][] =>
  Array.from({ length: count }, (_, i) => list.filter((_, j) => j % count === i));

/** The corpus suite for one mode set (see the top of this file). */
export const describeFormatCorpus = (set: ModeSetName): void => {
  describe("mysql format over the print corpora", () => {
    const { scripts, dropped } = sourcesOf(set);
    it(`reads every corpus source as a script (${set})`, () => {
      expect(dropped).toEqual([]);
      expect(scripts.length).toBeGreaterThan(300);
    });
    for (const options of LAYOUTS) {
      slices(scripts, 3).forEach((part, i) => {
        it(`keeps the script and its comments, and is idempotent (${set}, ${JSON.stringify(options)}, part ${i + 1})`, () => {
          expect(part.flatMap((text) => problem(set, text, options) ?? [])).toEqual([]);
        });
      });
    }
    slices(scripts, 6).forEach((part, i) => {
      it(`does the same with a comment before every token (${set}, part ${i + 1})`, () => {
        const d = mysqlStatements(MODE_SETS[set]);
        // A comment can change what MySQL reads (`MAX /* c */ (` calls a stored function, a comment before `@'%'`
        // makes it a user variable): those pairs are left out, and the rest must be most of them.
        const pairs = commentedPairs(d, part).filter((pair) => sameTrees(d, [pair]).length === 0);
        expect(pairs.length).toBeGreaterThan(part.length * 0.85);
        expect(pairs.flatMap(({ text }) => problem(set, text, LAYOUTS[1]) ?? [])).toEqual([]);
      });
    });
  });
};
