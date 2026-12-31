// The acceptance differential (the plan's §3.3.1): on every document the grammar covers so far, every
// schema folder (read whole, with `prismaSchema.diagnoseFiles`) and their mutants, we report a syntax
// error exactly when the Prisma engines do, and our first error is in the file of the engines' first
// syntax error and on its line. "First" is in file order (the order the files are given, which is the
// order the engines report them in), then line.
//
// - An engine's verdict is "syntax" when any of its errors classifies `syntax` (oracle/classes.ts).
// - When the two engines agree, so must we. When they disagree, it is a pinned version difference:
//   the parser accepts the union of what they accept. One disagreement isn't a version's: Prisma 7
//   never sees a datasource's `url`, `directUrl` or `shadowDatabaseUrl` line, which the harness blanks
//   for it (oracle/normalise.ts), so a syntax error that only 6 reports on such a line is 6's verdict
//   for both ("hidden from 7").
// - Intended differences (DIFFERENCES) are allowlisted with a reason, and listed in the README's
//   "Differences from Prisma".
//
// The covered documents and folders are asked live; the mutants' engine answers come from
// verdicts.golden.json (only `pnpm oracle:prisma --update` rewrites it). `covered.ts` says which
// documents and folders are covered.

import type { ParseError } from "@parser-kit/core";
import { describe, expect, it } from "vitest";
import { prismaSchema } from "../src/index";
import { COVERED, COVERED_SETS, SINGLE_DOCUMENTS } from "./covered";
import { classify } from "./oracle/classes";
import { ask, ENGINE_VERSIONS, type EngineVersion, loadEngines, type SchemaFile } from "./oracle/engines";
import { allMutants } from "./oracle/mutants";
import { normalise } from "./oracle/normalise";
import { type GoldenError, readGolden } from "./oracle/verdicts";

/**
 * An intended difference: we report `ours` first where the engines accept or, with `orLater`, where
 * they report their first syntax error on a later line (see the README's list).
 */
interface Difference {
  id: string;
  reason: string;
  ours: (error: ParseError) => boolean;
  orLater?: true;
}

export const DIFFERENCES: readonly Difference[] = [
  {
    id: "D-1",
    reason:
      "Text after a block's `{` on its line (other than one comment): the engine drops it silently, a field or property included; we report it (Q5).",
    ours: (error) => error.msg.startsWith(`Expected a new line after "{" but found`),
  },
  {
    id: "D-2",
    reason:
      "A block comment that starts on a `{` line and runs onto the next: the engine drops the `{` line only up to its first line break, inside the comment, and reads the comment's later lines as schema lines, so it accepts one whose rest happens to read as valid, and rejects one at the first line of its rest that isn't; we report the comment, at its first line break.",
    ours: (error) => error.msg === `Expected the comment after "{" to end on its line`,
    orLater: true,
  },
];

type EngineAnswer = Record<EngineVersion, GoldenError[]>;

/** Where an error is: the index of its file in the input, and its 1-based line. */
type Place = readonly [file: number, line: number];

const before = (a: Place, b: Place): boolean => a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]);

/**
 * The place of an engine's first syntax error, or null when it has none. An error with no path is in
 * the first file (a golden row names only another file's path, see verdicts.ts); `home` names that file.
 */
const syntaxPlace = (errors: GoldenError[], paths: readonly string[], home: string): Place | null => {
  let first: Place | null = null;
  for (const [line, message, path = home] of errors) {
    if (classify(message).class !== "syntax") continue;
    const place: Place = [paths.indexOf(path), line];
    if (place[0] < 0) throw new Error(`an engine error in ${path}, which isn't one of the files`);
    if (first === null || before(place, first)) first = place;
  }
  return first;
};

/** The places normalisation blanks for Prisma 7 (none when the files go as they are), as `<file>:<line>`. */
const hiddenFrom7 = (files: readonly SchemaFile[], normalised: boolean): Set<string> => {
  const hidden = new Set<string>();
  if (!normalised) return hidden;
  files.forEach(([, text], k) => {
    const original = text.split(/\r?\n/);
    const blanked = normalise(text, "7").text.split(/\r?\n/);
    original.forEach((line, i) => {
      if (line !== blanked[i]) hidden.add(`${k}:${i + 1}`);
    });
  });
  return hidden;
};

type Outcome =
  | { kind: "agreed" }
  | { kind: "hidden-from-7" }
  | { kind: "difference"; id: string }
  | { kind: "version-difference" }
  | { kind: "mismatch"; detail: string };

/**
 * Compares our first error on `files` with the engines' answer. `home` is the file an engine error
 * with no path is in (the mutated file, for a mutant; the first file otherwise).
 */
