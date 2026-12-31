import { describe, expect, it } from "vitest";
import type { Argument, Comment, Expression, Field, FieldType, Model, PrismaDocument, TopMember } from "../src/index";
import { prismaSchema } from "../src/index";
import { NotPrintableError, stringify } from "../src/print/index";
import { reasonOf, roundTrip } from "./print-helpers";

// Trees built by hand, without spans: the printer takes them (spans are optional), prints them without
// blank lines apart from the ones it needs, and rejects a value no PSL text could give with a stable
// `NotPrintableError` reason.

type Any = any;

const doc = (...members: unknown[]): PrismaDocument => ({ type: "document", members }) as Any;
const nm = (value: string) => ({ value });
const comment = (text: string, flags: { doc?: true; block?: true } = {}): Comment =>
  ({ type: "comment", text, ...flags }) as Any;
const named = (name: string, flags: { optional?: true; list?: true } = {}): FieldType =>
  ({ kind: "named", name, ...flags }) as Any;
const field = (name: string, type: FieldType = named("Int"), more: Partial<Field> = {}): Field =>
  ({
    type: "field",
    name: nm(name),
    fieldType: type,
    attributes: [],
    documentation: [],
    comment: null,
    ...more,
  }) as Any;
const model = (name: string, members: unknown[], more: Partial<Model> = {}): Model =>
  ({ type: "model", name: nm(name), documentation: [], comment: null, members, ...more }) as Any;
const attr = (name: string, args: Argument[] | null = null, namespace: string | null = null) => ({
  type: "fieldAttribute",
  namespace,
  name,
  args,
});
const arg = (value: Expression | null, name: string | null = null): Argument =>
  ({ name: name === null ? null : nm(name), value }) as Any;
const str = (value: string): Expression => ({ kind: "string", value }) as Any;
const num = (value: number, raw?: string): Expression =>
  ({ kind: "number", value, ...(raw === undefined ? {} : { raw }) }) as Any;
const constant = (value: string): Expression => ({ kind: "constant", value }) as Any;
const withDefault = (value: Expression) =>
  model("A", [field("a", named("Int"), { attributes: [attr("default", [arg(value)])] as Any })]);

const printed = (...members: unknown[]) => stringify(doc(...members));

describe("trees without spans", () => {
  it("print with no blank lines but the ones after a block and before a body's tail", () => {
    const tree = doc(
      comment(" models"),
      model(
        "User",
        [
          field("id", named("Int"), { attributes: [attr("id")] as Any }),
          comment(" the name"),
          field("name", named("String", { optional: true }), { documentation: [comment(" shown", { doc: true })] }),
          { type: "blockAttribute", namespace: null, name: "map", args: [arg(str("users"))], comment: null },
        ],
        { documentation: [comment(" a user", { doc: true })] },
      ),
      {
        type: "enum",
        name: nm("Role"),
        documentation: [],
        comment: null,
        members: [{ type: "enumValue", name: nm("A"), attributes: [], documentation: [], comment: null }],
      },
    );
    const text = stringify(tree);
    expect(text).toBe(
      [
        "// models",
        "/// a user",
        "model User {",
        "  id   Int     @id",
        "  // the name",
        "  /// shown",
        "  name String?",
        "",
        '  @@map("users")',
        "}",
        "",
        "enum Role {",
        "  A",
        "}",
        "",
      ].join("\n"),
    );
    expect(roundTrip(tree, {})).toBeNull();
  });

  it("keep a /// comment that isn't documentation apart from what follows", () => {
    const tree = doc(
      model("A", [comment(" note", { doc: true }), field("a")]),
      comment(" x", { doc: true }),
      model("B", []),
    );
    expect(stringify(tree)).toBe("model A {\n  /// note\n\n  a Int\n}\n\n/// x\n\nmodel B {\n}\n");
    expect(roundTrip(tree, {})).toBeNull();
  });

  it("print a number from its value when it has no raw text", () => {
    expect(printed(withDefault(num(-12)))).toContain("@default(-12)");
    expect(printed(withDefault(num(1.5, "1.50")))).toContain("@default(1.50)");
  });
});

