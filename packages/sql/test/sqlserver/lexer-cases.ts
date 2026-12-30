// SQL Server sources the lexer differential runs against the published
// @parser-kit/core (`lexer-reference.test.ts`), under both QUOTED_IDENTIFIER
// settings, with and without the GO reader: the forms `lexer.test.ts` covers,
// valid and not (an error is compared too). Later slices add their corpora here.

export const LEXER_CASES: string[] = [
  // Names and variables.
  "select a$b#c, éß, 名前, _x, #t, ##g, #, @a, @, @@ROWCOUNT, a@b",
  "select @a.b, #t.c, dbo.#t, a'x', x[y], a£1, a¢",
  "select e\u0301x from t",
  "select a😀b",
  `select ${"a".repeat(129)} from t`,
  `select #${"t".repeat(116)}`,
  // Quoted names and strings.
  "select [a]]b], [select], [1e3], [1a], [a.b c], [a'b\"c]",
  'select "a""b", "", [x]',
  "select []",
  "select [ab",
  'select "ab',
  "select 'it''s', '', N'a', n'a', N 'a', N'x'N, Nx",
  "select 'abc",
  // Line continuations.
  "select 'ab\\\ncd', N'ab\\\r\ncd', [ab\\\ncd], \"ab\\\ncd\"",
  "select 'a\\b', 'a\\\\\nb', 'a\\\rb'",
  "select [\\\n]",
  // Numbers, binary, money and $ words.
  "select 1, 1.5, 5., .5, 1e3, 1E-3, 1e+3, 1.5e3, 1e, 1e+, 1else, 1a, 1.2.3, t.c",
  "select 0x, 0x1, 0x1F, 0X1F, 0xZZ, 0x1g, 0x1N'a'",
  "select $1.50, $ 5, $-5, $ -5, $+5, $.5, $5., $\t5, $, £, $ x, $-x, $\n5, $1e3, ¢2, ₱3",
  "select ₹1",
  "select $action, $IDENTITY, $PARTITION.pf(1), $foo, $a$b, $_x, £abc",
  // Comments.
  "select a -- x\nb",
  "select a -- x\r\nb -- y\rc",
  "select a /* x /* y */ z */ b, a/b",
  "select a /* x /* y */",
  // Operators and punctuation.
  "select a!<b, a !> b, a != b, a <> b, a <= b, a >= b, a << 1, a >> 1, a || b, geography::Point(1, 2)",
  "set @a += 1; set @a -= 1; set @a *= 2; set @a /= 2; set @a %= 2; set @a &= 1; set @a ^= 1; set @a |= 1",
  "select ~a & b | c ^ d % e * f / g, {fn now()}; lbl: goto lbl",
  "select ?",
  "select !a",
  "select a\u00a0b",
  // GO lines (separators in the script lexers, names elsewhere).
  "select 1\nGO\nselect 2\n  go  \n\tGo 3\ngO",
  "GO -- c\nGO 2 -- d\nGO--c",
  "-- c\nGO\nGO\r\nGO 2\r\nGO",
  "SELECT 1 GO\n/* a\n*/ GO\n/* a */ GO\nGO;\nGO:\nGO /* x */\nGO(2)",
  "GOTO x\nGOx\nGO2\nGO 2x",
  // Labels (T9): a bare name touching a single `:`.
  "lbl: GOTO lbl\nGO:\n#t: a1$#@: x::y [q]: z : @v: a.b:1 LBL:",
  "select 'a\nGO\nb', [a\nGO\nb], \"a\nGO\nb\"\n/*\nGO\n*/\n/* /* */\nGO\n*/",
];
