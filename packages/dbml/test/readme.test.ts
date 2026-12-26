import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as nodePath from "node:path";
import { Parser } from "@dbml/core";
import { createInputStream, ParseError, stripSpans } from "@parser-kit/core";
import { describe, expect, it } from "vitest";
import { dbml, dbmlLexer } from "../src/index";
import { NotPrintableError, type StringifyInput, stringify } from "../src/print/index";
import { resolve } from "../src/resolve/index";
import { coreInfos } from "./differential-shared";
import { parseError } from "./helpers";

// Keeps README.md honest. The code examples are read out of the README itself
// (the DBML they parse and the output their comments promise), so editing an
// example without updating the parser, or the reverse, fails here. The claims
// in the prose sections (supported syntax, AST conventions, differences from
// @dbml/core, what isn't supported yet) are checked with equivalent inputs.

const README = readFileSync(new URL("../README.md", import.meta.url), "utf8");

/** The README's ```ts code blocks, in order. */
const blocks = [...README.matchAll(/```ts\n([\s\S]*?)```/g)].map((match) => match[1]!);

/** The one ```ts block that contains `marker`. */
const block = (marker: string): string => {
  const found = blocks.filter((code) => code.includes(marker));
  expect(found, `one README block containing ${marker}`).toHaveLength(1);
  return found[0]!;
};

/** The text of the first template literal in `code`. */
const template = (code: string): string => /`([\s\S]*?)`\)/.exec(code)![1]!;

/** The first double-quoted string literal in `code` that follows `call`, decoded. */
const stringAfter = (code: string, call: string): string => {
  const rest = code.slice(code.indexOf(call) + call.length);
  return JSON.parse(/"(?:[^"\\]|\\.)*"/.exec(rest)![0]) as string;
};

/** The `// ` comment lines of `code` after the line containing `marker`, comment markers removed. */
const commentAfter = (code: string, marker: string): string[] =>
  code
    .slice(code.indexOf(marker))
    .split("\n")
    .slice(1)
    .filter((line) => line.startsWith("//"))
    .map((line) => line.replace(/^\/\/ ?/, ""));

const accepts = (text: string): boolean => dbml.diagnose(text).errors.length === 0;

describe("README examples", () => {
  it("quick start: parses the two tables and prints their column counts", () => {
    const code = block("for (const element of doc.elements)");
    const doc = dbml.parse(template(code));
    const printed: string[] = [];
    for (const element of doc.elements) {
      if (element.type === "table") printed.push(`${element.name.name.value} ${element.items.length}`);
    }
    expect(printed).toEqual(commentAfter(code, "console.log"));
    expect(printed).toEqual(["users 2", "posts 3"]);
  });

  it("parse throws a ParseError whose message carries the position", () => {
    const code = block('uniq]\\n}");');
    const source = stringAfter(code, "dbml.parse(");
    expect(() => dbml.parse(source)).toThrow(ParseError);
    try {
      dbml.parse(source);
    } catch (error) {
      expect(`ParseError: ${(error as ParseError).message}`).toBe(commentAfter(code, "dbml.parse(")[0]);
      expect((error as ParseError).msg).toBe('Expected ":" but found "]"');
      expect((error as ParseError).start).toEqual({ row: 2, col: 22 });
    }
  });

  it("diagnose reports both errors and keeps the rest", () => {
    const code = block("dbml.diagnose(");
    const { ast, errors } = dbml.diagnose(template(code));
    const comments = commentAfter(code, "`);");
    expect(errors.map((error) => error.message)).toEqual([comments[0]!.replace(/^errors: /, ""), comments[1]!.trim()]);
    expect(comments[2]).toBe("ast.elements: the users table (columns id and email) and the status enum");
    expect(ast.elements.map((element) => element.type)).toEqual(["table", "enum"]);
    const [users] = ast.elements;
    expect(users?.type === "table" && users.items.map((item) => item.type === "column" && item.name.value)).toEqual([
      "id",
      "email",
    ]);
  });

  it("diagnose never throws and parse throws diagnose's first error", () => {
    const source = template(block("dbml.diagnose("));
    const first = dbml.diagnose(source).errors[0]!;
    expect(parseError(source)).toEqual({ msg: first.msg, start: first.start });
  });

  it("the methods work detached", () => {
    const { parse } = dbml;
    expect(["Table a { id int }", "Table b { id int }"].map(parse)).toHaveLength(2);
  });

  it("the column example matches the stripped AST in its comment", () => {
    const code = block("stripSpans(table.items[0]);");
    const source = stringAfter(code, "dbml.parse(");
    const [table] = dbml.parse(source).elements;
    expect(table?.type).toBe("table");
    const expected = new Function(`return (${commentAfter(code, "stripSpans(table.items[0]);").join("\n")});`)();
    expect(table?.type === "table" && stripSpans(table.items[0])).toEqual(expected);
  });
});

