import { Parser } from "@dbml/core";
import { describe, expect, it } from "vitest";
import type { DbmlDocument, Ident } from "../src/ast";
import { dbml } from "../src/index";
import { NotPrintableError, stringify } from "../src/print/index";
import { isBareWord } from "../src/text";
import { NAMES, reasonOf, roundTrip, shape } from "./print-helpers";

// Hand-built trees: what the printer checks before writing a field verbatim,
// what it normalises (a name that needs quotes, a number without `raw`), and
// that `@dbml/core` reads a hand-built name the way this parser does.

type Any = any;

/** The tree of `source`, edited by `change`. */
const edit = (source: string, change: (tree: Any) => void): DbmlDocument => {
  const tree = dbml.parse(source) as Any;
  change(tree);
  return tree;
};

const col = (tree: Any, item = 0) => tree.elements[0].items[item];

describe("the typed error, one rule at a time, next to a valid neighbour", () => {
  const cases: [string, () => DbmlDocument, string | null][] = [
    // Keys read only as bare words.
    [
      "a quoted settings key",
      () => edit("Table t {\n id int [k: 1]\n}", (t) => (col(t).settings[0].key.quoted = true)),
      "bad-key",
    ],
    [
      "a settings key that isn't bare words",
      () => edit("Table t {\n id int [k: 1]\n}", (t) => (col(t).settings[0].key.value = "a-b")),
      "bad-key",
    ],
    [
      "a settings key of two spaced words",
      () => edit("Table t {\n id int [k: 1]\n}", (t) => (col(t).settings[0].key.value = "a  b")),
      "bad-key",
    ],
    ["a settings key of two words", () => edit("Table t {\n id int [my key: 1]\n}", () => {}), null],
    [
      "a known key in another case",
      () =>
        edit("Table t [headercolor: #fff] {\n id int\n}", (t) => (t.elements[0].settings[0].key.value = "HeaderColor")),
      "bad-setting",
    ],
    ["a known key in its lowercase", () => edit("Table t [HeaderColor: #fff] {\n id int\n}", () => {}), null],
    [
      "a custom key that is a flag",
      () => edit("Table t {\n id int [k: 1]\n}", (t) => (col(t).settings[0].key.value = "not null")),
      "bad-setting",
    ],
    [
      "a custom key that is a value key",
      () => edit("Table t {\n id int [k: 'x']\n}", (t) => (col(t).settings[0].key.value = "Note")),
      "bad-setting",
    ],
    [
      "a custom key in a context with none",
      () =>
        edit(
          "Enum e {\n a [note: 'x']\n}",
          (t) =>
            (t.elements[0].values[0].settings[0] = {
              kind: "property",
              key: { value: "k" },
              value: { kind: "number", value: 1 },
            }),
        ),
      "bad-setting",
    ],
    [
      "a Project key note",
      () => edit("Project {\n k: 'v'\n}", (t) => (t.elements[0].items[0].key.value = "Note")),
      "bad-key",
    ],
    [
      "a Project key that is an element keyword",
      () => edit("Project {\n k: 'v'\n}", (t) => (t.elements[0].items[0].key.value = "TableGroup")),
      "bad-key",
    ],
    [
      "a Project key of two words",
      () => edit("Project {\n k: 'v'\n}", (t) => (t.elements[0].items[0].key.value = "a b")),
      "bad-key",
    ],
    ["a Project key", () => edit("Project {\n database_type: 'v'\n}", () => {}), null],
    // Strings.
    [
      "a multi-line double-quoted string",
      () =>
        edit("Table t {\n id int [default: 'x']\n}", (t) =>
          Object.assign(col(t).settings[0].value, { multiline: true, doubleQuoted: true }),
        ),
      "bad-string",
    ],
    [
      "a double-quoted type argument",
      () => edit("Table t {\n id varchar('x')\n}", (t) => (col(t).dataType.args[0].doubleQuoted = true)),
      "bad-string",
    ],
    ["a single-quoted type argument", () => edit("Table t {\n id varchar('x')\n}", () => {}), null],
    // Numbers.
    [
      "NaN",
      () => edit("Table t {\n id int [default: 1]\n}", (t) => (col(t).settings[0].value.value = Number.NaN)),
      "bad-number",
    ],
    [
      "Infinity without raw",
      () =>
        edit("Table t {\n id int [default: 1]\n}", (t) => (col(t).settings[0].value.value = Number.POSITIVE_INFINITY)),
      "bad-number",
    ],
    ["Infinity with raw", () => edit("Table t {\n id int [default: 1e999]\n}", () => {}), null],
    [
      "a raw that isn't a literal",
      () => edit("Table t {\n id int [default: 1.5]\n}", (t) => (col(t).settings[0].value.raw = "1.5x")),
      "bad-number",
    ],
    [
      "a raw for another value",
      () => edit("Table t {\n id int [default: 1.5]\n}", (t) => (col(t).settings[0].value.value = 2)),
      "bad-number",
    ],
    [
      "a negative array size",
      () => edit("Table t {\n id int[3]\n}", (t) => (col(t).dataType.arraySizes[0].value = -3)),
      "bad-number",
    ],
    [
      "a signed array size",
      () => edit("Table t {\n id int[3]\n}", (t) => (col(t).dataType.arraySizes[0].raw = "+3")),
      "bad-number",
    ],
    // Expressions, colors, identifier values, enum constants.
    [
      "a backtick in an expression",
      () => edit("Table t {\n id int [default: `a`]\n}", (t) => (col(t).settings[0].value.value = "a`b")),
      "bad-expression",
    ],
    [
      "a color without #",
      () => edit("Table t [headercolor: #fff] {\n id int\n}", (t) => (t.elements[0].settings[0].value.value = "fff")),
      "bad-color",
    ],
    [
      "a color with a non-word character",
      () => edit("Table t [headercolor: #fff] {\n id int\n}", (t) => (t.elements[0].settings[0].value.value = "#f-f")),
      "bad-color",
    ],
    [
      "a custom property word other than none",
      () => edit("Table t {\n id int [k: none]\n}", (t) => (col(t).settings[0].value.value.value = "nope")),
      "bad-value",
    ],
    ["a custom property none in capitals", () => edit("Table t {\n id int [k: NONE]\n}", () => {}), null],
    [
      "an enum value reference of one part",
      () => edit("Table t {\n id int [default: e.v]\n}", (t) => col(t).settings[0].value.path.pop()),
      "bad-value",
    ],
    // Value kinds per position.
    [
      "a color as a default",
      () =>
        edit(
          "Table t {\n id int [default: 1]\n}",
          (t) => (col(t).settings[0].value = { kind: "color", value: "#fff" }),
        ),
      "bad-value",
    ],
    [
      "an expression as a custom property value",
      () =>
        edit("Table t {\n id int [k: 1]\n}", (t) => (col(t).settings[0].value = { kind: "expression", value: "x" })),
      "bad-value",
    ],
    [
      "null as a custom property value",
      () => edit("Table t {\n id int [k: 1]\n}", (t) => (col(t).settings[0].value = { kind: "null" })),
      "bad-value",
    ],
    [
      "a boolean as a type argument",
      () => edit("Table t {\n id varchar(1)\n}", (t) => (col(t).dataType.args[0] = { kind: "boolean", value: true })),
      "bad-value",
    ],
    [
      "a string as headercolor",
      () =>
        edit(
          "Table t [headercolor: #fff] {\n id int\n}",
          (t) => (t.elements[0].settings[0].value = { kind: "string", value: "x" }),
        ),
      "bad-value",
    ],
    [
      "a string as an index type",
      () =>
        edit(
          "Table t {\n id int\n indexes {\n  id [type: btree]\n }\n}",
          (t) => (col(t, 1).entries[0].settings[0].value = { kind: "string", value: "btree" }),
        ),
      "bad-value",
    ],
    [
      "a name as an index name",
      () =>
        edit(
          "Table t {\n id int\n indexes {\n  id [name: 'i']\n }\n}",
          (t) => (col(t, 1).entries[0].settings[0].value = { kind: "identifier", value: { value: "i" } }),
        ),
      "bad-value",
    ],
    // Settings a context doesn't take.
    [
      "example on a column",
      () => edit("Table t {\n id int [pk]\n}", (t) => (col(t).settings[0] = { kind: "example" })),
      "bad-setting",
    ],
    [
      "inactive on a table",
      () => edit("Table t [note: 'x'] {\n id int\n}", (t) => (t.elements[0].settings[0] = { kind: "inactive" })),
      "bad-setting",
    ],
    [
      "a check on an index",
      () =>
        edit(
          "Table t {\n id int\n indexes {\n  id [pk]\n }\n}",
          (t) => (col(t, 1).entries[0].settings[0] = { kind: "check", expression: { kind: "expression", value: "x" } }),
        ),
      "bad-setting",
    ],
    [
      "primary key on an index",
      () =>
        edit(
          "Table t {\n id int\n indexes {\n  id [pk]\n }\n}",
          (t) => (col(t, 1).entries[0].settings[0].spelling = "primary key"),
        ),
      "bad-setting",
    ],
    [
      "a Ref form neither short nor long",
      () => edit("Ref: a.b > c.d", (t) => (t.elements[0].form = "medium")),
      "bad-ref",
    ],
    ["a long-form Ref", () => edit("Ref {\n a.b > c.d\n}", () => {}), null],
    [
      "a note form neither inline nor block",
      () => edit("Table t {\n id int\n Note: 'x'\n}", (t) => (col(t, 1).form = "boxed")),
      "bad-note",
    ],
    ["a block note", () => edit("Table t {\n id int\n Note {\n  'x'\n }\n}", () => {}), null],
    [
      "a sort order neither asc nor desc",
      () =>
        edit(
          "Table t {\n id int\n indexes {\n  id[desc]\n }\n}",
          (t) => (col(t, 1).entries[0].fields[0].order = "down"),
        ),
      "bad-index",
    ],
    ["a sort order in parentheses", () => edit("Table t {\n id int\n indexes {\n  (id [asc])\n }\n}", () => {}), null],
    [
      "an action on neither delete nor update",
      () => edit("Ref: a.b > c.d [delete: cascade]", (t) => (t.elements[0].settings[0].on = "insert")),
      "bad-setting",
    ],
    ["an update action", () => edit("Ref: a.b > c.d [update: set default]", () => {}), null],
    [
      "an unknown referential action",
      () => edit("Ref: a.b > c.d [delete: cascade]", (t) => (t.elements[0].settings[0].action = "foo")),
      "bad-setting",
    ],
    ["an unknown relation", () => edit("Ref: a.b > c.d", (t) => (t.elements[0].relation.op = "=>")), "bad-ref"],
    [
      "an unknown relation in an inline ref",
      () => edit("Table t {\n id int [ref: > u.id]\n}", (t) => (col(t).settings[0].relation.op = "=")),
      "bad-ref",
    ],
    [
      "a composite inline ref",
      () =>
        edit("Table t {\n id int [ref: > u.id]\n}", (t) =>
          Object.assign(col(t).settings[0].target, { composite: true }),
        ),
      "bad-endpoint",
    ],
    [
      "a bare flag after a listed one",
      () => edit("Table t {\n id int pk [unique]\n}", (t) => col(t).settings.reverse()),
      "bad-setting",
    ],
    [
      "a bare primary key",
      () => edit("Table t {\n id int pk\n}", (t) => (col(t).settings[0].spelling = "primary key")),
      "bad-setting",
    ],
    [
      "a bare flag on an index",
      () =>
        edit("Table t {\n id int\n indexes {\n  id [pk]\n }\n}", (t) => (col(t, 1).entries[0].settings[0].bare = true)),
      "bad-setting",
    ],
    // Structure.
    [
      "an endpoint of two columns, not composite",
      () => edit("Ref: a.b > c.d", (t) => t.elements[0].left.columns.push({ value: "x" })),
      "bad-endpoint",
    ],
    [
      "a composite endpoint of no columns",
      () => edit("Ref: a.(b) > c.(d)", (t) => (t.elements[0].left.columns = [])),
      "bad-endpoint",
    ],
    [
      "a records row of no fields",
      () => edit("records t(a) {\n 1\n}", (t) => (t.elements[0].rows[0].fields = [])),
      "bad-records",
    ],
    [
      "a records row of one empty field",
      () => edit("records t(a) {\n 1\n}", (t) => (t.elements[0].rows[0].fields = [{ kind: "empty" }])),
      "bad-records",
    ],
    [
      "a row led by an empty field after a one-field row",
      () => edit("records t(a) {\n 1\n 2, 3\n}", (t) => (t.elements[0].rows[1].fields[0] = { kind: "empty" })),
      "bad-records",
    ],
    ["a row led by an empty field after a two-field row", () => edit("records t(a) {\n 1, 2\n , 3\n}", () => {}), null],
    [
      "a top-level records block without its table",
      () => edit("records t(a) {\n 1\n}", (t) => (t.elements[0].table = null)),
      "bad-records",
    ],
    [
      "a top-level records block without columns",
      () => edit("records t(a) {\n 1\n}", (t) => (t.elements[0].columns = null)),
      "bad-records",
    ],
    [
      "a records block in a table naming a table",
      () =>
        edit(
          "Table t {\n a int\n records (a) {\n  1\n }\n}",
          (t) => (col(t, 1).table = { schema: null, name: { value: "t" } }),
        ),
      "bad-records",
    ],
    [
      "a partial injection in a partial",
      () =>
        edit("TablePartial p {\n a int\n}", (t) =>
          t.elements[0].items.push({ type: "partialInjection", name: { value: "q" } }),
        ),
      "bad-item",
    ],
    [
      "records in a partial",
      () =>
        edit("TablePartial p {\n a int\n}", (t) =>
          t.elements[0].items.push({ type: "records", table: null, columns: null, settings: [], rows: [] }),
        ),
      "bad-item",
    ],
    ["a dep property in a partial's column", () => edit("TablePartial p {\n a int [dep: 'x']\n}", () => {}), null],
    [
      "a dep property in a table's column",
      () => edit("Table t {\n a int [k: 'x']\n}", (t) => (col(t).settings[0].key.value = "dep")),
      "bad-setting",
    ],
    // Not yet printable (M1b).
    // Dep.
    [
      "a Dep endpoint of no parts",
      () => edit("Dep: a -> b", (t) => (t.elements[0].items[0].from.path = [])),
      "bad-name",
    ],
    [
      "a Dep endpoint of four parts",
      () => edit("Dep: a.b.c -> d", (t) => t.elements[0].items[0].from.path.push({ value: "x" })),
      "bad-name",
    ],
    ["a Dep endpoint of three parts", () => edit("Dep: s.t.c -> d", () => {}), null],
    ["a Dep arrow that isn't one", () => edit("Dep: a -> b", (t) => (t.elements[0].items[0].arrow = "=>")), "bad-dep"],
    [
      "a short Dep with two edges",
      () => edit("Dep: a -> b", (t) => t.elements[0].items.push(t.elements[0].items[0])),
      "bad-dep",
    ],
    [
      "a short Dep with a note",
      () =>
        edit(
          "Dep: a -> b",
          (t) => (t.elements[0].items[0] = { type: "note", value: { kind: "string", value: "x" }, form: "inline" }),
        ),
      "bad-dep",
    ],
    ["a Dep form neither short nor long", () => edit("Dep: a -> b", (t) => (t.elements[0].form = "medium")), "bad-dep"],
    [
      "a Dep value of true alone",
      () => edit("Dep d {\n a -> b\n k: x\n}", (t) => (t.elements[0].items[1].value.value.value = "True")),
      "bad-value",
    ],
    [
      "a Dep value of null alone",
      () => edit("Dep d {\n a -> b\n k: x\n}", (t) => (t.elements[0].items[1].value.value.value = "null")),
      "bad-value",
    ],
    ["a Dep value led by true", () => edit("Dep d {\n a -> b\n k: true x\n}", () => {}), null],
    [
      "a quoted Dep value word",
      () => edit("Dep d {\n a -> b\n k: x\n}", (t) => (t.elements[0].items[1].value.value.quoted = true)),
      "bad-value",
    ],
    [
      "a Dep value with two spaces",
      () => edit("Dep d {\n a -> b\n k: x\n}", (t) => (t.elements[0].items[1].value.value.value = "a  b")),
      "bad-value",
    ],
    [
      "a Dep value that isn't words",
      () => edit("Dep d {\n a -> b\n k: x\n}", (t) => (t.elements[0].items[1].value.value.value = "a-b")),
      "bad-value",
    ],
    [
      "a Dep property keyed note",
      () => edit("Dep d {\n a -> b\n k: x\n}", (t) => (t.elements[0].items[1].key.value = "Note")),
      "bad-key",
    ],
    [
      "a Dep property keyed Color",
      () => edit("Dep d {\n a -> b\n color: #fff\n}", (t) => (t.elements[0].items[1].key.value = "Color")),
      "bad-key",
    ],
    [
      "a Dep property color that isn't a color",
      () =>
        edit(
          "Dep d {\n a -> b\n color: #fff\n}",
          (t) => (t.elements[0].items[1].value = { kind: "string", value: "x" }),
        ),
      "bad-value",
    ],
    [
      "a Dep property of two words",
      () => edit("Dep d {\n a -> b\n k: x\n}", (t) => (t.elements[0].items[1].key.value = "a b")),
      "bad-key",
    ],
    [
      "a dep setting in a partial's column",
      () =>
        edit(
          "TablePartial p {\n a int [k: 1]\n}",
          (t) => (col(t).settings[0] = { kind: "dep", arrow: "->", target: { path: [{ value: "x" }] } }),
        ),
      "bad-setting",
    ],
    // DiagramView.
    [
      "an unknown DiagramView category",
      () => edit("DiagramView v {\n Tables {}\n}", (t) => (t.elements[0].blocks[0].category = "columns")),
      "bad-view",
    ],
    ["a DiagramView entry of two parts", () => edit("DiagramView v {\n Tables {\n  s.t\n }\n}", () => {}), null],
    // Metadata.
    [
      "a Metadata name of four parts",
      () => edit("Metadata Column s.t.c {\n k: 1\n}", (t) => t.elements[0].name.push({ value: "x" })),
      "bad-name",
    ],
    [
      "an unknown Metadata target",
      () => edit("Metadata Table t {\n k: 1\n}", (t) => (t.elements[0].target = "enum")),
      "bad-metadata",
    ],
    [
      "a Metadata known key in another case",
      () => edit("Metadata Table t {\n note: 'x'\n}", (t) => (t.elements[0].items[0].key.value = "Note")),
      "bad-key",
    ],
    [
      "a Metadata known key with the wrong value",
      () =>
        edit(
          "Metadata Table t {\n headercolor: #fff\n}",
          (t) => (t.elements[0].items[0].value = { kind: "string", value: "x" }),
        ),
      "bad-value",
    ],
    ["a Metadata note keyed on a Note target", () => edit("Metadata Note n {\n note: 'x'\n}", () => {}), null],
    [
      "a Metadata key of two words",
      () => edit("Metadata Table t {\n k: 1\n}", (t) => (t.elements[0].items[0].key.value = "a b")),
      "bad-key",
    ],
    // use.
    [
      "a double-quoted use path",
      () => edit("use * from './a'", (t) => (t.elements[0].path.doubleQuoted = true)),
      "bad-string",
    ],
    [
      "an unknown import kind",
      () => edit("use {\n table t\n} from './a'", (t) => (t.elements[0].imports[0].importKind = "ref")),
      "bad-use",
    ],
    ["a multi-line use path", () => edit("use * from '''./a'''", () => {}), null],
    // Front matter.
    [
      "a front-matter key with a colon",
      () => edit("---\nk: v\n---\n", (t) => (t.frontMatter.entries[0].key.value = "a:b")),
      "bad-front-matter",
    ],
    [
      "an empty front-matter key",
      () => edit("---\nk: v\n---\n", (t) => (t.frontMatter.entries[0].key.value = "")),
      "bad-front-matter",
    ],
    [
      "a front-matter key with spaces at an end",
      () => edit("---\nk: v\n---\n", (t) => (t.frontMatter.entries[0].key.value = " k")),
      "bad-front-matter",
    ],
    [
      "a front-matter key starting ---",
      () => edit("---\nk: v\n---\n", (t) => (t.frontMatter.entries[0].key.value = "---k")),
      "bad-front-matter",
    ],
    [
      "a front-matter value with a line break",
      () => edit("---\nk: v\n---\n", (t) => (t.frontMatter.entries[0].value.value = "a\nb")),
      "bad-front-matter",
    ],
    [
      "a front-matter value of ---",
      () => edit("---\nk: v\n---\n", (t) => (t.frontMatter.entries[0].value.value = "---")),
      null,
    ],
    [
      "a front-matter value with a quote at an end",
      () => edit("---\nk: v\n---\n", (t) => (t.frontMatter.entries[0].value.value = 'a"')),
      null,
    ],
    [
      "a front-matter value with spaces at both ends",
      () => edit("---\nk: v\n---\n", (t) => (t.frontMatter.entries[0].value.value = " a ")),
      null,
    ],
    [
      "an empty front-matter value",
      () => edit("---\nk: v\n---\n", (t) => (t.frontMatter.entries[0].value.value = "")),
      null,
    ],
    [
      "an architecture file with elements",
      () =>
        edit("---\ndiagram_type: arch\n---\n", (t) => t.elements.push(dbml.parse("Table t {\n a int\n}").elements[0])),
      "bad-front-matter",
    ],
    ["an architecture file", () => edit("---\ndiagram_type: Architecture\n---\n", () => {}), null],
    ["a dep setting", () => edit("Table t [dep: -> a.b] {\n a int [dep: <- s.t.c]\n}", () => {}), null],
    ["front matter", () => edit("---\nk: v\n---\nTable t {\n a int\n}", () => {}), null],
  ];

  it.each(cases)("%s", (_label, build, reason) => {
    const tree = build();
    expect(reasonOf(() => stringify(tree))).toBe(reason);
    if (reason === null) expect(roundTrip(tree, {})).toBeNull();
  });

  it("throws a NotPrintableError naming the node", () => {
    const tree = edit("Table t {\n id int [default: 1]\n}", (t) => (col(t).settings[0].value.value = Number.NaN));
    try {
      stringify(tree);
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(NotPrintableError);
      expect((error as NotPrintableError).name).toBe("NotPrintableError");
      expect((error as NotPrintableError).node).toBe((tree as Any).elements[0].items[0].settings[0].value);
    }
  });
});

