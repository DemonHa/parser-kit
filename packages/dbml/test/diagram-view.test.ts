import { stripSpans } from "@parser-kit/core";
import { describe, expect, it } from "vitest";
import type { DiagramView } from "../src/index";
import { dbml } from "../src/index";
import { ELEMENTS, id, only, parse, parseError, qn, span } from "./helpers";

// `DiagramView`, as `@dbml/core` 13.1.1 reads it.

const view = (text: string): DiagramView => only(text, "diagramView");
const name = (table: string, schema: string | null = null) => ({ type: "name", name: qn(table, schema) });
const all = { type: "all" };

describe("DiagramView", () => {
  it("parses every block, with names, schema-qualified names and *", () => {
    const text = [
      "DiagramView sales_view {",
      "  Tables {",
      "    users",
      "    sales.orders",
      "  }",
      "  Notes { reminder_note }",
      "  TableGroups { * }",
      "  Schemas {",
      "    core",
      "  }",
      "}",
    ].join("\n");
    expect(view(text)).toEqual({
      type: "diagramView",
      name: id("sales_view"),
      blocks: [
        { type: "block", category: "tables", entries: [name("users"), name("orders", "sales")] },
        { type: "block", category: "notes", entries: [name("reminder_note")] },
        { type: "block", category: "tableGroups", entries: [all] },
        { type: "block", category: "schemas", entries: [name("core")] },
      ],
    });
  });

  it("takes a * line in the view's body, alone or among blocks, as @dbml/core does", () => {
    expect(view("DiagramView v { * }").blocks).toEqual([all]);
    expect(view("DiagramView v {\n  *\n  Tables { a }\n}").blocks).toEqual([
      all,
      { type: "block", category: "tables", entries: [name("a")] },
    ]);
    expect(parseError("DiagramView v {\n  * *\n}").msg).toBe('Expected a new line or "}" but found "*"');
  });

  it("parses an empty view and empty blocks", () => {
    expect(view("DiagramView empty_view {}").blocks).toEqual([]);
    expect(view("DiagramView v {\n}").blocks).toEqual([]);
    expect(view("DiagramView v {\n  Tables { }\n  Notes {\n  }\n}").blocks).toEqual([
      { type: "block", category: "tables", entries: [] },
      { type: "block", category: "notes", entries: [] },
    ]);
  });

  it("keeps * mixed with names, and a block given twice, as written", () => {
    expect(view("DiagramView v {\n  Tables { *\n    a }\n  Tables { b }\n}").blocks).toEqual([
      { type: "block", category: "tables", entries: [all, name("a")] },
      { type: "block", category: "tables", entries: [name("b")] },
    ]);
  });

  it("matches the keywords in any case, and takes a quoted name", () => {
    const lower = view("diagramview v {\n  tables { a }\n  notes { n }\n  tablegroups { g }\n  schemas { s }\n}");
    expect(lower.blocks.map((block) => block.type === "block" && block.category)).toEqual([
      "tables",
      "notes",
      "tableGroups",
      "schemas",
    ]);
    expect(view("DIAGRAMVIEW v {\n  TABLES { a }\n}").blocks[0]).toMatchObject({ category: "tables" });
    expect(view('DiagramView "my view" {\n  Tables { "a" }\n}')).toEqual({
      type: "diagramView",
      name: id("my view", true),
      blocks: [
        { type: "block", category: "tables", entries: [{ type: "name", name: { schema: null, name: id("a", true) } }] },
      ],
    });
  });

  it("lets line breaks separate the header's parts, and a { follow the name unspaced", () => {
    const expected = view("DiagramView v {\n  Tables { a }\n}");
    expect(view("DiagramView\nv\n{\n  Tables { a }\n}")).toEqual(expected);
    expect(view("DiagramView v{\n  Tables { a }\n}")).toEqual(expected);
    expect(view("DiagramView v { Tables { a } }")).toEqual(expected);
  });

  it("spans every part", () => {
    const element = parse("DiagramView v {\n  Tables {\n    s.a\n    *\n  }\n}").elements[0] as DiagramView;
    expect(element.span).toEqual(span(1, 0, 6, 1));
    expect(element.name.span).toEqual(span(1, 12, 1, 13));
    const block = element.blocks[0]!;
    if (block.type !== "block") throw new Error("expected a block");
    expect(block.span).toEqual(span(2, 2, 5, 3));
    expect(block.entries[0]!.span).toEqual(span(3, 4, 3, 7));
    expect(block.entries[1]!.span).toEqual(span(4, 4, 4, 5));
  });
});

