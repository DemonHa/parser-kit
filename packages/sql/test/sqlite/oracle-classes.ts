// The SQLite oracle's classifier: what an engine's refusal of a statement
// means, read from its message (every error is SQLITE_ERROR, code 1, so the
// code can't tell them apart).
//
// The lists come from a census of every `sqlite3ErrorMsg` reachable from
// `sqlite3_prepare_v3` in the SQLite 3.55.0 source (parse.y, tokenize.c,
// util.c, build.c, alter.c, trigger.c, attach.c, expr.c, resolve.c, select.c,
// insert.c, update.c, delete.c, window.c, upsert.c, pragma.c, where.c, …),
// probed on both engines where a single statement can reach the message.
// Timing decides the class:
//
// - `rejected`: the tokenizer or the LALR driver refused the text.
// - `check`: a grammar-shape rule raised before the statement's last token
//   was read (from a parse.y action or a function it calls), or one raised at
//   the end that still fires inside a CREATE VIEW body, where resolution is
//   deferred, or (L4) one raised at the end, before any name resolution, that
//   the statement's tokens alone decide and nothing defers: the shape rules
//   of CREATE TABLE (STRICT types, WITHOUT ROWID's key, generated columns
//   only), ADD COLUMN (a PRIMARY KEY or UNIQUE column) and CREATE INDEX
//   (NULLS), each in its own statement kind only. The parser mirrors it: it
//   rejects the statement. Each has a name; a row that gets one carries a
//   `parse-check: <name>` note.
// - `stopped`: raised before the last token, depending on names (from the
//   schema, or declared earlier in the statement) the parser doesn't track.
//   The engine never read the rest, so the answer constrains nothing: its
//   rows carry a `stopped:` note.
// - `invalid`: raised by the statement's final action or later (name
//   resolution, code generation, the planner). The grammar took the text, so
//   the parser accepts. Those marked `shape` below are end-of-statement rules
//   raised by name resolution, or the tokens alone decide but something defers
//   them. The ones the tokens alone decide and nothing defers are mirrored as
//   `check`s in their own kind: L4's, L5's CREATE VIEW parameters
//   (`create_view`) and L6's trigger variables (`create_trigger`); L6 decided
//   the upsert target's NULLS and RETURNING's `TABLE.*` stay `invalid` (both
//   come after the table lookup).
// - `limit`: a size limit (`sqlite3_limit`, or a fixed one). Not grammar, so
//   the parser doesn't mirror it: rows carry a `lax: limit` note.
//
// A message can take a different class by statement kind (the kind is part of
// each rule), by engine (`engines`), or even within one kind: those rules list
// several classes (ambiguous), and the row resolves them (an `sql` row's
// `expect` / `v339.expect`, a `lex` row's `classes`). A message no rule
// matches fails the oracle until it is added here, so a class is never guessed.

import { createInputStream, type Token } from "@parser-kit/core";
import { createSqliteLexer, type SqliteTokenType } from "../../src/sqlite/lexer";

export type EngineName = "3.55" | "3.39";
export const ENGINES: readonly EngineName[] = ["3.55", "3.39"];

/** What an engine answered: `accepted`, or the class of its refusal. */
export type Status = "accepted" | "rejected" | "check" | "stopped" | "invalid" | "limit";
export type Refusal = Exclude<Status, "accepted">;

/** Whether an answer means the engine's grammar read the whole statement. */
export const parsed = (status: Status): boolean => status === "accepted" || status === "invalid";

export type StatementKind =
  | "select"
  | "insert"
  | "update"
  | "delete"
  | "create_table"
  | "create_view"
  | "create_index"
  | "create_trigger"
  | "create_vtab"
  | "alter_add_column"
  | "alter"
  | "drop"
  | "pragma"
  | "other";

interface Rule {
  pattern: RegExp;
  classes: readonly Refusal[];
  /** The kinds it applies to; every kind when absent. */
  kinds?: readonly StatementKind[];
  /** The engines it applies to; both when absent. */
  engines?: readonly EngineName[];
  /** A `check`'s name, which the row's `parse-check:` note starts with. */
  check?: string;
}

