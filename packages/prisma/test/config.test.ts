import { describe, expect, it } from "vitest";
import { at, diagnosed, members, name, only, parse, parseError, span, value, valueDoc } from "./helpers";

const comment = (text: string, flags: { doc?: true; block?: true } = {}) => ({ type: "comment", text, ...flags });

describe("datasource and generator blocks", () => {
  it("reads a datasource", () => {
    expect(only('datasource db {\n  provider = "postgresql"\n}\n', "datasource")).toEqual({
      type: "datasource",
      name: name("db"),
      documentation: [],
      comment: null,
      members: [
        {
          type: "property",
          name: name("provider"),
          value: { kind: "string", value: "postgresql" },
          documentation: [],
          comment: null,
        },
      ],
    });
  });

  it("reads a generator, an empty one included", () => {
    expect(only("generator client {\n}", "generator")).toMatchObject({ name: name("client"), members: [] });
  });

  it("reads blocks one after another, and the end of input after `}`", () => {
    expect(members('datasource db {\n}\ngenerator a {\n}\n\n\ngenerator b {\n  p = "x"\n}').map((m) => m.type)).toEqual(
      ["datasource", "generator", "generator"],
    );
  });

  it("takes a name of digits alone, and a digit-led one", () => {
    expect(only("generator 123 {\n}", "generator").name).toEqual(name("123"));
    expect(only("datasource 1db {\n}", "datasource").name).toEqual(name("1db"));
  });

  it("reads a property with no value, which the engine's grammar allows", () => {
    expect(only("generator g {\n  o =\n}", "generator").members[0]).toMatchObject({ value: null });
    expect(only("generator g {\n  o = // c\n}", "generator").members[0]).toMatchObject({
      value: null,
      comment: comment(" c"),
    });
  });

  it("puts the spans of one multi-line document where they belong", () => {
    const doc = parse('/// The database.\ndatasource db { // c\n  provider = "sqlite"\n  urls = [env("A"), 1]\n}\n');
    expect(doc.span).toEqual(span(1, 0, 5, 1));
    const block = doc.members[0]!;
    if (block.type !== "datasource") throw new Error(block.type);
    expect(block.span).toEqual(span(2, 0, 5, 1));
    expect(block.name.span).toEqual(span(2, 11, 2, 13));
    expect(block.documentation[0]!.span).toEqual(span(1, 0, 1, 17));
    expect(block.comment!.span).toEqual(span(2, 16, 2, 20));
    const [provider, urls] = block.members;
    expect(provider!.span).toEqual(span(3, 2, 3, 21));
    if (urls?.type !== "property" || urls.value?.kind !== "array") throw new Error("not an array");
    expect(urls.span).toEqual(span(4, 2, 4, 22));
    expect(urls.value.span).toEqual(span(4, 9, 4, 22));
    expect(urls.value.items[0]!.span).toEqual(span(4, 10, 4, 18));
    expect(urls.value.items[1]!.span).toEqual(span(4, 20, 4, 21));
  });

  it("is case-sensitive about its keywords", () => {
    expect(parseError("Generator client {\n}")).toEqual({
      msg: 'Expected "datasource", "generator", "model", "enum", "type" or "view" but found "Generator"',
      start: at(1, 0),
    });
  });

  it("needs a name and a `{`", () => {
    expect(parseError("generator {\n}")).toEqual({ msg: 'Expected a name but found "{"', start: at(1, 10) });
    expect(parseError("generator a b {\n}")).toEqual({ msg: 'Expected "{" but found "b"', start: at(1, 12) });
    expect(parseError("generator a\n{\n}")).toEqual({ msg: 'Expected "{" but found a new line', start: at(1, 11) });
  });

  it("needs `key = value` lines", () => {
    expect(parseError('generator g {\n  o "a"\n}')).toEqual({
      msg: 'Expected "=" but found a string',
      start: at(2, 4),
    });
    expect(parseError('generator g {\n  o: "a"\n}')).toEqual({ msg: 'Expected "=" but found ":"', start: at(2, 3) });
    expect(parseError('generator g {\n  "o" = "a"\n}')).toEqual({
      msg: 'Expected a property or "}" but found a string',
      start: at(2, 2),
    });
    expect(parseError('generator g {\n  @@map("a")\n}')).toEqual({
      msg: 'Expected a property or "}" but found "@@"',
      start: at(2, 2),
    });
    expect(parseError('generator g {\n  o == "a"\n}')).toEqual({
      msg: 'Expected a value but found "="',
      start: at(2, 5),
    });
  });
});

