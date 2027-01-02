// The test runners in `harness/` hold every dialect's tests to account, so
// they are tested too: each runs against the PostgreSQL adapter with one
// behaviour broken on purpose, over literal SQL written here, and must report
// the breakage. (The PostgreSQL suites check that they pass on a sound
// dialect.)

import { describe, expect, it } from "vitest";
import type { Stmt } from "../src/postgres/ast";
import { NotPrintableError, type StringifyOptions } from "../src/postgres/index";
import { measure } from "./harness/coverage";
import { commentedPairs, formatInvariants, problem, sameTrees } from "./harness/format";
import { parityAst, parityDiagnostics } from "./harness/parity";
import { roundTrips } from "./harness/property";
import {
  type Case,
  collectPrintable,
  familyGolden,
  idempotent,
  parsesBack,
  printedCoverage,
} from "./harness/round-trip";
import { treeSpanFailures } from "./harness/spans";
import { pg } from "./postgres-adapter";

const boom = (): never => {
  throw new TypeError("boom");
};
const SQL = ["select a from t where b = 1", "select 2", "insert into t values (1)"];
const cases = (sources: string[]): Case<Stmt>[] =>
  sources.flatMap((source) => pg.parse(source).map((stmt) => ({ source, stmt })));
/** `stmt` with any WHERE clause dropped. */
const noWhere = (stmt: Stmt): Stmt => (stmt.kind === "select" ? { ...stmt, where: null } : stmt);
const dropWhere = (stmts: Stmt | readonly Stmt[]) =>
  Array.isArray(stmts) ? stmts.map(noWhere) : noWhere(stmts as Stmt);

describe("the parity runners", () => {
  it("pass a sound dialect, and serialise every entry", () => {
    const { failures, text } = parityAst(pg, SQL);
    expect(failures).toEqual([]);
    expect(JSON.parse(text)).toHaveLength(3);
  });

  it("name the valid source that threw, while still serialising it", () => {
    const broken = { ...pg, parse: (sql: string) => (sql === "select 2" ? boom() : pg.parse(sql)) };
    const { failures, text } = parityAst(broken, SQL);
    expect(failures).toEqual(["select 2"]);
    expect(text).toContain('"thrown"');
  });

  it("name the malformed source `diagnose` threw on instead of collecting", () => {
    const broken = {
      ...pg,
      diagnose: (sql: string) => {
        if (sql === "select (") throw new Error("boom");
        return pg.diagnose(sql);
      },
    };
    expect(parityDiagnostics(broken, ["select (", "select from"]).failures).toEqual(["select ("]);
    expect(parityDiagnostics(pg, ["select (", "select from"]).failures).toEqual([]);
  });
});

describe("the round-trip runners", () => {
  it("collect the printable statements, counting the not-yet-printable ones by kind", () => {
    const broken = {
      ...pg,
      stringify: (stmts: Stmt | readonly Stmt[], options?: object) => {
        if (!Array.isArray(stmts) && (stmts as Stmt).kind === "insert") throw new NotPrintableError("insert");
        return pg.stringify(stmts, options);
      },
    };
    const notPrintable = (error: unknown) => (error instanceof NotPrintableError ? error.kind : undefined);
    const { printable, skipped } = collectPrintable<Stmt>(broken, SQL, notPrintable);
    expect(printable.map(({ source }) => source)).toEqual(["select a from t where b = 1", "select 2"]);
    expect([...skipped]).toEqual([["insert", 1]]);
    const failing = { ...pg, stringify: () => boom() };
    expect(() => collectPrintable<Stmt>(failing, SQL, notPrintable)).toThrow(TypeError);
  });

  it("P1 reports a statement that doesn't parse back to the same tree", () => {
    expect(parsesBack(pg, cases(SQL), { width: 80 })).toEqual([]);
    const broken = {
      ...pg,
      stringify: (stmts: Stmt | readonly Stmt[], o?: object) => pg.stringify(dropWhere(stmts), o),
    };
    const failures = parsesBack(broken, cases(SQL), { width: 80 });
    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain("select a from t where b = 1");
  });

  it("P2 reports a printer whose second printing differs from its first", () => {
    expect(idempotent(pg, cases(SQL))).toEqual([]);
    let calls = 0;
    const broken = {
      ...pg,
      stringify: (stmts: Stmt | readonly Stmt[], o?: object) =>
        `${pg.stringify(stmts, o)}${calls++ % 2 === 1 ? " " : ""}`,
    };
    expect(idempotent(broken, cases(["select 2"]), [80])).toHaveLength(1);
  });

  it("P3 writes each source as a comment, then its width-80 output", () => {
    expect(familyGolden(pg, cases(["select 2", "select a\nfrom t"]))).toBe(
      "-- select 2\nSELECT 2;\n\n-- select a\n-- from t\nSELECT a FROM t;\n",
    );
  });

  it("P4 reports the fields the printer never read, and the kinds no tree reached", () => {
    const sound = printedCoverage(pg, cases(["select 2"]), ["select"]);
    expect(sound.kinds).toEqual([]);
    const blind = { ...pg, stringify: () => "SELECT 2;" };
    expect(printedCoverage(blind, cases(["select 2"]), ["select"]).fields).not.toEqual([]);
    expect(printedCoverage(pg, cases(["select 2"]), ["select", "insert"]).kinds).toEqual(["insert"]);
  });
});

