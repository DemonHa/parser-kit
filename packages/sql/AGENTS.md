# AGENTS.md — @parser-kit/sql

Workspace rules, commands and the plan and PR review loops are in the root
`AGENTS.md`; this file adds what is specific to this package.

A typed SQL parser built on `@parser-kit/core`. Its shipped dialects are
PostgreSQL 17 (`gram.y` is the target), MySQL 8.4 / 8.0, SQLite 3.55 / 3.39 and
SQL Server 2022 / 2019, each a dialect object of the same shape (`postgres`,
`mysql`, `sqlite`, `sqlserver`): `parse` / `diagnose` (SQL as the server
receives it), `parseScript` / `diagnoseScript` (whole scripts, as psql, the
mysql client, the sqlite3 CLI or sqlcmd runs them), the `lexer` / `scriptLexer`
tokenizers, and `stringify` / `stringifyScript` / `format`. Each lives in its
own `src/<dialect>/` directory with its own subpath exports
(`@parser-kit/sql/<dialect>` and the parse-only `/<dialect>/parser`). See `README.md` here for the user-facing guide, the coverage
survey and the contributor checklist, and `../core/AGENTS.md` for the kit's
internals and grammar-authoring gotchas.

## Layout

- `src/` — the published code. `index.ts` is the package root
  (`@parser-kit/sql`), which carries PostgreSQL alone (`postgres`, its types
  as the `Postgres` namespace, and `NotPrintableError`), as it did before
  there were other dialects; every other dialect is on its subpaths only.
- `src/shared/` — dialect-neutral pieces the dialects build on. None of it is
  exported from here; `NotPrintableError` is defined here but public only
  through each dialect's `index.ts`. `lexer/comments.ts` sets parse-lexer
  comments aside and collects their spans for `format` (one sink for every
  dialect: a collection is synchronous and nests) and holds `skipBlockComment`,
  the nested `/* … */` body skipper PostgreSQL's lexer uses (each dialect
  keeps its own comment reader around it, with its token type and unterminated
  message, because a shared reader or a module of its own grew PostgreSQL's
  parse-only entry); `lexer/quoted.ts` reads a quoted body (doubled quotes, an
  optional continuation, croaking on a missing close). `print/flat.ts` is the
  one-line layout fast path (at a finite width too: given the width, it gives
  up past it and wherever `render` could print something else, so what it
  returns is `render`'s text), `print/docs.ts` the doc helpers (`commaList`,
  `parens`, `parenList`, `clause`, `words`, `firstText`, `lastText`,
  `firstChar`, `mayOpenWithParen`),
  `print/errors.ts` `NotPrintableError`, `print/registry.ts` the statement
  family machinery (`defineFamily` typed per dialect through `DefineFamily`,
  `handlersOf`, the `KindsOf` / `Shared` exclusivity types) and
  `print/layout.ts` `layoutFor` (width and indent to a layout: `flat` first, `render` when it declines).
  `grammar/helpers.ts` holds grammar helpers that build no AST node: `many`
  (zero or more, no recovery), `fixedFirst` (a first set built once, for Pratt
  groups), `cutTable` (a Pratt table cut at a binding power) and the keyword
  dispatch maps (`dispatch`, `lookup`, `joinExpected`, `keyList`,
  `dispatchFirst`), each generic over the dialect's token type.
  `test/shared-lexer.test.ts`, `test/shared-print.test.ts`,
  `test/shared-layout.test.ts` and `test/shared-grammar.test.ts` pin their
  contracts; `test/shared-layout.<dialect>.test.ts` (one per dialect, through
  `test/shared-layout-check.ts`) hold `layoutFor`'s one-line output to
  `render`'s over every print corpus.
