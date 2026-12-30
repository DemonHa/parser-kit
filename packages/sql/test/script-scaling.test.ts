import { createInputStream } from "@parser-kit/core";
import { describe, expect, it } from "vitest";
import { mysql } from "../src/mysql/index";
import { postgres } from "../src/postgres/index";
import { sqlite } from "../src/sqlite/index";
import { sqlserver } from "../src/sqlserver/index";
import { bounded } from "./harness/bounded";

// Script parsing must take time linear in the input's size: a large input that
// slows down superlinearly is a hang risk (SECURITY.md). MySQL's script
// splitter (and so its script lexer) was quadratic: it searched for a NUL from
// each line to the end of the input, recopied a statement's offsets on each of
// its lines, rescanned the whole buffer for "only comments so far" on each
// line, and searched past a backslash command's line for a delimiter that
// wasn't there, so a 5 MB mysqldump took minutes. (A crafted delimiter of D
// characters still costs O(n·D): it is matched at each character, as the
// client does. That is a known limit, not pinned here.) SQLite's script root
// searched the script's line breaks from the first for each statement, and its
// recovery rebuilt a set of every statement end for each failing one.
//
// Each case times `parseScript` and `diagnoseScript` on an input of N bytes,
// run 8 times, and on one of 8N bytes, run once: the same amount of text. Per
// byte, linear time gives about 1×, quadratic about 8×; the bound, 2.5×, sits
// between them with room for noise either way. The two timings are about as
// long, so neither is lost in a timer's resolution or a fixed cost, and each is
// the fastest of a few runs, so a GC pause or a busy CI core doesn't count; a
// case over the bound is measured again (up to three times), which noise
// passes and a superlinear cost doesn't. Every run is under a time bound
// (`harness/bounded.ts`), so a regression fails instead of hanging.

interface ScriptReader {
  parseScript(text: string): unknown;
  diagnoseScript(text: string): { errors: readonly unknown[] };
}

const FACTOR = 8;
const BOUND = 2.5;
const RUNS = 2;
const ATTEMPTS = 3;

/** `unit` repeated to at least `bytes` characters, between `head` and `tail`. */
const repeat = (unit: string, bytes: number, head = "", tail = "") =>
  head + unit.repeat(Math.ceil(bytes / unit.length)) + tail;

/** Every token of `text`, read through `lexer`. */
const drain = (lexer: typeof mysql.scriptLexer, text: string) => {
  const stream = lexer.tokenize(createInputStream(text));
  let count = 0;
  while (stream.next() !== null) count++;
  return count;
};

/** An entry point to time, by name. */
type Entry = [name: string, run: (text: string) => unknown];

const scriptEntries = (reader: ScriptReader): Entry[] => [
  ["parseScript", (text) => reader.parseScript(text)],
  ["diagnoseScript", (text) => reader.diagnoseScript(text)],
];

/** Milliseconds to run `entry` on `text` `times` times, within a bound. */
const timed = ([entry, run]: Entry, text: string, times: number) =>
  bounded(
    `${entry} at ${text.length} bytes`,
    () => {
      for (let i = 0; i < times; i++) run(text);
    },
    10_000,
  ).ms;

/**
 * Per byte, how much longer `entry` takes on `large` (run once) than on `small` (run `FACTOR` times), each the
 * fastest of `RUNS` runs. The runs alternate, small first (it warms the code up), so a burst of load on a busy
 * machine slows both.
 */
const slowdown = (entry: Entry, small: string, large: string) => {
  let [fast, slow] = [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY];
  for (let run = 0; run < RUNS; run++) {
    fast = Math.min(fast, timed(entry, small, FACTOR));
    slow = Math.min(slow, timed(entry, large, 1));
  }
  return slow / large.length / (fast / (small.length * FACTOR));
};

const checkLinear = (name: string, reader: ScriptReader | Entry[], make: (bytes: number) => string, bytes: number) => {
  const small = make(bytes);
  const large = make(bytes * FACTOR);
  const entries = Array.isArray(reader) ? reader : scriptEntries(reader);
  entries[0]![1](small); // a shape that doesn't parse fails here, not as a time
  for (const [entryName, run] of entries) {
    const entry = `${name}.${entryName}`;
    // Noise passes on another attempt; a superlinear cost fails every one.
    let ratio = Number.POSITIVE_INFINITY;
    for (let attempt = 0; attempt < ATTEMPTS && ratio >= BOUND; attempt++) {
      ratio = Math.min(ratio, slowdown([entry, run], small, large));
    }
    if (process.env.SCALING_LOG) console.log(`${entry} ${small.length}: ${ratio.toFixed(2)}×`);
    expect(ratio, `${entry}: a byte of ${FACTOR}× the input took ${ratio.toFixed(1)}× as long`).toBeLessThan(BOUND);
  }
};

// Sizes are per case: large enough that the old quadratic term dominated (the old code failed every case
// marked with the bug it had), small enough that the file stays fast. `SCALING_SCALE` multiplies them all.
const scale = Number(process.env.SCALING_SCALE ?? 1);
const KB = 1000 * scale;

