import { describe, expect, it } from "vitest";
import { dbml } from "../src/index";
import { stringify } from "../src/print/index";
import { CORPUS } from "./corpus";
import { roundTrip } from "./print-helpers";
import { WORKSPACE_CORPUS } from "./workspace-corpus";

// Exact output, construct by construct. The round trip over the corpora is in
// print-roundtrip.test.ts; hand-built trees are in print-hand-built.test.ts.

const print = (source: string, options?: Parameters<typeof stringify>[1]) => stringify(dbml.parse(source), options);

describe("layout", () => {
  it("prints a document, a blank line between elements, ending in a line break", () => {
    expect(print("Table a {\n id int\n}\nTable b {\n id int\n}")).toBe(
      "Table a {\n  id int\n}\n\nTable b {\n  id int\n}\n",
    );
  });

  it("prints an empty document as nothing", () => {
    expect(print("")).toBe("");
    expect(print("// only a comment\n")).toBe("");
  });

  it("prints an empty body on one line", () => {
    expect(print("Table t {\n}")).toBe("Table t {}\n");
    expect(print("Project {\n}")).toBe("Project {}\n");
  });

  it("indents with the indent option", () => {
    const source = "Table t {\n id int\n indexes {\n  id\n }\n}";
    expect(print(source, { indent: "\t" })).toBe("Table t {\n\tid int\n\tindexes {\n\t\tid\n\t}\n}\n");
    expect(print(source, { indent: 4 })).toBe("Table t {\n    id int\n    indexes {\n        id\n    }\n}\n");
    expect(print(source, { indent: 0 })).toBe("Table t {\nid int\nindexes {\nid\n}\n}\n");
  });

  it("breaks settings lists and composite lists at the width, never before a [", () => {
    const source =
      "Table t [headercolor: #fff, note: 'a table'] {\n id int [pk, not null, note: 'the id']\n indexes {\n  (id, other_column) [unique]\n }\n}";
    expect(print(source)).toBe(
      "Table t [headercolor: #fff, note: 'a table'] {\n  id int [pk, not null, note: 'the id']\n  indexes {\n    (id, other_column) [unique]\n  }\n}\n",
    );
    expect(print(source, { width: 20 })).toBe(
      [
        "Table t [",
        "  headercolor: #fff,",
        "  note: 'a table'",
        "] {",
        "  id int [",
        "    pk,",
        "    not null,",
        "    note: 'the id'",
        "  ]",
        "  indexes {",
        "    (",
        "      id,",
        "      other_column",
        "    ) [unique]",
        "  }",
        "}",
        "",
      ].join("\n"),
    );
  });

  it("breaks a composite Ref endpoint at the width", () => {
    expect(print("Ref: aaaaaaa.(bbbbbbb, ccccccc) > ddddddd.(eeeeeee, fffffff)", { width: 10 })).toBe(
      "Ref: aaaaaaa.(\n  bbbbbbb,\n  ccccccc\n) > ddddddd.(\n  eeeeeee,\n  fffffff\n)\n",
    );
  });

  it("rejects bad options with a TypeError", () => {
    const tree = dbml.parse("Table t {\n id int\n}");
    for (const options of [{ indent: -1 }, { indent: 1.5 }, { indent: "x" }, { width: 0 }, { width: Number.NaN }]) {
      expect(() => stringify(tree, options as never)).toThrow(TypeError);
    }
  });
});

describe("names and values", () => {
  it("keeps a name's quotes and quotes a name that needs them", () => {
    expect(print('Table "users" {\n "id" int\n}')).toBe('Table "users" {\n  "id" int\n}\n');
    expect(print('Table "a\\nb" {\n "" int\n}')).toBe('Table "a\\nb" {\n  "" int\n}\n');
    expect(print('Table "a\\"b\\\\c" {\n id int\n}')).toBe('Table "a\\"b\\\\c" {\n  id int\n}\n');
  });

  it("prints strings in the form their flags say", () => {
    expect(print("Table t {\n id int [default: 'it\\'s']\n}")).toBe("Table t {\n  id int [default: 'it\\'s']\n}\n");
    expect(print('Table t {\n id int [default: "x"]\n}')).toBe('Table t {\n  id int [default: "x"]\n}\n');
    expect(print("Table t {\n id int [default: '''a\nb''']\n}")).toBe("Table t {\n  id int [default: '''a\nb''']\n}\n");
    expect(print("Table t {\n id int [default: 'a\\\\b']\n}")).toBe("Table t {\n  id int [default: 'a\\\\b']\n}\n");
  });

  it("prints numbers as written", () => {
    expect(
      print("Table t {\n a int [default: 1.50]\n b int [default: -7]\n c int [default: 1e5]\n d int[3][]\n}"),
    ).toBe("Table t {\n  a int [default: 1.50]\n  b int [default: -7]\n  c int [default: 1e5]\n  d int[3][]\n}\n");
  });

  it("prints a multi-line note as an indented block", () => {
    const source = "Table t {\n id int\n Note: '''\n   one\n     two\n '''\n}";
    expect(print(source)).toBe("Table t {\n  id int\n  Note: '''\n    one\n      two\n  '''\n}\n");
    expect(print(source, { indent: "\t" })).toBe("Table t {\n\tid int\n\tNote: '''\n\t\tone\n\t\t  two\n\t'''\n}\n");
    expect(print("Note n {\n  '''x\n  y'''\n}")).toBe("Note n {\n  '''\n    x\n      y'''\n}\n");
  });

  it("prints a note's whitespace-only value as written", () => {
    expect(print("Table t {\n id int\n Note: '''  '''\n}")).toBe("Table t {\n  id int\n  Note: '''  '''\n}\n");
  });
});

