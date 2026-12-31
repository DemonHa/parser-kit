import { describe, expect, it } from "vitest";
import { prismaSchema } from "../src/index";
import { at, diagnosed, parseError } from "./helpers";

const types = (text: string) => prismaSchema.diagnose(text).ast.members.map((m) => m.type);

describe("recovery inside a body", () => {
  it("reports a bad line and goes on at the next", () => {
    const text = 'generator g {\n  o "x"\n  p = [1\n  q = "y"\n}\n';
    expect(diagnosed(text)).toEqual([
      { msg: 'Expected "=" but found a string', start: at(2, 4) },
      { msg: 'Expected "," or "]" but found a new line', start: at(3, 8) },
    ]);
    const [block] = prismaSchema.diagnose(text).ast.members;
    expect(block).toMatchObject({ members: [{ name: { value: "q" } }] });
  });

  it("reports one error per line, a lexer error included", () => {
    expect(diagnosed('generator g {\n  o = "a\\q" ! "\n  p = 1\n}')).toEqual([
      { msg: 'Unknown escape sequence "\\q": write a backslash as "\\\\"', start: at(2, 8) },
    ]);
  });

  it("reads a block keyword inside a body as a bad line, up to the next `}` line, as the engine does", () => {
    const text = 'datasource db {\n  provider = "x"\ngenerator client {\n  provider = "y"\n}\n';
    expect(diagnosed(text)).toEqual([{ msg: 'Expected "=" but found "client"', start: at(3, 10) }]);
    expect(types(text)).toEqual(["datasource"]);
  });
});

describe("an unclosed block", () => {
  it("is reported on its `{`, before the errors inside it, under diagnose and parse", () => {
    const text = 'generator g {\n  o "x"\n  p = 1\n';
    expect(diagnosed(text)).toEqual([
      { msg: 'Expected "}" to close this block but found the end of input', start: at(1, 12) },
      { msg: 'Expected "=" but found a string', start: at(2, 4) },
    ]);
    expect(parseError(text)).toEqual({
      msg: 'Expected "}" to close this block but found the end of input',
      start: at(1, 12),
    });
  });

  it("keeps what it read", () => {
    expect(prismaSchema.diagnose("generator g {\n  p = 1").ast.members[0]).toMatchObject({
      members: [{ name: { value: "p" } }],
      span: { end: at(2, 7) },
    });
  });
});

describe("recovery at the top level", () => {
  it("resumes at the next line that starts with a block keyword", () => {
    const text = 'foo {\n  a = 1\n}\n}\ngenerator g {\n  p = "x"\n}\n';
    expect(diagnosed(text)).toEqual([{ msg: 'Expected "datasource" or "generator" but found "foo"', start: at(1, 0) }]);
    expect(types(text)).toEqual(["generator"]);
  });

  it("skips a failed header's body as part of its error", () => {
    expect(diagnosed("generator a b {\n  p = 1\n}\ndatasource db {\n}")).toEqual([
      { msg: 'Expected "{" but found "b"', start: at(1, 12) },
    ]);
    expect(diagnosed("generator\n{\n  p = 1\n}")).toEqual([
      { msg: "Expected a name but found a new line", start: at(1, 9) },
    ]);
  });

  it("reports text after `}` on its line", () => {
    expect(diagnosed("generator a {\n} x\ngenerator b {\n}")).toEqual([
      { msg: 'Expected "datasource" or "generator" but found "x"', start: at(2, 2) },
    ]);
  });

  it("reads `} generator b {` as two blocks", () => {
    expect(types("generator a {\n} generator b {\n}")).toEqual(["generator", "generator"]);
  });

  it("drops lexer errors met while skipping", () => {
    expect(diagnosed("x ! ' #\n\"\ngenerator g {\n}")).toEqual([
      { msg: 'Expected "datasource" or "generator" but found "x"', start: at(1, 0) },
    ]);
  });

  it("reports a lexer error that starts a line", () => {
    expect(diagnosed("# x\ngenerator g {\n}")).toEqual([{ msg: 'Unexpected character "#"', start: at(1, 0) }]);
  });

  it("reads models as unknown for now, one error each (the models slice registers them)", () => {
    expect(diagnosed("model A {\n  id Int @id\n}\ngenerator g {\n}")).toEqual([
      { msg: 'Expected "datasource" or "generator" but found "model"', start: at(1, 0) },
    ]);
  });
});

describe("parse and diagnose", () => {
  it("agree on a valid document", () => {
    const text = '// c\ndatasource db {\n  provider = "x"\n}\n';
    expect(prismaSchema.diagnose(text)).toEqual({ ast: prismaSchema.parse(text), errors: [] });
  });

  it("give an empty document for empty input", () => {
    expect(prismaSchema.parse("")).toEqual({
      type: "document",
      members: [],
      span: { start: at(1, 0), end: at(1, 0) },
    });
  });
});