describe("MySQL script parsing is linear in the input's size", () => {
  // Each line searched for a NUL to the end of the input.
  it("many lines", () => checkLinear("mysql lines", mysql, (bytes) => repeat("\n", bytes, "SELECT 1;\n"), 32 * KB));
  it("many small statements", () => checkLinear("mysql small", mysql, (bytes) => repeat("SELECT 1;\n", bytes), 1 * KB));
  // Each line recopied the statement's offsets and rescanned (and flattened) its buffer.
  it("one statement over many lines", () =>
    checkLinear("mysql multi-line", mysql, (bytes) => repeat(" \n", bytes, "SELECT 1\n", ";\n"), 8 * KB));
  // Each line recopied the statement's offsets.
  it("a string over many lines", () =>
    checkLinear("mysql string", mysql, (bytes) => repeat("abc\n", bytes, "SELECT '", "';\n"), 4 * KB));
  // Each line rescanned the comment-only buffer from its start.
  it("comment-only lines before a statement", () =>
    checkLinear("mysql comments", mysql, (bytes) => repeat("/* a */\n", bytes, "", "SELECT 1;\n"), 4 * KB));
  // The comment-only check stopped at the start of a run of whitespace, so it rescanned the run on each line.
  it("whitespace-only lines before a statement", () =>
    checkLinear("mysql whitespace", mysql, (bytes) => repeat("   \n", bytes, "", "SELECT 1;\n"), 4 * KB));
  it("blank lines after a comment", () =>
    checkLinear("mysql comment blank", mysql, (bytes) => repeat(" \n\n", bytes, "/* a */\n", "SELECT 1;\n"), 4 * KB));
  // The check rescanned a versioned comment's body on each of its lines (mysqldump writes a trigger in one).
  it("a versioned comment open over many lines", () =>
    checkLinear("mysql versioned", mysql, (bytes) => repeat(" \n", bytes, "/*!40101 SET @a = 1\n", "*/;\n"), 8 * KB));
  it("DELIMITER and statements ended by it", () =>
    checkLinear(
      "mysql delimiter",
      mysql,
      (bytes) =>
        repeat(
          "CREATE TRIGGER tr BEFORE INSERT ON t FOR EACH ROW SET NEW.a = 1;;\n",
          bytes,
          "DELIMITER ;;\n",
          "DELIMITER ;\n",
        ),
      2 * KB,
    ));
  // Each command searched to the end of the input for a delimiter its line didn't have.
  it("client commands with no delimiter after them", () =>
    checkLinear(
      "mysql commands",
      mysql,
      (bytes) => `${repeat("\\u db\n", bytes / 2, "", "\n".repeat(bytes / 2))}SELECT 1\\G\n`,
      32 * KB,
    ));
  // The same, with a new delimiter (one written nowhere else) each time.
  it("DELIMITER commands with a new delimiter each", () =>
    checkLinear(
      "mysql new delimiters",
      mysql,
      (bytes) => {
        let text = "";
        for (let i = 0; text.length < bytes / 2; i++) text += `\\d a\\ b${i}\n`;
        return `${text}${"\n".repeat(bytes / 2)}SELECT 1\\G\n`;
      },
      32 * KB,
    ));
  // The script lexer splits the same way.
  it("the script lexer", () =>
    checkLinear(
      "mysql",
      [["scriptLexer", (text) => drain(mysql.scriptLexer, text)]],
      (bytes) => repeat("abc\n", bytes / 2, "/* a */\n\n\\u db\n".repeat(bytes / 32) + "SELECT '", "';\n"),
      8 * KB,
    ));
});

describe("the other dialects' script parsing is linear in the input's size", () => {
  // Sizes: large enough for SQLite's old cost to show, smaller where nothing was found.
  const dialects: [string, ScriptReader, string, number][] = [
    ["postgres", postgres, "SELECT 1;\n\\set x 1\n", 4 * KB],
    // Each statement searched the script's line breaks from the first (so short statements show it most).
    ["sqlite", sqlite, "END;\n.print hi\nEND;\nEND;\n", 8 * KB],
    ["sqlserver", sqlserver, "SELECT 1;\nGO\n", 4 * KB],
  ];
  for (const [name, reader, unit, bytes] of dialects) {
    it(`${name}: many small statements and client commands`, () =>
      checkLinear(name, reader, (size) => repeat(unit, size), bytes));
    it(`${name}: one statement over many lines`, () =>
      checkLinear(
        name,
        reader,
        (bytes) => repeat("(1, 'abc', 2.5),\n", bytes, "INSERT INTO t VALUES\n", "(0, '', 0);\n"),
        2 * KB,
      ));
  }
});

describe("recovery from many failing statements is linear in the input's size", () => {
  const dialects: [string, { diagnose(text: string): unknown; diagnoseScript(text: string): unknown }, number][] = [
    ["mysql", mysql, 2 * KB],
    ["postgres", postgres, 2 * KB],
    // Each failing statement rebuilt a set of every statement end in the script.
    ["sqlite", sqlite, 4 * KB],
    ["sqlserver", sqlserver, 2 * KB],
  ];
  for (const [name, dialect, bytes] of dialects) {
    it(name, () =>
      checkLinear(
        name,
        [
          ["diagnoseScript", (text) => dialect.diagnoseScript(text)],
          ["diagnose", (text) => dialect.diagnose(text)],
        ],
        (size) => repeat("SELECT FROM;\n", size),
        bytes,
      ),
    );
  }
});