describe("trees edited after parsing", () => {
  const parse = (text: string) => prismaSchema.parse(text);

  it("ignore spans out of order: a reordered document keeps a blank line after each block", () => {
    const tree = parse("model A {\n  id Int\n} model B {\n  id Int\n}\n");
    tree.members.reverse();
    expect(stringify(tree)).toBe("model B {\n  id Int\n}\n\nmodel A {\n  id Int\n}\n");
  });

  it("ignore spans out of order in a body", () => {
    const tree = parse("model A {\n  a Int\n\n  b Int\n  c Int\n}\n");
    const model = tree.members[0] as Model;
    model.members = [model.members[2]!, model.members[0]!, model.members[1]!];
    expect(stringify(tree)).toBe("model A {\n  c Int\n  a Int\n\n  b Int\n}\n");
  });

  it("read no blank line next to an inserted node without spans", () => {
    const tree = parse("model A {\n  a Int\n\n  b Int\n}\n");
    const model = tree.members[0] as Model;
    model.members.splice(1, 0, field("x"));
    expect(stringify(tree)).toBe("model A {\n  a Int\n  x Int\n  b Int\n}\n");
  });

  it("never join a documented block onto a } line, whatever its spans say", () => {
    // B's documentation, moved onto A's `}` row by an edit, must still print above B.
    const tree = parse("model A {\n  id Int\n}\n/// b\nmodel B {\n  id Int\n}\n");
    const b = tree.members[1] as Model;
    const end = (tree.members[0] as Model).span.end;
    b.documentation[0]!.span = { start: { ...end, col: end.col + 1 }, end: { ...end, col: end.col + 6 } };
    expect(stringify(tree)).toBe("model A {\n  id Int\n}\n\n/// b\nmodel B {\n  id Int\n}\n");
    expect(roundTrip(tree, {})).toBeNull();
  });

  it("keep a document merged from two parses printable and its blocks apart", () => {
    const first = parse("model A {\n  id Int\n}\n");
    // B starts on row 2, as A's `}` does, but at column 0: before it, so not on its line.
    const second = parse("\n\nmodel B {\n  id Int\n}\n");
    const merged = doc(...first.members, ...second.members);
    expect(stringify(merged)).toBe("model A {\n  id Int\n}\n\nmodel B {\n  id Int\n}\n");
    expect(roundTrip(merged, {})).toBeNull();
  });
});