describe("constructs", () => {
  it("prints columns with types, bare flags and settings", () => {
    expect(
      print("Table s.t as a {\n id int pk unique [increment, note: 'x']\n n \"double precision\"(1, 'a', MAX)\n}"),
    ).toBe("Table s.t as a {\n  id int pk unique [increment, note: 'x']\n  n \"double precision\"(1, 'a', MAX)\n}\n");
    expect(print("Table t {\n id int [primary key, null, not null, ref: <>? u.id, check: `id > 0`]\n}")).toBe(
      "Table t {\n  id int [primary key, null, not null, ref: <>? u.id, check: `id > 0`]\n}\n",
    );
  });

  it("prints Refs in their form", () => {
    expect(print("Ref r: a.b > c.d [delete: cascade, update: set null, inactive]")).toBe(
      "Ref r: a.b > c.d [delete: cascade, update: set null, inactive]\n",
    );
    expect(print("Ref {\n s.a.(x, y) ?<? c.(x, y)\n}")).toBe("Ref {\n  s.a.(x, y) ?<? c.(x, y)\n}\n");
  });

  it("prints notes in their form", () => {
    expect(print("Table t {\n id int\n Note { 'x' }\n}")).toBe("Table t {\n  id int\n  Note {\n    'x'\n  }\n}\n");
    expect(print("Project p {\n k: 'v'\n Note: 'x'\n}")).toBe("Project p {\n  k: 'v'\n  Note: 'x'\n}\n");
  });

  it("prints indexes, sort orders and checks", () => {
    expect(
      print(
        "Table t {\n id int\n indexes {\n  id[desc]\n  (a [asc], `lower(b)`) [unique, name: 'i', type: btree]\n  a b\n }\n checks {\n  `a > 0` [name: 'c']\n }\n}",
      ),
    ).toBe(
      "Table t {\n  id int\n  indexes {\n    id[desc]\n    (a [asc], `lower(b)`) [unique, name: 'i', type: btree]\n    a b\n  }\n  checks {\n    `a > 0` [name: 'c']\n  }\n}\n",
    );
  });

  it("writes a space before a line of settings alone, which would otherwise bind to the entry above", () => {
    for (const before of ["id", "(a, b)", "`x`", "id [pk]", "[]"]) {
      const source = `Table t {\n id int\n indexes {\n  ${before} \n  [unique]\n }\n}`;
      const text = print(source);
      expect(text).toContain(`    ${before} \n    [unique]\n`);
      expect(roundTrip(dbml.parse(source), {})).toBeNull();
      expect(roundTrip(dbml.parse(source), { indent: "\t" })).toBeNull();
    }
    expect(print("Table t {\n id int\n indexes {\n  []\n }\n}")).toBe(
      "Table t {\n  id int\n  indexes {\n    []\n  }\n}\n",
    );
  });

  it("reads back the parsed trees that need that space", () => {
    for (const source of [
      "Table t {\n id int\n indexes {\n  id \n  [unique]\n }\n}",
      "Table t {\n id int\n indexes {\n  id // c\n[unique]\n }\n}",
    ]) {
      expect(roundTrip(dbml.parse(source), {})).toBeNull();
    }
  });

  it("prints records, with empty fields", () => {
    expect(print("records s.t(a, b) [example] {\n 1, 'x'\n , 2\n 3,\n true, e.v\n}")).toBe(
      "records s.t(a, b) [example] {\n  1, 'x'\n  , 2\n  3,\n  true, e.v\n}\n",
    );
    expect(print("Table t {\n a int\n records {\n  1\n }\n records (a) {\n  2\n }\n}")).toBe(
      "Table t {\n  a int\n  records {\n    1\n  }\n  records (a) {\n    2\n  }\n}\n",
    );
  });

  it("prints enums, table groups, sticky notes, partials and injections", () => {
    expect(print("Enum s.e {\n a [note: 'x']\n b\n}")).toBe("Enum s.e {\n  a [note: 'x']\n  b\n}\n");
    expect(print("TableGroup g [color: #fff] {\n s.t\n Note: 'n'\n}")).toBe(
      "TableGroup g [color: #fff] {\n  s.t\n  Note: 'n'\n}\n",
    );
    expect(print("Note n [color: none] {\n 'x'\n}")).toBe("Note n [color: none] {\n  'x'\n}\n");
    expect(print("TablePartial p [headercolor: #abc] {\n id int\n}\nTable t {\n ~p\n}")).toBe(
      "TablePartial p [headercolor: #abc] {\n  id int\n}\n\nTable t {\n  ~p\n}\n",
    );
  });

  it("prints an element or a table item alone, without a final line break", () => {
    const table = dbml.parse("Table t {\n id int [pk]\n}").elements[0]!;
    expect(stringify(table)).toBe("Table t {\n  id int [pk]\n}");
    if (table.type !== "table") throw new Error("not a table");
    expect(stringify(table.items[0]!)).toBe("id int [pk]");
  });
});

