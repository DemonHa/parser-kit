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
  { name: "field with a colon", text: "model A {\n  id: Int @id\n}\n" },
  { name: "field with !", text: "model A {\n  id Int! @id\n}\n" },
  { name: "legacy list type", text: "model A {\n  id Int @id\n  b [Int]\n}\n" },
  { name: "field with no type", text: "model A {\n  id Int @id\n  b @unique\n}\n" },
  { name: "space inside []", text: "model A {\n  id Int @id\n  b Int[ ]\n}\n" },
  { name: "? before []", text: "model A {\n  id Int @id\n  b Int?[]\n}\n" },
  { name: "spaced Unsupported", text: 'model A {\n  id Int @id\n  b Unsupported ("x")\n}\n' },
  { name: "Unsupported with a number", text: "model A {\n  id Int @id\n  b Unsupported(1)\n}\n" },
  { name: "path as a type", text: "model A {\n  id Int @id\n  b db.String\n}\n" },
  { name: "two fields on a line", text: "model A {\n  id Int @id b Int\n}\n" },
  { name: "block attribute after a field", text: 'model A {\n  id Int @id @@map("x")\n}\n' },
  { name: "field attribute alone", text: 'model A {\n  id Int @id\n  @map("x")\n}\n' },
  { name: "empty block attribute", text: "model A {\n  id Int @id\n  @@\n}\n" },
  { name: "spaced attribute path", text: "model A {\n  b String @db. VarChar(2)\n}\n" },
  { name: "attribute arguments across lines", text: "model A {\n  id Int @id @default(\n  1)\n}\n" },
  { name: "comment before an attribute", text: "model A {\n  id Int /* c */ @id\n}\n" },
  { name: "type alias", text: "type A = String\nmodel B {\n  id Int @id\n}\n" },
  { name: "field after { in a model", text: "model A { id Int @id\n}\n" },
  { name: "} after a field", text: "model A {\n  id Int @id }\n" },
  { name: "unclosed model", text: "model A {\n  id Int @id\n" },
  {
    name: "failed model header with keyword-named fields",
    text: "model A B {\n  id Int @id\n  type String\n  model String\n  view String\n}\nmodel C {\n  id Int @id\n}\n",
  },
  { name: "two enum values on a line", text: "enum E {\n  A B\n}\n" },
  { name: "typed enum value", text: "enum E {\n  A Int\n}\n" },
  { name: "block attribute after an enum value", text: 'enum E {\n  A @@map("x")\n}\n' },
  { name: "string enum value", text: 'enum E {\n  "A"\n}\n' },
  { name: "stray }", text: "}\n" },
  { name: "junk line", text: 'foo bar\ngenerator g {\n  p = "x"\n}\n' },
  { name: "byte order mark", text: '\ufeffgenerator g {\n  p = "x"\n}\n' },
  { name: "form feed", text: 'generator g {\n\f p = "x"\n}\n' },
  { name: "underscore-led name", text: 'generator _g {\n  p = "x"\n}\n' },
  { name: "comment inside a property", text: 'generator g {\n  o /* x */ = "a"\n}\n' },
];

/** A malformed schema folder: its files, in order. */
export interface SampleSet {
  name: string;
  files: readonly { path: string; text: string }[];
}

/** Malformed schema folders for the parity harness (parity.files.golden.json). Each must stay malformed. */
export const MALFORMED_SETS: readonly SampleSet[] = [
  {
    name: "folder: errors in two files",
    files: [
      { path: "b.prisma", text: "model B {\n  id Int @id\n  bad bad bad\n}\n" },
      { path: "a.prisma", text: 'datasource db {\n  provider = "sqlite"\n}\nfoo\n' },
    ],
  },
  {
    name: "folder: a block left open at a file's end",
    files: [
      { path: "a.prisma", text: "model A {\n  id Int @id\n" },
      { path: "b.prisma", text: "}\nmodel B {\n  id Int @id\n}\n" },
    ],
  },
  {
    name: "folder: an empty file and an error after it",
    files: [
      { path: "empty.prisma", text: "" },
      { path: "a.prisma", text: "enum E {\n  A B\n}\n" },
    ],
  },
];