describe("NotPrintableError", () => {
  const cases: [string, string, () => unknown][] = [
    ["bad-name", "a name with a space", () => printed(model("A B", []))],
    ["bad-name", "an empty field name", () => printed(model("A", [field("")]))],
    ["bad-name", "an empty type name", () => printed(model("A", [field("a", named(""))]))],
    ["bad-name", "a type name with a dot", () => printed(model("A", [field("a", named("a.b"))]))],
    [
      "bad-name",
      "an argument name with a dash first",
      () => printed(withDefault({ kind: "function", name: "f", args: [arg(num(1), "-a")] } as Any)),
    ],
    ["bad-path", "a digit-led constant", () => printed(withDefault(constant("1abc")))],
    ["bad-path", "a constant with a space", () => printed(withDefault(constant("a b")))],
    ["bad-path", "an empty constant", () => printed(withDefault(constant("")))],
    [
      "bad-path",
      "a function name starting with a dot",
      () => printed(withDefault({ kind: "function", name: ".f", args: [] } as Any)),
    ],
    [
      "bad-path",
      "an attribute name with a dot and no namespace",
      () => printed(model("A", [field("a", named("Int"), { attributes: [attr("db.VarChar")] as Any })])),
    ],
    [
      "bad-path",
      "a namespace with a dot",
      () => printed(model("A", [field("a", named("Int"), { attributes: [attr("X", null, "a.b")] as Any })])),
    ],
    [
      "bad-path",
      "an empty attribute name",
      () => printed(model("A", [field("a", named("Int"), { attributes: [attr("")] as Any })])),
    ],
    [
      "bad-path",
      "an attribute path that lexes as a number",
      () => printed(model("A", [field("a", named("Int"), { attributes: [attr("5", null, "1")] as Any })])),
    ],
    ["bad-number", "NaN", () => printed(withDefault(num(Number.NaN)))],
    ["bad-number", "Infinity", () => printed(withDefault(num(Number.POSITIVE_INFINITY)))],
    ["bad-number", "a fraction without raw text", () => printed(withDefault(num(1.5)))],
    ["bad-number", "-0 without raw text", () => printed(withDefault(num(-0)))],
    ["bad-number", "a tiny fraction without raw text (exponential)", () => printed(withDefault(num(1e-7)))],
    ["bad-number", "a huge number without raw text (exponential)", () => printed(withDefault(num(1.5e300)))],
    ["bad-number", "a raw text with a plus sign", () => printed(withDefault(num(1, "+1")))],
    ["bad-number", "a raw text with an exponent", () => printed(withDefault(num(1000, "1e3")))],
    ["bad-number", "a raw text for another value", () => printed(withDefault(num(2, "1")))],
    ["bad-string", "a lone surrogate", () => printed(withDefault(str("a\ud800b")))],
    ["bad-string", "a lone low surrogate", () => printed(withDefault(str("\udc00")))],
    ["bad-comment", "a line comment with a line break", () => printed(comment(" a\nb"))],
    ["bad-comment", "a line comment with a carriage return", () => printed(comment(" a\rb"))],
    ["bad-comment", "a // comment starting with /", () => printed(comment("/ a"))],
    ["bad-comment", "a block comment holding */", () => printed(comment(" a */ b", { block: true }))],
    ["bad-comment", "a comment both doc and block", () => printed(comment(" a", { doc: true, block: true }))],
    [
      "bad-comment",
      "a { comment on two lines",
      () => printed(model("A", [], { comment: comment(" a\n b", { block: true }) })),
    ],
    [
      "bad-documentation",
      "documentation that isn't ///",
      () => printed(model("A", [], { documentation: [comment(" a")] })),
    ],
    [
      "bad-documentation",
      "documentation that is a block comment",
      () => printed(model("A", [field("a", named("Int"), { documentation: [comment(" a", { block: true })] })])),
    ],
    [
      "bad-argument",
      "an argument with no name and no value",
      () => printed(withDefault({ kind: "function", name: "f", args: [arg(null)] } as Any)),
    ],
  ];

  it.each(cases)("%s for %s", (reason, _what, run) => {
    expect(reasonOf(run)).toBe(reason);
  });

  it("throws a TypeError, not NotPrintableError, for a member a block doesn't hold", () => {
    expect(() => printed(model("A", [{ type: "property", name: nm("a"), value: null }]))).toThrow(TypeError);
    expect(() => printed(model("A", [{ type: "nope" }]))).toThrow(TypeError);
    expect(() => printed({ type: "nope" })).toThrow(TypeError);
  });

  it("carries the node and a message", () => {
    const bad = num(Number.NaN);
    try {
      printed(withDefault(bad));
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(NotPrintableError);
      expect((error as NotPrintableError).node).toBe(bad);
      expect((error as NotPrintableError).name).toBe("NotPrintableError");
      expect((error as Error).message).toMatch(/NaN/);
    }
  });

  it("prints what is printable around the cases above", () => {
    expect(printed(withDefault(str("a\ud83d\ude00b")))).toContain('"a😀b"');
    expect(printed(withDefault(constant("a..b")))).toContain("@default(a..b)");
    expect(printed(withDefault(constant("a.")))).toContain("@default(a.)");
    expect(printed(model("A", [field("a", named("Int"), { attributes: [attr("", null, "a")] as Any })]))).toContain(
      "@a.",
    );
    expect(printed(comment("/ a", { doc: true }))).toBe("//// a\n");
    expect(printed(comment("", { block: true }))).toBe("/**/\n");
    const members: TopMember[] = [];
    expect(stringify(doc(...members))).toBe("\n");
  });
});