describe("README supported syntax", () => {
  it("takes any word as a Project key but an element keyword other than Note", () => {
    expect(accepts("Project p {\n  owner: 'me'\n  use: 'x'\n  Note: 'n'\n}")).toBe(true);
    for (const key of ["table", "ref", "dep", "Project", "indexes"]) {
      expect(accepts(`Project p {\n  ${key}: 'x'\n}`)).toBe(false);
    }
  });

  it("parses a document using every listed construct", () => {
    const doc = dbml.parse(`
Project shop {
  database_type: 'PostgreSQL'
  Note: 'The shop'
}
Project {
  owner: 'me'
  Note { 'block form' }
}
Table s."order items" as U [headercolor: #3498DB, note: 'items', owner team: 'billing'] {
  id int pk
  qty decimal(10, 2) [default: -1.5e2, check: \`qty > 0\`, check: \`qty < 100\`]
  name varchar(MAX) [not null, unique, note: 'it\\'s', pii: true]
  tags int[]
  grid int[3]
  ratio "double precision" [null, default: \`now()\`]
  state s.status [default: s.status.active]
  user_id int [
    ref: > users.id,
    ref: - profiles.id
  ]
  serial int [primary key, increment, default: true]
  Note: 'table note'
  indexes {
    (id, name) [pk]
    \`lower(name)\` [name: 'lower_name', type: hash]
    (\`id*3\`, id) [unique, note: 'mixed']
    id name
    (id [asc], name [desc])
  }
  checks {
    \`qty >= 0\` [name: 'positive_qty']
  }
  ~base
  records (id, qty) {
    1, 2
  }
}
Table a { id int }
Table users { id int }
Table profiles { id int }
Table t { a int
  b int
  c int }
Table t2 { a int
  b int
  c int }
Ref named: users.id < profiles.id
Ref { users.id - profiles.id [delete: cascade, update: set null, color: #fff, inactive, note: 'n', custom: 1] }
Ref: users.id <> profiles.id
Ref: users.id >? profiles.id
Ref: users.id ?<>? profiles.id
Ref: t.(a, b) > t2.(a, b)
Ref: s.users.id > profiles.id [update: no action, delete: set default]
Ref: users.id > profiles.id [delete: restrict]
enum v2.job_status as JobStatus {
  active
  "on hold" [note: 'paused']
}
TableGroup g [color: #abc, note: 'group', custom: 'x'] {
  users
  s.posts
  Note: 'group note'
}
Note sticky [color: #fff] { 'a sticky note' }
TablePartial base [headercolor: #000, note: 'partial'] {
  created_at timestamp
  Note: 'partial note'
  indexes { created_at }
  checks { \`created_at > 0\` }
}
records users(id, name) [example] {
  1, 'A'
  -2, , \`now()\`
  3, true, null, status.active
  4, false,
}
`);
    expect(doc.elements.map((element) => element.type)).toEqual([
      "project",
      "project",
      "table",
      "table",
      "table",
      "table",
      "table",
      "table",
      "ref",
      "ref",
      "ref",
      "ref",
      "ref",
      "ref",
      "ref",
      "ref",
      "enum",
      "tableGroup",
      "stickyNote",
      "tablePartial",
      "records",
    ]);
  });

  it("keeps keywords contextual and case-insensitive", () => {
    expect(
      accepts("TABLE note {\n  ref int\n  table text\n  indexes int\n  records int\n  pk int\n  null int\n}"),
    ).toBe(true);
    expect(accepts("table Table as Note {\n  id int\n}\nenum ref {\n  note\n  pk\n}")).toBe(true);
  });

  it("reads DiagramView blocks in any case, names and *, and empty views and blocks", () => {
    const doc = stripSpans(
      dbml.parse(
        "DiagramView sales_view {\n  tables {\n    users\n    sales.orders\n  }\n  Notes { * }\n  Schemas { }\n}\nDiagramView v {}",
      ),
    );
    expect(doc.elements).toEqual([
      {
        type: "diagramView",
        name: { value: "sales_view" },
        blocks: [
          {
            type: "block",
            category: "tables",
            entries: [
              { type: "name", name: { schema: null, name: { value: "users" } } },
              { type: "name", name: { schema: { value: "sales" }, name: { value: "orders" } } },
            ],
          },
          { type: "block", category: "notes", entries: [{ type: "all" }] },
          { type: "block", category: "schemas", entries: [] },
        ],
      },
      { type: "diagramView", name: { value: "v" }, blocks: [] },
    ]);
    expect(stripSpans(dbml.parse("DiagramView all_of_it { * }")).elements[0]).toEqual({
      type: "diagramView",
      name: { value: "all_of_it" },
      blocks: [{ type: "all" }],
    });
  });

  it("reads front matter the way @dbml/core does, not as YAML", () => {
    const doc = dbml.parse(
      "---\ntitle: E-commerce\nowner: 'data-team'\nno key here\nurl: http://x:1/y\n---\nTable t {\n  id int\n}",
    );
    expect(stripSpans(doc).frontMatter).toEqual({
      type: "frontMatter",
      entries: [
        { type: "entry", key: { value: "title" }, value: { value: "E-commerce" } },
        { type: "entry", key: { value: "owner" }, value: { value: "data-team" } },
        { type: "entry", key: { value: "url" }, value: { value: "http://x:1/y" } },
      ],
    });
    expect(doc.span.start).toEqual({ row: 1, col: 0 });
    expect(doc.elements).toHaveLength(1);
    const arch = dbml.diagnose("---\ndiagram_type: Architecture\n---\nServer api\nLink: api > % db\n");
    expect(arch.ast.frontMatter?.entries).toHaveLength(1);
    expect(arch.errors.map((error) => error.msg)).toEqual([
      "Expected a schema element but found an architecture file (diagram_type: Architecture)",
    ]);
  });

  it("reads Dep in its short, long and inline forms, endpoints as written and bare-word values", () => {
    const doc = dbml.parse(
      "Dep name: raw_orders -> stg_orders\n" +
        "Dep name [color: #79AD51] {\n  a -> b\n  note: 'x'\n  materialized: 'table'\n  owner: data_team\n}\n" +
        "Table t [dep: <- source] {\n  c int [dep: -> report.total]\n}\n" +
        "Dep: s.t.c <- b",
    );
    expect(doc.elements.map((element) => element.type)).toEqual(["dep", "dep", "table", "dep"]);
    const [short, long, table, last] = stripSpans(doc).elements;
    expect(short?.type === "dep" && short.items[0]).toMatchObject({ type: "edge", arrow: "->" });
    expect(long?.type === "dep" && long.items.map((item) => item.type)).toEqual([
      "edge",
      "note",
      "property",
      "property",
    ]);
    expect(long?.type === "dep" && long.items[3]).toEqual({
      type: "property",
      key: { value: "owner" },
      value: { kind: "identifier", value: { value: "data_team" } },
    });
    expect(table?.type === "table" && table.settings).toEqual([
      { kind: "dep", arrow: "<-", target: { path: [{ value: "source" }] } },
    ]);
    expect(last?.type === "dep" && last.items[0]).toMatchObject({
      from: { path: [{ value: "s" }, { value: "t" }, { value: "c" }] },
      arrow: "<-",
    });
    expect(accepts("Table t [owner: data_team] {\n  id int\n}")).toBe(false);
  });

  it("reads Metadata for each kind, names of one to three parts and custom-property values", () => {
    const doc = stripSpans(
      dbml.parse(
        "Metadata Table users {\n  owner: 'scott'\n}\nmetadata column auth.users.id {\n  pii: true\n  n: -1\n  c: #fff\n  z: none\n}",
      ),
    );
    expect(doc.elements).toEqual([
      {
        type: "metadata",
        target: "table",
        name: [{ value: "users" }],
        items: [{ type: "property", key: { value: "owner" }, value: { kind: "string", value: "scott" } }],
      },
      {
        type: "metadata",
        target: "column",
        name: [{ value: "auth" }, { value: "users" }, { value: "id" }],
        items: [
          { type: "property", key: { value: "pii" }, value: { kind: "boolean", value: true } },
          { type: "property", key: { value: "n" }, value: { kind: "number", value: -1 } },
          { type: "property", key: { value: "c" }, value: { kind: "color", value: "#fff" } },
          { type: "property", key: { value: "z" }, value: { kind: "identifier", value: { value: "none" } } },
        ],
      },
    ]);
    expect(accepts("Metadata Table a {\n  k: word\n}")).toBe(false);
  });

  it("reads use and reuse: *, a list of every kind with aliases, and a single-quoted path", () => {
    const doc = stripSpans(
      dbml.parse(
        "use * from './base'\nreuse {\n  table users as u\n  enum status\n  tablepartial base\n  note n\n  schema auth\n  tablegroup g\n} from './base.dbml'",
      ),
    );
    expect(
      doc.elements.map(
        (element) => element.type === "use" && [element.reexport, element.imports?.length ?? "*", element.path.value],
      ),
    ).toEqual([
      [false, "*", "./base"],
      [true, 6, "./base.dbml"],
    ]);
    expect(accepts('use * from "./base"')).toBe(false);
  });

  it("reads the listed lexical forms", () => {
    const doc = dbml.parse(
      "// line\r\nTable bảng { /* block */ 2fa_code int [note: '''\r\n  multi\r\n  line'''] }\r\n" +
        "Table t {\n  a int [note: 'tab\\t\\u00e9 \\\nend', default: `multi\nline`]\n}",
    );
    expect(doc.elements).toHaveLength(2);
    const column = doc.elements[1]!.type === "table" ? doc.elements[1]!.items[0] : undefined;
    expect(column?.type === "column" && stripSpans(column.settings)).toEqual([
      { kind: "note", value: { kind: "string", value: "tab\té end" } },
      { kind: "default", value: { kind: "expression", value: "multi\nline" } },
    ]);
  });
});

