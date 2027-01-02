// Spans as source slices: `source.slice(span)` must be a node's own text, whole
// tokens only, in every dialect. A reader that slices each expression's text by
// its span (rather than printing it) gets `a'::text` for `'a'::text` otherwise.
// The PostgreSQL lexer's quoted tokens once spanned their body alone, without
// prefix or quotes, and every CREATE but the replaceable ones spanned from the
// word after CREATE; both are pinned here, at the lexer, through the battery,
// and as a property over every corpus (spanBoundaryFailures, harness/spans.ts).

import { createInputStream, type Span, stripSpans, type Token } from "@parser-kit/core";
import { describe, expect, it } from "vitest";
import { mysql } from "../src/mysql/index";
import type { Expr } from "../src/postgres/grammar";
import { postgres } from "../src/postgres/index";
import { sqlite } from "../src/sqlite/index";
import { sqlserver } from "../src/sqlserver/index";
import { CORPUS } from "./corpus";
import { sliceSpan, spanBoundaryFailures, spannedNodes } from "./harness/spans";
import { ACCOUNTS } from "./mysql/accounts-corpus";
import { DDL } from "./mysql/ddl-corpus";
import { DML } from "./mysql/dml-corpus";
import { EXPRESSIONS as MYSQL_EXPRESSIONS } from "./mysql/expression-corpus";
import { QUERIES } from "./mysql/select-corpus";
import { SESSION } from "./mysql/session-corpus";
import { STATEMENTS as MYSQL_STATEMENTS } from "./mysql/tables-corpus";
import { mysqlExpressions, mysqlStatements } from "./mysql-adapter";
import { LEXER_EDGE_CASES, MULTI_LINE, SUPPLEMENTAL } from "./parity-corpus";
import { PG_BATTERY } from "./pg-coverage";
import { pg } from "./postgres-adapter";
import { DUMP_STATEMENTS, FAMILY_CASES } from "./sources";
import { DML_STATEMENTS as SQLITE_DML } from "./sqlite/dml-corpus";
import { EXPRESSIONS as SQLITE_EXPRESSIONS } from "./sqlite/expression-corpus";
import { QUERY_STATEMENTS as SQLITE_QUERIES } from "./sqlite/query-corpus";
import { SCRIPTS as SQLITE_SCRIPTS } from "./sqlite/script-corpus";
import { STATEMENTS as SQLITE_SESSION } from "./sqlite/session-corpus";
import { STATEMENTS as SQLITE_TABLES } from "./sqlite/tables-corpus";
import { sqliteExpressions, sqliteScripts, sqliteStatements } from "./sqlite-adapter";
import { PARITY as SQLSERVER_PARITY } from "./sqlserver/parity-corpus";
import { sqlserverConditions, sqlserverExpressions, sqlserverScripts, sqlserverStatements } from "./sqlserver-adapter";

const parses = (parse: (source: string) => unknown) => (source: string) => {
  try {
    parse(source);
    return true;
  } catch {
    return false;
  }
};

/** Each token of `source`, as the public tool lexer reads it, with its sliced text. */
const tokenTexts = (source: string) => {
  const stream = postgres.lexer.tokenize(createInputStream(source));
  const texts: [string, string][] = [];
  for (let token = stream.next(); token !== null; token = stream.next()) {
    texts.push([token.type, sliceSpan(source, token.position)]);
  }
  return texts;
};

describe("the PostgreSQL lexer's quoted tokens", () => {
  it.each([
    ["'a'", "string"],
    ["'it''s'", "string"],
    ["''", "string"],
    ["E'a\\nb'", "string"],
    ["e'\\''", "string"],
    ["B'0101'", "bitstring"],
    ["X'0F'", "hexstring"],
    ["N'x'", "nstring"],
    ["U&'\\0041'", "string"],
    ["U&'!0041' UESCAPE '!'", "string"],
    ['U&"d\\0061t"', "qident"],
    ["U&\"d!0061t\" UESCAPE '!'", "qident"],
    ['"Ab"', "qident"],
    ['"a""b"', "qident"],
    ["$$x$$", "string"],
    ["$tag$a $$ b$tag$", "string"],
    ["'a'\n'b'", "string"],
    ["'a' -- c\n'b'", "string"],
    ["E'a'\n'b'", "string"],
    ["N'a'\n'b'", "nstring"],
    ["B'1'\n'0'", "bitstring"],
  ])("%j spans its whole text", (source, type) => {
    expect(tokenTexts(source)).toEqual([[type, source]]);
  });

  it.each([
    ["SELECT 'abc", 7],
    ["SELECT E'abc", 7],
    ["SELECT N'abc", 7],
    ['SELECT "abc', 7],
    ["SELECT $$abc", 7],
    ["SELECT $t$abc", 7],
  ])("reports %j as unterminated from its opening", (source, col) => {
    const { errors } = postgres.diagnose(source);
    expect(errors.map((error) => error.start)).toEqual([{ row: 1, col }]);
  });

  it("keeps each piece's span its own when pieces don't continue", () => {
    expect(tokenTexts("'a' 'b'")).toEqual([
      ["string", "'a'"],
      ["string", "'b'"],
    ]);
  });
});

