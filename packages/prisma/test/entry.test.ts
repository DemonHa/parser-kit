// The public surface of `@parser-kit/prisma` so far: `prismaSchema` (parse, diagnose), the lexer and
// the AST's types. The package is private, so there is no `exports` map to pin yet.

import type { Lexer, ParseError } from "@parser-kit/core";
import { describe, expect, expectTypeOf, it } from "vitest";
import * as entry from "../src/index";
import { type PrismaDocument, type PrismaTokenType, prismaLexer, prismaSchema } from "../src/index";

describe("@parser-kit/prisma", () => {
  it("exports prismaSchema and prismaLexer, and no other value", () => {
    expect(Object.keys(entry).sort()).toEqual(["prismaLexer", "prismaSchema"]);
  });

  it("gives prismaSchema parse and diagnose, frozen", () => {
    expect(Object.keys(prismaSchema).sort()).toEqual(["diagnose", "parse"]);
    expect(Object.isFrozen(prismaSchema)).toBe(true);
    expect(Object.isFrozen(prismaLexer)).toBe(true);
  });

  it("works detached", () => {
    const { parse, diagnose } = prismaSchema;
    expect(parse("generator g {\n}").members).toHaveLength(1);
    expect(diagnose("x").errors).toHaveLength(1);
  });

  it("types its methods", () => {
    expectTypeOf(prismaSchema.parse).toEqualTypeOf<(text: string) => PrismaDocument>();
    expectTypeOf(prismaSchema.diagnose).toEqualTypeOf<
      (text: string) => { ast: PrismaDocument; errors: ParseError[] }
    >();
    expectTypeOf(prismaLexer).toEqualTypeOf<Lexer<PrismaTokenType>>();
    expectTypeOf<PrismaTokenType>().toEqualTypeOf<
      "ident" | "number" | "string" | "punc" | "comment" | "docComment" | "blockComment"
    >();
  });

  it("exports the AST's types", () => {
    expectTypeOf<entry.TopMember>().toEqualTypeOf<entry.Datasource | entry.Generator | entry.Comment>();
    expectTypeOf<entry.Expression["kind"]>().toEqualTypeOf<
      "string" | "number" | "constant" | "array" | "function" | "object"
    >();
    expectTypeOf<entry.Property["value"]>().toEqualTypeOf<entry.Expression | null>();
  });
});
