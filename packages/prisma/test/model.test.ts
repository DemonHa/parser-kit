// `model`, `view` and `type` blocks: fields, their types and the line rules of a model body. The
// attributes themselves are in attribute.test.ts, comments in comment.test.ts. Every behaviour here was
// checked on both engines (Prisma 6.19.3 and 7.10.1).

import { describe, expect, it } from "vitest";
import type { Field, FieldType } from "../src/index";
import { at, diagnosed, name, only, parse, parseError, span } from "./helpers";

/** The fields of `model A { … }` with `lines` as its body, spans stripped. */
const fields = (...lines: string[]): Field[] =>
  only(`model A {\n${lines.map((line) => `  ${line}\n`).join("")}}\n`, "model").members.filter(
    (member): member is Field => member.type === "field",
  );

/** The type of the one field `line`. */
const typeOf = (line: string): FieldType => {
  const [field] = fields(line);
  return field!.fieldType;
};

/** The error `parse` throws for a model body holding `line` (on line 2). */
const lineError = (line: string) => parseError(`model A {\n  ${line}\n}\n`);

describe("model, view and type blocks", () => {
  it("reads a model", () => {
    expect(only("model User {\n  id Int @id\n  email String?\n}\n", "model")).toEqual({
      type: "model",
      name: name("User"),
      documentation: [],
      comment: null,
      members: [
        {
          type: "field",
          name: name("id"),
          fieldType: { kind: "named", name: "Int" },
          attributes: [{ type: "fieldAttribute", namespace: null, name: "id", args: null }],
          documentation: [],
          comment: null,
        },
        {
          type: "field",
          name: name("email"),
          fieldType: { kind: "named", name: "String", optional: true },
          attributes: [],
          documentation: [],
          comment: null,
        },
      ],
    });
  });

  it("reads a view and a composite type with the same body", () => {
    expect(only("view V {\n  id Int @unique\n}\n", "view")).toMatchObject({
      type: "view",
      name: name("V"),
      members: [{ type: "field", name: name("id") }],
    });
    expect(only("type Address {\n  street String\n}\n", "type")).toMatchObject({
      type: "type",
      name: name("Address"),
      members: [{ type: "field", name: name("street") }],
    });
  });

  it("reads an empty model", () => {
    expect(only("model A {\n}\n", "model").members).toEqual([]);
  });

  it("reads models after config blocks and each other", () => {
    const text =
      'datasource db {\n  provider = "x"\n}\nmodel A {\n  id Int @id\n}\nenum E {\n  A\n}\ntype T {\n  a Int\n}\n';
    expect(parse(text).members.map((member) => member.type)).toEqual(["datasource", "model", "enum", "type"]);
  });

  it("takes a digit-led name, and a name of digits alone", () => {
    expect(only("model 1A {\n  2 Int\n}\n", "model")).toMatchObject({
      name: name("1A"),
      members: [{ name: name("2") }],
    });
  });

  it("reads Unicode names, tabs, and CRLF line ends", () => {
    expect(only("model Café {\r\n\tnaïve\tString?\r\n}\r\n", "model")).toMatchObject({
      name: name("Café"),
      members: [{ name: name("naïve"), fieldType: { kind: "named", name: "String", optional: true } }],
    });
  });
});

describe("field types", () => {
  it("reads a type, optional or a list", () => {
    expect(typeOf("a Int")).toEqual({ kind: "named", name: "Int" });
    expect(typeOf("a Int?")).toEqual({ kind: "named", name: "Int", optional: true });
    expect(typeOf("a Int[]")).toEqual({ kind: "named", name: "Int", list: true });
  });

  it("allows a space before `[]` and `?`, as the engine does", () => {
    expect(typeOf("a Int []")).toEqual({ kind: "named", name: "Int", list: true });
    expect(typeOf("a Int ?")).toEqual({ kind: "named", name: "Int", optional: true });
  });

  it("parses `Type[]?`, which `resolve` rejects as the engine's validator does", () => {
    expect(typeOf("a Int[]?")).toEqual({ kind: "named", name: "Int", list: true, optional: true });
    expect(typeOf("a Int[] ?")).toEqual({ kind: "named", name: "Int", list: true, optional: true });
  });

  it('reads `Unsupported("…")`, with spaces inside its parentheses, optional or a list', () => {
    expect(typeOf('a Unsupported("circle")')).toEqual({ kind: "unsupported", value: "circle" });
    expect(typeOf('a Unsupported( "a\\"b" )?')).toEqual({ kind: "unsupported", value: 'a"b', optional: true });
    expect(typeOf('a Unsupported("x")[]')).toEqual({ kind: "unsupported", value: "x", list: true });
  });

  it("reads a digit-led type name as a name (`resolve` reports the unknown type)", () => {
    expect(typeOf("a 123")).toEqual({ kind: "named", name: "123" });
    expect(typeOf("a 1abc")).toEqual({ kind: "named", name: "1abc" });
  });

  it("rejects the legacy forms the engine's parser rejects: `:`, `!` and `[Type]`", () => {
    expect(lineError("a: Int")).toEqual({ msg: 'Expected a type but found ":"', start: at(2, 3) });
    expect(lineError("a Int!").start).toEqual(at(2, 7));
    expect(lineError("a [Int]")).toEqual({ msg: 'Expected a type but found "["', start: at(2, 4) });
  });

  it("needs a type", () => {
    expect(lineError("a")).toEqual({ msg: "Expected a type but found a new line", start: at(2, 3) });
    expect(lineError("a @unique")).toEqual({ msg: 'Expected a type but found "@"', start: at(2, 4) });
  });

  it("rejects a space inside `[]`, `?` before `[]`, `??`, and a path as a type", () => {
    expect(lineError("a Int[ ]")).toEqual({ msg: 'Expected "]" right after "[" but found a space', start: at(2, 8) });
    expect(lineError("a Int?[]")).toEqual({
      msg: 'Expected an attribute or a new line but found "["',
      start: at(2, 8),
    });
    expect(lineError("a Int??")).toEqual({ msg: 'Expected an attribute or a new line but found "?"', start: at(2, 8) });
    expect(lineError("a db.String")).toEqual({
      msg: 'Expected an attribute or a new line but found "."',
      start: at(2, 6),
    });
  });

  it("reads `Unsupported` only touching its `(`, and only with a string", () => {
    expect(lineError('a Unsupported ("x")')).toEqual({
      msg: 'Expected an attribute or a new line but found "("',
      start: at(2, 16),
    });
    expect(lineError("a Unsupported(1)")).toEqual({ msg: 'Expected a string but found "1"', start: at(2, 16) });
    expect(lineError('a Unsupported("x"')).toEqual({ msg: 'Expected ")" but found a new line', start: at(2, 19) });
  });
});