const compareFiles = (
  files: readonly SchemaFile[],
  answer: EngineAnswer,
  normalised = true,
  home: string = files[0]![0],
): Outcome => {
  const paths = files.map(([path]) => path);
  const { errors } = prismaSchema.diagnoseFiles(files.map(([path, text]) => ({ path, text })));
  const where = (place: Place) => `${paths[place[0]]}:${place[1]}`;
  const places = ENGINE_VERSIONS.map((version) => syntaxPlace(answer[version], paths, home));

  // What we are held to: the place of the engines' first syntax error (null: they accept), and what an
  // agreement is counted as.
  let reference: { place: Place | null; label: "agreed" | "hidden-from-7" | "version-difference" };
  const hidden = hiddenFrom7(files, normalised);
  if (
    places[0] !== null &&
    places[1] === null &&
    answer["6"].every(
      ([line, message, path = home]) =>
        classify(message).class !== "syntax" || hidden.has(`${paths.indexOf(path)}:${line}`),
    )
  ) {
    // Every syntax error 6 reports is on a line 7 never saw: 6's verdict stands for both.
    reference = { place: places[0] ?? null, label: "hidden-from-7" };
  } else if ((places[0] === null) !== (places[1] === null)) {
    // The engines disagree: we accept the union.
    reference = { place: null, label: "version-difference" };
  } else {
    const rejecting = places.filter((place): place is Place => place !== null);
    const earliest = rejecting.reduce<Place | null>((a, b) => (a === null || before(b, a) ? b : a), null);
    reference = { place: earliest, label: "agreed" };
  }

  const { place, label } = reference;
  // Our first error in each file.
  const firstIn = paths.map((_, k) => errors.find((error) => paths.indexOf(error.path) === k)?.error);
  // Every file before the reference's (all of them, when the engines accept): the engines accept it, so
  // our first error there, if any, must be an intended difference.
  let explained: string | undefined;
  const end = place === null ? paths.length : place[0];
  for (let k = 0; k < end; k++) {
    const error = firstIn[k];
    if (error === undefined) continue;
    const difference = DIFFERENCES.find((d) => d.ours(error));
    if (difference === undefined)
      return {
        kind: "mismatch",
        detail: `the engines accept ${paths[k]} (${label}); we report ${error.message} there`,
      };
    explained ??= difference.id;
  }
  const outcome = (): Outcome => (explained === undefined ? { kind: label } : { kind: "difference", id: explained });
  if (place === null) return outcome();
  // The reference's file: our first error there is on the engines' line, or before it, explained.
  const error = firstIn[place[0]];
  if (error === undefined)
    return { kind: "mismatch", detail: `the engines reject at ${where(place)} (${label}); we accept that file` };
  if (error.start.row === place[1]) return outcome();
  if (error.start.row < place[1]) {
    const difference = DIFFERENCES.find((d) => d.orLater === true && d.ours(error));
    if (difference !== undefined) return { kind: "difference", id: explained ?? difference.id };
  }
  return {
    kind: "mismatch",
    detail: `the engines' first syntax error is at ${where(place)} (${label}); ours there, at line ${error.start.row}: ${error.message}`,
  };
};

/** Compares a single document, as `schema.prisma`. */
const compare = (text: string, answer: EngineAnswer, normalised = true): Outcome =>
  compareFiles([["schema.prisma", text]], answer, normalised);

const loaded = loadEngines();
const skipped = loaded.ok ? "" : ` (skipped: ${loaded.reason})`;

const mutants = allMutants();

