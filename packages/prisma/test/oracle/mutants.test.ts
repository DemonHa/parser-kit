import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import config from "../../../../scripts/prisma-oracle.json";
import { CORPUS, mutatedEntries, schemaFiles } from "../corpus/corpus";
import { classify } from "./classes";
import { allMutants, mutantsOf, setHash, textHash } from "./mutants";
import { formatGolden, GOLDEN_PATH, readGolden } from "./verdicts";

const doc =
  'datasource db {\n  provider = "sqlite"\n}\n\nmodel User {\n  id    Int    @id @default(autoincrement())\n  email String @unique\n  posts Post[]\n}\n\nmodel Post {\n  id       Int  @id\n  author   User @relation(fields: [authorId], references: [id])\n  authorId Int\n}\n';

describe("mutantsOf", () => {
  it("makes the configured number of distinct mutants, none equal to the document", () => {
    const mutants = mutantsOf("x.prisma", doc);
    expect(mutants).toHaveLength(config.mutantsPerFile);
    const texts = new Set(mutants.map((m) => m.text));
    expect(texts.size).toBe(mutants.length);
    expect(texts.has(doc)).toBe(false);
  });

  it("is deterministic, seeded by the path alone", () => {
    expect(mutantsOf("x.prisma", doc)).toEqual(mutantsOf("x.prisma", doc));
    expect(mutantsOf("y.prisma", doc).map((m) => m.text)).not.toEqual(mutantsOf("x.prisma", doc).map((m) => m.text));
  });

  it("gives stable ids and hashes", () => {
    const [first] = mutantsOf("x.prisma", doc);
    expect(first!.id).toBe("x.prisma#0");
    expect(first!.hash).toBe(textHash(first!.text));
    expect(first!.hash).toMatch(/^[0-9a-f]{16}$/);
  });

  it("uses every operator", () => {
    const ops = new Set(mutantsOf("x.prisma", doc).map((m) => m.op));
    expect([...ops].sort()).toEqual(["delete-token", "drop-line", "duplicate-line", "splice-keyword"]);
  });

  it("marks a dropped or duplicated datasource line exempt from normalisation, and nothing else", () => {
    for (const m of mutantsOf("x.prisma", doc)) {
      const datasourceLine = (m.op === "drop-line" || m.op === "duplicate-line") && m.line! <= 3;
      expect(m.exempt, `${m.id} (${m.op} on line ${m.line})`).toBe(datasourceLine);
    }
  });
});

describe("the corpus's mutants", () => {
  const mutants = allMutants();

  it("draw only from the valid documents of the mutated groups, every file of a set included", () => {
    const sources = new Set(mutants.map((m) => m.source));
    expect([...sources].sort()).toEqual(
      mutatedEntries()
        .flatMap((e) => schemaFiles(e).map(([path]) => path))
        .sort(),
    );
    expect(mutatedEntries().filter((e) => e.group === "multi")).toHaveLength(3);
    expect(CORPUS.some((e) => e.group === "engine-tests" && sources.has(e.path))).toBe(false);
  });

  it("give a set file's mutant the whole set, in order, with only that file mutated, and hash the whole set", () => {
    for (const entry of mutatedEntries().filter((e) => e.files !== undefined)) {
      const files = schemaFiles(entry);
      for (const [k, [path, text]] of files.entries()) {
        const own = mutants.filter((m) => m.source === path);
        expect(own.map((m) => m.text)).toEqual(mutantsOf(path, text).map((m) => m.text));
        for (const mutant of own) {
          const expected = files.map((file, j) => (j === k ? ([path, mutant.text] as const) : file));
          expect(mutant.files).toEqual(expected);
          expect(mutant.hash).toBe(setHash(expected));
        }
      }
    }
    expect(mutants.filter((m) => m.files === undefined).every((m) => m.hash === textHash(m.text))).toBe(true);
  });

  it("change a set mutant's hash when a sibling, the file list or its order changes", () => {
    const a = [
      ["s/a.prisma", "model A {\n  id Int @id\n}\n"],
      ["s/b.prisma", "model B {\n  id Int @id\n}\n"],
    ] as const;
    const hash = setHash(a);
    expect(setHash([a[0], [a[1][0], `${a[1][1]}\n`]])).not.toBe(hash);
    expect(setHash([a[1], a[0]])).not.toBe(hash);
    expect(setHash([a[0]])).not.toBe(hash);
    expect(setHash([a[0], ["s/c.prisma", a[1][1]]])).not.toBe(hash);
  });

  it(`stay under the cap of ${config.mutantCap}`, () => {
    expect(mutants.length).toBeLessThanOrEqual(config.mutantCap);
  });

  it("don't depend on the other files", () => {
    const [entry] = mutatedEntries();
    const [[path, text]] = schemaFiles(entry!) as [[string, string]];
    expect(mutants.filter((m) => m.source === entry!.path)).toEqual(mutantsOf(path, text));
  });

  it("each have a row in verdicts.golden.json with their text's hash, and the golden has no other row", () => {
    const golden = readGolden();
    const update = `: run pnpm oracle:prisma --update (${GOLDEN_PATH})`;
    const missing = mutants.filter((m) => golden[m.id]?.hash !== m.hash).map((m) => m.id);
    expect(missing, `mutants with no row or a stale one${update}`).toEqual([]);
    const ids = new Set(mutants.map((m) => m.id));
    expect(
      Object.keys(golden).filter((id) => !ids.has(id)),
      `rows with no mutant${update}`,
    ).toEqual([]);
  });

  it("have engine messages that every one classify", () => {
    const golden = readGolden();
    const messages = new Set(Object.values(golden).flatMap((row) => [...row["6"], ...row["7"]].map(([, m]) => m)));
    for (const message of messages) expect(() => classify(message)).not.toThrow();
  });
});

it("the golden is laid out as the oracle writes it: LF-only, one row per line, in mutant order", () => {
  const text = readFileSync(GOLDEN_PATH, "utf8");
  expect(text.includes("\r")).toBe(false);
  const golden = readGolden();
  const rows = allMutants()
    .filter((m) => golden[m.id])
    .map((m) => [m.id, golden[m.id]!] as const);
  expect(text, "the golden's layout: run pnpm oracle:prisma --update").toBe(formatGolden(rows));
});