describe("README error recovery", () => {
  const errors = (text: string) => dbml.diagnose(text).errors.map(({ msg, start }) => ({ msg, start }));
  const types = (text: string) => dbml.diagnose(text).ast.elements.map((element) => element.type);

  it("ends a body whose } is missing at a line that starts an element", () => {
    expect(errors("Table a {\n  id int\nTable b {\n  id int\n}\nRef: a.id > b.id\n")).toEqual([
      { msg: 'Expected "}" but found "Table"', start: { row: 3, col: 0 } },
    ]);
    expect(types("Table a {\n  id int\nTable b {\n  id int\n}\nRef: a.id > b.id\n")).toEqual(["table", "table", "ref"]);
    expect(types("Table a {\n  id int\nRef: a.id > b.id\n")).toEqual(["table", "ref"]);
    // `Note` and `records` lines are body items, not elements that end a body.
    expect(errors("Table a {\n  id int\n  Note { 'x' }\n  records (id) {\n    1\n  }\n}\n")).toEqual([]);
    // `ref:` is a key in a Metadata body.
    expect(errors("Table a {\n  id int\n}\nMetadata Table a {\n  ref: 'x'\n}\n")).toEqual([]);
  });

  it("ends a list left open at its first line break after a value", () => {
    const text = "Table a {\n  id int [pk\n  name text\n}\n";
    expect(errors(text)).toEqual([{ msg: 'Expected "," or "]" but found a new line', start: { row: 2, col: 12 } }]);
    const [table] = dbml.diagnose(text).ast.elements;
    expect(table?.type === "table" && table.items.length).toBe(2);
    expect(() => dbml.parse(text)).toThrow('Expected "," or "]" but found a new line');
  });

  it("states its limits", () => {
    // A header whose `{` is on a later line doesn't end the body.
    expect(errors("Table a {\n  id int\nTable b\n{\n  id int\n}\n")[0]!.msg).not.toBe('Expected "}" but found "Table"');
    expect(errors("Table a {\n  id int\nTable b [\n  note: 'x'\n] {\n  id int\n}\n")[0]!.msg).not.toBe(
      'Expected "}" but found "Table"',
    );
    // A lexer error before the brace leaves a list left open running to it.
    expect(errors("Table a {\n  id int [pk\n  name text $\n}\n")[0]!.msg).not.toContain("a new line");
    // A header with a settings list doesn't end the body.
    expect(errors("Table a {\n  id int\nTable b [note: 'x'] {\n  id int\n}\n")[0]!.msg).not.toBe(
      'Expected "}" but found "Table"',
    );
    // A lexer error later on a keyword-led line, outside brackets, is the one reported.
    expect(errors("Table t {\n  table x y $\n}\n")).toEqual([
      { msg: 'Unexpected character "$"', start: { row: 2, col: 12 } },
    ]);
  });
});

