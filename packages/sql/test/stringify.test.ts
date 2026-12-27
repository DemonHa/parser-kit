import { stripSpans } from "@parser-kit/core";
import { type Printable, render } from "@parser-kit/core/print";
import { describe, expect, it, vi } from "vitest";
import type { Expr, Stmt } from "../src/postgres/ast";
import { postgres } from "../src/postgres/index";
import { printExpr } from "../src/postgres/print/expr";
import { flat } from "../src/postgres/print/flat";
import { FAMILIES, NotPrintableError, printStatement, stringify } from "../src/postgres/print/index";
import { printFrom } from "../src/postgres/print/query";
import { CORPUS } from "./corpus";
import { collectPrintable, familyGolden, idempotent, parsesBack, printedCoverage } from "./harness/round-trip";
import { LEXER_EDGE_CASES, MULTI_LINE, SUPPLEMENTAL } from "./parity-corpus";
import { PG_BATTERY } from "./pg-coverage";
import { pg } from "./postgres-adapter";
import { DUMP_STATEMENTS as ALL_DUMP_STATEMENTS, FAMILY_CASES } from "./sources";
import { STRINGIFY_OPTIONS, WIDTHS } from "./stringify-options";

// The printer's round-trip harness, over the benchmark corpus, the parity
// lists, the accepted PostgreSQL coverage battery rows, the statements of the
// pg_dump fixtures that parse, and each family's own cases.
//
//   P1  parse(stringify(ast)) is the same tree, at widths ∞, 80, 40 and 1
//       (width 1 breaks every line the layout allows, which is where a break
//       the lexer reads as meaning would show), and with every non-default
//       option;
//   P2  printing is idempotent: stringify(parse(stringify(ast))) is the same text;
//   P3  `stringify.<family>.golden.sql` pins each statement family's width-80
//       output of the corpus, the parity SUPPLEMENTAL list and the family's
//       own cases, so a layout change shows in review (one file per family, so
//       a family's printer moves its own golden, and the query golden only
//       where a query holds one of its statements, as a CTE body);
//   P4  every variant and every field the printed trees hold was read by the
//       printer, so a field it forgets fails here rather than vanishing.
//
// Statements of a kind its family doesn't print yet throw NotPrintableError
// and are skipped; the test checks that every skip is such a kind
// (STRINGIFY_REPORT=1 prints how many of each remain). Each family keeps its
// own cases in `stringify-cases/<family>.ts`. Regenerate the goldens with
// `pnpm test -- -u` only when the change in them is intended.

const PRINTER_CASES = Object.values(FAMILY_CASES).flatMap((family) => family.cases);

// The pg_dump fixtures' statements, split as psql would, that parse alone.
const DUMP_STATEMENTS = ALL_DUMP_STATEMENTS.filter((sql) => {
  try {
    postgres.parse(sql);
    return true;
  } catch {
    return false;
  }
});

// Each source once, though some sit in more than one list.
const SOURCES = [
  ...new Set([
    ...PRINTER_CASES,
    ...CORPUS.map((sample) => sample.sql),
    ...SUPPLEMENTAL,
    ...MULTI_LINE,
    ...LEXER_EDGE_CASES,
    ...PG_BATTERY.filter((row) => row.expect === "both" || row.expect === "sql-lite").map((row) => row.sql),
    ...DUMP_STATEMENTS,
  ]),
];

// Each statement kind's family, and the kinds the families print.
const FAMILY_OF = new Map<string, string>();
const PRINTED_KINDS = new Set<string>();
for (const family of FAMILIES) {
  for (const kind of Object.keys(family.statements)) {
    FAMILY_OF.set(kind, family.name);
    PRINTED_KINDS.add(kind);
  }
  for (const kind of family.pending) FAMILY_OF.set(kind, family.name);
}

// The runners are `harness/round-trip.ts`'s. A data-modifying CTE body that
// isn't printable yet counts under the kind of its statement.
const { printable, skipped } = collectPrintable<Stmt>(pg, SOURCES, (error) =>
  error instanceof NotPrintableError ? error.kind : undefined,
);

