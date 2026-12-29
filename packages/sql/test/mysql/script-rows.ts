// The MySQL oracle's script rows: whole scripts, each run through the 8.4 and
// 8.0 mysql clients (`oracle.test.ts`), whose split (what each client sent)
// and own errors are pinned in acceptance.golden.json with each query's
// acceptance by the servers. `acceptance.test.ts` holds `split.ts` to the 8.4
// client's split, and `parseScript` to the servers' answers, without a server.
// Statements here are harmless (`DO`, `SELECT`, `SET @v`): the client runs them
// as an account with no privileges, and only the commands `SAFE_COMMANDS`
// lists may appear. Tests marked `// oracle: <note>` point at these rows too.

/** A script row: the text a client reads, under each of its sql_modes. */
export interface ScriptRow {
  script: string;
  /** As for the other rows: comma-separated mode sets, or "DEFAULT" (the default). */
  modes?: string[];
  note: string;
  /** Where the 8.0 client's split differs from 8.4's (which `split.ts` follows), and why. */
  v80Split?: string;
  /**
   * A query the client sends whole, which our parser refuses and the servers reject whole, while a token
   * scan can't show it is one statement (the ANSI_QUOTES backslash row): its answer is the query's.
   */
  wholeSegment?: string;
  /** Where `parseScript` is deliberately laxer or stricter than the servers, and why. */
  lax?: string;
}

/** The client commands a row may hold: none starts a process, reads or writes a file, or connects elsewhere. */
export const SAFE_COMMANDS: ReadonlySet<string> = new Set([
  "delimiter",
  "go",
  "ego",
  "clear",
  "use",
  "charset",
  "warnings",
  "nowarning",
  "print",
  "status",
  "rehash",
  "resetconnection",
  "help",
  "?",
  "quit",
  "exit",
  "notee",
  "nopager",
]);

