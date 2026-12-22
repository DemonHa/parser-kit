import { stripSpans } from "@parser-kit/core";
import { describe, expect, it } from "vitest";
import type { Metadata } from "../src/index";
import { dbml } from "../src/index";
import { id, only, parse, parseError, span } from "./helpers";

// `Metadata` blocks, as `@dbml/core` 13.1.1 reads them.

const metadata = (text: string): Metadata => only(text, "metadata");
const prop = (key: string, value: object) => ({ type: "property", key: id(key), value });

describe("Metadata", () => {
  it("parses a block for each target kind", () => {
    expect(metadata("Metadata Table users {\n  owner: 'scott'\n  note: 'scott is the owner'\n}")).toEqual({
      type: "metadata",
      target: "table",
      name: [id("users")],
      items: [
        prop("owner", { kind: "string", value: "scott" }),
        prop("note", { kind: "string", value: "scott is the owner" }),
      ],
    });
    const targets = ["Table s.t", "Column t.c", "Column s.t.c", "TableGroup g", "Note n", "Ref r", "Dep d"].map(
      (target) => {
        const element = metadata(`Metadata ${target} {\n  k: 1\n}`);
        return [element.target, element.name.map((part) => part.value).join(".")];
      },
    );
    expect(targets).toEqual([
      ["table", "s.t"],
      ["column", "t.c"],
      ["column", "s.t.c"],
      ["tableGroup", "g"],
      ["note", "n"],
      ["ref", "r"],
      ["dep", "d"],
    ]);
  });

  it("reads the values a custom property takes", () => {
    expect(
      metadata(
        "Metadata Column users.id {\n  pii: true\n  masking: 'partial'\n  n: -1.5\n  p: +2\n  color: #3498DB\n  dq: \"x\"\n  z: none\n  F: FALSE\n}",
      ).items,
    ).toEqual([
      prop("pii", { kind: "boolean", value: true }),
      prop("masking", { kind: "string", value: "partial" }),
      prop("n", { kind: "number", value: -1.5, raw: "-1.5" }),
      prop("p", { kind: "number", value: 2, raw: "+2" }),
      prop("color", { kind: "color", value: "#3498DB" }),
      prop("dq", { kind: "string", value: "x", doubleQuoted: true }),
      prop("z", { kind: "identifier", value: id("none") }),
      prop("F", { kind: "boolean", value: false }),
    ]);
  });

  it("keeps keys as written, duplicates included, and takes an empty or one-line body", () => {
    expect(metadata("Metadata Table a {\n  Owner: 'x'\n  Owner: 'y'\n}").items).toEqual([
      prop("Owner", { kind: "string", value: "x" }),
      prop("Owner", { kind: "string", value: "y" }),
    ]);
    expect(metadata("Metadata Table a {}").items).toEqual([]);
    expect(metadata("Metadata Table a {\n}").items).toEqual([]);
    expect(metadata("Metadata Table a { k: 1 }").items).toEqual([prop("k", { kind: "number", value: 1 })]);
  });

  it("matches the keywords in any case, and takes quoted names", () => {
    expect(metadata("metadata tablegroup g { k: 1 }").target).toBe("tableGroup");
    expect(metadata("METADATA TABLE a { k: 1 }").target).toBe("table");
    expect(metadata('Metadata Column "my table"."my col" { k: 1 }').name).toEqual([
      id("my table", true),
      id("my col", true),
    ]);
  });

  it("lets line breaks separate the header's parts, and surround a key's colon", () => {
    const expected = metadata("Metadata Table a {\n  k: 1\n}");
    expect(metadata("Metadata\nTable\na\n{\n  k: 1\n}")).toEqual(expected);
    expect(metadata("Metadata Table a {\n  k\n  : 1\n}")).toEqual(expected);
    expect(metadata("Metadata Table a {\n  k:\n  1\n}")).toEqual(expected);
  });

  it("spans every part", () => {
    const element = parse("Metadata Column t.c {\n  pii: true\n}").elements[0] as Metadata;
    expect(element.span).toEqual(span(1, 0, 3, 1));
    expect(element.name.map((part) => part.span)).toEqual([span(1, 16, 1, 17), span(1, 18, 1, 19)]);
    expect(element.items[0]!.span).toEqual(span(2, 2, 2, 11));
    expect(element.items[0]!.value.span).toEqual(span(2, 7, 2, 11));
  });
});