describe("the format runners", () => {
  const SCRIPT = "-- lead\nselect 1; /* trail */\nselect 2;";

  it("pass a sound dialect", () => {
    expect(formatInvariants(pg, [SCRIPT], { width: 80 })).toEqual([]);
  });

  it("report a format that drops comments", () => {
    const broken = {
      ...pg,
      format: (text: string, o?: object) => pg.format(text.replace(/--[^\n]*|\/\*.*?\*\//g, ""), o),
    };
    expect(problem(broken, SCRIPT, {})).toMatch(/comments \[.*\] became \[\]/);
  });

  it("report a format that changes the script", () => {
    const broken = { ...pg, format: (text: string, o?: object) => pg.format(`${text}\nselect 3;`, o) };
    expect(problem(broken, SCRIPT, {})).toMatch(/parses to a different script/);
  });

  it("report each text a broken format fails on, through the runner the suites use", () => {
    const broken = {
      ...pg,
      format: (text: string, o?: object) => pg.format(text.replace(/--[^\n]*|\/\*.*?\*\//g, ""), o),
    };
    expect(formatInvariants(broken, [SCRIPT, "select 1;"], {})).toHaveLength(1);
  });

  it("report a format whose output formats differently again", () => {
    let calls = 0;
    const broken = { ...pg, format: (text: string, o?: object) => `${pg.format(text, o)}${" ".repeat(calls++)}` };
    expect(problem(broken, "select 1;", {})).toMatch(/is not idempotent/);
  });

  it("pair each source with a comment before every token, and report a pair whose trees differ", () => {
    const pairs = commentedPairs(pg, ["select a from t"]);
    expect(pairs).toEqual([{ source: "select a from t", text: expect.stringContaining("/* c") }]);
    expect(sameTrees(pg, pairs)).toEqual([]);
    const broken = { ...pg, parseScript: (text: string) => pg.parseScript(text.includes("/*") ? "select 2" : text) };
    expect(sameTrees(broken, pairs)).toHaveLength(1);
  });
});

describe("the property runner", () => {
  it("reports only the option sets a printer gets wrong", () => {
    const options: StringifyOptions[] = [{}, { width: 40 }, { strings: "escape" }];
    expect(roundTrips(pg, "select a from t where b = 'x'", options)).toEqual([]);
    const broken = {
      ...pg,
      stringify: (stmts: Stmt | readonly Stmt[], o?: StringifyOptions) =>
        pg.stringify(o?.strings === "escape" ? dropWhere(stmts) : stmts, o),
    };
    const failures = roundTrips(broken, "select a from t where b = 'x'", options);
    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain('"strings":"escape"');
  });

  it("reports a printer whose second printing differs from its first", () => {
    let calls = 0;
    const unstable = {
      ...pg,
      stringify: (stmts: Stmt | readonly Stmt[], o?: StringifyOptions) =>
        `${pg.stringify(stmts, o)}${calls++ % 2 === 1 ? " " : ""}`,
    };
    const failures = roundTrips(unstable, "select 2", [{}]);
    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain("printed again");
  });
});

describe("the coverage runner", () => {
  const accepting = { astify: () => ({}) };
  const rejecting = {
    astify: () => {
      throw new Error("no");
    },
  };

  it("buckets a statement by which parsers accept it", () => {
    expect(measure(pg, accepting, "PostgreSQL", "select 1")).toBe("both");
    expect(measure(pg, rejecting, "PostgreSQL", "select 1")).toBe("sql-lite");
    const refusing = { ...pg, parse: () => boom() };
    expect(measure(refusing, accepting, "PostgreSQL", "select 1")).toBe("node");
    expect(measure(refusing, rejecting, "PostgreSQL", "select 1")).toBe("neither");
  });

  it("asks node-sql-parser in the dialect's mode", () => {
    const seen: string[] = [];
    measure(pg, { astify: (_sql, { database }) => seen.push(database) }, "MySQL", "select 1");
    expect(seen).toEqual(["MySQL"]);
  });
});

describe("the runners' option types", () => {
  it("check the options against the adapter's own", () => {
    // Type-level only: `tsc` checks these; the calls never run.
    const never = (): void => {
      // @ts-expect-error: no such stringify option.
      parsesBack(pg, [], { widht: 80 });
      // @ts-expect-error: no such stringify option.
      roundTrips(pg, "select 1", [{ widht: 80 }]);
      // @ts-expect-error: no such format option.
      formatInvariants(pg, [], { widht: 80 });
      // @ts-expect-error: no such format option.
      problem(pg, "", { widht: 80 });
    };
    expect(never).toBeTypeOf("function");
  });
});

describe("the span runner's sub-span check", () => {
  // `t AS a`: tokens at 0-1, 2-4 and 5-6.
  const source = "t AS a";
  const starts = new Set([0, 2, 5]);
  const ends = new Set([1, 4, 6]);
  const at = (from: number, to: number) => ({ start: { row: 1, col: from }, end: { row: 1, col: to } });
  const node = (span: object) => ({ kind: "table", name: ["t"], alias: "a", span });

  it("accepts sub-spans on whole tokens, inside the node, naming its fields", () => {
    expect(treeSpanFailures(source, node({ ...at(0, 6), name: at(0, 1), alias: at(5, 6) }), starts, ends)).toEqual([]);
  });

  it("reports a sub-span that splits a token", () => {
    expect(treeSpanFailures(source, node({ ...at(0, 6), alias: at(3, 4) }), starts, ends)).toEqual([
      `"t AS a": table's span.alias spans "S"`,
    ]);
  });

  it("reports a sub-span outside its node", () => {
    expect(treeSpanFailures(source, node({ ...at(0, 4), alias: at(5, 6) }), starts, ends)).toEqual([
      `"t AS a": table's span.alias "a" lies outside its node`,
    ]);
  });

  it("reports a sub-span that names no field of its node", () => {
    expect(treeSpanFailures(source, node({ ...at(0, 6), table: at(0, 1) }), starts, ends)).toEqual([
      `"t AS a": table's span.table locates no field`,
    ]);
  });
});
