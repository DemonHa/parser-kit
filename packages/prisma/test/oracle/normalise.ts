// Fits a schema to one engine's datasource rules without moving the lines the oracle compares.
//
// Prisma 7's engine rejects `url`, `directUrl` and `shadowDatabaseUrl` in a `datasource`; Prisma 6's
// requires `url`. So before asking an engine, a document is normalised for it:
//
// - for 7, those lines in a datasource block are blanked (the line stays, empty);
// - for 6, a datasource block with no `url` gets `  url = env("DATABASE_URL")` after its `{` line, and
//   `line()` maps every engine line after it back by one (the inserted line itself maps to the `{`).
//
// Our own side (parse, diagnose, resolve, stringify) always runs on the original text. Blocks are found
// line by line, as PSL is line-oriented: a block starts at a line `datasource <name> {` and ends at the
// first line that starts with `}`. This is the harness's reading, not the grammar's; it only has to be
// right for the corpus and its mutants, and a mutation that drops or duplicates a datasource line is
// exempt from normalisation altogether (mutants.ts).

export type EngineVersion = "6" | "7";

export interface Normalised {
  /** The text to send to the engine. */
  text: string;
  /** Maps a 1-based line of `text` to the original text's line. */
  line(engineLine: number): number;
}

const OPEN = /^\s*datasource\s+\S+\s*\{/;
const CLOSE = /^\s*\}/;
const URL_KEYS = /^\s*(url|directUrl|shadowDatabaseUrl)\s*=/;

/** The datasource blocks of a text, as 0-based [open line, close line] pairs (close = lines.length when unclosed). */
export const datasourceBlocks = (lines: readonly string[]): [number, number][] => {
  const blocks: [number, number][] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!OPEN.test(lines[i]!)) continue;
    let end = i + 1;
    while (end < lines.length && !CLOSE.test(lines[end]!)) end++;
    blocks.push([i, end]);
    i = end;
  }
  return blocks;
};

export const normalise = (text: string, engine: EngineVersion): Normalised => {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/\r?\n/);
  const blocks = datasourceBlocks(lines);
  if (engine === "7") {
    for (const [open, close] of blocks)
      for (let i = open + 1; i < close; i++) if (URL_KEYS.test(lines[i]!)) lines[i] = "";
    return { text: lines.join(eol), line: (n) => n };
  }
  // Insert from the last block up, so earlier indices stay valid; remember each inserted line (1-based, in the output).
  const inserted: number[] = [];
  for (const [open, close] of [...blocks].reverse()) {
    if (lines.slice(open + 1, close).some((l) => /^\s*url\s*=/.test(l))) continue;
    lines.splice(open + 1, 0, '  url = env("DATABASE_URL")');
    inserted.push(open + 2);
  }
  // `inserted` holds output lines once all insertions are done: shift each by the insertions above it.
  const at = inserted.reverse().map((line, k) => line + k);
  return {
    text: lines.join(eol),
    line: (n) => {
      let shift = 0;
      for (const ins of at) {
        if (n === ins) return n - shift - 1;
        if (n > ins) shift++;
      }
      return n - shift;
    },
  };
};
