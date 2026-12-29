// The SQL Server printer through the shared runners (harness/): P1 (parses
// back to the same tree) and P2 (idempotent) at every width under each mode,
// P3 (the width-80 family golden), and P4 (every variant and field read),
// each corpus list through its own root. The parity goldens are
// parity.test.ts's; printing for the other mode is cross-mode.test.ts's.

import { describe, expect, it } from "vitest";
import type { ExprKind } from "../../src/sqlserver/grammar";
import { createSqlserverGrammar } from "../../src/sqlserver/grammar";
import { createSqlserverPrinter } from "../../src/sqlserver/print";
import type { SubqueryExpr } from "../../src/sqlserver/select";
import { type Case, familyGolden, idempotent, parsesBack, printedCoverage, WIDTHS } from "../harness/round-trip";
import {
  MODE_SETS,
  type ModeSetName,
  sqlserverConditions,
  sqlserverExpressions,
  sqlserverStatements,
} from "../sqlserver-adapter";
import { CONDITIONS, ON_ONLY, PRINTER_CASES, SCALARS, STATEMENTS } from "./expression-corpus";

/**
 * Every expression variant but the subquery kinds, which select-print.test.ts
 * pins with the queries they hold; the type checker keeps the list complete.
 */
const KINDS: Record<Exclude<ExprKind, SubqueryExpr["kind"]>, true> = {
  name: true,
  number: true,
  money: true,
  hex: true,
  string: true,
  null: true,
  variable: true,
  globalVariable: true,
  dollar: true,
  partition: true,
  unary: true,
  binary: true,
  atTimeZone: true,
  collate: true,
  between: true,
  in: true,
  like: true,
  isNull: true,
  distinctFrom: true,
  call: true,
  niladic: true,
  case: true,
  iif: true,
  cast: true,
  convert: true,
  parse: true,
  nextValue: true,
  trim: true,
  member: true,
  method: true,
  static: true,
  jsonObject: true,
  jsonArray: true,
  odbcLiteral: true,
  odbcCall: true,
  fulltext: true,
  updated: true,
};
/** The other node kinds the trees hold: data types, select items, statements. */
const OTHER_KINDS = ["dataType", "window", "expr", "star", "select"];

const groupsOf = (set: ModeSetName) => {
  const modes = MODE_SETS[set];
  const on = set === "default";
  const make = <S>(d: { parse(text: string): S[] }, sources: readonly string[]) =>
    sources.flatMap((source) => d.parse(source).map((stmt) => ({ source, stmt })));
  const scalars = sqlserverExpressions(modes);
  const conditions = sqlserverConditions(modes);
  const statements = sqlserverStatements(modes);
  return [
    { d: scalars, cases: make(scalars, [...SCALARS, ...(on ? ON_ONLY.scalars : [])]) },
    { d: conditions, cases: make(conditions, CONDITIONS) },
    { d: statements, cases: make(statements, [...STATEMENTS, ...(on ? ON_ONLY.statements : [])]) },
  ] as const;
};

for (const set of Object.keys(MODE_SETS) as ModeSetName[]) {
  describe(`the SQL Server printer, ${set}`, () => {
    const groups = groupsOf(set);

    it("has cases", () => {
      expect(groups.reduce((n, g) => n + g.cases.length, 0)).toBeGreaterThan(200);
    });

    for (const width of WIDTHS) {
      it(`P1: parses back to the same tree at width ${width}`, () => {
        expect(groups.flatMap(({ d, cases }) => parsesBack(d, cases as Case<never>[], { width }))).toEqual([]);
      });
    }

    it("P2: printing what it printed gives the same text", () => {
      expect(groups.flatMap(({ d, cases }) => idempotent(d, cases as Case<never>[], WIDTHS))).toEqual([]);
    });

    it("P4: reads every variant and field of the trees it prints", () => {
      // A variant or field counts as read when any of the three roots' trees read it.
      const kinds = [...Object.keys(KINDS), ...OTHER_KINDS];
      const reports = groups.map(({ d, cases }) => printedCoverage(d, cases as Case<object>[], kinds));
      const inAll = (pick: (r: (typeof reports)[number]) => readonly unknown[]) =>
        pick(reports[0]!).filter((x) =>
          reports.every((r) => pick(r).some((y) => JSON.stringify(y) === JSON.stringify(x))),
        );
      expect({ kinds: inAll((r) => r.kinds), fields: inAll((r) => r.fields) }).toEqual({ kinds: [], fields: [] });
    });
  });
}