describe("README AST conventions", () => {
  it("spans: 1-based rows, 0-based columns, quotes included", () => {
    const [table] = dbml.parse('Table "users" {\n  id int\n}').elements;
    expect(table?.type === "table" && table.name.name).toEqual({
      value: "users",
      quoted: true,
      span: { start: { row: 1, col: 6 }, end: { row: 1, col: 13 } },
    });
  });

  it("names keep their case; quoted names are decoded and flagged", () => {
    const [table] = dbml.parse('Table Users {\n  "full name" varchar\n}').elements;
    expect(table?.type === "table" && stripSpans(table.name.name)).toEqual({ value: "Users" });
    const column = table?.type === "table" ? table.items[0] : undefined;
    expect(column?.type === "column" && stripSpans(column.name)).toEqual({ value: "full name", quoted: true });
  });

  it("ref endpoints: column last, then table, then schema", () => {
    const [, ref] = dbml.parse("Table t { a int }\nRef: s.t.a > t.(a, b)").elements;
    expect(ref?.type === "ref" && stripSpans([ref.left, ref.right])).toEqual([
      { table: { schema: { value: "s" }, name: { value: "t" } }, columns: [{ value: "a" }], composite: false },
      { table: { schema: null, name: { value: "t" } }, columns: [{ value: "a" }, { value: "b" }], composite: true },
    ]);
  });

  it("strings: multiline, doubleQuoted, dedented notes", () => {
    const [table] = dbml.parse("Table t {\n  a int [note: \"x\"]\n  Note: '''\n    one\n      two'''\n}").elements;
    const items = table?.type === "table" ? stripSpans(table.items) : [];
    expect(items[0]).toMatchObject({ settings: [{ kind: "note", value: { value: "x", doubleQuoted: true } }] });
    expect(items[1]).toEqual({
      type: "note",
      form: "inline",
      value: { kind: "string", value: "one\n  two", multiline: true },
    });
  });

  it("numbers: raw only when value alone loses the text", () => {
    const defaults = (text: string) => {
      const [table] = dbml.parse(`Table t {\n  a int [default: ${text}]\n}`).elements;
      const column = table?.type === "table" ? table.items[0] : undefined;
      return column?.type === "column" ? stripSpans(column.settings[0]) : undefined;
    };
    expect(defaults("42")).toEqual({ kind: "default", value: { kind: "number", value: 42 } });
    expect(defaults("-7")).toEqual({ kind: "default", value: { kind: "number", value: -7 } });
    expect(defaults("1.50")).toMatchObject({ value: { value: 1.5, raw: "1.50" } });
    expect(defaults("1e5")).toMatchObject({ value: { value: 1e5, raw: "1e5" } });
    expect(defaults("007")).toMatchObject({ value: { value: 7, raw: "007" } });
    expect(defaults("-0")).toMatchObject({ value: { raw: "-0" } });
    expect(defaults("9007199254740993")).toMatchObject({ value: { raw: "9007199254740993" } });
  });

  it("settings: source order, duplicates kept, known value-only keys are properties", () => {
    const [table] = dbml.parse("Table t [headercolor: #fff] {\n  a int [unique, unique, owner: 'x']\n}").elements;
    expect(table?.type === "table" && stripSpans(table.settings)).toEqual([
      { kind: "property", key: { value: "headercolor" }, value: { kind: "color", value: "#fff" } },
    ]);
    const column = table?.type === "table" ? table.items[0] : undefined;
    expect(column?.type === "column" && column.settings.map((setting) => setting.kind)).toEqual([
      "unique",
      "unique",
      "property",
    ]);
  });

  it("inline refs are column settings, not elements", () => {
    const doc = dbml.parse("Table t {\n  a int [ref: > u.id]\n}");
    expect(doc.elements.map((element) => element.type)).toEqual(["table"]);
    const column = doc.elements[0]?.type === "table" ? doc.elements[0].items[0] : undefined;
    expect(column?.type === "column" && column.settings[0]?.kind).toBe("ref");
  });

  it("comments are not in the AST, but the lexer emits them", () => {
    const stream = dbmlLexer.tokenize(createInputStream("Table t { id int } // c"));
    const types: string[] = [];
    for (let token = stream.next(); token; token = stream.next()) types.push(token.type);
    expect(types).toContain("comment");
  });

  it("nothing is resolved in the tree: unknown targets, empty tables and duplicates parse, and resolve() reports them", () => {
    const source = "Table t {\n}\nTable t {\n  id int [ref: > x.id]\n}\nTable u {\n  ~missing\n}";
    expect(accepts(source)).toBe(true);
    expect(resolve(dbml.parse(source)).errors.map((error) => error.msg)).toEqual([
      'Table "t" has no columns',
      'Table "t" is defined twice',
      'TablePartial "missing" does not exist',
    ]);
  });
});