describe("Metadata errors", () => {
  const kinds = '"Table", "Column", "TableGroup", "Note", "Ref" or "Dep"';

  it("needs a known target kind and a name", () => {
    expect(parseError("Metadata Enum e { k: 1 }")).toEqual({
      msg: `Expected ${kinds} but found "Enum"`,
      start: { row: 1, col: 9 },
    });
    expect(parseError("Metadata a { k: 1 }").msg).toBe(`Expected ${kinds} but found "a"`);
    expect(parseError('Metadata "Table" a { k: 1 }').msg).toBe(`Expected ${kinds} but found a quoted identifier`);
    expect(parseError("Metadata Table { k: 1 }").msg).toBe('Expected a name but found "{"');
  });

  it("takes no alias, settings list or : form, and at most three name parts", () => {
    expect(parseError("Metadata Table a as A { k: 1 }").msg).toBe('Expected "." or "{" but found "as"');
    expect(parseError("Metadata Table a [k: 1] { j: 2 }").msg).toBe('Expected "." or "{" but found "["');
    expect(parseError("Metadata Table a: k").msg).toBe('Expected "." or "{" but found ":"');
    expect(parseError("Metadata Column x.s.b.id { k: 1 }")).toEqual({
      msg: 'Expected "{" but found "."',
      start: { row: 1, col: 21 },
    });
  });

  it("takes one key: value per line, with a one-word key and a literal value", () => {
    expect(parseError("Metadata Table a { k: 1 j: 2 }").msg).toBe('Expected a new line or "}" but found "j"');
    expect(parseError("Metadata Table a { k: 1, j: 2 }").msg).toBe('Expected a new line or "}" but found ","');
    expect(parseError("Metadata Table a {\n  my key: 1\n}").msg).toBe('Expected ":" but found "key"');
    expect(parseError("Metadata Table a {\n  k\n}").msg).toBe('Expected ":" but found a new line');
    expect(parseError("Metadata Table a {\n  'k': 1\n}").msg).toBe("Expected a property but found a string");
    expect(parseError("Metadata Table a { k: word }").msg).toBe(
      'Expected a string, a number, a boolean, a color or "none" but found "word"',
    );
    expect(parseError("Metadata Table a { k: null }").msg).toBe(
      'Expected a string, a number, a boolean, a color or "none" but found "null"',
    );
    expect(parseError("Metadata Table a { k: `x` }").msg).toBe(
      'Expected a string, a number, a boolean, a color or "none" but found an expression',
    );
    expect(parseError("Metadata Table a { k: 'x' 'y' }").msg).toBe('Expected a new line or "}" but found a string');
    expect(parseError("Metadata Table a {\n  Note { 'x' }\n}").msg).toBe('Expected ":" but found "{"');
  });
});

describe("Metadata and Object.prototype names", () => {
  it("reads constructor and __proto__ as neither a kind nor a known key", () => {
    const kinds = '"Table", "Column", "TableGroup", "Note", "Ref" or "Dep"';
    for (const word of ["constructor", "__proto__", "toString"]) {
      const text = `Metadata ${word} a {\n  k: 1\n}`;
      expect(parseError(text)).toEqual({ msg: `Expected ${kinds} but found "${word}"`, start: { row: 1, col: 9 } });
      expect(dbml.diagnose(text).errors.map((error) => error.msg)).toEqual([`Expected ${kinds} but found "${word}"`]);
    }
    expect(metadata("Metadata Table a {\n  constructor: 1\n  __proto__: 'x'\n}").items).toEqual([
      prop("constructor", { kind: "number", value: 1 }),
      prop("__proto__", { kind: "string", value: "x" }),
    ]);
  });
});

