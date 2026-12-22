import { stripSpans } from "@parser-kit/core";
import { describe, expect, it } from "vitest";
import type { Dep } from "../src/index";
import { dbml } from "../src/index";
import { ELEMENTS, elements, id, only, parse, parseError, span } from "./helpers";

// Data lineage, `Dep`, as `@dbml/core` 13.1.1 reads it.

const dep = (text: string): Dep => only(text, "dep");
const end = (...path: string[]) => ({ path: path.map((part) => id(part)) });
const edge = (from: string[], arrow: "->" | "<-", to: string[], settings: object[] = []) => ({
  type: "edge",
  from: end(...from),
  arrow,
  to: end(...to),
  settings,
});
const note = (value: string) => ({ kind: "note", value: { kind: "string", value } });

describe("Dep forms", () => {
  it("parses the short form, named or not, in both directions", () => {
    expect(dep("Dep: raw_orders -> stg_orders")).toEqual({
      type: "dep",
      name: null,
      form: "short",
      settings: [],
      items: [edge(["raw_orders"], "->", ["stg_orders"])],
    });
    expect(dep("Dep d1: stg_orders <- raw_orders")).toEqual({
      type: "dep",
      name: id("d1"),
      form: "short",
      settings: [],
      items: [edge(["stg_orders"], "<-", ["raw_orders"])],
    });
    expect(dep('Dep "my dep": "a" -> "b"."id"').name).toEqual(id("my dep", true));
  });

  it("takes table, column and mixed endpoints of one to three parts", () => {
    expect(dep("Dep: raw_orders.amount -> stg_orders.revenue").items).toEqual([
      edge(["raw_orders", "amount"], "->", ["stg_orders", "revenue"]),
    ]);
    expect(dep("Dep: s.t.c -> b").items).toEqual([edge(["s", "t", "c"], "->", ["b"])]);
    expect(dep("Dep: raw_events.payload -> stg_events").items).toEqual([
      edge(["raw_events", "payload"], "->", ["stg_events"]),
    ]);
  });

  it("parses the long form, with edges, notes and properties", () => {
    const text = [
      "Dep order_staging [color: #79AD51] {",
      "  raw_orders -> stg_orders",
      "  raw_payments -> stg_orders [note: 'joined']",
      "  raw_orders.amount -> stg_orders.revenue",
      "  note: 'Join orders with payments'",
      "  materialized: 'table'",
      "  query: '''",
      "    select 1",
      "  '''",
      "  owner: data_team",
      "  color: #abc",
      "  Note { 'block' }",
      "}",
    ].join("\n");
    expect(dep(text)).toEqual({
      type: "dep",
      name: id("order_staging"),
      form: "long",
      settings: [{ kind: "property", key: id("color"), value: { kind: "color", value: "#79AD51" } }],
      items: [
        edge(["raw_orders"], "->", ["stg_orders"]),
        edge(["raw_payments"], "->", ["stg_orders"], [note("joined")]),
        edge(["raw_orders", "amount"], "->", ["stg_orders", "revenue"]),
        { type: "note", value: { kind: "string", value: "Join orders with payments" }, form: "inline" },
        { type: "property", key: id("materialized"), value: { kind: "string", value: "table" } },
        {
          type: "property",
          key: id("query"),
          value: { kind: "string", value: "\n    select 1\n  ", multiline: true },
        },
        { type: "property", key: id("owner"), value: { kind: "identifier", value: id("data_team") } },
        { type: "property", key: id("color"), value: { kind: "color", value: "#abc" } },
        { type: "note", value: { kind: "string", value: "block" }, form: "block" },
      ],
    });
  });

  it("allows an unnamed or empty block, a one-line body and a { on a later line", () => {
    expect(dep("Dep {\n  a -> b\n}").name).toBeNull();
    expect(dep("Dep d {\n}").items).toEqual([]);
    expect(dep("Dep d { a -> b }")).toEqual(dep("Dep d {\n  a -> b\n}"));
    expect(dep("Dep d\n{\n  a -> b\n}")).toEqual(dep("Dep d {\n  a -> b\n}"));
  });

  it("takes a header list before : or {, and a list after an edge", () => {
    expect(dep("Dep d [owner: 'x']: a -> b [note: 'y']")).toEqual({
      type: "dep",
      name: id("d"),
      form: "short",
      settings: [{ kind: "property", key: id("owner"), value: { kind: "string", value: "x" } }],
      items: [edge(["a"], "->", ["b"], [note("y")])],
    });
    expect(dep("Dep [c: 1]: a -> b").settings).toEqual([
      { kind: "property", key: id("c"), value: { kind: "number", value: 1 } },
    ]);
    expect(dep("Dep d [c: 1]\n: a -> b").form).toBe("short");
    expect(dep("Dep [c: 1] {\n  a -> b\n}").form).toBe("long");
  });

  it("lets line breaks follow the colon and surround a short form's arrow, and follow a body edge's arrow", () => {
    const expected = dep("Dep: a -> b");
    expect(dep("Dep:\n  a -> b")).toEqual(expected);
    expect(dep("Dep: a\n  -> b")).toEqual(expected);
    expect(dep("Dep: a ->\n  b")).toEqual(expected);
    expect(dep("Dep d {\n  a ->\n  b\n}").items).toEqual([edge(["a"], "->", ["b"])]);
    expect(dep("Dep d {\n  a.\n  id -> b\n}").items).toEqual([edge(["a", "id"], "->", ["b"])]);
  });

  it("matches the keyword in any case and keeps the name's case", () => {
    expect(dep("DEP Lineage: a -> b").name).toEqual(id("Lineage"));
    expect(dep("dep: a -> b").form).toBe("short");
  });

  it("spans every part", () => {
    const doc = parse("Dep d [color: #fff] {\n  a.x -> b [note: 'n']\n  owner: 'z'\n}");
    const element = doc.elements[0] as Dep;
    expect(element.span).toEqual(span(1, 0, 4, 1));
    expect(element.settings[0]!.span).toEqual(span(1, 7, 1, 18));
    const first = element.items[0]!;
    expect(first.span).toEqual(span(2, 2, 2, 22));
    expect(first.type === "edge" && first.from).toEqual({
      path: [
        { value: "a", span: span(2, 2, 2, 3) },
        { value: "x", span: span(2, 4, 2, 5) },
      ],
      span: span(2, 2, 2, 5),
    });
    expect(first.type === "edge" && first.settings[0]!.span).toEqual(span(2, 12, 2, 21));
    expect(element.items[1]!.span).toEqual(span(3, 2, 3, 12));
    expect((parse("Dep: a -> b").elements[0] as Dep).items[0]!.span).toEqual(span(1, 5, 1, 11));
  });
});