describe("values", () => {
  it("reads strings, numbers and constants", () => {
    expect(value('"a b"')).toEqual({ kind: "string", value: "a b" });
    expect(value("3")).toEqual({ kind: "number", value: 3 });
    expect(value("-12")).toEqual({ kind: "number", value: -12 });
    expect(value("1.50")).toEqual({ kind: "number", value: 1.5, raw: "1.50" });
    expect(value("007")).toEqual({ kind: "number", value: 7, raw: "007" });
    expect(value("-0")).toEqual({ kind: "number", value: -0, raw: "-0" });
    expect(value("true")).toEqual({ kind: "constant", value: "true" });
    expect(value("a-1")).toEqual({ kind: "constant", value: "a-1" });
  });

  it("reads paths as the engine's atomic rule does", () => {
    for (const path of ["es.next", "a.", "a..b", "a.1", "a.1.5", "a.b-c.d"])
      expect(value(path)).toEqual({ kind: "constant", value: path });
  });

  it("takes no space inside a path and no negative part", () => {
    expect(parseError(valueDoc("a . b"))).toEqual({ msg: 'Expected a new line but found "."', start: at(2, 8) });
    expect(parseError(valueDoc("a. b"))).toEqual({ msg: 'Expected a new line but found "b"', start: at(2, 9) });
    expect(parseError(valueDoc("a.-1"))).toEqual({ msg: 'Expected a new line but found "-1"', start: at(2, 8) });
  });

  it("rejects a digit-led word as a value, as the engine reads a number first", () => {
    for (const word of ["1abc", "1-2", "1e3"])
      expect(parseError(valueDoc(word))).toEqual({ msg: `Expected a value but found "${word}"`, start: at(2, 6) });
  });

  it("rejects number forms the engine doesn't read", () => {
    expect(parseError(valueDoc("1.5.6"))).toEqual({ msg: 'Expected a new line but found "."', start: at(2, 9) });
    expect(parseError(valueDoc(".5")).msg).toBe('Expected a value but found "."');
    expect(parseError(valueDoc("5.")).msg).toBe('Expected a new line but found "."');
  });

  it("reads arrays, nested and empty, with no trailing comma", () => {
    expect(value('[["a"], [], 1]')).toEqual({
      kind: "array",
      items: [
        { kind: "array", items: [{ kind: "string", value: "a" }] },
        { kind: "array", items: [] },
        { kind: "number", value: 1 },
      ],
    });
    expect(parseError(valueDoc('["a",]'))).toEqual({ msg: 'Expected a value but found "]"', start: at(2, 11) });
    expect(parseError(valueDoc('["a" "b"]'))).toEqual({
      msg: 'Expected "," or "]" but found a string',
      start: at(2, 11),
    });
  });

  it("reads calls: positional, named and empty-named arguments, and a trailing comma", () => {
    expect(value('f("a", b: 1, c:, d.e(),)')).toEqual({
      kind: "function",
      name: "f",
      args: [
        { name: null, value: { kind: "string", value: "a" } },
        { name: name("b"), value: { kind: "number", value: 1 } },
        { name: name("c"), value: null },
        { name: null, value: { kind: "function", name: "d.e", args: [] } },
      ],
    });
    expect(value("f(,)")).toEqual({ kind: "function", name: "f", args: [] });
    expect(value('env ("A")')).toEqual({
      kind: "function",
      name: "env",
      args: [{ name: null, value: { kind: "string", value: "A" } }],
    });
    expect(parseError(valueDoc("f(:)"))).toEqual({ msg: 'Expected an argument or ")" but found ":"', start: at(2, 8) });
    expect(parseError(valueDoc("f(a b)"))).toEqual({ msg: 'Expected "," or ")" but found "b"', start: at(2, 10) });
  });

  it("reads objects, which Prisma 7's engine accepts (and 6's rejects)", () => {
    expect(value('{ a: 1, b: "x" }')).toEqual({
      kind: "object",
      members: [
        { name: name("a"), value: { kind: "number", value: 1 } },
        { name: name("b"), value: { kind: "string", value: "x" } },
      ],
    });
    expect(value("{}")).toEqual({ kind: "object", members: [] });
    expect(parseError(valueDoc("{ a }"))).toEqual({ msg: 'Expected ":" but found "}"', start: at(2, 10) });
  });
});

