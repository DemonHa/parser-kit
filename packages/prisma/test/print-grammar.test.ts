import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createInputStream } from "@parser-kit/core";
import { describe, expect, it } from "vitest";
import { prismaLexer } from "../src/index";
import { isBareName } from "../src/text";

// Keeps the printer in step with what it reads only from tests: its modules import nothing from the
// lexer or the grammar at run time (only their types), and the bare-name rule it writes names by
// agrees with the lexer.

const PRINT = join(import.meta.dirname, "../src/print");

describe("src/print", () => {
  const files = readdirSync(PRINT).filter((file) => file.endsWith(".ts"));

  it.each(files)("%s imports only the AST's types, ../text, ./ and @parser-kit/core/print at run time", (file) => {
    const source = readFileSync(join(PRINT, file), "utf8");
    const imports = [...source.matchAll(/^import\s+(type\s+)?[^"]*?from\s+"([^"]+)";/gms)];
    const values = imports.filter(([, typeOnly]) => typeOnly === undefined).map(([, , from]) => from!);
    expect(
      values.filter((from) => !(from.startsWith("./") || from === "../text" || from === "@parser-kit/core/print")),
    ).toEqual([]);
  });
});

describe("isBareName against the lexer", () => {
  const SAMPLES = [
    "a",
    "A1",
    "my-field",
    "1abc",
    "123",
    "é",
    "日本",
    "_a",
    "a_b",
    "-a",
    "a.b",
    "a b",
    "",
    "1.5",
    "a-",
    "𝒜x",
  ];

  /** One token that is a name: an identifier, or digits alone. */
  const lexesAsName = (text: string): boolean => {
    try {
      const stream = prismaLexer.tokenize(createInputStream(text));
      const tokens = [];
      for (let token = stream.next(); token !== null; token = stream.next()) tokens.push(token);
      return (
        tokens.length === 1 &&
        tokens[0]!.value === text &&
        (tokens[0]!.type === "ident" || (tokens[0]!.type === "number" && /^[0-9]+$/.test(text)))
      );
    } catch {
      return false;
    }
  };

  it.each(SAMPLES)("%j", (name) => {
    expect(isBareName(name)).toBe(lexesAsName(name));
  });
});
