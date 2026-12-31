// The public surface of `@parser-kit/prisma`: `prismaSchema` (parse, diagnose, parseFiles,
// diagnoseFiles), the lexer, the AST's types (models, enums and attributes included) and the
// schema-folder types, of `@parser-kit/prisma/resolve` and `@parser-kit/prisma/print`, and the manifest
// that maps those entries for consumers.

import { readFileSync } from "node:fs";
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

describe("@parser-kit/prisma/resolve", () => {
  it("exports resolve, and no other value", async () => {
    const resolveEntry = await import("../src/resolve/index");
    expect(Object.keys(resolveEntry)).toEqual(["resolve"]);
  });

  it("types resolve and its model", async () => {
    const { resolve } = await import("../src/resolve/index");
    type R = typeof import("../src/resolve/index");
    type Model = import("../src/resolve/index").PrismaModel;
    expectTypeOf(resolve).parameter(0).toEqualTypeOf<PrismaDocument | import("../src/index").PrismaSchemaFiles>();
    expectTypeOf(() => resolve({} as PrismaDocument)).returns.toEqualTypeOf<{
      model: Model;
      errors: ParseError[];
      warnings: ParseError[];
    }>();
    expectTypeOf(() => resolve({} as import("../src/index").PrismaSchemaFiles)).returns.toEqualTypeOf<{
      model: Model;
      errors: import("../src/index").FileError[];
      warnings: import("../src/index").FileError[];
    }>();
    type M = import("../src/resolve/index").PrismaModel;
    expectTypeOf<keyof M>().toEqualTypeOf<
      "datasource" | "generators" | "models" | "views" | "types" | "enums" | "relations"
    >();
    expectTypeOf<M["relations"][number]>().toEqualTypeOf<import("../src/resolve/index").ResolvedRelation>();
    expectTypeOf<keyof import("../src/resolve/index").ResolvedRelation>().toEqualTypeOf<
      "name" | "kind" | "self" | "ends" | "onDelete" | "onUpdate" | "map" | "joinTable"
    >();
    expectTypeOf<import("../src/resolve/index").ResolvedField["relation"]>().toEqualTypeOf<number | null>();
    expectTypeOf<M["models"][number]>().toEqualTypeOf<import("../src/resolve/index").ResolvedModel>();
    expectTypeOf<M["types"][number]>().toEqualTypeOf<import("../src/resolve/index").ResolvedCompositeType>();
    expectTypeOf<M["enums"][number]["values"][number]>().toEqualTypeOf<
      import("../src/resolve/index").ResolvedEnumValue
    >();
    expectTypeOf<import("../src/resolve/index").ResolvedField["kind"]>().toEqualTypeOf<
      "scalar" | "enum" | "relation" | "composite" | "unsupported"
    >();
    expectTypeOf<import("../src/resolve/index").DefaultValue["kind"]>().toEqualTypeOf<
      "string" | "number" | "boolean" | "enum" | "list" | "function"
    >();
    expectTypeOf<R["resolve"]>().toEqualTypeOf(resolve);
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

describe("the package manifest", () => {
  const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

  it("is public, and ships the build, the source and the changelog", () => {
    expect(manifest.private).toBeUndefined();
    expect(manifest.publishConfig).toEqual({ access: "public" });
    expect(manifest.files).toEqual(["build", "src", "CHANGELOG.md"]);
    expect(manifest.sideEffects).toBe(false);
    expect(Object.keys(manifest.dependencies)).toEqual(["@parser-kit/core"]);
  });

  it("maps the entries, with types for the legacy node resolution", () => {
    expect(Object.keys(manifest.exports)).toEqual([".", "./resolve", "./print", "./package.json"]);
    for (const [entry, dir] of [
      [".", ""],
      ["./resolve", "resolve/"],
      ["./print", "print/"],
    ]) {
      expect(manifest.exports[entry!]).toEqual({
        import: { types: `./build/esm/${dir}index.d.ts`, default: `./build/esm/${dir}index.js` },
        require: { types: `./build/cjs/${dir}index.d.ts`, default: `./build/cjs/${dir}index.js` },
      });
    }
    expect(manifest.exports["./package.json"]).toBe("./package.json");
    expect([manifest.main, manifest.module, manifest.types]).toEqual([
      "./build/cjs/index.js",
      "./build/esm/index.js",
      "./build/esm/index.d.ts",
    ]);
    expect(manifest.typesVersions).toEqual({
      "*": { resolve: ["./build/cjs/resolve/index.d.ts"], print: ["./build/cjs/print/index.d.ts"] },
    });
  });
});