describe("README warnings", () => {
  const warnings = (text: string) => resolve(dbml.parse(text)).warnings.map((warning) => warning.msg);
  const table = (columns: string, row: string, names = "a") =>
    `Table t {\n${columns}\n}\nrecords t(${names}) {\n  ${row}\n}\n`;

  it("the warnings example prints what its comments say", () => {
    const code = block("for (const warning of warnings)");
    const printed = resolve(dbml.parse(template(code))).warnings.map((warning) => warning.message);
    expect(printed).toEqual(commentAfter(code, "for (const warning of warnings)"));
  });

  it("core reports these as infos (3085), which its Parser drops", () => {
    const text = table("  a int", "'x'");
    expect(coreInfos({ "/main.dbml": text }).length).toBe(1);
    expect(() => Parser.parse(text, "dbmlv2")).not.toThrow();
    expect(warnings(text)).toHaveLength(1);
  });

  it("takes the date and time forms the README names, and an enum value only quoted", () => {
    for (const value of ["'2020-01-31'", "'1/31/2020'", "'31 Jan 2020'", "'10:20:30'", "'2020-01-31T10:20Z'"])
      expect(warnings(table("  a timestamp", value))).toEqual([]);
    expect(warnings(`Enum e {\n  x\n}\n${table("  a e", "e.x")}`)).toHaveLength(1);
    expect(warnings(`Enum e {\n  "true"\n}\n${table("  a e", "true")}`)).toEqual([]);
    // Compared as `true` here; core compares `True` as written and finds no member.
    expect(warnings(`Enum e {\n  "true"\n}\n${table("  a e", "True")}`)).toEqual([]);
  });

  it("draws none on a row with the wrong field count, nor in a block resolve rejects", () => {
    expect(warnings(table("  a int", "'x', 1"))).toEqual([]);
    expect(warnings(table("  a int", "'x', 1", "a, a"))).toEqual([]);
  });

  it("differs from core on a leading empty field's position and the rarer ISO forms", () => {
    const leading = table("  a int\n  b int [not null]", "1, 2\n  , 3", "b, a");
    expect(resolve(dbml.parse(leading)).warnings.map((warning) => warning.start)).toEqual([{ row: 7, col: 2 }]);
    expect(coreInfos({ "/main.dbml": leading })).toEqual(["/main.dbml|notNull|6|7"]);
    for (const value of ["'20200101T1000'", "'2020-W01-1'", "'2020-123'", "'+002020-01-01'"]) {
      const text = table("  a timestamp", value);
      expect([warnings(text).length, coreInfos({ "/main.dbml": text }).length]).toEqual([1, 0]);
    }
  });

  it("puts trailing empty fields' warnings at each field, where core puts one at the block's {", () => {
    const text =
      "Table a {\n  id int [pk]\n}\nTable b {\n  id int [pk]\n  a_id int [ref: > a.id]\n}\nrecords a(id) {\n  1\n}\nrecords b(id, a_id) {\n  1, 1\n  2,\n  3,\n}\n";
    expect(resolve(dbml.parse(text)).warnings.map((warning) => [warning.start.row, warning.start.col])).toEqual([
      [13, 4],
      [14, 4],
    ]);
    expect(coreInfos({ "/main.dbml": text })).toEqual(["/main.dbml|fkNull|11|21"]);
    const pk = "Table c {\n  x int\n  id int [pk]\n}\nrecords c(x, id) {\n  1, 1\n  2,\n  3,\n}\n";
    expect(resolve(dbml.parse(pk)).warnings.map((warning) => [warning.start.row, warning.start.col])).toEqual([
      [7, 4],
      [8, 4],
    ]);
    expect(coreInfos({ "/main.dbml": pk })).toEqual(["/main.dbml|pkNull|5|18"]);
  });

  it("still warns beside other errors, where core reports no infos", () => {
    const text = `${table("  a int", "'x'")}Table t {\n  b int\n}\n`;
    expect(resolve(dbml.parse(text)).errors.length).toBeGreaterThan(0);
    expect(warnings(text)).toHaveLength(1);
    expect(coreInfos({ "/main.dbml": text }).length).toBe(0);
  });

  it("warns on a repeated primary key, as core reports it", () => {
    const text = table("  a int [pk]", "1\n  1");
    expect(warnings(text)).toEqual([
      'Primary key "t.a" is 1 in more than one row',
      'Primary key "t.a" is 1 in more than one row',
    ]);
    expect(coreInfos({ "/main.dbml": text }).map((key) => key.split("|")[1])).toEqual(["duplicatePk", "duplicatePk"]);
  });
  it("warns on keys and refs as the README lists them", () => {
    const text = (records: string) =>
      `Table a {\n  id int [pk]\n  u int [unique]\n  n int\n}\nTable b {\n  a_id int [ref: > a.id]\n}\n${records}`;
    const kinds = (doc: string) =>
      coreInfos({ "/main.dbml": doc })
        .map((key) => key.split("|")[1])
        .sort();
    const missing = text("records a(n) {\n  1\n}\n");
    // The skipped key is still null to the ref, which core reports too.
    expect(warnings(missing)).toEqual([
      'Primary key "a.id" is left out of the records, with no default',
      'Ref: "a.id" can\'t be null (it refers to "b.a_id")',
    ]);
    expect(kinds(missing)).toEqual(["fkNull", "missing"]);
    const repeated = text("records a(id, u) {\n  1, 5\n  2, 5\n}\nrecords b(a_id) {\n  1\n  2\n  3\n}\n");
    // Core checks a `>` both ways: every `a.id` must also be in `b`.
    expect(warnings(repeated)).toEqual([
      'Unique "a.u" is 5 in more than one row',
      'Unique "a.u" is 5 in more than one row',
      'Ref: "b.a_id" is 3, which "a.id" doesn\'t have',
    ]);
    expect(kinds(repeated)).toEqual(["duplicateUnique", "duplicateUnique", "fkMissing"]);
  });

  it("leaves a ref into a table outside public with no records unchecked, as core does", () => {
    const text = "Table s.a {\n  id int [pk]\n}\nTable b {\n  a_id int [ref: > s.a.id]\n}\nrecords b(a_id) {\n  3\n}\n";
    expect(warnings(text)).toEqual([]);
    expect(coreInfos({ "/main.dbml": text }).length).toBe(0);
    expect(warnings(text.replace("Table s.a", "Table a").replace("s.a.id", "a.id"))).toHaveLength(1);
  });

  it("keys a date by its text, where core keys it by its ISO form", () => {
    const text = table("  a date [pk]", "'2020-01-01'\n  '1/1/2020'");
    expect(warnings(text)).toEqual([]);
    expect(coreInfos({ "/main.dbml": text }).length).toBe(2);
  });
});