// Expressions that start or end with a quoted token, whose spans once left the
// quotes or prefix out, with the kind each parses to.
const BATTERY: [expression: string, kind: string][] = [
  ["interval '1 day'", "interval"],
  ["'a'::text", "cast"],
  ["x'0F'", "bitString"],
  ["E'a\\nb'", "string"],
  ["$$x$$", "string"],
  ["'x' || 'y'", "binary"],
  ["'a' collate \"C\"", "collate"],
  ["N'x'", "typedLiteral"],
  ["date '2020-01-01'", "typedLiteral"],
  ["U&'\\0041' UESCAPE '\\'", "string"],
  ["'a'\n'b'", "string"],
  ['"Col"', "name"],
  ['U&"C\\006fl"', "name"],
  ["B'01' || X'0F'", "binary"],
];

describe("PostgreSQL expression spans", () => {
  it.each(BATTERY)("%j spans its own text", (expression, kind) => {
    const source = `SELECT ${expression}`;
    const [select] = postgres.parse(source);
    if (select?.kind !== "select") throw new Error("expected a select");
    const node = select.columns[0]!.expr;
    expect(node.kind).toBe(kind);
    expect(sliceSpan(source, node.span)).toBe(expression);
  });

  // A column's DEFAULT reads a COLLATE after it as the column's own clause.
  it.each(BATTERY.filter(([, kind]) => kind !== "collate"))(
    "%j as a DEFAULT spans its own text",
    (expression, kind) => {
      const source = `CREATE TABLE t (a text DEFAULT ${expression})`;
      const [table] = postgres.parse(source);
      const node = spannedNodes(table).find((found) => found.kind === "default")!.node.expr as Expr;
      expect(node.kind).toBe(kind);
      expect(sliceSpan(source, node.span)).toBe(expression);
    },
  );
});

describe("PostgreSQL statement spans", () => {
  it.each([
    "CREATE TABLE t (a int)",
    "CREATE TEMP TABLE t (a int)",
    "CREATE UNLOGGED TABLE t (a int)",
    "CREATE TABLE t AS SELECT 1",
    "CREATE UNIQUE INDEX i ON t (a)",
    "CREATE INDEX i ON t (a)",
    "CREATE SEQUENCE s",
    "CREATE SCHEMA s CREATE TABLE t (a int) CREATE TEMP VIEW v AS SELECT 1",
    "CREATE OR REPLACE VIEW v AS SELECT 1",
    "CREATE CONSTRAINT TRIGGER tr AFTER INSERT ON t FOR EACH ROW EXECUTE FUNCTION f()",
    "CREATE EXTENSION e",
    "CREATE ROLE r",
    "CREATE TYPE ty AS (a int)",
    "CREATE DOMAIN d AS int",
  ])("%j spans from its CREATE", (source) => {
    const [stmt] = postgres.parse(source);
    expect(sliceSpan(source, stmt!.span)).toBe(source);
  });

  it("spans each schema element from its own CREATE", () => {
    const source = "CREATE SCHEMA s CREATE TABLE t (a int) CREATE TEMP VIEW v AS SELECT 1";
    const [schema] = postgres.parse(source);
    if (schema?.kind !== "createSchema") throw new Error("expected a createSchema");
    expect(schema.elements.map((element) => sliceSpan(source, element.span))).toEqual([
      "CREATE TABLE t (a int)",
      "CREATE TEMP VIEW v AS SELECT 1",
    ]);
  });

  it("points EXPLAIN's CREATE error at the whole CREATE", () => {
    const { errors } = postgres.diagnose("EXPLAIN CREATE TABLE t (a int)");
    expect(errors.map((error) => [error.start, error.end])).toEqual([
      [
        { row: 1, col: 8 },
        { row: 1, col: 30 },
      ],
    ]);
  });
});