const tally = (outcomes: Outcome[]) => {
  const counts: Record<string, number> = {};
  for (const outcome of outcomes) {
    const key = outcome.kind === "difference" ? outcome.id : outcome.kind;
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
};

describe("the allowlist", () => {
  it.each([
    ['generator g { provider = "x"\n}\n', "D-1"],
    ['generator g { /* a\n  provider = "x" // */\n}\n', "D-2"],
    ['generator g { /* c\n// */\n  provider = "x"\n}\n', "D-2"],
  ])("matches %j, which both engines accept, as %s", (text, id) => {
    expect(compare(text, { "6": [], "7": [] })).toEqual({ kind: "difference", id });
  });

  it.each([
    ['generator g { /* a\n  provider = "x"\n  */\n}\n', 3],
    ["generator g { /* a\n// x\n  bad bad\n*/\n}\n", 3],
    ['generator g { /* a\n\n\n  provider = "x" // */\n  bad bad\n}\n', 5],
  ])("matches %j as D-2 when the engines reject it later, on line %i", (text, line) => {
    const bad: GoldenError = [line, "Error validating: This line is not a valid definition within a generator."];
    expect(compare(text, { "6": [bad], "7": [bad] })).toEqual({ kind: "difference", id: "D-2" });
  });

  it("matches D-2 where only Prisma 6 rejects (an object, which 7 reads): the union accepts", () => {
    const text = 'generator g { /* a\n  provider = "x"\n  x = { a: 1 } // */\n}\n';
    const bad: GoldenError = [3, "Error validating: This line is not a valid definition within a generator."];
    expect(compare(text, { "6": [bad], "7": [] })).toEqual({ kind: "difference", id: "D-2" });
  });

  it("matches D-2 where only Prisma 6 rejects, on a line hidden from 7", () => {
    const text = 'datasource d { /* a\n  provider = "postgresql" // */\n  url = env("X") bad\n}\n';
    const bad: GoldenError = [3, "Error validating: This line is not a valid definition within a datasource."];
    expect(compare(text, { "6": [bad], "7": [] })).toEqual({ kind: "difference", id: "D-2" });
  });
});

describe("the acceptance differential: mutants (engine answers from verdicts.golden.json)", () => {
  const golden = readGolden();
  const outcomes = mutants.map(
    (mutant) =>
      [
        mutant,
        compareFiles(mutant.files ?? [[mutant.source, mutant.text]], golden[mutant.id]!, !mutant.exempt, mutant.source),
      ] as const,
  );

  it("covers every mutant, each of a covered document", () => {
    expect(mutants.filter((mutant) => !COVERED.some((document) => document.name === mutant.source))).toEqual([]);
    for (const mutant of mutants) expect(golden[mutant.id]?.hash, mutant.id).toBe(mutant.hash);
  });

  it("agrees with the engines on every mutant, apart from the allowlisted differences", () => {
    const mismatches = outcomes
      .filter(([, outcome]) => outcome.kind === "mismatch")
      .map(([mutant, outcome]) => `${mutant.id}: ${(outcome as { detail: string }).detail}`);
    expect(mismatches).toEqual([]);
  });

  it("pins the counts", () => {
    const single = outcomes.filter(([mutant]) => mutant.files === undefined).map(([, outcome]) => outcome);
    const sets = outcomes.filter(([mutant]) => mutant.files !== undefined).map(([, outcome]) => outcome);
    expect(tally(single)).toEqual({ agreed: 2034, "hidden-from-7": 13, "D-1": 3 });
    expect(tally(sets)).toEqual({ agreed: 497, "hidden-from-7": 3 });
  });
});

/** Inline schema folders that pin the file rule against the engines: each must be "agreed". */
const DS = 'datasource db {\n  provider = "sqlite"\n}\n';
const MODEL = "model A {\n  id Int @id\n}\n";
const INLINE_SETS: readonly (readonly [name: string, files: readonly SchemaFile[]])[] = [
  [
    "an error in the second file only",
    [
      ["db.prisma", DS],
      ["a.prisma", "model A {\n  id Int @id\n  bad bad bad\n}\n"],
    ],
  ],
  [
    "errors in both files: the first file's, at a later line",
    [
      ["a.prisma", `${DS}\n\nfoo\n`],
      ["b.prisma", "bar\n"],
    ],
  ],
  [
    "errors in both files, given in reverse path order",
    [
      ["z.prisma", "model Z {\n  id Int @id\n  x\n}\n"],
      ["a.prisma", `${DS}foo\n`],
    ],
  ],
  [
    "a block left open at the end of a file, and a stray } in the next",
    [
      ["a.prisma", `${DS}model A {\n  id Int @id\n`],
      ["b.prisma", "}\n"],
    ],
  ],
  [
    "an empty file",
    [
      ["empty.prisma", ""],
      ["db.prisma", DS],
      ["a.prisma", MODEL],
    ],
  ],
  [
    "a CRLF file next to an LF one, with an error in the CRLF one",
    [
      ["db.prisma", DS],
      ["crlf.prisma", "model A {\r\n  id Int @id\r\n  x\r\n}\r\n"],
    ],
  ],
  [
    "a datasource with a url in the second file, an error after it",
    [
      ["a.prisma", MODEL],
      ["db.prisma", 'datasource db {\n  provider = "sqlite"\n  url = "file:x"\n}\nfoo\n'],
    ],
  ],
];

describe("the allowlist across files", () => {
  const files = (first: string, second: string): SchemaFile[] => [
    ["a.prisma", first],
    ["b.prisma", second],
  ];
  const bad = (line: number, path: string): GoldenError => [
    line,
    "Error validating: This line is invalid. It does not start with any known Prisma schema keyword.",
    path,
  ];

  it("is a mismatch when our first error is in a later file than the engines'", () => {
    const outcome = compareFiles(files(MODEL, "foo\n"), { "6": [bad(3, "a.prisma")], "7": [bad(3, "a.prisma")] });
    expect(outcome.kind).toBe("mismatch");
  });

  it("is a mismatch when our first error is in an earlier file that the engines accept, and no difference explains it", () => {
    const outcome = compareFiles(files("foo\n", "bar\n"), { "6": [bad(1, "b.prisma")], "7": [bad(1, "b.prisma")] });
    expect(outcome.kind).toBe("mismatch");
  });

  it("matches D-2 in the first file when the engines' first error is in the second", () => {
    const outcome = compareFiles(files('generator g { /* a\n  provider = "x" // */\n}\n', "bar\n"), {
      "6": [bad(1, "b.prisma")],
      "7": [bad(1, "b.prisma")],
    });
    expect(outcome).toEqual({ kind: "difference", id: "D-2" });
  });

  it("matches D-1 in the first file when the engines' first error is in the second", () => {
    const outcome = compareFiles(files('generator g { provider = "x"\n}\n', "bar\n"), {
      "6": [bad(1, "b.prisma")],
      "7": [bad(1, "b.prisma")],
    });
    expect(outcome).toEqual({ kind: "difference", id: "D-1" });
  });

  it("is a mismatch when a difference explains the first file's error but our error in the second is on another line", () => {
    const outcome = compareFiles(files('generator g { provider = "x"\n}\n', "model B {\n}\nbar\n"), {
      "6": [bad(1, "b.prisma")],
      "7": [bad(1, "b.prisma")],
    });
    expect(outcome.kind).toBe("mismatch");
  });

  it("is a mismatch when a difference explains the first file's error but we accept the second", () => {
    const outcome = compareFiles(files('generator g { provider = "x"\n}\n', MODEL), {
      "6": [bad(1, "b.prisma")],
      "7": [bad(1, "b.prisma")],
    });
    expect(outcome.kind).toBe("mismatch");
  });

  it("is a mismatch when the engines accept every file and only the first file's error is explained", () => {
    const outcome = compareFiles(files('generator g { provider = "x"\n}\n', "bar\n"), { "6": [], "7": [] });
    expect(outcome.kind).toBe("mismatch");
  });

  it("reads an error with no path as the home file's", () => {
    const answer = { "6": [[1, bad(1, "")[1]] as GoldenError], "7": [[1, bad(1, "")[1]] as GoldenError] };
    expect(compareFiles(files(MODEL, "bar\n"), answer, true, "b.prisma")).toEqual({ kind: "agreed" });
    expect(compareFiles(files(MODEL, "bar\n"), answer).kind).toBe("mismatch");
  });
});

describe.skipIf(!loaded.ok)(
  `the acceptance differential: the covered documents and folders, asked live${skipped}`,
  () => {
    const outcomes = new Map<string, Outcome>();
    const live = (name: string, files: readonly SchemaFile[]): Outcome => {
      if (!loaded.ok) throw new Error(loaded.reason);
      const cached = outcomes.get(name);
      if (cached !== undefined) return cached;
      const answer = {} as EngineAnswer;
      for (const version of ENGINE_VERSIONS)
        answer[version] = ask(loaded.engines[version], files).map((e) => [e.line, e.message, e.path] as GoldenError);
      const outcome = compareFiles(files, answer);
      outcomes.set(name, outcome);
      return outcome;
    };

    it.each(SINGLE_DOCUMENTS.map((document) => [document.name, document] as const))("%s", (name, document) => {
      expect(live(name, [[name, document.text]]).kind).not.toBe("mismatch");
    });

    it.each(COVERED_SETS.map((set) => [set.name, set] as const))("the folder %s, whole", (name, set) => {
      expect(live(name, set.files).kind).not.toBe("mismatch");
    });

    it.each(INLINE_SETS)("the inline folder: %s", (name, files) => {
      expect(live(`inline: ${name}`, files)).toEqual({ kind: "agreed" });
    });

    it("reports errors in the order the files were given, not by path, on both engines", () => {
      if (!loaded.ok) throw new Error(loaded.reason);
      const [, files] = INLINE_SETS.find(([name]) => name === "errors in both files, given in reverse path order")!;
      for (const version of ENGINE_VERSIONS)
        expect(
          ask(loaded.engines[version], files).map((e) => [e.path, e.line]),
          `engine ${version}`,
        ).toEqual([
          ["z.prisma", 3],
          ["a.prisma", 4],
        ]);
    });

    it("pins the counts", () => {
      const single = SINGLE_DOCUMENTS.map((document) => live(document.name, [[document.name, document.text]]));
      expect(tally(single)).toEqual({ agreed: 86 });
      expect(tally(COVERED_SETS.map((set) => live(set.name, set.files)))).toEqual({ agreed: 3 });
    });
  },
);
