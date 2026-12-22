import { stripSpans } from "@parser-kit/core";
import { describe, expect, it } from "vitest";
import type { Use } from "../src/index";
import { dbml } from "../src/index";
import { id, only, parse, parseError, qn, span } from "./helpers";

// `use` and `reuse`, as `@dbml/core` 13.1.1 reads them. Parsing only reads the
// statement; finding the file and what it defines is the loader's and
// resolver's job.

const use = (text: string): Use => only(text, "use");
const path = (value: string) => ({ kind: "string", value });
const spec = (importKind: string, name: string, schema: string | null = null, alias: string | null = null) => ({
  type: "specifier",
  importKind,
  name: qn(name, schema),
  alias: alias === null ? null : id(alias),
});

describe("use and reuse", () => {
  it("parses use * and reuse *", () => {
    expect(use("use * from './base'")).toEqual({ type: "use", reexport: false, imports: null, path: path("./base") });
    expect(use("reuse * from './base.dbml'")).toEqual({
      type: "use",
      reexport: true,
      imports: null,
      path: path("./base.dbml"),
    });
  });

  it("parses a list of every kind, with schemas and aliases", () => {
    const text =
      "use {\n  table users\n  table auth.roles as r\n  enum status\n  tablepartial base\n  note n\n  schema billing\n  tablegroup g\n} from './base'";
    expect(use(text).imports).toEqual([
      spec("table", "users"),
      spec("table", "roles", "auth", "r"),
      spec("enum", "status"),
      spec("tablePartial", "base"),
      spec("note", "n"),
      spec("schema", "billing"),
      spec("tableGroup", "g"),
    ]);
  });

  it("takes an empty list, a one-line list, and a } after the last specifier", () => {
    expect(use("use {} from './a'").imports).toEqual([]);
    expect(use("use {\n} from './a'").imports).toEqual([]);
    expect(use("use { table users } from './a'").imports).toEqual([spec("table", "users")]);
    expect(use("use {\n  table users\n  enum e } from './a'").imports).toEqual([
      spec("table", "users"),
      spec("enum", "e"),
    ]);
  });

  it("matches keywords and kinds in any case, and takes quoted names and a ''' path", () => {
    expect(use("USE {\n  TABLE \"my users\" AS \"U\"\n  TablePartial p\n} FROM '''./a'''")).toEqual({
      type: "use",
      reexport: false,
      imports: [
        {
          type: "specifier",
          importKind: "table",
          name: { schema: null, name: id("my users", true) },
          alias: id("U", true),
        },
        spec("tablePartial", "p"),
      ],
      path: { kind: "string", value: "./a", multiline: true },
    });
  });

  it("lets line breaks separate every part", () => {
    expect(use("use\n*\nfrom\n'./a'")).toEqual(use("use * from './a'"));
    expect(use("use\n{\n  table\n  users\n  as\n  u\n}\nfrom\n'./a'")).toEqual(
      use("use { table users as u } from './a'"),
    );
    expect(use("use {\n  table auth\n  .roles\n\n  as r\n} from './a'").imports).toEqual([
      spec("table", "roles", "auth", "r"),
    ]);
  });

  it("may come anywhere, more than once, and share a line with what follows", () => {
    const doc = parse("Table a {\n  id int\n}\nuse * from './x'\nuse { table b } from './y' Table c {\n  id int\n}");
    expect(doc.elements.map((element) => element.type)).toEqual(["table", "use", "use", "table"]);
  });

  it("spans every part", () => {
    const element = parse("use {\n  table s.users as u\n} from './base'").elements[0] as Use;
    expect(element.span).toEqual(span(1, 0, 3, 15));
    expect(element.imports![0]!.span).toEqual(span(2, 2, 2, 20));
    expect(element.imports![0]!.name.span).toEqual(span(2, 8, 2, 15));
    expect(element.path.span).toEqual(span(3, 7, 3, 15));
  });
});