// A statement that starts with WITH or `(` spans from that token, in every
// dialect (PostgreSQL's used to start at the body). Bounds only: a DML
// statement's span also carries sub-spans (reference-spans.test.ts).
const LEADING_SOURCES = [
  "WITH c AS (SELECT 1) SELECT 1",
  "(SELECT 1) UNION (SELECT 2)",
  "(SELECT 1)",
  "((SELECT 1)) ORDER BY 1",
  "WITH c AS (SELECT 1) UPDATE t SET a = 1",
  "WITH c AS (SELECT 1) DELETE FROM t",
  "WITH c AS (SELECT 1) INSERT INTO t SELECT 1",
];
const bounds = (span: Span) => ({ start: span.start, end: span.end });
const whole = (source: string): Span => {
  const rows = source.split("\n");
  return { start: { row: 1, col: 0 }, end: { row: rows.length, col: rows.at(-1)!.length } };
};

describe("statements that start with WITH or a parenthesis", () => {
  const dialects = [
    ["PostgreSQL", postgres.parse],
    ["MySQL", mysql.parse],
    ["SQLite", sqlite.parse],
    ["SQL Server", sqlserver.parse],
  ] as const;
  for (const [name, parse] of dialects) {
    // A dialect that refuses a form (SQLite a leading `(`, MySQL a WITH before INSERT) has nothing to span.
    const sources = LEADING_SOURCES.filter(parses(parse));
    it.each(sources)(`${name}: %j spans the whole statement`, (source) => {
      const [stmt] = parse(source) as { span: Span }[];
      expect(bounds(stmt!.span)).toEqual(whole(source));
    });
  }

  it("PostgreSQL: a WITH-led MERGE spans from its WITH", () => {
    const source = "WITH c AS (SELECT 1) MERGE INTO t USING s ON t.id = s.id WHEN MATCHED THEN DELETE";
    const [stmt] = postgres.parse(source);
    expect(bounds(stmt!.span)).toEqual(whole(source));
  });

  const pgQueries = (source: string) =>
    spannedNodes(postgres.parse(source))
      .filter(({ kind }) => ["select", "setOp", "values", "tableCmd"].includes(kind))
      .map(({ kind, span }) => `${kind} ${sliceSpan(source, span)}`);

  it.each([
    [
      "SELECT * FROM (WITH c AS (SELECT 1) SELECT * FROM c) s",
      [
        "select SELECT * FROM (WITH c AS (SELECT 1) SELECT * FROM c) s",
        "select WITH c AS (SELECT 1) SELECT * FROM c",
        "select SELECT 1",
      ],
    ],
    [
      "WITH c AS (SELECT 1) SELECT 1 UNION SELECT 2",
      [
        "setOp WITH c AS (SELECT 1) SELECT 1 UNION SELECT 2",
        "select WITH c AS (SELECT 1) SELECT 1",
        "select SELECT 1",
        "select SELECT 2",
      ],
    ],
    [
      "WITH c AS (SELECT 1) (SELECT 1) UNION SELECT 2",
      ["setOp WITH c AS (SELECT 1) (SELECT 1) UNION SELECT 2", "select SELECT 1", "select SELECT 1", "select SELECT 2"],
    ],
    [
      "WITH c AS (SELECT 1) (SELECT 1 UNION SELECT 2) UNION SELECT 3",
      [
        "setOp WITH c AS (SELECT 1) (SELECT 1 UNION SELECT 2) UNION SELECT 3",
        "setOp SELECT 1 UNION SELECT 2",
        "select SELECT 1",
        "select SELECT 1",
        "select SELECT 2",
        "select SELECT 3",
      ],
    ],
    ["SELECT * FROM ((SELECT 1)) s", ["select SELECT * FROM ((SELECT 1)) s", "select (SELECT 1)"]],
    ["INSERT INTO t (SELECT 1)", ["select (SELECT 1)"]],
    ["CREATE VIEW v AS (SELECT 1)", ["select (SELECT 1)"]],
    [
      "CREATE RULE r AS ON INSERT TO t DO (SELECT 1) UNION SELECT 2",
      ["setOp (SELECT 1) UNION SELECT 2", "select SELECT 1", "select SELECT 2"],
    ],
    ["CREATE RULE r AS ON INSERT TO t DO (SELECT 1) ORDER BY 1", ["select (SELECT 1) ORDER BY 1"]],
  ])("PostgreSQL: %j spans each query over what its rule read", (source, expected) => {
    expect(pgQueries(source)).toEqual(expected);
  });
});

// --- the property, over every corpus ---