describe("Dep settings and values", () => {
  it("joins several bare words into one value, as @dbml/core does", () => {
    const short = dep("Dep: a -> b [owner: data team, on: set null]").items[0];
    expect(short?.type === "edge" && short.settings).toEqual([
      { kind: "property", key: id("owner"), value: { kind: "identifier", value: id("data team") } },
      { kind: "property", key: id("on"), value: { kind: "identifier", value: id("set null") } },
    ]);
    const body = dep("Dep d [owner: Data  Team] {\n  a -> b\n  owner: data team\n}");
    expect(body.settings[0]).toEqual({
      kind: "property",
      key: id("owner"),
      value: { kind: "identifier", value: id("Data Team") },
    });
    expect(body.items[1]).toEqual({
      type: "property",
      key: id("owner"),
      value: { kind: "identifier", value: id("data team") },
    });
    const spanned = parse("Dep d {\n  a -> b\n  owner: data team\n}").elements[0] as Dep;
    expect(spanned.items[1]?.type === "property" && spanned.items[1].value.span).toEqual(span(3, 9, 3, 18));
  });

  it("joins words that start with true, false or null too, and keeps a lone one a literal", () => {
    const short = dep("Dep: a -> b [k: true false, n: null x, t: true]").items[0];
    expect(
      short?.type === "edge" && short.settings.map((setting) => setting.kind === "property" && setting.value),
    ).toEqual([
      { kind: "identifier", value: id("true false") },
      { kind: "identifier", value: id("null x") },
      { kind: "boolean", value: true },
    ]);
    expect(dep("Dep d {\n  a -> b\n  k: true x\n  z: null\n}").items.slice(1)).toEqual([
      { type: "property", key: id("k"), value: { kind: "identifier", value: id("true x") } },
      { type: "property", key: id("z"), value: { kind: "null" } },
    ]);
  });

  it("lets line breaks come before a body key's colon", () => {
    expect(dep("Dep d {\n  a -> b\n  k\n  : v\n  color\n\n  : #fff\n}").items.slice(1)).toEqual([
      { type: "property", key: id("k"), value: { kind: "identifier", value: id("v") } },
      { type: "property", key: id("color"), value: { kind: "color", value: "#fff" } },
    ]);
  });

  it("lets a line break follow a body key's colon", () => {
    expect(dep("Dep d {\n  a -> b\n  x:\n    'y'\n  color:\n    #fff\n}").items.slice(1)).toEqual([
      { type: "property", key: id("x"), value: { kind: "string", value: "y" } },
      { type: "property", key: id("color"), value: { kind: "color", value: "#fff" } },
    ]);
  });

  it("reads note and color, and custom values: strings, numbers, booleans, colors, null and bare words", () => {
    const settings = dep(
      'Dep: a -> b [note: "dq", color: #fff, n: -1.5, f: true, c: #000, z: null, w: none, delete: cascade]',
    ).items[0];
    expect(settings?.type === "edge" && settings.settings).toEqual([
      { kind: "note", value: { kind: "string", value: "dq", doubleQuoted: true } },
      { kind: "property", key: id("color"), value: { kind: "color", value: "#fff" } },
      { kind: "property", key: id("n"), value: { kind: "number", value: -1.5, raw: "-1.5" } },
      { kind: "property", key: id("f"), value: { kind: "boolean", value: true } },
      { kind: "property", key: id("c"), value: { kind: "color", value: "#000" } },
      { kind: "property", key: id("z"), value: { kind: "null" } },
      { kind: "property", key: id("w"), value: { kind: "identifier", value: id("none") } },
      { kind: "property", key: id("delete"), value: { kind: "identifier", value: id("cascade") } },
    ]);
  });

  it("takes multi-word keys in a list but only one-word keys in a body", () => {
    const short = dep("Dep: a -> b [my key: 'x']").items[0];
    expect(short?.type === "edge" && short.settings[0]).toEqual({
      kind: "property",
      key: id("my key"),
      value: { kind: "string", value: "x" },
    });
    expect(parseError("Dep d {\n  a -> b\n  my key: 'x'\n}")).toEqual({
      msg: 'Expected "->" or "<-" but found "key"',
      start: { row: 3, col: 5 },
    });
  });

  it("rejects values that aren't one word or a literal", () => {
    expect(parseError("Dep d {\n  a -> b\n  q: `select 1`\n}").msg).toBe(
      'Expected a string, a number, a boolean, a color, "null" or a name but found an expression',
    );
    expect(parseError("Dep: a -> b [q: a.b]")).toEqual({
      msg: 'Expected "," or "]" but found "."',
      start: { row: 1, col: 17 },
    });
    expect(parseError("Dep d {\n  a -> b\n  q:\n}").msg).toBe(
      'Expected a string, a number, a boolean, a color, "null" or a name but found "}"',
    );
    expect(parseError("Dep d {\n  a -> b\n  color: 'red'\n}").msg).toBe("Expected a color but found a string");
    expect(parseError("Dep d {\n  a -> b\n  note: 1\n}").msg).toBe('Expected a string but found "1"');
    expect(parseError("Dep: a -> b [color: red]").msg).toBe('Expected a color but found "red"');
  });

  it("has no flags", () => {
    expect(parseError("Dep: a -> b [inactive]")).toEqual({
      msg: 'Expected ":" but found "]"',
      start: { row: 1, col: 21 },
    });
  });

  it("keeps duplicate keys", () => {
    expect(dep("Dep d {\n  a -> b\n  owner: 'x'\n  owner: 'y'\n}").items).toHaveLength(3);
  });
});

