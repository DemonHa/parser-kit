import { describe, expect, it } from "vitest";
import { prismaSchema } from "../src/index";
import { type StringifyOptions, stringify } from "../src/print/index";

// Exact output, rule by rule. The layout is `prisma format`'s (prisma-engines' `reformat.rs` and
// `renderer/table.rs`); print-format.test.ts holds the printer to the engines themselves, and
// print-roundtrip.test.ts checks that every parsed tree prints back to itself.

const print = (text: string, options?: StringifyOptions): string => stringify(prismaSchema.parse(text), options);

/** Lines joined with `\n`, ending in one. */
const lines = (...all: string[]): string => `${all.join("\n")}\n`;

describe("the document", () => {
  it("prints an empty document as one line break, as format does", () => {
    expect(print("")).toBe("\n");
    expect(print("\n\n  \n")).toBe("\n");
  });

  it("ends in exactly one line break and drops leading blank lines", () => {
    expect(print("\n\n// c\n\n\n")).toBe("// c\n");
    expect(print("model A {\n  id Int @id\n}")).toBe(lines("model A {", "  id Int @id", "}"));
  });

  it("puts one blank line after every block, whatever the source had", () => {
    expect(print("model A {\n  id Int\n}\nmodel B {\n  id Int\n}\n\n\n\nenum E {\n  X\n}\n")).toBe(
      lines("model A {", "  id Int", "}", "", "model B {", "  id Int", "}", "", "enum E {", "  X", "}"),
    );
    expect(print("model A {\n  id Int\n}\n// c\nmodel B {\n  id Int\n}\n")).toBe(
      lines("model A {", "  id Int", "}", "", "// c", "model B {", "  id Int", "}"),
    );
  });

  it("keeps one blank line after a comment where the source had any", () => {
    expect(print("// a\n\n\n// b\n// c\nmodel A {\n  id Int\n}\n")).toBe(
      lines("// a", "", "// b", "// c", "model A {", "  id Int", "}"),
    );
  });

  it("keeps an item that starts on a block's } line on that line", () => {
    expect(print("model A {\n  id Int\n} // end\nmodel B {\n  id Int\n} generator g {\n  p = 1\n}\n")).toBe(
      lines("model A {", "  id Int", "} // end", "model B {", "  id Int", "} generator g {", "  p = 1", "}"),
    );
  });

  it("reads no blank lines from lone \\r line ends, which rows don't count (F-3)", () => {
    expect(print("model A {\r  a Int\r\r  b Int\r}\rmodel B {\r  id Int\r}\r")).toBe(
      lines("model A {", "  a Int", "  b Int", "} model B {", "  id Int", "}"),
    );
  });

  it("reads blank lines from \\r\\n line ends as from \\n", () => {
    expect(print("model A {\r\n  a Int\r\n\r\n  b Int\r\n}\r\nmodel B {\r\n  id Int\r\n}\r\n")).toBe(
      lines("model A {", "  a Int", "", "  b Int", "}", "", "model B {", "  id Int", "}"),
    );
  });

  it("is idempotent on a document with lone \\r line ends", () => {
    const once = print("model A {\r  a Int\r\r  b Int\r}\rmodel B {\r  id Int\r}\r");
    expect(print(once)).toBe(once);
  });

  it("splits two comments on one line", () => {
    expect(print("/* a */ // b\n")).toBe(lines("/* a */", "// b"));
  });

  it("prints a block's documentation above it", () => {
    expect(print("/// one\n///two\nmodel A {\n  id Int\n}\n")).toBe(
      lines("/// one", "///two", "model A {", "  id Int", "}"),
    );
  });

  it("separates a /// comment that isn't documentation from the block below it", () => {
    // `/// d` shares its line with `/* c */`, so it documents nothing; alone above the model it would.
    const text = "/* c */ /// d\nmodel A {\n  id Int\n}\n";
    expect(print(text)).toBe(lines("/* c */", "/// d", "", "model A {", "  id Int", "}"));
  });

  it("separates a /// comment that isn't documentation from the documentation below it", () => {
    const text = "/* c */ /// a\n/// b\nmodel A {\n  id Int\n}\n";
    expect(print(text)).toBe(lines("/* c */", "/// a", "", "/// b", "model A {", "  id Int", "}"));
  });

  it("splits a comment from a block on its line", () => {
    expect(print("/* c */ model A {\n  id Int\n}\n")).toBe(lines("/* c */", "model A {", "  id Int", "}"));
  });
});

