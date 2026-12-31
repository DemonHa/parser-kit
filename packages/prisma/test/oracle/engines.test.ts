// The oracle's engines: the alias guard (each alias is the registry copy at its pin) and the smoke
// test (what both engines say about database.io's schema and a known syntax error). Where the
// engines can't load on this Node, the smoke tests skip with the reason in their title.

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import config from "../../../../scripts/prisma-oracle.json";
import { CORPUS_DIR } from "../corpus/corpus";
import { classify } from "./classes";
import { ALIASES, ask, ENGINE_VERSIONS, loadEngines, parseErrors } from "./engines";

const require = createRequire(import.meta.url);
const loaded = loadEngines();
if (!loaded.ok) console.warn(`prisma oracle: skipping the engine tests: ${loaded.reason}`);
const skipped = loaded.ok ? "" : ` (skipped: ${loaded.reason})`;
const engines = () => {
  if (!loaded.ok) throw new Error(loaded.reason);
  return loaded.engines;
};

describe("the engine aliases", () => {
  it.each(ENGINE_VERSIONS)("%s is the pinned @prisma/prisma-schema-wasm from the registry", (version) => {
    const pin = config.engines[version];
    expect(ALIASES[version]).toBe(pin.alias);
    const manifest = require(`${pin.alias}/package.json`);
    expect(manifest.name).toBe(pin.package);
    expect(manifest.version).toBe(pin.version);
    expect(require.resolve(pin.alias)).toContain(`/.pnpm/@prisma+prisma-schema-wasm@${pin.version}/`);
  });
});

describe("parseErrors", () => {
  it("keeps every error's first line, file and line", () => {
    const message =
      'error: Error parsing attribute "@relation": The `onDelete` referential action must not be `SetNull`.\nEither choose another.\n\n  -->  a.prisma:8\n   | \n 8 |   x\n   | \nerror: Type "Foo" is neither a built-in type, nor refers to another model, composite type, or enum.\n  -->  b.prisma:3\n   | \n\nValidation Error Count: 2';
    expect(parseErrors(message)).toEqual([
      {
        message: 'Error parsing attribute "@relation": The `onDelete` referential action must not be `SetNull`.',
        path: "a.prisma",
        line: 8,
      },
      {
        message: 'Type "Foo" is neither a built-in type, nor refers to another model, composite type, or enum.',
        path: "b.prisma",
        line: 3,
      },
    ]);
  });

  it("throws when an error has no location, rather than dropping it", () => {
    const message =
      'error: Type "Foo" is wrong.\n  -->  a.prisma:3\n   | \nerror: Something with no location.\n\nValidation Error Count: 2';
    expect(() => parseErrors(message)).toThrow(/2 errors but 1 location/);
  });

  it("throws on a message with no error in it", () => {
    expect(() => parseErrors("something else")).toThrow(/no error line/);
  });
});

describe.skipIf(!loaded.ok)(`the engines${skipped}`, () => {
  const databaseIo = readFileSync(join(CORPUS_DIR, "database-io/schema.prisma"), "utf8");
  const syntaxError = "model A {\n  id Int @id\n  a b c d\n}\n";

  it("load at their pinned versions", () => {
    for (const version of ENGINE_VERSIONS)
      expect(engines()[version].packageVersion).toBe(config.engines[version].version);
  });

  it("accept database.io's schema on 6 as it is, and on 7 only once normalised", () => {
    const files = [["schema.prisma", databaseIo]] as const;
    expect(ask(engines()["6"], files, { normalise: false })).toEqual([]);
    const raw7 = ask(engines()["7"], files, { normalise: false });
    expect(raw7.map((e) => [e.line, classify(e.message).class])).toEqual([[7, "config"]]);
    expect(raw7[0]!.message).toMatch(/^The datasource property `url` is no longer supported in schema files\./);
    expect(ask(engines()["7"], files)).toEqual([]);
    expect(ask(engines()["6"], files)).toEqual([]);
  });

  it("reject a known syntax error on both, classed syntax, on its line", () => {
    for (const version of ENGINE_VERSIONS) {
      const errors = ask(engines()[version], [["schema.prisma", syntaxError]]);
      expect(errors.map((e) => [e.line, classify(e.message).class])).toEqual([[3, "syntax"]]);
    }
  });

  it("report a line after an inserted url (engine 6) at its original line", () => {
    const text = 'datasource db {\n  provider = "sqlite"\n}\n\nmodel A {\n  id Int @id\n  b Foo\n}\n';
    for (const version of ENGINE_VERSIONS) {
      const errors = ask(engines()[version], [["schema.prisma", text]]);
      expect(
        errors.map((e) => e.line),
        `engine ${version}`,
      ).toEqual([7]);
    }
  });

  it("format each file they are given", () => {
    for (const version of ENGINE_VERSIONS)
      expect(engines()[version].format([["a.prisma", "model   A {\n id Int @id\n}\n"]])).toEqual([
        ["a.prisma", "model A {\n  id Int @id\n}\n"],
      ]);
  });

  it("give a model's DMMF", () => {
    for (const version of ENGINE_VERSIONS) {
      const dmmf = engines()[version].dmmf([["a.prisma", "model A {\n  id Int @id\n}\n"]]);
      expect(dmmf.datamodel.models.map((m: { name: string }) => m.name)).toEqual(["A"]);
    }
  });
});
