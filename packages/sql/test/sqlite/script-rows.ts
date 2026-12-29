// The SQLite oracle's `script` rows (L8): texts of several statements, which
// oracle.test.ts splits with SQLite 3.55 itself (from each statement's start,
// `sqlite3_prepare_v3`'s tail, or where it refuses the statement, the first `;`
// that `sqlite3_complete` completes the text at), then prepares each
// statement on both engines, and records `sqlite3_complete` for every prefix
// that ends at a `;` (3.55 only: sql.js 1.8.0 has no `sqlite3_complete`).
// acceptance.test.ts holds `complete()`, `scanScript` and the `script` root to
// those answers with no engine.
//
// They are plain SQL: the CLI's dot-command and `#` lines are no SQL, so their
// rows are in script.test.ts, probed on the 3.55 CLI. No row here gets an
// answer the parser doesn't mirror (`stopped`, `limit`), and DDL creates no
// fixture name.

export interface ScriptRow {
  script: string;
  note: string;
}

const row = (script: string, note: string): ScriptRow => ({ script, note });

export const SCRIPT_ROWS: readonly ScriptRow[] = [
  // --- Separators and empty statements.
  row("select 1; select 2;", "script: two statements"),
  row("select 1;select 2", "script: the last statement needs no `;`"),
  row(";;select 1;;;select 2;;", "script: empty statements"),
  row(";", "script: one empty statement"),
  row("", "script: nothing"),
  row("  \n\t ", "script: only whitespace"),
  row("select 1;\n\n\nselect 2;\n", "script: blank lines"),
  row("select 1;\r\nselect 2;\r\n", "script: CRLF"),
  row("select 1;\fselect 2;", "script: a form feed between"),
  row("select 1; \v select 2;", "script: a vertical tab inside whitespace"),
  // --- Quotes and comments holding `;`.
  row("select ';'; select 2;", "script: a `;` in a string"),
  row("select 'it''s;'; select 2;", "script: a `;` in a string with a doubled quote"),
  row('select 1 as ";"; select 2;', "script: a `;` in a double-quoted name"),
  row("select 1 as `;`; select 2;", "script: a `;` in a backquoted name"),
  row("select 1 as [;]; select 2;", "script: a `;` in a bracketed name"),
  row("select x';'", "script: a quote right after a name, unbalanced"),
  row("select 1 -- ;\n; select 2;", "script: a `;` in a line comment"),
  row("select 1 /* ; */; select 2;", "script: a `;` in a block comment"),
  row("-- leading\nselect 1; -- trailing\n/* between */ select 2; /* after */", "script: comments around statements"),
  row("select 1; -- no line break at the end", "script: a line comment at the very end"),
  row("select 1; /* open to the end", "script: an unterminated block comment at the end"),
  row("select 1; /* closed */", "script: a block comment at the very end"),
  row("select 1;\n-- only a comment after\n", "script: a comment-only tail"),
  row("select 1 /* a */ /* b */ ; select 2", "script: block comments before a `;`"),
  // --- Triggers: `;` END `;`.
  row("create trigger z1 after insert on t begin select 1; end; select 2;", "script: a trigger, then a statement"),
  row(
    "create trigger z2 after insert on t begin insert into log values (new.a); delete from log where x = 1; end;\nselect 2;",
    "script: a trigger of two steps",
  ),
  row(
    "create trigger z3 after insert on t begin select case when new.a then 1 end; end; select 2;",
    "script: CASE … END inside a step",
  ),
  row(
    "create trigger z4 after insert on t begin select 'end;'; end; select 2;",
    "script: `end;` in a string inside a step",
  ),
  row(
    "create trigger z5 after update on t begin update log set x = 1 where x = new.a; end ; select 2;",
    "script: END and its `;` apart",
  ),
  row("create temp trigger z6 after insert on t begin select 1; end; select 2;", "script: a TEMP trigger"),
  row("create temporary trigger z7 after insert on t begin select 1; end; select 2;", "script: a TEMPORARY trigger"),
  row("create trigger if not exists z8 after insert on t begin select 1; end; select 2;", "script: IF NOT EXISTS"),
  row(
    "create trigger z9 after insert on t for each row when new.a > 0 begin select 1; end; select 2;",
    "script: FOR EACH ROW and WHEN",
  ),
  row("CREATE TRIGGER z10 AFTER INSERT ON t BEGIN SELECT 1; END; SELECT 2;", "script: a trigger in upper case"),
  row(
    "create trigger z11 after insert on t begin\n  select 1;\nend;\n\nselect 2;",
    "script: a trigger over several lines",
  ),
  row("explain create trigger z12 after insert on t begin select 1; end; select 2;", "script: EXPLAIN CREATE TRIGGER"),
  row(
    "explain query plan create trigger z13 after insert on t begin select 1; end; select 2;",
    "script: EXPLAIN QUERY PLAN CREATE TRIGGER",
  ),
  row("create trigger z14 after insert on t begin select 1; end", "script: a trigger with no `;` after its END"),
  row("create trigger z15 after insert on t begin select 1;", "script: a trigger with no END"),
  row(
    "create trigger z16 after insert on t begin select 1 from; end; select 2;",
    "script: an error inside a trigger body, then a statement",
  ),
  row("create table trigger_z (a); select 2;", "script: TRIGGER as part of a name is no trigger"),
  row('select 1 as "create", 2 as trigger; select 3;', "script: CREATE and TRIGGER later in a statement"),
  row('create view zv as select 1 as "end"; select 2;', "script: END as a quoted name"),
  // --- Session statements and the dump preamble.
  row("begin; select 1; commit;", "script: a transaction"),
  row("begin transaction; select 1; end;", "script: END ends a transaction"),
  row(
    "PRAGMA foreign_keys=OFF;\nBEGIN TRANSACTION;\nCREATE TABLE zd(a, b);\nINSERT INTO zd VALUES(1,'x');\nCOMMIT;\n",
    "script: the dump preamble",
  ),
  row("savepoint s; select 1; release s;", "script: a savepoint"),
  row("pragma user_version = 1; pragma user_version;", "script: pragmas"),
  // --- Errors: where the statement ends, and the statements after it.
  row("select 1 from; select 2;", "script: a syntax error on the `;`"),
  row("select 1 x y; select 2;", "script: a syntax error before the `;`"),
  row("selec 1; select 2;", "script: a syntax error at the start"),
  row("select 1; select ^; select 2;", "script: a tokenizer error in the middle"),
  row("select 1; select (; select 2;", "script: an unclosed parenthesis"),
  row("select 1; select 2 from", "script: an error at the end of input"),
  row("select 1 order by 1 union select 2; select 3;", "script: a parse-time check, then a statement"),
  row("select nosuch; select 2;", "script: an invalid statement, then a statement"),
  row("select 1; values (1), (1, 2); select 3;", "script: a check on one engine only"),
  // --- Where complete.c and tokenize.c read differently, and other edges.
  row("select $a(;); select 2;", "script: a `;` inside a TCL parameter's parentheses"),
  row("select $a(;) x; select 2;", "script: a TCL parameter with `;`, then an alias"),
  row("select 1; \vselect 2;", "script: a vertical tab right after a `;`"),
  row("select 1;\v", "script: a vertical tab after the last `;`"),
  row("select 1;\n\v\nselect 2;", "script: a line of only a vertical tab"),
  row("select 'ünïcødé ✓;' as \"é\"; select '🎉';", "script: non-ASCII text holding `;`"),
  row("select 1 as [日本]; select 2;", "script: a non-ASCII bracketed name"),
  row(
    "create temp temp trigger zx after insert on t begin select 1; end; select 2;",
    "script: CREATE TEMP TEMP TRIGGER, a syntax error the machine still reads as a trigger",
  ),
  row(
    "create temp temp trigger zx; select 1; end; select 2;",
    "script: CREATE TEMP TEMP TRIGGER waits for `;` END `;`",
  ),
  row(
    'create trigger z17 after insert on t begin select 1 as "end"; select 2 as [end]; end; select 3;',
    "script: END quoted inside a trigger body",
  ),
  row(
    "create trigger z18 after insert on t begin select 1; begin; end; select 2;",
    "script: a nested BEGIN inside a trigger body",
  ),
  row(
    "create trigger z19 after insert on t begin select 1; end; end; select 2;",
    "script: a second END after a trigger",
  ),
  row(
    "create trigger z20 after insert on t begin\n  -- end;\n  select 1; /* end; */\nend;\nselect 2;",
    "script: END in comments inside a trigger body",
  ),
  row(
    "create trigger z21 after insert on t begin select 1; END;select 2;",
    "script: END; with no space before the next statement",
  ),
  row("create trigger z22 before delete on t begin delete from log; end;", "script: one trigger alone"),
  row(
    "create trigger z23 after insert on t begin update log set x = 1; insert into log values (1); delete from log; select 1; end; select 2;",
    "script: a trigger with every step kind",
  ),
  row("explain select 1; explain query plan select 2;", "script: EXPLAIN statements"),
  row("explain create table zt2(a); select 1;", "script: EXPLAIN CREATE that is no trigger"),
  row(
    "create table zt3(a); create trigger z24 after insert on t begin select 1; end; drop trigger z24;",
    "script: DDL, a trigger and DROP TRIGGER",
  ),
  row("select 1; -- a\n-- b\n/* c */ ;", "script: an empty statement after comments"),
  row("select 1;\r\n-- c\r\nselect 2;", "script: CRLF lines with a comment"),
  row("select 1; select 2; select 3; select 4; select 5;", "script: five statements"),
  row("insert into t values (1, 2, 3); insert into t values ('a;b', 'c', 'd');", "script: inserts with `;` in strings"),
  row("update t set a = ';' where b = 'end;'; select 2;", "script: an update with `;` and end; in strings"),
  row("select x'3b'; select 2;", "script: a blob"),
  row("select 1 -- trailing\n; select 2", "script: a `;` on the line after a comment"),
  row("select 1 /* multi\nline ; */ ; select 2", "script: a multi-line block comment with `;`"),
  row("selec; select 2;", "script: a syntax error ended by `;` at once"),
  row("select 1 from t where a = ; select 2;", "script: an error just before the `;`"),
  row("select 'a; select 2;", "script: an unterminated string"),
  row('select "a; select 2;', "script: an unterminated quoted name"),
  row("select [a; select 2;", "script: an unterminated bracket"),
  row("select 1; select #1; select 2;", "script: a hash parameter error in the middle"),
  // --- Statements of every family together.
  row(
    "create table zt(a int primary key, b text); create index zi on zt(b); insert into zt values (1, 'x'); update zt set b = 'y'; delete from zt; drop index zi; drop table zt;",
    "script: DDL and DML",
  ),
  row(
    "with c(x) as (select 1) select x from c; values (1), (2); select * from t join u on t.a = u.a;",
    "script: queries",
  ),
  row(
    "create virtual table zv2 using fts5(a); insert into zv2 values ('x;y'); select * from zv2 where zv2 match 'x';",
    "script: a virtual table, with `;` in a string",
  ),
  row("attach ':memory:' as za; detach za; vacuum; analyze; reindex;", "script: maintenance statements"),
];
