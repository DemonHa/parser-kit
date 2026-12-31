// Field and block attributes, read generically: any `@name(…)` or `@@name(…)` with any arguments. Each
// form here was checked on both engines (Prisma 6.19.3 and 7.10.1).

import { describe, expect, it } from "vitest";
import type { BlockAttribute, FieldAttribute } from "../src/index";
import { at, only, parse, parseError, span } from "./helpers";

/** The attributes of the field `line`, spans stripped. */
const attributesOf = (line: string): FieldAttribute[] => {
  const [field] = only(`model A {\n  ${line}\n}\n`, "model").members;
  if (field?.type !== "field") throw new Error("not a field");
  return field.attributes;
};

/** The block attribute `line`, spans stripped. */
const blockAttribute = (line: string): BlockAttribute => {
  const [attribute] = only(`model A {\n  ${line}\n}\n`, "model").members;
  if (attribute?.type !== "blockAttribute") throw new Error("not a block attribute");
  return attribute;
};

const attr = (name: string, args: object[] | null = null, namespace: string | null = null) => ({
  type: "fieldAttribute",
  namespace,
  name,
  args,
});
const str = (value: string) => ({ kind: "string", value });
const constant = (value: string) => ({ kind: "constant", value });
const positional = (value: object) => ({ name: null, value });
const named = (name: string, value: object | null) => ({ name: { value: name }, value });

describe("field attributes", () => {
  it("reads attributes with and without arguments", () => {
    expect(attributesOf("id Int @id @default(autoincrement())")).toEqual([
      attr("id"),
      attr("default", [positional({ kind: "function", name: "autoincrement", args: [] })]),
    ]);
    expect(attributesOf("id Int @id()")).toEqual([attr("id", [])]);
  });

  it("splits a path at its first dot into a namespace and a name", () => {
    expect(attributesOf("a String @db.VarChar(200)")).toEqual([
      attr("VarChar", [positional({ kind: "number", value: 200 })], "db"),
    ]);
    expect(attributesOf("a String @a.b.c")).toEqual([attr("b.c", null, "a")]);
    expect(attributesOf("a String @a.")).toEqual([attr("", null, "a")]);
  });

  it("allows space after `@` and before `(`, and none between attributes", () => {
    expect(attributesOf("id Int @ id @ default (1)")).toEqual([
      attr("id"),
      attr("default", [positional({ kind: "number", value: 1 })]),
    ]);
    expect(attributesOf("id Int @id@unique")).toEqual([attr("id"), attr("unique")]);
    expect(attributesOf("a String @db.VarChar (20)")).toEqual([
      attr("VarChar", [positional({ kind: "number", value: 20 })], "db"),
    ]);
  });

  it("reads every argument form: named, positional, `name:`, nested calls and negative numbers", () => {
    expect(attributesOf('a String @relation("r", fields: [b], references: [id], onDelete: Cascade)')).toEqual([
      attr("relation", [
        positional(str("r")),
        named("fields", { kind: "array", items: [constant("b")] }),
        named("references", { kind: "array", items: [constant("id")] }),
        named("onDelete", constant("Cascade")),
      ]),
    ]);
    expect(attributesOf('a String @default(dbgenerated("gen_random_uuid()"))')).toEqual([
      attr("default", [
        positional({ kind: "function", name: "dbgenerated", args: [positional(str("gen_random_uuid()"))] }),
      ]),
    ]);
    expect(attributesOf("a Int @default(-1)")).toEqual([attr("default", [positional({ kind: "number", value: -1 })])]);
    expect(attributesOf("a Int @x(map:)")).toEqual([attr("x", [named("map", null)])]);
  });

  it("rejects a space inside a path, a lone `@`, and arguments across lines", () => {
    expect(parseError("model A {\n  a String @db. VarChar(20)\n}\n")).toEqual({
      msg: 'Expected an attribute or a new line but found "VarChar"',
      start: at(2, 16),
    });
    expect(parseError("model A {\n  a String @\n}\n")).toEqual({
      msg: "Expected an attribute name but found a new line",
      start: at(2, 12),
    });
    expect(parseError("model A {\n  a Int @default(\n  1)\n}\n")).toEqual({
      msg: 'Expected an argument or ")" but found a new line',
      start: at(2, 17),
    });
  });

  it("rejects a comment before an attribute", () => {
    expect(parseError("model A {\n  a Int /* c */ @id\n}\n")).toEqual({
      msg: 'Expected a new line but found "@"',
      start: at(2, 16),
    });
  });
});

describe("block attributes", () => {
  it("reads index arguments: field lists with calls, `raw(…)`, and named options", () => {
    expect(blockAttribute('@@index([title(sort: Desc, length: 10), id], map: "t_idx", type: BTree)')).toEqual({
      type: "blockAttribute",
      namespace: null,
      name: "index",
      args: [
        positional({
          kind: "array",
          items: [
            {
              kind: "function",
              name: "title",
              args: [named("sort", constant("Desc")), named("length", { kind: "number", value: 10 })],
            },
            constant("id"),
          ],
        }),
        named("map", str("t_idx")),
        named("type", constant("BTree")),
      ],
      comment: null,
    });
    expect(blockAttribute('@@index([data(ops: raw("jsonb_path_ops"))], type: Gin)').args).toHaveLength(2);
  });

  it("reads a block attribute with no arguments, spaced, and with a trailing comment", () => {
    expect(blockAttribute("@@ignore")).toMatchObject({ name: "ignore", args: null });
    expect(blockAttribute('@@ map("x") // c')).toMatchObject({
      name: "map",
      comment: { type: "comment", text: " c" },
    });
  });

  it("needs a name, and one attribute per line", () => {
    expect(parseError("model A {\n  @@\n}\n")).toEqual({
      msg: "Expected an attribute name but found a new line",
      start: at(2, 4),
    });
    expect(parseError('model A {\n  @@map("a") @@ignore\n}\n')).toEqual({
      msg: 'Expected a new line but found "@@"',
      start: at(2, 13),
    });
  });

  it("puts the spans where they belong", () => {
    const [model] = parse('model A {\n  @@id([a, b], map: "pk") // c\n}\n').members;
    if (model?.type !== "model") throw new Error("not a model");
    const [attribute] = model.members;
    if (attribute?.type !== "blockAttribute") throw new Error("not an attribute");
    expect(attribute.span).toEqual(span(2, 2, 2, 25));
    expect(attribute.args![0]!.span).toEqual(span(2, 7, 2, 13));
    expect(attribute.args![1]!.span).toEqual(span(2, 15, 2, 24));
    expect(attribute.comment!.span).toEqual(span(2, 26, 2, 30));
  });
});