describe("stringify round trips", () => {
  it("skips only the kinds a family doesn't print yet", () => {
    const report = [...skipped]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([kind, count]) => `${FAMILY_OF.get(kind)}/${kind}: ${count}`);
    if (process.env.STRINGIFY_REPORT) {
      // eslint-disable-next-line no-console
      console.log(`[stringify] ${printable.length} statements printed; not yet printable:\n  ${report.join("\n  ")}`);
    }
    expect([...skipped.keys()].filter((kind) => PRINTED_KINDS.has(kind) || !FAMILY_OF.has(kind))).toEqual([]);
  });

  for (const o of STRINGIFY_OPTIONS) {
    it(`P1: parses back to the same tree with ${JSON.stringify({ ...o, width: String(o.width) })}`, () => {
      expect(parsesBack(pg, printable, o)).toEqual([]);
    });
  }

  it("P2: printing what it printed gives the same text", () => {
    expect(idempotent(pg, printable, WIDTHS)).toEqual([]);
  });

  // The one-line fast path lays out what the general renderer would.
  it("prints one line at width Infinity exactly as render does", () => {
    const differ = printable.filter(({ stmt }) => {
      const doc = printStatement(stmt);
      return flat(doc) !== render(doc, { width: Number.POSITIVE_INFINITY });
    });
    expect(differ.map(({ source }) => source)).toEqual([]);
  });

  const pinnedSources = new Set([...CORPUS.map((sample) => sample.sql), ...SUPPLEMENTAL, ...PRINTER_CASES]);
  const pinned = printable.filter(({ source }) => pinnedSources.has(source));
  for (const family of FAMILIES) {
    const own = pinned.filter(({ stmt }) => FAMILY_OF.get(stmt.kind) === family.name);
    if (own.length === 0) continue;
    it(`P3: pins the width-80 output of the ${family.name} statements`, async () => {
      await expect(familyGolden(pg, own)).toMatchFileSnapshot(`./stringify.${family.name}.golden.sql`);
    });
  }

  // `fieldCoverage` names a variant by its `kind` alone, so two unions' variants
  // of one name (an expression and a FROM item `subquery`) count as one: a
  // field read on either counts for both. P1's full-tree comparison is what
  // catches a dropped field there.
  it("P4: reads every variant and field of the trees it prints", () => {
    // Every expression, FROM item and printed statement variant is listed, and
    // the nested variants each family's cases file names, so one the corpus
    // never reaches is reported too.
    const kinds = [
      ...Object.keys(printExpr.handlers),
      ...Object.keys(printFrom.handlers),
      ...PRINTED_KINDS,
      ...Object.values(FAMILY_CASES).flatMap((family) => family.kinds),
    ];
    expect(printedCoverage(pg, printable, kinds)).toEqual({ kinds: [], fields: [] });
  });
});

// expr.ts and query.ts import each other; each must load first on its own.
describe("printer modules", () => {
  it("load and print when imported alone", async () => {
    const [stmt] = postgres.parse("WITH a AS (SELECT (SELECT 1) + x FROM t) SELECT * FROM a");
    vi.resetModules();
    const fromQuery = await import("../src/postgres/print/query");
    expect(render(fromQuery.printQuery(stmt as Extract<Stmt, { kind: "select" }>))).toBe(
      "WITH a AS (SELECT (SELECT 1) + x FROM t) SELECT * FROM a",
    );
    vi.resetModules();
    const fromExpr = await import("../src/postgres/print/expr");
    const [select] = postgres.parse("SELECT (SELECT 1) + x") as Extract<Stmt, { kind: "select" }>[];
    expect(render(fromExpr.expr(select!.columns[0]!.expr))).toBe("(SELECT 1) + x");
  });
});