describe("Dep, DiagramView, Metadata, use and front matter", () => {
  it("prints Deps in their form, with settings, notes and properties", () => {
    expect(print("Dep d [color: #fff, owner: data team]: s.t.c -> u [lag: 2]")).toBe(
      "Dep d [color: #fff, owner: data team]: s.t.c -> u [lag: 2]\n",
    );
    expect(print("Dep: a <- b")).toBe("Dep: a <- b\n");
    expect(
      print("Dep {\n a -> b [note: 'x']\n Note: 'n'\n color: #abc\n tier: gold silver\n ok: true\n gone: null\n}"),
    ).toBe(
      "Dep {\n  a -> b [note: 'x']\n  Note: 'n'\n  color: #abc\n  tier: gold silver\n  ok: true\n  gone: null\n}\n",
    );
  });

  it("prints the dep setting on tables and columns", () => {
    expect(print("Table t [dep: <- s.raw] {\n a int [dep: -> u.b]\n}")).toBe(
      "Table t [dep: <- s.raw] {\n  a int [dep: -> u.b]\n}\n",
    );
  });

  it("prints DiagramViews with their blocks, * lines and empty blocks", () => {
    expect(print("DiagramView v {\n *\n Tables {\n  s.t\n  *\n }\n Schemas {}\n}")).toBe(
      "DiagramView v {\n  *\n  Tables {\n    s.t\n    *\n  }\n  Schemas {}\n}\n",
    );
  });

  it("prints Metadata with its target keyword and known keys", () => {
    expect(print("metadata column s.t.c {\n NOTE: 'x'\n pii: true\n}\nMetadata note n {\n color: none\n}")).toBe(
      "Metadata Column s.t.c {\n  note: 'x'\n  pii: true\n}\n\nMetadata Note n {\n  color: none\n}\n",
    );
  });

  it("prints use and reuse, everything or a list", () => {
    expect(
      print("use * from './a'\nreuse {\n TablePartial p as q\n schema s\n} from '''./b'''\nuse {} from './c'"),
    ).toBe("use * from './a'\n\nreuse {\n  tablepartial p as q\n  schema s\n} from '''./b'''\n\nuse {} from './c'\n");
  });

  it("prints front matter first, quoting a value its reader would trim", () => {
    expect(print("---\ntitle:   My DB  \nk: ' padded '\nq: \"a\n---\nTable t {\n id int\n}")).toBe(
      '---\ntitle: My DB\nk: " padded "\nq: a\n---\n\nTable t {\n  id int\n}\n',
    );
    expect(print("---\n---\n")).toBe("---\n---\n");
    // The reader splits lines on \n only, so a \r inside a key or value is part of it.
    expect(print("---\nk\rx: a\rb\n---\n")).toBe("---\nk\rx: a\rb\n---\n");
    expect(roundTrip(dbml.parse("---\nk\rx: a\rb\n---\n"), {})).toBeNull();
    expect(roundTrip(dbml.parse("---\nk: ' padded '\nq: \"a\n---\n"), { indent: "\t" })).toBeNull();
  });
});

describe("golden", () => {
  it("prints the corpus to byte-identical text", async () => {
    const entries = [...CORPUS, ...WORKSPACE_CORPUS].map(({ name, dbml: source }) => {
      const tree = dbml.parse(source);
      return { name, default: stringify(tree), tab: stringify(tree, { indent: "\t" }) };
    });
    await expect(`${JSON.stringify(entries, null, 2)}\n`).toMatchFileSnapshot("./print.golden.json");
  });
});
