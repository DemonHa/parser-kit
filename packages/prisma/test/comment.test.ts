// Comments in model, view, type and enum bodies, and documentation. The AST's rule is syntactic: a
// `///` run on the lines directly above a field, enum value or block is its `documentation`; every
// other comment is a `comment` member, or the `comment` of the item whose line it ends. The engine's
// own documentation (DMMF `documentation`) reaches further, across blank lines and block attributes,
// and counts `/* */` comments: `resolve()` computes it from these members (see AGENTS.md).

import { describe, expect, it } from "vitest";
import { members, only, parse, span } from "./helpers";

const comment = (text: string, flags: { doc?: true; block?: true } = {}) => ({ type: "comment", text, ...flags });
const doc = (text: string) => comment(text, { doc: true });

describe("documentation", () => {
  it("attaches a `///` run directly above to a model, a field, an enum and a value", () => {
    expect(
      members("/// A\n/// model\nmodel A {\n  /// the id\n  id Int @id\n}\n/// E\nenum E {\n  /// a\n  A\n}\n"),
    ).toMatchObject([
      { type: "model", documentation: [doc(" A"), doc(" model")], members: [{ documentation: [doc(" the id")] }] },
      { type: "enum", documentation: [doc(" E")], members: [{ documentation: [doc(" a")] }] },
    ]);
  });

  it("keeps a trailing `///` as the field's or value's comment, with `doc`", () => {
    expect(only("model A {\n  id Int @id /// the id\n}\n", "model").members).toMatchObject([
      { type: "field", documentation: [], comment: doc(" the id") },
    ]);
    expect(only("enum E {\n  A /// a\n}\n", "enum").members).toMatchObject([{ comment: doc(" a") }]);
  });

  it("keeps a `///` above and a trailing one apart, as `documentation` and `comment`", () => {
    expect(only("model A {\n  /// up\n  b Int /// trail\n}\n", "model").members).toMatchObject([
      { documentation: [doc(" up")], comment: doc(" trail") },
    ]);
  });

  it("leaves a `///` followed by a blank line as a comment member (the engine still documents the field with it)", () => {
    expect(only("model A {\n  /// d\n\n  b Int\n}\n", "model").members).toMatchObject([
      doc(" d"),
      { type: "field", documentation: [] },
    ]);
  });

  it("leaves a `///` above a block attribute as a comment member: attributes take no documentation", () => {
    const body = only('model A {\n  /// d\n  @@map("x")\n  b Int\n}\n', "model").members;
    expect(body).toMatchObject([doc(" d"), { type: "blockAttribute" }, { type: "field", documentation: [] }]);
    expect(body[1]).not.toHaveProperty("documentation");
  });

  it("ends a run at a `//` or `/* */` comment", () => {
    expect(only("model A {\n  /// a\n  // x\n  /// b\n  c Int\n}\n", "model").members).toMatchObject([
      doc(" a"),
      comment(" x"),
      { type: "field", documentation: [doc(" b")] },
    ]);
    expect(only("model A {\n  /* c */\n  c Int\n}\n", "model").members).toMatchObject([
      comment(" c ", { block: true }),
      { type: "field", documentation: [] },
    ]);
  });
});

describe("comments in bodies", () => {
  it("keeps `//`, `///` and `/* */` comments in every place a body allows them", () => {
    const text =
      'model A { // open\n  // line\n  /* block */\n  id Int @id // trailing\n  b Int /* multi\n  line */\n  @@map("a") /// after\n}\n';
    expect(only(text, "model")).toMatchObject({
      comment: comment(" open"),
      members: [
        comment(" line"),
        comment(" block ", { block: true }),
        { type: "field", comment: comment(" trailing") },
        { type: "field", comment: comment(" multi\n  line ", { block: true }) },
        { type: "blockAttribute", comment: doc(" after") },
      ],
    });
  });

  it("puts the spans of comments and documentation where they belong", () => {
    const [model] = parse("/// d\nmodel A {\n  // c\n  /// f\n  id Int @id /// t\n}\n").members;
    if (model?.type !== "model") throw new Error("not a model");
    expect(model.documentation[0]!.span).toEqual(span(1, 0, 1, 5));
    const [line, field] = model.members;
    expect(line!.span).toEqual(span(3, 2, 3, 6));
    if (field?.type !== "field") throw new Error("not a field");
    expect(field.documentation[0]!.span).toEqual(span(4, 2, 4, 7));
    expect(field.comment!.span).toEqual(span(5, 13, 5, 18));
    expect(field.span).toEqual(span(5, 2, 5, 12));
  });
});