describe("a lone table item", () => {
  const column = (dbml.parse("TablePartial p {\n a int [dep: 'x']\n}").elements[0] as Any).items[0];

  it("prints a partial's column alone and inside a partial, and throws inside a table", () => {
    expect(stringify(column)).toBe("a int [dep: 'x']");
    expect(reasonOf(() => stringify(edit("Table t {\n a int\n}", (t) => (t.elements[0].items[0] = column))))).toBe(
      "bad-setting",
    );
  });

  it("prints a partial injection and a records block alone", () => {
    expect(stringify({ type: "partialInjection", name: { value: "base" } })).toBe("~base");
    expect(
      stringify({
        type: "records",
        table: null,
        columns: null,
        settings: [],
        rows: [{ fields: [{ kind: "number", value: 1 }] }],
      }),
    ).toBe("records {\n  1\n}");
  });
});

describe("normalisation", () => {
  it("prints a number without raw from its value, which reads back with raw", () => {
    for (const [value, text] of [
      [1.5, "1.5"],
      [-0, "-0"],
      [1e21, "1e+21"],
      [-7, "-7"],
    ] as const) {
      const tree = edit(
        "Table t {\n id int [default: 1]\n}",
        (t) => (col(t).settings[0].value = { kind: "number", value }),
      );
      const out = stringify(tree);
      expect(out).toContain(`[default: ${text}]`);
      expect((dbml.parse(out) as Any).elements[0].items[0].settings[0].value.value).toBe(value);
    }
    const redundant = edit("Table t {\n id int [default: 42]\n}", (t) => (col(t).settings[0].value.raw = "42"));
    expect(stringify(redundant)).toContain("[default: 42]");
  });

  it("prints a string without multiline on one line, a line break escaped", () => {
    const tree = edit(
      "Table t {\n id int [default: 'x']\n}",
      (t) => (col(t).settings[0].value = { kind: "string", value: "a\nb" }),
    );
    expect(stringify(tree)).toBe("Table t {\n  id int [default: 'a\\nb']\n}\n");
  });
});