describe("stringify options", () => {
  const two = postgres.parse("select a, b from t where x = 'it''s'; select 1");

  it("prints statements one per line, each ending in a semicolon", () => {
    expect(stringify(two)).toBe("SELECT a, b FROM t WHERE x = 'it''s';\nSELECT 1;");
    expect(stringify(two, { semicolons: "between" })).toBe("SELECT a, b FROM t WHERE x = 'it''s';\nSELECT 1");
    expect(stringify(two, { semicolons: "never" })).toBe("SELECT a, b FROM t WHERE x = 'it''s'\nSELECT 1");
    expect(stringify(two[1]!)).toBe("SELECT 1;");
    expect(stringify(two[1]!, { semicolons: "never" })).toBe("SELECT 1");
  });

  it("prints an expression or a type alone", () => {
    const [stmt] = postgres.parse("SELECT a::varchar(3)[] FROM t WHERE (a + b) * c > 1");
    const select = stmt as Extract<Stmt, { kind: "select" }>;
    expect(stringify(select.where!)).toBe("(a + b) * c > 1");
    const cast = select.columns[0]!.expr as Extract<Expr, { kind: "cast" }>;
    expect(stringify(cast.type)).toBe("varchar(3)[]");
  });

  it("lays out to a width, with the indent given", () => {
    expect(stringify(two[0]!, { width: 20, indent: "\t" })).toBe("SELECT a, b\nFROM t\nWHERE x = 'it''s';");
    expect(stringify(two[0]!, { width: 10 })).toBe("SELECT\n  a,\n  b\nFROM t\nWHERE\n  x =\n    'it''s';");
  });

  it("cases keywords, quotes names and escapes strings as asked", () => {
    const [stmt] = postgres.parse("SELECT a AS b FROM s.t WHERE c = E'x\\ny' AND d IS NOT NULL");
    expect(stringify(stmt!, { keywordCase: "lower" })).toBe(
      "select a as b from s.t where c = 'x\ny' and d is not null;",
    );
    expect(stringify(stmt!, { identifierQuote: "always" })).toBe(
      `SELECT "a" AS "b" FROM "s"."t" WHERE "c" = 'x\ny' AND "d" IS NOT NULL;`,
    );
    expect(stringify(stmt!, { strings: "escape" })).toBe(
      "SELECT a AS b FROM s.t WHERE c = E'x\\ny' AND d IS NOT NULL;",
    );
  });

  it("keeps function and type names minimal under identifierQuote: always", () => {
    const [stmt] = postgres.parse("SELECT count(a)::int, pg_catalog.lower(b) FROM t");
    expect(stringify(stmt!, { identifierQuote: "always" })).toBe(
      `SELECT count("a")::int, pg_catalog.lower("b") FROM "t";`,
    );
  });
});

describe("stringify of ROLLUP, CUBE and GROUPING SETS elements", () => {
  const print = (sql: string) => stringify(postgres.parse(sql)[0]!);
  const roundTrip = (sql: string, printed: string) => {
    expect(print(sql), sql).toBe(printed);
    expect(stripSpans(postgres.parse(printed)[0]!), sql).toEqual(stripSpans(postgres.parse(sql)[0]!));
  };

  it("adds a pair only where the grammar would read the element as a group", () => {
    const q = "SELECT 1 FROM t GROUP BY ";
    roundTrip(`${q}ROLLUP ((a + b) * c)`, `${q}ROLLUP ((a + b) * c);`);
    roundTrip(`${q}CUBE ((a + b)::int)`, `${q}CUBE ((a + b)::int);`);
    roundTrip(`${q}GROUPING SETS ((a + b) * c)`, `${q}GROUPING SETS ((a + b) * c);`);
    roundTrip(`${q}ROLLUP (aaaa + bbbb IS NULL)`, `${q}ROLLUP (aaaa + bbbb IS NULL);`);
    // A group, an implicit row and a subquery keep the parentheses they need.
    roundTrip(`${q}ROLLUP ((a, b))`, `${q}ROLLUP ((a, b));`);
    roundTrip(`${q}ROLLUP (((a, b)))`, `${q}ROLLUP (((a, b)));`);
    roundTrip(`${q}ROLLUP (((SELECT 1)))`, `${q}ROLLUP (((SELECT 1)));`);
    roundTrip(`${q}ROLLUP (ROW(a, b))`, `${q}ROLLUP (ROW(a, b));`);
    // A ) inside a string doesn't close the row's parenthesis.
    roundTrip(`${q}ROLLUP (((')', b)))`, `${q}ROLLUP (((')', b)));`);
  });

  it("falls back to today's rule when the element's text can't be lexed", () => {
    const tree = postgres.parse("SELECT 1 FROM t GROUP BY ROLLUP ((a + 1) * c)")[0] as any;
    const mul = tree.groupBy[0].args[0][0];
    const odd = {
      ...mul,
      left: { ...mul.left, right: { kind: "number", value: 1, raw: "1'", span: mul.left.right.span } },
    };
    const built = { ...tree, groupBy: [{ ...tree.groupBy[0], args: [[odd]] }] };
    expect(stringify(built)).toBe("SELECT 1 FROM t GROUP BY ROLLUP (((a + 1') * c));");
  });
});

