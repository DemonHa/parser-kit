// MySQL sources the lexer differential runs against the published
// @parser-kit/core (`lexer-reference.test.ts`), under every pair of lexing
// flags: the forms `lexer.test.ts` covers, valid and not (an error is compared
// too). Later slices add their corpora here.

export const LEXER_CASES: string[] = [
  // Operators.
  "!!1 ! !1 !!!1 1 !!= 2 1 != 2",
  // Versioned comments.
  "/*!40101 SET x=1 */",
  "/*!080034 SET x=1 */",
  "/*!123 x */",
  "/*! x */",
  "/*!1234567 x */",
  "/*!40101 a /*!50000 b */ c */",
  "/*!40101 a /* c */ b */",
  "/*! a /*! b */",
  "/*!40101 a /*!123 4 */",
  "/*!40101 a /*!99999 b */ FROM t",
  "CREATE DATABASE /*!32312 IF NOT EXISTS*/ `d` /*!40100 DEFAULT CHARACTER SET utf8mb4 */",
  // Comments.
  "select /*+ BKA(t) */ 1",
  "select 1 /* x */ + 2",
  "select 1 # rest\n, 2",
  "select 1 -- rest\n, 2",
  "select 1--2",
  "select --x",
  "select 1 --\ty",
  // Strings.
  "select 'it''s', 'it\\'s', \"dq\"\"x\", 'a\\nb\\%\\_\\q'",
  "select 'a' 'b', 'a'\n  'c', N'a' 'b'",
  "select X'41' '42', b'1' '0', 'a' N'b', 'a' _utf8mb4'b'",
  "select _utf8mb4'x', _binary X'41', n'nat', x'4142', B'101'",
  // Numbers and names.
  "select 1, 1.5, 1., .5, 1e3, 1.5E-3, 1e+3, 1e-3, 1.e3, 1.e+3, 0x1F, 0b101",
  "select 1e, 1ea, 0X01, 0xg, 1abc, 123abc",
  "select t.1col, t.123, t.1e3, t. 1e3, (a).5",
  "select .5, a and .5",
  // Variables.
  "select @a, @a.b, @'q x', @\"d\", @`b`, @127.0.0.1",
  "select @@x, @@global.validate_password.policy, @@session.sql_mode, @@`sql_mode`",
  "create user root@localhost, 'u'@'h', 'u'@127.0.0.1",
  // Quoted names.
  "select `a``b`, `select`, `` from t",
  // Operators and punctuation.
  "select a <=> b, c := 1, j->>'$.a', j->'$', a && b || c, a != b, a <> b, a << 2 >> 1, ~a ^ b & c | d, !a, 5 % 2",
  "lbl: begin end lbl; select {oj t}, ?, ?",
  "SELECT MyCol FROM MyTable WHERE Id = 1",
  // Edge forms and errors.
  "select 1e3abc, 1.5abc, t .5, t.x'41', @ x, café",
  "select @'a\\'b', @@global.`sql_mode`, 1 --\x7fy",
  "/*!40101 /*+ h */ a */",
  "/*!40101 a -- x */ b",
  "select 'abc",
  "select x'1'",
  "select b'2'",
  "select x'zz'",
  "select `a\u0000b`",
  "select a😀b",
  'select "a""b", \'a\\n\'',
  // Forms the later review rounds pinned: dots touching quoted names and
  // literals, the trivia that breaks adjacency, and each error on its own
  // (lexing stops at the first).
  "select `t`.5, `t`.1col, 1 .x'41', t.n'a', 1e3.5, 0x1.5",
  "select \"t\".5, `t`.x, `t`.`x`, t .x'41'",
  "/*!40101SET x=1*/",
  "select 1 -- a\rb",
  "select 'a' /* c */ 'b'",
  "select @@SESSION.`x``y`",
  "select 1.5e",
  "select .5e",
  "select 1.ea",
  "select 1.5E-",
  "select 1.5e+x",
  "select @'x",
  "select `a\u0000`",
  "select X'4",
  "select b'1",
  "select N'a",
  "select 'a\\",
  "select 1 /* x",
  "select /*+ x",
  "select `ab",
  "select `a😀`",
  'select "ab',
  "/*!40101 a -- x\n */ b",
  "/*!40101 x",
];