describe("DiagramView errors", () => {
  it("needs a name, a single one, and no settings, alias or : form", () => {
    expect(parseError("DiagramView {\n  Tables { a }\n}")).toEqual({
      msg: 'Expected a DiagramView name but found "{"',
      start: { row: 1, col: 12 },
    });
    expect(parseError("DiagramView s.v {}").msg).toBe('Expected "{" but found "."');
    expect(parseError("DiagramView v [note: 'x'] {}").msg).toBe('Expected "{" but found "["');
    expect(parseError("DiagramView v as V {}").msg).toBe('Expected "{" but found "as"');
    expect(parseError("DiagramView v: a").msg).toBe('Expected "{" but found ":"');
  });

  it("takes only the four blocks, each with its { on its line", () => {
    const blocks = '"Tables", "Notes", "TableGroups", "Schemas" or "*"';
    expect(parseError("DiagramView v {\n  Foo { a }\n}")).toEqual({
      msg: `Expected ${blocks} but found "Foo"`,
      start: { row: 2, col: 2 },
    });
    expect(parseError("DiagramView v {\n  a\n}").msg).toBe(`Expected ${blocks} but found "a"`);
    expect(parseError("DiagramView v {\n  Note: 'x'\n}").msg).toBe(`Expected ${blocks} but found "Note"`);
    expect(parseError("DiagramView v {\n  Tables: a\n}").msg).toBe('Expected "{" but found ":"');
    expect(parseError("DiagramView v {\n  Tables\n  { a }\n}").msg).toBe('Expected "{" but found a new line');
    expect(parseError("DiagramView v {\n  Tables{ a }\n}").msg).toBe('Expected a space but found "{"');
    expect(parseError("DiagramView v {\n  Tables { a } Notes { * }\n}").msg).toBe(
      'Expected a new line or "}" but found "Notes"',
    );
  });

  it("reads constructor and __proto__ as no block keyword", () => {
    const blocks = '"Tables", "Notes", "TableGroups", "Schemas" or "*"';
    for (const word of ["constructor", "__proto__", "toString"]) {
      expect(parseError(`DiagramView v {\n  ${word} { a }\n}`).msg).toBe(`Expected ${blocks} but found "${word}"`);
    }
  });

  it("takes one name or * per line", () => {
    expect(parseError("DiagramView v {\n  Tables { a b }\n}")).toEqual({
      msg: 'Expected a new line or "}" but found "b"',
      start: { row: 2, col: 13 },
    });
    expect(parseError("DiagramView v {\n  Tables { a [x: 1] }\n}").msg).toBe(
      'Expected a new line or "}" but found "["',
    );
    expect(parseError("DiagramView v {\n  Tables { a, b }\n}").msg).toBe('Expected a new line or "}" but found ","');
    expect(parseError("DiagramView v {\n  Tables { * a }\n}").msg).toBe('Expected a new line or "}" but found "a"');
    expect(parseError("DiagramView v {\n  Tables { 'a' }\n}").msg).toBe('Expected a name or "*" but found a string');
    expect(parseError("DiagramView v {\n  Tables { x.s.b }\n}").msg).toBe('Expected a new line or "}" but found "."');
  });
});

describe("Keywords stay names", () => {
  for (const word of ["diagramview", "DiagramView", "tables", "notes", "tablegroups", "schemas"]) {
    it(`keeps ${word} usable as a name`, () => {
      const doc = dbml.parse(
        `Table ${word} as ${word} {\n  ${word} int [note: '${word}']\n}\nenum e {\n  ${word}\n}\nDiagramView ${word} {\n  Tables { ${word} }\n}`,
      );
      expect(doc.elements.map((element) => element.type)).toEqual(["table", "enum", "diagramView"]);
    });
  }
});

describe("DiagramView recovery", () => {
  it("drops a bad line in the view or in a block and keeps the rest", () => {
    const { ast, errors } = dbml.diagnose(
      "DiagramView v {\n  Tables {\n    a b\n    c\n  }\n  Foo { x }\n  Notes { n }\n}\nTable t {\n  id int\n}",
    );
    expect(errors.map(({ msg, start }) => ({ msg, start }))).toEqual([
      { msg: 'Expected a new line or "}" but found "b"', start: { row: 3, col: 6 } },
      { msg: 'Expected "Tables", "Notes", "TableGroups", "Schemas" or "*" but found "Foo"', start: { row: 6, col: 2 } },
    ]);
    const element = stripSpans(ast).elements[0] as DiagramView;
    expect(element.blocks).toEqual([
      { type: "block", category: "tables", entries: [name("a"), name("c")] },
      { type: "block", category: "notes", entries: [name("n")] },
    ]);
    expect(ast.elements.map((element) => element.type)).toEqual(["diagramView", "table"]);
  });

  it("drops a view without a name and resumes at the next element", () => {
    const { ast, errors } = dbml.diagnose("DiagramView {\n  Tables { a }\n}\nDiagramView v {}\nTable t {\n  id int\n}");
    expect(errors.map((error) => error.msg)).toEqual(['Expected a DiagramView name but found "{"']);
    expect(ast.elements.map((element) => element.type)).toEqual(["diagramView", "table"]);
  });

  it("reports an unclosed view once", () => {
    const { ast, errors } = dbml.diagnose("DiagramView v {\n  Tables { a }\n");
    expect(errors.map((error) => error.msg)).toEqual(['Expected "}" but found end of input']);
    expect((ast.elements[0] as DiagramView).blocks).toHaveLength(1);
  });

  it("is listed among the elements the top level expects", () => {
    expect(ELEMENTS).toContain('"DiagramView"');
  });
});
