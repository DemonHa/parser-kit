// `enum` blocks: values, their attributes, block attributes and the line rules of an enum body.
// Checked on both engines (Prisma 6.19.3 and 7.10.1).

import { describe, expect, it } from "vitest";
import { at, diagnosed, name, only, parse, parseError, span } from "./helpers";

describe("enum blocks", () => {
  it("reads values, value attributes and block attributes", () => {
    expect(only('enum Role {\n  USER\n  ADMIN @map("admin")\n  @@map("roles")\n}\n', "enum")).toEqual({
      type: "enum",
      name: name("Role"),
      documentation: [],
      comment: null,
      members: [
        { type: "enumValue", name: name("USER"), attributes: [], documentation: [], comment: null },
        {
          type: "enumValue",
          name: name("ADMIN"),
          attributes: [
            {
              type: "fieldAttribute",
              namespace: null,
              name: "map",
              args: [{ name: null, value: { kind: "string", value: "admin" } }],
            },
          ],
          documentation: [],
          comment: null,
        },
        {
          type: "blockAttribute",
          namespace: null,
          name: "map",
          args: [{ name: null, value: { kind: "string", value: "roles" } }],
          comment: null,
        },
      ],
    });
  });

  it("reads an empty enum (`resolve` reports it, as the engine's validator does)", () => {
    expect(only("enum E {\n}\n", "enum").members).toEqual([]);
  });

  it("reads comments: after `{`, between values and ending a value's line", () => {
    expect(only("enum E { // c\n  // between\n  A // a\n  B /// b\n}\n", "enum")).toMatchObject({
      comment: { text: " c" },
      members: [
        { type: "comment", text: " between" },
        { name: name("A"), comment: { type: "comment", text: " a" } },
        { name: name("B"), comment: { type: "comment", text: " b", doc: true } },
      ],
    });
  });

  it("reads one value per line, with attributes only", () => {
    expect(parseError("enum E {\n  A B\n}\n")).toEqual({
      msg: 'Expected an attribute or a new line but found "B"',
      start: at(2, 4),
    });
    expect(parseError("enum E {\n  A Int\n}\n").msg).toBe('Expected an attribute or a new line but found "Int"');
    expect(parseError('enum E {\n  A @@map("x")\n}\n')).toEqual({
      msg: 'Expected an attribute or a new line but found "@@"',
      start: at(2, 4),
    });
    expect(parseError('enum E {\n  "A"\n}\n')).toEqual({
      msg: 'Expected a value, a block attribute or "}" but found a string',
      start: at(2, 2),
    });
  });

  it("applies the body rules: text after `{` (D-1), and recovery at the next line", () => {
    expect(parseError("enum E { A\n}\n")).toEqual({
      msg: 'Expected a new line after "{" but found "A"',
      start: at(1, 9),
    });
    expect(diagnosed("enum E {\n  A B\n  C\n}\n")).toEqual([
      { msg: 'Expected an attribute or a new line but found "B"', start: at(2, 4) },
    ]);
  });

  it.each(["datasource", "generator", "model", "enum", "type", "view", "Unsupported", "true", "false"])(
    "keeps %s usable as a value",
    (word) => {
      expect(only(`enum E {\n  ${word}\n}\n`, "enum").members).toMatchObject([{ type: "enumValue", name: name(word) }]);
    },
  );

  it.each(["model", "type", "view", "Unsupported"])("keeps %s usable as an enum name", (word) => {
    expect(only(`enum ${word} {\n  A\n}\n`, "enum").name).toEqual(name(word));
  });

  it("puts the spans of one multi-line enum where they belong", () => {
    const doc = parse('/// Roles.\nenum Role {\n  USER\n  ADMIN @map("admin") // a\n  @@schema("auth")\n}\n');
    const block = doc.members[0]!;
    if (block.type !== "enum") throw new Error(block.type);
    expect(block.span).toEqual(span(2, 0, 6, 1));
    expect(block.documentation[0]!.span).toEqual(span(1, 0, 1, 10));
    const [user, admin, schema] = block.members;
    expect(user!.span).toEqual(span(3, 2, 3, 6));
    if (admin?.type !== "enumValue") throw new Error("not a value");
    expect(admin.span).toEqual(span(4, 2, 4, 21));
    expect(admin.attributes[0]!.span).toEqual(span(4, 8, 4, 21));
    expect(admin.comment!.span).toEqual(span(4, 22, 4, 26));
    expect(schema!.span).toEqual(span(5, 2, 5, 18));
  });
});