describe("README resolving", () => {
  const code = () => block("for (const table of model.schemas[0]!.tables)");
  const run = () => resolve(dbml.parse(template(code())));

  it("lists each table's columns, partials merged", () => {
    const printed = run().model.schemas[0]!.tables.map(
      (table) => `${table.name} [ ${table.columns.map((column) => `'${column.name}'`).join(", ")} ]`,
    );
    expect(printed).toEqual(commentAfter(code(), "for (const table of").slice(0, 2));
  });

  it("lists the resolved refs, the alias replaced by its table", () => {
    const printed = run().model.refs.map((ref) =>
      ref.endpoints.map((end) => `${end.table}.${end.columns}`).join(" > "),
    );
    expect(printed).toEqual(commentAfter(code(), "for (const ref of").slice(0, 1));
  });

  it("reports the unknown table, with its position", () => {
    expect(run().errors.map((error) => error.message)).toEqual(commentAfter(code(), "for (const error of"));
  });

  it("the model is plain data, with a source for each entity and no path for a single document", () => {
    const { model } = run();
    expect(JSON.parse(JSON.stringify(model))).toEqual(model);
    expect(model.schemas[0]!.tables[0]!.source.path).toBeNull();
  });

  it("names a custom property in lowercase and keeps its value as the AST value", () => {
    const [table] = resolve(dbml.parse("Table t [Owner: 'me'] {\n  id int\n}")).model.schemas[0]!.tables;
    expect(stripSpans(table!.properties.map(({ name, value }) => ({ name, value })))).toEqual([
      { name: "owner", value: { kind: "string", value: "me" } },
    ]);
  });

  it("resolves the tree diagnose() recovered", () => {
    const { ast, errors } = dbml.diagnose("Table t {\n  id int [pk,]\n}\nRef: t.id > u.id");
    expect(errors).toHaveLength(1);
    expect(resolve(ast).errors.map((error) => error.msg)).toEqual(['Table "u" does not exist']);
  });

  it("resolves Deps: inline settings are Deps of their own, and a two-part endpoint is a schema-qualified table first", () => {
    const { model, errors } = resolve(
      dbml.parse(
        "Table raw.orders {\n  id int\n}\nTable raw {\n  orders int\n}\nTable facts [dep: <- raw.orders] {\n  id int\n}\nDep: raw.orders -> facts.id\nDep empty {\n}",
      ),
    );
    expect(errors).toEqual([]);
    expect(model.deps.map((dep) => [dep.inline, dep.edges[0]!.upstream])).toEqual([
      [true, { schema: "raw", table: "orders", columns: [] }],
      [false, { schema: "raw", table: "orders", columns: [] }],
    ]);
  });

  it("keeps what a DiagramView shows: null for no block or an empty one, all for *, names resolved once", () => {
    const { model } = resolve(
      dbml.parse(
        "Table t as T {\n  id int\n}\nDiagramView v {\n  Tables {\n    t\n    T\n  }\n  Notes {\n    *\n  }\n  Schemas {\n  }\n}",
      ),
    );
    const [view] = model.diagramViews;
    expect([view!.tables, view!.stickyNotes, view!.tableGroups, view!.schemas]).toEqual([
      { all: false, names: [{ schema: "public", name: "t" }] },
      { all: true, names: [] },
      null,
      null,
    ]);
  });

  it("applies Metadata in order over the target's own settings, merging keys in any case, except on a partial's column", () => {
    const { model } = resolve(
      dbml.parse(
        "TablePartial p {\n  x int\n}\nTable t [owner: 'a', headercolor: #111] {\n  id int\n  ~p\n}\nMetadata Table t {\n  Owner: 'b'\n  headercolor: #222\n}\nMetadata Table t {\n  Owner: 'c'\n}\nMetadata Column t.x {\n  k: 1\n}",
      ),
    );
    const [table] = model.schemas[0]!.tables;
    expect(table!.headerColor).toBe("#222");
    expect(table!.properties.map(({ name, origin }) => [name, origin])).toEqual([["Owner", "metadata"]]);
    expect(table!.properties[0]!.value).toMatchObject({ value: "c" });
    expect(table!.columns[1]!.properties).toEqual([]);
  });

  it("resolves a workspace as the entry file sees it: use, reuse, aliases, brought refs, errors at the import", () => {
    const files: Record<string, string> = {
      "/main.dbml":
        "use { table users as u } from './a'\nuse * from './b'\nTable posts {\n  author int [ref: > u.id]\n}",
      "/a.dbml": "Table users {\n  id int\n  boss int\n}\nRef: users.boss > users.id",
      "/b.dbml": "use { tablegroup g } from './c'\nreuse { enum e } from './c'",
      "/c.dbml": "Table t {\n  id int\n}\nTableGroup g {\n  t\n}\nenum e {\n  x\n}\nenum nope {\n}",
    };
    const loaded = dbml.diagnoseWorkspace("/main.dbml", { read: (path) => files[path] });
    const { model, errors } = resolve(loaded.workspace);
    expect(model.schemas[0]!.tables.map((table) => [table.name, table.source.path])).toEqual([
      ["u", "/a.dbml"],
      ["posts", "/main.dbml"],
    ]);
    expect(model.schemas[0]!.enums.map((element) => element.name)).toEqual(["e"]);
    expect(model.refs.map((ref) => ref.source.path)).toEqual(["/a.dbml", "/main.dbml"]);
    expect(errors.map(({ path, error }) => `${path} ${error.msg}`)).toEqual([
      '/main.dbml The import "./b" has errors',
      // One for each import of the file.
      '/b.dbml The import "./c" has errors',
      '/b.dbml The import "./c" has errors',
      '/c.dbml Enum "nope" has no values',
    ]);
  });

  it("checks records' field counts and enum values, and types each value against its column", () => {
    const { model, errors } = resolve(dbml.parse("Table t {\n  a int\n}\nrecords t(a) {\n  1, 2\n  e.x\n  '3'\n}"));
    expect(errors.map((error) => error.msg)).toEqual(["This row has 2 values for 1 column", 'Enum "e" does not exist']);
    expect(model.schemas[0]!.tables[0]!.records!.rows[2]!.values).toEqual([{ type: "integer", value: "3" }]);
  });
});