const C = (check: string, pattern: RegExp, kinds?: readonly StatementKind[]): Rule => ({
  pattern,
  classes: ["check"],
  check,
  ...(kinds && { kinds }),
});
const S = (pattern: RegExp, kinds?: readonly StatementKind[]): Rule => ({
  pattern,
  classes: ["stopped"],
  ...(kinds && { kinds }),
});
const I = (pattern: RegExp, kinds?: readonly StatementKind[]): Rule => ({
  pattern,
  classes: ["invalid"],
  ...(kinds && { kinds }),
});
const L = (pattern: RegExp): Rule => ({ pattern, classes: ["limit"] });

const TABLE_LIKE: readonly StatementKind[] = ["create_table", "create_vtab"];

/** The rules, first match wins: a kind-scoped rule comes before the same message's general one. */
export const RULES: readonly Rule[] = [
  // --- rejected: the tokenizer and the LALR driver (parse.y %syntax_error, tokenize.c, util.c
  // sqlite3DequoteNumber's misplaced digit separator, with offset -1).
  { pattern: /^near ".*": syntax error$/s, classes: ["rejected"] },
  { pattern: /^incomplete input$/, classes: ["rejected"] },
  { pattern: /^unrecognized token: ".*"$/s, classes: ["rejected"] },

  // --- ambiguous: one kind, two classes; the row says which.
  // expr.c sqlite3ExprAssignVarNumber: `?0` is a check, `?N` past the limit a limit.
  {
    pattern: /^variable number must be between \?1 and \?\d+$/,
    classes: ["check", "limit"],
    check: "variable number",
  },
  // expr.c sqlite3ExprListAppendVector (mid, a row value) or codegen (a subquery).
  { pattern: /^\d+ columns assigned \d+ values$/, classes: ["check", "invalid"], check: "columns assigned" },
  // expr.c sqlite3ExprAddFunctionOrderBy (mid, with OVER) or resolve.c (without).
  {
    pattern: /^ORDER BY may not be used with non-aggregate .+\(\)$/,
    classes: ["check", "invalid"],
    check: "order by non-aggregate",
  },
  // build.c sqlite3CreateIndex from PRIMARY KEY(x)/UNIQUE(x) (mid), or EndTable for CHECK and generated columns.
  { pattern: /^no such column: /, classes: ["stopped", "invalid"], kinds: ["create_table"] },
  // window.c sqlite3WindowChain (in a WINDOW clause, mid) or sqlite3WindowUpdate (in OVER, end).
  { pattern: /^no such window: /, classes: ["stopped", "invalid"] },
  { pattern: /^cannot override .+ of window: /, classes: ["stopped", "invalid"] },
  // attach.c via sqlite3FixSrcList: the ON table (mid) or the body (FinishTrigger, end).
  { pattern: /^trigger .+ cannot reference objects in database /, classes: ["stopped", "invalid"] },

  // alter.c sqlite3AlterBeginAddColumn (the table lookups) and build.c sqlite3AddColumn/AddCollateType
  // (the column checks): on 3.55 all run once the column's name and type are read, so at its first
  // constraint token (partway) or by the final action when nothing follows (after the parse). 3.39 runs
  // the table lookups at ADD (partway), and its column checks as 3.55 does.
  ...[
    /^no such table: /,
    /^virtual tables may not be altered$/,
    /^Cannot add a column to a view$/,
    /^table .+ may not be altered$/,
  ].flatMap((pattern): Rule[] => [
    { pattern, classes: ["stopped", "invalid"], kinds: ["alter_add_column"], engines: ["3.55"] },
    { pattern, classes: ["stopped"], kinds: ["alter_add_column"], engines: ["3.39"] },
  ]),
  ...[/^duplicate column name: /, /^no such collation sequence: /].map(
    (pattern): Rule => ({ pattern, classes: ["stopped", "invalid"], kinds: ["alter_add_column"] }),
  ),

  // --- by engine: 3.55 raises it mid-statement (insert.c sqlite3MultiValues), 3.39 at resolution.
  { ...C("values terms", /^all VALUES must have the same number of terms$/), engines: ["3.55"] },
  { ...I(/^all VALUES must have the same number of terms$/), engines: ["3.39"] },

  // --- check (parse.y actions and what they call, mid-statement).
  C("clause order", /^(ORDER BY|LIMIT) clause should come after .+ not before$/),
  C("table option", /^unknown table option: /, ["create_table"]),
  C("column list", /^syntax error after column name "/),
  C("trigger indexed by", /^the INDEXED BY clause is not allowed on UPDATE or DELETE statements within triggers$/),
  C("trigger not indexed", /^the NOT INDEXED clause is not allowed on UPDATE or DELETE statements within triggers$/),
  C(
    "trigger qualified name",
    /^qualified table names are not allowed on INSERT, UPDATE, and DELETE statements within triggers$/,
  ),
  C("trigger returning", /^cannot use RETURNING in a trigger$/),
  C("temp trigger qualified", /^temporary trigger may not have qualified name$/),
  C("in terms", /^IN\(\.\.\.\) element has \d+ terms? - expected \d+$/),
  C("frame", /^unsupported frame specification$/),
  C("window distinct", /^DISTINCT is not supported for window functions$/),
  C("join required", /^a JOIN clause is required before (ON|USING)$/),
  C("join type", /^unknown join type: /),
  C("nulls", /^unsupported use of NULLS (FIRST|LAST)$/, ["create_table", "create_trigger"]),
  // shape, mirrored (L4): sqlite3CreateIndex raises it at the end, before it looks the table up.
  C("index nulls", /^unsupported use of NULLS (FIRST|LAST)$/, ["create_index"]),
  // decided (L6): an upsert target's NULLS is raised after the table lookup, so it stays invalid outside a trigger.
  I(/^unsupported use of NULLS (FIRST|LAST)$/, ["insert"]),
  C("default not constant", /^default value of column \[.+\] is not constant$/, ["create_table", "alter_add_column"]),
  C("generated default", /^cannot use DEFAULT on a generated column$/, ["create_table", "alter_add_column"]),
  C("generated column", /^error in generated column "/, ["create_table", "alter_add_column"]),
  C("foreign key column", /^foreign key on .+ should reference only one column of table /, [
    "create_table",
    "alter_add_column",
  ]),
  C(
    "foreign key count",
    /^number of columns in foreign key does not match the number of columns in the referenced table$/,
    ["create_table"],
  ),
  C("ordered-set distinct", /^DISTINCT not allowed on ordered-set aggregate /), // source only: optional build

  // --- stopped (build.c, alter.c, trigger.c, window.c: names, mid-statement).
  S(/^(table|view) .+ already exists$/, TABLE_LIKE),
  S(/^there is already an index named /, TABLE_LIKE),
  S(/^unknown database /, [...TABLE_LIKE, "create_trigger"]),
  S(/^temporary table name must be unqualified$/, ["create_table"]),
  S(/^object name reserved for internal use: /, [...TABLE_LIKE, "create_trigger"]),
  S(/^duplicate column name: /, ["create_table"]),
  S(/^table ".+" has more than one primary key$/, ["create_table"]),
  S(/^AUTOINCREMENT is only allowed on an INTEGER PRIMARY KEY$/, ["create_table"]),
  S(/^generated columns cannot be part of the PRIMARY KEY$/, ["create_table"]),
  S(/^expressions prohibited in PRIMARY KEY and UNIQUE constraints$/, ["create_table"]),
  S(/^conflicting ON CONFLICT clauses specified$/, ["create_table"]),
  S(/^unknown column ".+" in foreign key definition$/, ["create_table"]),
  S(/^no such collation sequence: /, ["create_table"]),
  S(/^no such table: /, ["create_trigger"]),
  S(/^trigger .+ already exists$/, ["create_trigger"]),
  S(/^cannot create triggers on (virtual|shadow) tables$/, ["create_trigger"]),
  S(/^cannot create trigger on system table$/, ["create_trigger"]),
  S(/^cannot create (BEFORE|AFTER) trigger on view: /, ["create_trigger"]),
  S(/^cannot create INSTEAD OF trigger on table: /, ["create_trigger"]),
  S(/^duplicate WITH table name: /),
  S(/^.+\(\) is not an ordered-set aggregate$/), // source only: optional build

  // --- limit (sqlite3_limit, and the fixed ones).
  L(/^string or blob too big$/),
  L(/^statement too long$/),
  L(/^too many SQL variables$/),
  L(/^too many arguments on function /),
  L(/^too many columns (on|in) /),
  L(/^too many terms in (GROUP|ORDER) BY clause$/),
  L(/^too many terms in compound SELECT$/),
  L(/^Expression tree is too large \(maximum depth \d+\)$/),
  L(/^VIEWs and\/or subqueries nested too deep$/),
  L(/^Recursion limit$/),
  { ...L(/^parser stack overflow$/), engines: ["3.39"] },
  L(/^trigger ".+" contains too many steps$/),
  L(/^too many CTEs$/),
  L(/^more than \d+ aggregate terms$/),
  L(/^triggers nested too deep$/),
  L(/^too many FROM clause terms, max: \d+$/),
  L(/^at most \d+ tables in a join$/),
  L(/^too many references to ".+": max \d+$/),
  L(/^too many RIGHT JOINs$/),
  L(/^generated columns nested too deep$/),

  // --- check: the end-of-statement shape rules L4 mirrors (shape, mirrored): sqlite3EndTable's, which
  // report only the first that fires and replace an unknown last table option, and
  // sqlite3AlterFinishAddColumn's, which yield to the column's own checks.
  C("strict datatype", /^(missing|unknown) datatype for /, ["create_table"]),
  C("without rowid autoincrement", /^AUTOINCREMENT not allowed on WITHOUT ROWID tables$/, ["create_table"]),
  C("without rowid key", /^PRIMARY KEY missing on table /, ["create_table"]),
  C("generated only", /^must have at least one non-generated column$/, ["create_table"]),
  C("add column key", /^Cannot add a (PRIMARY KEY|UNIQUE) column$/, ["alter_add_column"]),
  // shape, mirrored (L5): sqlite3CreateView raises it first, before StartTable and any name lookup.
  C("view parameters", /^parameters are not allowed in views$/, ["create_view"]),
  // shape, mirrored (L6): sqlite3FinishTrigger raises it at the end, on the tokens alone, before any name lookup.
  C("trigger variables", /^trigger cannot use variables$/, ["create_trigger"]),

  // --- invalid: the end-of-statement shape rules (build.c EndTable and CreateView, attach.c via
  // FinishTrigger, alter.c AlterFinishAddColumn), then resolution, code generation and the planner.
  I(/^AUTOINCREMENT not allowed on WITHOUT ROWID tables$/), // shape
  I(/^PRIMARY KEY missing on table /), // shape
  I(/^unknown datatype for .+: ".*"$/), // shape
  I(/^missing datatype for /), // shape
  I(/^must have at least one non-generated column$/), // shape
  I(/^parameters are not allowed in views$/), // shape
  I(/^Cannot add a (PRIMARY KEY|UNIQUE) column$/), // shape
  I(/^(table|view) .+ already exists$/),
  I(/^index .+ already exists$/),
  I(/^there is already (an index|a table) named /),
  I(/^unknown database /),
  I(/^temporary table name must be unqualified$/),
  I(/^object name reserved for internal use: /),
  I(/^no such (table|view|column|index|trigger|function|module): /),
  I(/^no such column: ".+" - should this be a string literal in single-quotes\?$/),
  I(/^no such collation sequence: /),
  I(/^table .+ may not be (altered|modified|dropped|indexed)$/),
  I(/^view .+ (cannot reference objects in database .+|may not be altered|is circularly defined)$/),
  I(/^ambiguous column name: /),
  I(/^misuse of aliased (aggregate|window function) /),
  I(/^row value misused$/),
  I(/^sub-select returns \d+ columns - expected \d+$/),
  I(/^(subqueries|parameters|non-deterministic functions) prohibited in /), // shape for subqueries and parameters
  I(/^second argument to .+\(\) must be a constant between 0\.0 and 1\.0$/),
  I(/^.+\(\) may not be used as a window function$/),
  I(/^misuse of (window|aggregate) function .+\(\)$/),
  I(/^misuse of aggregate: .+\(\)$/),
  I(/^wrong number of arguments to function .+\(\)$/),
  I(/^FILTER may not be used with non-aggregate .+\(\)$/),
  I(/^FILTER clause may only be used with aggregate window functions$/),
  I(/^RANGE with offset PRECEDING\/FOLLOWING requires one ORDER BY expression$/), // shape
  I(/^cannot use window functions in recursive queries$/),
  I(/^recursive aggregate queries not supported$/),
  I(
    /^(multiple references to recursive table|circular reference|multiple recursive references|recursive reference in a subquery): /,
  ),
  I(/^table .+ has \d+ values for \d+ columns$/),
  I(/^'.+' is not a function$/),
  I(/^too many arguments on .+\(\) - max \d+$/),
  I(/^no tables specified$/),
  I(/^a NATURAL join may not have an ON or USING clause$/), // shape
  I(/^cannot join using column .+ - column not present in both tables$/),
  I(/^ambiguous reference to .+ in USING\(\)$/),
  I(/^(ON clause|table-function argument) references tables to its right$/),
  I(
    /^\d+(st|nd|rd|th) (ORDER|GROUP) BY term (out of range - should be between 1 and \d+|does not match any column in the result set)$/,
  ),
  I(/^SELECTs to the left and right of .+ do not have the same number of result columns$/),
  I(/^HAVING clause on a non-aggregate query$/),
  I(/^aggregate functions are not allowed in the GROUP BY clause$/),
  I(/^DISTINCT aggregates must have exactly one argument$/),
  I(/^hex literal too big: /),
  I(/^oversized integer: /),
  I(/^RAISE\(\) may only be used within a trigger-program$/),
  I(/^unknown function: .+\(\)$/),
  I(/^generated column loop on "/),
  I(/^expected \d+ columns for '.+' but got \d+$/),
  I(/^target object\/alias may not appear in FROM clause: /),
  I(/^no query solution$/),
  I(/^access to view ".+" prohibited$/),
  I(/^unsafe use of /),
  I(/^cannot (INSERT into|UPDATE) generated column "/),
  I(/^table .+ has no column named /),
  I(/^table .+ has \d+ columns but \d+ values were supplied$/),
  I(/^\d+ values for \d+ columns$/),
  I(/^cannot UPSERT a view$/),
  I(/^UPSERT not implemented for virtual table "/),
  I(/^(\d+(st|nd|rd|th) )?ON CONFLICT clause does not match any PRIMARY KEY or UNIQUE constraint$/),
  I(/^cannot modify .+ because it is a view$/),
  I(/^(UPDATE|DELETE) RETURNING is not available on virtual tables$/),
  // decided (L6): raised after the table lookup (`insert into nosuch … returning nosuch.*` says no such table).
  I(/^RETURNING may not use "TABLE\.\*" wildcards$/),
  I(/^foreign key mismatch - /),
  I(/^ORDER BY without LIMIT on /),
  I(/^use DROP (TABLE|VIEW) to delete (table|view) /),
  I(/^index associated with UNIQUE or PRIMARY KEY constraint cannot be dropped$/),
  I(/^(views|virtual tables) may not be indexed$/),
  I(/^cannot create a TEMP index on non-TEMP table "/),
  I(/^unable to identify the object to be reindexed$/),
  I(/^there is already another table or index with this name: /),
  I(/^cannot (rename columns of|drop column from|edit constraints of) (view|virtual table) "/),
  I(/^cannot drop (PRIMARY KEY|UNIQUE) column: "/),
  I(/^cannot drop column ".+": no other columns exist$/),
  I(/^cannot (add|rename to|rename from|drop) rowid alias: /),
  I(/^Safety level may not be changed inside a transaction$/),
  I(/^temporary storage cannot be changed (from within a transaction|while a backup is running)$/),
  I(/^not a writable directory$/),
  I(/^unsupported encoding: /),
  I(/^trigger ".+" may not write to shadow table "/),
  I(/^not authorized/),
  I(/^access to .+ is prohibited$/),
];

/** The classes `message` may take from `engine` in a statement of `kind`, and its check's name; undefined when no rule matches. */
export const classify = (
  engine: EngineName,
  kind: StatementKind,
  message: string,
): { classes: readonly Refusal[]; check?: string } | undefined => {
  const rule = RULES.find(
    (r) =>
      (r.kinds === undefined || r.kinds.includes(kind)) &&
      (r.engines === undefined || r.engines.includes(engine)) &&
      r.pattern.test(message),
  );
  return rule && { classes: rule.classes, ...(rule.check !== undefined && { check: rule.check }) };
};

/**
 * Whether an engine read a row's whole text: every statement accepted, or the
 * failing one `invalid` and last (an `invalid` statement before others means
 * the engine never read the rest). `at` is the failing statement's byte offset.
 */
export const readAll = (
  sql: string,
  answer: { status: Status; at?: number; message?: string; statements?: number },
): boolean => {
  if (answer.status === "accepted") return true;
  if (answer.status !== "invalid") return false;
  const rest = Buffer.from(sql)
    .subarray(answer.at ?? 0)
    .toString();
  // The statement ends at its first `;` token (comments and quoted names hold none), or, for CREATE
  // TRIGGER, at the first `;` after its END; it is the last when only `;` tokens follow. The trigger's END
  // is the first `end` right after a `;`: a body step ends in `;` and none starts with END, while END is a
  // plain name inside a step (`set end = 1`) and a CASE's END never follows a `;`.
  const trigger = statementKind(rest) === "create_trigger";
  let ended = false;
  let afterEnd = !trigger;
  let previous: Token<SqliteTokenType> | null = null;
  try {
    const stream = createSqliteLexer().parseLexer.tokenize(createInputStream(rest));
    for (let token = stream.next(); token !== null; previous = token, token = stream.next()) {
      const semicolon = token.type === "punc" && token.value === ";";
      if (ended && !semicolon) return false;
      if (semicolon && afterEnd) ended = true;
      if (
        trigger &&
        !afterEnd &&
        token.type === "ident" &&
        token.value === "end" &&
        previous?.type === "punc" &&
        previous.value === ";"
      ) {
        afterEnd = true;
      }
    }
  } catch {
    // A token the lexer refuses: past the statement's end, text the engine never read; before it, a
    // lexer disagreement, which the lexer check reports. Neither is a whole read.
    return false;
  }
  return true;
};

/** The note prefix a row needs for each class it may get. */
export const NOTE_PREFIX: Partial<Record<Status, string>> = {
  check: "parse-check: ",
  stopped: "stopped: ",
  limit: "lax: limit",
};

/** The first words of `sql`, folded, after comments and an EXPLAIN [QUERY PLAN] prefix; stops at a token error. */
const firstWords = (sql: string): Token<SqliteTokenType>[] => {
  const out: Token<SqliteTokenType>[] = [];
  try {
    const stream = createSqliteLexer().parseLexer.tokenize(createInputStream(sql));
    for (let token = stream.next(); token !== null && out.length < 400; token = stream.next()) out.push(token);
  } catch {
    // A bad token ends the words: the kind comes from the ones before it.
  }
  let i = 0;
  while (out[i]?.type === "punc" && out[i]!.value === ";") i++;
  if (out[i]?.value === "explain") {
    i++;
    if (out[i]?.value === "query" && out[i + 1]?.value === "plan") i += 2;
  }
  return out.slice(i);
};

const word = (token: Token<SqliteTokenType> | undefined): string => (token?.type === "ident" ? token.value : "");

/** The kind of the first statement in `sql`, which the rules are keyed on. */
export const statementKind = (sql: string): StatementKind => {
  const tokens = firstWords(sql);
  let i = 0;
  const w = (k = 0) => word(tokens[i + k]);
  if (w() === "with") {
    // The statement after the CTEs: the first DML or query word at depth 0.
    let depth = 0;
    for (i = 1; i < tokens.length; i++) {
      const t = tokens[i]!;
      if (t.type === "punc" && t.value === "(") depth++;
      else if (t.type === "punc" && t.value === ")") depth--;
      else if (depth === 0 && ["select", "values", "insert", "replace", "update", "delete"].includes(word(t))) break;
    }
  }
  switch (w()) {
    case "select":
    case "values":
    case "with":
      return "select";
    case "insert":
    case "replace":
      return "insert";
    case "update":
      return "update";
    case "delete":
      return "delete";
    case "pragma":
      return "pragma";
    case "drop":
      return "drop";
    case "alter": {
      // ALTER TABLE [schema.]name ADD [COLUMN] def (not ADD CHECK / ADD CONSTRAINT).
      let j = i + 2;
      if (tokens[j + 1]?.type === "punc" && tokens[j + 1]!.value === ".") j += 2;
      if (word(tokens[j + 1]) !== "add") return "alter";
      const next = word(tokens[j + 2]) === "column" ? word(tokens[j + 3]) : word(tokens[j + 2]);
      return next === "check" || next === "constraint" ? "alter" : "alter_add_column";
    }
    case "create": {
      let k = 1;
      if (["temp", "temporary"].includes(w(k))) k++;
      if (w(k) === "unique") k++;
      switch (w(k)) {
        case "table":
          return "create_table";
        case "view":
          return "create_view";
        case "index":
          return "create_index";
        case "trigger":
          return "create_trigger";
        case "virtual":
          return "create_vtab";
      }
      return "other";
    }
  }
  return "other";
};