describe("Inline dep settings", () => {
  it("reads dep: on a table and on a column, repeatable", () => {
    const [table] = elements("Table fct [dep: <- stg, dep: <- raw.x] {\n  revenue decimal [dep: -> report.total]\n}");
    expect(table?.type === "table" && table.settings).toEqual([
      { kind: "dep", arrow: "<-", target: end("stg") },
      { kind: "dep", arrow: "<-", target: end("raw", "x") },
    ]);
    const column = table?.type === "table" ? table.items[0] : undefined;
    expect(column?.type === "column" && column.settings).toEqual([
      { kind: "dep", arrow: "->", target: end("report", "total") },
    ]);
    const [glued] = elements("Table z {\n  id int [dep:<-a.id]\n}");
    expect(glued?.type === "table" && glued.items[0]).toMatchObject({ settings: [{ kind: "dep", arrow: "<-" }] });
  });

  it("needs an arrow and a name", () => {
    expect(parseError("Table z [dep: a] {\n  id int\n}")).toEqual({
      msg: 'Expected "->" or "<-" but found "a"',
      start: { row: 1, col: 14 },
    });
    expect(parseError("Table z [dep: < - a] {\n  id int\n}").msg).toBe('Expected "->" or "<-" but found "<"');
    expect(parseError("Table z [dep: 'x'] {\n  id int\n}").msg).toBe('Expected "->" or "<-" but found a string');
    expect(parseError("Table z [dep: <- a.(id, x)] {\n  id int\n}").msg).toBe(
      'Expected a table or column name but found "("',
    );
  });

  it("reads dep: in a partial's column as a custom property, as @dbml/core does", () => {
    const [partial] = elements("TablePartial p {\n  q int [dep: 'x']\n}");
    const column = partial?.type === "tablePartial" ? partial.items[0] : undefined;
    expect(column?.type === "column" && column.settings).toEqual([
      { kind: "property", key: id("dep"), value: { kind: "string", value: "x" } },
    ]);
    expect(parseError("TablePartial p {\n  q int [dep: <- a]\n}").msg).toBe(
      'Expected a string, a number, a boolean, a color or "none" but found "<-"',
    );
    expect(parseError("TablePartial p [dep: <- a] {\n  q int\n}").msg).toBe(
      'Expected "note" or "headercolor" but found "dep"',
    );
  });
});