const PG_SOURCES = [
  ...new Set([
    ...CORPUS.map((sample) => sample.sql),
    ...SUPPLEMENTAL,
    ...MULTI_LINE,
    ...LEXER_EDGE_CASES,
    ...Object.values(FAMILY_CASES).flatMap((family) => family.cases),
    ...PG_BATTERY.map((row) => row.sql),
    ...DUMP_STATEMENTS,
    ...BATTERY.map(([expression]) => `SELECT ${expression}`),
    // A FROM subquery (unaliased, too) is no expression, though its kind is one's.
    "SELECT * FROM (SELECT 1)",
    "SELECT * FROM (SELECT 1) AS s",
  ]),
].filter(parses(postgres.parse));

/** Every expression variant, so the re-parse check below knows which nodes are expressions. */
const EXPR_KINDS: Record<Expr["kind"], true> = {
  aggFilter: true,
  anyAll: true,
  array: true,
  arraySubquery: true,
  atLocal: true,
  atTimeZone: true,
  between: true,
  binary: true,
  bitString: true,
  bool: true,
  call: true,
  case: true,
  cast: true,
  collate: true,
  collationFor: true,
  exists: true,
  extract: true,
  fieldSelect: true,
  in: true,
  inSubquery: true,
  interval: true,
  is: true,
  isDistinct: true,
  isDocument: true,
  isJson: true,
  isNormalized: true,
  isTest: true,
  jsonArray: true,
  jsonArrayAgg: true,
  jsonArrayQuery: true,
  jsonExists: true,
  jsonObject: true,
  jsonObjectAgg: true,
  jsonParse: true,
  jsonQuery: true,
  jsonScalar: true,
  jsonSerialize: true,
  jsonValue: true,
  like: true,
  name: true,
  namedArg: true,
  normalize: true,
  null: true,
  nullTreatment: true,
  number: true,
  overlaps: true,
  overlay: true,
  param: true,
  position: true,
  row: true,
  similarTo: true,
  sqlValueFunction: true,
  star: true,
  string: true,
  subquery: true,
  subscript: true,
  substring: true,
  substringSimilar: true,
  trim: true,
  typedLiteral: true,
  unary: true,
  window: true,
  withinGroup: true,
  xmlElement: true,
  xmlExists: true,
  xmlForest: true,
  xmlParse: true,
  xmlPi: true,
  xmlRoot: true,
  xmlSerialize: true,
};

// A quoted spelling that an expression reads as a column marked `quoted`, and an
// option's value as a plain word.
const OPTION_WORDS = new Set(['"system_user"', '"current_catalog"', '"current_schema"']);

// Nodes of an expression's kind that stand where no expression does, so their
// text reads otherwise in a select list: a FROM subquery, a count FETCH leaves out (its span is
// the ROW word), and an option's value (a reloption, a CONNECTION LIMIT, a
// VACUUM option), whose sign the grammar folds into the number and whose name
// is a word, not a column.
const notAnExpression = (node: Record<string, unknown>, text: string): boolean =>
  // A FROM subquery (it owns an alias, spanned or not), whose kind is an expression's too.
  ("alias" in node && "query" in node) ||
  (node.kind === "number" && node.implicit === true) ||
  (node.kind === "number" && /^[-+]/.test(text)) ||
  (node.kind === "name" && node.quoted === undefined && OPTION_WORDS.has(text));

// The one target `SELECT <text>` gives, or null when the text isn't one
// expression on its own there (a named argument, a `*`, an implicit row, a
// statement-specific form such as a window's frame).
const selectTarget = (text: string): unknown => {
  try {
    const [stmt] = postgres.parse(`SELECT ${text}`);
    if (stmt?.kind !== "select" || stmt.columns.length !== 1 || stmt.from !== null) return null;
    const [column] = stmt.columns;
    return column!.alias === null ? stripSpans(column!.expr) : null;
  } catch {
    return null;
  }
};

const MYSQL_SOURCES = [
  ...MYSQL_STATEMENTS.default,
  ...QUERIES.default,
  ...DML.default,
  ...SESSION.default,
  ...DDL.default,
  ...ACCOUNTS.default,
  "SELECT 'a', x'0F', b'01', N'x', _utf8mb4'x', 'x' 'y', \"q\", `a`, 'a' COLLATE utf8mb4_bin, DATE '2020-01-01'",
  "CREATE TABLE t (a varchar(3) DEFAULT 'a', b blob DEFAULT (x'0F'))",
];