describe("the line rules", () => {
  it("1. reports text after `{` other than one comment (D-1: the engine drops it silently)", () => {
    expect(parseError('generator g { provider = "x"\n}')).toEqual({
      msg: 'Expected a new line after "{" but found "provider"',
      start: at(1, 14),
    });
    // The `}` is swallowed with the rest of the line, as the engine's is: the block is then unclosed.
    expect(diagnosed("generator g {}")).toEqual([
      { msg: 'Expected "}" to close this block but found the end of input', start: at(1, 12) },
      { msg: 'Expected a new line after "{" but found "}"', start: at(1, 13) },
    ]);
    expect(parseError("generator g { /* a */ // b\n}")).toEqual({
      msg: 'Expected a new line after "{" but found a comment',
      start: at(1, 22),
    });
    expect(only("generator g { /* a */\n}", "generator").comment).toEqual(comment(" a ", { block: true }));
  });

  it("1. reports a block comment after `{` that runs onto the next line, at its first line break (D-2)", () => {
    expect(parseError("generator g { /* a\n b */\n}")).toEqual({
      msg: 'Expected the comment after "{" to end on its line',
      start: at(2, 0),
    });
  });

  it("1. reports it at the comment's first line break, as the engines count lines (by `\\n` only)", () => {
    // With lone `\r` line ends the engines report line 1, and so do we, just after the `\r`.
    expect(parseError('generator a { /* c\r */\r  provider = "x"\r}\r')).toEqual({
      msg: 'Expected the comment after "{" to end on its line',
      start: at(1, 19),
    });
  });

  it("1. reports one even when its rest reads as valid lines, which the engines accept (D-2)", () => {
    expect(parseError('generator g { /* a\n  provider = "x" // */\n}\n')).toEqual({
      msg: 'Expected the comment after "{" to end on its line',
      start: at(2, 0),
    });
  });

  it("1. reports a block comment that runs on from the `{` line after other text there, on its next line", () => {
    // The engines drop the `{` line up to its first line break, inside the comment, and reject the next.
    for (const text of ['generator g { x /* c\n */\n  o = "a"\n}', 'generator g { /* a */ /* c\n */\n  o = "a"\n}'])
      expect(parseError(text)).toEqual({ msg: 'Expected the comment after "{" to end on its line', start: at(2, 0) });
  });

  it("1. reports a lexer error after `{` as text after `{` (D-1), which the engines drop with the line", () => {
    expect(parseError('generator g { "abc\n  o = "a"\n}')).toEqual({
      msg: 'Expected a new line after "{" but found text that isn\'t valid PSL (Unterminated string)',
      start: at(1, 14),
    });
  });

  it("2. closes a body only with a `}` that starts a line", () => {
    expect(diagnosed('generator g {\n  o = "x" }\n')).toEqual([
      { msg: 'Expected "}" to close this block but found the end of input', start: at(1, 12) },
      { msg: 'Expected a new line but found "}"', start: at(2, 10) },
    ]);
    expect(members('generator g {\n  o = "x"\n  /* c */ }')).toHaveLength(1);
  });

  it("2. goes on after `}` on the same line, as the engine does", () => {
    expect(members('generator a {\n} generator b {\n  p = "x"\n} // done').map((m) => m.type)).toEqual([
      "generator",
      "generator",
      "comment",
    ]);
    expect(parseError("generator a {\n} x")).toEqual({
      msg: 'Expected "datasource", "generator", "model", "enum", "type" or "view" but found "x"',
      start: at(2, 2),
    });
    expect(parseError("generator a {\n} }").start).toEqual(at(2, 2));
  });

  it("3. allows no line break inside `( )`, `[ ]` or `{ }`", () => {
    expect(parseError(valueDoc('["a",\n"b"]'))).toEqual({
      msg: "Expected a value but found a new line",
      start: at(2, 11),
    });
    expect(parseError(valueDoc('["a"\n]'))).toEqual({
      msg: 'Expected "," or "]" but found a new line',
      start: at(2, 10),
    });
    expect(parseError(valueDoc("env(\n)"))).toEqual({
      msg: 'Expected an argument or ")" but found a new line',
      start: at(2, 10),
    });
    expect(parseError(valueDoc("{ a: 1\n}"))).toEqual({
      msg: 'Expected "," or "}" but found a new line',
      start: at(2, 12),
    });
  });

  it("4. reports a member after a trailing comment that runs onto the next line, on the comment's line", () => {
    // The engines reject the comment's first line (and the next): the first error is on that line.
    expect(parseError("generator g {\n  o = 1 /* c\n d */ p = 2\n}")).toEqual({
      msg: 'Expected a new line but found "p"',
      start: at(2, 8),
    });
  });

  it("4. reads one member per line", () => {
    expect(parseError('generator g {\n  o = "a" p = "b"\n}')).toEqual({
      msg: 'Expected a new line but found "p"',
      start: at(2, 10),
    });
    expect(parseError('generator g {\n  o = "a" /* x */ // y\n}')).toEqual({
      msg: "Expected a new line but found a comment",
      start: at(2, 18),
    });
  });
});

