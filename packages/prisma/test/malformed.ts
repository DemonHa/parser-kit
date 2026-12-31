// Malformed inputs for the parity harness: what `diagnose` reports and recovers from each is pinned in
// parity.diagnostics.golden.json. Each is named, and every one must stay malformed.

export interface Sample {
  name: string;
  text: string;
}

export const MALFORMED: readonly Sample[] = [
  { name: "text after {", text: 'generator g { provider = "x"\n}\n' },
  { name: "{} on one line", text: "generator g {}\n" },
  { name: "two comments after {", text: "generator g { /* a */ // b\n}\n" },
  { name: "multi-line comment after {", text: 'generator g { /* a\n b */\n  p = "x"\n}\n' },
  { name: "} after a property", text: 'generator g {\n  p = "x" }\n' },
  { name: "} then text", text: "generator a {\n} x\n" },
  { name: "} }", text: "generator a {\n} }\n" },
  { name: "two properties on a line", text: 'generator g {\n  o = "a" p = "b"\n}\n' },
  { name: "two trailing comments", text: 'generator g {\n  o = "a" /* x */ // y\n}\n' },
  { name: "array across lines", text: 'generator g {\n  o = ["a",\n  "b"]\n}\n' },
  { name: "call across lines", text: 'generator g {\n  o = env(\n  "A")\n}\n' },
  { name: "trailing comma in an array", text: 'generator g {\n  o = ["a",]\n}\n' },
  { name: "missing =", text: 'generator g {\n  o "a"\n}\n' },
  { name: "colon instead of =", text: 'generator g {\n  o: "a"\n}\n' },
  { name: "string key", text: 'generator g {\n  "o" = "a"\n}\n' },
  { name: "attribute in a config block", text: 'generator g {\n  @@map("a")\n}\n' },
  { name: "digit-led value", text: "generator g {\n  o = 1abc\n}\n" },
  { name: "spaced path", text: "generator g {\n  o = a . b\n}\n" },
  { name: "spaced sign", text: "generator g {\n  o = - 1\n}\n" },
  { name: "exponent", text: "generator g {\n  o = 1e3\n}\n" },
  { name: "unknown escape", text: 'generator g {\n  o = "a\\qb"\n}\n' },
  { name: "bad unicode escape", text: 'generator g {\n  o = "\\u00e"\n}\n' },
  { name: "lone surrogate", text: 'generator g {\n  o = "\\ud83d"\n}\n' },
  { name: "raw tab in a string", text: 'generator g {\n  o = "a\tb"\n}\n' },
  { name: "unterminated string", text: 'generator g {\n  o = "abc\n  p = 1\n}\n' },
  { name: "unterminated block comment", text: 'generator g {\n  o = "a" /* x\n}\n' },
  { name: "unclosed block", text: 'generator g {\n  p = "x"\n' },
  { name: "unclosed block with a bad line", text: 'generator g {\n  p "x"\n  q = 1\n' },
  {
    name: "block swallowed by an unclosed one",
    text: 'datasource db {\n  provider = "x"\ngenerator client {\n  provider = "y"\n}\n',
  },
  { name: "no name", text: 'generator {\n  provider = "x"\n}\n' },
  { name: "two names", text: 'generator a b {\n  provider = "x"\n}\n' },
  { name: "brace on the next line", text: 'generator client\n{\n  provider = "x"\n}\n' },
  { name: "keyword case", text: 'Generator client {\n  provider = "x"\n}\n' },
  { name: "unknown block", text: "foo {\n  a = 1\n}\ngenerator g {\n}\n" },
  { name: "model, for now", text: "model A {\n  id Int @id\n}\n" },
  { name: "stray }", text: "}\n" },
  { name: "junk line", text: 'foo bar\ngenerator g {\n  p = "x"\n}\n' },
  { name: "byte order mark", text: '\ufeffgenerator g {\n  p = "x"\n}\n' },
  { name: "form feed", text: 'generator g {\n\f p = "x"\n}\n' },
  { name: "underscore-led name", text: 'generator _g {\n  p = "x"\n}\n' },
  { name: "comment inside a property", text: 'generator g {\n  o /* x */ = "a"\n}\n' },
];