describe("the line rules of a model body", () => {
  it("reads one field per line", () => {
    expect(lineError("a Int b Int")).toEqual({
      msg: 'Expected an attribute or a new line but found "b"',
      start: at(2, 8),
    });
  });

  it("rejects a block attribute after a field on its line", () => {
    expect(lineError('a Int @id @@map("x")')).toEqual({
      msg: 'Expected an attribute or a new line but found "@@"',
      start: at(2, 12),
    });
  });

  it("rejects a field attribute alone on its line, and anything else that isn't a member", () => {
    expect(lineError('@map("x")')).toEqual({
      msg: 'Expected a field, a block attribute or "}" but found "@"',
      start: at(2, 2),
    });
    expect(lineError('"a" Int')).toEqual({
      msg: 'Expected a field, a block attribute or "}" but found a string',
      start: at(2, 2),
    });
  });

  it("applies P1's body rules: text after `{` (D-1), `}` first on its line", () => {
    expect(parseError("model A { id Int @id\n}\n")).toEqual({
      msg: 'Expected a new line after "{" but found "id"',
      start: at(1, 10),
    });
    // A `}` after a field is that line's error, so the block runs on unclosed, as in P1's config bodies.
    expect(diagnosed("model A {\n  id Int @id }\n")).toEqual([
      { msg: 'Expected "}" to close this block but found the end of input', start: at(1, 8) },
      { msg: 'Expected an attribute or a new line but found "}"', start: at(2, 13) },
    ]);
    expect(parse("model A {\n  id Int @id\n} model B {\n  id Int @id\n}\n").members).toHaveLength(2);
  });

  it("rejects a type alias, which the engine rejects on its line", () => {
    expect(parseError("type A = String\n")).toEqual({ msg: 'Expected "{" but found "="', start: at(1, 7) });
  });

  it("recovers at the next line inside a model", () => {
    const text = "model A {\n  id Int @id\n  b: Int\n  c Int\n}\n";
    expect(diagnosed(text)).toEqual([{ msg: 'Expected a type but found ":"', start: at(3, 3) }]);
  });
});

describe("keywords stay usable as names", () => {
  it.each(["datasource", "generator", "model", "enum", "type", "view", "Unsupported", "true", "false"])(
    "keeps %s usable as a field name, a type name and a model name",
    (word) => {
      expect(fields(`${word} ${word}?`)).toMatchObject([
        { name: name(word), fieldType: { kind: "named", name: word, optional: true } },
      ]);
      expect(only(`model ${word} {\n}\n`, "model").name).toEqual(name(word));
      expect(only(`type ${word} {\n}\n`, "type").name).toEqual(name(word));
      expect(only(`view ${word} {\n}\n`, "view").name).toEqual(name(word));
    },
  );
});

describe("spans", () => {
  it("puts the spans of one multi-line model where they belong", () => {
    const doc = parse(
      'model Post {\n  id    Int     @id @default(autoincrement())\n  tags  String[]\n  shape Unsupported("circle")?\n  @@map("posts")\n}\n',
    );
    const model = doc.members[0]!;
    if (model.type !== "model") throw new Error(model.type);
    expect(model.span).toEqual(span(1, 0, 6, 1));
    expect(model.name.span).toEqual(span(1, 6, 1, 10));
    const [id, tags, shape, map] = model.members;
    if (id?.type !== "field" || tags?.type !== "field" || shape?.type !== "field") throw new Error("not fields");
    expect(id.span).toEqual(span(2, 2, 2, 45));
    expect(id.name.span).toEqual(span(2, 2, 2, 4));
    expect(id.fieldType.span).toEqual(span(2, 8, 2, 11));
    expect(id.attributes.map((attribute) => attribute.span)).toEqual([span(2, 16, 2, 19), span(2, 20, 2, 45)]);
    expect(tags.fieldType.span).toEqual(span(3, 8, 3, 16));
    expect(shape.fieldType.span).toEqual(span(4, 8, 4, 30));
    expect(map!.span).toEqual(span(5, 2, 5, 16));
  });
});