describe("comments", () => {
  it("keeps comments in every place PSL allows them", () => {
    const doc = members(
      [
        "// top",
        "/* a",
        "   b */",
        "/* before */ generator g { // after brace",
        "  // inside",
        '  /* before a property */ o = "x" /// trailing doc',
        '  p = "y" /* trailing block',
        "  still trailing */",
        "} /* after close */ // and another",
      ].join("\n"),
    );
    expect(doc).toEqual([
      comment(" top"),
      comment(" a\n   b ", { block: true }),
      comment(" before ", { block: true }),
      {
        type: "generator",
        name: name("g"),
        documentation: [],
        comment: comment(" after brace"),
        members: [
          comment(" inside"),
          comment(" before a property ", { block: true }),
          {
            type: "property",
            name: name("o"),
            value: { kind: "string", value: "x" },
            documentation: [],
            comment: comment(" trailing doc", { doc: true }),
          },
          {
            type: "property",
            name: name("p"),
            value: { kind: "string", value: "y" },
            documentation: [],
            comment: comment(" trailing block\n  still trailing ", { block: true }),
          },
        ],
      },
      comment(" after close ", { block: true }),
      comment(" and another"),
    ]);
  });

  it("attaches a `///` run on the lines directly above to a block or a property", () => {
    const [block] = members('/// a\n///b\ngenerator g {\n  /// c\n  o = "x"\n}');
    expect(block).toMatchObject({
      documentation: [comment(" a", { doc: true }), comment("b", { doc: true })],
      members: [{ type: "property", documentation: [comment(" c", { doc: true })] }],
    });
  });

  it("leaves a `///` run that a blank line or another comment separates as comment members", () => {
    expect(members("/// a\n\ngenerator g {\n}")).toMatchObject([comment(" a", { doc: true }), { documentation: [] }]);
    expect(members("/// a\n// b\ngenerator g {\n}")).toMatchObject([
      comment(" a", { doc: true }),
      comment(" b"),
      { documentation: [] },
    ]);
    expect(members("/// a\n/* b */ generator g {\n}")).toMatchObject([
      comment(" a", { doc: true }),
      comment(" b ", { block: true }),
      { documentation: [] },
    ]);
    expect(members("generator g {\n  /// a\n}")[0]).toMatchObject({ members: [comment(" a", { doc: true })] });
  });

  it("attaches no `///` that shares its line with something before it", () => {
    expect(members("generator a {\n} /// d\ngenerator b {\n}")).toMatchObject([
      { type: "generator" },
      comment(" d", { doc: true }),
      { type: "generator", documentation: [] },
    ]);
    expect(members('generator g {\n  /* c */ /// d\n  o = "x"\n}')[0]).toMatchObject({
      members: [comment(" c ", { block: true }), comment(" d", { doc: true }), { documentation: [] }],
    });
    expect(members("/// a\n/* c */ /// d\ngenerator g {\n}")).toMatchObject([
      comment(" a", { doc: true }),
      comment(" c ", { block: true }),
      comment(" d", { doc: true }),
      { documentation: [] },
    ]);
  });

  it("attaches documentation the same way with lone `\\r` line ends, whose rows don't advance", () => {
    const [block] = members('/// a\r/// b\rgenerator g {\r  /// c\r  o = "x"\r}');
    expect(block).toMatchObject({
      documentation: [comment(" a", { doc: true }), comment(" b", { doc: true })],
      members: [{ type: "property", documentation: [comment(" c", { doc: true })] }],
    });
  });

  it("rejects a comment inside a property", () => {
    expect(parseError('generator g {\n  o /* x */ = "a"\n}')).toEqual({
      msg: 'Expected "=" but found a comment',
      start: at(2, 4),
    });
  });
});

describe("line ends and whitespace", () => {
  it("reads CRLF files as LF ones", () => {
    const crlf = 'datasource db {\r\n  provider = "x" // c\r\n}\r\n';
    expect(members(crlf)).toEqual(members(crlf.replace(/\r\n/g, "\n")));
  });

  it("reads a lone `\\r` as a line end, as the engine does", () => {
    expect(members('generator a {\r  provider = "x"\r}')).toEqual(members('generator a {\n  provider = "x"\n}'));
  });

  it("takes tabs and Unicode spaces between tokens", () => {
    expect(only('generator\tg\u00a0{\n\tprovider\u3000=\t"x"\n}', "generator").members).toHaveLength(1);
  });
});

describe("keywords stay usable as names", () => {
  it.each(["datasource", "generator", "model", "enum", "type", "view"])("keeps %s usable as a name", (word) => {
    expect(only(`generator ${word} {\n  ${word} = "x"\n}`, "generator")).toMatchObject({
      name: name(word),
      members: [{ name: name(word) }],
    });
    expect(only(`datasource ${word} {\n}`, "datasource").name).toEqual(name(word));
    expect(value(word)).toEqual({ kind: "constant", value: word });
  });
});