export const SCRIPT_ROWS: ScriptRow[] = [
  // --- delimiters ---
  { script: "DO 1; DO 2;\nDO 3\n;\n", note: "script: ; ends each statement, on any line" },
  { script: "DO 1;;DO 2;\n", note: "script: an empty statement sends nothing" },
  {
    script: "DO 'a;b', \"c;d\";\nSELECT `x;y` FROM (SELECT 1 AS `x;y`) AS t;\n",
    note: "script: ; inside strings and names",
  },
  { script: "DO /* ; */ 1;\nDO 2 # ;\n;\nDO 3 -- ;\n;\n", note: "script: comments hide the delimiter" },
  { script: "DO 1 --x;\nDO 2 --\n;\n", note: "script: -- without whitespace after it is no comment" },
  { script: "/*!40101 DO 1; */ DO 2;\n", note: "script: ; inside a versioned comment splits it" },
  { script: "DO /*+ ; */ 1;\n", note: "script: ; inside a hint comment does not split it" },
  {
    script: "/*!40101 DO 1 */;\n/*!50003 DO 2 */ ;\n",
    note: "script: a statement wrapped whole in a versioned comment",
  },
  {
    script: "DO 1; -- after\nDO 2; # after\nDO 3;   \nDO 4;\n",
    note: "script: a comment after the delimiter on its line goes with the statement",
  },
  { script: "DO 1;--x\nDO 2;\n", note: "script: --x after the delimiter starts the next statement" },
  // --- DELIMITER ---
  { script: "DELIMITER //\nDO 1; DO 2//\nDELIMITER ;\nDO 3;\n", note: "script: DELIMITER changes the delimiter" },
  {
    script: "delimiter ;;\nDO 1;;\nDeLiMiTeR ;\n  delimiter $$\nDO 2$$\ndelimiter ;\n",
    note: "script: DELIMITER in any case, after spaces",
  },
  { script: "DO 1\ndelimiter ;\n", note: "script: DELIMITER with a non-empty buffer is SQL text" },
  { script: "DELIMITER $$ extra\nDO 1$$\nDELIMITER ;\n", note: "script: DELIMITER takes the first word" },
  { script: "DELIMITER '; ;'\nDO 1; ;\nDELIMITER ;\n", note: "script: a quoted DELIMITER argument" },
  { script: "DELIMITER\nDO 1;\n", note: "script: DELIMITER with no argument is a client error" },
  { script: "DELIMITER a\\b\nDO 1;\n", note: "script: a backslash in the DELIMITER argument is removed" },
  { script: "DELIMITER 'a\\b'\nDO 1;\n", note: "script: a quoted DELIMITER argument may not hold a backslash" },
  {
    script: "-- header\n# another\nDELIMITER //\nDO 1//\nDELIMITER ;\n",
    note: "script: DELIMITER after comment lines",
  },
  {
    script: "/* lead */\nDELIMITER //\nDO 1//\nDELIMITER ;\n",
    note: "script: DELIMITER after a block comment",
    v80Split:
      "8.0's client reads a command only with an empty buffer; 8.4 skips comments before it (`skip_over_comments_and_space`)",
  },
  {
    script: "DELIMITER //\nDO 'a//b'//\nDO 1 /* // */ //\nDELIMITER ;\n",
    note: "script: a custom delimiter inside strings and comments",
  },
  {
    script: "DELIMITER end\nDO 1end\nDO 2 END;end\nDELIMITER ;\n",
    note: "script: a delimiter matches case-sensitively",
  },
  { script: "DO 1;DELIMITER //\nDO 2//\nDELIMITER ;\n", note: "script: DELIMITER after a statement on its line" },
  {
    script:
      "DELIMITER ;;\nCREATE TRIGGER trg BEFORE INSERT ON t FOR EACH ROW BEGIN SET NEW.a = 1; SET NEW.b = 2; END;;\nDELIMITER ;\n",
    note: "script: a trigger body under DELIMITER",
  },
  {
    script: "CREATE TRIGGER trg BEFORE INSERT ON t FOR EACH ROW BEGIN SET NEW.a = 1; END;\n",
    note: "script: a trigger body under ; splits at its first ;",
  },
  // --- backslash commands ---
  { script: "DO 1\\g DO 2\\G DO 3;\n", note: "script: \\g and \\G end a statement" },
  { script: "DO 1; \\g\n", note: "script: \\g with an empty buffer sends nothing" },
  { script: "DO 1, \\d //\n2; DO 3//\n\\d ;\nDO 4;\n", note: "script: \\d changes the delimiter mid-statement" },
  { script: "DO 1\\c DO 2;\n", note: "script: \\c drops the buffer" },
  { script: "DO 1\nDO 2\\c\nDO 3;\n", note: "script: \\c drops the buffer across lines" },
  { script: "DO 1 \\y;\n", note: "script: an unknown backslash command stays in the text" },
  { script: "SELECT \\N;\n", note: "script: \\N is NULL, no command" },
  { script: "DO 'a\\';b';\nDO \"a\\\";b\";\n", note: "script: a backslash escapes a quote in a string" },
  {
    script: "DO 'a\\';b';\n",
    modes: ["NO_BACKSLASH_ESCAPES"],
    note: "script: no backslash escapes under NO_BACKSLASH_ESCAPES",
  },
  {
    script: 'DO "a\\"; DO 3";\n',
    modes: ["ANSI_QUOTES"],
    note: "script: the client ignores ANSI_QUOTES",
    wholeSegment: "the client sends it whole and the server reads the name `a\\`, then refuses the rest",
  },
  { script: "SELECT `a\\`;\n", note: "script: no backslash escape in a backticked name" },
  { script: "DO 1 /* \\g */;\n", note: "script: no command inside a plain comment" },
  { script: "/*!40101 DO 1 \\g */;\n", note: "script: a command inside a versioned comment" },
  {
    script: "/*!40101 DO 1 \\d // */;\nDO 2//\n\\d ;\n",
    note: "script: a command's argument stops at a versioned comment's end",
  },
  { script: "DO 1 \\\nDO 2;\n", note: "script: a backslash ending a line is dropped" },
  // --- named commands ---
  { script: "use oracle\nDO 1;\n", note: "script: a named command without the delimiter" },
  { script: "use oracle;\nDO 1;\n", note: "script: a buffer that is a command at its delimiter runs as the command" },
  { script: "USE oracle\n", note: "script: a named command in any case at the end of input" },
  { script: "go\nDO 1;\nego\n", note: "script: go and ego lines with an empty buffer" },
  { script: "go;\n", note: "script: go; sends the text go" },
  { script: "DO 1\ngo\n;\n", note: "script: a named command with a non-empty buffer is SQL text" },
  { script: "warnings x\nDO 1;\n", note: "script: a command that takes no argument, with one, is SQL text" },
  { script: "status\\g\n", note: "script: a line holding \\g is never a named command" },
  {
    script: "/* c */ use oracle\nDO 1;\n",
    note: "script: a named command after a comment on its line",
    v80Split:
      "8.0's client reads a command only with an empty buffer; 8.4 skips comments before it (`skip_over_comments_and_space`)",
  },
  {
    script: "DO 1\\g -- c\nuse oracle\n",
    note: "script: a comment after \\g keeps the buffer, so the next line is SQL",
  },
  { script: "quit\nDO 1;\n", note: "script: quit stops the client" },
  { script: "DO 1;\n\\q\nDO 2;\n", note: "script: \\q stops the client" },
  { script: "DO 1\n\\q\nDO 2;\n", note: "script: \\q sends the buffer before it stops the client" },
  // --- lines and the end of input ---
  { script: "DO 1;\r\nDO 2;\r\n", note: "script: a CR before the LF is dropped" },
  { script: "DO 1\rDO 2;\n", note: "script: a bare CR stays in the line" },
  { script: "\ufeffDO 1;\n", note: "script: a byte order mark at the start is skipped" },
  { script: "DO 1;\nDO 2", note: "script: the last statement needs no delimiter" },
  { script: "DO 1;\n   \n\n", note: "script: trailing blank lines send nothing" },
  { script: "DO 'a\nb';\n", note: "script: a string across lines" },
  { script: "DO /* a\n; */ 1;\n", note: "script: a comment across lines hides the delimiter" },
  { script: "/*!40101 DO\n1; */\n", note: "script: a versioned comment's state ends with its line" },
];
