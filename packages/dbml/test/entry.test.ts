import { readFileSync } from "node:fs";
import type { Lexer, ParseError } from "@parser-kit/core";
import { expect, expectTypeOf, it } from "vitest";
import type {
  AsyncWorkspaceHost,
  DbmlDocument,
  DbmlTokenType,
  DbmlWorkspace,
  FileError,
  WorkspaceHost,
} from "../src/index";
import * as entry from "../src/index";
import type { StringifyInput, StringifyOptions } from "../src/print/index";
import * as printEntry from "../src/print/index";
import type { DbmlModel } from "../src/resolve/index";
import * as resolveEntry from "../src/resolve/index";

// The package's public surface: `src/index.ts` is what `@parser-kit/dbml`
// resolves to. A value disappearing from (or appearing in) it is an API change
// for npm consumers, so the list is pinned here. The built ESM/CJS entry points
// are checked against a packed tarball in CI's "Package" job.
it("exports the dbml entry point and the lexer", () => {
  expect(Object.keys(entry).sort()).toEqual(["dbml", "dbmlLexer"]);
  expect(Object.keys(entry.dbml).sort()).toEqual([
    "diagnose",
    "diagnoseWorkspace",
    "diagnoseWorkspaceAsync",
    "parse",
    "parseWorkspace",
    "parseWorkspaceAsync",
  ]);
});

it("is frozen and works with its methods detached", () => {
  expect(Object.isFrozen(entry.dbml)).toBe(true);
  const { parse, diagnose } = entry.dbml;
  expect(parse("Table users { id int }").elements).toHaveLength(1);
  expect(diagnose("Table users { id int }").errors).toEqual([]);
});

it("takes an entry path and a host for a workspace, and returns the loaded files", () => {
  expectTypeOf(entry.dbml.parseWorkspace).parameters.toEqualTypeOf<[entry: string, host: WorkspaceHost]>();
  expectTypeOf(entry.dbml.parseWorkspace).returns.toEqualTypeOf<DbmlWorkspace>();
  expectTypeOf(entry.dbml.diagnoseWorkspace).returns.toEqualTypeOf<{
    workspace: DbmlWorkspace;
    errors: FileError[];
  }>();
  expectTypeOf(entry.dbml.parseWorkspaceAsync).parameters.toEqualTypeOf<[entry: string, host: AsyncWorkspaceHost]>();
  expectTypeOf(entry.dbml.parseWorkspaceAsync).returns.toEqualTypeOf<Promise<DbmlWorkspace>>();
  expectTypeOf(entry.dbml.diagnoseWorkspaceAsync).returns.toEqualTypeOf<
    Promise<{ workspace: DbmlWorkspace; errors: FileError[] }>
  >();
  const { parseWorkspace } = entry.dbml;
  expect(parseWorkspace("main", { read: () => "Table t {\n  id int\n}" }).files).toHaveLength(1);
});

it("types the lexer over the DBML token vocabulary", () => {
  expectTypeOf(entry.dbmlLexer).toEqualTypeOf<Lexer<DbmlTokenType>>();
  expectTypeOf<DbmlTokenType>().toEqualTypeOf<
    | "ident"
    | "qident"
    | "string"
    | "blockString"
    | "expression"
    | "number"
    | "color"
    | "punc"
    | "comment"
    | "frontMatter"
  >();
});

it("takes the DBML source text and returns the document", () => {
  expectTypeOf(entry.dbml.parse).parameters.toEqualTypeOf<[text: string]>();
  expectTypeOf(entry.dbml.diagnose).parameters.toEqualTypeOf<[text: string]>();
  expectTypeOf(entry.dbml.parse).returns.toEqualTypeOf<DbmlDocument>();
  expectTypeOf(entry.dbml.diagnose).returns.toEqualTypeOf<{ ast: DbmlDocument; errors: ParseError[] }>();
});