// --- Names ---

const PLACEHOLDER = "PLACEHOLDER";

// One document per group of name positions; every identifier spelled
// PLACEHOLDER takes the name under test.
const TEMPLATES = [
  "Table PLACEHOLDER.PLACEHOLDER as PLACEHOLDER {\n PLACEHOLDER PLACEHOLDER.PLACEHOLDER(PLACEHOLDER) [ref: > PLACEHOLDER.PLACEHOLDER.PLACEHOLDER, default: PLACEHOLDER.PLACEHOLDER.PLACEHOLDER]\n ~PLACEHOLDER\n indexes {\n  PLACEHOLDER [type: PLACEHOLDER]\n  (PLACEHOLDER, PLACEHOLDER)\n }\n records (PLACEHOLDER) {\n  PLACEHOLDER.PLACEHOLDER\n }\n}",
  "Enum PLACEHOLDER.PLACEHOLDER as PLACEHOLDER {\n PLACEHOLDER\n}",
  "Ref PLACEHOLDER: PLACEHOLDER.PLACEHOLDER.PLACEHOLDER > PLACEHOLDER.(PLACEHOLDER, PLACEHOLDER)",
  "Ref PLACEHOLDER {\n PLACEHOLDER.PLACEHOLDER > PLACEHOLDER.PLACEHOLDER\n}",
  "TableGroup PLACEHOLDER {\n PLACEHOLDER.PLACEHOLDER\n PLACEHOLDER\n}",
  "TablePartial PLACEHOLDER {\n PLACEHOLDER int\n}",
  "Project PLACEHOLDER {\n}",
  "Note PLACEHOLDER.PLACEHOLDER {\n 'x'\n}",
  "records PLACEHOLDER.PLACEHOLDER(PLACEHOLDER) {\n 1\n}",
  "Dep PLACEHOLDER: PLACEHOLDER.PLACEHOLDER.PLACEHOLDER -> PLACEHOLDER",
  "Dep {\n PLACEHOLDER.PLACEHOLDER -> PLACEHOLDER\n}",
  "Table t [dep: -> PLACEHOLDER.PLACEHOLDER] {\n a int [dep: <- PLACEHOLDER]\n}",
  "DiagramView PLACEHOLDER {\n Tables {\n  PLACEHOLDER.PLACEHOLDER\n }\n Schemas {\n  PLACEHOLDER\n }\n}",
  "Metadata Column PLACEHOLDER.PLACEHOLDER.PLACEHOLDER {\n k: 1\n}",
  "use {\n table PLACEHOLDER.PLACEHOLDER as PLACEHOLDER\n} from './a'",
];

