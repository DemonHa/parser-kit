// The corpus against the engines: the manifest (corpus/corpus.ts) and the .prisma files on disk agree,
// every entry has its pinned verdict on each engine, every engine message classifies, and each
// prisma-engines test file still gets, from engine 7 on its raw text, the errors it recorded.

import { readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { CORPUS, CORPUS_DIR, schemaFiles } from "./corpus/corpus";
import { classify } from "./oracle/classes";
import { ask, ENGINE_VERSIONS, loadEngines } from "./oracle/engines";

const loaded = loadEngines();
const skipped = loaded.ok ? "" : ` (skipped: ${loaded.reason})`;
const engines = () => {
  if (!loaded.ok) throw new Error(loaded.reason);
  return loaded.engines;
};

const schemasOnDisk = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return schemasOnDisk(path);
    return name.endsWith(".prisma") ? [relative(CORPUS_DIR, path).split("\\").join("/")] : [];
  });

/** The errors a prisma-engines validation test recorded in its trailing comment: `[line, message]`. */
const recordedErrors = (text: string): [number, string][] => {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: the recorded output has ANSI colours.
  const plain = text.replace(/\u001b\[[0-9;]*m/g, "");
  return [...plain.matchAll(/^\/\/ error: (.*)\n(?:\/\/(?! error: ).*\n)*?\/\/\s+-->\s+schema\.prisma:(\d+)$/gm)].map(
    (m) => [Number(m[2]), m[1]!.trimEnd()],
  );
};

describe("the corpus manifest", () => {
  it("lists every .prisma file in the corpus folder, and no other", () => {
    const listed = CORPUS.flatMap((entry) => (entry.files ?? [""]).map((f) => (f ? `${entry.path}/${f}` : entry.path)));
    expect(listed.sort()).toEqual(schemasOnDisk(CORPUS_DIR).sort());
  });

  it("has no entry twice", () => {
    expect(new Set(CORPUS.map((e) => e.path)).size).toBe(CORPUS.length);
  });

  it("puts each file in the folder its group names", () => {
    for (const entry of CORPUS) expect(entry.path.split("/")[0]).toBe(entry.group);
  });

  it("gives every multi-file set its files, and only multi-file sets", () => {
    for (const entry of CORPUS) expect(entry.files !== undefined, entry.path).toBe(entry.group === "multi");
  });

  it("reads a recorded expectation from a prisma-engines test", () => {
    const text = 'model A {\n  b Foo\n}\n\n// error: Type "Foo" is wrong.\n//   -->  schema.prisma:2\n//    | \n';
    expect(recordedErrors(text)).toEqual([[2, 'Type "Foo" is wrong.']]);
  });
});

describe.skipIf(!loaded.ok)(`the corpus on the engines${skipped}`, () => {
  it.each(CORPUS.map((entry) => [entry.path, entry] as const))("%s has its pinned verdicts", (_, entry) => {
    const files = schemaFiles(entry);
    for (const version of ENGINE_VERSIONS) {
      const errors = ask(engines()[version], files);
      expect(errors.length === 0 ? "valid" : "invalid", `engine ${version}: ${JSON.stringify(errors)}`).toBe(
        entry.verdict[version],
      );
      for (const error of errors) expect(() => classify(error.message)).not.toThrow();
    }
  });

  it.each(CORPUS.filter((entry) => entry.group === "engine-tests").map((entry) => [entry.path, entry] as const))(
    "%s gets the errors it recorded, from engine 7 on its raw text",
    (_, entry) => {
      const [[path, text]] = schemaFiles(entry) as [[string, string]];
      const errors = ask(engines()["7"], [[path, text]], { normalise: false });
      expect(errors.map((e) => [e.line, e.message])).toEqual(recordedErrors(text));
    },
  );

  it("pins a datasource error that only the raw text shows", () => {
    const entry = CORPUS.find((e) => e.path === "engine-tests/datasource/url_same_as_shadow.prisma")!;
    const files = schemaFiles(entry);
    expect(ask(engines()["7"], files, { normalise: false }).map((e) => classify(e.message).class)).toEqual(["config"]);
    expect(entry.verdict["7"]).toBe("valid");
  });
});