describe("blocks", () => {
  it("prints the header, the comment after {, and an empty body on two lines", () => {
    expect(print("model   A   {   // c\n}\n")).toBe(lines("model A { // c", "}"));
    expect(print("enum E {\n\n}\n")).toBe(lines("enum E {", "}"));
  });

  it("prints all six block kinds", () => {
    const text =
      'datasource db {\n  provider = "postgresql"\n}\ngenerator g {\n  provider = "prisma-client-js"\n}\nmodel M {\n  id Int @id\n}\nview V {\n  id Int\n}\ntype T {\n  a String\n}\nenum E {\n  A\n}\n';
    expect(print(text)).toBe(
      lines(
        "datasource db {",
        '  provider = "postgresql"',
        "}",
        "",
        "generator g {",
        '  provider = "prisma-client-js"',
        "}",
        "",
        "model M {",
        "  id Int @id",
        "}",
        "",
        "view V {",
        "  id Int",
        "}",
        "",
        "type T {",
        "  a String",
        "}",
        "",
        "enum E {",
        "  A",
        "}",
      ),
    );
  });
});

describe("columns", () => {
  it("aligns a field's name, type and attributes, the last column unpadded", () => {
    expect(print("model A {\n  id Int @id @default(1)\n  longerName String? @unique\n  b B[]\n}\n")).toBe(
      lines(
        "model A {",
        "  id         Int     @id @default(1)",
        "  longerName String? @unique",
        "  b          B[]",
        "}",
      ),
    );
  });

  it("measures widths in UTF-8 bytes, as the engine does", () => {
    expect(print("model A {\n  a Int @id\n  é String\n  bb Int\n}\n")).toBe(
      lines("model A {", "  a  Int    @id", "  é String", "  bb Int", "}"),
    );
    // A character outside the BMP (a surrogate pair) is 4 bytes.
    expect(print("model A {\n  𝒜 Int @id\n  bbb Int\n}\n")).toBe(lines("model A {", "  𝒜 Int @id", "  bbb  Int", "}"));
  });

  it("writes a trailing comment after one space, outside the columns", () => {
    expect(print("model A {\n  id Int @id   // one\n  longer String /* two */\n  c Int /// three\n}\n")).toBe(
      lines("model A {", "  id     Int    @id // one", "  longer String /* two */", "  c      Int /// three", "}"),
    );
  });

  it("aligns properties on their =", () => {
    expect(print('generator g {\n  provider = "x"\n  previewFeatures = ["a",   "b"] // c\n}\n')).toBe(
      lines("generator g {", '  provider        = "x"', '  previewFeatures = ["a", "b"] // c', "}"),
    );
  });

  it("concatenates an enum value's attributes, as format does", () => {
    expect(print('enum E {\n  A @map("a") @x\n  LONGER\n}\n')).toBe(
      lines("enum E {", '  A      @map("a")@x', "  LONGER", "}"),
    );
  });

  it("starts a new alignment group after a blank line, not after a comment", () => {
    expect(print("model A {\n  a Int\n  // c\n  bbb String\n\n  cc Int\n  d Json\n}\n")).toBe(
      lines("model A {", "  a   Int", "  // c", "  bbb String", "", "  cc Int", "  d  Json", "}"),
    );
  });

  it("writes one space between columns with align: false", () => {
    expect(print("model A {\n  id Int @id\n  longerName String? @unique\n}\n", { align: false })).toBe(
      lines("model A {", "  id Int @id", "  longerName String? @unique", "}"),
    );
  });
});

