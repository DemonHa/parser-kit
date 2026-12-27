import type { FormatOptions } from "../src/postgres/index";
import * as h from "./harness/format";
import { PLAIN, pg } from "./postgres-adapter";
import { DUMP_FILES } from "./sources";

// Shared by `format.test.ts`, the libpg_query differential and the property
// tests (`property.test.ts`): comment-heavy sources, a way to put comments
// between every pair of tokens of a corpus source, the comments a script holds
// as `format` must keep them, the token types a comment may go before
// (`PLAIN`), and `format`'s check itself (`LAYOUTS`, `tree`, `problem`). The
// helpers are `harness/format.ts`'s, bound to PostgreSQL (`postgres-adapter.ts`).

/** Sources whose comments sit everywhere `format` has to handle. */
export const COMMENT_CASES: string[] = [
  // Leading, trailing, between statements, end of file.
  "-- leading\nSELECT 1; -- trailing\n/* between */\nSELECT 2;\n-- end",
  "/* a */ /* b */ SELECT 1; /* c */ /* d */ -- e\n\n\n-- after a blank run\nSELECT 2",
  // Inside statements: between clauses and list items, and every other gap.
  "SELECT a, -- first\n  b /* second */, c\nFROM t -- the table\nWHERE x = 1 /* cond */\nORDER BY a; -- done",
  "INSERT INTO t (a, /* col */ b) VALUES (1, -- one\n 2) RETURNING *;",
  // A rule's action list: its inner `;`s don't end the rule.
  "-- before\nCREATE RULE r AS ON INSERT TO t DO ALSO (NOTIFY a; /* inner */ NOTIFY b); -- trailing\n-- next\nSELECT 1;",
  "UPDATE t SET a = 1, /* x */ b = 2 WHERE c; DELETE FROM t /* all */;",
  "WITH /* cte */ q AS (SELECT 1 -- inner\n) SELECT * FROM q;",
  "CREATE TABLE t (\n  id int PRIMARY KEY, -- the key\n  /* name */ name text NOT NULL\n);",
  // A comment between a prefix operator and its operand, and next to operators.
  "SELECT - /* neg */ 1, - -- line\n -1, @ /* abs */ -2, 1 - /* x */ -1, NOT /* n */ true;",
  "SELECT a--b\n, c/*d*/-e FROM t;",
  // Things that look like comments and aren't.
  "SELECT '--' AS a, '/*' AS b, E'/* \\' --' AS c, $$ -- $$ AS d, $t$ /* x */ $t$ AS e, \"--x\" AS f; -- real",
  "CREATE FUNCTION f() RETURNS int LANGUAGE sql AS $$ SELECT 1 -- inside\n /* body */ $$; -- after",
  "DO $$ BEGIN -- not a comment here\n PERFORM 1; END $$;",
  "SELECT U&'d!0061t!+000061' /* u */ UESCAPE /* v */ '!';",
  // A `--` comment inside a string continuation: one literal.
  "SELECT 'a' -- joins\n  'b' -- and again\n  'c';",
  // Nested block comments, and block comments over several lines.
  "/* outer /* inner */ still outer */ SELECT 1; /* one\n   two\n   three */\nSELECT /* x /* y */ z */ 2;",
  // Line endings: CRLF, and a comment at the very end with no newline.
  "-- crlf\r\nSELECT 1; -- t\r\n/* a\r\n b */\r\nSELECT 2;\r\n-- end",
  "SELECT 1; /* no newline at the end */",
  "SELECT 1 -- no newline at the end",
  // A bare CR ends a `--` comment and starts a new row: what follows must not join it.
  "SELECT 1; -- a\r/* b */\r-- c\rSELECT 2 -- d\r-- e\r;",
  // Bare-CR line endings throughout, as in an old Mac file.
  "-- mac\rSELECT 1; -- t\r/* a\r b */\r\rSELECT 2;\r\r\n-- end\r",
  "COPY t FROM stdin -- a\r-- b\r;\n1\n\\.\n",
  "COPY t FROM stdin\n; --a\rSELECT 1\n\\.\n",
  "COPY t FROM stdin /* x */\n-- y\n; -- z\r/* not a comment */\n1\n\\.\n",
  // psql meta-commands and COPY rows.
  "-- dump\n\\connect db\n/* before copy */\nCOPY t (a, b) FROM stdin; -- rows follow\n1\t-- not a comment\n2\t/* nor this */\n\\.\n\n-- after\n\\x\nSELECT 1;",
  "COPY t FROM stdin /* moved */; -- kept\n1\n\\.\n",
  "COPY t FROM stdin\n-- before the semicolon\n;\n1\n\\.\n",
  "SELECT 1; /* a */ \\connect db",
  // A \copy's rows: data, not comments, and the blank line after them kept.
  "\\copy t from stdin\n1\t-- not a comment\n\\.\n\n-- after\nSELECT 1;",
  // A BEGIN ATOMIC routine body with comments inside.
  "CREATE FUNCTION f() RETURNS int LANGUAGE sql BEGIN ATOMIC -- body\n SELECT 1; /* two */ SELECT 2; END; -- after",
  // Comments only, and nothing.
  "-- only a comment",
  "/* only */ /* comments */\n-- here",
  "",
  "  \n\t\n",
];

/** The pg_dump fixtures, whole. */
export const DUMPS = DUMP_FILES.map(({ text }) => text);

/** The text of every comment in a script, sorted, as `format` keeps it (see `harness/format.ts`). */
export const commentTexts = (text: string): string[] => h.commentTexts(pg, text);

export { PLAIN };

/** `sql` with a comment before every plain token, or null when it doesn't lex (see `harness/format.ts`). */
export const withComments = (sql: string): string | null => h.withComments(pg, sql);

/** The layouts `format` is checked at. */
export const LAYOUTS: FormatOptions[] = [
  {},
  { width: 80 },
  { width: 40 },
  { width: 1 },
  { width: 40, indent: "\t", keywordCase: "lower", identifierQuote: "always", strings: "escape" },
];

/** A script's tree, spans aside, as `format` must keep it. */
export const tree = (text: string) => h.tree(pg, text);

/** What is wrong with `format` on `text` at `options`, or undefined. */
export const problem = (text: string, options: FormatOptions): string | undefined => h.problem(pg, text, options);