const SQLITE_SOURCES = [
  ...SQLITE_TABLES,
  ...SQLITE_SESSION,
  ...SQLITE_QUERIES,
  ...SQLITE_DML,
  "SELECT 'a', x'0F', \"a\", [a], `a`, 'a' COLLATE nocase, 'x' || 'y'",
  "CREATE TABLE t (a text DEFAULT 'a', b blob DEFAULT x'0F')",
];

const SQLSERVER_SOURCES = [
  ...SQLSERVER_PARITY.statements,
  "SELECT 'a', N'x', 0x0F, [a], \"a\", 'a' COLLATE Latin1_General_CI_AS, 'x' + 'y'",
  "CREATE TABLE t (a varchar(3) DEFAULT 'a', b varbinary(2) DEFAULT 0x0F)",
];

// The tool lexer reads `a:` as one label token; JSON_OBJECT's key is the
// name before its `:`.
const label = (token: Token<string>) => (token.type === "label" ? [token.value.length - 1] : []);

describe("the span property", () => {
  it("holds a corpus of every dialect's sources", () => {
    // Floors, so that a corpus that stops loading can't pass by being empty.
    const sizes = {
      postgres: PG_SOURCES.length > 2000,
      mysqlExpressions: MYSQL_EXPRESSIONS.default.length > 200,
      mysql: MYSQL_SOURCES.length > 2000,
      sqliteExpressions: SQLITE_EXPRESSIONS.length > 300,
      sqlite: SQLITE_SOURCES.length > 2000,
      sqliteScripts: SQLITE_SCRIPTS.length > 10,
      sqlserverScalars: SQLSERVER_PARITY.scalars.length > 200,
      sqlserverConditions: SQLSERVER_PARITY.conditions.length > 50,
      sqlserver: SQLSERVER_SOURCES.length > 2000,
      sqlserverScripts: SQLSERVER_PARITY.scripts.length > 10,
    };
    expect(Object.entries(sizes).filter(([, enough]) => !enough)).toEqual([]);
  });

  // PG's scanner reads `N'…'` as an NCHAR keyword, then the string, and the
  // typed literal's type spans that `N`: one token here, two to PG.
  const nchar = (token: Token<string>) => (token.type === "nstring" ? [1] : []);

  it("PostgreSQL: every node spans whole tokens", () => {
    expect(spanBoundaryFailures(pg, PG_SOURCES, nchar)).toEqual([]);
  });

  it("PostgreSQL: every expression's text re-parses to the same expression, wherever it stands alone", () => {
    const failures: string[] = [];
    let checked = 0;
    for (const source of PG_SOURCES) {
      for (const { kind, span, node } of spannedNodes(postgres.parse(source))) {
        if (!(kind in EXPR_KINDS) || notAnExpression(node, sliceSpan(source, span))) continue;
        const text = sliceSpan(source, span);
        const target = selectTarget(text);
        if (target === null) continue;
        checked++;
        if (JSON.stringify(target) !== JSON.stringify(stripSpans(node))) {
          failures.push(`${JSON.stringify(source)}: ${kind} ${JSON.stringify(text)}`);
        }
      }
    }
    expect(failures).toEqual([]);
    expect(checked).toBeGreaterThan(4000);
  });

  it("MySQL: every node spans whole tokens", () => {
    expect(spanBoundaryFailures(mysqlExpressions([]), MYSQL_EXPRESSIONS.default)).toEqual([]);
    // The tool lexer, which reads a versioned comment's content as SQL, as the
    // parse lexer does; the script lexer stops at an unterminated one.
    expect(spanBoundaryFailures({ ...mysqlStatements([]), lexer: mysqlExpressions([]).lexer }, MYSQL_SOURCES)).toEqual(
      [],
    );
  });

  it("SQLite: every node spans whole tokens", () => {
    expect(spanBoundaryFailures(sqliteExpressions(), SQLITE_EXPRESSIONS)).toEqual([]);
    expect(spanBoundaryFailures(sqliteStatements(), SQLITE_SOURCES)).toEqual([]);
    expect(spanBoundaryFailures(sqliteScripts(), SQLITE_SCRIPTS)).toEqual([]);
  });

  it("SQL Server: every node spans whole tokens", () => {
    expect(spanBoundaryFailures(sqlserverExpressions(), SQLSERVER_PARITY.scalars, label)).toEqual([]);
    expect(spanBoundaryFailures(sqlserverConditions(), SQLSERVER_PARITY.conditions, label)).toEqual([]);
    expect(spanBoundaryFailures(sqlserverStatements(), SQLSERVER_SOURCES)).toEqual([]);
    expect(spanBoundaryFailures(sqlserverScripts(), SQLSERVER_PARITY.scripts)).toEqual([]);
  });
});
