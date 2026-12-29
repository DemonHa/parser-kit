// SQLite scripts for the script printer (script-print.test.ts), `format`
// (format.test.ts) and the parity goldens (expression-print.test.ts):
// statements and the sqlite3 CLI's dot-command and `#` lines, comments in every
// place `format` has to handle, and the dump fixtures.

import { readdirSync, readFileSync } from "node:fs";

/** Scripts pinned in the family golden `stringify.sqlite.script.golden.sql`. */
export const PRINTER_CASES: readonly string[] = [
  "select 1;\n.mode csv\nselect 2;",
  ".headers on\n.mode column\nselect * from t;\n.quit",
  "PRAGMA foreign_keys=OFF;\nBEGIN TRANSACTION;\nCREATE TABLE t(a, b);\nINSERT INTO t VALUES(1,'x');\nCOMMIT;",
  "create trigger tr after insert on t begin insert into log values (new.a); select 1; end;\n.print done",
  ".print it's\n.shell echo \"x\nselect 1.5;",
  ".x",
];

/** Scripts whose comments sit everywhere `format` has to handle. */
export const COMMENT_CASES: readonly string[] = [
  // Leading, trailing, between statements, end of file.
  "-- leading\nselect 1; -- trailing\n/* between */\nselect 2;\n-- end",
  "/* a */ /* b */ select 1; /* c */ /* d */ -- e\n\n\n-- after a blank run\nselect 2",
  // Inside statements.
  "select a, -- first\n  b /* second */, c\nfrom t -- the table\nwhere x = 1 /* cond */\norder by a; -- done",
  "insert into t (a, /* col */ b) values (1, -- one\n 2) returning *;",
  "create table t (\n  id integer primary key, -- the key\n  /* name */ name text not null\n) strict;",
  // A trigger's body: its `;`s don't end it.
  "-- before\ncreate trigger tr after insert on t begin -- open\n  select 1; /* step */\n  delete from log; -- last\nend; -- trailing\n-- next\nselect 1;",
  // The CLI's lines: dot-commands, `#` lines, around comments.
  "-- setup\n.mode csv\n#a CLI comment\n/* block */\n.headers on -- not a comment: part of the dot-command\nselect 1; -- trailing\n.print done",
  "select 1;\n\n#one\n\n#two\n.print x\n\n\nselect 2;",
  "#only CLI comments\n#here",
  // Things that look like comments and aren't.
  "select '--' as a, '/*' as b, \"--x\" as c, [/*] as d; -- real",
  "select 'a\n.print not a dot-command\n#nor a comment';",
  // Line endings: CRLF, a bare CR, and a comment at the very end with no newline.
  "-- crlf\r\nselect 1; -- t\r\n/* a\r\n b */\r\n.mode csv\r\n#c\r\nselect 2;\r\n-- end",
  "select 1; /* bare\rcr */ select 2;",
  "select 1; /* no newline at the end */",
  "select 1; -- no newline at the end",
  // An unterminated block comment runs to the end.
  "select 1; /* open to the end",
];

const DUMPS_DIR = new URL("./fixtures/dump/", import.meta.url);

/** The dump fixtures, by file name: the real sqlite3 3.55 CLI's `.dump` of each source in `fixtures/dump/sources/`. */
export const DUMP_FILES: readonly string[] = readdirSync(DUMPS_DIR)
  .filter((file) => file.endsWith(".sql"))
  .sort();

/** The dump fixtures' texts, in `DUMP_FILES` order. */
export const DUMPS: readonly string[] = DUMP_FILES.map((file) => readFileSync(new URL(file, DUMPS_DIR), "utf8"));

/** Scripts with errors, for the parity diagnostics: each failed statement's error and the items around it. */
export const MALFORMED_SCRIPTS: readonly string[] = [
  "select 1 from; select 2;",
  "select 1;\nselect ^;\nselect 2;",
  "create trigger tr after insert on t begin select 1 from; select 9; end; select 2;",
  "create temp temp trigger x; select 1; end; select 2;",
  "select , ?0x; select 2;",
  "select (;\n.print x\nselect 2;",
  "select from $a(;) x; select 2;",
  "select 1\n.print x\nselect 2;",
  "select 1; select 2 from",
  "^",
];

/** Every script above. */
export const SCRIPTS: readonly string[] = [...PRINTER_CASES, ...COMMENT_CASES];