describe("Dep errors", () => {
  it("rejects a missing arrow, a bad arrow and a spaced one", () => {
    expect(parseError("Dep: a > b")).toEqual({ msg: 'Expected "->" or "<-" but found ">"', start: { row: 1, col: 7 } });
    expect(parseError("Dep: a - > b").msg).toBe('Expected "->" or "<-" but found "-"');
    expect(parseError("Dep: a <-> b").msg).toBe('Expected a table or column name but found ">"');
    expect(parseError("Dep: a ->")).toEqual({
      msg: "Expected a table or column name but found end of input",
      start: { row: 1, col: 9 },
    });
  });

  it("takes one edge per line and per short form", () => {
    expect(parseError("Dep: a -> b -> c").msg).toBe('Expected "[" or a new line but found "->"');
    expect(parseError("Dep d {\n  a -> b c -> b\n}").msg).toBe('Expected "[", a new line or "}" but found "c"');
    expect(parseError("Dep d {\n  a\n  -> b\n}")).toEqual({
      msg: 'Expected "->" or "<-" but found a new line',
      start: { row: 2, col: 3 },
    });
  });

  it("needs a short form's list on the edge's line", () => {
    expect(parseError("Dep: a -> b\n[note: 'x']")).toEqual({
      msg: `Expected ${ELEMENTS} but found "["`,
      start: { row: 2, col: 0 },
    });
    expect(parseError("Dep d {\n  a -> b\n  [note: 'x']\n}").msg).toBe(
      'Expected an edge, a note or a property but found "["',
    );
  });

  it("rejects more than three parts, a composite, a dotted name, an alias and a missing : or {", () => {
    expect(parseError("Dep: x.s.t.id -> b")).toEqual({
      msg: 'Expected "->" or "<-" but found "."',
      start: { row: 1, col: 10 },
    });
    expect(parseError("Dep: a.(id, x) -> b").msg).toBe('Expected a table or column name but found "("');
    expect(parseError("Dep s.d: a -> b").msg).toBe('Expected "[", ":" or "{" but found "."');
    expect(parseError("Dep d as D: a -> b").msg).toBe('Expected "[", ":" or "{" but found "as"');
    expect(parseError("Dep a -> b").msg).toBe('Expected "[", ":" or "{" but found "->"');
    expect(parseError("Dep")).toEqual({
      msg: 'Expected a name, "[", ":" or "{" but found end of input',
      start: { row: 1, col: 3 },
    });
  });

  it("rejects a named note in a body", () => {
    expect(parseError("Dep d {\n  a -> b\n  Note n { 'x' }\n}").msg).toBe('Expected "->" or "<-" but found "n"');
  });
});

