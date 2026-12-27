// MySQL sources the lexer tests read, and the lexer differential against the
// published @parser-kit/core runs (`lexer-reference.test.ts`). Later slices
// add their corpora here.

export const LEXER_CASES: string[] = [
  // Versioned comments.
  "/*!40101 SET x=1 */",
  "/*!080034 SET x=1 */",
  "/*!123 x */",
  "/*! x */",
  "/*!1234567 x */",
  "/*!40101 a /*!50000 b */ c */",
  "/*!40101 a /* c */ b */",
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
  "select 1, 1.5, 1., .5, 1e3, 1.5E-3, 1e+3, 0x1F, 0b101",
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
];