/** The node kinds a tree holds, by walking it. */
const kindsIn = (value: unknown, into = new Set<string>()): Set<string> => {
  if (Array.isArray(value)) for (const v of value) kindsIn(v, into);
  else if (value !== null && typeof value === "object") {
    const kind = (value as { kind?: unknown }).kind;
    if (typeof kind === "string") into.add(kind);
    for (const v of Object.values(value)) kindsIn(v, into);
  }
  return into;
};

describe("the SQL Server printer, default mode", () => {
  const groups = groupsOf("default");
  const pinned = groups.map(({ d, cases }) => ({
    d,
    cases: cases.filter(({ source }) => PRINTER_CASES.includes(source)) as Case<never>[],
  }));

  it("P3: pins the width-80 output of the printer cases", async () => {
    const text = pinned.map(({ d, cases }) => familyGolden(d, cases)).join("\n");
    await expect(text).toMatchFileSnapshot("../stringify.sqlserver.expr.golden.sql");
  });

  it("P3 pins every kind and every select item form", () => {
    const sources = new Set(pinned.flatMap(({ cases }) => cases.map(({ source }) => source)));
    expect(
      PRINTER_CASES.filter((source) => !sources.has(source)),
      "printer cases no root reads",
    ).toEqual([]);
    const seen = kindsIn(pinned.map(({ cases }) => cases.map(({ stmt }) => stmt)));
    expect([...Object.keys(KINDS), ...OTHER_KINDS].filter((kind) => !seen.has(kind))).toEqual([]);
    const forms = new Set(
      pinned[2]!.cases.flatMap(({ stmt }) =>
        (stmt as { items: { kind: string; aliasForm?: string; aliasString?: true }[] }).items.map(
          (item) => `${item.kind}:${item.aliasForm ?? ""}:${item.aliasString ?? ""}`,
        ),
      ),
    );
    for (const form of [
      "expr::",
      "expr:as:",
      "expr:bare:",
      "expr:equals:",
      "expr:equals:true",
      "expr:bare:true",
      "star::",
    ]) {
      expect(forms.has(form), form).toBe(true);
    }
  });

  const parse = (text: string) => createSqlserverGrammar().expression.parse(text);
  const printer = createSqlserverPrinter();
  const print = (text: string) => printer.expr(parse(text));

  it("parenthesises a left operand of `*`, `/` or `%` that ends in a prefix `+` or `-`", () => {
    // oracle: ladder: a prefix minus reads its operand across `*`, inside a right operand too
    expect(print("(8 / -2) * 2")).toBe("(8 / -2) * 2");
    expect(print("8 / -2 * 2")).toBe("8 / -2 * 2");
    expect(print("(a * -b) % c")).toBe("(a * -b) % c");
    // oracle: ladder: `~` over a prefix minus reads across `*`
    expect(print("(~-1) * 2")).toBe("(~-1) * 2");
    expect(print("~ -1 * 2")).toBe("~-1 * 2");
    expect(print("(1 + -2) * 3")).toBe("(1 + -2) * 3");
  });

  it("prints a prefix bare wherever an operand starts, and never `--`", () => {
    expect(print("a * -b")).toBe("a * -b");
    expect(print("- -1")).toBe("- -1");
    expect(print("-(-1)")).toBe("- -1");
    expect(print("-$-5")).toBe("-$-5");
    expect(print("~(-1)")).toBe("~-1");
  });

  it("brackets a name only where the bare spelling would read otherwise", () => {
    expect(print("[abc]")).toBe("abc");
    expect(print("[select]")).toBe("[select]");
    expect(print("[a]]b]")).toBe("[a]]b]");
    expect(print("[1e3]")).toBe("[1e3]");
    expect(print("[@x] + [#t] + [$y]")).toBe("[@x] + #t + [$y]");
    // oracle: names: NEXT VALUE starts the sequence form, so a column named next prints bracketed
    expect(print("next")).toBe("[next]");
    expect(print("a..b")).toBe("a..b");
    expect(print("..a")).toBe("..a");
    // oracle: names: a quoted one-part name is never a call
    expect(print("[dbo].[LEFT]('a', 1)")).toBe("dbo.[LEFT]('a', 1)");
    expect(print("LEFT('a', 1)")).toBe("LEFT('a', 1)");
  });

  it("brackets an xml schema collection named max, which bare is a length", () => {
    // oracle: types: a bracketed max in xml is a schema collection
    expect(print("CAST(a AS xml([max]))")).toBe("CAST(a AS xml([max]))");
    expect(print("CAST(a AS xml(max))")).toBe("CAST(a AS xml(MAX))");
    expect(print("CAST(a AS xml(DOCUMENT [max]))")).toBe("CAST(a AS xml(DOCUMENT max))");
  });

  it("keeps a backslash before a line break with a continuation after it", () => {
    // `'a\` `\`⏎ ⏎`b'` decodes to a, backslash, line break, b.
    // oracle: literals: a backslash before a line break, kept by a continuation
    const tree = parse("'a\\\\\n\nb'");
    expect(tree).toMatchObject({ kind: "string", value: "a\\\nb" });
    expect(printer.expr(tree)).toBe("'a\\\\\n\nb'");
    expect(parse(printer.expr(tree))).toMatchObject({ value: "a\\\nb" });
    const name = parse("[a\\\\\n\nb]");
    expect(name).toMatchObject({ kind: "name", parts: ["a\\\nb"] });
    expect(printer.expr(name)).toBe("[a\\\\\n\nb]");
  });

  it("brackets a TRIM characters name spelled as a side word", () => {
    // oracle: TRIM: BOTH bracketed is a column on both servers
    expect(print("TRIM(BOTH FROM a)")).toBe("TRIM([BOTH] FROM a)");
    // oracle: TRIM: a lone side word is a column (2019), printed bracketed
    expect(print("TRIM(both)")).toBe("TRIM([both])");
    // A column named like a side word, first in TRIM's argument, would read as the side bare.
    expect(print("TRIM(LEADING -1)")).toBe("TRIM([LEADING] - 1)");
    expect(print("TRIM([TRAILING] + 'x' FROM a)")).toBe("TRIM([TRAILING] + 'x' FROM a)");
    expect(print("TRIM(LEADING -1 FROM a)")).toBe("TRIM(LEADING -1 FROM a)");
    // The bracketing belongs to that print alone: the same subtree prints bare elsewhere.
    const trim = parse("TRIM(leading - 1)") as Extract<ReturnType<typeof parse>, { kind: "trim" }>;
    expect(printer.expr(trim.from)).toBe("leading - 1");
    expect(printer.expr(trim)).toBe("TRIM([leading] - 1)");
    expect(printer.expr(trim.from)).toBe("leading - 1");
    // oracle: TRIM: a bracketed side word with a dot is a column on both servers
    expect(print("TRIM([leading].x FROM 'a')")).toBe("TRIM([leading].x FROM 'a')");
    // A one-part call can't be bracketed (a quoted one-part name is never a call): parenthesised.
    expect(print("TRIM((leading(1)) FROM 'a')")).toBe("TRIM((leading(1)) FROM 'a')");
    // oracle: TRIM: a bracketed side word before a $ pseudocolumn is its qualifier on both servers
    expect(print("TRIM([leading].$IDENTITY FROM 'a')")).toBe("TRIM([leading].$IDENTITY FROM 'a')");
    expect(print("TRIM([leading].$IDENTITY + 1 FROM 'a')")).toBe("TRIM([leading].$IDENTITY + 1 FROM 'a')");
    // oracle: TRIM: a side word before $PARTITION is its database
    expect(print("TRIM([both].$PARTITION.pf(1) FROM 'a')")).toBe("TRIM([both].$PARTITION.pf(1) FROM 'a')");
  });

  it('prints `"…"` aliases bracketed, so the text reads the same in both modes', () => {
    const stmts = createSqlserverGrammar().statements.parse('SELECT 1 AS "x", "y" = 2');
    expect(createSqlserverPrinter().statements(stmts)).toBe("SELECT 1 AS x, y = 2;");
  });

  it("ends every statement with `;`, or all but the last", () => {
    const stmts = createSqlserverGrammar().statements.parse("SELECT 1 SELECT 2");
    expect(createSqlserverPrinter().statements(stmts)).toBe("SELECT 1;\nSELECT 2;");
    expect(createSqlserverPrinter().statements(stmts, { semicolons: "between" })).toBe("SELECT 1;\nSELECT 2");
  });
});
