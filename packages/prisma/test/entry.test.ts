// The public surface of `@parser-kit/prisma` so far: `prismaSchema` (parse, diagnose, parseFiles,
// diagnoseFiles), the lexer, the AST's types (models, enums and attributes included) and the
// schema-folder types, and of `@parser-kit/prisma/print`. The package is private, so there is no `exports` map to pin yet.

import type { Lexer, ParseError } from "@parser-kit/core";
import type { Printable } from "@parser-kit/core/print";
import { describe, expect, expectTypeOf, it } from "vitest";
import * as entry from "../src/index";
import {
  type FileError,
  type PrismaDocument,
  type PrismaFile,
  type PrismaSchemaFiles,
  type PrismaSourceFile,
  type PrismaTokenType,
  prismaLexer,
  prismaSchema,
} from "../src/index";
import * as printEntry from "../src/print/index";

describe("@parser-kit/prisma", () => {
  it("exports prismaSchema and prismaLexer, and no other value", () => {
    expect(Object.keys(entry).sort()).toEqual(["prismaLexer", "prismaSchema"]);
  });

  it("gives prismaSchema parse, diagnose, parseFiles and diagnoseFiles, frozen", () => {
    expect(Object.keys(prismaSchema).sort()).toEqual(["diagnose", "diagnoseFiles", "parse", "parseFiles"]);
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
    expectTypeOf(prismaSchema.parseFiles).toEqualTypeOf<(files: readonly PrismaSourceFile[]) => PrismaSchemaFiles>();
    expectTypeOf(prismaSchema.diagnoseFiles).toEqualTypeOf<
      (files: readonly PrismaSourceFile[]) => { schema: PrismaSchemaFiles; errors: FileError[] }
    >();
    expectTypeOf(prismaLexer).toEqualTypeOf<Lexer<PrismaTokenType>>();
    expectTypeOf<PrismaTokenType>().toEqualTypeOf<
      "ident" | "number" | "string" | "punc" | "comment" | "docComment" | "blockComment"
    >();
  });

  it("exports the schema-folder types", () => {
    expectTypeOf<PrismaSourceFile>().toEqualTypeOf<{ path: string; text: string }>();
    expectTypeOf<PrismaFile>().toEqualTypeOf<{ path: string; ast: PrismaDocument }>();
    expectTypeOf<PrismaSchemaFiles>().toEqualTypeOf<{ files: PrismaFile[] }>();
    expectTypeOf<FileError>().toEqualTypeOf<{ path: string; error: ParseError }>();
  });

  it("exports the AST's types", () => {
    expectTypeOf<entry.TopMember>().toEqualTypeOf<
      entry.Datasource | entry.Generator | entry.Model | entry.Enum | entry.CompositeType | entry.View | entry.Comment
    >();
    expectTypeOf<entry.ModelBlock["type"]>().toEqualTypeOf<"model" | "view" | "type">();
    expectTypeOf<entry.ModelMember>().toEqualTypeOf<entry.Field | entry.BlockAttribute | entry.Comment>();
    expectTypeOf<entry.EnumMember>().toEqualTypeOf<entry.EnumValue | entry.BlockAttribute | entry.Comment>();
    expectTypeOf<entry.FieldType>().toEqualTypeOf<entry.NamedType | entry.UnsupportedType>();
    expectTypeOf<entry.FieldAttribute["args"]>().toEqualTypeOf<entry.Argument[] | null>();
    expectTypeOf<entry.Expression["kind"]>().toEqualTypeOf<
      "string" | "number" | "constant" | "array" | "function" | "object"
    >();
    expectTypeOf<entry.Property["value"]>().toEqualTypeOf<entry.Expression | null>();
  });
});

describe("@parser-kit/prisma/print", () => {
  it("exports stringify and NotPrintableError, and no other value", () => {
    expect(Object.keys(printEntry).sort()).toEqual(["NotPrintableError", "stringify"]);
    expect(printEntry.stringify(prismaSchema.parse("model A {\n id Int\n}"))).toBe("model A {\n  id Int\n}\n");
  });

  it("types stringify and its options", () => {
    expectTypeOf(printEntry.stringify).toEqualTypeOf<
      (doc: Printable<PrismaDocument>, options?: printEntry.StringifyOptions) => string
    >();
    expectTypeOf<printEntry.StringifyOptions>().toEqualTypeOf<{ indent?: number | string; align?: boolean }>();
    expectTypeOf<printEntry.NotPrintableError["reason"]>().toEqualTypeOf<string>();
  });
});