describe("use errors", () => {
  const kinds = '"table", "enum", "tablepartial", "note", "schema" or "tablegroup"';

  it("needs * or a list, then from and a single-quoted path", () => {
    expect(parseError("use './a'")).toEqual({
      msg: 'Expected "*" or "{" but found a string',
      start: { row: 1, col: 4 },
    });
    expect(parseError("use * './a'").msg).toBe('Expected "from" but found a string');
    expect(parseError("use * from").msg).toBe("Expected a path ('…') but found end of input");
    expect(parseError("use * from lib").msg).toBe(`Expected a path ('…') but found "lib"`);
    expect(parseError('use * from "./a"').msg).toBe("Expected a path ('…') but found a quoted identifier");
    expect(parseError("use * from `a`").msg).toBe("Expected a path ('…') but found an expression");
    expect(parseError("use * as x from './a'").msg).toBe('Expected "from" but found "as"');
    expect(parseError("use * { table a } from './a'").msg).toBe('Expected "from" but found "{"');
  });

  it("takes one specifier per line, each with a known kind", () => {
    expect(parseError("use {\n  foo users\n} from './a'")).toEqual({
      msg: `Expected ${kinds} but found "foo"`,
      start: { row: 2, col: 2 },
    });
    expect(parseError("use {\n  Database db\n} from './a'").msg).toBe(`Expected ${kinds} but found "Database"`);
    expect(parseError("use {\n  users\n} from './a'").msg).toBe(`Expected ${kinds} but found "users"`);
    expect(parseError("use {\n  \"table\" users\n} from './a'").msg).toBe(
      `Expected ${kinds} but found a quoted identifier`,
    );
    expect(parseError("use { table a enum b } from './a'").msg).toBe('Expected a new line or "}" but found "enum"');
    expect(parseError("use {\n  table a,\n  enum b\n} from './a'").msg).toBe(
      'Expected a new line or "}" but found ","',
    );
    expect(parseError("use {\n  table a as b as c\n} from './a'").msg).toBe(
      'Expected a new line or "}" but found "as"',
    );
    expect(parseError("use {\n  table a.b.c\n} from './a'").msg).toBe('Expected a new line or "}" but found "."');
  });

  it("takes nothing after the path but the next element", () => {
    expect(parseError("use * from './a' [x: 1]").msg).toBe(
      'Expected "Project", "Table", "Ref", "Enum", "TableGroup", "Note", "TablePartial", "records", "Dep", "DiagramView", "Metadata", "use" or "reuse" but found "["',
    );
  });
});

describe("Keywords stay names", () => {
  for (const word of ["use", "reuse", "from", "schema", "tablepartial"]) {
    it(`keeps ${word} usable as a name`, () => {
      const doc = dbml.parse(
        `Table ${word} as ${word} {\n  ${word} int [note: '${word}']\n}\nenum e {\n  ${word}\n}\nuse {\n  table ${word} as ${word}\n} from './${word}'`,
      );
      expect(doc.elements.map((element) => element.type)).toEqual(["table", "enum", "use"]);
    });
  }
});

describe("use recovery", () => {
  it("drops a bad specifier line and keeps the rest", () => {
    const { ast, errors } = dbml.diagnose("use {\n  table a\n  foo b\n  enum c\n} from './x'\nTable t {\n  id int\n}");
    expect(errors.map(({ msg, start }) => ({ msg, start }))).toEqual([
      {
        msg: 'Expected "table", "enum", "tablepartial", "note", "schema" or "tablegroup" but found "foo"',
        start: { row: 3, col: 2 },
      },
    ]);
    expect(stripSpans(ast).elements.map((element) => element.type)).toEqual(["use", "table"]);
    expect((ast.elements[0] as Use).imports).toHaveLength(2);
  });

  it("drops a use with a bad path and resumes at the next element", () => {
    const { ast, errors } = dbml.diagnose("use * from lib\nuse * from './ok'\nTable t {\n  id int\n}");
    expect(errors.map((error) => error.msg)).toEqual([`Expected a path ('…') but found "lib"`]);
    expect(ast.elements.map((element) => element.type)).toEqual(["use", "table"]);
  });

  it("resumes only at a use whose * or { is on its own line, like every element's header", () => {
    // A body line `use` above a line `*` is no element start: no cascade.
    expect(dbml.diagnose("Table t\n  use\n  *\n}\nTable u {\n  id int\n}").errors.map((error) => error.msg)).toEqual([
      'Expected "as" or "{" but found "use"',
    ]);
    const { ast } = dbml.diagnose(
      "Tabel t {\n  id int\n}\nuse\n{\n  table a\n} from './a'\nuse { table b } from './b'",
    );
    expect(ast.elements.map((element) => element.type === "use" && element.path.value)).toEqual(["./b"]);
  });

  it("resumes at a use after a table missing its {", () => {
    const { ast } = dbml.diagnose("Table t\n  use int\n}\nuse * from './a'\nreuse {\n  table b\n} from './b'");
    expect(ast.elements.map((element) => element.type)).toEqual(["use", "use"]);
  });
});