describe("Keywords stay names", () => {
  for (const word of ["dep", "Dep", "DEP"]) {
    it(`keeps ${word} usable as a name`, () => {
      const doc = dbml.parse(
        `Table ${word} as ${word} {\n  ${word} int [note: '${word}']\n}\nenum e {\n  ${word}\n}\nDep: ${word} -> ${word}.${word}`,
      );
      expect(doc.elements.map((element) => element.type)).toEqual(["table", "enum", "dep"]);
    });
  }

  it("keeps a Dep named after a keyword", () => {
    expect(dep("Dep table: a -> b").name).toEqual(id("table"));
    expect(dep("Dep note {\n  a -> b\n}").name).toEqual(id("note"));
  });

  it("reads an endpoint named note or color as an edge, not a body note or property", () => {
    expect(dep("Dep d {\n  note -> color\n}").items).toEqual([edge(["note"], "->", ["color"])]);
  });
});

describe("Dep recovery", () => {
  it("drops a bad body line and keeps the rest", () => {
    const { ast, errors } = dbml.diagnose(
      "Dep d {\n  a -> b\n  junk junk\n  c -> b\n  q: `x`\n}\nTable t {\n  id int\n}",
    );
    expect(errors.map(({ msg, start }) => ({ msg, start }))).toEqual([
      { msg: 'Expected "->" or "<-" but found "junk"', start: { row: 3, col: 7 } },
      {
        msg: 'Expected a string, a number, a boolean, a color, "null" or a name but found an expression',
        start: { row: 5, col: 5 },
      },
    ]);
    expect(stripSpans(ast).elements.map((element) => element.type)).toEqual(["dep", "table"]);
    expect((ast.elements[0] as Dep).items).toHaveLength(2);
  });

  it("drops a bad setting and keeps the edge", () => {
    const { ast, errors } = dbml.diagnose("Dep: a -> b [note: 1, owner: 'x']\nTable t {\n  id int\n}");
    expect(errors.map((error) => error.msg)).toEqual(['Expected a string but found "1"']);
    const element = ast.elements[0] as Dep;
    const first = element.items[0];
    expect(first?.type === "edge" && first.settings).toHaveLength(1);
    expect(ast.elements).toHaveLength(2);
  });

  it("drops a bad header and resumes at the next element", () => {
    const { ast, errors } = dbml.diagnose("Dep d as D: a -> b\nDep: a -> b\nTable t {\n  id int\n}");
    expect(errors.map(({ msg, start }) => ({ msg, start }))).toEqual([
      { msg: 'Expected "[", ":" or "{" but found "as"', start: { row: 1, col: 6 } },
    ]);
    expect(ast.elements.map((element) => element.type)).toEqual(["dep", "table"]);
  });

  it("resumes at a Dep after a table missing its {", () => {
    const { ast } = dbml.diagnose("Table t\n  dep int\n}\nDep: a -> b\nDep d {\n  a -> b\n}");
    expect(ast.elements.map((element) => element.type)).toEqual(["dep", "dep"]);
  });

  it("reports an unclosed body once", () => {
    const { ast, errors } = dbml.diagnose("Dep d {\n  a -> b\n");
    expect(errors.map((error) => error.msg)).toEqual(['Expected "}" but found end of input']);
    expect((ast.elements[0] as Dep).items).toHaveLength(1);
  });
});