describe("blank lines in a body", () => {
  it("drops them at the start and end and keeps one of a run", () => {
    expect(print("model A {\n\n\n  a Int\n\n\n\n  b Int\n\n}\n")).toBe(
      lines("model A {", "  a Int", "", "  b Int", "}"),
    );
  });

  it("ends a body with a comment as written, with no tail", () => {
    expect(print("model A {\n  a Int\n  // c\n}\n")).toBe(lines("model A {", "  a Int", "  // c", "}"));
    expect(print('model A {\n  a Int\n  @@map("a")\n  // c\n}\n')).toBe(
      lines("model A {", "  a Int", '  @@map("a")', "  // c", "}"),
    );
  });

  it("keeps one before a comment", () => {
    expect(print("model A {\n  a Int\n\n  // c\n  b Int\n}\n")).toBe(
      lines("model A {", "  a Int", "", "  // c", "  b Int", "}"),
    );
  });

  it("separates a /// comment that isn't documentation from the field below it", () => {
    const text = "model A {\n  a Int\n  /* c */ /// d\n  b Int\n}\n";
    expect(print(text)).toBe(lines("model A {", "  a Int", "  /* c */", "  /// d", "", "  b Int", "}"));
  });

  it("separates a /// comment that isn't documentation from a field's documentation", () => {
    const text = "model A {\n  a Int\n  /* c */ /// d\n  /// e\n  b Int\n}\n";
    expect(print(text)).toBe(lines("model A {", "  a Int", "  /* c */", "  /// d", "", "  /// e", "  b Int", "}"));
  });

  it("prints a field's documentation above it, in its alignment group", () => {
    expect(print("model A {\n  id Int\n  /// the b\n  bbbb String\n}\n")).toBe(
      lines("model A {", "  id   Int", "  /// the b", "  bbbb String", "}"),
    );
  });
});

describe("block attributes", () => {
  it("prints the attributes at the end of a body after one blank line, with none between them", () => {
    expect(print('model A {\n  id Int\n  @@index([id])\n\n\n  @@map("a")\n}\n')).toBe(
      lines("model A {", "  id Int", "", "  @@index([id])", '  @@map("a")', "}"),
    );
  });

  it("keeps a comment directly above an attribute with it", () => {
    expect(print('model A {\n  id Int\n\n\n  // the map\n  @@map("a") // trailing\n}\n')).toBe(
      lines("model A {", "  id Int", "", "  // the map", '  @@map("a") // trailing', "}"),
    );
  });

  it("leaves a comment that a blank line separates from the attributes before them", () => {
    expect(print('model A {\n  id Int\n  // c\n\n  @@map("a")\n}\n')).toBe(
      lines("model A {", "  id Int", "  // c", "", '  @@map("a")', "}"),
    );
  });

  it("puts the blank line first in a body of attributes alone, as format does", () => {
    expect(print("model M {\n  @@ignore\n}\n")).toBe(lines("model M {", "", "  @@ignore", "}"));
  });

  it("prints an attribute that isn't at the end in place, outside the columns", () => {
    expect(print('model A {\n  id Int @id\n  @@map("a")\n  longer String\n}\n')).toBe(
      lines("model A {", "  id     Int    @id", '  @@map("a")', "  longer String", "}"),
    );
  });

  it("never sorts or moves anything", () => {
    expect(print('model A {\n  a Int @default(1) @id\n  @@map("a")\n  @@id([a])\n}\n')).toBe(
      lines("model A {", "  a Int @default(1) @id", "", '  @@map("a")', "  @@id([a])", "}"),
    );
  });
});