describe("README differences from @dbml/core", () => {
  it.each([
    "Table a.b.c {\n  id int\n}",
    "enum a.b.c {\n  x\n}",
    "Table t {\n  id int\n}\nrecords t(id) {\n  s.e.v.w\n}",
    "Table t {\n  id int [ref: > id]\n}",
    "Table b {\n  id int\n}\nDep: x.s.t.id -> b",
    "Table b {\n  id int\n}\nTable a [dep: <- s.b.id.x] {\n  id int\n}",
    "Table a {\n  id int\n  x int\n}\nDep: a.(id, x) -> a.(x, id)",
    "Dep d {\n  a -> b\n  k: 1 2\n}",
    "Dep d {\n  a -> b\n  note: 'x' 'y'\n}",
    "Dep d {\n  a -> b\n  Note n { 'x' }\n}",
    "Dep d {\n  a -> b\n  Note [color: #fff] { 'x' }\n}",
    "Dep d {\n  a -> b\n  note: 'x' [k: 1]\n}",
    "DiagramView v {\n  Tables { a, b }\n}",
    "DiagramView v {\n  Tables { 'a' }\n}",
    "DiagramView v {\n  Tables { * a }\n}",
    "DiagramView v {\n  Tables { x.s.b }\n}",
    "DiagramView v {\n  Tables { s.* }\n}",
    "DiagramView v {\n  Tables { `a` }\n}",
    "DiagramView v {\n  Tables x { a }\n}",
    "DiagramView v [] {}",
    "DiagramView v {\n  Tables [] { a }\n}",
    "Table a {\n  id int\n}\nMetadata Table a as A {\n  k: 1\n}",
    "use {\n  table a.b.c\n} from './x'",
    "Table a {\n  id int\n}\nMetadata Table a [k: 1] {\n  j: 2\n}",
    "Metadata Column x.s.b.id {\n  k: 1\n}",
    "Table a {\n  id int\n}\nMetadata Table a {\n  note: 'x' 'y'\n}",
    "Table a {\n  id int\n}\nMetadata Table a {\n  headercolor: #fff #000\n}",
    "Table t {\n  id int [default: --1]\n}",
    "Table t {\n  id int [default: - -1]\n}",
    "Table t {\n  id int(1)(2)\n}",
    "Table t {\n  id int[](1)\n}",
    "Table t {\n  id int[1,2]\n}",
    "---\ndiagram_type: arch\n---\nServer api",
    "Table a {\n  id int\n}\nRef r {\n}",
    "Table t {\n  id int\n  indexes {\n    id// c\n[desc]\n  }\n}",
    "Table t {\n  id int\n  indexes {\n    id\r\n[desc]\n  }\n}",
    "Table t {\n  id text// c\n[]\n}",
  ])("rejects %j", (text) => {
    expect(accepts(text)).toBe(false);
  });

  it.each([
    "Table t {\n  id/**/int\n}",
    "Table a\r\n[note: 'x'] {\n  id int\n}",
    "Table t {\n  id int\n  indexes {\n    (id)// c\n[unique]\n  }\n}",
    "Table a {\n  id int\n}\nMetadata Table a {\n  c: #zz\n}",
    "DiagramView v {\n  Tables/* c */{ a }\n}",
    "Table t {\n  id int\n  indexes {\n    id [unique, unique]\n  }\n}",
  ])("accepts %j", (text) => {
    expect(accepts(text)).toBe(true);
  });

  it("reads text/* c */[] as a type and an empty settings list", () => {
    const [table] = dbml.parse("Table t {\n  a text/* c */[]\n}").elements;
    const column = table?.type === "table" ? table.items[0] : undefined;
    expect(column?.type === "column" && [column.dataType.arraySizes, column.settings]).toEqual([[], []]);
  });

  it("index fields keep their source order, where @dbml/core puts composites first", () => {
    const source = "Table t {\n  a int\n  b int\n  c int\n  indexes {\n    a (b, c)\n  }\n}";
    const [table] = dbml.parse(source).elements;
    const indexes = table?.type === "table" ? table.items[3] : undefined;
    expect(indexes?.type === "indexes" && indexes.entries[0]!.fields.map((field) => field.kind)).toEqual([
      "column",
      "composite",
    ]);
    const model = Parser.parse(source, "dbmlv2").normalize() as unknown as {
      indexes: Record<string, { columnIds: number[] }>;
      indexColumns: Record<string, { value: string }>;
    };
    const [index] = Object.values(model.indexes);
    expect(index!.columnIds.map((id) => model.indexColumns[id]!.value)).toEqual(["b", "c", "a"]);
  });

  it("an empty note is the empty string, where @dbml/core has null", () => {
    const model = Parser.parse("Table t {\n  a int [note: '']\n}", "dbmlv2").normalize() as unknown as {
      fields: Record<string, { note?: string | null }>;
    };
    expect(Object.values(model.fields).map((field) => field.note)).toEqual([null]);

    const [table] = dbml.parse("Table t {\n  a int [note: '']\n}").elements;
    const column = table?.type === "table" ? table.items[0] : undefined;
    expect(column?.type === "column" && stripSpans(column.settings[0])).toEqual({
      kind: "note",
      value: { kind: "string", value: "" },
    });
  });
});

describe("README crashes in @dbml/core", () => {
  it("reads a setting named constructor or __proto__ like any unknown word", () => {
    expect(accepts("Table t [constructor: 1, __proto__: 'x'] {\n  id int\n}")).toBe(true);
    expect(accepts("Table t {\n  id int [constructor]\n}")).toBe(false);
    expect(accepts("Table t {\n  id int [__proto__]\n}")).toBe(false);
  });
});

