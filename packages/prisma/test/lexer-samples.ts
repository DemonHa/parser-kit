// The inputs `lexer.test.ts` lexes, so the lexer differential (`lexer-reference.test.ts`) compares
// the current core with core 0.3.1 on each, errors included. A new lexer test adds its input here.

export const LEXER_SAMPLES: readonly string[] = [
  // words and numbers
  "my-field 1abc a-1 -1 1.5",
  "123 007 -1.25 1. 1.5.6",
  "123abc 1e3 1-2 a_b-c",
  "ключ naïve 𝒜b",
  "_a",
  "\u0301a",
  "a\u0661",
  "- 1",
  "+1",
  "-1abc",
  // strings
  String.raw`"a\"b\\c\/d\b\f\n\r\t"`,
  String.raw`"\u00e9\ud83d\ude00"`,
  'x = "ab"',
  String.raw`"a\qb"`,
  String.raw`"\'"`,
  String.raw`"\0"`,
  '"a\\\nb"',
  String.raw`"\u00e"`,
  String.raw`"\ud83d"`,
  String.raw`"\ude00\ud83d"`,
  String.raw`"\q" x`,
  '"a\tb"',
  '"a\u0000b"',
  '"a\u007fb"',
  '"abc\nx',
  '"abc\r\nx',
  '"abc',
  // comments
  "/// doc\n// plain\n//// four",
  "/* a\n b */ x",
  "/**/",
  "/* a\nb",
  "x /* a\nb",
  "// a\r\nx",
  "a / b",
  // punctuation, whitespace and line ends
  "{}()[],:=?.@@@",
  "a\nb\r\nc\rd",
  "a\tb\u00a0c\u3000d",
  "a\fb",
  "\ufeffa",
  "a ! # ' ` ; * < $",
];