/** Every `Ident` in the tree spelled PLACEHOLDER, replaced by `make()`. */
const fill = (node: Any, make: () => Ident): Any => {
  if (Array.isArray(node)) return node.map((child) => fill(child, make));
  if (node === null || typeof node !== "object") return node;
  if (node.value === PLACEHOLDER && !("kind" in node) && Object.keys(node).every((k) => k === "value" || k === "span"))
    return make();
  return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, fill(v, make)]));
};

describe("hand-built names", () => {
  it.each(TEMPLATES)("read back the same in every position of %j", (template) => {
    const parsed = dbml.parse(template);
    const problems: string[] = [];
    for (const word of NAMES) {
      const tree = fill(parsed, () => ({ value: word }) as Ident);
      const expected = fill(
        parsed,
        () => (isBareWord(word) ? { value: word } : { value: word, quoted: true }) as Ident,
      );
      let text: string;
      try {
        text = stringify(tree);
      } catch (error) {
        problems.push(`${JSON.stringify(word)}: throws ${String(error)}`);
        continue;
      }
      try {
        if (shape(dbml.parse(text)) !== shape(expected))
          problems.push(`${JSON.stringify(word)}: reads back differently\n${text}`);
      } catch (error) {
        problems.push(`${JSON.stringify(word)}: doesn't parse back: ${String(error)}\n${text}`);
      }
    }
    expect(problems).toEqual([]);
  });

  it("keeps a name bare exactly when the lexer reads it as one name", () => {
    expect(NAMES.filter(isBareWord).sort()).toEqual(
      NAMES.filter((word) => {
        try {
          const table = dbml.parse(`Table ${word} {\n id int\n}`).elements[0] as Any;
          return table.name.schema === null && table.name.name.value === word && table.name.name.quoted !== true;
        } catch {
          return false;
        }
      }).sort(),
    );
  });

  it("prints names @dbml/core reads the same", () => {
    // `""` is left out: @dbml/core reads it, but its validator rejects an
    // empty column or enum value name (a semantic check, not syntax).
    const core = new Parser();
    const problems: string[] = [];
    for (const word of NAMES.filter((w) => w !== "")) {
      const read = (template: string, names: (schema: Any) => string[]): void => {
        const text = stringify(fill(dbml.parse(template), () => ({ value: word }) as Ident));
        try {
          const got = names((core.parse(text, "dbmlv2") as Any).schemas[0]);
          if (got.some((n) => n !== word)) problems.push(`${JSON.stringify(word)}: core reads ${JSON.stringify(got)}`);
        } catch (error) {
          problems.push(
            `${JSON.stringify(word)}: core rejects it: ${String((error as Any).diags?.[0]?.message ?? error)}\n${text}`,
          );
        }
      };
      read(
        "Table PLACEHOLDER {\n PLACEHOLDER int\n indexes {\n  PLACEHOLDER\n }\n}\nEnum e {\n PLACEHOLDER\n}\nTableGroup g {\n PLACEHOLDER\n}",
        (schema) => [
          schema.tables[0].name,
          schema.tables[0].fields[0].name,
          schema.tables[0].indexes[0].columns[0].value,
          schema.enums[0].values[0].name,
          schema.tableGroups[0].tables[0].name,
        ],
      );
      read("Table t as PLACEHOLDER {\n id int\n}", (schema) => [schema.tables[0].alias]);
    }
    expect(problems).toEqual([]);
  });

  it('prints an empty unquoted name as ""', () => {
    const tree = edit("Table t {\n id int\n}", (t) => (t.elements[0].name.name = { value: "" }));
    expect(stringify(tree)).toBe('Table "" {\n  id int\n}\n');
  });
});