describe("Metadata known keys", () => {
  it("types each kind's known keys as @dbml/core does, keys lowercased, other keys free", () => {
    expect(metadata("Metadata Table a {\n  Note: 'x'\n  HeaderColor: #abc\n  color: 1\n}").items).toEqual([
      prop("note", { kind: "string", value: "x" }),
      prop("headercolor", { kind: "color", value: "#abc" }),
      prop("color", { kind: "number", value: 1 }),
    ]);
    expect(metadata('Metadata Column t.c {\n  note: "dq"\n  headercolor: 1\n}').items).toEqual([
      prop("note", { kind: "string", value: "dq", doubleQuoted: true }),
      prop("headercolor", { kind: "number", value: 1 }),
    ]);
    expect(metadata("Metadata Note n {\n  color: none\n  note: 1\n}").items).toEqual([
      prop("color", { kind: "identifier", value: id("none") }),
      prop("note", { kind: "number", value: 1 }),
    ]);
    expect(metadata("Metadata Ref r {\n  color: #fff\n  note: 'x'\n  headercolor: 1\n}").items).toHaveLength(3);
  });

  it("rejects a known key's value of the wrong type", () => {
    const cases: [string, string][] = [
      ["Metadata Table a { note: true }", 'Expected a string but found "true"'],
      ["Metadata Table a { headercolor: 'red' }", "Expected a color but found a string"],
      ["Metadata Table a { headercolor: none }", 'Expected a color but found "none"'],
      ["Metadata Column t.c { note: #fff }", 'Expected a string but found "#fff"'],
      ["Metadata TableGroup g { color: none }", 'Expected a color but found "none"'],
      ["Metadata TableGroup g { note: 1 }", 'Expected a string but found "1"'],
      ["Metadata Note n { color: 'red' }", 'Expected a color or "none" but found a string'],
      ["Metadata Ref r { color: none }", 'Expected a color but found "none"'],
      ["Metadata Ref r { note: 1 }", 'Expected a string but found "1"'],
      ["Metadata Dep d { color: 1 }", 'Expected a color but found "1"'],
      ["Metadata Dep d { NOTE: true }", 'Expected a string but found "true"'],
    ];
    expect(cases.map(([text]) => parseError(text).msg)).toEqual(cases.map(([, msg]) => msg));
  });
});

describe("Keywords stay names", () => {
  for (const word of ["metadata", "Metadata", "column", "dep"]) {
    it(`keeps ${word} usable as a name`, () => {
      const doc = dbml.parse(
        `Table ${word} as ${word} {\n  ${word} int [note: '${word}']\n}\nenum e {\n  ${word}\n}\nMetadata Column ${word}.${word} {\n  ${word}: 1\n}`,
      );
      expect(doc.elements.map((element) => element.type)).toEqual(["table", "enum", "metadata"]);
    });
  }
});

describe("Metadata recovery", () => {
  it("drops a bad line and keeps the rest", () => {
    const { ast, errors } = dbml.diagnose("Metadata Table a {\n  k: 1\n  j: word\n  m: 2\n}\nTable t {\n  id int\n}");
    expect(errors.map(({ msg, start }) => ({ msg, start }))).toEqual([
      { msg: 'Expected a string, a number, a boolean, a color or "none" but found "word"', start: { row: 3, col: 5 } },
    ]);
    expect(stripSpans(ast).elements.map((element) => element.type)).toEqual(["metadata", "table"]);
    expect((ast.elements[0] as Metadata).items).toHaveLength(2);
  });

  it("drops a block with a bad header and resumes at the next element", () => {
    const { ast, errors } = dbml.diagnose("Metadata Enum e {\n  k: 1\n}\nMetadata Table a {\n  k: 1\n}");
    expect(errors.map((error) => error.msg)).toEqual([
      'Expected "Table", "Column", "TableGroup", "Note", "Ref" or "Dep" but found "Enum"',
    ]);
    expect(ast.elements.map((element) => element.type)).toEqual(["metadata"]);
  });

  it("reports an unclosed block once", () => {
    const { ast, errors } = dbml.diagnose("Metadata Table a {\n  k: 1\n");
    expect(errors.map((error) => error.msg)).toEqual(['Expected "}" but found end of input']);
    expect((ast.elements[0] as Metadata).items).toHaveLength(1);
  });
});