describe("README multi-file workspaces", () => {
  /** Runs a README block as JavaScript: imports dropped (their names passed in), type annotations removed, console.log captured. */
  const run = (code: string, scope: Record<string, unknown>, last = ""): { printed: string[]; value: unknown } => {
    const printed: string[] = [];
    const body = code
      .split("\n")
      .filter((line) => !line.startsWith("import "))
      .join("\n")
      .replace(/: WorkspaceHost/g, "");
    const names = Object.keys(scope);
    const value = new Function("console", ...names, `${body}\nreturn ${last || "undefined"};`)(
      {
        log: (...args: unknown[]) =>
          printed.push(args.map((arg) => (typeof arg === "string" ? arg : String(arg))).join(" ")),
      },
      ...names.map((name) => scope[name]),
    );
    return { printed, value };
  };

  it("loads the entry and the file it imports, and reports the missing one", () => {
    const code = block("dbml.diagnoseWorkspace(");
    const { printed, value } = run(code, { dbml }, "{ workspace, errors }");
    const { workspace, errors } = value as ReturnType<typeof dbml.diagnoseWorkspace>;
    expect(workspace.files.map((file) => file.path)).toEqual(["/main.dbml", "/auth/users.dbml"]);
    expect(`[ ${workspace.files.map((file) => `'${file.path}'`).join(", ")} ]`).toBe(
      commentAfter(code, "console.log(workspace")[0],
    );
    expect(printed.slice(1)).toEqual(commentAfter(code, "for (const { path, error }"));
    expect(errors).toHaveLength(1);
  });

  it("the Node host reads files under its folder and refuses paths outside it", () => {
    const code = block("readFileSync(file");
    const base = mkdtempSync(nodePath.join(tmpdir(), "dbml-readme-"));
    try {
      const root = nodePath.join(base, "schema");
      mkdirSync(nodePath.join(root, "auth"), { recursive: true });
      writeFileSync(nodePath.join(root, "main.dbml"), "use * from './auth/users'\nTable posts {\n  id int\n}");
      writeFileSync(nodePath.join(root, "auth", "users.dbml"), "Table users {\n  id int\n}");
      writeFileSync(nodePath.join(base, "secret.dbml"), "Table secret {\n  id int\n}");
      const { value } = run(
        code.replace('resolve("schema")', "resolve(schemaRoot)"),
        {
          dbml,
          readFileSync,
          isAbsolute: nodePath.isAbsolute,
          join: nodePath.join,
          relative: nodePath.relative,
          resolve: nodePath.resolve,
          schemaRoot: root,
        },
        "{ workspace, host }",
      );
      const { workspace, host } = value as {
        workspace: ReturnType<typeof dbml.parseWorkspace>;
        host: { read(path: string): string | undefined };
      };
      expect(workspace.files.map((file) => file.path)).toEqual(["/main.dbml", "/auth/users.dbml"]);
      expect(host.read("/../secret.dbml")).toBeUndefined();
      expect(host.read("../secret.dbml")).toBeUndefined();
      expect(host.read("/missing.dbml")).toBeUndefined();
      // The default resolver never climbs above the root, so a use path can't reach the secret either.
      const climbing = dbml.diagnoseWorkspace("/main.dbml", {
        read: (path) => (path === "/main.dbml" ? "use * from '../../secret'" : host.read(path)),
      });
      expect(climbing.workspace.files[0]!.imports[0]!.path).toBe("/secret.dbml");
      expect(climbing.errors.map(({ error }) => error.msg)).toEqual([
        'Cannot find "../../secret" (resolved to "/secret.dbml")',
      ]);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});

describe("README workspace differences from @dbml/core", () => {
  const core = (entry: string, files: Record<string, string>) => {
    const parser = new Parser();
    for (const [path, text] of Object.entries(files)) parser.setDbmlSource(path, text);
    return parser.parseDbmlProject(entry);
  };
  const ours = (entry: string, files: Record<string, string>) =>
    dbml.diagnoseWorkspace(entry, { read: (path) => files[path] });

  it("an empty use path is an error here, and core skips it", () => {
    const files = { "/main.dbml": "use * from ''\nTable t {\n  id int\n}\n" };
    expect(() => core("/main.dbml", files)).not.toThrow();
    expect(ours("/main.dbml", files).errors.map(({ error }) => error.msg)).toEqual([
      'Cannot resolve "" from "/main.dbml"',
    ]);
  });

  it("a drive letter after the first segment is a folder name here, and core reads it as a drive", () => {
    const files = { "/main.dbml": "use * from '../C:'\n", "/C:.dbml": "" };
    expect(() => core("/main.dbml", files)).toThrow();
    expect(ours("/main.dbml", files).errors).toEqual([]);
  });

  it("a relative entry loads here, and core needs an absolute one", () => {
    expect(() => core("main.dbml", { "/main.dbml": "" })).toThrow(/absolute path/);
    expect(ours("main.dbml", { "main.dbml": "" }).errors).toEqual([]);
    // From a relative entry, `///.x` (no root) is read from the relative root.
    const workspace = dbml.parseWorkspace("main.dbml", {
      read: (path) => ({ "main.dbml": "use * from '///.x'\n", ".x.dbml": "" })[path],
    });
    expect(workspace.files.map((file) => file.path)).toEqual(["main.dbml", ".x.dbml"]);
  });

  it("a sync read that returns a promise is a TypeError naming the async forms", () => {
    const read = async () => "";
    expect(() => dbml.parseWorkspace("/main.dbml", { read } as never)).toThrow(TypeError);
    expect(() => dbml.parseWorkspace("/main.dbml", { read } as never)).toThrow("dbml.parseWorkspaceAsync");
  });

  it("a missing entry is an error here, and core returns an empty model", () => {
    expect(core("/main.dbml", {}).schemas.flatMap((schema) => schema.tables)).toEqual([]);
    expect(ours("/main.dbml", {}).errors.map(({ error }) => error.msg)).toEqual([
      'Cannot find the entry file "/main.dbml"',
    ]);
  });
});

describe("README not yet supported", () => {
  it.each(["---\ndiagram_type: arch\n---\nServer api"])("rejects %j", (text) => {
    expect(accepts(text)).toBe(false);
  });
});

describe("README: Printing DBML", () => {
  it("prints the example as its comment says, and it reads back the same", () => {
    const code = block("stringify(doc, { indent:");
    const doc = dbml.parse(template(code));
    const text = stringify(doc, { indent: "\t" });
    expect(text).toBe(`${commentAfter(code, "const text").join("\n")}\n`);
    expect(stripSpans(dbml.parse(text))).toEqual(stripSpans(doc));
  });

  it("holds the claims: quotes kept, a bare name quoted when needed, numbers as written, NotPrintableError", () => {
    expect(stringify(dbml.parse('Table "users" {\n id int [default: 1.50]\n}'))).toBe(
      'Table "users" {\n  id int [default: 1.50]\n}\n',
    );
    expect(stringify({ type: "partialInjection", name: { value: "has space" } })).toBe('~"has space"');
    expect(() => stringify(dbml.parse("Table t {\n id int\n}"), { indent: "x" })).toThrow(TypeError);
    const column: StringifyInput = {
      type: "column",
      name: { value: "a" },
      dataType: { name: { schema: null, name: { value: "int" } }, args: null, arraySizes: [] },
      settings: [{ kind: "default", value: { kind: "color", value: "#fff" } }],
    };
    expect(() => stringify(column)).toThrow(NotPrintableError);
    expect(stringify(dbml.parse("Table t {\n 2fa int\n bảng int\n note int\n}"))).toBe(
      "Table t {\n  2fa int\n  bảng int\n  note int\n}\n",
    );
  });
});