it("exports the AST types", () => {
  expectTypeOf<entry.DbmlDocument["elements"][number]["type"]>().toEqualTypeOf<
    | "project"
    | "table"
    | "ref"
    | "enum"
    | "tableGroup"
    | "stickyNote"
    | "tablePartial"
    | "records"
    | "dep"
    | "diagramView"
    | "metadata"
    | "use"
  >();
  expectTypeOf<entry.TableItem["type"]>().toEqualTypeOf<
    "column" | "note" | "partialInjection" | "records" | "indexes" | "checks"
  >();
  expectTypeOf<entry.PartialItem["type"]>().toEqualTypeOf<"column" | "note" | "indexes" | "checks">();
  expectTypeOf<entry.Value["kind"]>().toEqualTypeOf<
    "string" | "number" | "boolean" | "null" | "expression" | "color" | "identifier" | "enumConstant"
  >();
  expectTypeOf<entry.Setting["kind"]>().toEqualTypeOf<
    | "pk"
    | "null"
    | "unique"
    | "increment"
    | "inactive"
    | "example"
    | "default"
    | "note"
    | "ref"
    | "action"
    | "property"
    | "check"
    | "dep"
  >();
});

// The semantic pass is its own entry, `@parser-kit/dbml/resolve`, so that a
// bundle which only parses leaves it out.
it("exports resolve from the resolve entry", () => {
  expect(Object.keys(resolveEntry).sort()).toEqual(["resolve"]);
  // Two overloads: a document, and a loaded workspace.
  type Overloads = typeof resolveEntry.resolve extends {
    (doc: infer A): infer B;
    (workspace: infer C): infer D;
  }
    ? [A, B, C, D]
    : never;
  expectTypeOf<Overloads>().toEqualTypeOf<
    [
      DbmlDocument,
      { model: DbmlModel; errors: ParseError[]; warnings: ParseError[] },
      DbmlWorkspace,
      { model: DbmlModel; errors: FileError[]; warnings: FileError[] },
    ]
  >();
  expectTypeOf<keyof DbmlModel>().toEqualTypeOf<
    "frontMatter" | "project" | "schemas" | "refs" | "deps" | "tableGroups" | "stickyNotes" | "diagramViews"
  >();
});

// The printer is its own entry too, `@parser-kit/dbml/print`, so that a bundle
// which only parses leaves it out.
it("exports stringify and NotPrintableError from the print entry", () => {
  expect(Object.keys(printEntry).sort()).toEqual(["NotPrintableError", "stringify"]);
  expectTypeOf(printEntry.stringify).parameters.toEqualTypeOf<[node: StringifyInput, options?: StringifyOptions]>();
  expectTypeOf(printEntry.stringify).returns.toEqualTypeOf<string>();
  expectTypeOf<StringifyOptions>().toEqualTypeOf<{ indent?: number | string; width?: number }>();
  expect(new printEntry.NotPrintableError("bad-number", "m", null)).toBeInstanceOf(Error);
});

it("maps the entries in the package manifest, with types for the legacy node resolution", () => {
  const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  expect(Object.keys(manifest.exports)).toEqual([".", "./resolve", "./print", "./package.json"]);
  expect(manifest.exports["./resolve"]).toEqual({
    import: { types: "./build/esm/resolve/index.d.ts", default: "./build/esm/resolve/index.js" },
    require: { types: "./build/cjs/resolve/index.d.ts", default: "./build/cjs/resolve/index.js" },
  });
  expect(manifest.exports["./print"]).toEqual({
    import: { types: "./build/esm/print/index.d.ts", default: "./build/esm/print/index.js" },
    require: { types: "./build/cjs/print/index.d.ts", default: "./build/cjs/print/index.js" },
  });
  expect(manifest.typesVersions).toEqual({
    "*": { resolve: ["./build/cjs/resolve/index.d.ts"], print: ["./build/cjs/print/index.d.ts"] },
  });
});