describe("stringify on hand-built trees", () => {
  const name = (...parts: string[]): Printable<Expr> => ({ kind: "name", parts });
  const num = (value: number): Printable<Expr> => ({ kind: "number", value });

  it("quotes names from their value, with no spans needed", () => {
    expect(stringify(name("MyCol"))).toBe('"MyCol"');
    expect(stringify(name("select"))).toBe('"select"');
    expect(stringify(name("s", "my table", 'a"b'))).toBe('s."my table"."a""b"');
  });

  it("keeps signs and operators from gluing", () => {
    expect(stringify({ kind: "binary", op: "-", left: name("a"), right: num(-1) })).toBe("a - -1");
    expect(stringify({ kind: "unary", op: "-", operand: num(-1) })).toBe("- -1");
    expect(stringify({ kind: "unary", op: "-", operand: { kind: "unary", op: "-", operand: name("a") } })).toBe("- -a");
    expect(stringify({ kind: "binary", op: "*", left: num(-1), right: name("a") })).toBe("-1 * a");
    expect(stringify({ kind: "binary", op: "^", left: num(-1), right: name("a") })).toBe("-1 ^ a");
    expect(stringify({ kind: "cast", expr: num(-1), type: { name: ["int"], args: [], array: false } })).toBe(
      "(-1)::int",
    );
  });

  it("spells a prefix operator the grammar can't read bare as OPERATOR()", () => {
    expect(stringify({ kind: "unary", op: "!!=", operand: name("a") })).toBe("OPERATOR(!!=) a");
  });

  it("parenthesises what the tree nests, and nothing else", () => {
    const sum: Printable<Expr> = { kind: "binary", op: "+", left: name("a"), right: name("b") };
    expect(stringify({ kind: "binary", op: "*", left: sum, right: sum })).toBe("(a + b) * (a + b)");
    expect(stringify({ kind: "binary", op: "+", left: sum, right: sum })).toBe("a + b + (a + b)");
    expect(
      stringify({
        kind: "binary",
        op: "=",
        left: sum,
        right: { kind: "binary", op: "=", left: num(1), right: num(2) },
      }),
    ).toBe("a + b = (1 = 2)");
  });

  it("quotes a call that would otherwise read as a keyword form", () => {
    expect(stringify({ kind: "call", name: ["xmlelement"], args: [name("a")] })).toBe('"xmlelement"(a)');
    expect(stringify({ kind: "call", name: ["normalize"], args: [name("a"), name("b")] })).toBe('"normalize"(a, b)');
    expect(stringify({ kind: "call", name: ["normalize"], args: [name("a")] })).toBe("normalize(a)");
  });

  it("quotes a function name PostgreSQL can't take bare, unless it is its keyword form", () => {
    // PG's col_name keywords: a round trip can't see these, as this parser takes them bare.
    const [stmt] = postgres.parse(
      'SELECT "numeric"(x), "int"(1), "timestamp"(x), coalesce(a, b), "coalesce"(DISTINCT a), substring(a, 1), f("out" => 1) FROM "int"(1), t TABLESAMPLE "bit" (1);',
    );
    expect(stringify(stmt!)).toBe(
      'SELECT "numeric"(x), "int"(1), "timestamp"(x), coalesce(a, b), "coalesce"(DISTINCT a), substring(a, 1), f("out" => 1) FROM "int"(1), t TABLESAMPLE "bit" (1);',
    );
    expect(stringify({ kind: "call", name: ["pg_catalog", "numeric"], args: [name("x")] })).toBe(
      "pg_catalog.numeric(x)",
    );
  });

  it("writes PostgreSQL's spelling where this grammar is more lenient", () => {
    const print = (sql: string) => stringify(postgres.parse(sql)[0]!);
    // OVERLAPS is an a_expr to PG: parenthesised in b_expr and c_expr positions.
    const overlaps = "SELECT x BETWEEN ((a, b) OVERLAPS (c, d)) AND y, POSITION(((a, b) OVERLAPS (c, d)) IN x);";
    expect(print(overlaps)).toBe(overlaps);
    const xml = "SELECT XMLEXISTS(((a, b) OVERLAPS (c, d)) PASSING x), (a, b) OVERLAPS (c, d) AND e;";
    expect(print(xml)).toBe(xml);
    // POSITION's operands are both b_expr.
    const position = `SELECT POSITION('a' IN (b COLLATE "C")), POSITION('a' IN b || c);`;
    expect(print(position)).toBe(position);
    // A reserved-to-PG or function-only word is quoted as a column or table name.
    const names = 'SELECT "collation" FROM "similar";';
    expect(print(names)).toBe(names);
    // The three PG reads as functions bare are value functions, printed upper
    // case; the tree marks a quoted one, a column, which prints quoted.
    expect(print('SELECT "system_user", current_schema FROM "current_catalog";')).toBe(
      'SELECT "system_user", CURRENT_SCHEMA FROM "current_catalog";',
    );
    // Quoted (marked) before a subscript or field step it prints as the column;
    // bare, PG's function, it is parenthesised, as bare `current_schema[1]` is
    // a syntax error to PG.
    expect(print('SELECT "current_schema"[1], "system_user"[1:2], ("current_catalog").f FROM t;')).toBe(
      'SELECT "current_schema"[1], "system_user"[1:2], ("current_catalog").f FROM t;',
    );
  });

  it("writes a quoted spelling the tree marks as written", () => {
    const print = (sql: string) => stringify(postgres.parse(sql)[0]!);
    expect(print('SELECT "system_user", system_user;')).toBe('SELECT "system_user", SYSTEM_USER;');
    for (const sql of [
      'GRANT SELECT ON TABLE t TO "current_user", CURRENT_USER, PUBLIC;',
      'ALTER TABLE t OWNER TO "session_user";',
      'DROP TYPE "int", int, "varchar";',
      "COMMENT ON TYPE \"int\" IS 'x';",
      'SELECT x::"varchar", x::"json", x::varchar;',
      'SELECT 1 FROM t GROUP BY GROUPING SETS ("rollup"(a), "cube"(b));',
      'RESET "all";',
      'SHOW "time zone";',
    ]) {
      expect(print(sql)).toBe(sql);
    }
    // A special parameter written as a name prints in the generic form, with TO.
    expect(print(`SET "time zone" = 'UTC';`)).toBe(`SET "time zone" TO 'UTC';`);
    expect(print(`SET schema = 'x';`)).toBe(`SET schema TO 'x';`);
    expect(print("SET names TO DEFAULT;")).toBe("SET names TO DEFAULT;");
    expect(print(`ALTER ROLE r SET "time zone" TO 'UTC';`)).toBe(`ALTER ROLE r SET "time zone" TO 'UTC';`);
    expect(print(`ALTER DATABASE d RESET "all";`)).toBe(`ALTER DATABASE d RESET "all";`);
    // The special forms themselves are unchanged.
    expect(print(`SET TIME ZONE 'UTC';`)).toBe(`SET TIME ZONE 'UTC';`);
    expect(print("RESET ALL;")).toBe("RESET ALL;");
    // At the top of GROUP BY a marked call needs no parentheses.
    expect(print('SELECT 1 FROM t GROUP BY "rollup"(a);')).toBe('SELECT 1 FROM t GROUP BY "rollup"(a);');
    // RENAME's role is a plain name either way.
    expect(print('ALTER ROLE "current_user" RENAME TO x;')).toBe('ALTER ROLE "current_user" RENAME TO x;');
  });

  it("prints a SET, SHOW or RESET of a parameter named like an Object.prototype key", () => {
    const print = (sql: string) => stringify(postgres.parse(sql)[0]!);
    for (const sql of ["SET constructor TO 1;", "SHOW constructor;", "RESET constructor;", 'RESET "toString";']) {
      expect(print(sql)).toBe(sql);
    }
  });

  it("keeps a view column's SET STATISTICS -0, as ALTER TABLE does", () => {
    const print = (sql: string) => stringify(postgres.parse(sql)[0]!);
    for (const sql of [
      "ALTER MATERIALIZED VIEW m ALTER COLUMN c SET STATISTICS -0;",
      "ALTER TABLE t ALTER COLUMN c SET STATISTICS -0;",
    ]) {
      expect(print(sql)).toBe(sql);
    }
  });

  it("prints a hand-built ALTER SYSTEM's names as parameters, so they read back", () => {
    const system = (action: Record<string, unknown>) => stringify({ kind: "alterSystem", action } as unknown as Stmt);
    const utc = { kind: "string", value: "UTC" };
    // ALTER SYSTEM has no special forms: a form's name with no `generic` marker
    // still prints as a parameter, which is what it reads back as.
    for (const [action, sql] of [
      [{ kind: "set", name: ["time zone"], values: [utc] }, `ALTER SYSTEM SET "time zone" TO 'UTC';`],
      [{ kind: "set", name: ["schema"], values: [utc] }, "ALTER SYSTEM SET schema TO 'UTC';"],
      [{ kind: "reset", name: ["time zone"] }, 'ALTER SYSTEM RESET "time zone";'],
      [{ kind: "reset", name: ["all"] }, "ALTER SYSTEM RESET ALL;"],
    ] as const) {
      expect(system(action)).toBe(sql);
      expect(stringify(postgres.parse(sql)[0]!)).toBe(sql);
    }
  });

  it("prints SET's forms so they read back, in every SET", () => {
    const print = (sql: string) => stringify(postgres.parse(sql)[0]!);
    // A quoted `"on"` is a name, not ON, which this grammar doesn't take there.
    expect(print('ALTER ROLE r SET SESSION AUTHORIZATION "on";')).toBe('ALTER ROLE r SET SESSION AUTHORIZATION "on";');
    expect(print('ALTER FUNCTION f() SET SESSION AUTHORIZATION "on";')).toBe(
      'ALTER FUNCTION f() SET SESSION AUTHORIZATION "on";',
    );
    // Hand-built: a dotted value keeps every part, and the forms take only what
    // they can read back (PG's zone_value and XML OPTION take one word).
    const set = (name: string, value: unknown) =>
      stringify({ kind: "set", scope: null, name: [name], values: [value] } as unknown as Stmt);
    const dotted = { kind: "name", parts: ["a", "b"] };
    expect(set("x", dotted)).toBe("SET x TO a.b;");
    expect(set("time zone", dotted)).toBe('SET "time zone" TO a.b;');
    expect(set("xml option", { kind: "name", parts: ["document", "x"] })).toBe('SET "xml option" TO document.x;');
    const roleSet = (name: string, value: unknown) =>
      stringify({
        kind: "alterRole",
        user: false,
        name: "r",
        action: { kind: "set", name: [name], values: [value] },
      } as unknown as Stmt);
    expect(roleSet("time zone", dotted)).toBe('ALTER ROLE r SET "time zone" TO a.b;');
    expect(roleSet("xml option", { kind: "name", parts: ["document", "x"] })).toBe(
      'ALTER ROLE r SET "xml option" TO document.x;',
    );
  });

  it("prints a hand-built quoted role, and a marker on a name that needs none, quoted", () => {
    const grant = (grantees: unknown[]) =>
      stringify({
        kind: "grant",
        privileges: [{ name: "select", columns: null }],
        on: { objectType: "table", names: [["t"]], inSchema: null },
        grantees,
        withGrantOption: false,
      } as unknown as Stmt);
    expect(grant([{ name: "current_role", quoted: true }, "current_role"])).toBe(
      'GRANT SELECT ON TABLE t TO "current_role", CURRENT_ROLE;',
    );
    expect(stringify({ kind: "call", name: ["max"], args: [], quoted: true } as unknown as Expr)).toBe('"max"()');
  });

  it("keeps the parentheses that change how PostgreSQL reads a statement", () => {
    const print = (sql: string) => stringify(postgres.parse(sql)[0]!);
    for (const sql of [
      "(WITH a AS (SELECT 1) SELECT 2 ORDER BY 1) UNION SELECT 3;",
      "(WITH a AS (SELECT 1) SELECT 1 INTERSECT SELECT 2) UNION SELECT 3;",
      "SELECT 0 UNION (WITH b AS (SELECT 1) SELECT 1 INTERSECT SELECT 2);",
      'CREATE INDEX i ON t ((c COLLATE "C"), (t.c COLLATE "C") DESC, (f(c) COLLATE "C"), (x) "asc");',
      'CREATE TABLE t (c text, EXCLUDE USING gist ((c COLLATE "C") WITH =));',
      "CREATE STATISTICS ON (a::int), (b) FROM t;",
      "SELECT 1 FROM t GROUP BY GROUPING SETS ((rollup(a)), ROLLUP (b));",
    ]) {
      expect(print(sql)).toBe(sql);
    }
    // Bare, the function, upper case, keeps the parentheses PG needs before a
    // subscript or field step.
    expect(print('SELECT (current_schema)[1], (current_catalog).f, "current_schema"[1];')).toBe(
      'SELECT (CURRENT_SCHEMA)[1], (CURRENT_CATALOG).f, "current_schema"[1];',
    );
  });

  it("prints a hand-built tree's parens markers, and nothing without them", () => {
    const x = { kind: "name", parts: ["x"] };
    const index = (column: Record<string, unknown>) =>
      stringify({
        kind: "createIndex",
        unique: false,
        concurrently: false,
        ifNotExists: false,
        name: "i",
        table: ["t"],
        using: null,
        columns: [column],
        include: null,
        where: null,
      } as unknown as Stmt);
    expect(index({ expr: x, parens: true })).toBe("CREATE INDEX i ON t ((x));");
    expect(index({ expr: x })).toBe("CREATE INDEX i ON t (x);");
    const stats = (parens?: (true | null)[]) =>
      stringify({
        kind: "createStatistics",
        ifNotExists: false,
        on: [x],
        from: [["t"]],
        ...(parens && { parens }),
      } as unknown as Stmt);
    expect(stats([true])).toBe("CREATE STATISTICS ON (x) FROM t;");
    expect(stats()).toBe("CREATE STATISTICS ON x FROM t;");
    const sets = (item: unknown) =>
      stringify({
        ...(postgres.parse("SELECT 1 FROM t GROUP BY GROUPING SETS ((rollup(a)))")[0] as object),
        groupBy: [{ kind: "groupingSets", sets: [item] }],
      } as unknown as Stmt);
    // A lone rollup call is a call: parenthesised, or it would read as the construct.
    expect(sets([{ kind: "call", name: ["rollup"], args: [x] }])).toBe(
      "SELECT 1 FROM t GROUP BY GROUPING SETS ((rollup(x)));",
    );
    expect(sets({ kind: "rollup", args: [[x]] })).toBe("SELECT 1 FROM t GROUP BY GROUPING SETS (ROLLUP (x));");
    const select = (left: Record<string, unknown>) =>
      stringify({
        kind: "setOp",
        op: "union",
        left: { ...(postgres.parse("WITH a AS (SELECT 1) SELECT 2")[0] as object), ...left },
        right: postgres.parse("SELECT 3")[0],
      } as unknown as Stmt);
    expect(select({ parens: true })).toBe("(WITH a AS (SELECT 1) SELECT 2) UNION SELECT 3;");
    expect(select({})).toBe("WITH a AS (SELECT 1) SELECT 2 UNION SELECT 3;");
  });

  it("prints ROLLUP, CUBE and GROUPING SETS nested in GROUPING SETS as written", () => {
    const print = (sql: string) => stringify(postgres.parse(sql)[0]!);
    for (const sql of [
      "SELECT 1 FROM t GROUP BY GROUPING SETS (ROLLUP (a, (b, c)), CUBE (d), GROUPING SETS (e, ()), (rollup(f)));",
      'SELECT 1 FROM t GROUP BY GROUPING SETS (GROUPING SETS (GROUPING SETS (a)), "rollup"(b), (cube(c)));',
    ]) {
      expect(print(sql)).toBe(sql);
    }
  });

  it("parenthesises a GROUPING SETS grouping that opens with a bare rollup( or cube( call", () => {
    const print = (sql: string) => stringify(postgres.parse(sql)[0]!);
    // Bare, `rollup(a) + 1` would open the ROLLUP construct, which PG then rejects.
    for (const sql of [
      "SELECT 1 FROM t GROUP BY GROUPING SETS ((rollup(a) + 1), (cube(b)::int), (rollup(c) OVER ()), ROLLUP (d));",
      // In ROLLUP and CUBE a call is never the construct, so it stays bare.
      "SELECT 1 FROM t GROUP BY ROLLUP (rollup(a) + 1), CUBE (a, cube(b)::int);",
    ]) {
      expect(print(sql)).toBe(sql);
    }
  });

  it("prints names that are Object.prototype keys wherever a user names something", () => {
    // Every printer lookup keyed by a name the user wrote goes through
    // Object.hasOwn, a Set or a switch (`ESCAPES`, keyed by one character of a
    // string, is reached only for control characters); this keeps them that way.
    const templates = [
      "SET % TO 1",
      "SHOW %",
      "RESET %",
      'SET "%" = 1',
      'RESET "%"',
      'SHOW "%"',
      "ALTER ROLE r SET % TO 1",
      "ALTER ROLE r RESET %",
      "ALTER FUNCTION f() SET % = 1",
      "SELECT %(1)",
      "SELECT x::%",
      'SELECT "%"(1)',
      "SELECT EXTRACT(% FROM x)",
      "CREATE TABLE t (c int) WITH (% = 1)",
      "COPY t FROM STDIN (% 1)",
      "EXPLAIN (%) SELECT 1",
      "VACUUM (%) t",
      "CREATE INDEX i ON t USING % (c %)",
      "CREATE DATABASE d % = 1",
      "ALTER DATABASE d % = 1",
      "CREATE AGGREGATE a (int) (sfunc = f, stype = int, % = 1)",
      "CREATE TYPE ty AS (% int)",
      "CREATE TEXT SEARCH DICTIONARY d (template = t, % = 1)",
      "CREATE OPERATOR === (function = f, % = 1)",
      "SELECT * FROM %",
    ];
    for (const word of ["constructor", "toString", "__proto__", "valueOf", "hasOwnProperty"]) {
      for (const template of templates) {
        const ast = postgres.parse(template.replaceAll("%", word));
        expect(stripSpans(postgres.parse(stringify(ast)))).toStrictEqual(stripSpans(ast));
      }
    }
  });

  it("writes a multi-word type name as its words, nchar varying included", () => {
    const type = (name: string, args: number[] = []) => ({ name: [name], args, array: false });
    expect(stringify(type("nchar varying", [3]))).toBe("nchar varying(3)");
    expect(stringify(type("national char varying"))).toBe("national char varying");
    const signature =
      'CREATE FUNCTION f(nchar varying, "nchar" nchar varying(3)) RETURNS int LANGUAGE sql AS $$SELECT 1$$;';
    expect(stringify(postgres.parse(signature)[0]!)).toBe(signature);
  });

  it("quotes a name PostgreSQL would read as its own syntax there", () => {
    const sql = `SELECT "nullif"(1), nullif(1, 2), "operator"(1), EXTRACT('value' FROM a), EXTRACT(year FROM a), 1::"national";`;
    expect(stringify(postgres.parse(sql)[0]!)).toBe(sql);
  });

  it("prints a long left-deep chain without running out of stack", () => {
    const terms = Array.from({ length: 5000 }, (_, i) => `id = ${i}`);
    const [stmt] = postgres.parse(`SELECT 1 FROM t WHERE ${terms.join(" OR ")}`);
    expect(stringify(stmt!)).toBe(`SELECT 1 FROM t WHERE ${terms.join(" OR ")};`);
    expect(stringify(stmt!, { width: 80 }).split("\n").length).toBeGreaterThan(5000);
  });

  it("prints other long chains the parser accepts without running out of stack", () => {
    const n = (count: number, f: (i: number) => string, sep: string) =>
      Array.from({ length: count }, (_, i) => f(i)).join(sep);
    const chains = [
      `SELECT * FROM t0 ${n(4000, (i) => `JOIN t${i + 1} ON true`, " ")}`,
      n(10000, (i) => `SELECT ${i}`, " UNION ALL "),
      `SELECT 1${"::int".repeat(4000)}`,
      `SELECT ${"NOT ".repeat(3000)}true`,
      `SELECT ${"- ".repeat(3000)}1`,
    ];
    // Compared as text (printing what it printed gives it back): a deep
    // comparison of these trees would itself run out of stack.
    for (const sql of chains) {
      const out = stringify(postgres.parse(sql)[0]!);
      expect(stringify(postgres.parse(out)[0]!)).toBe(out);
    }
  });

  it("throws for a number with no text to print", () => {
    expect(() => stringify(num(Number.NaN))).toThrow("A number node holds NaN and no raw text");
    expect(stringify({ kind: "number", value: Number.POSITIVE_INFINITY, raw: "1e400" })).toBe("1e400");
  });

  it("throws NotPrintableError for a statement family not printed yet", () => {
    // Any kind a family doesn't print yet; the handler throws before it reads the node.
    const pending = new Set<string>(FAMILIES.flatMap((family) => [...family.pending]));
    const [kind] = pending;
    if (kind !== undefined) {
      const stmt = { kind } as Stmt;
      expect(() => stringify(stmt)).toThrow(NotPrintableError);
      expect(() => stringify(stmt)).toThrow(`A "${kind}" statement is not yet printable`);
    }
    // Nested in a printable statement (EXPLAIN's body), it throws all the same.
    if (pending.has("createView")) {
      const [explain] = postgres.parse("EXPLAIN CREATE MATERIALIZED VIEW v AS SELECT 1");
      expect(() => stringify(explain!)).toThrow('A "createView" statement is not yet printable');
    }
  });
});