- `src/mysql/` — the MySQL dialect, shipped (M9) as `@parser-kit/sql/mysql`
  and `@parser-kit/sql/mysql/parser`: the lexer, the expression grammar and
  printer, queries, CREATE TABLE and CREATE INDEX, DML, session statements,
  ALTER and the other DDL (M7a), triggers, users, roles, GRANT, REVOKE and
  SET's account forms (M7b), and scripts and `format` (M8).
  - The entries (M9): `ast.ts` lists the public AST types explicitly
    (`entry.test.ts` holds each rule file's exported types to it, less a
    named internal list per file); `dialect.ts` builds the parse-only object
    for a mode set (`parserFor`, memoised by `modeKey`; every method builds its
    grammar, script reader or lexer on first use, so nothing is built at
    import, as `test/mysql/lazy-entry.test.ts` checks); `parser.ts` exports the
    default parse-only `mysql`; `index.ts` builds the full objects over those
    (one cache per entry: the parse-only `withMode` returns parse-only
    objects), with the printer built on first use, and the printer's option
    and input types under `/postgres`'s names. `mysql.stringify` forwards to
    `MysqlPrinter.stringify`, which tells statements from expressions by the
    printer families' kinds. `withMode` takes `MysqlSqlMode` names
    (`modes.ts`, one `as const` list with `MODE_NAMES`).
  - `lexer.ts` reads MySQL 8.4 / 8.0 tokens for each pair of lexing flags
    (ANSI_QUOTES, NO_BACKSLASH_ESCAPES); versioned comments (`/*!NNNNN … */`)
    lex their content as SQL through a lexer mode, and input that ends inside
    one croaks "Unterminated versioned comment" once, then ends (core ends a
    mode silently; a stream that croaked on every read at the end hung
    `diagnose`'s recovery, which records a lexer error and reads on; the
    script lexer, `script.ts`, throws its first error once in the same way).
    The parse stream folds unquoted names' ASCII letters so keywords match
    exactly, and `rawName(token)` gives a name back as written (MySQL table
    names can be case-sensitive). Adjacent strings stay separate tokens: the
    grammar joins them, where MySQL does. A `@@` name backticked right after `@@` is a
    `qsysvar` token (one name, never a scope: `` @@`global.x` `` names the
    variable `global.x`), and a backticked part after a dot is a `qident` token
    of its own (`` @@global.`x` `` is `sysvar global.` then `qident x`), so the
    grammar sees where each part starts; `readSysVarParts` (`tokens.ts`) reads a
    `@@` variable's scope and one or two parts for expressions (GLOBAL, SESSION
    and LOCAL are scopes there) and SET (PERSIST and PERSIST_ONLY too), each part
    as written (a backticked one may hold dots, or be empty). A word that a `.`
    and a name character touch is a name to MySQL's scanner, never a keyword
    (`select.t`; `select .t` and ``select.`t` `` keep the keyword): the lexer
    types it `dotname`, which the tool lexer hands on as `ident` and the parse
    stream as a `qident` as written (a character-set introducer stays one).
    The grammar's entry points (`withSource`) keep the text they parse while
    they parse it, so `sourceOfTokens` gives a run of tokens back as written
    (spacing and comments kept; a gap that crosses a versioned comment's
    marker, entering or leaving one or a nested `/*!`, becomes one space:
    `crossesMarker`), which a trigger's body keeps (in a script, the script's
    text). Nothing is recorded per token and the input stream isn't wrapped;
    the token stream is wrapped only while a script segment is parsed (the
    position shift, `script.ts`), so `parse` costs what it did.
  - `modes.ts` maps sql_mode names to the five that change parsing (ANSI_QUOTES,
    NO_BACKSLASH_ESCAPES, PIPES_AS_CONCAT, HIGH_NOT_PRECEDENCE, IGNORE_SPACE:
    without it, a space-sensitive builtin followed by a space before `(` is a
    stored-function call, as on the server); the other individual modes are
    accepted and ignored, combined ones refused.
  - `server-lists.ts` is generated (`scripts/mysql-keywords.mjs`) from the
    servers' own keyword and character-set lists; `keywords.ts` derives the
    name rule from it (a word is a name unless every version refuses it).
  - `grammar.ts`: `createMysqlGrammar(modes)` builds the grammar for one mode
    set (memoised): the expression rules, with the `Expr` types, and the
    `statement` (one statement, as the server's digest takes it) and
    `statements` (`;`-separated, recovering at each `;`) roots, which dispatch on a statement's
    first word (a statement's WITH is read once, then UPDATE, DELETE or the
    query takes it; `STATEMENT_WORDS` lists the words). `FUNCTION_SYMBOLS`
    lists the function words MySQL's lexer reads as a function token, never
    a name, when `(` touches them (or follows whitespace alone under
    IGNORE_SPACE): `CALL count()` and `INSERT INTO
    now(a) …` are syntax errors, while a comment, a space (without
    IGNORE_SPACE) or a dot before the word makes it a name. Its expression rules follow
    `sql_yacc.yy`'s layers, so constructs appear only where the server allows
    them; the upper layers are short climbing loops to keep deep nesting off the
    stack's limit. Every name that `(` may follow refuses a function word there
    through `functionTokenAt` / `nameBeforeParen` (`tokens.ts`) and
    `tableBeforeParen` (`select.ts`): CREATE TABLE's and CREATE INDEX's table,
    key and index names, REFERENCES, a key part before its length, CTE names,
    derived tables' aliases, INSERT's and LOAD's table, the row alias, CALL, a
    view's name, GRANT's and REVOKE's items before a column list. A
    keyword in both versions' lists is never MySQL's IDENT_sys, so one-part and
    unquoted it is a call only where MySQL has a form: `CALLABLE_KEYWORDS`
    (probed for every keyword), the reserved `RESERVED_CALLS` and the forms;
    `status(1)` is the name `status` and a syntax error at `(` (`callableName`;
    the printer backticks such a call). CHARACTER( is CHAR's form, and
    SQL_TSI_<unit>( takes <unit>'s arity. INTERVAL( is the function when a scan
    finds a comma at its own depth before its `)` and no query in it
    (`intervalFunctionAhead`), not by a trial parse: nested INTERVAL( costs at
    most the text's length times its nesting depth (a timing guard in
    `expression.test.ts`).
  - `tables.ts`: CREATE TABLE (types, column attributes, generated columns,
    keys, foreign keys, CHECK, table options, partitioning, LIKE) and CREATE
    INDEX, with their types, built by `grammar.ts` over its expression rules.
    The parser checks syntax only: what MySQL refuses while building its tree
    (a default its type doesn't allow, a length over the limit, an unknown
    collation) parses. MySQL also reports some checks it makes while parsing
    as syntax errors (partition definitions and counts, partitioning
    expressions, option values), and the parser mirrors those in MySQL's
    order, stopping where MySQL stops (after a later check, such as a
    partition value outside MySQL's partitioning functions). Two
    exceptions, pinned in `tables.test.ts`: an unqualified stored function
    in a partitioning expression or a partition value parses (the parser
    has no list of native functions), and after PARTITIONS 0 or
    SUBPARTITIONS 0, which ends MySQL's parse, the parser still needs the
    rest well formed. Type names follow the server's lexer (`int4` is
    `int`); keyword-only variants fold; what MySQL takes repeated or in
    either order keeps its order. `tableRules` also returns the readers ALTER
    TABLE reuses: `readColumn` (with what may follow a definition, and
    whether REFERENCES may end it), `readKey`, `readTableItem`,
    `readTableOption`, `readPartitioning`, `readPartitionDefs` (a definition
    list whose partitioning type is unknown: the first definition's VALUES
    form fixes it for the rest, and the first VALUES IN item's width stands
    for the columns, as both servers check them) and `readAlterDefault`.
    `tokens.ts` holds the token helpers the rule files use, `readUser` (an
    account: SHOW, a DEFINER, the account statements) and `readRole` (a role:
    MySQL's `role_ident`, the general name rule less `ROLE_REFUSED`'s 12 words,
    no CURRENT_USER; the same shape as an account's).
  - `select.ts`: queries (SELECT, set operations, WITH, TABLE, VALUES, the
    query-level ORDER BY, LIMIT, locking and INTO; FROM with its joins, hints,
    derived tables, LATERAL and JSON_TABLE; WINDOW and QUALIFY), with their
    types, built by `grammar.ts`; its expression rules take subqueries and
    window calls from here. Query spellings are kept as written (INNER and
    CROSS, OUTER, AS, KEY and INDEX in hints, UNION DISTINCT, LIMIT's comma),
    and FIELDS or COLUMNS after INTO OUTFILE, so the printer gives them back;
    what folds is the words MySQL's lexer reads as one token (DISTINCTROW as
    DISTINCT, SOME as ANY, JSON_TABLE's FIELDS as COLUMNS, CHAR SET as
    CHARACTER SET), INTO OUTFILE's CHARSET as CHARACTER SET (a rewrite the
    digest check declares, as for CREATE TABLE), and JSON_TABLE column types,
    printed as CREATE TABLE's types are. A statement that
    starts with a query word or `(` is a query; CREATE TABLE takes one after
    its definition (`… [IGNORE|REPLACE] [AS] query`). Its readers that nest
    (joins, set operations) loop rather than recurse, and a subquery calls
    the SELECT reader directly, so deep nesting stays off the stack's limit.
    One exception, pinned in `select.test.ts`: MySQL raises 1248 (a derived
    table without an alias) as it closes the derived table and reads no
    further, while the parser still needs the rest well formed, as after
    PARTITIONS 0. `qualify` after a derived table is 8.0's alias where a
    column list and the end of a table reference follow (8.4 reads a clause
    there and stops at that 1248).
  - `dml.ts`: INSERT and REPLACE (VALUES, SET and query sources, ON
    DUPLICATE KEY UPDATE, the row alias), UPDATE and DELETE (single- and
    multi-table), LOAD DATA and LOAD XML (with the bulk load's and 8.4's
    clauses), DO and CALL, with their types, built by `grammar.ts` over its
    expression rules and `select.ts`'s readers (table references, items,
    WITH, ORDER BY, LIMIT values, export options). Spellings the digest keeps
    are kept as written (INTO, VALUE, `:=`, AS, option lists in source order,
    DELETE's repeats included, `t.*` targets, LINES or ROWS, FIELDS or
    COLUMNS); CHARSET folds to CHARACTER SET and a character set written as a
    string to its name, as the digest check's declared rewrites already fold
    them. LOAD DATA's MEMORY size is a number or MySQL's IDENT_sys (no
    keyword; `` `1G` `` too), and the tree keeps which. `VALUES ROW(…)` after INSERT is a query (it takes ORDER
    BY and no row alias), `VALUES (…)` isn't; at DELETE's head LOW_PRIORITY,
    QUICK and IGNORE are always options (`DELETE quick.* FROM quick` is a
    syntax error); the query after INSERT takes no query-level INTO.
  - `session.ts`: SET (user and system variables, NAMES, CHARACTER SET,
    TRANSACTION), USE, LOCK and UNLOCK (TABLES and INSTANCE), transactions
    (START TRANSACTION, BEGIN, COMMIT, ROLLBACK, SAVEPOINT, RELEASE SAVEPOINT,
    XA), PREPARE, EXECUTE and DEALLOCATE, SHOW (every form both servers
    take, 8.0's MASTER and SLAVE forms and 8.4's BINARY LOG STATUS by the union
    rule), DESCRIBE and EXPLAIN (over queries, INSERT, REPLACE, UPDATE and
    DELETE, WITH-led UPDATE and DELETE included), with their types, built by
    `grammar.ts`. Spellings the digest keeps are kept as written (`:=`, the
    scope words and `@@` forms, FROM or IN, INDEX, INDEXES or KEYS, SESSION or
    LOCAL, STORAGE, DESC, the SAVEPOINT keyword, DROP or DEALLOCATE); what
    MySQL's lexer reads as one token folds (DESCRIBE is EXPLAIN, SCHEMA is
    DATABASE, SCHEMAS is DATABASES, FIELDS is COLUMNS, CHAR SET is CHARACTER
    SET), and CHARSET folds to CHARACTER SET, as in M5's and M6a's statements.
    SET's bare variable name follows the name rule less GLOBAL, LOCAL, SESSION,
    PERSIST, PERSIST_ONLY and NAMES (and PASSWORD first, which leads SET
    PASSWORD); GLOBAL, SESSION and LOCAL are never the first of two parts,
    backticked or not; PERSIST and PERSIST_ONLY not as the keyword (`SET persist
    .x`), though a backticked one or one touching its dot is a part (`SET
    persist.x`). EXPLAIN reads a table (DESCRIBE's form) unless an option or a
    reserved statement word follows it: `EXPLAIN do` and `EXPLAIN format` name
    tables. SET PASSWORD (before `=`, `:=`, FOR or TO), ROLE (before anything
    but `=`, `:=` or `.`: `SET role = 1` and `SET role .x = 1` set variables),
    DEFAULT ROLE and RESOURCE GROUP (before GROUP) are statements of their own
    kinds, read before the item list; each stands alone. DROP is `ddl.ts`'s
    (and `accounts.ts`'s for USER and ROLE) but for DROP PREPARE. A user (SHOW GRANTS FOR, SHOW
    CREATE USER; `readUser` in `tokens.ts`) is `CURRENT_USER [()]` or a name or
    string, `string` keeping which, and its host the user-variable token that
    follows.
  - `ddl.ts` (M7a, M7b): ALTER TABLE (every item, the modifiers, table options, the
    partitioning tail and the standalone partition and tablespace commands),
    DROP (every object but USER and ROLE, which `accounts.ts` reads, and
    PREPARE, which `session.ts` reads), TRUNCATE, RENAME TABLE, CREATE and
    ALTER DATABASE, CREATE and ALTER VIEW, and CREATE TRIGGER, with their types, built by
    `grammar.ts` over `tables.ts`'s readers and the query rule. `oneStatement`
    peeks the word after CREATE: USER and ROLE go to `accounts.ts`; DATABASE,
    SCHEMA, TRIGGER and a view's prefix (OR, ALGORITHM, DEFINER, SQL) here;
    TABLE and INDEX to `tables.ts`. A DEFINER alone may lead TRIGGER; OR
    REPLACE, ALGORITHM and SQL SECURITY lead only VIEW. A trigger's name is one
    or two parts, FOLLOWS and PRECEDES take a name or a string, and DROP
    TRIGGER is `dropRoutine` with `object: "trigger"`. ALTER
    TABLE reads MySQL's `alter_list`: comma-separated items (an action, a run of
    space-separated table options, or ALGORITHM, LOCK and {WITH | WITHOUT}
    VALIDATION), then `PARTITION BY …` or `REMOVE PARTITIONING` with no comma;
    a standalone command (DISCARD | IMPORT TABLESPACE, ADD, DROP, REBUILD, …
    PARTITION, SECONDARY_LOAD) follows modifiers only and ends the statement,
    and ORDER BY takes every comma after it. Spellings the digest keeps are kept
    as written (COLUMN, KEY or INDEX in DROP and RENAME, TABLE or TABLES, TO, AS
    or `=` after RENAME, LOCAL or NO_WRITE_TO_BINLOG, DEFAULT before a database
    option, STORAGE); SCHEMA folds to DATABASE, CHAR SET and CHARSET to
    CHARACTER SET, and a key ADD adds prints as CREATE TABLE's do (INDEX as KEY,
    a rewrite the digest check declares).
    Where a word may lead an action (`ALTER TABLE t DROP <word>`, `ADD`,
    `CHANGE`, `MODIFY`, `RENAME`, `TRUNCATE`, ALTER DATABASE's optional name),
    the general name rule decides, as both servers do for every keyword
    (`ddlKeywordRows`). A view's query is the query rule: INTO inside a query
    specification (a later check, 1350), never the trailing query-level INTO.
  - `body.ts` (M7b): a trigger's body, kept as written until M10 reads stored
    programs (`{ kind: "rawBody", text, modes }`). `readRawBody` finds its end
    with a scan, never a tree: a stack of the compound statements open (BEGIN,
    IF, CASE, LOOP, WHILE, REPEAT, opened only at a statement start; a CASE
    elsewhere is a CASE expression, whose END closes it only after a token that
    can end an operand), closers (END at a statement start or before REPEAT),
    labels (`LABEL_REFUSED` aside), handlers' condition lists, and a word right
    after `.` always a name. A compound body ends with its closer, any other
    before `;`; an input that ends inside one is an error. So `statements`
    splits around a `BEGIN … END` body without DELIMITER. The statements inside
    aren't checked: a well nested body the servers refuse parses (`lax` `sql`
    rows). `modes` is the mode key the body was read under: the tree is
    mode-neutral but for it, and the printer prints a body only for that mode
    set (`NotPrintableError("rawBody")` elsewhere), since its meaning depends
    on the modes. M10 replaces the body with a statement tree and drops `modes`.
  - `accounts.ts` (M7b): CREATE, ALTER (its four shapes: a list with clauses,
    USER(), DEFAULT ROLE, registration), DROP and RENAME USER, CREATE and DROP
    ROLE, GRANT (privilege, role and PROXY forms) and REVOKE (those and ALL,
    GRANT OPTION), with their types, built by `grammar.ts`; `oneStatement` sends
    GRANT, REVOKE, ALTER/DROP/RENAME USER and DROP ROLE here before `ddl.ts`.
    CREATE and ALTER USER's clauses come in MySQL's order (DEFAULT ROLE,
    REQUIRE, WITH, the account options, ATTRIBUTE or COMMENT). GRANT and REVOKE
    read their item list once, then ON makes it the privilege form (static
    privileges and dynamic ones, a column list on SELECT, INSERT, UPDATE,
    REFERENCES or a dynamic one, no host) and TO or FROM the role form (roles
    only). Password literals are `Secret`s with spans. Spellings the digest
    keeps are kept as written (ALL or ALL PRIVILEGES, REQUIRE's AND, `:=`, a
    dynamic privilege as a name or a string, the commas between SET RESOURCE
    GROUP's ids).
  - `split.ts` (M8): the mysql client's script splitter, a port of the 8.4
    client's line reader (`client/mysql.cc`: `read_and_execute`,
    `find_command`, `add_line`, `get_arg`) with comments kept (`--comments`,
    8.4's default), held to the 8.4 and 8.0 clients by the script rows. Facts
    the clients showed: a `;` (the delimiter) inside `/*! … */` splits, inside
    a `/*+ … */` hint it doesn't; DELIMITER is a command only while the buffer
    is empty (8.4 also after comments only; 8.0 not), in any case, taking its
    first word (quotes and backslashes as `get_arg` reads them); the split
    depends on NO_BACKSLASH_ESCAPES (the server's status flag) but not on
    ANSI_QUOTES (a backslash escapes in `"…"` whatever the mode); a CR before
    the LF is dropped; a `#` or `-- ` comment read with an empty buffer is a
    query of its own; a buffer that is a command at its delimiter runs as the
    command (`use db;`, `go;` sends `go`); backslash commands act anywhere
    outside strings and plain comments (`\g`, `\G`, `\d` mid-statement, `\c`
    drops the buffer); `quit` stops the client. It returns, in order of effect,
    segments (what the client sends as one query, maybe several statements),
    commands and the client's own errors, and a `blanked` copy of the text with
    every command, delimiter, dropped CR and cleared text written as spaces, so
    a segment is one slice of it at the source's positions. It is linear in
    the input: a NUL is searched for once, not from every line to the end; a
    backslash command's delimiter (or `*/`) only in its own line; the
    statement's offsets grow in place; and whether the buffer holds only
    comments is kept as lines come in, each check reading only what was added
    since, inside a `/*!` comment's body open over many lines too
    (`script-scaling.test.ts`). One known limit, as the client has it: the
    delimiter is matched at each character, so a crafted delimiter of D
    characters that nearly matches the text costs O(n·D).
  - `script.ts` (M8): `createMysqlScript(modes)` gives `parseScript` and
    `diagnoseScript` (items: statements and `clientCommand`s); each segment is
    parsed by `statements` with its positions moved to the script's
    (`atScriptPosition` in `lexer.ts`: the parse and tool lexers move tokens,
    their stream's position and lexer errors while a shift is set, and
    `withSource` keeps the script's blanked text), so spans, errors, reported
    comments and trigger bodies are the script's. `diagnoseScript` ends a
    segment at its first error, as the server stops a multi-statement query.
    `parseScript` reads on after `quit`, and one mode set reads the whole
    script (a `SET sql_mode` inside it changes nothing). Stored programs and
    events are refused until M10, so a dump made with `--routines` or
    `--events` that has any parses only through `diagnoseScript`.
    `createMysqlScriptLexer(flags)` is the script lexer: the tool lexer's
    tokens of each segment, a `clientcmd` token per command and a `delimiter`
    token per statement delimiter; it reads its input to a string first.
  - `print/`: `createMysqlPrinter(modes)` prints a mode-neutral tree for its own
    mode set: `expr`, `stmt` and `statements` (with `semicolons`). `levels.ts` is
    the layer ladder its parentheses (and the test generator) follow;
    `tables.ts` is the CREATE family, through the shared registry, in the
    spellings SHOW CREATE TABLE uses; `select.ts` the query family, which
    prints a query's spellings as written (less the folds above) and adds
    parentheses only where the tree lacks ones the grammar needs (a built set
    operation's operand, an item ending in a string before a string alias
    written without AS); `dml.ts` the DML family, which prints the spellings
    the tree keeps and takes queries, references and items from the query
    family; `session.ts` the session family, which prints the spellings the
    tree keeps and an EXPLAIN statement through the other families; `ddl.ts`
    the DDL family, which prints the spellings the tree keeps and columns,
    keys, options and partitioning through the tables family, and a trigger's
    body as written, for its own mode set only; `accounts.ts` the accounts
    family (M7b), whose accounts and roles print through `printUser`;
    `names.ts` quotes names (always backticked, so a function word
    before `(` reads back as a name), prints an account (`printUser`, for SHOW, a view's
    and a trigger's DEFINER, and every account and role of the accounts family
    and SET's account forms) and holds `atParts`, which prints a `@@`
    variable's parts for SET and expressions alike: a plain part bare, and a
    part holding a dot, an empty one or a scope word first with no scope
    backticked (SET passes its five scopes, an expression its three).
    `script.ts` is `stringifyScript` (each statement ended by the current
    delimiter, or `\g` / `\G` for a following `go` / `ego`; a statement the
    delimiter would split is wrapped in `DELIMITER ;;` lines; commands print by
    letter but DELIMITER, `quit` (its `\q` reads back as `exit`) and the two
    with no letter, which print by name). `format.ts` is `format`, a MySQL copy of
    PostgreSQL's comment placement: a whole-statement versioned wrapper is
    kept, partial ones are dropped when every version is a 5-digit one at most
    80000 (or none), and otherwise the statement (or a trigger with a marker
    inside its body) is left as written; a trigger body's comments print in
    the body.

  `test/mysql/` holds its tests: `lexer.test.ts`, `lexer-cases.ts` and
  `lexer-reference.test.ts` (the lexer on the published core 0.3.1);
  `expression.test.ts`, `tables.test.ts`, `select.test.ts`, `dml.test.ts`,
  `session.test.ts`, `ddl.test.ts` and `accounts.test.ts` (trees, spans, messages); `expression-print.test.ts`,
  `tables-print.test.ts` (with `tables-corpus.ts`), `select-print.test.ts`
  (with `select-corpus.ts`), `dml-print.test.ts` (with `dml-corpus.ts`),
  `session-print.test.ts` (with `session-corpus.ts`), `ddl-print.test.ts` (with
  `ddl-corpus.ts`), `accounts-print.test.ts` (with `accounts-corpus.ts`), `property.test.ts` (with
  `arbitraries.ts`, `table-arbitraries.ts`, `query-arbitraries.ts`,
  `dml-arbitraries.ts`, `session-arbitraries.ts`, `ddl-arbitraries.ts` and
  `accounts-arbitraries.ts`) and
  `cross-mode.test.ts` (the round trips through `harness/`, with
  `../mysql-adapter.ts`, and printing for another mode); and the server oracle.
  `oracle-corpus.ts` lists whole statements read by hand (`sql` rows; those
  marked `query` are also held to the statement parser, under each of their
  modes), `expression-rows.ts` expressions (`expr` rows, sent as `SELECT 0,
  <expr> AS v`), and `table-rows.ts` CREATE TABLE and CREATE INDEX statements,
  `query-rows.ts` queries, `dml-rows.ts` DML, `session-rows.ts` session
  statements, `ddl-rows.ts` DDL and triggers and `account-rows.ts` account
  statements and SET's account forms (`stmt` rows, sent as written;
  `ddlKeywordRows` sends every keyword in the thirteen positions where a word may
  lead a DDL action or name, `accountKeywordRows` in the eight where an
  account statement takes an account, a role, a privilege, a grant level or a
  resource group, each answered by that position's rule; `setVariableKeywordRows` sends
  every keyword as SET's variable name, `REAL_VARIABLE_KEYWORDS` naming the
  ones that are real variables, and `callKeywordRows` (`expression-rows.ts`)
  every keyword as a one-part call, at `CALLABLE_KEYWORD_ARGS`'s arguments for
  the ones MySQL calls). `oracle.test.ts` asks MySQL 8.4 and 8.0 about
  each (`pnpm oracle:mysql`) and pins the answers in `acceptance.golden.json`
  and the servers' lists in `server-lists.golden.json`. A digest failure is
  classed through a server-side PREPARE: `rejected` (a syntax error, 1064 or
  1149) or `invalid` (a check MySQL makes while building its tree, with its
  errno); the digest refuses any `?`, so a text with a placeholder is classed
  by PREPARE alone, in the query database, where 1295 (a statement PREPARE
  parsed but can't prepare, as SHOW WARNINGS) is `invalid` too: PREPARE
  reports a syntax error first. After a digest refusal, 1295 throws. It also
  checks the printer against the servers: expressions evaluate alike; statements digest alike (after a
  declared normalisation of the spellings the printer folds:
  `digest-normalise.ts`, held to cases by `digest-normalise.test.ts` without a
  server); tables created from a statement and from its printed form show
  alike in a scratch database, whose SHOW CREATE TABLE text must itself parse
  and re-create the table (`oracle-fixtures.ts` names the tables each needs),
  and the same holds for ALTER TABLE (and generated ALTERs) and views (SHOW
  CREATE VIEW), while DROP, TRUNCATE and RENAME compare the scratch database's
  tables and views with their row counts; a statement naming a database that
  may exist (`namesOtherDatabase`: any but `db` and `select`, a global `*.*`
  grant level, a qualifier in a trigger's body) is never run,
  so only the scratch database changes, and database, routine, tablespace,
  server and resource-group statements are left to the digest check;
  triggers created from a statement and from its printed form show alike in
  `information_schema.TRIGGERS` (the server's SHOW CREATE TRIGGER text must
  re-create them, but for FOLLOWS and PRECEDES, which it leaves out); account
  statements leave the same accounts (SHOW CREATE USER, the hash masked, and
  SHOW GRANTS FOR), run only when every account they name is in
  `SCRATCH_ACCOUNTS` (`namesRealAccount`, an exact allowlist; CURRENT_USER,
  USER() and the statements acting on the session's own account never run; a
  view's or trigger's DEFINER is outside the rule, since the oracle user, which
  the check asserts holds no SYSTEM_USER, SET_USER_ID, SET_ANY_DEFINER or SUPER,
  can set no other definer), with every password literal replaced by one
  generated at run time;
  a query and its printed form return the same rows over the query
  database's fixtures `t` and `u`, in order where the query fixes it; and a
  DML statement and its printed form, each run in a transaction that is
  rolled back, report the same affected-row count and leave the same `t` and
  `u` (`effectUnrunnable` in `oracle-fixtures.ts` names what it skips). `acceptance.test.ts` holds
  the rows to the goldens without a server. An `sql` row's `expect` is what
  this package's reading of MySQL says 8.4 answers (`accepted`, `rejected` or
  `invalid`), with `v80` where 8.0 differs; an `expr` or `stmt` row's `expect`
  is what the parser does: it parses exactly when either server's grammar took
  the text (`accepted` or `invalid`), with `only` where just one accepts (the
  exceptions under `tables.ts` and `select.ts` above have no rows), and an `invalid`
  answer needs a `check:` note naming the check. `lax` marks where
  this package is deliberately laxer (never on `stmt` rows).
  `../mysql-coverage.ts` is the MySQL coverage battery against node-sql-parser.
  A test marked `// oracle: <note>` is confirmed by the row with that
  note; `// server-check` marks a case stated from MySQL's manual or source
  until its row is added. The MySQL parity and family goldens sit with
  PostgreSQL's (`test/parity.mysql.*.golden.json`,
  `test/stringify.mysql.*.golden.sql`).
  Scripts (M8): `script-rows.ts` holds script rows, which the oracle runs through
  each server's own `mysql` client (`script-oracle.ts`: `docker exec` into the
  oracle's containers, as an account with no privileges, batched with a marker
  and a reset between rows; rows that could change the client's or session's
  state run alone), recording each client's split and own errors and the
  servers' answer for each query of our split (per statement where we parse it,
  widened to balanced versioned comments) as `script` entries in
  `acceptance.golden.json`. The same record test loads `dumps/schemas/*.sql`
  into a scratch database as root, dumps them with each server's own mysqldump
  into `dumps/<schema>-84.sql` and `-80.sql` (file snapshots, so `pnpm
  oracle:mysql` rewrites them) and records each dump's split. Without the
  containers (bring-your-own servers) these are skipped with a note and the
  committed entries and dumps kept. `acceptance.test.ts` holds `split.ts` to
  the recorded splits without a server; `dump-corpus.test.ts` (with
  `dump-corpus.ts`, rewritten by `MYSQLDUMP_CORPUS_WRITE=1`) pins each dump
  query's outcome and holds the dumps to `parseScript`, `diagnoseScript`, the
  printer and `format`; `script.test.ts`, `script-print.test.ts` and
  `format.test.ts` hold the rest. `format`'s corpus suite is in
  `format-corpus.ts`, run from one `format-corpus.<set>.test.ts` per mode set
  (a single file ran past vitest's 60 s worker RPC limit; see
  `CONTRIBUTING.md`), and a test in `format.test.ts` fails if a mode set has
  no file.
- `src/sqlite/` — the SQLite dialect, shipped (L9) as `@parser-kit/sql/sqlite`
  and `@parser-kit/sql/sqlite/parser`, built slice by slice from the signed-off "SQLite dialect plan", the maintainers'
  published page (https://claude.ai/artifact/GzCSTy3ZQA7gLYn7waPpZn, shared by
  them; §5.1 has a card per PR). What a later slice needs from it is repeated
  here or in the code. SQLite 3.55 is the target, and what 3.39 accepts parses
  too (the union rule: a form either engine accepts parses). Built by slice:
  the lexer, the engine oracle, the expression grammar and printer, the DDL
  (L4: CREATE TABLE, CREATE INDEX, CREATE VIRTUAL TABLE, ALTER TABLE, DROP
  TABLE / INDEX), the session statements (L7: PRAGMA, transactions and
  savepoints, ATTACH / DETACH, VACUUM, ANALYZE, REINDEX, EXPLAIN [QUERY
  PLAN]), the queries (L5: SELECT, compounds, WITH, VALUES, FROM and
  joins, windows, subqueries, CREATE VIEW, DROP VIEW, CREATE TABLE … AS) and
  the DML and triggers (L6: INSERT / REPLACE with upserts and RETURNING,
  UPDATE, DELETE, WITH before each, CREATE / DROP TRIGGER) and the scripts
  (L8: sqlite3 CLI scripts with dot-commands, `format`, the dump fixtures).
  - The entries (L9): `ast.ts` lists the public AST types explicitly
    (`entry.test.ts` holds each rule file's exported types to it, less a
    named internal list per file). `Stmt` (grammar.ts) is every statement;
    `TableStmt` (tables.ts), `DmlStmt` and `SessionStmt` are its parts by rule
    file. `parser.ts` exports the parse-only `sqlite`, frozen, whose methods
    call the memoised factories (`createSqliteGrammar`, `createSqliteLexer`)
    on use and whose `lexer` / `scriptLexer` are frozen wrappers that build
    the lexers on first use, so nothing is built at import
    (`test/sqlite/lazy-entry.test.ts` checks it); `index.ts` spreads it into
    the full object with `stringify` (`SqlitePrinter.stringify`, which tells
    statements from expressions by `STATEMENT_KINDS`, kept exhaustive and
    disjoint from the expression kinds by type checks), `stringifyScript` and
    `format`, and exports the printer's option and input types under
    `/postgres`'s names. `complete` (`script.ts`, `sqlite3_complete`) is a
    public method of both objects; `diagnose` is the `statementsDiagnosis`
    root (see `script.ts` below), `parse` the `statements` root.
  - `lexer.ts` follows `tokenize.c`, checked against the engine: `"…"`,
    `` `…` `` and `[…]` names (`qident`; `[…]` ends at the first `]`),
    `'…'` strings with `''` only, `x'…'` blobs, numbers with `_` separators
    (each between two digits), `?`/`?NNN` and `:` `@` `#` `$` parameters
    with TCL suffixes (`$a::b(c)`), `--` and non-nesting `/* */` comments
    (an unterminated one runs to the end; `/*` as the last two characters is
    `/` and `*`). It has no context. Every error is SQLite's
    `unrecognized token: "<text>"`, spanning the bad token, which starts
    where `sqlite3_error_offset` points, and quoting the engine's text. A
    misplaced digit separator (`1_`, `1._5`) is no lexing error: SQLite
    reports it from the grammar, with offset -1, so the lexer hands the
    number out and `separatorError(text)` gives SQLite's
    message (quoting its half-dequoted copy: `1_2_` is `122_`). Things the
    engine showed that the plan's §2 didn't say: `#a` is a parameter (a lone
    `#` is the error); `\v` is whitespace only inside a run another whitespace
    character starts (`spaceReader`); a hex number running into name
    characters (`0x1g`, `0x1_`) is one error on 3.55 but a number and an alias
    on 3.39, so the lexer takes 3.39's split (not before a `$`, which 3.39
    reads as a parameter and refuses too) (those oracle rows are `only: "3.39"`); NUL
    is refused anywhere (the C API ends a statement there; a JS string has
    none). The parse stream folds unquoted names' ASCII letters;
    `rawName(token)` gives them back, and `sourceBetween(first, last)` the
    source text between two of its tokens, comments and spacing included
    (SQLite quotes a STRICT column's declared type, and keeps virtual-table
    arguments, as written). The parse streams read their text whole first
    (so core's lexer keeps its `createInputStream` scan fast path) and hand
    out tokens of their own (`ParseToken`) that carry this as fields: the raw
    name, the quote, the token before (`previousToken`) and the text read
    (`offsetOf`, `sourceBetween`, `scriptScanOf`). A parse token's side data
    is never kept in module-level WeakMaps keyed by token: one entry per token
    ever parsed made garbage collection most of `parse`'s cost (L10). Only a
    quoted name's quote still goes through one (`tokenQuotes`, which the tool
    lexers need too), and quoted names are rare. `mapped` caches one token: the
    streams are read strictly in order. `quoted.ts`'s reader isn't used: SQLite
    stops at a NUL, and `[…]` has no doubling.
  - `grammar.ts`: `createSqliteGrammar()` (no modes; built once) gives the
    `expression` root (one expression, the whole input), the `expr` rule, and
    the statement roots: `statement` (one statement, an optional `;`, the
    end) and `statements` (`;`-separated, empty ones skipped), over the
    `Statement` union (tables.ts's `Stmt`, session.ts's `SessionStmt`; each
    statement slice adds its type there). One dispatch (`oneStatement`'s
    `dispatch`) sends a statement to its slice by its first word (the session
    words to session.ts, the rest to tables.ts); EXPLAIN reads its statement
    through the same dispatch, so every later statement kind works under it.
    Each statement is read inside its own pending checks, which are raised
    before the next statement is read (SQLite prepares one at a time). One
    precedence-climbing loop over `BP`, the binding powers of `parse.y`'s `%left`/`%right` table (OR, AND, NOT,
    equality incl. IS/LIKE/BETWEEN/IN/ISNULL, comparison, bit, additive,
    multiplicative, `||`/`->`, COLLATE, prefix `- + ~`), hand-written so
    nesting costs few frames (1,000 levels of `(`, `-`, NOT and calls, and
    flat chains of thousands, parse and print). `parse.y`'s conflict
    resolution, all held to both engines' bytecode for every operator pair:
    the infix forms that start with NOT bind on their left at NOT's level;
    LIKE's pattern and ESCAPE, BETWEEN's high bound and IS's right operand are
    read at the comparison level (`a IS NOT NULL + 1` is `a IS NOT (NULL +
    1)`); BETWEEN's low bound above AND (an OR there is refused after the whole
    OR chain, where SQLite's LALR parser fails). Four refusals SQLite makes as
    it reduces a term, once the next token is read and only if that token can
    follow, are mirrored with that timing (pending checks, raised by the
    root): a misplaced digit separator (`separatorError`), `?0`/`?00`
    (`variable number must be between ?1 and ?32766`; `?32767` up is a
    runtime limit and parses), `#` and a digit (`near "#1": syntax error`),
    and an IN list whose items don't match a row value's size (`IN(...)
    element has N terms - expected M`). So `1_ + 1` reports the separator,
    `1_ )` the syntax error at `)`, `1_ !` the lexer error. The expression
    rules never backtrack (a test reads the file for `attempt(`/`tryParse(`),
    which keeps the pending list exact; a slice that needs backtracking
    around expressions truncates the list on rollback. A reserved word is
    refused after a dot too (`t.order`); a string is a name part where
    `parse.y`'s `nm` takes one (`'t'.a`, `IN 't'`) and a type or collation
    word (`ids`). L5 adds the subquery sites (`(` then SELECT, VALUES or
    WITH, which after `(` always starts a query though WITH is a name
    elsewhere; EXISTS, always the keyword; `x [NOT] IN (query)`) and OVER
    after a call (after FILTER), with the window-call checks: DISTINCT, then
    ORDER BY in the call (both on the call's reduction, overriding). A list of
    one subquery (`(a, b) IN ((SELECT 1, 2))`) stays an `in` list with no
    IN-terms check: 3.55 reads it as an IN-subquery, 3.39 checks its terms.
    **Pending checks, last message wins:** SQLite runs every parser action
    one token triggers and `sqlite3ErrorMsg` overwrites, so among checks
    raised on the same follower token the one reduced last wins unless its
    action yields to an earlier error. `pend(…, overrides)` records which: L5's
    checks override; L3's and L4's don't (L4's own pair, a shape rule
    replacing an unknown last table option, is decided in `tables.ts`).
    Probed: `select * from t on 1_ join u` reports the JOIN check, `create view
    z as select ?, 1_` the view's.
  - `tables.ts`: the DDL rules (`buildStatements`, given the expression rules
    and the pending-check hook by `grammar.ts`) and their AST (`Stmt`). Names
    are `parse.y`'s `nm` (the `column` list), types and collations `ids`, a
    DEFAULT word `id`; IF right after CREATE TABLE / INDEX / VIRTUAL TABLE or
    DROP TABLE / INDEX, and COLUMN right after ALTER TABLE … ADD / DROP /
    RENAME / ALTER, start their clause. ALTER TABLE has eight forms, four of
    them 3.55 only (DROP CONSTRAINT, ALTER [COLUMN] DROP NOT NULL and SET NOT
    NULL, ADD [CONSTRAINT nm] CHECK). Column constraints come in any order
    and repeat; `CONSTRAINT nm` is a constraint of its own; table constraints
    may go without commas (kept as `noComma`), and a comma may come before
    the first table option (`(a), STRICT`, kept as `optionsComma`). A
    trailing bare GENERATED ALWAYS of the type before AS is the generated column's (`always`), else
    it stays a type word, as `sqlite3AddColumn` trims it. Module arguments
    are kept as written, split at top-level commas. L5 adds CREATE TABLE …
    AS (`createTableAs`: AS only right after the name, no options), CREATE
    [TEMP] VIEW [IF NOT EXISTS] with a column list (the `eidlist` check), and
    DROP VIEW; queries (`select`) are routed by `grammar.ts`'s statement root.

    **Checks mirrored**, in SQLite's order and timing: as a constraint or list
    item is reduced (pending checks): COLLATE or a direction in a column-name
    list (`syntax error after column name "a"`), NULLS in a PRIMARY KEY or
    UNIQUE list, a DEFAULT that isn't constant
    (`sqlite3ExprIsConstantOrFunction`: no column, parameter or table, any
    function call without FILTER, after SQLite's parse-time folds of `x IN
    ()` and of an AND with an integer 0; RAISE parses, 3.39 takes it; the
    boundary, agreed in review: L4 mirrors those two folds and no more of
    SQLite's constant folder, so any further fold found later is accepted
    as a `lax` row with a note and a follow-up, while what doesn't depend on
    folding, columns, parameters, tables and FILTER, stays mirrored), DEFAULT and generated columns together, a bad storage word, a
    second generated clause on one column, a column
    REFERENCES of several columns, a FOREIGN KEY's column counts, an unknown
    table option before a comma. **L4 mirrors the end-of-statement shape
    rules** its statements raise, which L2 had left `invalid`: they depend on
    the tokens alone and nothing defers them (they fire even when SQLite reads
    its own schema). CREATE TABLE raises at most one, the first in
    `sqlite3EndTable`'s order (STRICT column by column: `missing datatype` /
    `unknown datatype for z.a: "<type as SQLite keeps it>"`; WITHOUT ROWID's
    AUTOINCREMENT, then its PRIMARY KEY; generated columns only), and it
    replaces an unknown last table option, whose check fired in the same
    reduction (SQLite keeps the last message). ADD COLUMN's `Cannot add a
    PRIMARY KEY / UNIQUE column` yields to the column's own checks
    (`sqlite3AlterFinishAddColumn` returns once one is set). CREATE INDEX
    refuses NULLS (before its table is looked up). Rules that come from name
    resolution stay `invalid`. L5 mirrors CREATE VIEW's `parameters are not
    allowed in views` on the same test (`sqlite3CreateView` raises it first,
    before any name lookup; only a parameter that got a number counts:
    `?0`/`?00` and `?N` past the limit don't, so `create view z as select ?0`
    keeps `?0`'s check). L6 mirrors `trigger cannot use variables` on the
    same test. DROP TRIGGER (L6) is read here beside DROP VIEW; CREATE TRIGGER
    is `dml.ts`'s, reached through the kit's `trigger` hook.
  - `select.ts` (L5): the query rules (`buildQueries`) and their AST, shaped
    after MySQL's for S5: a `Query` (WITH, a body, ORDER BY and LIMIT of the
    whole) over a body of SELECTs and VALUES chained by set operations to the
    left (a oneselect is never parenthesised, so a set operation's right side
    never is one); FROM is a flat list of items, each with its join (`,` or up
    to three words and JOIN), ON or USING (ON after a comma too); parentheses
    in FROM are kept (`parens`), since `(t join u) x` is a nested subquery to
    SQLite. Spellings kept: AS, the join words, `LIMIT a, b`, UNION ALL,
    MATERIALIZED. **WINDOW, OVER and FILTER** are keywords only where
    `tokenize.c` makes them so: OVER right after `)` and before `(` or a
    name-like token, FILTER right after `)` and before `(`, WINDOW before a
    name-like token and AS, anywhere (`create table z(a int window x as (1))`
    fails at `window`); comments don't count. The lexer's `previousToken`
    gives the token before; `tokens.ts`'s `windowKeyword` decides, `nameLike`
    is what `getToken` counts as a name (the `window` position's complement),
    and every reader that takes a bare word as a name, in `grammar.ts`,
    `tables.ts`, `select.ts` and `session.ts`, calls `nameAt` (a test holds the
    files to it: no `isNameIn(` there; `savepoint window x as` fails at
    `window` as SQLite does). **Checks mirrored**, each overriding, with SQLite's
    timing: the compound clause order (`parserDoubleLinkSelect`, once the whole
    query is reduced, naming the last offender and the operator after it,
    ORDER BY over LIMIT), an unknown join type (`sqlite3JoinType`, once the
    token after JOIN is read: quoted words and contradictions refused), ON or
    USING on the first FROM item, an unsupported frame (`sqlite3WindowAlloc`;
    a frame with only a start ends at CURRENT ROW). Not mirrored: `all VALUES
    must have the same number of terms` (3.55 refuses mid-statement, 3.39
    parses: the union rule accepts, rows `only: "3.39"`), limits, name checks
    (`duplicate WITH table name`, `no such window` / `cannot override` in a
    WINDOW clause, `stopped`), and what a view body defers (NATURAL with ON,
    RANGE offsets without one ORDER BY term, HAVING without GROUP BY: `invalid`).
  - `session.ts` (L7): PRAGMA, BEGIN / COMMIT / END / ROLLBACK, SAVEPOINT,
    RELEASE, ATTACH, DETACH, VACUUM, ANALYZE, REINDEX and the EXPLAIN [QUERY
    PLAN] prefix (`SessionStmt`). Names are `nm` (the `column` list) except two
    slots of their own: a PRAGMA value (`nmnum`: also ON, DELETE and DEFAULT;
    position `pragma_value`) and the name right after RELEASE or ROLLBACK TO
    (SAVEPOINT is the keyword there; position `release`). A PRAGMA number is an
    INTEGER or FLOAT token only, its sign kept apart (`- 1` is `-1`): a
    digit-separated one is a QNUMBER, which only expressions take (3.55 says
    `near "1_000"`, 3.39's tokenizer refuses it). ATTACH and DETACH take
    expressions (a bare name there is read as a string after the parse). An
    optional keyword is taken as soon as it's seen, as Lemon shifts it:
    `release savepoint` and `rollback to savepoint` are incomplete, `attach
    database as x` fails at `as`, a transaction name comes only after
    TRANSACTION and can't be TO. EXPLAIN comes once. The sweep (both engines,
    every form and name slot) found no check raised while SQLite parses these
    statements: every refusal is a syntax error, and what SQLite reports after
    the parse (`unknown database x`, `no such table: x`, `unable to identify
    the object to be reindexed`, a name ATTACH resolves) is `invalid`.
  - `dml.ts` (L6): INSERT / REPLACE (OR and a conflict action, INTO required,
    `[schema.]t`, an alias with AS only, an `idlist` of columns, DEFAULT
    VALUES or a query, an upsert chain where only the last may lack a target,
    RETURNING), UPDATE (OR, AS, INDEXED BY / NOT INDEXED, SET items `a = e`,
    `a == e` or `(a, …) = e` (`list` kept for one column), FROM through
    `select.ts`'s `from`, WHERE, RETURNING), DELETE (FROM, AS, INDEXED BY,
    WHERE, RETURNING), and CREATE TRIGGER (`DmlStmt`); `grammar.ts`'s dispatch
    reads a statement's WITH once and hands it to INSERT, REPLACE, UPDATE or
    DELETE, else to the query (`select.ts`'s `query(ctx, w)`); a query's WITH
    never takes DML. No ORDER BY / LIMIT on UPDATE or DELETE (optional build).
    **The upsert's ON:** after INSERT … SELECT … FROM, an ON after an item
    that has no ON or USING yet is the join's, as SQLite's LALR parser reads
    it (`select * from t on conflict do nothing` fails at DO); `select.ts`'s
    FROM reader already takes it, so an upsert follows a query only after
    WHERE, GROUP BY, HAVING, WINDOW, ORDER BY, LIMIT, a join's ON or USING, or
    no FROM. **Trigger bodies** are the same readers in trigger mode: SELECT
    (WITH allowed), VALUES, INSERT / REPLACE, UPDATE (FROM allowed), DELETE,
    each ending in `;`; no DEFAULT VALUES, no WITH before DML, no RETURNING
    on UPDATE or DELETE (syntax errors); a target's AS alias is 3.55 only. END
    is a plain name inside a step; the body's END is the first `end` after a
    step's `;`. **Checks mirrored**, with SQLite's timing: `N columns assigned
    M values` for a SET list whose value isn't a subquery (a row value counts
    its items, anything else one; a subquery is counted at code generation:
    `invalid`), as the item is reduced (overriding); in a body, INDEXED BY /
    NOT INDEXED (the `tridxby` reduction, overriding), RETURNING on INSERT
    (overriding), and, as the step reduces at its `;`, a qualified target and
    NULLS in the first upsert's target (yielding to an earlier message: `…
    where 1_;` reports the separator; 3.39 raises the qualified-name check as
    the name is read); a TEMP trigger's qualified name once BEGIN is read
    (overriding); and, under L4's precedent, `trigger cannot use variables`
    at the end (any parameter that got a number, as in CREATE VIEW). At the
    end of input inside a body, SQLite's virtual `;` ends the step, so its
    checks fire before `incomplete input` (`endStepAtEnd`). Not mirrored:
    `all VALUES must have the same number of terms` (union rule, `only:
    "3.39"`), upsert NULLS outside a trigger, RETURNING's `TABLE.*`, `ON
    CONFLICT clause does not match`, `N values for M columns` (all after the
    table lookup: `invalid`), and the trigger header's name checks
    (`stopped`).
  - `script.ts` (L8): sqlite3 CLI scripts. `complete(text)` is
    `sqlite3_complete`: a port of 3.55's complete.c state machine (NOTHING,
    START, NORMAL, EXPLAIN, CREATE, TRIGGER, SEMI, END), so a statement ends at
    a `;` outside quotes and comments, or at `;` END `;` once CREATE [TEMP]
    TRIGGER (after an optional EXPLAIN …) began it; a `--` comment with no line
    break after it, or any quote or comment left open, is incomplete.
    `scanScript(text)` runs it over a whole text with shell.c's
    `process_input` line rules: a line whose first character (column 0) is
    `.` while the CLI's buffer is empty is a dot-command, one starting with
    `#` there is dropped, and the buffer empties at a line end where it is
    complete, or only whitespace and comments. It returns those CLI lines and
    the statement ends (the offset after each `;` that ends one). Probed on the
    real 3.55 CLI (`sqlite-tools-linux-x64-3550000.zip`): `select 1\n.print x`
    reads `.print x` as SQL (`near "."`), as does an indented `.print`; the
    machine counts `\v` as "other" (`select 1; \v` then a `.print` line is SQL)
    while the CLI's blank-line test counts it as whitespace (a line of only
    `\v` leaves the buffer empty, and an empty buffer takes a line without its
    leading whitespace, so a `\v` there, even at the very start, is no
    "other"; a line of `;` and `\v` keeps the buffer, as the CLI does: `;` is no
    blank); a dot-command keeps a `\r` the CLI doesn't drop (the one before a
    line's `\n` goes; a last line with no `\n` keeps it), which the printer and
    `format` write back with one more before a line break; the `go` and `/` terminator lines are not
    compiled into the stock CLI (`SQLITE_SHELL_LEGACY_COMMAND_TERMINATOR`), so
    they are SQL; 3.55's heredocs (`.read`, `.check`, `.import` with `<<MARK`)
    are not read (a follow-up): a dot-command is one line. The script lexers
    (`lexer.ts`'s `scriptLexer` and `scriptParseLexer`) read their whole input,
    run `scanScript` once and hand each dot-command line out as one
    `dotcommand` token and each `#` line as a `comment` (two readers before
    every other, keyed by row at column 0, so core's rewinds can't confuse
    them; no SQL rule runs inside the line). `grammar.ts`'s `script` root
    reads statements and `DotCommand` items (`{ kind: "dotCommand", text, span
    }`, the line from its `.`, without a `\r` before its `\n`); its diagnosis
    reports one error per failed statement and resumes after the first `;`
    token at or after the error that `scanScript` ends a statement at (for a
    trigger, the one after its END; never an end complete.c finds inside a
    parameter's TCL suffix, `$a(;)` and the `@`, `:` and `#` forms alike), or at a dot-command, dropping lexer errors met while
    skipping. That differs from the CLI, which skips the rest of the chunk it
    read. A statement the CLI splits is refused (`a statement can't run
    over a sqlite3 CLI line`): the CLI runs what it has read at each line end
    where its buffer is complete (`scanScript`'s `breaks`), so a statement with
    a break inside never reaches SQLite whole. complete.c can miss a trigger
    whose head holds a `\v` (`create \vtrigger …`) and end it at a `;` in its
    body when the body goes on to the next line. `statement` and `statements` are unchanged (`statements`' `diagnose`
    still stops at the first error, and `parse` uses `statements`); the
    `statementsDiagnosis` root (L9) is `sqlite.diagnose`: it recovers as
    `script` does, sharing `skipStatement`, with no CLI lines, over
    `recoveringParseLexer`, which reads the whole input first and records
    `statementEnds(text)` (the complete.c machine without CLI lines) where
    `scriptScanOf` finds it. sql.js 1.8.0 has no `sqlite3_complete`, so
    completeness is checked on 3.55 only.
  - **Quotes are kept** (the `Expr` names' `quotes`, a call's or collation's
    `quote`): with DQS on (the default build, and 3.39 here) an unknown
    `"x"` falls back to the string `'x'` while `x`, `[x]` and `` `x` `` are
    errors, and a bare `true` is the constant where `"true"` is a column, so
    a parsed name prints in its own quote. A built name with none prints
    bare where its position takes the word, else double-quoted.
  - `print/`: `createSqlitePrinter()` prints an expression (`expr`), a
    statement (`stmt`) and statements (`statements`, with `semicolons`:
    `print/tables.ts` for the DDL: a table's elements one per line when it
    doesn't fit, spellings kept: TEMP or TEMPORARY, COLUMN, a missing comma,
    module arguments as written; a built DEFAULT that isn't a literal, a signed
    literal or a word is parenthesised; `print/session.ts` for the session
    statements: one line, spellings kept (`=` / `==` / `(…)`, a PRAGMA sign,
    COMMIT or END, TRANSACTION, SAVEPOINT, DATABASE, a BEGIN mode), ATTACH's
    and DETACH's first expression parenthesised when, with no DATABASE, its
    first printed token would be a bare `database`), keywords
    upper case, spellings as written (`==`/`=`, `!=`/`<>`, ISNULL/NOTNULL/NOT
    NULL, DISTINCT/ALL, ASC/DESC, number and parameter text). `levels.ts`
    holds each node's head (its top operator's binding power) and tail (how
    far its last operand reaches) and the open-LIKE rule (an ESCAPE after an
    unwrapped LIKE at a pattern's end would attach to it); a child is wrapped
    where the grammar would read the text otherwise, and a left operand whose
    head is below its parent's always (`(a ISNULL) * 2`). Infix chains print
    down their left spine in a loop. `names.ts` quotes by position.
    `print/query.ts` (L5) prints queries, a clause per line when they don't
    fit, spellings as written, and refuses trees no text reads back as (a
    join on the first FROM item, ON with USING, join words `sqlite3JoinType`
    refuses, a set operation on a right side, ORDER BY or LIMIT after VALUES,
    a frame SQLite refuses, `LIMIT`'s comma form without an offset). The
    window words in printed contexts: a bare alias `over` that would follow
    `)` and come before a name-like token (the WINDOW clause, a JOIN_KW join),
    and in the DDL printer a bare `window` column or type word before one more
    word and a generated column's AS, are double-quoted; only a built tree can
    hold one (the text it came from would have failed), so a parsed tree
    prints back to itself. **Printing renames unaliased result columns:**
    SQLite names them by their text (`select (a) + (b)` names its column `(a)
    + (b)`, printed `a + b`), so an outer query that names such a column of a
    subquery, CTE or view by its text no longer resolves after printing; such
    rows are `unprinted`. `print/dml.ts` (L6) prints DML and triggers, a
    clause per line when they don't fit (a trigger's header, BEGIN, a step per
    line, END), spellings as written (REPLACE or INSERT OR REPLACE, `==`, a
    one-column list, TEMP or TEMPORARY, FOR EACH ROW, a missing timing), and
    refuses trees no text reads back as: what the grammar refuses (REPLACE
    with OR, an upsert after DEFAULT VALUES or after one without a target,
    empty lists, a body step's own WITH, DEFAULT VALUES, RETURNING or INDEXED
    BY), what a mirrored check refuses, and an INSERT … SELECT whose FROM's
    last item would take the upsert's ON. `script` (L8) prints a script's
    items one per line, every statement ended by `;` (a dot-command after an
    unfinished statement would be SQL), a dot-command as its text (refused when
    it isn't one line starting with `.`; a text ending in `\r` gets one more
    `\r` before a line break, since the CLI drops one there). `print/format.ts` is `format`:
    PostgreSQL's comment placement (src/postgres/print/format.ts, its source)
    less COPY and psql: a comment on a statement's last row trails it, any
    other between items leads the next on its own line, one inside a
    statement moves before it, except inside a virtual table's module
    argument, which the tree keeps as written, so it stays there; `#` lines
    stay at column 0; an unterminated block comment at the end leaves the
    output without its final line break. One shared placement for PostgreSQL,
    SQLite and MySQL is an S5 follow-up.
  - `tokens.ts` holds the token predicates, `nameText`, the parse-context
    helpers (copied from MySQL's while `src/shared/` is locked; a follow-up
    for S5), `isNameIn(token, position)`, and (L5) `nameAt(ctx, position)`,
    `windowKeyword(ctx)` and `nameLike(token)`, which every bare-name reader
    uses (the `select.ts` bullet above says why). `lexer.ts`'s `quoteOf(token)`
    gives a quoted name's quote. A `.` before a digit is a number's even
    after a name (`t.1` is `t` and `.1`).
  - `engine-lists.ts` is generated (`scripts/sqlite-keywords.mjs`) from the
    oracle's `engine-lists.golden.json`: the 147 keywords
    `sqlite3_keyword_name` lists on 3.55, and per recorded name position
    (`column`: `create table z(<word> int)`; `alias`: `select 1 <word>`,
    counted only when the result column is named by the word, since `select 1
    isnull` prepares as a postfix operator) the keywords each engine refuses
    there; L3 added the expression positions (`expr`, `qualifier`, `member`,
    `function`, `collation`, `type`, `intable`), each probed where the engine
    looks the word up as that kind of name. `keywords.ts` derives two sets
    per position: `PARSER_REFUSES` (both engines refuse: the union rule, so
    `left(1)` parses) and `PRINTER_QUOTES` (either refuses, so printed SQL
    reads back on 3.39; they differ only for `function`, where 3.39 refuses
    the JOIN_KW words). Its older names follow the printer's rule
    (`NOT_COLUMN_NAMES`, 58 on both;
    `NOT_BARE_ALIASES`, 70: those, the `JOIN_KW` words, INDEXED and
    LIKE/GLOB/REGEXP/MATCH, which after an expression are operators), so
    printed SQL reads back on 3.39 too. `JOIN_KW` (seven words) is a grammar
    class, written by hand. L4 added the DDL positions: `head` (right after
    CREATE TABLE and the like: the column list and IF), `altered` (right after
    ALTER TABLE … ADD and the like: and COLUMN) and `default` (a DEFAULT
    word: the column list and JOIN_KW, not NULL; the printer's set adds NULL
    and CURRENT_* by hand, which the probe prepares as literals). L7 added
    `pragma_value` (`pragma x = <word>`: the column list less ON, DELETE and
    DEFAULT) and `release` (`release <word>`: the column list and SAVEPOINT);
    the other session slots read `column`, ATTACH's and DETACH's `expr`. L5
    added `tableAlias` (a bare table or subquery alias: `ids`, as `type`),
    `cte` (the column list and RECURSIVE; it applies only to the first CTE name
    with no RECURSIVE before it, since RECURSIVE is the keyword only right after
    WITH: every other CTE name reads `column`), `window` (the first WINDOW-clause name or an
    OVER name: the column list, FILTER and INDEXED, exactly what the tokenizer
    doesn't count as a name; a later WINDOW-clause name reads `column`) and `windowBase` (OVER's base window: the column list,
    GROUPS, PARTITION, RANGE, ROWS); an `AS` alias, a FROM table, a table
    function, INDEXED BY, USING and view or CTE columns read `column`, `t.*`
    reads `qualifier`, a view name `head`. Every other DDL slot reads
    `column`, `type`, `collation` or `expr`. L6 added no position: every DML
    and trigger slot reads `column` but a trigger's name (`head`; after IF NOT
    EXISTS `column`, as a view's) and
    RETURNING's bare alias (`alias`), probed with all 147 keywords on both
    engines. Later slices add positions to
    `POSITIONS` in `oracle.test.ts`; a position not yet recorded quotes on the
    strictest recorded list.

  `test/sqlite/` holds its tests: `lexer.test.ts` (each case marked `//
  probed` was prepared on both engines), `lexer-cases.ts` (whole statements,
  each valid up to its bad token), `lexer-reference.test.ts` (the lexer on the
  published core 0.3.1), `keywords.test.ts`, `tokens.test.ts`;
  `expression.test.ts` (trees, groupings, the four checks and their timing,
  depth), `expression-print.test.ts` (P1–P4 through `harness/` with
  `../sqlite-adapter.ts`, the parity goldens `test/parity.sqlite.*.golden.json`
  and the family golden `test/stringify.sqlite.expr.golden.sql`, over
  `expression-corpus.ts`), `property.test.ts` (R1 over `arbitraries.ts`,
  which builds text from the binding powers by its own rules),
  `precedence-matrix.test.ts` (the matrix and span wrapper below, without an
  engine); `tables.test.ts` (DDL trees, every check with its timing),
  `tables-print.test.ts` (P1–P4 over `tables-corpus.ts`, the family golden
  `test/stringify.sqlite.tables.golden.sql`; the statements' parity entries
  are appended by `expression-print.test.ts`, the one writer of each parity
  golden), `quoting.test.ts` (built names in every DDL and query position),
  `schema-normalise.test.ts`, `property.test.ts`'s DDL R1 over
  `table-arbitraries.ts`; `session.test.ts` (session trees and refusals,
  the session rows' rules: a PRAGMA first, no process-wide pragma),
  `session-print.test.ts` (P1–P4
  over `session-corpus.ts`, the family golden
  `test/stringify.sqlite.session.golden.sql`, built names in every session
  slot, the NotPrintable guards), `property.test.ts`'s session R1 over
  `session-arbitraries.ts`; L5's `select.test.ts` (query trees, every check
  with its timing and the last-wins rule, the window keywords, depth, WITH
  before DML), `query-print.test.ts` (P1–P4 over `query-corpus.ts`,
  the family golden `test/stringify.sqlite.query.golden.sql`, the window
  words printed, NotPrintable guards), `column-names.ts` with
  `column-names.test.ts` (the naming rule below), `property.test.ts`'s query
  R1 over `query-arbitraries.ts`; L6's `dml.test.ts` (DML and trigger trees,
  every check with its timing, the upsert's ON, END in a body, depth),
  `dml-print.test.ts` (P1–P4 over `dml-corpus.ts`, DROP TRIGGER included,
  the family golden `test/stringify.sqlite.dml.golden.sql`, NotPrintable
  guards), `property.test.ts`'s DML and trigger R1 over `dml-arbitraries.ts`;
  L8's `script.test.ts` (the machine, the CLI lines with each probed case
  marked `// probed (3.55 CLI)`, the script lexers, the script root and its
  recovery), `script-print.test.ts` (P1–P4 over `script-corpus.ts` and the
  dumps, the family golden `test/stringify.sqlite.script.golden.sql`, the
  dot-command guards), `format.test.ts` (the shared format invariants over
  every corpus, with a comment before every token, at four layouts, and each
  placement rule), `dump-corpus.test.ts` (the dump fixtures below),
  `property.test.ts`'s script R1 over `script-arbitraries.ts`; the coverage
  battery `test/sqlite-coverage.ts` (tables and indexes, virtual tables,
  ALTER/DROP, queries, views, pragmas and session, DML, upserts, triggers,
  dumps); the dump fixtures `test/sqlite/fixtures/dump/` (the real sqlite3
  3.55 CLI's `.dump` of each source in `sources/`, made as that folder's
  README says, never by `-u`; `pnpm oracle:sqlite --dumps` is the fallback
  for a machine without the CLI and must write the same bytes; Chinook is MIT,
  `LICENSE-chinook.md`); and the engine oracle:
  - **Engines.** SQLite 3.55.0 (`@sqlite.org/sqlite-wasm` 3.55.0-build1, DQS=0
    compiled in, `ENABLE_UNKNOWN_SQL_FUNCTION`, which acts only under
    `EXPLAIN`) and 3.39.3 (`sql.js` 1.8.0: DQS on, no FTS5, no error offset;
    its `prepare` ignores the tail, so the oracle reads statements with
    `iterateStatements`). Both are devDependencies, run in-process and pinned in
    `scripts/sqlite-oracle.json`; the WASM build needs Node >= 22, so nothing in
    the ordinary suite imports either (only `oracle.test.ts`'s suite, skipped
    unless `SQLITE_ORACLE=1`, and the runner's engine-checking modes do).
  - **`oracle.test.ts`** (`pnpm oracle:sqlite`; `--update` regenerates)
    prepares every row of `oracle-corpus.ts` on both engines against
    `fixtures/schema.sql` (`schema-floor.sql` for 3.39), statement by
    statement, never stepping (only the checks below run statements), and
    pins each engine's answer (class, message,
    3.55's `sqlite3_error_offset` in UTF-8 bytes, which statement failed, how
    many were read) in `acceptance.golden.json`, and the keyword probes in
    `engine-lists.golden.json`. `expr` rows (`expression-rows.ts`) are sent
    as `SELECT <expr>`, a newline and `AS v` (so a trailing word isn't an
    alias and a `--` comment can't swallow the end); their `expect` is what
    the parser does (it parses what either engine's grammar took, `only`
    naming the one), and `acceptance.test.ts` also holds the parser's error to
    3.55's (its message where that isn't a plain syntax error, and its offset,
    unless the row's `offset` says why not). It holds the expression grammar
    to the engines' bytecode (`EXPLAIN`, all columns but `addr`): every text
    of the operator-pair matrix (`precedence-matrix.ts`, generated from
    `BINARY_BP` and the forms, so a precedence change can't regenerate into
    agreement) and every parsed `expr` row but the depth rows, where the
    engine can explain it (the others are counted), compiles as its text with
    every operand wrapped in parentheses by the parser's spans, and as its
    printed form; and generated constants (`arbitraries.ts`) evaluate as their
    printed form. Check 1 for queries (L5) explains every accepted query row
    (`query-rows.ts`: every form, each check with its timing, the window
    keywords in each context, a table of name probes in every query slot) and
    its printed form (widths 80 and 1) on each engine that accepted it: the
    programs must match, and the result-column names where they can't depend
    on spelling (`column-names.ts`: aliased items, bare column references,
    stars over tables only). Check 3 (L4) runs every accepted `stmt` row that
    holds no query (`table-rows.ts`: the DDL, each check with its timing, a
    table of name probes in every DDL slot; L5's views, CREATE TABLE … AS and
    DROP VIEW) and its printed form (widths 80 and 1) in fresh
    databases on the fixture schema and compares their schemas: every schema's
    `sqlite_schema` rows, `pragma_table_list`, and per table and index
    `pragma_table_xinfo` / `index_list` / `index_xinfo` / `foreign_key_list`,
    types and defaults normalised (`schema-normalise.ts`), plus the bytecode of
    probe queries over what no pragma shows (CHECK and generated expressions,
    index expressions and WHEREs, each column's collation), and every stored
    table and index statement must parse. Views (L5): each view's
    `pragma_table_xinfo` and the bytecode of reading it, its stored statement
    parsed; a view or CREATE TABLE … AS table's column named from its query's
    text is compared by position (the CTAS names come from the row's parsed
    tree, since SQLite stores a synthesised CREATE TABLE). A run-time error (an unknown module,
    a STORED column added) must be the same for both forms. Conflict clauses,
    constraint names and deferrability no pragma shows are held by P2. Check 3
    leaves out session statements by the parsed tree's kind (the text's kind
    strips EXPLAIN) and runs an EXPLAIN of one DDL statement on its statement
    alone. Check 1 for the session rows (`session-rows.ts`, L7) compiles every
    statement the parser reads (`accepted` or `invalid`) and its printed form
    (widths 80 and 1), statement by statement, and an EXPLAIN's statement on
    its own (with QUERY PLAN, its plan rows too; an EXPLAIN over a query,
    L5, or over DML, L6, too; an EXPLAIN of CREATE TRIGGER goes to the
    trigger check): the same bytecode, or the
    same error; a row with a PRAGMA on fresh connections, the others on one
    connection per engine. The PRAGMA read-back runs each accepted PRAGMA
    row's pragmas and their printed forms on fresh connections, then reads
    each pragma back: the same rows and errors. A row that reads back nothing
    (an unknown pragma, the probe for the grammar's value forms; a setter with
    no getter) says why in its `readback`, and the check fails on one that
    doesn't, so every value spelling is also a row on a pragma with a value
    (`user_version`, `cache_size`, `foreign_keys`, `journal_mode`, …). No row
    names a pragma that changes process-wide state (`BANNED_PRAGMAS`). These
    checks, check 3 and the constant evaluation (on the shared connection,
    which a constant SELECT leaves as it was) are the only steps that run
    statements; a CREATE TABLE … AS row steps its query in check 3, so every
    CTE in one carries a LIMIT (`acceptance.test.ts` fails one that doesn't:
    a CTE recurses by naming itself, RECURSIVE or not). L6's checks (rows in
    `dml-rows.ts`, each one statement on the fixture tables): **check 1 for
    DML** compiles every accepted INSERT / REPLACE / UPDATE / DELETE row and
    its printed form (widths 80 and 1) on the shared connection, and compares
    RETURNING's column names (`comparableReturning`); **the effect check**
    (after MySQL's M6a) runs each accepted DML hand row and its printed forms
    on fresh connections on the fixture schema and `fixtures/data.sql`, and
    compares the error, `changes()`, the RETURNING rows and every table's rows
    (`effectUnrunnable` skips volatile calls); **the trigger check** creates
    each accepted CREATE TRIGGER hand row and its printed forms on seeded
    connections, compares the schema row, the stored text's tree (TEMP, IF
    NOT EXISTS and the schema aside: SQLite stores `CREATE TRIGGER` and the
    text from the unqualified name), the `EXPLAIN` of a statement that fires
    it (trigger subprograms show in it on both engines; `Trace` rows' `p4`,
    the step's text, and virtual-table addresses aside) and the tables after
    running it. Check 3 leaves DML and CREATE TRIGGER rows out (DROP TRIGGER
    stays in it). So DML rows, trigger bodies and CREATE TABLE … AS rows
    carry a LIMIT on every CTE anywhere in their tree (`unboundedSteps`).
    A row with `unprinted` (why) is left out of the round trips and check 3: two STRICT types only 3.39
    passes, by its text trim of a trailing `always` / `generated`, which reads
    the spacing printing changes. A `stmt` row's `expect` follows
    the union rule over the engines that didn't stop (`stopped`), and
    `acceptance.test.ts` holds the parser's error to 3.55's message and
    offset. It also
    prepares each `invalid` SELECT as a `CREATE TEMP VIEW` body, where
    neither engine resolves names, and fails if the message still fires.
    `acceptance.test.ts` holds the rows, their notes
    and the lexer to the goldens with no engine: the lexer fails exactly where
    the engines' tokenizer does (message and offset) and reads all of what
    either engine parses, with `only` naming the one engine that parsed.
    `oracle-runner.test.ts` pins `scripts/sqlite-oracle.mjs`'s report checks
    (the regenerate gate and the no-tests-ran guard), and
    `oracle-classes.test.ts` the classifier's engine-free parts (statement
    kinds, kind- and engine-keyed rules, whether an answer read the whole
    text). **Scripts (L8):** `script` rows (`script-rows.ts`) and `dump` rows
    (each fixture by file name) sit outside `ORACLE_ROWS`, with their entries
    after every other in `acceptance.golden.json`: the oracle splits each text
    with 3.55 itself (from each statement's start, `sqlite3_prepare_v3`'s tail,
    or where it refuses the statement, the first `;` that `sqlite3_complete`
    completes it at, as the CLI cuts its input before preparing; a rest no `;`
    ends is marked `rest`) and records each statement's UTF-8 range (first
    token to the end of its `;`), for a script each statement's answers on
    both engines and `sqlite3_complete` for every prefix ending at a `;`;
    `acceptance.test.ts` holds `complete`, `scanScript` and the `script` root to
    them (`scanScript`'s ends at `;` tokens: complete.c also ends one at a `;`
    inside a TCL parameter's `$a(;)`, which prepare reads as one token), and
    `dump-corpus.test.ts` the dumps. `readAll`'s trigger-END rule is held to
    `scanScript` on every `stmt` and `script` row (`oracle-classes.test.ts`). The oracle also holds
    `scripts/sqlite-dump.mjs` (shell.c's `.dump`, with no engine import) to
    every committed dump byte for byte, runs each dump on a fresh database
    (DEFENSIVE off) and checks it dumps to itself, and runs its formatted text
    to compare the schema rows, the stored statements by tree and every
    table's rows. `scripts/sqlite-oracle.json` pins `ENABLE_FTS5` and
    `ENABLE_RTREE` for the dumps.
  - **Classes** (`oracle-classes.ts`, from a census of every `sqlite3ErrorMsg`
    reachable from `prepare` in the 3.55.0 source). Timing decides:
    `rejected` (tokenizer or LALR driver); `check`, a shape rule raised before
    the statement's last token (or at the end but still inside a view body),
    which the parser mirrors by rejecting, its row noted `parse-check: <name>`
    (named apart from MySQL's `check:`, which marks the opposite: a refusal
    after the parse); `stopped`, a name check raised partway through (`table t
    already exists`, `duplicate column name`), after which the engine read
    nothing, so the answer constrains nothing (`stopped:` note, and a DDL row
    may collide with a fixture name only then); `invalid`, raised by the final
    action or later (resolution, codegen), so the parser accepts, including
    end-of-statement shape rules raised after a name lookup (marked `shape`
    there); L5 mirrors `parameters are not allowed in views` in `create_view`
    (`view parameters`), L6 `trigger cannot use variables` in
    `create_trigger` (`trigger variables`) and decided the upsert target's
    NULLS and RETURNING's `TABLE.*` stay `invalid`; L4 widened
    `check` to the end-of-statement rules the tokens alone decide and nothing
    defers, in their own statement kind only (`create_table`: STRICT types,
    WITHOUT ROWID's key and AUTOINCREMENT, generated columns only;
    `alter_add_column`: a PRIMARY KEY or UNIQUE column; `create_index`:
    NULLS);
    and `limit`, a size limit, runtime or fixed (`lax: limit` note: the parser
    doesn't mirror it). A message can change class by statement kind (`no
    such table` is `stopped` in CREATE TRIGGER, `invalid` elsewhere), by
    engine (`all VALUES must have the same number of terms`: `check` on 3.55,
    `invalid` on 3.39; ADD COLUMN's table lookups, `no such table` among
    them, are `stopped` on 3.39, which runs them at ADD) or within one kind
    (ADD COLUMN's table lookups on 3.55, and its column checks, `duplicate
    column name` and `no such collation sequence`, on both, which run once the
    column's definition is read: partway at a constraint, or by the final
    action; `no such column` in
    CREATE TABLE, `N columns assigned M values`, `ORDER BY may not be used
    with non-aggregate f()`, `no such window`, `cannot override … of window`,
    the variable-number message for `?0` against past `?32766`): the row then
    resolves it (an `sql` row's `expect`/`v339`, a `lex` row's `classes`). A
    message no rule covers fails the oracle. Fixture names (`t`, `u`, `ti`,
    `v`, `log`, `tr`, `ft`, `aux`, `at`) are reserved.
  - **Spike answers** (L2): both engines load under vitest on Node 22 and 24;
    `EXPLAIN` output is stable across connections on each engine;
    view and trigger bodies are not name-resolved on either; ALTER COLUMN
    SET/DROP NOT NULL is refused on 3.50.4 and accepted from 3.52.0 (rows
    `only: "3.55"`); 3.39 has no digit separators, no ORDER BY in a call and
    none of the new ALTER forms, says `parser stack overflow` at about 94
    nesting levels (3.55: `Recursion limit` at 2,500), and raises the trigger
    qualified-name check and ADD COLUMN's table lookup earlier.
- `src/sqlserver/` — the SQL Server dialect (2022, plus what 2019 accepts),
  shipped (T10) as `@parser-kit/sql/sqlserver` and
  `@parser-kit/sql/sqlserver/parser`: the lexer, the expression grammar and printer,
  CREATE TABLE, ALTER TABLE and CREATE INDEX, and queries and views (SELECT
  with its clauses, set operations, WITH, subqueries, CREATE / ALTER VIEW;
  PIVOT / UNPIVOT, TABLESAMPLE, FOR SYSTEM_TIME, the row sources, `{oj}`, FOR
  XML / JSON / BROWSE, OPTION and WITH XMLNAMESPACES), scripts (T6a:
  GO-separated batches, DROP, SET and USE, `format`), the other DDL and
  security (T8: schemas, types, sequences, synonyms, databases, users, roles,
  logins and GRANT / DENY / REVOKE), DML (T7: INSERT, UPDATE, DELETE,
  MERGE, OUTPUT, TRUNCATE TABLE) and procedural code (T9: module bodies as
  statements, WHILE, labels and GOTO, RETURN, WAITFOR, TRY…CATCH, THROW,
  RAISERROR, transactions, cursors, EXEC's WITH / AT / AS forms, EXECUTE AS,
  REVERT, SET on a variable's member).
  - The entries (T10), as MySQL's M9: `ast.ts` lists the public AST types
    explicitly (`entry.test.ts` holds each rule file's exported types to it,
    less a named internal list per file). `Stmt` (grammar.ts) is every
    statement; `ScriptItem` (script.ts) is a `Batch<Stmt>`, what `parseScript`
    returns, so unlike the other dialects a statement isn't a script item.
    `dialect.ts` builds the parse-only object for a QUOTED_IDENTIFIER setting
    (`parserFor`, memoised by `modeKey`; every method builds its grammar or
    lexer on first use, so nothing is built at import, as
    `test/sqlserver/lazy-entry.test.ts` checks); `parser.ts` exports the
    default parse-only `sqlserver`; `index.ts` builds the full objects over
    those with the one printer (`createSqlserverPrinter`, the same for every
    setting) reached on first use, and the printer's option and input types
    under `/postgres`'s names. `sqlserver.stringify` forwards to
    `SqlserverPrinter.stringify`, which tells statements from expressions by
    `STATEMENT_KINDS` (kept equal to `Stmt["kind"]` and disjoint from the
    expression kinds by type checks); `stringifyScript` and `format` pass the
    printer only `width` and `indent`, so every statement in a script ends in
    `;`. The public type names are `SqlServer…` (`SqlServerDialect`,
    `SqlServerParser`, `SqlServerTokenType`, `SqlServerMode`), re-exported
    from the internal one-word `Sqlserver…` names; the factories stay
    one-word. select.ts's OFFSET … FETCH clause is `OffsetFetch`, so the
    cursor `FETCH` statement keeps `Fetch`.
  - `lexer.ts` reads SQL Server's tokens for each QUOTED_IDENTIFIER setting
    (ON: `"x"` is a name; OFF: a string), following what SQL Server 2019 and
    2022 answer (the oracle below, and the dialect plan's spike for what
    PARSEONLY can't show) where that differs from the docs or ScriptDom:
    blanks (every C0 control, U+0085 and the Unicode spaces, U+200B
    included), names (letters, letter numbers, `_` (or U+FF3F), `@`, `#` first; then also
    marks, digits, connector punctuation, format characters and `$`; the
    server's Unicode tables are older, so a character added since is laxer
    here), `[…]` names, `'…'` and `N'…'` (an uppercase `N` touching the
    quote), line continuations (backslash and a line break) removed inside
    quoted forms, money after any of 34 currency symbols (`$` alone is money
    0, and only spaces between the symbol and the digits), `0x…` binary (`0x`
    alone included), floats (`1e` and `1e+` included), nested block comments (the shared
    `skipBlockComment` in a reader of its own), `@` variables, `@@` system
    functions, `#temp` names and `$` words (`$action`). Overlong names (128,
    variables and `@@` functions included; for a quoted name counted before
    line continuations are removed, `]]` as one) and empty quoted names croak
    where they stand. A local temp table's 116-character limit (error 193)
    holds only where it names a table, so it is the grammar's.
    The parse lexers fold bare names and `$` words' ASCII letters, and
    `rawName(token)` gives them back as written: each parse token carries its
    spelling (`raw`) and its batch (`origin`) as fields (`ParseToken`), not in
    WeakMaps, whose per-token entries made GC most of a small parse's time.
    The script lexers also read `GO [count]` lines as `go` tokens: `GO`
    first on its line (so no definition treats `comment` as trivia: the `GO` reader checks that no token, comment
    included, ends on its row before it) with only spaces or tabs and a `--` comment after it. sqlcmd's own
    rules (its client errors, and its non-nesting comment scan for `GO`) are
    the script splitter's, not the lexer's. A lone `!` is an operator token
    (the grammar joins it to a following `=`, `<` or `>`: the servers accept
    `1 ! = 2`, blanks or comments between).
  - `grammar.ts`: `createSqlserverGrammar(modes)` builds the grammar for one
    QUOTED_IDENTIFIER setting (memoised): the `expression` (a scalar) and
    `condition` (a search condition) roots, the `statement` (one statement,
    an optional `;`) and `statements` roots, and the `Expr`, `DataType`,
    `SelectItem` and `Stmt` types. T-SQL has no boolean values, so scalars
    and conditions are two grammars over one ladder, measured on both servers
    by evaluation (the file's header lists it; `print/levels.ts` repeats it):
    a prefix `+` or `-` reads its operand at the `*` level wherever it
    stands, `AT TIME ZONE` is an infix on the additive level, `COLLATE` the
    tightest postfix (once), and comparisons and predicates don't chain, even
    parenthesised. Each node is a scalar or a condition by kind
    (`isCondition`), and the parse refuses one where the other belongs, at
    the operand or at the operator that follows it. The servers' 4145 (a
    value where a condition belongs) is a check the parser makes. A
    parenthesised group holds either. Comparison
    operators written in two pieces (`> =`, `! <`) are joined, as on the
    servers. A quoted one-part name is never a call (the servers read
    `[COUNT](*)` as no call), `*` stands only in a select list and in COUNT,
    COUNT_BIG, CHECKSUM and BINARY_CHECKSUM, and of the reserved words only
    COALESCE, NULLIF, LEFT and RIGHT (and CAST and CONVERT, forms of their
    own) are called. The statements need no `;` between them: a statement
    ends where the next one's first word stands (`STATEMENT_START`: `SELECT`,
    `CREATE`, `ALTER`, `WITH`, `DROP`, `SET`, `USE`, `IF`, `BEGIN`,
    `DECLARE`, `EXEC`, `EXECUTE`, `PRINT`, `GRANT`, `DENY`, `REVOKE`,
    `INSERT`, `UPDATE`, `DELETE`, `MERGE`, `TRUNCATE`, and T9's `WHILE`,
    `BREAK`, `CONTINUE`, `GOTO`, `RETURN`, `WAITFOR`, `RAISERROR`, `COMMIT`,
    `ROLLBACK`, `SAVE`, `OPEN`, `CLOSE`, `DEALLOCATE`, `FETCH` and `REVERT`,
    WITH only before a name; a label token (T9) starts one too;
    a slice that adds a statement adds its word, unless the word isn't
    reserved: ENABLE and DISABLE TRIGGER (T6b) and THROW (T9) start a
    statement only where one starts (a list's start, after a `;` or after a
    label), as on the servers, since `SELECT 1 enable` and `SELECT 1 THROW`
    keep the word an alias and both servers refuse ENABLE or THROW after a
    `;`-less statement, END, END CATCH or an IF branch), or at a `(`
    (a parenthesised query), so no alias may be such a word, and `diagnose`
    recovers at `;` and at those words but WITH (`RECOVERY_START`: WITH stands
    inside statements all the time; DROP and SET do too, in ALTER TABLE, so a
    second error there is accepted, as at ALTER COLUMN; so do T7's words, in
    `ON DELETE` / `ON UPDATE`, a MERGE's own `THEN UPDATE | DELETE | INSERT`,
    `INNER MERGE JOIN` and `OPTION (MERGE JOIN | UNION)`, where a follow-on
    error is accepted and pinned the same way), through the roots'
    own loop, since core's `repeat` would skip a sync point it stops on; the
    loop's end check sits inside its `try`, so a lexer error there is
    recorded too. The loop also makes two of the servers' checks:
    a statement before WITH ends with `;` (319), and CREATE / ALTER VIEW and
    CREATE SCHEMA are first in their batch (111); nothing follows a view or a
    schema but `;` (156, grammar).
    SELECT is T3a's node with T5a's clauses as optional fields, so a
    list-only SELECT's tree is unchanged; subqueries are select.ts's.
  - The rest of the expressions (T3b), each as both servers read it:
    - **Windows:** OVER follows a one-part call that isn't reserved (star
      calls too), a qualified call (a user-defined aggregate: no ORDER BY,
      so no frame) and NEXT VALUE FOR; `OVER w` and `OVER (w …)` name a
      window (2022), and in parentheses `partition` before BY and `rows` /
      `range` before a bound start clauses, not names. A frame needs ORDER
      BY or a window name (the servers' 10756 after PARTITION BY alone is a
      check the parser makes); its offset is an unsigned integer token up to
      2147483647. WITHIN GROUP follows a one-part call without `*`,
      DISTINCT or ALL; IGNORE / RESPECT NULLS (2022) follow a one-part call
      or its WITHIN GROUP and need OVER after them. `within`, `ignore` and
      `respect` stay aliases where their clause doesn't follow.
    - **JSON_OBJECT / JSON_ARRAY** (2022): `key: value` pairs, `NULL | ABSENT
      ON NULL` after the last item with no comma. A key of more than one
      token whose last token is a bare word touching its `:` is refused (the
      servers lex `word:` as a label); the printer spaces every key that
      isn't a literal (`key : value`).
    - **ODBC escapes:** `{d | t | ts | guid 'value'}` and `{fn call}`, the
      call one bare word: any non-reserved name with scalar arguments
      (EXTRACT with its unit list), or one of the reserved words the servers
      take there (`ODBC_RESERVED`, and CONVERT with an ODBC type word).
      Another escape word is refused (155 on the servers); `{oj}` is FROM's.
    - **CONTAINS / FREETEXT:** a condition-kind primary: columns (a name, a
      `$` pseudocolumn, `*`, `t.*`, a parenthesised list, or PROPERTY), the
      search a string or a lone variable, and `LANGUAGE` an integer, a
      string, a binary or a lone variable. An undeclared variable's 137 hides
      syntax errors after it, so oracle rows declare their variables.
    - **Members, methods and statics:** every primary but a bare name (whose
      dots `dottedParts` reads) and a bare `$` pseudocolumn takes `.member`
      and `.method(args)`, parenthesised ones included (`(a).x`); `::` follows
      only a name of one or two parts (empty parts count), once. The printer
      parenthesises a member's object that is a name, a number, money, a `$`
      pseudocolumn, NEXT VALUE FOR, or below the primary level (`(1).x`,
      `($1).x`: the lexer reads `1.` and `$1.` as numbers).
    - **TRIM's side word** is the side only where a FROM follows at TRIM's
      depth and no `::`, dotted call or dotted `$` word follows it
      (`TRIM(leading.x FROM y)` is the side with `.x`, as 2022 reads it;
      `TRIM(leading.x)`, `TRIM(leading.f(1) FROM y)`, `TRIM(leading::x FROM
      y)` and `TRIM(leading.$IDENTITY FROM y)` are 2019's column, call,
      static and qualified `$` pseudocolumn). The printer brackets the first
      part of a leading name, qualified call, static type, `$` pseudocolumn
      qualifier or `$PARTITION` database spelled as a side word, parenthesises
      a one-part call so spelled, and parenthesises a side's characters that
      start with an empty-qualified `$` word (`TRIM(LEADING (.x.$IDENTITY)
      FROM y)`).
  - `tables.ts`: CREATE TABLE, ALTER TABLE and CREATE INDEX (T4), as
    `tableRules({ scalar, condition, dataType })` closing over one grammar
    instance (`buildGrammar` passes T3a's scalar layers without
    `expression`'s trailing check, so `DEFAULT 0 NOT NULL` stops before NOT;
    a follow-up folds that stop into the expression layer).
    What both servers answered, each a row of `test/sqlserver/table-rows.ts`:
    a column's attributes are an ordered head (COLLATE; FILESTREAM and
    SPARSE in either order; then one of MASKED, ENCRYPTED and GENERATED
    ALWAYS) and then a free list in any order (NULL / NOT NULL, DEFAULT,
    IDENTITY, ROWGUIDCOL, constraints, an inline index, each constraint
    optionally named, NULL too); FILESTREAM follows only a `(max)` type and
    GENERATED never does; a column needs a type unless it is named
    timestamp; a table needs a column that isn't computed; IDENTITY's seed
    and increment are signed decimal literals; key, foreign-key and index
    column lists are optional on a column and in the item list alike, and
    an index's INCLUDE follows a column list, then ORDER (2022; in CREATE
    INDEX either order); a column named timestamp with no type takes the
    free list only; table
    positions take empty leading and middle name parts (`db..t`, `.t`), a
    local temp table's name at most 116 characters (193, bare or
    bracketed); a filegroup or partition scheme may be written as a string,
    which the servers read as its name; `ON PARTITIONS (…)` bounds are scalar
    expressions. Option lists: CREATE TABLE's, SET's, CHANGE_TRACKING's,
    ENCRYPTED's, ALTER COLUMN's and DROP's are fixed (an unknown name is 102;
    Stretch Database's REMOTE_DATA_ARCHIVE croaks "not supported yet") and
    checked by name and value; an index or key option the servers know
    takes its own values (`INDEX_OPTIONS`: ON / OFF, most of which also take a
    number the servers refuse with a check, 153; DATA_COMPRESSION's words; or
    a number, with no plus sign, no minus on MAX_DURATION, COMPRESSION_DELAY
    and BUCKET_COUNT, MAX_DURATION whole), and an unknown name ON, OFF or a
    number, the servers checking the name (155); the legacy WITH without parentheses differs by place (a key
    takes `FILLFACTOR = n` alone, an inline index none, CREATE INDEX
    `FILLFACTOR = n` and five bare names, any other being 153) and folds
    into the list. The parser makes some of
    the servers' checks (`parserCheck` rows: 117, 142, 152, 173, 193, 319,
    4145, and a few more; select.ts adds 111, 141, 153, 166, 194, 195, 320, 321,
    324, 480, 1003, 1018, 1062, 4103, 4122 and 10741), and leaves the rest to them as
    `invalid`.
    Graph tables, FileTables, XML / spatial / full-text indexes, SWITCH,
    REBUILD and ALTER INDEX croak "… not supported yet"; DROP TABLE and
    DROP INDEX come with scripts (T6). A subquery in DEFAULT or CHECK parses
    (1046 is the servers' check).
  - `select.ts`: queries and views (T5a), as `queryRules(deps)` closing over
    one grammar instance (grammar.ts passes its expression, condition, ORDER
    BY, window and select-item readers, and hooks the four subquery forms into
    its layers: `(query)`, `EXISTS`, `[NOT] IN (query)` and `op ALL | ANY |
    SOME (query)`). A query is its body node (SELECT, a set operation, a
    parenthesised query) with WITH, ORDER BY, OFFSET and FETCH on the
    outermost one. What both servers answered, each a row of
    `test/sqlserver/select-rows.ts`: TOP takes a bare number token or `( expr
    )` (a subquery too), PERCENT, and WITH TIES only with ORDER BY; `@v = x`
    and the compound assignments stand only in a statement's own query (and a
    view's, where the servers report the variable undeclared), every item or
    none (141), never with INTO (194) or in a set operation, and with ORDER BY
    only when it has FROM (156); INTO stands only in a statement's own query,
    in any set operand, `ON` a filegroup name or string; FROM names have up to
    four parts (a local temp name ≤ 116 characters, 193), a table alias is a
    name (never a string), and `loop`, `hash`, `remote`, `apply`, `window` and
    `offset` are bare aliases (a join hint needs its join word: `t x LOOP
    JOIN` is 102); hints are `WITH (…)` (commas or blanks, known words only:
    321) or the legacy `(hint)` of one known word and its `)`, before or after
    the alias (INDEX needs WITH: 1018), and `t (…)` holding anything else, a
    second hint word included (`t (nolock, holdlock)`, where the reserved
    HOLDLOCK alone is read as a column), is a table-valued function call; a
    derived table and VALUES need an alias; a function has at most three parts
    (4122) and takes DEFAULT; joins wait for their ON on an explicit stack,
    CROSS takes no hint and no ON; `(t)` alone is 102; a CROSS JOIN's or
    APPLY's right side is one source, so the printer parenthesises a join
    there; GROUP BY takes expressions, `()`, ROLLUP / CUBE (expressions and
    `(lists)` of them), GROUPING SETS (expressions, ROLLUP, CUBE, `()`, and
    `(lists)` of expressions, ROLLUP and CUBE; not nested) and the legacy WITH
    ROLLUP / CUBE, and a call named ROLLUP or CUBE inside a GROUP BY
    expression is 102 (`groupExpression`); the WINDOW clause (2022) is read
    where `window name AS (` follows, and takes a name alone and a frame
    without ORDER BY; INTERSECT binds tighter than UNION and EXCEPT
    (left-associative), ALL follows UNION only (324); in a statement's own
    query ORDER BY ends the whole query only (156 before a set operator or
    inside a parenthesised operand), while in a subquery, CTE, derived table
    or view an operand takes its own ORDER BY / OFFSET / FETCH, bare or
    parenthesised, the last operand's too (the servers apply a trailing ORDER
    BY / OFFSET there to the last operand, not the set operation, so a set
    operation in a subquery has no whole-query ORDER BY, and one whose last
    operand is parenthesised takes none after it: 156); OFFSET needs ORDER BY,
    FETCH needs OFFSET (153), TOP and OFFSET don't mix (10741); WITH stands at
    a statement's or view's start only, never in a subquery or CTE; a view's
    name has at most two parts (166), isn't a temp name (4103), and its
    options are SCHEMABINDING, ENCRYPTION and VIEW_METADATA (195). `((` is
    decided before reading, by what follows the `)` matching the inner `(`,
    looked up in a per-parse parenthesis match table (`afterMatch`, a WeakMap
    keyed by the parse context, filled by one linear scan): in an expression,
    a set operator there makes the outer `(` a subquery; in FROM, a `(` holds
    a query when SELECT follows it, or when its inner `(` holds one and a set
    operator or the outer `)` follows that (decided from the innermost of a
    run outward, once each: `opensQuery`), and otherwise a parenthesised join
    (`((t JOIN u ON 1 = 1))`); ORDER BY after a parenthesised query body
    stands only in a statement's own query (156 in a subquery, CTE, derived
    table or view), while ORDER BY inside one is the reverse: refused in a
    statement's own query at any depth, a parenthesised set operand's own
    included (156), taken in a view, a derived table or a subquery, and WITH
    TIES is held to the ORDER BY of the whole query it ends, through its
    parentheses; `IN ((SELECT …))` is a subquery (the servers give no 512 for
    a multi-row one), `IN ((SELECT 1), 2)` a list. Index ids and names stay
    apart in hints (`INDEX(1)` against `INDEX([1])`).
    T5b's forms, each a row of `test/sqlserver/query-tail-rows.ts`: PIVOT and
    UNPIVOT follow any source and wrap everything to their left in the join
    chain (a join's right side before its ON, or the chain so far: `t CROSS
    APPLY u PIVOT (…) p` pivots the APPLY), read by joinChain's loop; PIVOT's
    aggregate is a name of one to three parts (a quoted one-part name isn't a
    call: 102), its arguments one or more column names (no expression, `*`,
    DISTINCT, ALL or OVER), its column a name, its IN list names (`[1]`, `x.y`,
    `"x"` under ON), and both need an alias with no column list; UNPIVOT's
    names may be qualified. Parentheses in FROM end in a join, so `(t PIVOT (…)
    p)` is 102 while `({oj …})` parses. FOR SYSTEM_TIME (AS OF, FROM … TO,
    BETWEEN … AND, CONTAINED IN, ALL) stands only on a table, right after its
    name; its points are literals, NULL, ODBC literals or variables (no sign,
    call, column, parenthesis or operator). TABLESAMPLE [SYSTEM] (n [PERCENT |
    ROWS]) [REPEATABLE (n)] stands only on a table, after its alias and before
    WITH hints (a legacy hint after it, or after FOR SYSTEM_TIME, is refused:
    480 / 102). The row sources are bare words before `(` (`[OPENJSON](…)` is a
    function call, `dbo.OPENJSON(…)` 102): OPENJSON (any scalar, an optional
    path, `WITH (name type [COLLATE c] ['path'] [AS JSON], …)`), OPENXML (a
    variable, a string or variable pattern, flags a whole number or variable,
    `WITH (columns)` or `WITH table`), OPENQUERY (a one-part server, a string),
    OPENROWSET (the provider form with `'source'; 'user'; 'password'`, a query
    string or an object; or `BULK 'file', options`, the options' values typed
    by name and an unknown bare word left to the servers' 155, plus 2022's
    `WITH (schema)` after it, columns taking a path or an ordinal),
    CONTAINSTABLE and FREETEXTTABLE (a table of up to four parts; `*`, a bare
    column, `(columns)` or PROPERTY; a string or variable search; `LANGUAGE`
    before a whole-number top). None takes a column list but OPENROWSET, nor
    hints (a WITH after one reads as the next statement: 319). `{oj join}`
    holds a join chain whose outermost node is a qualified join with ON.
    FOR XML (RAW / PATH with an optional tag, AUTO, EXPLICIT; then TYPE, ROOT,
    ELEMENTS [XSINIL | ABSENT], BINARY BASE64 and XMLDATA or XMLSCHEMA, each
    once, any order), FOR JSON (AUTO, PATH; ROOT, INCLUDE_NULL_VALUES,
    WITHOUT_ARRAY_WRAPPER) and FOR BROWSE come after ORDER BY / OFFSET / FETCH,
    with OPTION before or after them (`optionFirst` keeps the order). In a
    statement's own query FOR and OPTION end the whole query only, never inside
    its parentheses (156); elsewhere OPTION never stands (156), and a FOR
    belongs to the bare SELECT it follows, as an operand's ORDER BY does (on a
    set operand the servers answer 1086, a check they make, except on
    INTERSECT's left). OPTION's hints are a fixed list (two-word phrases,
    whole-number hints, `MAX_GRANT_PERCENT = n`, OPTIMIZE FOR with literal
    values, USE HINT, USE PLAN, TABLE HINT, LABEL); PARAMETERIZATION and the
    EXTERNALPUSHDOWN hints are 102 on both servers. WITH XMLNAMESPACES (`'uri'
    AS prefix`, `DEFAULT 'uri'`) comes first in a statement's or view's WITH,
    before any CTE; a bare `xmlnamespaces` there is always the clause, and as a
    CTE name it must be quoted (156 / 102), which the printer does. The clause
    objects are told apart by `form`, `mode`, `directive` or `hint`, never
    `kind`, which the tests read as a node's. OPENDATASOURCE and CHANGETABLE
    still croak "… not supported yet".
  - **For later slices (after T5b):** OPENDATASOURCE and CHANGETABLE still
    croak where a FROM item starts (`ROWSET_LATER`); a function named like
    them is already bracketed by the printer (`ROWSET_WORDS`). T7's DML took
    WITH XMLNAMESPACES before INSERT / UPDATE / DELETE / MERGE and OPTION
    after them through `readWith` and `readOption`. FOR UPDATE / FOR READ ONLY (1003 outside DECLARE CURSOR)
    are T9's cursor clauses; today the statement ends before FOR.
  - `dml.ts`: DML (T7), as `dmlRules(deps)` closing over one grammar instance
    and reusing select.ts's readers (`QueryRules` exports them: `readWith`,
    `sourceQuery`, `readTop`, `objectName`, `withHints`, `readFrom`,
    `joinChain`, `rowsetTarget`, `functionArgs`, `optionAhead`, `readOption`). A WITH before
    a statement is read once by the dispatch and handed to the DML rule or to
    `statementQuery(ctx, pre)`. What both servers answered, each a row of
    `test/sqlserver/dml-rows.ts`: DML's TOP is parenthesised (102) with no
    WITH TIES (156); a target is a table of up to four parts (117; empty
    parts, `#temp`) with `WITH (…)` hints only (no legacy hint, no alias), a
    table variable, OPENQUERY, OPENROWSET's provider form (BULK is 156; no
    alias), or a function called with constants only (literals, a
    minus-signed number, a variable, DEFAULT; `+1`, `@@x`, a call or a name
    are 102), and only a table takes hints (156 / 319 after the others); in
    INSERT a parenthesis of bare names (of any number of parts) or nothing
    after the target is the column list (`INSERT t (tablock)` fills a column
    named tablock; `INSERT f(a)` is a column list), anything else a call, and
    `OPENJSON(…)` there is a call, not the row source; INSERT's sources are
    VALUES rows (expressions or DEFAULT alone; 1,001 rows is the servers'
    10738), DEFAULT VALUES, or a query (ORDER BY / OFFSET at its end, FOR XML
    left to the servers' 6819, no INTO, an assignment refused: 199; a
    parenthesised query only after a column list: 156), then OPTION, which
    is the INSERT's; `INSERT … EXEC` reads T6b's EXEC rule (`EXEC proc …`
    or `EXEC (string)`), with no OUTPUT before it (483, a check made here);
    UPDATE's SET items are `column op= expr` (any number of parts; DEFAULT
    after `=` only: 10708), `@v op= expr`, `@v = column op= expr`,
    `column.WRITE(…)` and a CLR mutator `column.Method(…)` on a one-part
    column; UPDATE and DELETE read SET, OUTPUT, FROM (DELETE's second FROM),
    WHERE or `WHERE CURRENT OF [GLOBAL] cursor | @c` (GLOBAL isn't reserved:
    `CURRENT OF global` is a local cursor), then OPTION, in that order;
    OUTPUT's items are a select list with no `alias = expr`, assignment or
    bare `*`, then `INTO table | @t [(columns)]` (a `(` there is always its
    column list) and one more OUTPUT without INTO; MERGE takes TOP, INTO, a
    target (hints before its alias; an alias on any target kind), USING one
    join chain, ON, WHEN clauses in any order (`WHEN MATCHED` UPDATE or
    DELETE, `WHEN NOT MATCHED [BY TARGET]` INSERT `[(one-part columns)]
    VALUES (row) | DEFAULT VALUES`, `WHEN NOT MATCHED BY SOURCE` UPDATE or
    DELETE; a wrong action is 10710 / 10711, a repeated one 10714, a
    multi-part insert column 10739: checks the parser makes), OUTPUT,
    OPTION, and **its `;`, which the MERGE rule checks itself** (10713, at a
    batch's end too), so every reader of a statement gets it. Inside a MERGE
    a bare `using` is the keyword wherever it stands (a name, an alias, a
    column part, a joined source: 102) except inside a parenthesised query;
    the MERGE rule finds a second one by one scan ahead. TRUNCATE TABLE takes
    a table of up to four parts and `WITH (PARTITIONS (n | n TO m, …))`.
    `UPDATE STATISTICS` and OPENDATASOURCE as a target croak "not supported
    yet".
  - `print/`: `createSqlserverPrinter()`, one printer for every mode (`expr`,
    `stmt` and `statements`, which ends every statement with `;` unless
    `semicolons: "between"`; a MERGE's doc ends in its own `;`, so `stmt`
    prints it and `statements` neither doubles nor drops it; T6b's IF / ELSE
    and BEGIN…END add their own `;` after a nested MERGE, so it prints `;;`
    there, which both servers and the parser read as an empty statement). It brackets a
    name part only where the bare spelling would read otherwise (a reserved
    word, not a regular identifier, `next`, `using`, which is a keyword
    inside a MERGE), never writes `"…"` (a string under QUOTED_IDENTIFIER
    OFF), prints an empty name part as nothing between dots, and writes a
    line continuation after a backslash that comes before a line break, so
    the value keeps both. `levels.ts` holds the ladder the printer
    parenthesises by, and `endsInSignPrefix`: a left operand of `*`, `/` or
    `%` whose rightmost path ends in a prefix `+` or `-` is parenthesised,
    since that prefix would read the operator after it. `query.ts` prints
    queries and views (spellings as the tree keeps them, so a printed query
    hashes like its source; a set operand parenthesised by precedence on
    either side; a table-valued function's lone argument spelled like a
    hint bracketed; a function named like a row source bracketed, and a CTE
    named `xmlnamespaces`; a PIVOT as a CROSS JOIN's or APPLY's right side, or
    as a parenthesised join's content, and an `{oj}` around anything but a
    qualified join are `NotPrintableError`, since no spelling reads back), and
    imports `expr.ts`, which imports it back for the
    subquery kinds: each uses the other's exports only inside functions.
  - `script.ts`: scripts (T6a). `splitter` is sqlcmd 18's GO scan, a cursor
    that finds the next batch only when asked (so a batch's own errors come
    before a refused line after it): line by line (LF; a lone CR ends no
    line), tracking `'…'`, `"…"` (sqlcmd doesn't know the setting), `[…]`,
    `--` and `/* … */` **without nesting**; a line of only `GO` (any case,
    blanks or tabs around it), `GO n` (any digits; 0 included; past
    `MAX_SAFE_INTEGER` refused here) or `GO -- c` ends a batch; `GO` followed
    by a blank, `(`, `'`, `-`, `/` or the line's end and anything else (`GO
    x`, `GO(2)`, `GO /* x */`, `GO ;`, `GO -1`, `GO 1 2`) is sqlcmd's client
    error, and so is a line sqlcmd reads as its own command (`exit`, `quit`,
    `reset`, `ed` alone or with arguments, `:setvar` and the other `:`
    commands, `!!`; probed with `-x -X`, which disables none of them). The
    splitter refuses both and ends the script there: sqlcmd does so at a
    near-miss GO line, but runs its own commands (`exit` ends the script,
    `reset` drops the batch and goes on), which this package doesn't support
    (sqlcmd extensions are out of v1). `diagnoseScript` (`withDiagnosis`, the
    splitter's `recover`) reports a command line with the same error and reads
    on at the next line, as sqlcmd does after running it: the line is blanked
    for the lexer (`Slice.skip`, so a statement around it reads as sqlcmd
    sends it), `reset` / `:reset` also drops the batch's text before it, and
    `exit`, `quit`, `:exit` and `:quit` still end the script, as they end
    sqlcmd's (the text after them is never run), dropping the pending batch as
    a bare `exit` or `quit` does (sqlcmd's `exit(…)` runs it first, unprobed;
    a follow-up). Their errors join the diagnosis in position order.
    `test/fixtures/sqlserver/sqlcmd/` holds sqlpackage's whole output, header
    included, read by `script.test.ts` alone. `ScriptStream` is the token
    stream every statement root reads (`grammar.ts`'s `statement` and
    `statements` roots as one batch, `script` batch by batch): each batch
    lexed alone with its QUOTED_IDENTIFIER setting's tool lexer, a later
    batch's positions shifted into the script's coordinates (`LineTable`). The
    one-batch roots lex core's own input stream directly, with the text handed
    over whole by `withText`, unshifted, the row table built only when a
    position is first needed. Each batch then goes through `parseTokens`
    (lexer.ts: comments dropped and reported, names folded), with end of input
    at its end, so every scan and recovery stops there, until the script root
    moves it on (`activeStream`, a slot `withScript` scopes to one parse),
    reading the GO line (its `--` comment reported to `collectComments`). A
    SET that turns QUOTED_IDENTIFIER (or ANSI_DEFAULTS, which sets it) ON or
    OFF calls `switchQuotedIdentifier` with its last token, before anything
    peeks past it: the stream lexes the rest of the batch, and the later
    batches, with the other setting, whatever control flow surrounds the SET
    (inside a module body the servers don't switch; T6b's bodies mustn't call
    it). Text already read past the SET (only after an error in the batch: an
    unclosed `(` makes a scan read on) can't be read again, so then the SET is
    an error and the switch starts at the next batch. Each token's `origin` is
    its batch object (`batchOf`), whose `stream` `withText` nulls when the
    parse (`parse`, `diagnose`, or the one-batch roots' `parseValue`) ends, so
    nothing reaches a finished parse's stream; select.ts's `afterMatch` resets
    its match table when the batch changes. A batch is `{ kind: "batch",
    statements, go: { count?, span } | null, span }`; text after the last GO
    line with no statement in it is no batch. Never parse a QUOTED_IDENTIFIER
    SET inside `tryParse` or after peeking past it: the switch can't be rolled
    back.
  - `objects.ts`: DROP TABLE | VIEW | PROC[EDURE] | FUNCTION | TRIGGER [IF
    EXISTS] name, … (a trigger list ON DATABASE | ALL SERVER) and DROP INDEX
    [IF EXISTS] `ix ON table [WITH (…)]` / legacy `table.ix` (T6a). What both
    servers answered (`test/sqlserver/objects-rows.ts`): a table name has up
    to three parts (117) and a local temp name ≤ 116 characters (193); a
    module name two parts, or three with an empty first (`..p`; a database
    part is 166); the legacy index form names its table (159 for `ix` or
    `t..ix`), has up to three parts (166) and takes no options (102); DROP
    INDEX's options are ALTER TABLE DROP's and `FILESTREAM_ON fg` (no `=`;
    `DROP_INDEX_OPTIONS` in tables.ts); IF EXISTS stands once, first.
    T8 adds the other DDL and security, each as both servers answered (rows in
    `objects-rows.ts`'s `T8_ROWS`): CREATE SCHEMA (a name, an owner or both,
    then CREATE TABLE, CREATE [OR ALTER] VIEW, GRANT, DENY and REVOKE elements
    to the end of the batch; first and alone in its batch, as a view is;
    CREATE INDEX there is 1018, a check made here), ALTER SCHEMA … TRANSFER
    [OBJECT | TYPE | XML SCHEMA COLLECTION ::] name (two parts, 117), and DROP
    SCHEMA (one one-part name); CREATE TYPE … FROM type [NULL | NOT NULL] and
    … AS TABLE (T6b's `tableTypeItems` with `createType`: as DECLARE's
    `@t TABLE`, and also no ON on a key or an index and no ENCRYPTED, 156 /
    102, while PERSISTED stands) with CREATE
    TABLE's options; a type name has two parts (117); CREATE / ALTER SEQUENCE
    with its options in any order, each once (11712, a check made here), its
    numbers signed decimal literals (no float, money, binary, variable or
    parentheses: 102), ALTER taking RESTART and no AS or START (11711, 11710)
    and at least one option (11715); CREATE SYNONYM (a target of up to four
    parts, 117); CREATE DATABASE name [COLLATE c]; CREATE / ALTER USER, ROLE
    and LOGIN with each statement's own WITH options (each once; values as
    the servers type them: a SID is binary, a login's language a name, a
    user's a name, a number or NONE; a login's PASSWORD keeps HASHED,
    MUST_CHANGE and UNLOCK as written, or OLD_PASSWORD after a string only, a
    hash needs HASHED, and CREATE LOGIN begins WITH PASSWORD; ALTER USER's
    PASSWORD is a string or a bare hash with an optional OLD_PASSWORD and no
    flags, CREATE USER's a string alone; CREATE SCHEMA never stands inside IF
    or BEGIN…END, 156); DROP of each kind (SCHEMA, TYPE, USER and ROLE one
    name, SEQUENCE, SYNONYM and DATABASE a list, LOGIN one name and no IF
    EXISTS); and GRANT / DENY / REVOKE: permissions are word runs held to
    `permissions.ts`, the servers' parse-time table of each permission's
    securable classes (an unknown permission, or one its class doesn't take,
    is 102; swept over every permission and class), columns only on an object
    with SELECT, UPDATE, REFERENCES or ALL (1020, a check made here), GRANT's
    WITH GRANT OPTION, DENY's and REVOKE's CASCADE, REVOKE's GRANT OPTION FOR
    and FROM or TO, and AS. SERVER ROLE, APPLICATION ROLE, CLR types, ALTER
    DATABASE, CREATE DATABASE's other clauses and the DATABASE SCOPED
    CREDENTIAL / AUDIT SPECIFICATION / ENCRYPTION KEY pairs croak "… not
    supported yet"; `scoped`, `audit` and `encryption` alone are database
    names. ALTER TYPE and ALTER SYNONYM, which don't exist, get tables.ts's
    `Expected TABLE`.
  - `procedural.ts`: SET and USE (T6a; T9 adds the rest of the procedural
    statements). `SET name, … ON | OFF` takes any option name (an unknown one
    is the servers' 195), a bare word only (`[ANSI_NULLS]` is 102); the
    ON / OFF options (`ON_OFF_OPTIONS`) take nothing else (TRUE, `'ON'`, `[ON]`
    are 102); `SET STATISTICS …` and `SET OFFSETS …` are lists of their own;
    one option with a value takes a word, a name, a string, a number, money or
    binary after an optional minus (never a plus, parentheses or `@@`), or a
    variable; TEXTSIZE (a number; ON / OFF 156), ROWCOUNT (an unsigned number
    or a variable), LOCK_TIMEOUT (a whole number up to an int, minus allowed),
    QUERY_GOVERNOR_COST_LIMIT (a number, no float or variable) and
    FIPS_FLAGGER (OFF or a plain `'ENTRY' | 'INTERMEDIATE' | 'FULL'`) take
    less; IDENTITY_INSERT a table of up to four parts (117) and ON / OFF;
    TRANSACTION | TRAN ISOLATION LEVEL its five levels. `SET @v = | += | … expr`
    takes a scalar (no chained assignment, no DEFAULT, no condition; T9 reads
    `SET @v.member …` and `SET @c = CURSOR …`, below). USE
    takes one name part, never a string or a variable. Rows:
    `test/sqlserver/script-rows.ts`. T6b adds IF / ELSE (`;`s allowed before
    ELSE, which binds the nearer IF), BEGIN…END (one or more statements, 319
    inside), DECLARE (scalars in a list, or one `@t TABLE (…)` alone), EXEC /
    EXECUTE (`[@r =] name [;n]` of up to four parts or a variable, arguments
    `[@p =] value [OUTPUT]`: a literal, a minus before a number or money, a
    variable, `@@` names, DEFAULT, or any non-reserved bare word, statement
    words included: the servers read `EXEC p` ⏎ `THROW …` as an argument;
    119 and 179 made here; `EXEC (string + @v …)`) and PRINT. Their statements
    are read by grammar.ts's `statementAt` with `nested` (a view or module
    there is 156; the list's end check takes END inside a block, and END / ELSE
    after an error, so one mistake gives one error). Rows:
    `test/sqlserver/procedural-rows.ts`. BEGIN DIALOG / CONVERSATION and
    BEGIN ATOMIC still croak "… not supported yet" (post-ship).
    T9 adds, each as both servers read it (`test/sqlserver/control-rows.ts`,
    swept on both before it was written):
    - **Labels** are a token: a bare name touching a single `:` (`lbl:`, not
      `lbl::`, `lbl :` or `[lbl]:`; lexer.ts's `label`, value with its `:`,
      `labelName` without), a statement of their own wherever one starts,
      after a `;`-less statement too (`SELECT 1 lbl: …`), never an alias or a
      name; a reserved word is none (`select:` 102), `GO:` is one; after a
      label any statement may follow, THROW and ENABLE included. JSON_OBJECT
      (2022) reads a label as a one-word key, the word read as the expression
      reader reads it. GOTO takes a bare name (`GOTO [lbl]` 102); a missing or
      repeated label is the servers' 133 / 132.
    - **WHILE** condition statement; BREAK / CONTINUE (135 / 136 outside a
      WHILE are the servers'). **RETURN** takes a value when the next token
      starts a scalar and isn't a reserved statement word (`RETURN SELECT 1`
      is two statements; `RETURN` ⏎ `THROW 5, 'x', 1` reads `throw` as its
      value and fails, as on both servers). **WAITFOR** DELAY | TIME and a
      string or a variable (RECEIVE / GET CONVERSATION GROUP croak).
    - **TRY…CATCH**: a TRY of at least one statement, a CATCH of any, `END
      TRY` then `BEGIN CATCH` with no `;` between (102). **THROW**: none or
      three arguments, the number and state a number (an optional minus) or a
      variable, the message a string or a variable (no expression, money,
      binary or NULL: 102 / 156; bare THROW outside CATCH is the servers'
      10704). **RAISERROR** (message, severity, state [, argument …]) [WITH
      LOG | NOWAIT | SETERROR, …]: literals or variables only, options any
      order and repeated; another WITH word is the servers' 195.
    - **Transactions**: BEGIN [DISTRIBUTED] TRAN | TRANSACTION [name | @v]
      [WITH MARK ['description']] (a string name is 102; a name on the next
      line is the name, `throw` included), COMMIT [TRAN | TRANSACTION [name] |
      WORK] [WITH (DELAYED_DURABILITY = ON | OFF)], ROLLBACK [TRAN |
      TRANSACTION [name] | WORK] (no WITH: 319), SAVE TRAN | TRANSACTION
      name; TRAN, TRANSACTION and WORK kept as written.
    - **Cursors**: DECLARE name [INSENSITIVE] [SCROLL] CURSOR [options] FOR
      query [FOR UPDATE [OF columns] | FOR READ ONLY], alone in its DECLARE;
      the options any order (conflicts are the servers' 1048 / 1049; an
      unknown word their 155, a check made here); FOR UPDATE read by token
      checks, never a recovering rule; FOR XML, INTO, an assignment and FOR
      BROWSE in its query are the servers' (6819, 154, 16907). `DECLARE @c
      CURSOR` (a cursor variable, in a list, no value) and `SET @c = CURSOR
      …`. OPEN / CLOSE / DEALLOCATE [GLOBAL] name | @c (GLOBAL is the scope
      only before a name: `OPEN global` names a cursor; SYMMETRIC / MASTER
      after OPEN or CLOSE are keys, which croak, so the printer brackets a
      cursor so named); FETCH [[NEXT | PRIOR | FIRST | LAST | ABSOLUTE n |
      RELATIVE n] FROM] [GLOBAL] cursor [INTO @v, …] (an orientation needs
      FROM; FROM kept as written; `FETCH next` names a cursor; after a
      query's `OFFSET n ROWS` with no `;` a FETCH is that query's clause,
      156, as on both servers).
    - **EXEC's forms**: `WITH RECOMPILE | RESULT SETS UNDEFINED | NONE |
      ((name type [COLLATE c] [NULL | NOT NULL], …) | AS OBJECT name | AS TYPE
      name | AS FOR XML, …)`, each once; `EXEC (string [, value …]) [AS LOGIN
      | USER = 'name'] [AT server | AT DATA_SOURCE name] [WITH RESULT SETS …]`
      (values only with AT, RECOMPILE never). INSERT … EXEC reads the same
      rule with `insert`: RESULT SETS there is 102 on both servers.
      **EXECUTE AS** CALLER | LOGIN | USER = 'name' | @v [WITH NO REVERT |
      COOKIE INTO @v] (SELF and OWNER 102; a bare name is the servers' 128, a
      check made here) and **REVERT** [WITH COOKIE = value], dispatched in
      grammar.ts before the EXEC rule (so `INSERT … EXECUTE AS` is 156 there).
      The statement's kind is `executeAsStatement` (`executeAs` is T6b's
      module option).
    - **SET on a member**: `SET @v.member(arguments)` or `SET @v.member op
      value`, the member of one or more parts.
    - `UPDATE(column)` (grammar.ts) is a condition (one name part), a
      trigger's; outside a trigger it is the servers' 140.
  - `modules.ts` (T6b, T9): CREATE [OR ALTER] | ALTER PROC[EDURE], FUNCTION
    and TRIGGER, headers (T6b) and bodies (T9), and ENABLE | DISABLE TRIGGER.
    A procedure's or trigger's body is its statements after AS, to the
    batch's end (a procedure's may be empty, a trigger's not: `AS ;` is 102);
    a function's is one plain BEGIN…END (a scalar or table-variable function;
    BEGIN TRY / TRAN is 102) or `RETURN query` (inline: a view's query, or a
    WITH-led query in parentheses, `parenthesized`, which only an inline
    RETURN takes), after an optional AS, then any `;`s and the batch's end
    (156). Every body is read in body mode (`withinBody`, procedural.ts): a
    SET QUOTED_IDENTIFIER or ANSI_DEFAULTS there never switches (probed on
    both servers: not after a syntax error in the body either, S1, while the
    same text at the top level switches; not under IF or TRY), and CREATE
    VIEW, PROCEDURE, FUNCTION, TRIGGER and SCHEMA are 156 there (never 111;
    the list's `body` flag; END and ELSE stay errors there, as in a batch:
    `CREATE PROC p AS SELECT 1 END` is 102). An error in a header (CREATE to
    AS) drains the batch (`drain`), so `diagnose` never resumes inside the
    body, except where the servers read on (a name with a database part, 166;
    a module inside IF / BEGIN…END, 156); an error in a procedure's or
    trigger's body is recovered from inside the body (grammar.ts's `bodyList`,
    still in body mode); one in a function's BEGIN…END, which has no recovery
    of its own, drains. What the servers answered for headers
    (`test/sqlserver/module-rows.ts`): names of two parts or `.p` (166), `#p`
    for procedures only (1074), parameters `@p [AS] type [VARYING] [NULL |
    NOT NULL] [= value] [OUTPUT | READONLY]` (a function's no OUTPUT 181,
    cursor 5306, DEFAULT, VARYING), duplicates 134, options per kind (195 /
    487 for another, 1039 twice, 1052, 10796), trigger events (1034, 1098; DDL
    event names are the servers' 1084 / 1095 checks), 1094 for a schema on a
    database or server trigger. Table types (`tables.ts`'s `tableTypeItems`,
    a `TableRules` member: T4's items, then a pass refusing SPARSE,
    FILESTREAM, named constraints, foreign keys, NOT FOR REPLICATION and a
    trailing comma, and (T9) items with no column that isn't computed, 102;
    PERSISTED stands, as both servers take it in DECLARE's and RETURNS' table
    types). 111 for a module after a statement, beside the view's in
    `oneOrEmpty`. The checks left to the servers in bodies: RETURN's value
    where none belongs (178) or none where one does (1075), 154 (USE), 443 /
    444 (side effects in a function, at creation), 140 (UPDATE() outside a
    trigger). The printer writes no `;` after a module, refuses one not alone
    in its list or nested in IF / BEGIN…END, writes the header, then `AS` on
    a line of its own, then each body statement on its own line with its `;`
    (a MERGE's own, never doubled) at column 0, or the function's BEGIN…END
    or `RETURN query`; a view, module or schema in a body is
    NotPrintableError. `format` places a procedure's or trigger's body
    comments as a batch's (the header a unit, its inner comments before
    CREATE; a comment on AS's row trails it; one between AS and the first
    statement leads it); a function's comments move before CREATE.
  - The fixtures (`test/fixtures/sqlserver/`, checked by `fixtures.test.ts`,
    the oracle's fixture check and script rows) are the longer scripts the
    README's schema-import example points to (T10's `entry.test.ts` walks one
    of them); modules and ENABLE / DISABLE TRIGGER are in the coverage
    battery.
  - **From T7 (MERGE):** a nested statement reader (IF, BEGIN…END, a module
    body) gets MERGE's `;` check from the MERGE rule and its printed `;` from
    print/dml.ts (IF / ELSE and BEGIN…END add their own and print `;;`, which
    reads back alike; a module body doesn't double it).
  - **From T8:** the objects check's allowlist (`oracle-security.ts`'s
    `runnableProblems`) refuses every statement kind it doesn't list
    (`RUNNABLE_KINDS`): EXECUTE AS and REVERT (T9) stay refused
    (`oracle-security.test.ts`), as SETUSER will once it parses. Never send a
    row through `sp_executesql` (tedious's `execSql`): a SET there reverts
    when it returns, so PARSEONLY doesn't hold and the row runs; the sessions
    use `execSqlBatch`, and `openAll()`'s canary proves PARSEONLY on each.
  - T8's post-ship statements (SERVER ROLE, APPLICATION ROLE, CLR types,
    ALTER DATABASE, CREATE DATABASE's file and option clauses, DATABASE
    SCOPED CREDENTIAL / AUDIT SPECIFICATION / ENCRYPTION KEY and ALTER
    AUTHORIZATION) are on the README's "SQL Server: not yet supported" list
    and the skill's (T10).
  - `modes.ts` maps the mode list (`QUOTED_IDENTIFIER_OFF`, the one SET option
    that changes parsing) to the lexer flags; `tokens.ts` holds the currency
    symbols, operators and `$` words; `server-lists.ts` the reserved words
    (179), generated by `scripts/sqlserver-keywords.mjs` from the oracle's
    probe (`test/sqlserver/server-lists.golden.json`); after that golden
    moves, run `node scripts/sqlserver-keywords.mjs`.

  `test/sqlserver/` holds its tests: `lexer.test.ts`, `lexer-cases.ts` and
  `lexer-reference.test.ts` (the lexer on the published core 0.3.1, for each
  setting, with and without `GO` lines); `expression.test.ts` (trees, spans,
  messages, the roots and recovery); `expression-print.test.ts` (P1, P2 and P4
  through `harness/`, each corpus list through its root, and P3, the family
  golden `../stringify.sqlserver.expr.golden.sql`, which pins at least one
  case per kind) with `expression-corpus.ts`; `parity.test.ts` with
  `parity-corpus.ts`, an aggregator later slices add their corpora to
  (`../parity.sqlserver.{ast,diagnostics}.golden.json`; regenerate with that
  file alone); `property.test.ts` (R1, with `arbitraries.ts`, and
  `table-arbitraries.ts` for the table statements: R3 waits for `format` in
  T6); `tables.test.ts` (the table statements' trees, spans, messages and
  recovery, and that each expression in them is the tree T3a's own rules
  give); `tables-print.test.ts` (P1–P4 and the family golden
  `../stringify.sqlserver.tables.golden.sql`, which pins every node kind) with
  `tables-corpus.ts` (its printer cases, the accepted table rows, and
  `TABLES_ON_ONLY`, read under QUOTED_IDENTIFIER ON alone; a row read only
  under OFF stays out of every corpus); `../sqlserver-coverage.ts` and its
  test (the coverage battery against node-sql-parser's TransactSQL mode,
  through the statements root until T6); `select.test.ts` (the queries' and
  views' trees, messages, boundary rules, recovery, nesting depth and the
  match table's linear time, T5b's forms included); `select-print.test.ts`
  (P1–P4 and the family golden `../stringify.sqlserver.query.golden.sql`,
  which pins every query, FROM, GROUP BY, view and subquery kind) with
  `select-corpus.ts` (printer cases, malformed sources, and the accepted
  `select-rows.ts` and `query-tail-rows.ts` rows split as the tables corpus
  is: `SELECT_STATEMENTS`, `SELECT_ON_ONLY`); `query-arbitraries.ts`
  (generated queries and views for R1, and with `runnable`, queries over the
  oracle's fixture); `cross-mode.test.ts` (a tree printed once reads the same
  under both QUOTED_IDENTIFIER settings, scripts included); `script.test.ts`
  (the splitter, script trees, spans and recovery, the QUOTED_IDENTIFIER
  switch, the script printer), `objects.test.ts` and `procedural.test.ts`
  (the object statements' — DROP and T8's — and SET and
  USE trees and messages), `objects-print.test.ts` and
  `procedural-print.test.ts` (P1–P4 and the family goldens
  `../stringify.sqlserver.{objects,procedural}.golden.sql`) with
  `script-corpus.ts` (printer cases, script cases, malformed sources, and the
  accepted DROP / SET / USE rows split by setting), and `format.test.ts`
  (`format`'s guarantees through `harness/format.ts` over every corpus,
  commented, at three layouts; a source holding a bare `go`, `exit`, `quit`,
  `reset` or `ed` stays out of the commented corpus, since a comment before it
  would start its line). `property.test.ts` adds R3 for every arbitrary and
  R1–R3 for generated scripts. T6b adds `modules.test.ts` (module and ENABLE /
  DISABLE trees, bodies, messages) and `modules-print.test.ts` (P1–P4, the
  family golden `../stringify.sqlserver.modules.golden.sql`, and the printer's
  module rules) with `module-corpus.ts` (its printer cases and accepted rows;
  ENABLE / DISABLE sources live there alone, `holdsEnableTrigger`; a body
  holding `"` is read under ON alone, `MODULE_ON_ONLY`, and stays out of the
  cross-mode test, since it means what its source's setting says),
  `module-arbitraries.ts` (generated modules and procedural statements for
  R1–R3), and `fixtures.test.ts` with `fixture-corpus.ts` (the SSMS-style
  fixtures in `../fixtures/sqlserver/`: two hand-written in SSMS's shape, one
  from sqlpackage's `/Action:Script`; each parses, prints and parses back to
  the same tree, LF and CRLF, keeps its comments through `format`, and stays in
  a scratch database: `outsideScratch`).
  T9 adds `control.test.ts` (WHILE, labels and GOTO, RETURN, WAITFOR,
  TRY…CATCH, THROW, RAISERROR and transactions: trees, messages, boundaries,
  500-deep nesting) and `cursors.test.ts` (cursors, EXEC's forms, EXECUTE AS,
  REVERT, SET on a member) with `control-rows.ts` (their oracle rows, spread
  into `procedural-rows.ts`), and `oracle-control.ts` with
  `oracle-control.test.ts` (the control-flow run check's allowlist, without a
  server). The module and procedural goldens hold T9's kinds.
  T7 adds `dml.test.ts` (DML trees, spans, messages, boundaries, recovery
  and long inputs) and `dml-print.test.ts` (P1–P4, the family golden
  `../stringify.sqlserver.dml.golden.sql`, the spellings and the trees no
  spelling reads back) with `dml-corpus.ts` and `dml-arbitraries.ts`
  (generated DML for R1–R3, and runnable DML for the oracle's DML check).
  `../sqlserver-adapter.ts` gives the runners an
  expression, a condition, a statements and a scripts adapter per mode (the
  scripts adapter's `parse` / `diagnose` are `parseScript` / `diagnoseScript`;
  every adapter's `format` is print/format.ts's); the coverage battery
  measures through the scripts adapter. And the server oracle.
  `oracle-corpus.ts` lists the rows. `sql` rows are whole batches the parser
  doesn't read yet (the sentinels and `lexer-rows.ts`'s lexer rows; a row that
  waits for a later slice is noted `pending <slice>`), each with what this
  package's reading of T-SQL says SQL Server 2022 answers (`v2019` where 2019
  differs; one status, or one per mode), the error numbers where they tell
  readings apart, and the lexer's reading under each mode the row runs in
  (`DEFAULT`, `QUOTED_IDENTIFIER_OFF`, asked in the listed order).
  `expression-rows.ts` and `table-rows.ts` hold parsed rows: `expr` (sent as
  `SELECT <expr> AS v`), `cond` (sent as `SELECT CASE WHEN <cond> THEN 1 ELSE
  0 END AS v`) and `stmt` (sent as written), with `declare` for the variables
  PARSEONLY needs declared. Their `expect` is what the parser does, held to
  the servers by the union rule (`acceptance.test.ts`'s `unionProblems`): it
  parses when either server accepted, refuses when both rejected, and
  otherwise (an `invalid` answer, none accepted) parses unless `parserCheck`
  says it makes the check; `only` names the one server whose grammar takes the
  text, `errors` / `errors2019` pin the numbers of a server that didn't
  accept, and `strict` / `lax` are the escapes, one per direction (`lax` never
  on `stmt` rows). A row with an `invalid` answer names the check in its note
  (`check: …`, after an optional `<area>: `). `oracle.test.ts` sends each to
  SQL Server 2022 and 2019 as one batch under `SET PARSEONLY ON` (`pnpm
  oracle:sqlserver`; the client is `tedious`, in `oracle-session.ts`, which
  fails a request that ends without a server error) and pins every error
  number in `acceptance.golden.json`: no error is `accepted`, a syntax error
  (102, 103, 105, 113, 156, 193, 1038) `rejected`, any other `invalid`, which
  needs a `check:` note. It also probes `keyword-candidates.ts` (Microsoft's
  reserved, ODBC and future keywords) as `SELECT 1 AS <word>` and pins the
  refused words in `server-lists.golden.json`. Both goldens are written by the
  oracle only. `acceptance.test.ts` holds the rows to them without a server (a
  row with no golden entry fails, naming `pnpm oracle:sqlserver`), and
  `permission-rows.ts` generates T8's permission sweep (every permission
  `permissions.ts` knows, with no ON, a bare ON name and each class; acceptance
  only, in no printer corpus), and `oracle-runner.test.ts` holds `scripts/sqlserver-oracle.mjs`'s regenerate
  check and its licence gate (`SQLSERVER_ORACLE_ACCEPT_EULA=1`). The oracle's
  evaluation test checks the printer against the servers on two more sessions
  per server, with PARSEONLY off (one runs and describes, one is under SET
  SHOWPLAN_XML ON): every accepted `expr` and `cond` row, and every accepted
  `stmt` row that is a list-only SELECT (no clause past its items, no
  assignment; every other query is the query check's), that binds only `a`,
  `b`, `c`, `s`, `d` (a derived table binds them) and calls nothing volatile
  (ODBC's NOW, CURDATE, CURTIME and CURRENT_* calls and `{t …}` included;
  full-text predicates, a subquery's tables other than its own derived tables,
  and named windows, which only a query's WINDOW clause binds, aren't
  evaluated), the round-trip sources and generated expressions give the same
  value as their printed form (serialised on the server with FOR JSON, which
  keeps decimals, offsets and binary exactly; the client would not), the same
  type (`sys.dm_exec_describe_first_result_set`) and the same QueryHash, under
  each mode; a `stmt` row compares its columns' names and each column's value.
  A row's `value` (or `{ error }`) and `columns` pin the source's own answer
  on both servers: those rows are the precedence probe, and settle the values
  PARSEONLY can't show (line continuations, signed money, `0x` padding). Forms
  only 2022 reads are evaluated on 2022 alone. Every round-trip source and its
  printed form also get the same PARSEONLY answer. A source is asked, and
  evaluated, only of the servers that read it as its tree does: 2022-only
  forms (`only2022`) of 2022, and 2019's readings of a bare TRIM side word as
  a column, a call or a static type (`only2019`) of 2019. A test marked `//
  oracle: <note>` is confirmed by the row with that note; `// T0b: <fact>`
  marks what the plan's spike answered where no row can confirm it yet (a
  value PARSEONLY can't show); `// sweep: <fact>` what both servers answered
  when probed by hand for a form no row may hold (one that changes the
  session: OFFSETS, FIPS_FLAGGER, PARSEONLY and its kin, sqlcmd's command
  lines); `// server-check` marks a form stated without a server answer.
  `script` rows (T6a, `script-rows.ts`) are whole scripts sent through each
  image's own sqlcmd (`oracle-sqlcmd.ts`: `docker exec -i` into the container
  named in `scripts/sqlserver-oracle.json`, or a sqlcmd 18 on this machine
  named by `SQLSERVER_ORACLE_SQLCMD` for servers you started yourself; `-C -I
  -x -X -e`, the script on stdin after `SET PARSEONLY ON` / `GO`, the password
  through the environment), so sqlcmd splits them: the runner finds this
  package's batches, in order, in sqlcmd's echo (each batch's text, then a
  line break), reads each batch's `Msg` (or `HResult 0x…`) numbers, and the
  line sqlcmd refuses; a different split fails the row. `batches` holds what
  the parser does with each batch sqlcmd sends (an empty one isn't sent), held
  per batch by the union rule; `clientError` the refused line. With neither
  the containers nor `SQLSERVER_ORACLE_SQLCMD`, the record test fails rather
  than write a golden without the script entries. A row may not change the
  session (`sessionChange`): no PARSEONLY, NOEXEC, FMTONLY, SHOWPLAN_*,
  FIPS_FLAGGER or OFFSETS in any row, QUOTED_IDENTIFIER and ANSI_DEFAULTS only
  in script rows, no USE of a database but master, and in script rows no
  sqlcmd command line and no GO count above 2 (sqlcmd sends a batch that many
  times). The catalog-snapshot test creates every table row the parser reads
  and a server accepts (under each of its modes) from the row and from its
  printed form, after the row's `setup:` batches (`{db}` and `{path}`
  substituted; never sent under PARSEONLY, so not part of the golden's key:
  each statement text appears once per mode list), in a scratch database
  `parser_kit_snapshot` that is emptied between runs (a fresh one for rows
  that add a filegroup or a ledger table), and compares the catalog
  (`catalog-snapshot.sql`: flat, tagged rows over the catalog views, ids and
  made-up names normalised, sorted). A row must run, or name why not in
  `snapshot:` (the servers' error number first, for the whole row or per
  mode); then its printed form must fail alike. Of the table rows, FILESTREAM
  is the only parse-only clause (SQL Server on Linux has none); filegroups, partition
  schemes, temporal and memory-optimized tables, MASKED, ENCRYPTED and
  DATA_COMPRESSION are all created. `#temp` tables are snapshotted in tempdb.
  The query check (T5a) seeds `parser_kit_query` on each server from
  `fixtures/oracle-schema.sql` (tables `t` and `u`, view `vt`, function `f`,
  and the system-versioned `tt` with its history `tt_history`, filled with
  fixed periods before versioning is turned on, so each FOR SYSTEM_TIME form
  returns its own rows) and runs every accepted query row that names only the
  fixture (and its CTEs), declares nothing but OPENXML's handle `@d` and
  assigns nothing, the query printer cases that do, and generated queries
  (T5b's deterministic forms included: PIVOT / UNPIVOT, `{oj}`, OPENJSON over
  literals, ordered FOR XML / JSON, OPTION), each beside its printed form: the
  same QueryHashes (SHOWPLAN_XML: structure), result shape
  (describe_first_result_set: names and types) and rows (as tedious returns
  them, in order under a top-level ORDER BY, sorted otherwise: literals and
  TOP / OFFSET counts, which the hash ignores; long decimals and
  sub-millisecond times stay the evaluation check's, which serialises on the
  server); a query with INTO runs in a rolled-back transaction and compares
  the row count and the new table's columns; a text that fails must fail
  alike. A TABLESAMPLE without REPEATABLE samples at random, so its rows
  aren't compared (`randomRows`, the view check too); FOR XML's XMLDATA and
  XMLSCHEMA name their inline schema by a per-session counter, which the
  comparison normalises. OPENXML rows over the handle `@d` run after a
  preamble that fills it (`sp_xml_preparedocument` over a fixed document,
  freed after the row). Parse-only, never run (`runnable`): OPENQUERY and
  OPENROWSET (a linked server, a provider or files), CONTAINSTABLE and
  FREETEXTTABLE (full-text isn't installed in either image:
  `FULLTEXTSERVICEPROPERTY('IsFullTextInstalled')` is 0), and FOR BROWSE
  (tedious never finishes reading browse-mode metadata). At least 60% of the
  eligible rows, and a quarter of the generated queries, must run on each
  server. The view check creates each accepted view row and its printed form
  in turn in the same database and compares the view's columns, flags (CHECK
  OPTION, VIEW_METADATA, SCHEMABINDING, ENCRYPTION) and rows. T6b adds three
  checks in the scratch database, each guarded on the parsed tree
  (`staysInScratch`: no ALL SERVER target, no trigger target in another
  database, for the source and the re-parsed printed form alike). The module
  check creates each accepted module row (after a fixed preamble, its `setup:`
  and, for ALTER, a stub of the same return kind or trigger target) and its
  printed form, under each of its modes, and compares the module snapshot
  (module flags with uses_quoted_identifier and uses_ansi_nulls, EXECUTE AS by
  name, parameters, numbered procedures, triggers and their events, returned
  columns, extended properties; not `OBJECT_DEFINITION`, which keeps the
  source text, so parameter defaults rest on the round trips and the PARSEONLY
  pairs); temporary procedures are never created. The ENABLE / DISABLE check
  runs only rows made of top-level ENABLE / DISABLE statements on an object or
  DATABASE (ALL SERVER rows are PARSEONLY only: a server trigger sits outside
  the scratch database) and compares every trigger's is_disabled. The fixture
  check runs each fixture's batches, then its printed form's, each in a fresh
  scratch database on a fresh session, and compares the catalogs (T4's table
  snapshot and the module snapshot); `EMPTY_SCRATCH` drops database triggers,
  modules and users first. The DML check (T7) seeds its own copy of the
  fixture and runs each accepted DML row that
  writes only `t`, `u`, a CTE or FROM alias over them or a declared table
  variable, and reads only the fixture (no OPENQUERY / OPENROWSET / function
  target, CURRENT OF, write to `tt` (its periods take the clock), `vt` or
  `f`, or volatile call), the printer cases that do, and generated
  statements, each beside its printed form in a transaction rolled back
  after it: the same QueryHashes and statement types (SHOWPLAN_XML), errors,
  row count, OUTPUT rows and contents of t, u and declared table variables
  (sorted). DML TOP, UPDATE … FROM and a MERGE UPDATE may pick different
  rows on two runs, so those compare errors, counts and plans only. The
  query check's floors apply.
  T9's module rows give each body statement kind a module created on both
  servers from its printed form; a row whose body holds EXECUTE AS (the
  module check's database has no scratch principals) or a DDL trigger whose
  T9 body would run when the check drops objects between rows carries a
  `parseOnly` reason, and the module check never creates it
  (`moduleCreatable`). T9 adds the control-flow run check: each `run: true`
  row (`control-rows.ts`) that `oracle-control.ts`'s allowlist admits, for
  the tree and its printed form alike (control flow over variables, table
  variables, `#temp` tables, the fixture's `t` and `u` and LOCAL cursors; no
  EXEC, transaction, WAITFOR, EXECUTE AS / REVERT, GLOBAL cursor, volatile
  call or remote source), runs on a fresh session in the seeded query
  database, beside its printed form, under its mode, and the two must give
  the same events (`Session.trace`: messages, errors, result sets and rows,
  in order) and leave no transaction open; at least 40 rows run per server.
  Every session that sends rows under PARSEONLY first proves it holds
  (`openAll()`'s canary: a CREATE ROLE under PARSEONLY must leave no role).
  The sessions send whole batches (`execSqlBatch`); never send a row through
  `sp_executesql` (tedious's `execSql`), where a SET reverts when it returns,
  so a PARSEONLY row would run (found while probing T8 by hand).
  T8's rows (`objects-rows.ts`'s `T8_ROWS`) add the objects check, the only
  one that runs security statements, with a safety layer of its own
  (`oracle-security.ts`, tested without a server in
  `oracle-security.test.ts`):
  - **Only on the oracle's own containers:** it runs when
    `SQLSERVER_ORACLE_SECURITY=1`, which `scripts/sqlserver-oracle.mjs` sets
    for the containers it started (`scripts/sqlserver-oracle-env.mjs`, also
    written by `--start-only`); servers someone started themselves skip it
    unless they set the flag, and under CI a missing flag fails the test.
  - **A non-sysadmin runner:** the sa session creates a run-unique login
    `parser_kit_t8_<hex>` with a generated password, grants it only CREATE ANY
    DATABASE and ALTER ANY LOGIN, and makes it the owner of the scratch
    database `parser_kit_objects`; the runner's server permissions are
    asserted (`RUNNER_PERMISSIONS`, per server) before any row runs, and every
    row, setup and printed form runs as the runner. The servers themselves
    refuse it `sa`, the fixed server roles and server-scope grants.
  - **An allowlist from the tree:** every T8 row, the permission sweep and
    the object printer cases name no built-in (sa, dbo as a principal, guest,
    public, sys, INFORMATION_SCHEMA, `##…##`, `NT AUTHORITY\…`, the fixed
    server and database roles, the system databases), PARSEONLY-only rows
    excepted for `public` as a grantee and `dbo` as an owner or a schema
    securable; a row that runs names only the scratch principals (`t8_l1`–3,
    `t8_u1`–3, `t8_r1`–3), schemas (`t8_s1`–3, or `dbo` as a qualifier or
    default schema) and databases (`t8_d1`, `t8_d2`, the scratch database),
    and no server-level permission or HASHED password; a login's name (its
    own, a new one, FOR LOGIN, LOGIN =) is a scratch login, a database
    principal's a scratch user or role; it is a kind the allowlist reads
    (T8's, CREATE TABLE and views, of which only their own names are read, not
    a view's query or a column's type; USE, SELECT and anything else is
    refused); and its setup batches are parsed and held to the same rules,
    nothing of a refused row running (`rowProblems`). A row the allowlist refuses carries
    a `parseOnly` reason (Windows, certificate, key, credential and Entra
    principals, HASHED passwords, contained users' passwords, OLD_PASSWORD,
    server-level permissions, unusual names in principal positions).
  - **Passwords and names:** committed rows hold only the placeholder `'pw'`
    (or the dummy hash `0x0200`); `prepare` replaces each with the run's
    generated password and gives `t8_l*` logins and `t8_d*` databases a run
    suffix, token by token, before parsing, so the printed form holds the same;
    failures report rows by note with the secrets masked back (`masked`).
  - **What it compares:** for each row a server reads (accepted or `invalid`
    under PARSEONLY: a GRANT naming a missing principal is 15151 there), the
    scratch database is emptied (`EMPTY_OBJECTS`: schema-bound objects,
    permissions granted by or to its principals, role memberships, schemas,
    roles, users; then the run's logins and databases), the row's `setup:`
    runs, then the row, then `objects-snapshot.sql` (schemas, views, types and
    table types' columns, indexes and checks, sequences, synonyms, database
    principals, role members, permissions, and the run's logins and
    databases) with `catalog-snapshot.sql`'s table rows; the same for the
    printed form, and the two must be equal, or fail alike when `snapshot:`
    names the error. `fresh: "memory-optimized"` rows get a fresh database
    with a memory-optimized filegroup. At least three rows of each statement
    kind must run on each server. Leftovers of an aborted run are matched by
    their exact generated shapes only, and the test asserts nothing is left.
- `src/postgres/` — the PostgreSQL dialect: `lexer.ts` (tokens, folding,
  strings, psql script lexers), `grammar.ts` (AST types, reserved words, the
  Pratt table, one rule per statement, the two root grammars), `ast.ts` (the
  explicit type-only list of public AST types; `entry.test.ts` keeps it in step
  with `grammar.ts`) and `index.ts` (the `postgres` object and its public
  types; the `@parser-kit/sql/postgres` subpath export). The root `index.ts`
  exposes PostgreSQL's AST types as a namespace (`Postgres.Stmt`), for
  compatibility; other dialects' types are on their subpaths only.
- `src/postgres/print/` — the printer, AST back to SQL, public only as the
  `postgres` object's `stringify` / `stringifyScript` / `format`. `context.ts` holds the options and the
  lexical rules (keywords, name quoting, strings) and re-exports the shared
  doc helpers and `NotPrintableError`, so the family modules import them from
  one place, `expr.ts` every expression,
  `types.ts` type names, and each statement family has a module declared with
  `defineFamily` (`registry.ts`, the shared registry typed on `Stmt`): `query.ts` (queries and FROM items),
  `dml.ts`, `tables.ts`, `objects.ts` and `roles.ts`. A family lists the kinds
  it prints and the kinds it doesn't print yet, which throw
  `NotPrintableError`; printing a kind means a handler in its family's module
  and cases in `test/stringify-cases/<family>.ts`, so families land in
  parallel without sharing a file.
  `index.ts` joins the families into the statement printer and `stringify`.
  Parentheses come from the grammar's Pratt tables through `precedence`, so a
  group that builds a new node kind needs its printer-only `nodes` / `rhs`
  annotation too. `expr.ts` and `query.ts` import each other: neither may use
  the other's exports at module load, only inside functions. Some AST pieces
  serve several families (`RelationOption`, `GenericOption`, `ObjectRef`,
  `FunctionArg`, the rename / owner / schema actions, `AlterConfigAction`,
  `TransactionMode` and its `transactionMode` / `transactionModes` printers);
  the first family that prints one puts its printer in a shared module
  (`print/shared.ts`) for the others to import, rather than in its own. SET,
  SHOW and RESET of every kind print through `shared.ts`'s `parameterSet` and
  `configTarget`, and ALTER VIEW and ALTER DOMAIN through `tables.ts`'s
  `alterAction`; `words` (docs joined by spaces) comes from
  `src/shared/print/docs.ts` through `context.ts`, which holds `kwWords` (the keywords a camelCase tree value spells). A keyword list the
  grammar already holds is imported from `grammar.ts`, not copied: the parser
  bundle carries it anyway, so it costs the printer nothing.
  `format.ts` is `postgres.format`: it parses a script with
  `collectComments` (`lexer.ts`), which has the parse lexers report each
  comment they skip and each `;` by span, and places the comments around the
  printed statements by span. The AST never holds comments, so a reader that
  skips a comment inside another token must report it too.
- `test/` — unit tests (`postgres.test.ts`), the entry-surface pin
  (`entry.test.ts`), the parity harness and its goldens, the PostgreSQL coverage
  battery (`pg-coverage.ts`) and the pg_dump corpus (`pg-dump-corpus.ts`,
  `fixtures/pg-dump/`, pagila vendored under the PostgreSQL License) and
  `psql-split.ts`, the psql-style statement splitter the corpus test uses.
  The runners those suites share live in `test/harness/`, generic over a
  dialect adapter (`harness/dialect.ts`; PostgreSQL's is
  `postgres-adapter.ts`, the frozen `postgres` object spread with `PLAIN` and
  the COPY rule `format` keeps): `round-trip.ts` (P1, P2, P4, the printable
  collection and P3's golden text), `format.ts` (`format`'s check and the
  comment-before-every-token pairs), `property.ts` (seed and run settings, the
  R1/R2 check), `parity.ts` and `coverage.ts`. A runner returns its result
  (failures, a golden's text, or a coverage report); the test file asserts them empty and takes the
  snapshot, in that order, so a golden path is the test file's to choose.
  `spans.ts` (`spanBoundaryFailures`, `treeSpanFailures`, `sliceSpan`) checks
  that every node of any dialect spans whole tokens, for `test/spans.test.ts`,
  and so does every sub-span: a member of a node's `span` beside `start` and
  `end`, named after the string field it locates (`span.name`, `span.alias`,
  `span.table`, `span.columns[i]`), which must also lie inside its node and
  name one of its fields. A located field that is an object (an `Alias`,
  SQLite's `Name` / `QualifiedName`) carries its own `span` instead.
  `test/reference-spans.test.ts` pins each dialect's located names.
  `harness.test.ts` breaks one behaviour per runner to prove it reports it.
  `harness/bounded.ts` runs a call under a `vm` timeout, which interrupts a
  synchronous loop as a vitest timeout can't, for the hang tests:
  `unterminated.test.ts` (every dialect's four entry points on input that ends
  inside each lexical construct), `truncation.ts` with one
  `truncation.<dialect>[.<n>].test.ts` per part (every parity source cut at
  every few bytes through `diagnose` and `diagnoseScript`; the cuts are
  grouped into tests by estimated cost, a cut's length plus a fixed cost per
  call, so a few long sources can't push one test past vitest's 5 s timeout
  on a loaded machine, and `truncation-chunks.test.ts` holds the grouping to
  the same cuts) and `mysql/unterminated.test.ts` (open versioned comments).
  All three call `checkEachReturns`, which holds each call to its bound under
  one watchdog per batch of calls (a watchdog thread per call cost more than
  the calls, and ten times as much on a loaded machine);
  `harness/bounded.test.ts` holds it to that bound with stubs that hang, run
  slow, or run long in total;
  `lexer-progress.test.ts` reads every public lexer as recovery does (record
  the croak, read on) over the same cases (`unterminated-cases.ts`).
  `script-scaling.test.ts` holds every dialect's `parseScript` and
  `diagnoseScript` (and, on many failing statements, `diagnose`) to time
  linear in the input's size (N bytes run 8 times against 8N bytes run once,
  per byte under 2.5×, re-measured up to three times; one run per size keeps
  it light beside the timed truncation files), over shapes that each made an
  old quadratic cost show: MySQL's splitter once rescanned the rest of the
  input or the statement so far on every line, SQLite's script root the
  script's line breaks on every statement, and its recovery a set of every
  statement end on every failing one. A splitter or script root must not search past the line or the
  statement it is on, or rebuild what it has read, for each line or
  statement.
  `format.test.ts` holds `postgres.format` to its guarantees (same items back,
  every comment kept, idempotent) over the corpora and `format-cases.ts`.
  `stringify.test.ts` round-trips the corpus, the parity lists, the accepted
  battery rows, the pg_dump statements that parse and each family's cases in
  `stringify-cases/` through the printer (`stringify.<family>.golden.sql` pin
  its width-80 output per statement family; `STRINGIFY_REPORT=1` prints what
  isn't printable yet), and `parity-corpus.ts` holds the parity lists both
  harnesses read. `libpg-query.differential.test.ts` holds the parser and the
  printer to PostgreSQL 17's own parser (the `libpg-query` dev dependency,
  WASM): the same inputs accepted, and printed SQL that PostgreSQL parses to
  the same tree as its source (`LIBPG_QUERY_REPORT=1` prints the counts). A
  new disagreement is a bug to fix or an entry, with its reason, in that
  file's `PARSER_DIFFERENCES` / `PRINTER_DIFFERENCES`. `readme-examples.ts`
  holds an example of each parse-time item in the README's "Not yet supported"
  and "Accepted, but PostgreSQL rejects" lists, which the differential turns
  into parser entries. `sources.ts` holds the source lists several harnesses
  share (the family cases, the pg_dump files and their statements).
  `property.test.ts` round-trips random SQL from `arbitraries.ts` (fast-check,
  text-level generators that only build SQL that parses) through `stringify`
  and `format`, seeded and capped for CI; `PROPERTY_RUNS=20000` (which also
  lifts the timeout) and `PROPERTY_SEED` explore further. Generated SQL that
  doesn't parse is triaged against the grammar before the generator changes,
  and a bug it finds gets a fixed case in `stringify-cases/` or
  `format-cases.ts`.
- `bench/` — the node-sql-parser comparisons. `bench-baseline.json` at the repo
  root keys on their file paths and group names.

Only `build/`, `src/` and the changelog are published (`files` in `package.json`), plus the files npm always adds; CI's Package
job (`../../scripts/verify-packages.sh`) fails if tests, benches, goldens or
fixtures reach the tarball. A dialect built before it ships has its
`src/<dialect>` and `build/*/<dialect>` left out of `files` until it ships
(none today: every dialect has shipped), and the same job fails if any of
them reaches the tarball: every dialect in its `ALL_DIALECTS` without a `ship`
line.
The build's `package.json` stubs (`scripts/write-dist-pkgjson.mjs`) declare
`sideEffects: false`, so a bare import of any entry bundles to nothing (a
check in the same job).

## Rules

- **The public API is `src/index.ts` and each shipped dialect's
  `src/<dialect>/index.ts` and `parser.ts` (PostgreSQL, MySQL, SQLite, SQL Server).** Removing or
  renaming an export or a dialect method, or changing an AST node's shape, is
  a breaking change for npm consumers and needs a changeset that says so.
  `test/entry.test.ts` pins the exported values and the dialect objects' keys.
  Lexer and grammar plumbing (`sqlParseLexer`, `copyDataError`, `routineDepth`,
  the root grammars, MySQL's factories) stays internal: export it from the
  dialect's `index.ts` only on purpose. The root stays PostgreSQL's: a new
  dialect is subpath only. It gets its own directory, and ships with two
  subpaths in `package.json` `exports` and `typesVersions` (and its two `files`
  negations removed), one `ship` line in `scripts/verify-packages.sh`, two
  aliases in the root `vitest.config.ts` and `test/skills/tsconfig.json`, and
  its entries in `test/skills/coverage.test.ts`. A dialect's directory may
  exist before its subpaths, which are added when it ships (SQLite's and SQL
  Server's were).
- **New AST fields are optional and left out when absent**, so trees for input
  that doesn't use the construct stay byte-identical (see the README's AST
  conventions).
- **Never regenerate a golden to make a change pass.** `test/parity.*.golden.json`
  pin every corpus AST (spans included) and every `diagnose()` message, and
  `test/stringify.*.golden.sql` the printer's output. When
  output is meant to move, regenerate with `pnpm test -- -u` from the repo root
  and call the diff out.
- **Keep the README's lists in step with the battery.** A change that moves a
  `pg-coverage.ts` or `pg-dump-corpus.ts` row also updates the README tables and
  the "Not yet supported" / "Known wrong ASTs" / "Accepted, but PostgreSQL
  rejects" / "Behaviour changes" lists. When a change fixes an item of "Not yet
  supported" or "Accepted, but PostgreSQL rejects", delete its example from
  `test/readme-examples.ts` (the differential fails until you do); add one for
  a new parse-time bullet.
