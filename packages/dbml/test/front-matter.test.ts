import { stripSpans } from "@parser-kit/core";
import { describe, expect, it } from "vitest";
import { type DbmlDocument, dbml, type FrontMatter, type FrontMatterEntry } from "../src/index";
import { ELEMENTS, elements, parseError, span } from "./helpers";

// Front matter: `key: value` lines between two `---` lines at the very start of
// a file, read the way `@dbml/parse` reads them (its lexer's `scanFrontMatter`
// and its `frontMatter` query).

const frontMatter = (text: string) => stripSpans(dbml.parse(text)).frontMatter;
const entries = (text: string) => frontMatter(text)?.entries.map(({ key, value }) => [key.value, value.value]);

describe("Front matter", () => {
  it("reads key: value lines before the elements", () => {
    const text = "---\ntitle: E-commerce database\nowner: data-team\n---\nTable orders {\n  id int\n}\n";
    expect(frontMatter(text)).toEqual({
      type: "frontMatter",
      entries: [
        { type: "entry", key: { value: "title" }, value: { value: "E-commerce database" } },
        { type: "entry", key: { value: "owner" }, value: { value: "data-team" } },
      ],
    });
    expect(elements(text).map((element) => element.type)).toEqual(["table"]);
  });

  it("exports its node types", () => {
    const doc: DbmlDocument = dbml.parse("---\nk: v\n---\n");
    const block: FrontMatter | undefined = doc.frontMatter;
    const entry: FrontMatterEntry | undefined = block?.entries[0];
    expect(entry?.key.value).toBe("k");
  });

  it("leaves the field out of a document without front matter", () => {
    expect("frontMatter" in dbml.parse("Table a { id int }")).toBe(false);
    expect("frontMatter" in dbml.parse("")).toBe(false);
  });

  it("spans every part, and starts the document at the front matter", () => {
    const doc = dbml.parse("---\ntitle: 'x'\n---\n\nTable a { id int }");
    expect(doc.span).toEqual(span(1, 0, 5, 18));
    expect(doc.frontMatter).toEqual({
      type: "frontMatter",
      entries: [
        {
          type: "entry",
          key: { value: "title", span: span(2, 0, 2, 5) },
          value: { value: "x", span: span(2, 7, 2, 10) },
          span: span(2, 0, 2, 10),
        },
      ],
      span: span(1, 0, 3, 3),
    });
    // With no elements, the document is the front matter.
    expect(dbml.parse("---\nk: v\n---\n").span).toEqual(span(1, 0, 3, 3));
  });

  it("strips one quote from each end of a value, the way @dbml/core does", () => {
    expect(entries("---\na: 'x'\nb: \"y\"\nc: 'z\nd: \"w'\ne: ''\n---\n")).toEqual([
      ["a", "x"],
      ["b", "y"],
      ["c", "z"],
      ["d", "w"],
      ["e", ""],
    ]);
  });

  it("trims keys and values, and splits a line at its first colon", () => {
    expect(entries("---\n  url :  http://x:1/y  \nlast-updated: 2026-10-12\nmy key: x.y\nk:\n---\n")).toEqual([
      ["url", "http://x:1/y"],
      ["last-updated", "2026-10-12"],
      ["my key", "x.y"],
      ["k", ""],
    ]);
  });

  it("skips blank lines and lines without a key", () => {
    expect(entries("---\n\n# a comment\nfoo\n: no key\nk: v\n---\n")).toEqual([["k", "v"]]);
    expect(entries("---\n---\nTable a { id int }")).toEqual([]);
  });

  it("keeps repeated keys in source order", () => {
    expect(entries("---\nk: a\nk: b\n---\n")).toEqual([
      ["k", "a"],
      ["k", "b"],
    ]);
  });

  it("takes CRLF line endings", () => {
    const doc = dbml.parse("---\r\ntitle: x\r\n---\r\nTable a {\r\n  id int\r\n}\r\n");
    expect(stripSpans(doc).frontMatter?.entries.map((entry) => [entry.key.value, entry.value.value])).toEqual([
      ["title", "x"],
    ]);
    expect(doc.frontMatter?.span).toEqual(span(1, 0, 3, 3));
    expect(doc.elements).toHaveLength(1);
  });

  it("ends at the first line that starts with ---, taking the rest of that line", () => {
    // `@dbml/core` ends front matter at the first `\n---` and the end of its
    // line, so a closing `---- x` closes it too.
    expect(entries("---\nk: v\n---- x\nTable a { id int }")).toEqual([["k", "v"]]);
    expect(elements("---\nk: v\n---- x\nTable a { id int }")).toHaveLength(1);
    expect(entries("---\nk: v\n--- \nTable a { id int }")).toEqual([["k", "v"]]);
  });

  it("reads `---` in a value as text", () => {
    expect(entries("---\nk: ---\n---\n")).toEqual([["k", "---"]]);
  });

  it("is only front matter at the very start of the file", () => {
    const leading = `Expected ${ELEMENTS} but found "-"`;
    expect(parseError("\n---\nk: v\n---\nTable a { id int }")).toEqual({ msg: leading, start: { row: 2, col: 0 } });
    expect(parseError(" ---\nk: v\n---\nTable a { id int }")).toEqual({ msg: leading, start: { row: 1, col: 1 } });
    expect(parseError("// c\n---\nk: v\n---\nTable a { id int }")).toEqual({
      msg: leading,
      start: { row: 2, col: 0 },
    });
    expect(parseError("Table a { id int }\n---\nk: v\n---\n")).toEqual({ msg: leading, start: { row: 2, col: 0 } });
  });

  it("needs a line break right after the opening ---, and a closing line", () => {
    const leading = `Expected ${ELEMENTS} but found "-"`;
    expect(parseError("--- \nk: v\n---\nTable a { id int }")).toEqual({ msg: leading, start: { row: 1, col: 0 } });
    expect(parseError("----\nk: v\n----\nTable a { id int }")).toEqual({ msg: leading, start: { row: 1, col: 0 } });
    expect(parseError("---\nk: v\nTable a { id int }")).toEqual({ msg: leading, start: { row: 1, col: 0 } });
    expect(parseError("---")).toEqual({ msg: leading, start: { row: 1, col: 0 } });
  });

  it("takes only one front matter", () => {
    expect(parseError("---\nk: v\n---\n---\nj: w\n---\n")).toEqual({
      msg: `Expected ${ELEMENTS} but found "-"`,
      start: { row: 4, col: 0 },
    });
  });

  describe("architecture files", () => {
    const archError = (value: string) =>
      `Expected a schema element but found an architecture file (diagram_type: ${value})`;

    it("rejects the elements of an architecture file", () => {
      expect(parseError("---\ndiagram_type: arch\n---\nServer api\n")).toEqual({
        msg: archError("arch"),
        start: { row: 4, col: 0 },
      });
      expect(parseError("---\ndiagram_type: 'Architecture'\n---\n\nTable a { id int }")).toEqual({
        msg: archError("Architecture"),
        start: { row: 5, col: 0 },
      });
      expect(parseError("---\ndiagram_type: dbml\ndiagram_type: ARCH\n---\nServer api")).toEqual({
        msg: archError("ARCH"),
        start: { row: 5, col: 0 },
      });
    });

    it("fails as an architecture file when its first token is a lexer error", () => {
      for (const [text, col] of [
        ["---\ndiagram_type: arch\n---\n%\nServer api\n", 0],
        ["---\ndiagram_type: arch\n---\n  'open\n", 2],
      ] as const) {
        const expected = { msg: archError("arch"), start: { row: 4, col } };
        expect(parseError(text)).toEqual(expected);
        expect(dbml.diagnose(text).errors.map(({ msg, start }) => ({ msg, start }))).toEqual([expected]);
      }
    });

    it("reads an architecture file with no elements", () => {
      expect(entries("---\ndiagram_type: arch\n---\n")).toEqual([["diagram_type", "arch"]]);
    });

    it("reads diagram_type the way @dbml/core does: only that key, the last one, arch or architecture", () => {
      expect(elements("---\ndiagram_type: erd\n---\nTable a { id int }")).toHaveLength(1);
      expect(elements("---\nDiagram_Type: arch\n---\nTable a { id int }")).toHaveLength(1);
      expect(elements("---\ndiagram_type: arch\ndiagram_type: dbml\n---\nTable a { id int }")).toHaveLength(1);
    });

    it("diagnose reports it once and reads none of the file as schema elements", () => {
      const text = "---\ndiagram_type: arch\n---\nServer api\nDatabase db [type: 'postgres']\nLink: api > db\n/ %\n";
      const { ast, errors } = dbml.diagnose(text);
      expect(errors.map(({ msg, start }) => ({ msg, start }))).toEqual([
        { msg: archError("arch"), start: { row: 4, col: 0 } },
      ]);
      expect(ast.elements).toEqual([]);
      expect(stripSpans(ast).frontMatter?.entries).toEqual([
        { type: "entry", key: { value: "diagram_type" }, value: { value: "arch" } },
      ]);
    });
  });

  it("diagnose keeps the front matter when an element after it fails", () => {
    const { ast, errors } = dbml.diagnose("---\nk: v\n---\nTable a {\n  id\n}\nTable b { id int }");
    expect(errors.map((error) => error.msg)).toEqual(["Expected a column type but found a new line"]);
    expect(ast.frontMatter?.entries).toHaveLength(1);
    expect(ast.elements).toHaveLength(2);
  });
});