describe("values", () => {
  const value = (text: string) => print(`generator g {\n  o = ${text}\n}\n`).split("\n")[1]!.slice("  o = ".length);

  it("writes strings re-encoded from their value", () => {
    expect(value('"a\\"b\\\\c\\nd\\t\\u0001é\\u00e9\\/"')).toBe('"a\\"b\\\\c\\nd\\t\\u0001éé/"');
  });

  it("writes \\b, \\f and \\r as their short escapes", () => {
    expect(value('"\\b\\f\\r\\u0008\\u000c\\u000d\\u001f"')).toBe('"\\b\\f\\r\\b\\f\\r\\u001f"');
  });

  it("writes numbers as written", () => {
    expect(value("1")).toBe("1");
    expect(value("-1.50")).toBe("-1.50");
    expect(value("007")).toBe("007");
  });

  it("writes constants, calls, arrays and objects as format does", () => {
    expect(value("a.b")).toBe("a.b");
    expect(value('env ( "A" , )')).toBe('env("A")');
    expect(value("f(a:, b: 1, 2)")).toBe("f(a: , b: 1, 2)");
    expect(value("f(,)")).toBe("f()");
    expect(value("[ 1 ,2 ]")).toBe("[1, 2]");
    expect(value("[]")).toBe("[]");
    expect(value("{a:1,b:[x]}")).toBe("{ a: 1, b: [x] }");
    expect(value("{}")).toBe("{  }");
  });

  it("writes a property with no value as name =", () => {
    expect(print("generator g {\n  a =\n  bb = 1\n}\n")).toBe(lines("generator g {", "  a  =", "  bb = 1", "}"));
  });

  it("writes attributes and their arguments as format does", () => {
    expect(print('model A {\n  a String @ db.VarChar (20) @default ("x")@x.\n}\n')).toBe(
      lines("model A {", '  a String @db.VarChar(20) @default("x") @x.', "}"),
    );
    expect(print('model A {\n  @@index([a(sort: Desc), b], map: "i")\n}\n')).toBe(
      lines("model A {", "", '  @@index([a(sort: Desc), b], map: "i")', "}"),
    );
  });

  it("writes field types", () => {
    expect(print('model A {\n  a Int []\n  b String ?\n  c Unsupported("x\\"y")[]?\n  d D[]?\n}\n')).toBe(
      lines("model A {", "  a Int[]", "  b String?", '  c Unsupported("x\\"y")[]?', "  d D[]?", "}"),
    );
  });
});

describe("comments", () => {
  it("writes each kind as written, a block comment's lines included", () => {
    expect(print("//a \n/// b\n/* c\n   d */\nmodel A {\n  /*x*/\n  a Int\n}\n")).toBe(
      lines("//a ", "/// b", "/* c", "   d */", "model A {", "  /*x*/", "  a Int", "}"),
    );
  });
});

describe("options", () => {
  const text = 'model A {\n  id Int @id\n  name String\n  @@map("a")\n}\n';

  it("indents with a number of spaces or a string", () => {
    expect(print(text, { indent: 4 })).toBe(
      lines("model A {", "    id   Int    @id", "    name String", "", '    @@map("a")', "}"),
    );
    expect(print(text, { indent: "\t" })).toBe(
      lines("model A {", "\tid   Int    @id", "\tname String", "", '\t@@map("a")', "}"),
    );
    expect(print(text, { indent: 0 })).toBe(
      lines("model A {", "id   Int    @id", "name String", "", '@@map("a")', "}"),
    );
  });

  it("rejects bad options with a TypeError", () => {
    const doc = prismaSchema.parse(text);
    expect(() => stringify(doc, { indent: -1 })).toThrow(TypeError);
    expect(() => stringify(doc, { indent: 1.5 })).toThrow(TypeError);
    expect(() => stringify(doc, { indent: "x" })).toThrow(TypeError);
    expect(() => stringify(doc, { align: "yes" as never })).toThrow(TypeError);
  });
});
