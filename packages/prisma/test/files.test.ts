// Schema folders (`prismaSchemaFolder`): `prismaSchema.parseFiles` and `diagnoseFiles` read a list of
// files as one schema. Each file parses on its own, as in the engine (a block left open at the end of a
// file doesn't run into the next), its spans counted from its own first row; errors come in the order
// the files were given, as the engine reports them.

import { ParseError, stripSpans } from "@parser-kit/core";
import { describe, expect, it } from "vitest";
import { type PrismaSourceFile, prismaSchema } from "../src/index";
import { at } from "./helpers";

const ds = 'datasource db {\n  provider = "sqlite"\n}\n';
const model = (name: string) => `model ${name} {\n  id Int @id\n}\n`;

/** Every error: its file, message and start. */
const errorsOf = (files: PrismaSourceFile[]) =>
  prismaSchema.diagnoseFiles(files).errors.map(({ path, error }) => ({ path, msg: error.msg, start: error.start }));

describe("prismaSchema.diagnoseFiles", () => {
  it("reads each file, in the order given, with its path", () => {
    const { schema, errors } = prismaSchema.diagnoseFiles([
      { path: "z.prisma", text: model("Z") },
      { path: "db.prisma", text: ds },
      { path: "a.prisma", text: model("A") },
    ]);
    expect(errors).toEqual([]);
    expect(schema.files.map((file) => file.path)).toEqual(["z.prisma", "db.prisma", "a.prisma"]);
    expect(schema.files.map((file) => file.ast.members.map((m) => m.type))).toEqual([
      ["model"],
      ["datasource"],
      ["model"],
    ]);
  });

  it("gives each file the tree `diagnose` gives its text alone, spans counted from its own first row", () => {
    const files = [
      { path: "db.prisma", text: ds },
      { path: "a.prisma", text: `\n${model("A")}` },
    ];
    const { schema } = prismaSchema.diagnoseFiles(files);
    for (const [k, file] of files.entries()) expect(schema.files[k]!.ast).toEqual(prismaSchema.diagnose(file.text).ast);
    expect(schema.files[1]!.ast.members[0]!.span.start).toEqual(at(2, 0));
  });

  it("reports every file's errors, in file order and then each file's order, each with its path", () => {
    expect(
      errorsOf([
        { path: "b.prisma", text: "model B {\n  id Int @id\n  bad bad bad\n}\n" },
        { path: "a.prisma", text: `${ds}foo\nbar\n` },
        { path: "c.prisma", text: model("C") },
      ]).map(({ path, start }) => [path, start.row]),
    ).toEqual([
      ["b.prisma", 3],
      ["a.prisma", 4],
    ]);
  });

  it("reports a file's errors exactly as `diagnose` does for its text alone", () => {
    const text = "model B {\n  id Int @id\n  a b c\n  x\n}\nfoo\n";
    const { errors } = prismaSchema.diagnoseFiles([{ path: "b.prisma", text }]);
    expect(errors.map((e) => e.error)).toEqual(prismaSchema.diagnose(text).errors);
    expect(errors.every((e) => e.error instanceof ParseError)).toBe(true);
  });

  it("doesn't let a block left open at the end of a file run into the next file", () => {
    const { schema, errors } = prismaSchema.diagnoseFiles([
      { path: "a.prisma", text: "model A {\n  id Int @id\n" },
      { path: "b.prisma", text: "}\nmodel B {\n  id Int @id\n}\n" },
    ]);
    expect(errors.map(({ path, error }) => [path, error.start.row])).toEqual([
      ["a.prisma", 1],
      ["b.prisma", 1],
    ]);
    expect(schema.files[1]!.ast.members.map((m) => m.type)).toEqual(["model"]);
  });

  it("reads an empty file as an empty document, and an empty list as no files", () => {
    const { schema, errors } = prismaSchema.diagnoseFiles([{ path: "empty.prisma", text: "" }]);
    expect(errors).toEqual([]);
    expect(schema.files[0]!.ast.members).toEqual([]);
    expect(prismaSchema.diagnoseFiles([])).toEqual({ schema: { files: [] }, errors: [] });
  });

  it("keeps two files with the same path, as the engine reads both", () => {
    const { schema } = prismaSchema.diagnoseFiles([
      { path: "a.prisma", text: ds },
      { path: "a.prisma", text: model("A") },
    ]);
    expect(schema.files.map((file) => [file.path, file.ast.members[0]!.type])).toEqual([
      ["a.prisma", "datasource"],
      ["a.prisma", "model"],
    ]);
  });

  it("reads each file's own line ends: CRLF in one, LF in another", () => {
    const files = [
      { path: "crlf.prisma", text: ds.replace(/\n/g, "\r\n") },
      { path: "lf.prisma", text: model("A") },
    ];
    const { schema, errors } = prismaSchema.diagnoseFiles(files);
    expect(errors).toEqual([]);
    expect(stripSpans(schema.files[0]!.ast)).toEqual(stripSpans(prismaSchema.parse(ds)));
  });

  it("leaves its input as it was", () => {
    const files = [{ path: "a.prisma", text: "foo\n" }];
    const copy = structuredClone(files);
    prismaSchema.diagnoseFiles(files);
    expect(files).toEqual(copy);
  });
});

describe("prismaSchema.parseFiles", () => {
  it("returns the files `diagnoseFiles` reads when none has an error", () => {
    const files = [
      { path: "db.prisma", text: ds },
      { path: "a.prisma", text: model("A") },
    ];
    expect(prismaSchema.parseFiles(files)).toEqual(prismaSchema.diagnoseFiles(files).schema);
  });

  it("throws the first error of the first file with one: `diagnoseFiles`'s first error", () => {
    const files = [
      { path: "ok.prisma", text: model("A") },
      { path: "b.prisma", text: "model B {\n  id Int @id\n  x\n}\nfoo\n" },
      { path: "c.prisma", text: "bar\n" },
    ];
    let thrown: unknown;
    try {
      prismaSchema.parseFiles(files);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ParseError);
    const [first] = prismaSchema.diagnoseFiles(files).errors;
    expect(first!.path).toBe("b.prisma");
    expect((thrown as ParseError).message).toBe(first!.error.message);
    expect((thrown as ParseError).start).toEqual(at(3, 3));
  });

  it("throws what `parse` throws for that file alone", () => {
    const text = "foo\n";
    let alone: unknown;
    try {
      prismaSchema.parse(text);
    } catch (error) {
      alone = error;
    }
    expect(() => prismaSchema.parseFiles([{ path: "x.prisma", text }])).toThrow((alone as ParseError).message);
  });

  it("works detached", () => {
    const { parseFiles, diagnoseFiles } = prismaSchema;
    expect(parseFiles([{ path: "a.prisma", text: model("A") }]).files).toHaveLength(1);
    expect(diagnoseFiles([{ path: "a.prisma", text: "x" }]).errors).toHaveLength(1);
  });
});
